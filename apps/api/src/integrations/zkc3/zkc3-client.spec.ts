import { createServer, type Server, type Socket } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { assertPublicHost } from '../zkbio/zkbio-url';
import { ZkC3Client } from './zkc3-client';
import { ZkC3Error } from './zkc3-errors';
import { C3_CMD, C3_REPLY, FrameDecoder, encodeFrame, type Frame } from './zkc3-protocol';

// The production helper is tested by zkbio-url.spec.ts. Only this module bypasses
// it, and the fake controller listens exclusively on loopback.
vi.mock('../zkbio/zkbio-url', () => ({ assertPublicHost: vi.fn() }));
const vet = vi.mocked(assertPublicHost);

/*
 * An in-process C3 panel. It parses requests by hand (independently of the
 * production codec, except for the frame envelope) and keeps real tables, so
 * the tests check what ends up on the controller, not which bytes were sent.
 */
const SESSION = 0x2b1a;
const PASSWORD = 'pw42';
const TABLES = {
  user: { index: 1, fields: { 1: 'UID', 2: 'CardNo', 3: 'Pin', 4: 'Password', 5: 'Group' } },
  userauthorize: {
    index: 2,
    fields: { 1: 'Pin', 2: 'AuthorizeTimezoneId', 3: 'AuthorizeDoorId' },
  },
  transaction: {
    index: 5,
    fields: {
      1: 'Cardno',
      2: 'Pin',
      3: 'Verified',
      4: 'DoorID',
      5: 'EventType',
      6: 'InOutState',
      7: 'Time_second',
    },
  },
} as const;
const STRINGS = new Set(['Password']);
type Row = Record<string, number | string>;
interface FakeState {
  users: Row[];
  authorizations: Row[];
  transactions: Row[];
  params: Record<string, string>;
  /** Answer GET_DATA through the buffer (0x0D / 0x0E / 0x0F) in chunks of this size. */
  bufferChunk: number | null;
  pending: Buffer | null;
}
let server: Server;
const sockets = new Set<Socket>();
let seen: { command: number; body: Buffer; session: number | null }[];
let state: FakeState;
let onAccept: (socket: Socket) => boolean;
let override: (f: Frame, body: Buffer, socket: Socket) => boolean;
let sessionless: boolean;
let port: number;

function tableByIndex(index: number) {
  const entry = Object.entries(TABLES).find(([, t]) => t.index === index);
  if (!entry) throw new Error('fake: unknown table');
  const fields = entry[1].fields as Record<number, string>;
  return { name: entry[0] as keyof typeof TABLES, fields };
}
function rowsOf(name: keyof typeof TABLES): Row[] {
  return name === 'user'
    ? state.users
    : name === 'userauthorize'
      ? state.authorizations
      : state.transactions;
}
function readValue(b: Buffer, p: number, field: string): [number | string, number] {
  const length = b[p]!;
  const bytes = b.subarray(p + 1, p + 1 + length);
  const value = STRINGS.has(field) ? bytes.toString() : length ? bytes.readUIntLE(0, length) : 0;
  return [value, p + 1 + length];
}
function readConditions(b: Buffer, p: number, fields: Record<number, string>): Row {
  const where: Row = {};
  const count = b[p++]!;
  for (let i = 0; i < count; i++) {
    const field = fields[b[p++]!]!;
    const [value, next] = readValue(b, p, field);
    where[field] = value;
    p = next;
  }
  return where;
}
function writeValue(value: number | string): Buffer {
  if (typeof value === 'string')
    return Buffer.concat([Buffer.from([value.length]), Buffer.from(value)]);
  const bytes: number[] = [];
  for (let v = value; v > 0; v = Math.floor(v / 256)) bytes.push(v & 0xff);
  return Buffer.from([bytes.length, ...bytes]);
}
const matches = (row: Row, where: Row) => Object.entries(where).every(([k, v]) => row[k] === v);

function reply(socket: Socket, command: number, body: Buffer = Buffer.alloc(0), message = 0) {
  const prefix = Buffer.alloc(sessionless ? 0 : 4);
  if (!sessionless) {
    prefix.writeUInt16LE(SESSION, 0);
    prefix.writeUInt16LE(message, 2);
  }
  socket.write(encodeFrame(command, Buffer.concat([prefix, body]), 0));
}
const fail = (socket: Socket, code: number, message = 0) =>
  reply(socket, C3_REPLY.ERROR, Buffer.from([code & 0xff]), message);

