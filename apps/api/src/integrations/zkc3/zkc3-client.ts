import { createConnection, isIP, type Socket } from 'node:net';
import { wallTime } from '../zkdevice/zkdevice-protocol';
import { assertPublicHost } from '../zkbio/zkbio-url';
import { ZkC3Error } from './zkc3-errors';
import {
  C3_CMD,
  C3_ERROR,
  C3_REPLY,
  CONNECT_PLACEHOLDER,
  FrameDecoder,
  MAX_BUFFER,
  c3TimeToWall,
  decodeRecords,
  decodeRtLog,
  doorMask,
  encodeCount,
  encodeDeleteData,
  encodeFrame,
  encodeGetData,
  encodeOpenDoor,
  encodeParamNames,
  encodeSetData,
  errorCode,
  findField,
  findTable,
  parseBufferInfo,
  parseParams,
  parseTableLayout,
  sessionPrefix,
  uint,
  type Frame,
} from './zkc3-protocol';
import type {
  ZkC3Connection,
  ZkC3Info,
  ZkC3Row,
  ZkC3Table,
  ZkC3Transaction,
  ZkC3UserInput,
} from './zkc3-types';

interface ClientOptions {
  timeoutMs?: number;
  sessionTimeoutMs?: number;
}
/** Printable ASCII, the characters a panel's ComPwd can hold. */
const PASSWORD = /^[\x21-\x7e]{0,32}$/;
/** The panel's default time zone 1 ("24 hours, every day"). */
const ALWAYS_TIMEZONE = 1;
const TRANSACTION_FIELDS = [
  'Cardno',
  'Pin',
  'Verified',
  'DoorID',
  'EventType',
  'InOutState',
  'Time_second',
] as const;

function safeError(error: unknown): ZkC3Error {
  return error instanceof ZkC3Error ? error : new ZkC3Error('unreachable');
}
function u32(n: number): Buffer {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(n);
  return b;
}

/**
 * One consumer and one command at a time, bounded queue, fatal errors close the
 * socket. A peer that accepts the TCP connection and closes it before sending a
 * single byte is how a panel answers while another client holds its session:
 * that is reported as `busy`, at once, instead of waiting for the timeout.
 */
class Wire {
  private queue: Frame[] = [];
  private failure?: ZkC3Error;
  private connected = false;
  private received = false;
  private waiter?: { resolve: (frame: Frame) => void; reject: (e: ZkC3Error) => void };
  private readonly decoder = new FrameDecoder();
  constructor(
    readonly socket: Socket,
    private readonly timeoutMs: number,
  ) {
    const dropped = () =>
      this.fail(new ZkC3Error(this.connected && !this.received ? 'busy' : 'unreachable'));
    socket.on('connect', () => {
      this.connected = true;
    });
    socket.on('error', dropped);
    socket.on('close', dropped);
    socket.on('data', (data: Buffer) => {
      this.received = true;
      try {
        for (const frame of this.decoder.push(data)) {
          if (this.waiter) {
            const w = this.waiter;
            this.waiter = undefined;
            w.resolve(frame);
          } else {
            // Unsolicited frames: the panel only answers, so more than a few is a fault.
            if (this.queue.length >= 16) throw new ZkC3Error('protocol');
            this.queue.push(frame);
          }
        }
      } catch (e) {
        this.fail(safeError(e));
      }
    });
  }
  fail(error: ZkC3Error): void {
    this.failure ??= error;
    this.waiter?.reject(this.failure);
    this.waiter = undefined;
    this.queue = [];
    this.socket.destroy();
  }
  send(command: number, data: Buffer): void {
    if (this.failure) throw this.failure;
    this.socket.write(encodeFrame(command, data));
  }
  async next(): Promise<Frame> {
    if (this.failure) throw this.failure;
    const frame = this.queue.shift();
    if (frame) return frame;
    if (this.waiter) throw new ZkC3Error('busy');
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await new Promise<Frame>((resolve, reject) => {
        this.waiter = { resolve, reject };
        timer = setTimeout(() => this.fail(new ZkC3Error('timeout')), this.timeoutMs);
      });
    } finally {
      clearTimeout(timer);
    }
  }
}

function replyError(data: Buffer): ZkC3Error {
  const code = errorCode(data);
  if (code === C3_ERROR.WRONG_PASSWORD) return new ZkC3Error('unauthorized');
  if (code === C3_ERROR.UNKNOWN_COMMAND) return new ZkC3Error('unsupported_operation');
  return new ZkC3Error('rejected');
}

