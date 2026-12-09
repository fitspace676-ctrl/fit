import { describe, expect, it } from 'vitest';
import { ZkC3Error } from './zkc3-errors';
import {
  FrameDecoder,
  c3TimeToWall,
  crc16,
  decodeRecords,
  decodeRtLog,
  doorMask,
  encodeDeleteData,
  encodeFrame,
  encodeGetData,
  encodeOpenDoor,
  encodeSetData,
  errorCode,
  parseBufferInfo,
  parseParams,
  parseTableLayout,
  wallToC3Time,
} from './zkc3-protocol';

const LAYOUT = Buffer.from(
  [
    'user=1,UID=i1,CardNo=i2,Pin=i3,Password=s4,Group=i5,StartTime=i6,EndTime=i7,Name=s8,SuperAuthorize=i9',
    'userauthorize=2,Pin=i1,AuthorizeTimezoneId=i2,AuthorizeDoorId=i3',
    'transaction=5,Cardno=i1,Pin=i2,Verified=i3,DoorID=i4,EventType=i5,InOutState=i6,Time_second=i7',
  ].join('\r\n'),
);
const hex = (b: Buffer) => b.toString('hex');

describe('C3 framing', () => {
  it('uses CRC-16/ARC (check value 0xBB3D)', () => {
    expect(crc16(Buffer.from('123456789'))).toBe(0xbb3d);
  });
  it('frames AA ver cmd len data crc 55 with the CRC over ver..data', () => {
    const frame = encodeFrame(0x05, Buffer.from([1, 1, 1, 1, 0]));
    expect(frame[0]).toBe(0xaa);
    expect(frame[1]).toBe(0x01);
    expect(frame[2]).toBe(0x05);
    expect(frame.readUInt16LE(3)).toBe(5);
    expect(frame.readUInt16LE(10)).toBe(crc16(frame.subarray(1, 10)));
    expect(frame[12]).toBe(0x55);
  });
  it('decodes fragmented and coalesced frames, any reply version', () => {
    const a = encodeFrame(0xc8, Buffer.from([1, 2, 3]), 0);
    const b = encodeFrame(0xc9, Buffer.from([0xf3]), 0);
    const both = Buffer.concat([a, b]);
    const decoder = new FrameDecoder();
    expect(decoder.push(both.subarray(0, 4))).toEqual([]);
    const frames = decoder.push(both.subarray(4));
    expect(frames.map((f) => [f.version, f.command, hex(f.data)])).toEqual([
      [0, 0xc8, '010203'],
      [0, 0xc9, 'f3'],
    ]);
    expect(errorCode(frames[1]!.data)).toBe(-13);
  });
  it('refuses a bad CRC, a bad end byte and a missing start byte', () => {
    const frame = encodeFrame(0xc8, Buffer.from([1]));
    for (const index of [5, frame.length - 1, 0]) {
      const broken = Buffer.from(frame);
      broken[index] = broken[index]! ^ 0xff;
      expect(() => new FrameDecoder().push(broken)).toThrow(ZkC3Error);
    }
  });
});

