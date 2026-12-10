import { ZkDeviceError } from '../zkdevice/zkdevice-errors';
import { decodeTime, encodeTime } from '../zkdevice/zkdevice-protocol';
import { ZkC3Error } from './zkc3-errors';
import type {
  ZkC3Field,
  ZkC3Row,
  ZkC3Table,
  ZkC3Transaction,
  ZkC3Value,
  ZkWallTime,
} from './zkc3-types';

/**
 * Pure codec for the ZKTeco C3 / inBio panel protocol (the wire protocol behind
 * the PULL SDK), as described publicly:
 *
 *   AA | version | command | length (u16 LE) | data | CRC-16/ARC (u16 LE) | 55
 *
 * The CRC covers version through the last data byte (not the AA start byte).
 * Requests carry version 1; replies are accepted with any version byte (panels
 * answer with 0). Within a session every request and reply data starts with the
 * session id and message number, both u16 LE.
 */
export const C3_CMD = {
  CONNECT_SESSIONLESS: 0x01,
  DISCONNECT: 0x02,
  SET_PARAMS: 0x03,
  GET_PARAMS: 0x04,
  CONTROL: 0x05,
  TABLE_LAYOUT: 0x06,
  SET_DATA: 0x07,
  GET_DATA: 0x08,
  DELETE_DATA: 0x09,
  COUNT: 0x0a,
  RTLOG: 0x0b,
  BUFFER_READ: 0x0e,
  BUFFER_FREE: 0x0f,
  CONNECT_SESSION: 0x76,
} as const;
export const C3_REPLY = { OK: 0xc8, ERROR: 0xc9, BUFFERED: 0x0d } as const;
/** Signed error codes carried in the last data byte of a 0xC9 reply. */
export const C3_ERROR = { UNKNOWN_COMMAND: -13, WRONG_PASSWORD: -14 } as const;
const START = 0xaa;
const END = 0x55;
export const VERSION = 0x01;
/** Placeholder session id and first message number sent with the session connect. */
export const CONNECT_PLACEHOLDER = 0xfefe;
/** Upper bound for a buffered (0x0D) answer: a 100 000-event log fits several times. */
export const MAX_BUFFER = 16 * 1024 * 1024;

export interface Frame {
  version: number;
  command: number;
  data: Buffer;
}

/** CRC-16/ARC: reflected polynomial 0xA001, initial value 0, no final XOR. */
export function crc16(bytes: Buffer): number {
  let crc = 0;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = crc & 1 ? (crc >>> 1) ^ 0xa001 : crc >>> 1;
  }
  return crc & 0xffff;
}

export function encodeFrame(command: number, data: Buffer = Buffer.alloc(0), version = VERSION) {
  uint(command, 0xff);
  if (data.length > 0xffff) throw new ZkC3Error('invalid_argument');
  const frame = Buffer.alloc(data.length + 8);
  frame[0] = START;
  frame[1] = version;
  frame[2] = command;
  frame.writeUInt16LE(data.length, 3);
  data.copy(frame, 5);
  frame.writeUInt16LE(crc16(frame.subarray(1, 5 + data.length)), 5 + data.length);
  frame[7 + data.length] = END;
  return frame;
}

/** Streaming decoder: coalesced and fragmented TCP segments, strict framing and CRC. */
export class FrameDecoder {
  private buffered: Buffer = Buffer.alloc(0);
  push(bytes: Buffer): Frame[] {
    this.buffered = Buffer.concat([this.buffered, bytes]);
    const frames: Frame[] = [];
    while (this.buffered.length >= 5) {
      if (this.buffered[0] !== START) throw new ZkC3Error('protocol');
      const length = this.buffered.readUInt16LE(3);
      if (this.buffered.length < length + 8) break;
      const frame = this.buffered.subarray(0, length + 8);
      if (
        frame[length + 7] !== END ||
        frame.readUInt16LE(length + 5) !== crc16(frame.subarray(1, length + 5))
      )
        throw new ZkC3Error('protocol');
      frames.push({
        version: frame[1]!,
        command: frame[2]!,
        data: Buffer.from(frame.subarray(5, 5 + length)),
      });
      this.buffered = this.buffered.subarray(length + 8);
    }
    // What is left is at most one partial frame: 0xFFFF data bytes plus the envelope.
    if (this.buffered.length > 0xffff + 8) throw new ZkC3Error('protocol');
    return frames;
  }
}