/** Methods in withSession must be awaited sequentially. Concurrent operations fail busy. */
export class ZkC3Session {
  /** Null after a session-less connect (0x01): requests then carry no prefix. */
  private session: number | null = null;
  private message = CONNECT_PLACEHOLDER;
  private busy = false;
  private layout?: ZkC3Table[];
  constructor(private readonly wire: Wire) {}

  private async exclusive<T>(fn: () => Promise<T>): Promise<T> {
    if (this.busy) throw new ZkC3Error('busy');
    this.busy = true;
    try {
      return await fn();
    } catch (e) {
      throw safeError(e);
    } finally {
      this.busy = false;
    }
  }
  private nextMessage(): number {
    this.message = (this.message + 1) & 0xffff;
    if (this.message === 0) this.message = 1;
    return this.message;
  }
  /** One request and its reply frame, the session prefix checked and stripped. */
  private async raw(command: number, data: Buffer = Buffer.alloc(0)): Promise<Frame> {
    const prefix =
      this.session === null ? Buffer.alloc(0) : sessionPrefix(this.session, this.nextMessage());
    this.wire.send(command, Buffer.concat([prefix, data]));
    const frame = await this.wire.next();
    if (this.session === null) return frame;
    if (frame.data.length < 4) {
      // Some firmware answers an error without echoing the prefix.
      if (frame.command === C3_REPLY.ERROR) throw replyError(frame.data);
      throw new ZkC3Error('protocol');
    }
    if (frame.data.readUInt16LE(0) !== this.session) throw new ZkC3Error('protocol');
    return { ...frame, data: frame.data.subarray(4) };
  }
  /** A command whose answer is OK data, an error code, or a buffered (0x0D) transfer. */
  private async command(command: number, data?: Buffer): Promise<Buffer> {
    const frame = await this.raw(command, data);
    if (frame.command === C3_REPLY.OK) return frame.data;
    if (frame.command === C3_REPLY.ERROR) throw replyError(frame.data);
    if (frame.command === C3_REPLY.BUFFERED) return this.readBuffer(frame.data);
    throw new ZkC3Error('protocol');
  }
  /** Large answers wait in the panel's buffer: read it in chunks by offset, then free it. */
  private async readBuffer(info: Buffer): Promise<Buffer> {
    const { total, chunkSize } = parseBufferInfo(info);
    try {
      const chunks: Buffer[] = [];
      let received = 0;
      while (received < total) {
        const frame = await this.raw(C3_CMD.BUFFER_READ, u32(received));
        if (frame.command === C3_REPLY.ERROR) throw replyError(frame.data);
        if (frame.command !== C3_REPLY.OK || frame.data.length < 4) throw new ZkC3Error('protocol');
        if (frame.data.readUInt32LE(0) !== received) throw new ZkC3Error('protocol');
        const chunk = frame.data.subarray(4);
        if (!chunk.length || chunk.length > chunkSize || received + chunk.length > total)
          throw new ZkC3Error('protocol');
        chunks.push(chunk);
        received += chunk.length;
        if (received > MAX_BUFFER) throw new ZkC3Error('protocol');
      }
      return Buffer.concat(chunks);
    } finally {
      await this.raw(C3_CMD.BUFFER_FREE).catch(() => undefined);
    }
  }

  /**
   * @internal Session lifecycle. The session connect carries the placeholder
   * session id and message number (FE FE FE FE) followed by the ASCII password;
   * its OK reply starts with the new session id. A panel without session support
   * (unknown command) is retried session-less on the same socket.
   */
  async connect(password: string): Promise<void> {
    const secret = Buffer.from(password, 'ascii');
    this.wire.send(
      C3_CMD.CONNECT_SESSION,
      Buffer.concat([sessionPrefix(CONNECT_PLACEHOLDER, CONNECT_PLACEHOLDER), secret]),
    );
    const reply = await this.wire.next();
    if (reply.command === C3_REPLY.OK) {
      if (reply.data.length < 2) throw new ZkC3Error('protocol');
      this.session = reply.data.readUInt16LE(0);
      return;
    }
    if (reply.command !== C3_REPLY.ERROR) throw new ZkC3Error('protocol');
    const error = replyError(reply.data);
    if (error.reason !== 'unsupported_operation') throw error;
    this.wire.send(C3_CMD.CONNECT_SESSIONLESS, secret);
    const fallback = await this.wire.next();
    if (fallback.command === C3_REPLY.ERROR) throw replyError(fallback.data);
    if (fallback.command !== C3_REPLY.OK) throw new ZkC3Error('protocol');
  }
  /** @internal */
  async close(): Promise<void> {
    try {
      await this.command(C3_CMD.DISCONNECT);
    } finally {
      this.wire.socket.destroy();
    }
  }