describe('C3 tables', () => {
  const tables = parseTableLayout(LAYOUT);
  const user = tables.find((t) => t.name === 'user')!;
  it('reads the table layout', () => {
    expect(tables.map((t) => [t.name, t.index])).toEqual([
      ['user', 1],
      ['userauthorize', 2],
      ['transaction', 5],
    ]);
    expect(user.fields.find((f) => f.name === 'Name')).toEqual({ name: 'Name', type: 's', id: 8 });
  });
  it('encodes a user write exactly like the published capture', () => {
    // 01 04 03 02 04 08 | 02 83 03 | 00 | 00 | 07 "TEST899"
    const data = encodeSetData(user, { Pin: 899, CardNo: 0, Password: '', Name: 'TEST899' });
    expect(hex(data)).toBe('010403020408028303000007' + hex(Buffer.from('TEST899')));
  });
  it('encodes a delete and a filtered read by Pin', () => {
    expect(hex(encodeDeleteData(user, { Pin: 899 }))).toBe('0101030283' + '03');
    expect(hex(encodeGetData(user, ['Pin', 'CardNo'], { Pin: 899 }))).toBe(
      '010202030001030283' + '03',
    );
  });
  it('never sends a delete without a condition (it would erase the table)', () => {
    expect(() => encodeDeleteData(user, {})).toThrow(ZkC3Error);
  });
  it('matches field names regardless of case and refuses unknown ones', () => {
    expect(hex(encodeSetData(user, { pin: 1 }))).toBe('0101030101');
    expect(() => encodeSetData(user, { Fingerprint: 1 })).toThrow(ZkC3Error);
  });
  it('decodes records with zero-length integers and strings', () => {
    const data = Buffer.from([
      1,
      3,
      2,
      3,
      8,
      ...[3, 0x40, 0xe2, 0x01, 2, 0x21, 0x4e, 3, 0x41, 0x6e, 0x61],
      ...[0, 1, 0x05, 0],
    ]);
    expect(decodeRecords(user, data)).toEqual([
      { CardNo: 123456, Pin: 20001, Name: 'Ana' },
      { CardNo: 0, Pin: 5, Name: '' },
    ]);
    expect(decodeRecords(user, Buffer.alloc(0))).toEqual([]);
    expect(() => decodeRecords(user, Buffer.from([1, 1, 3, 4, 1]))).toThrow(ZkC3Error);
  });
  it('reads buffered transfer info', () => {
    const info = Buffer.alloc(17);
    info.writeUInt32LE(300, 1);
    info.writeUInt32LE(300, 5);
    info.writeUInt32LE(64, 13);
    expect(parseBufferInfo(info)).toEqual({ total: 300, chunkSize: 64 });
    expect(() => parseBufferInfo(Buffer.alloc(5))).toThrow(ZkC3Error);
  });
});

describe('C3 values', () => {
  it('reads comma- or tab-separated parameters', () => {
    expect(parseParams(Buffer.from('~SerialNumber=SN1,LockCount=2\tFirmVer=AC Ver 4.7\0'))).toEqual(
      { '~SerialNumber': 'SN1', LockCount: '2', FirmVer: 'AC Ver 4.7' },
    );
  });
  it('builds the door bitmask and the open-door control payload', () => {
    expect(doorMask([1])).toBe(1);
    expect(doorMask([1, 2])).toBe(3);
    expect(doorMask([4, 3, 2, 1])).toBe(15);
    expect(() => doorMask([])).toThrow(ZkC3Error);
    expect(() => doorMask([5])).toThrow(ZkC3Error);
    expect(hex(encodeOpenDoor(1, 5))).toBe('0101010500');
    expect(() => encodeOpenDoor(1, 255)).toThrow(ZkC3Error);
  });
  it('packs time with 31-day months (published example 864233860)', () => {
    expect(c3TimeToWall(864233860, 'Asia/Tbilisi')).toEqual({
      local: '2026-11-21T16:57:40',
      timeZone: 'Asia/Tbilisi',
    });
    expect(wallToC3Time('2026-11-21T16:57:40')).toBe(864233860);
  });
});

describe('C3 real-time logs', () => {
  const record = (size: number, event = 0) => {
    const row = Buffer.alloc(size);
    row.writeUInt32LE(12345, 0);
    if (size === 16) row.writeUInt32LE(201, 4);
    else row.write('201', 4, 'ascii');
    const tail = size - 8;
    row.set([4, 2, event, 0], tail);
    row.writeUInt32LE(wallToC3Time('2026-11-20T12:00:00'), tail + 4);
    return row;
  };
  it.each([16, 36])('decodes %i-byte events, omitting status records', (size) => {
    const rows = decodeRtLog(Buffer.concat([record(size), record(size, 255)]), 'Asia/Tbilisi');
    expect(rows).toEqual([
      {
        cardNumber: 12345,
        pin: 201,
        verified: 4,
        doorId: 2,
        eventType: 0,
        inOutState: 0,
        timeSecond: wallToC3Time('2026-11-20T12:00:00'),
        time: { local: '2026-11-20T12:00:00', timeZone: 'Asia/Tbilisi' },
      },
    ]);
  });
  it('rejects partial, ambiguous and nonnumeric records so catch-up can recover', () => {
    expect(decodeRtLog(Buffer.alloc(0), 'UTC')).toEqual([]);
    for (const data of [record(16).subarray(1), Buffer.alloc(144)]) {
      expect(() => decodeRtLog(data, 'UTC')).toThrow(ZkC3Error);
    }
    const invalid = record(36);
    invalid.write('abc', 4);
    expect(() => decodeRtLog(invalid, 'UTC')).toThrow(ZkC3Error);
  });
});