export function uint(value: number, max: number): void {
  if (!Number.isInteger(value) || value < 0 || value > max) throw new ZkC3Error('invalid_argument');
}

export function sessionPrefix(session: number, message: number): Buffer {
  const b = Buffer.alloc(4);
  b.writeUInt16LE(session & 0xffff, 0);
  b.writeUInt16LE(message & 0xffff, 2);
  return b;
}

/** The signed code of a 0xC9 reply (its last data byte), or null when it carries none. */
export function errorCode(data: Buffer): number | null {
  if (!data.length) return null;
  const last = data[data.length - 1]!;
  return last > 127 ? last - 256 : last;
}

// ---- parameters (0x03 / 0x04) ----

const PARAM_NAME = /^~?[A-Za-z][A-Za-z0-9_]*$/;
export function encodeParamNames(names: readonly string[]): Buffer {
  if (!names.length || names.some((n) => !PARAM_NAME.test(n)))
    throw new ZkC3Error('invalid_argument');
  return Buffer.from(names.join(','), 'ascii');
}
/** `Name=value,Name2=value2` (some firmware separates with tabs or line breaks). */
export function parseParams(data: Buffer): Record<string, string> {
  const text = data.toString('latin1').replace(/\0+$/g, '');
  const out: Record<string, string> = {};
  for (const part of text.split(/[,\t\r\n]+/)) {
    const at = part.indexOf('=');
    if (at <= 0) continue;
    const name = part.slice(0, at).trim();
    if (PARAM_NAME.test(name)) out[name] = part.slice(at + 1).trim();
  }
  return out;
}

// ---- control (0x05) ----

/** Output operation 1 on a door lock (address 1) for `seconds` (1-254). */
export function encodeOpenDoor(door: number, seconds: number): Buffer {
  uint(door, 4);
  uint(seconds, 254);
  if (!door || !seconds) throw new ZkC3Error('invalid_argument');
  return Buffer.from([1, door, 1, seconds, 0]);
}

// ---- tables (0x06 - 0x0A) ----

/** One text line per table: `user=1,UID=i1,CardNo=i2,Pin=i3,...`. */
export function parseTableLayout(data: Buffer): ZkC3Table[] {
  const tables: ZkC3Table[] = [];
  for (const line of data.toString('latin1').split(/[\r\n\0]+/)) {
    const parts = line.split(',').map((p) => p.trim());
    const head = /^([A-Za-z]\w*)=(\d{1,3})$/.exec(parts[0] ?? '');
    if (!head) continue;
    const fields: ZkC3Field[] = [];
    for (const part of parts.slice(1)) {
      const field = /^([A-Za-z]\w*)=([isB])(\d{1,3})$/.exec(part);
      if (!field) continue;
      fields.push({ name: field[1]!, type: field[2] as ZkC3Field['type'], id: Number(field[3]) });
    }
    tables.push({ name: head[1]!, index: Number(head[2]), fields });
  }
  return tables;
}

export function findTable(tables: readonly ZkC3Table[], name: string): ZkC3Table {
  const table = tables.find((t) => t.name.toLowerCase() === name.toLowerCase());
  if (!table || table.index < 1 || table.index > 255) throw new ZkC3Error('unsupported_layout');
  return table;
}
/** Field names differ in case between firmwares (`CardNo` / `Cardno`). */
export function findField(table: ZkC3Table, name: string): ZkC3Field | undefined {
  return table.fields.find((f) => f.name.toLowerCase() === name.toLowerCase());
}
function requireField(table: ZkC3Table, name: string): ZkC3Field {
  const field = findField(table, name);
  if (!field || field.id < 1 || field.id > 255) throw new ZkC3Error('unsupported_layout');
  return field;
}