  private async tables(): Promise<ZkC3Table[]> {
    this.layout ??= parseTableLayout(await this.command(C3_CMD.TABLE_LAYOUT));
    return this.layout;
  }
  private async table(name: string): Promise<ZkC3Table> {
    return findTable(await this.tables(), name);
  }
  private async params(names: readonly string[]): Promise<Record<string, string>> {
    return parseParams(await this.command(C3_CMD.GET_PARAMS, encodeParamNames(names)));
  }
  private async count(table: ZkC3Table): Promise<number> {
    const data = await this.command(C3_CMD.COUNT, encodeCount(table));
    if (data.length < 4) throw new ZkC3Error('protocol');
    return data.readUInt32LE(0);
  }
  private async rows(table: ZkC3Table, fields: string[], where?: ZkC3Row): Promise<ZkC3Row[]> {
    const data = await this.command(C3_CMD.GET_DATA, encodeGetData(table, fields, where));
    return decodeRecords(table, data);
  }

  checkConnection(): Promise<ZkC3Info> {
    return this.exclusive(async () => {
      // Unknown names are left out of the answer, never refused.
      const p = await this.params([
        '~SerialNumber',
        '~DeviceName',
        'FirmVer',
        'LockCount',
        'ReaderCount',
        '~MaxUserCount',
      ]);
      const int = (value: string | undefined) =>
        value !== undefined && /^\d{1,9}$/.test(value) ? Number(value) : undefined;
      const info: ZkC3Info = {};
      if (p['~SerialNumber']) info.serialNumber = p['~SerialNumber'];
      if (p['~DeviceName']) info.deviceName = p['~DeviceName'];
      if (p.FirmVer) info.firmwareVersion = p.FirmVer;
      const lockCount = int(p.LockCount);
      if (lockCount !== undefined) info.lockCount = lockCount;
      const readerCount = int(p.ReaderCount);
      if (readerCount !== undefined) info.readerCount = readerCount;
      // ~MaxUserCount is reported in hundreds on some firmware; it is shown as given.
      const capacity = int(p['~MaxUserCount']);
      if (capacity !== undefined) info.userCapacity = capacity;
      try {
        info.userCount = await this.count(await this.table('user'));
      } catch (e) {
        const optional = ['rejected', 'unsupported_operation', 'unsupported_layout'];
        if (!(e instanceof ZkC3Error) || !optional.includes(e.reason)) throw e;
      }
      return info;
    });
  }

  /** Every PIN in the panel's `user` table. */
  listPins(): Promise<number[]> {
    return this.exclusive(async () => {
      const user = await this.table('user');
      return (await this.rows(user, ['Pin']))
        .map((r) => r[findField(user, 'Pin')!.name])
        .filter((pin): pin is number => typeof pin === 'number' && pin > 0);
    });
  }

  /**
   * Create or replace one user (keyed by Pin) and authorise them on `doors` with
   * the panel's always-open time zone. The panel replaces a whole user record,
   * so fields not written (Password, Group, StartTime, EndTime) reset to the
   * firmware default; the authorisation is rewritten from scratch as well.
   */
  upsertUser(user: ZkC3UserInput): Promise<void> {
    return this.exclusive(async () => {
      uint(user.pin, 0xffffffff);
      uint(user.cardNumber, 0xffffffff);
      if (!user.pin) throw new ZkC3Error('invalid_argument');
      const mask = doorMask(user.doors);
      const table = await this.table('user');
      const auth = await this.table('userauthorize');
      const name = findField(table, 'Name');
      // Field lookups ignore case, so the firmware's own spelling is used on the wire.
      const row: ZkC3Row = { Pin: user.pin, CardNo: user.cardNumber };
      if (name && user.name !== undefined) {
        if (!/^[\x20-\x7e]{0,24}$/.test(user.name)) throw new ZkC3Error('invalid_argument');
        row[name.name] = user.name;
      }
      await this.command(C3_CMD.SET_DATA, encodeSetData(table, row));
      await this.command(C3_CMD.DELETE_DATA, encodeDeleteData(auth, { Pin: user.pin }));
      await this.command(
        C3_CMD.SET_DATA,
        encodeSetData(auth, {
          Pin: user.pin,
          AuthorizeTimezoneId: ALWAYS_TIMEZONE,
          AuthorizeDoorId: mask,
        }),
      );
    });
  }