function handle(frame: Frame, socket: Socket) {
  if (frame.command === C3_CMD.CONNECT_SESSION) {
    seen.push({ command: frame.command, body: frame.data, session: null });
    if (sessionless) return void socket.write(encodeFrame(C3_REPLY.ERROR, Buffer.from([0xf3]), 0));
    const password = frame.data.subarray(4).toString('ascii');
    if (frame.data.readUInt32LE(0) !== 0xfefefefe || password !== PASSWORD)
      return void socket.write(encodeFrame(C3_REPLY.ERROR, Buffer.from([0xf2]), 0));
    const sessionId = Buffer.alloc(4);
    sessionId.writeUInt16LE(SESSION);
    return void socket.write(encodeFrame(C3_REPLY.OK, sessionId, 0));
  }
  if (frame.command === C3_CMD.CONNECT_SESSIONLESS) {
    seen.push({ command: frame.command, body: frame.data, session: null });
    return void reply(socket, C3_REPLY.OK);
  }
  // A frame sent outside a session (e.g. the goodbye after a refused connect) has no prefix.
  if (!sessionless && frame.data.length < 4) return void fail(socket, -1);
  const session = sessionless ? null : frame.data.readUInt16LE(0);
  const message = sessionless ? 0 : frame.data.readUInt16LE(2);
  const body = frame.data.subarray(sessionless ? 0 : 4);
  seen.push({ command: frame.command, body, session });
  if (override(frame, body, socket)) return;
  if (!sessionless && session !== SESSION) return void fail(socket, -1, message);
  switch (frame.command) {
    case C3_CMD.DISCONNECT:
      return void reply(socket, C3_REPLY.OK, undefined, message);
    case C3_CMD.GET_PARAMS: {
      const names = body.toString('ascii').split(',');
      const known = names.filter((n) => n in state.params).map((n) => `${n}=${state.params[n]}`);
      return void reply(socket, C3_REPLY.OK, Buffer.from(known.join(',')), message);
    }
    case C3_CMD.TABLE_LAYOUT: {
      const lines = Object.entries(TABLES).map(
        ([name, t]) =>
          `${name}=${t.index},` +
          Object.entries(t.fields)
            .map(([id, f]) => `${f}=${STRINGS.has(f) ? 's' : 'i'}${id}`)
            .join(','),
      );
      return void reply(socket, C3_REPLY.OK, Buffer.from(lines.join('\r\n')), message);
    }
    case C3_CMD.COUNT: {
      const { name } = tableByIndex(body[0]!);
      const count = Buffer.alloc(4);
      count.writeUInt32LE(rowsOf(name).length);
      return void reply(socket, C3_REPLY.OK, count, message);
    }
    case C3_CMD.SET_DATA: {
      const { name, fields } = tableByIndex(body[0]!);
      const ids = [...body.subarray(2, 2 + body[1]!)];
      const row: Row = {};
      let p = 2 + ids.length;
      for (const id of ids) {
        const [value, next] = readValue(body, p, fields[id]!);
        row[fields[id]!] = value;
        p = next;
      }
      const rows = rowsOf(name);
      // The user table is keyed by Pin and a write replaces the record.
      const at = name === 'user' ? rows.findIndex((r) => r.Pin === row.Pin) : -1;
      if (at >= 0) rows[at] = row;
      else rows.push(row);
      return void reply(socket, C3_REPLY.OK, undefined, message);
    }
    case C3_CMD.DELETE_DATA: {
      const { name, fields } = tableByIndex(body[0]!);
      const where = readConditions(body, 1, fields);
      const rows = rowsOf(name);
      const kept = rows.filter((r) => !matches(r, where));
      rows.splice(0, rows.length, ...kept);
      return void reply(socket, C3_REPLY.OK, undefined, message);
    }
    case C3_CMD.GET_DATA: {
      const { name, fields } = tableByIndex(body[0]!);
      const ids = [...body.subarray(2, 2 + body[1]!)];
      const where = readConditions(body, 3 + ids.length, fields);
      const rows = rowsOf(name).filter((r) => matches(r, where));
      const data = Buffer.concat([
        Buffer.from([body[0]!, ids.length, ...ids]),
        ...rows.flatMap((r) => ids.map((id) => writeValue(r[fields[id]!] ?? 0))),
      ]);
      if (!state.bufferChunk) return void reply(socket, C3_REPLY.OK, data, message);
      state.pending = data;
      const info = Buffer.alloc(17);
      info.writeUInt32LE(data.length, 1);
      info.writeUInt32LE(data.length, 5);
      info.writeUInt32LE(state.bufferChunk, 13);
      return void reply(socket, C3_REPLY.BUFFERED, info, message);
    }
    case C3_CMD.BUFFER_READ: {
      const offset = body.readUInt32LE(0);
      const chunk = state.pending!.subarray(offset, offset + state.bufferChunk!);
      return void reply(socket, C3_REPLY.OK, Buffer.concat([body.subarray(0, 4), chunk]), message);
    }
    case C3_CMD.BUFFER_FREE:
      state.pending = null;
      return void reply(socket, C3_REPLY.OK, undefined, message);
    case C3_CMD.CONTROL:
      return void reply(socket, C3_REPLY.OK, undefined, message);
    default:
      return void fail(socket, -13, message);
  }
}