/** `<length><bytes>`: integers little-endian in the fewest bytes (0 as no bytes). */
export function encodeValue(field: ZkC3Field, value: ZkC3Value): Buffer {
  if (field.type === 'i') {
    if (typeof value !== 'number') throw new ZkC3Error('invalid_argument');
    uint(value, 0xffffffff);
    let bytes = 0;
    for (let v = value; v > 0; v = Math.floor(v / 256)) bytes++;
    const b = Buffer.alloc(1 + bytes);
    b[0] = bytes;
    if (bytes) b.writeUIntLE(value, 1, bytes);
    return b;
  }
  if (typeof value !== 'string' || value.includes('\0')) throw new ZkC3Error('invalid_argument');
  const text = Buffer.from(value, 'utf8');
  if (field.type === 's') {
    if (text.length > 255) throw new ZkC3Error('invalid_argument');
    return Buffer.concat([Buffer.from([text.length]), text]);
  }
  if (text.length > 0xffff) throw new ZkC3Error('invalid_argument');
  const length = Buffer.alloc(2);
  length.writeUInt16LE(text.length);
  return Buffer.concat([length, text]);
}

function condition(table: ZkC3Table, where: ZkC3Row): Buffer {
  const entries = Object.entries(where);
  if (entries.length > 255) throw new ZkC3Error('invalid_argument');
  return Buffer.concat([
    Buffer.from([entries.length]),
    ...entries.map(([name, value]) => {
      const field = requireField(table, name);
      return Buffer.concat([Buffer.from([field.id]), encodeValue(field, value)]);
    }),
  ]);
}

/** `<table> <n> <field ids...> 00 <conditions>`. */
export function encodeGetData(table: ZkC3Table, fields: readonly string[], where: ZkC3Row = {}) {
  const ids = fields.map((name) => requireField(table, name).id).sort((a, b) => a - b);
  if (!ids.length) throw new ZkC3Error('invalid_argument');
  return Buffer.concat([
    Buffer.from([table.index, ids.length, ...ids, 0]),
    condition(table, where),
  ]);
}

/** One record, `<table> <n> <field ids...> <values...>`. A whole `user` record is replaced. */
export function encodeSetData(table: ZkC3Table, row: ZkC3Row): Buffer {
  const fields = Object.entries(row).map(([name, value]) => ({
    field: requireField(table, name),
    value,
  }));
  if (!fields.length) throw new ZkC3Error('invalid_argument');
  return Buffer.concat([
    Buffer.from([table.index, fields.length, ...fields.map((f) => f.field.id)]),
    ...fields.map((f) => encodeValue(f.field, f.value)),
  ]);
}

/** `<table> <conditions>`. An empty condition would erase the table: refused here. */
export function encodeDeleteData(table: ZkC3Table, where: ZkC3Row): Buffer {
  if (!Object.keys(where).length) throw new ZkC3Error('invalid_argument');
  return Buffer.concat([Buffer.from([table.index]), condition(table, where)]);
}

export function encodeCount(table: ZkC3Table): Buffer {
  return Buffer.from([table.index, 0]);
}

/** Reply of 0x08 (direct or rebuilt from a buffer): header then `<len><bytes>` per field. */
export function decodeRecords(table: ZkC3Table, data: Buffer): ZkC3Row[] {
  if (data.length === 0) return [];
  if (data.length < 2 || data[0] !== table.index) throw new ZkC3Error('protocol');
  const count = data[1]!;
  if (data.length < 2 + count) throw new ZkC3Error('protocol');
  const fields = [...data.subarray(2, 2 + count)].map((id) => {
    const field = table.fields.find((f) => f.id === id);
    if (!field) throw new ZkC3Error('unsupported_layout');
    return field;
  });
  const rows: ZkC3Row[] = [];
  let p = 2 + count;
  while (p < data.length) {
    if (!fields.length) throw new ZkC3Error('protocol');
    const row: ZkC3Row = {};
    for (const field of fields) {
      const wide = field.type === 'B';
      if (p + (wide ? 2 : 1) > data.length) throw new ZkC3Error('protocol');
      const length = wide ? data.readUInt16LE(p) : data[p]!;
      p += wide ? 2 : 1;
      if (p + length > data.length) throw new ZkC3Error('protocol');
      const bytes = data.subarray(p, p + length);
      p += length;
      if (field.type === 'i') {
        if (length > 6) throw new ZkC3Error('protocol');
        row[field.name] = length ? bytes.readUIntLE(0, length) : 0;
      } else {
        row[field.name] = bytes.toString('utf8').split('\0')[0] ?? '';
      }
    }
    rows.push(row);
  }
  return rows;
}