  /** Remove the user's authorisation and the user row. Nothing biometric is involved. */
  deleteUser(pin: number): Promise<void> {
    return this.exclusive(async () => {
      uint(pin, 0xffffffff);
      if (!pin) throw new ZkC3Error('invalid_argument');
      const auth = await this.table('userauthorize');
      const user = await this.table('user');
      // Authorisation first: a half-done delete never leaves a card that opens a door.
      await this.command(C3_CMD.DELETE_DATA, encodeDeleteData(auth, { Pin: pin }));
      await this.command(C3_CMD.DELETE_DATA, encodeDeleteData(user, { Pin: pin }));
    });
  }

  /** Rows in the `transaction` table: a cheap check before reading it. */
  countTransactions(): Promise<number> {
    return this.exclusive(async () => this.count(await this.table('transaction')));
  }

  /**
   * The `transaction` table, optionally only rows at or after `since` (a
   * controller-local wall clock). The panel has no range filter, so the whole
   * table is read (buffered when large) and filtered here.
   */
  listTransactions(timeZone: string, since?: string): Promise<ZkC3Transaction[]> {
    return this.exclusive(async () => {
      try {
        wallTime(since ?? '2000-01-01T00:00:00', timeZone);
      } catch {
        throw new ZkC3Error('invalid_argument');
      }
      const table = await this.table('transaction');
      const fields = TRANSACTION_FIELDS.map((n) => findField(table, n)?.name);
      if (fields.some((f) => !f)) throw new ZkC3Error('unsupported_layout');
      const [card, pin, verified, door, event, inOut, time] = fields as string[];
      const num = (v: unknown) => (typeof v === 'number' ? v : Number(v) || 0);
      const out: ZkC3Transaction[] = [];
      for (const r of await this.rows(table, fields as string[])) {
        const timeSecond = num(r[time!]);
        const at = c3TimeToWall(timeSecond, timeZone);
        if (since && at.local < since) continue;
        out.push({
          cardNumber: num(r[card!]),
          pin: num(r[pin!]),
          verified: num(r[verified!]),
          doorId: num(r[door!]),
          eventType: num(r[event!]),
          inOutState: num(r[inOut!]),
          time: at,
          timeSecond,
        });
      }
      return out;
    });
  }

  /** One parameter request; avoids table layout / user count on the hot poll path. */
  serialNumber(): Promise<string | undefined> {
    return this.exclusive(async () => (await this.params(['~SerialNumber']))['~SerialNumber']);
  }

  /** Destructive read of the volatile RT queue; durable table is untouched. */
  readRtLog(timeZone: string): Promise<ZkC3Transaction[]> {
    return this.exclusive(async () => decodeRtLog(await this.command(C3_CMD.RTLOG), timeZone));
  }

  /** Release one door's lock for `seconds`. Never retried by this client. */
  openDoor(door: number, seconds: number): Promise<void> {
    return this.exclusive(async () => {
      await this.command(C3_CMD.CONTROL, encodeOpenDoor(door, seconds));
    });
  }
}

/** Per-call overrides: reading a large table takes the panel far longer than one command. */
export interface SessionLimits {
  timeoutMs?: number;
  sessionTimeoutMs?: number;
}

export class ZkC3Client {
  // Shared by clients in this process. Separate processes / other vendor clients
  // are not coordinated; their sessions can still make the panel report busy.
  private static readonly imports = new Map<
    string,
    { abort: AbortController; done: Promise<unknown> }
  >();
  private static readonly doors = new Set<string>();
  private hostKey(c: ZkC3Connection): string {
    return `${c.host.toLowerCase()}:${c.port ?? 4370}`;
  }

  /** Only read-only event imports may be interrupted by a door request. */
  async withImportSession<T>(
    c: ZkC3Connection,
    fn: (s: ZkC3Session) => Promise<T>,
    limits?: SessionLimits,
  ): Promise<T> {
    const key = this.hostKey(c);
    if (ZkC3Client.doors.has(key) || ZkC3Client.imports.has(key)) throw new ZkC3Error('busy');
    const abort = new AbortController();
    const done = this.withSession(c, fn, abort.signal, limits);
    ZkC3Client.imports.set(key, { abort, done });
    try {
      return await done;
    } finally {
      ZkC3Client.imports.delete(key);
    }
  }