const client = () => new ZkC3Client({ timeoutMs: 150, sessionTimeoutMs: 2000 });
const connection = () => ({ host: 'panel.example', port, password: PASSWORD });
const commands = () => seen.map((s) => s.command);

beforeEach(async () => {
  seen = [];
  sessionless = false;
  state = {
    users: [],
    authorizations: [],
    transactions: [],
    params: {
      '~SerialNumber': 'SN-TEST-1',
      '~DeviceName': 'C3-200',
      FirmVer: 'AC Ver 4.7',
      LockCount: '2',
      ReaderCount: '4',
    },
    bufferChunk: null,
    pending: null,
  };
  onAccept = () => true;
  override = () => false;
  vet.mockReset();
  vet.mockResolvedValue([{ address: '127.0.0.1', family: 4 }]);
  server = createServer((socket) => {
    sockets.add(socket);
    socket.on('error', () => undefined);
    socket.on('close', () => sockets.delete(socket));
    if (!onAccept(socket)) return;
    const decoder = new FrameDecoder();
    socket.on('data', (b) => {
      for (const frame of decoder.push(b)) handle(frame, socket);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('fake address missing');
  port = address.port;
});
afterEach(async () => {
  for (const socket of sockets) socket.destroy();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

describe('fake C3 controller', () => {
  it('connects with the password, reads parameters and disconnects once', async () => {
    state.users.push({ Pin: 9, CardNo: 1 });
    expect(await client().checkConnection(connection())).toEqual({
      serialNumber: 'SN-TEST-1',
      deviceName: 'C3-200',
      firmwareVersion: 'AC Ver 4.7',
      lockCount: 2,
      readerCount: 4,
      userCount: 1,
    });
    expect(commands()).toEqual([0x76, 0x04, 0x06, 0x0a, 0x02]);
    expect(seen[0]!.body.toString('hex')).toBe('fefefefe' + Buffer.from(PASSWORD).toString('hex'));
    expect(seen.slice(1).every((s) => s.session === SESSION)).toBe(true);
  });
  it('maps a wrong password to unauthorized without leaking host or password', async () => {
    const e = await client()
      .checkConnection({ ...connection(), password: 'wrong' })
      .catch((e: unknown) => e);
    expect(e).toBeInstanceOf(ZkC3Error);
    expect((e as ZkC3Error).reason).toBe('unauthorized');
    expect((e as ZkC3Error).message).not.toContain('panel.example');
    expect(JSON.stringify(e)).not.toContain('wrong');
  });
  it('creates a user with card and PIN, authorised on the selected doors', async () => {
    await client().upsertUser(connection(), { pin: 20001, cardNumber: 123456, doors: [1, 2] });
    expect(state.users).toEqual([{ Pin: 20001, CardNo: 123456 }]);
    expect(state.authorizations).toEqual([
      { Pin: 20001, AuthorizeTimezoneId: 1, AuthorizeDoorId: 3 },
    ]);
    // A second push replaces both the card and the authorisation, never duplicates.
    await client().upsertUser(connection(), { pin: 20001, cardNumber: 777, doors: [2] });
    expect(state.users).toEqual([{ Pin: 20001, CardNo: 777 }]);
    expect(state.authorizations).toEqual([
      { Pin: 20001, AuthorizeTimezoneId: 1, AuthorizeDoorId: 2 },
    ]);
  });
  it('deletes the authorisation, then the user, and leaves others alone', async () => {
    state.users.push({ Pin: 20001, CardNo: 1 }, { Pin: 5, CardNo: 2 });
    state.authorizations.push(
      { Pin: 20001, AuthorizeTimezoneId: 1, AuthorizeDoorId: 1 },
      { Pin: 5, AuthorizeTimezoneId: 1, AuthorizeDoorId: 1 },
    );
    await client().deleteUser(connection(), 20001);
    expect(state.users).toEqual([{ Pin: 5, CardNo: 2 }]);
    expect(state.authorizations).toEqual([{ Pin: 5, AuthorizeTimezoneId: 1, AuthorizeDoorId: 1 }]);
    const deletes = seen.filter((s) => s.command === C3_CMD.DELETE_DATA).map((s) => s.body[0]);
    expect(deletes).toEqual([2, 1]);
  });
  it('lists the PINs on the controller', async () => {
    state.users.push({ Pin: 20001, CardNo: 1 }, { Pin: 20002, CardNo: 0 });
    expect(await client().listPins(connection())).toEqual([20001, 20002]);
  });
  it('reads transactions from a cursor through a chunked buffer, then frees it', async () => {
    state.bufferChunk = 16;
    // 2026-11-21 16:57:40 and one minute later, packed controller time.
    const passage = { Verified: 4, DoorID: 1, EventType: 0, InOutState: 0 };
    state.transactions.push(
      { ...passage, Cardno: 1, Pin: 20001, Time_second: 864233860 },
      { ...passage, Cardno: 2, Pin: 20002, Time_second: 864233920 },
    );
    const rows = await client().listTransactions(
      connection(),
      'Asia/Tbilisi',
      '2026-11-21T16:58:00',
    );
    expect(rows).toEqual([
      {
        cardNumber: 2,
        pin: 20002,
        verified: 4,
        doorId: 1,
        eventType: 0,
        inOutState: 0,
        time: { local: '2026-11-21T16:58:40', timeZone: 'Asia/Tbilisi' },
        timeSecond: 864233920,
      },
    ]);
    expect(commands().filter((c) => c === C3_CMD.BUFFER_READ).length).toBeGreaterThan(1);
    expect(commands()).toContain(C3_CMD.BUFFER_FREE);
    expect(state.pending).toBeNull();
  });
  it('polls RT without reading the transaction table or deleting anything', async () => {
    override = (f, _body, socket) => {
      if (f.command !== C3_CMD.RTLOG) return false;
      const event = Buffer.alloc(16);
      event.writeUInt32LE(123, 0);
      event.writeUInt32LE(201, 4);
      event.set([4, 1, 0, 0], 8);
      event.writeUInt32LE(864233860, 12);
      reply(socket, C3_REPLY.OK, event);
      return true;
    };
    const rows = await client().withImportSession(connection(), (s) => s.readRtLog('Asia/Tbilisi'));
    expect(rows).toMatchObject([{ pin: 201, cardNumber: 123, timeSecond: 864233860 }]);
    expect(commands()).toEqual([C3_CMD.CONNECT_SESSION, C3_CMD.RTLOG, C3_CMD.DISCONNECT]);
  });
  it('aborts a stalled buffered import before issuing exactly one door command', async () => {
    state.bufferChunk = 8;
    state.transactions.push({
      Cardno: 123,
      Pin: 201,
      Verified: 4,
      DoorID: 1,
      EventType: 0,
      InOutState: 0,
      Time_second: 864233860,
    });
    let reading!: () => void;
    const started = new Promise<void>((resolve) => {
      reading = resolve;
    });
    override = (f) => {
      if (f.command !== C3_CMD.BUFFER_READ) return false;
      reading();
      return true; // never answer the long read
    };
    const c = new ZkC3Client({ timeoutMs: 10000, sessionTimeoutMs: 20000 });
    const pending = c.withImportSession(connection(), (s) => s.listTransactions('Asia/Tbilisi'));
    const rejected = expect(pending).rejects.toMatchObject({ reason: 'aborted' });
    await started;
    // A separate client instance shares the host's import arbitration.
    await client().openDoor(connection(), 1, 3);
    await rejected;
    expect(commands().filter((command) => command === C3_CMD.CONTROL)).toHaveLength(1);
    expect(state.transactions).toHaveLength(1);
    expect(commands()).not.toContain(C3_CMD.DELETE_DATA);
    override = () => false;
    const recovered = await c.withImportSession(connection(), (s) =>
      s.listTransactions('Asia/Tbilisi'),
    );
    expect(recovered).toMatchObject([{ pin: 201 }]);
  });
  it('refuses another import while a door command is in flight', async () => {
    let controlling!: () => void;
    let finish!: () => void;
    const started = new Promise<void>((resolve) => {
      controlling = resolve;
    });
    override = (f, _body, socket) => {
      if (f.command !== C3_CMD.CONTROL) return false;
      finish = () => reply(socket, C3_REPLY.OK);
      controlling();
      return true;
    };
    const c = client();
    const door = c.openDoor(connection(), 1, 3);
    await started;
    await expect(
      c.withImportSession(connection(), (s) => s.readRtLog('UTC')),
    ).rejects.toMatchObject({ reason: 'busy' });
    finish();
    await door;
    expect(commands()).not.toContain(C3_CMD.RTLOG);
  });
  it('opens one door for the given seconds', async () => {
    await client().openDoor(connection(), 2, 5);
    expect(seen.find((s) => s.command === C3_CMD.CONTROL)?.body.toString('hex')).toBe('0102010500');
  });
  it('maps error replies: unknown command and a refused control', async () => {
    override = (f, _body, socket) => {
      if (f.command !== C3_CMD.CONTROL) return false;
      fail(socket, -3);
      return true;
    };
    await expect(client().openDoor(connection(), 1, 3)).rejects.toMatchObject({
      reason: 'rejected',
    });
    override = (f, _body, socket) => {
      if (f.command !== C3_CMD.TABLE_LAYOUT) return false;
      fail(socket, -13);
      return true;
    };
    await expect(client().listPins(connection())).rejects.toMatchObject({
      reason: 'unsupported_operation',
    });
  });
  it('reports busy at once when the panel closes the socket right after accept', async () => {
    onAccept = (socket) => {
      socket.destroy();
      return false;
    };
    const started = Date.now();
    await expect(
      new ZkC3Client({ timeoutMs: 5000 }).checkConnection(connection()),
    ).rejects.toMatchObject({ reason: 'busy' });
    expect(Date.now() - started).toBeLessThan(2000);
  });
  it('times out without repeating a door command', async () => {
    override = (f) => f.command === C3_CMD.CONTROL;
    await expect(client().openDoor(connection(), 1, 3)).rejects.toMatchObject({
      reason: 'timeout',
    });
    expect(seen.filter((s) => s.command === C3_CMD.CONTROL)).toHaveLength(1);
  });
  it('bounds the whole session by sessionTimeoutMs', async () => {
    override = (f) => f.command === C3_CMD.GET_PARAMS;
    await expect(
      new ZkC3Client({ timeoutMs: 5000, sessionTimeoutMs: 100 }).checkConnection(connection()),
    ).rejects.toMatchObject({ reason: 'timeout' });
  });
  it('rejects a reply for another session and never retries', async () => {
    override = (f, _body, socket) => {
      if (f.command !== C3_CMD.CONTROL) return false;
      const other = Buffer.alloc(4);
      other.writeUInt16LE(SESSION + 1);
      socket.write(encodeFrame(C3_REPLY.OK, other, 0));
      return true;
    };
    await expect(client().openDoor(connection(), 1, 1)).rejects.toMatchObject({
      reason: 'protocol',
    });
    expect(seen.filter((s) => s.command === C3_CMD.CONTROL)).toHaveLength(1);
  });
  it('falls back to a session-less connection when sessions are unknown', async () => {
    sessionless = true;
    await client().openDoor(connection(), 1, 2);
    expect(commands()).toEqual([0x76, 0x01, 0x05, 0x02]);
    expect(seen[1]!.body.toString()).toBe(PASSWORD);
    expect(seen[2]!.body.toString('hex')).toBe('0101010200');
  });
  it('blocks private addresses and bad passwords before opening a socket', async () => {
    vet.mockRejectedValue(new Error('private host'));
    await expect(client().checkConnection({ host: '10.0.0.1' })).rejects.toMatchObject({
      reason: 'blocked_host',
    });
    vet.mockResolvedValue([{ address: '127.0.0.1', family: 4 }]);
    await expect(
      client().checkConnection({ ...connection(), password: 'with space' }),
    ).rejects.toMatchObject({ reason: 'invalid_connection' });
    expect(seen).toHaveLength(0);
  });
});