/** 0x0D reply: `00 | total u32 | total u32 | checksum u32 | chunk size u32`. */
export function parseBufferInfo(data: Buffer): { total: number; chunkSize: number } {
  if (data.length < 17) throw new ZkC3Error('protocol');
  const total = data.readUInt32LE(1);
  const chunkSize = data.readUInt32LE(13);
  if (total > MAX_BUFFER || !chunkSize || chunkSize > 0xffff) throw new ZkC3Error('protocol');
  return { total, chunkSize };
}

// ---- users, doors, time ----

/** Doors 1-4 as the `AuthorizeDoorId` bitmask (door 1 = 1, door 2 = 2, door 3 = 4, door 4 = 8). */
export function doorMask(doors: readonly number[]): number {
  let mask = 0;
  for (const door of doors) {
    uint(door, 4);
    if (!door) throw new ZkC3Error('invalid_argument');
    mask |= 1 << (door - 1);
  }
  if (!mask) throw new ZkC3Error('invalid_argument');
  return mask;
}

/** Packed controller time (every month 31 days) to a controller-local wall clock. */
export function c3TimeToWall(value: number, timeZone: string): ZkWallTime {
  try {
    return decodeTime(value, timeZone);
  } catch (error) {
    throw new ZkC3Error(error instanceof ZkDeviceError ? 'protocol' : 'invalid_argument');
  }
}
export function wallToC3Time(local: string): number {
  try {
    return encodeTime(local);
  } catch {
    throw new ZkC3Error('invalid_argument');
  }
}

/** Binary GETRTLOG: 16-byte numeric PIN or 36-byte text PIN records.
 * Ambiguous lengths are refused rather than silently assigning an event to a
 * wrong PIN. The importer will recover from the durable transaction table.
 * Layout: https://github.com/Avataar120/pyzkaccess/blob/main/src/pyzkaccess_native/events.py
 */
export function decodeRtLog(data: Buffer, timeZone: string): ZkC3Transaction[] {
  if (!data.length) return [];
  const sizes = [16, 36].filter((size) => data.length % size === 0);
  if (sizes.length !== 1) throw new ZkC3Error('protocol');
  const size = sizes[0]!;
  const out: ZkC3Transaction[] = [];
  for (let offset = 0; offset < data.length; offset += size) {
    const row = data.subarray(offset, offset + size);
    const tail = size - 8;
    if (row[tail + 2] === 255) continue; // door/alarm status, not a transaction
    const textPin = size === 36 ? row.subarray(4, tail).toString('ascii').replace(/\0+$/, '') : '';
    if (size === 36 && !/^\d+$/.test(textPin)) throw new ZkC3Error('protocol');
    const pin = size === 16 ? row.readUInt32LE(4) : Number(textPin);
    if (!Number.isSafeInteger(pin) || pin > 0xffffffff) throw new ZkC3Error('protocol');
    const timeSecond = row.readUInt32LE(tail + 4);
    out.push({
      cardNumber: row.readUInt32LE(0),
      pin,
      verified: row[tail]!,
      doorId: row[tail + 1]!,
      eventType: row[tail + 2]!,
      inOutState: row[tail + 3]!,
      timeSecond,
      time: c3TimeToWall(timeSecond, timeZone),
    });
  }
  return out;
}