  private readonly timeoutMs: number;
  private readonly sessionTimeoutMs: number;
  constructor(options: ClientOptions = {}) {
    this.timeoutMs = options.timeoutMs ?? 5000;
    this.sessionTimeoutMs = options.sessionTimeoutMs ?? 60000;
    for (const value of [this.timeoutMs, this.sessionTimeoutMs]) {
      uint(value, 3600000);
      if (!value) throw new ZkC3Error('invalid_argument');
    }
  }
  async withSession<T>(
    connection: ZkC3Connection,
    fn: (session: ZkC3Session) => Promise<T>,
    signal?: AbortSignal,
    limits?: SessionLimits,
  ): Promise<T> {
    const timeoutMs = limits?.timeoutMs ?? this.timeoutMs;
    const sessionTimeoutMs = limits?.sessionTimeoutMs ?? this.sessionTimeoutMs;
    let wire: Wire | undefined;
    let session: ZkC3Session | undefined;
    let expired = false;
    let deadline: ReturnType<typeof setTimeout> | undefined;
    let rejectDeadline: ((e: ZkC3Error) => void) | undefined;
    const stop = (reason: 'timeout' | 'aborted') => {
      expired = true;
      const error = new ZkC3Error(reason);
      wire?.fail(error);
      rejectDeadline?.(error);
    };
    const abort = () => stop('aborted');
    const limit = new Promise<never>((_resolve, reject) => {
      rejectDeadline = reject;
      deadline = setTimeout(() => stop('timeout'), sessionTimeoutMs);
    });
    // The deadline may win the race after work() settled; never leave it unhandled.
    limit.catch(() => undefined);
    signal?.addEventListener('abort', abort, { once: true });
    const work = async (): Promise<T> => {
      const port = connection.port ?? 4370;
      const password = connection.password ?? '';
      try {
        uint(port, 65535);
      } catch {
        throw new ZkC3Error('invalid_connection');
      }
      if (
        !port ||
        !PASSWORD.test(password) ||
        !connection.host ||
        /[\s/@?#]/.test(connection.host) ||
        (!isIP(connection.host) && connection.host.includes(':'))
      )
        throw new ZkC3Error('invalid_connection');
      let addresses;
      try {
        addresses = await assertPublicHost(
          `http://${isIP(connection.host) === 6 ? `[${connection.host}]` : connection.host}:${port}`,
        );
      } catch {
        throw new ZkC3Error('blocked_host');
      }
      if (expired || signal?.aborted) throw new ZkC3Error(signal?.aborted ? 'aborted' : 'timeout');
      // Pin the vetted IP; never resolve the hostname again or try another address.
      const socket = createConnection({
        host: addresses[0]!.address,
        family: addresses[0]!.family,
        port,
      });
      wire = new Wire(socket, timeoutMs);
      session = new ZkC3Session(wire);
      await session.connect(password);
      return fn(session);
    };
    try {
      if (signal?.aborted) throw new ZkC3Error('aborted');
      return await Promise.race([work(), limit]);
    } catch (e) {
      throw safeError(e);
    } finally {
      // Disconnect is best effort and frees the panel for its next client.
      if (session && !expired) {
        try {
          await session.close();
        } catch {
          /* sanitized operation result wins */
        }
      }
      wire?.socket.destroy();
      clearTimeout(deadline);
      signal?.removeEventListener('abort', abort);
    }
  }
  checkConnection(c: ZkC3Connection) {
    return this.withSession(c, (s) => s.checkConnection());
  }
  listPins(c: ZkC3Connection) {
    return this.withSession(c, (s) => s.listPins());
  }
  upsertUser(c: ZkC3Connection, user: ZkC3UserInput) {
    return this.withSession(c, (s) => s.upsertUser(user));
  }
  deleteUser(c: ZkC3Connection, pin: number) {
    return this.withSession(c, (s) => s.deleteUser(pin));
  }
  listTransactions(c: ZkC3Connection, timeZone: string, since?: string) {
    return this.withSession(c, (s) => s.listTransactions(timeZone, since));
  }
  async openDoor(c: ZkC3Connection, door: number, seconds: number) {
    const key = this.hostKey(c);
    if (ZkC3Client.doors.has(key)) throw new ZkC3Error('busy');
    ZkC3Client.doors.add(key);
    try {
      const active = ZkC3Client.imports.get(key);
      if (active) {
        active.abort.abort(); // destroys the socket, including a buffered read
        await active.done.catch(() => undefined);
      }
      // Never retry CONTROL: a lost reply must not pulse the lock twice.
      return await this.withSession(c, (s) => s.openDoor(door, seconds));
    } finally {
      ZkC3Client.doors.delete(key);
    }
  }
}
