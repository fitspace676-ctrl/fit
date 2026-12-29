/* eslint-disable @typescript-eslint/no-unsafe-assignment -- asymmetric matchers are typed any */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GymMemberStatus, SubscriptionStatus } from '@fit/db';
import { DEFAULT_ZKTECO_C3_SETTINGS, ZKTECO_CAPABILITIES, connectZktecoSchema } from '@fit/types';
import type { ZkbioClient } from '../zkbio/zkbio-client';
import type { ZkC3Client, ZkC3Session } from '../zkc3/zkc3-client';
import { ZkC3Error } from '../zkc3/zkc3-errors';
import type { ZkDeviceClient } from '../zkdevice/zkdevice-client';
import { coerceForType, readStored, unsupportedSetting } from './zkteco-config';
import {
  C3_CLOCK_AHEAD_MS,
  C3_FULL_READ_LIMITS,
  C3_FULL_READ_MS,
  ZktecoGateway,
  ZktecoUnavailableError,
  type MemberPush,
  type ZktecoTarget,
} from './zkteco-gateway';
import { desiredState } from './zkteco-member-sync.service';
import { toTarget } from './zkteco-targets.service';

// No socket here: the C3 client is a mock. Its wire behaviour is zkc3-client.spec.ts.
const now = new Date('2026-11-20T08:00:00.000Z');
const later = new Date('2026-12-20T08:00:00.000Z');
const earlier = new Date('2026-10-20T08:00:00.000Z');
const c3Target: Extract<ZktecoTarget, { type: 'c3' }> = {
  type: 'c3',
  c3: { host: '203.0.113.20', port: 4370, password: '' },
  options: { ...DEFAULT_ZKTECO_C3_SETTINGS, authorizeDoors: [1, 2] },
};
function push(overrides: Partial<MemberPush> = {}): MemberPush {
  return {
    pin: '20001',
    action: 'activate',
    name: 'ნინო ბერიძე',
    firstName: 'ნინო',
    lastName: 'ბერიძე',
    cardNumber: '123456',
    validFrom: earlier,
    validUntil: later,
    photo: null,
    previousState: 'none',
    ...overrides,
  };
}

function setup() {
  const session = {
    checkConnection: vi.fn().mockResolvedValue({ serialNumber: 'C3-SN' }),
    serialNumber: vi.fn().mockResolvedValue('C3-SN'),
    listPins: vi.fn().mockResolvedValue([]),
    upsertUser: vi.fn().mockResolvedValue(undefined),
    deleteUser: vi.fn().mockResolvedValue(undefined),
    countTransactions: vi.fn().mockResolvedValue(2),
    listTransactions: vi.fn().mockResolvedValue([]),
    readRtLog: vi.fn().mockResolvedValue([]),
  };
  const c3 = {
    checkConnection: vi.fn().mockResolvedValue({
      serialNumber: 'C3-SN',
      deviceName: 'C3-200',
      firmwareVersion: 'AC Ver 4.7',
      lockCount: 2,
      userCount: 5,
    }),
    listPins: vi.fn().mockResolvedValue([20001, 7]),
    openDoor: vi.fn().mockResolvedValue(undefined),
    withImportSession: vi.fn(async (_c: unknown, fn: (s: ZkC3Session) => Promise<unknown>) =>
      fn(session as unknown as ZkC3Session),
    ),
    withSession: vi.fn(async (_c: unknown, fn: (s: ZkC3Session) => Promise<unknown>) =>
      fn(session as unknown as ZkC3Session),
    ),
  };
  const gateway = new ZktecoGateway(
    {} as ZkbioClient,
    {} as ZkDeviceClient,
    c3 as unknown as ZkC3Client,
  );
  return { gateway, c3, session };
}
let ctx: ReturnType<typeof setup>;
beforeEach(() => {
  process.env.ZKTECO_C3_DURABLE_READ = 'on';
  ctx = setup();
});

describe('ZktecoGateway with a C3 controller', () => {
  it('reports the controller and its doors', async () => {
    expect(await ctx.gateway.check(c3Target)).toEqual({
      ok: true,
      device: {
        serialNumber: 'C3-SN',
        deviceName: 'C3-200',
        firmwareVersion: 'AC Ver 4.7',
        userCount: 5,
        userCapacity: null,
        doorCount: 2,
      },
    });
    const resources = await ctx.gateway.discover(c3Target);
    expect(resources.devices).toEqual([
      { sn: 'C3-SN', name: 'C3-200', module: 'controller', online: true },
    ]);
    expect(resources.doors.map((d) => d.id)).toEqual(['1', '2']);
  });
  it('reports a busy controller as busy', async () => {
    ctx.c3.checkConnection.mockRejectedValue(new ZkC3Error('busy'));
    expect(await ctx.gateway.check(c3Target)).toEqual({ ok: false, reason: 'busy' });
  });
  it('pushes card + PIN on the selected doors and deletes ended members', async () => {
    ctx.session.listPins.mockResolvedValue([20002]);
    const outcomes = await ctx.gateway.apply(
      c3Target,
      [push(), push({ pin: '20002', action: 'delete', previousState: 'active' })],
      now,
    );
    expect(outcomes).toEqual([
      { pin: '20001', ok: true },
      { pin: '20002', ok: true },
    ]);
    expect(ctx.session.upsertUser).toHaveBeenCalledWith({
      pin: 20001,
      cardNumber: 123456,
      doors: [1, 2],
      name: 'nino beridze',
    });
    expect(ctx.session.deleteUser).toHaveBeenCalledWith(20002);
    expect(ctx.c3.withSession).toHaveBeenCalledTimes(1);
  });
  it('never overwrites a PIN another program put on the controller', async () => {
    ctx.session.listPins.mockResolvedValue([20001]);
    expect(await ctx.gateway.apply(c3Target, [push()], now)).toEqual([
      { pin: '20001', ok: false, error: 'pin_conflict' },
    ]);
    expect(ctx.session.upsertUser).not.toHaveBeenCalled();
  });
  it('removes a member whose card is gone instead of pushing them without one', async () => {
    ctx.session.listPins.mockResolvedValue([20001]);
    expect(
      await ctx.gateway.apply(c3Target, [push({ cardNumber: null, previousState: 'active' })], now),
    ).toEqual([{ pin: '20001', ok: false, error: 'card_required' }]);
    expect(ctx.session.deleteUser).toHaveBeenCalledWith(20001);
  });
  it('keeps one member’s refusal to that member, and a lost connection for the batch', async () => {
    ctx.session.upsertUser.mockRejectedValueOnce(new ZkC3Error('rejected'));
    expect(await ctx.gateway.apply(c3Target, [push(), push({ pin: '20002' })], now)).toEqual([
      { pin: '20001', ok: false, error: 'rejected' },
      { pin: '20002', ok: true },
    ]);
    ctx.c3.withSession.mockRejectedValueOnce(new ZkC3Error('timeout'));
    await expect(ctx.gateway.apply(c3Target, [push()], now)).rejects.toEqual(
      new ZktecoUnavailableError('timeout'),
    );
  });
  it('lists remote PINs as strings', async () => {
    expect(await ctx.gateway.listRemotePins(c3Target, now)).toEqual(new Set(['20001', '7']));
  });
  it('imports entries with stable keys and polls RT even when the count changes', async () => {
    const at = (local: string) => ({ local, timeZone: 'Asia/Tbilisi' });
    const row = { cardNumber: 1, verified: 4, doorId: 1, inOutState: 0, timeSecond: 864000000 };
    ctx.session.listTransactions.mockResolvedValue([
      { ...row, pin: 20001, eventType: 0, time: at('2026-11-20T11:58:00') },
      { ...row, pin: 20002, eventType: 23, time: at('2026-11-20T11:58:10') },
      { ...row, pin: 20003, eventType: 0, inOutState: 1, time: at('2026-11-20T11:58:20') },
      { ...row, pin: 0, eventType: 8, time: at('2026-11-20T11:58:30') },
    ]);
    const batch = await ctx.gateway.readEvents(c3Target, null, now);
    expect(batch.events).toEqual([
      {
        key: 'c3:C3-SN:864000000:20001:1',
        pin: '20001',
        at: new Date('2026-11-20T07:58:00.000Z'),
        deviceSn: 'C3-SN',
      },
    ]);
    expect(batch.skipped).toBe(3);
    expect(batch.cursor).toMatch(new RegExp(`^c3:2:2026-11-20T11:58:30:${now.getTime()}:`));
    // A growing log must use RT, never trigger another full read.
    ctx.session.countTransactions.mockResolvedValue(46224);
    ctx.session.listTransactions.mockClear();
    const soon = new Date(now.getTime() + 60_000);
    expect(await ctx.gateway.readEvents(c3Target, batch.cursor, soon)).toEqual({
      events: [],
      skipped: 0,
      cursor: expect.stringMatching(new RegExp(`^c3:2:2026-11-20T11:58:30:${now.getTime()}:`)),
    });
    expect(ctx.session.listTransactions).not.toHaveBeenCalled();
    expect(ctx.session.readRtLog).toHaveBeenCalledWith('Asia/Tbilisi');
    // Same count but long after: read again (a full log overwrites its oldest rows).
    const late = new Date(now.getTime() + C3_FULL_READ_MS);
    await ctx.gateway.readEvents(c3Target, batch.cursor, late);
    expect(ctx.session.listTransactions).toHaveBeenCalledWith(
      'Asia/Tbilisi',
      '2026-11-20T11:48:30',
    );
  });
  it('repairs a consumed RT batch when persistence fails, even with no new timestamp', async () => {
    const first = await ctx.gateway.readEvents(c3Target, null, now);
    const consumed = await ctx.gateway.readEvents(
      c3Target,
      first.cursor,
      new Date(now.getTime() + 30_000),
    );
    expect(consumed.cursor).not.toBe(first.cursor);
    ctx.session.listTransactions.mockClear();
    // Caller still has first.cursor: the RT batch was not committed.
    await ctx.gateway.readEvents(c3Target, first.cursor, new Date(now.getTime() + 60_000));
    expect(ctx.session.listTransactions).toHaveBeenCalledTimes(1);
  });
  it('recovers after a partial RT failure without advancing past missing passes', async () => {
    const first = await ctx.gateway.readEvents(c3Target, null, now);
    ctx.session.readRtLog.mockRejectedValueOnce(new ZkC3Error('protocol'));
    await expect(
      ctx.gateway.readEvents(c3Target, first.cursor, new Date(now.getTime() + 30_000)),
    ).rejects.toBeInstanceOf(ZktecoUnavailableError);
    ctx.session.listTransactions.mockClear();
    ctx.session.listTransactions.mockResolvedValue([
      {
        cardNumber: 123,
        pin: 201,
        verified: 4,
        doorId: 1,
        eventType: 0,
        inOutState: 0,
        timeSecond: 864000001,
        time: { local: '2026-11-20T12:00:10', timeZone: 'Asia/Tbilisi' },
      },
    ]);
    const repaired = await ctx.gateway.readEvents(
      c3Target,
      first.cursor,
      new Date(now.getTime() + 60_000),
    );
    expect(repaired.events.map((e) => e.key)).toEqual(['c3:C3-SN:864000001:201:1']);
    expect(ctx.session.listTransactions).toHaveBeenCalledTimes(1);
  });
  it('repairs on restart and accepts a legacy cursor', async () => {
    await ctx.gateway.readEvents(c3Target, `c3:2:2026-11-20T11:58:30:${now.getTime()}`, now);
    expect(ctx.session.listTransactions).toHaveBeenCalled();
    expect(ctx.session.readRtLog).not.toHaveBeenCalled();
  });
  it('with durable reads off, only the real-time queue is read and an hours-old record is kept', async () => {
    delete process.env.ZKTECO_C3_DURABLE_READ;
    ctx.session.listTransactions.mockClear();
    ctx.session.countTransactions.mockClear();
    ctx.session.readRtLog.mockResolvedValueOnce([
      {
        cardNumber: 777,
        pin: 404,
        verified: 4,
        doorId: 1,
        eventType: 0,
        inOutState: 0,
        timeSecond: 864000404,
        time: { local: '2026-11-20T03:10:00', timeZone: 'Asia/Tbilisi' },
      },
    ]);
    const batch = await ctx.gateway.readEvents(c3Target, null, now);
    expect(batch.events.map((e) => e.pin)).toEqual(['404']);
    expect(ctx.session.listTransactions).not.toHaveBeenCalled();
    expect(ctx.session.countTransactions).not.toHaveBeenCalled();
    const later = new Date(now.getTime() + 20 * 60_000);
    const next = await ctx.gateway.readEvents(c3Target, batch.cursor, later);
    expect(next.events).toEqual([]);
    expect(ctx.session.listTransactions).not.toHaveBeenCalled();
  });
  it('periodic repair stays anchored to the full scan despite newer RT events', async () => {
    const first = await ctx.gateway.readEvents(c3Target, null, now);
    ctx.session.readRtLog.mockResolvedValueOnce([
      {
        cardNumber: 123,
        pin: 202,
        verified: 4,
        doorId: 1,
        eventType: 0,
        inOutState: 0,
        timeSecond: 864000002,
        time: { local: '2026-11-20T12:04:00', timeZone: 'Asia/Tbilisi' },
      },
    ]);
    const rt = await ctx.gateway.readEvents(
      c3Target,
      first.cursor,
      new Date(now.getTime() + 240_000),
    );
    ctx.session.listTransactions.mockClear();
    await ctx.gateway.readEvents(c3Target, rt.cursor, new Date(now.getTime() + C3_FULL_READ_MS));
    expect(ctx.session.listTransactions).toHaveBeenCalledWith(
      'Asia/Tbilisi',
      '2026-11-20T11:50:00',
    );
  });
  it('opens the chosen door once and maps failures', async () => {
    const door2 = { kind: 'door' as const, id: '2' };
    expect(await ctx.gateway.openDoor(c3Target, door2, 5)).toEqual({ ok: true });
    expect(ctx.c3.openDoor).toHaveBeenCalledWith(c3Target.c3, 2, 5);
    expect(await ctx.gateway.openDoor(c3Target, null, 5)).toEqual({
      ok: false,
      reason: 'no_door_selected',
    });
    expect(await ctx.gateway.openDoor(c3Target, { kind: 'gate', id: '1' }, 5)).toEqual({
      ok: false,
      reason: 'rejected',
    });
    ctx.c3.openDoor.mockRejectedValueOnce(new ZkC3Error('busy'));
    expect(await ctx.gateway.openDoor(c3Target, { kind: 'door', id: '1' }, 5)).toEqual({
      ok: false,
      reason: 'busy',
    });
    ctx.c3.openDoor.mockRejectedValueOnce(new ZkC3Error('timeout'));
    expect(await ctx.gateway.openDoor(c3Target, { kind: 'door', id: '1' }, 5)).toEqual({
      ok: false,
      reason: 'timeout',
    });
    expect(ctx.c3.openDoor).toHaveBeenCalledTimes(3);
  });
  it('whoIsInside is not offered', async () => {
    expect(await ctx.gateway.whoIsInside(c3Target, 'zone')).toEqual([]);
    expect(ZKTECO_CAPABILITIES.c3.whoIsInside).toBe(false);
  });
});

describe('C3 passages when the controller clock runs ahead', () => {
  const pass = (local: string, timeSecond: number, overrides: object = {}) => ({
    cardNumber: 1,
    pin: 301,
    verified: 4,
    doorId: 1,
    eventType: 0,
    inOutState: 0,
    timeSecond,
    time: { local, timeZone: 'Asia/Tbilisi' },
    ...overrides,
  });
  beforeEach(() => {
    delete process.env.ZKTECO_C3_DURABLE_READ;
    vi.useFakeTimers({ now });
  });
  afterEach(() => vi.useRealTimers());

  it('keeps a passage stamped after the poll began, at the time it was read', async () => {
    // Tbilisi is 12:00:00 at `now`; the controller says 12:00:09.
    ctx.session.readRtLog.mockResolvedValueOnce([pass('2026-11-20T12:00:09', 864000009)]);
    const batch = await ctx.gateway.readEvents(c3Target, null, now);
    expect(batch.events).toEqual([
      { key: 'c3:C3-SN:864000009:301:1', pin: '301', at: now, deviceSn: 'C3-SN' },
    ]);
    expect(batch.cursor).toMatch(/^c3:0:2026-11-20T12:00:00:/);
  });
  it('keeps the true time of a passage made while the poll was still running', async () => {
    ctx.session.readRtLog.mockImplementationOnce(() => {
      vi.setSystemTime(now.getTime() + 20_000);
      return Promise.resolve([pass('2026-11-20T12:00:09', 864000009)]);
    });
    const batch = await ctx.gateway.readEvents(c3Target, null, now);
    expect(batch.events.map((e) => e.at)).toEqual([new Date(now.getTime() + 9_000)]);
  });
  it('drops only a time that cannot be clock drift', async () => {
    expect(C3_CLOCK_AHEAD_MS).toBe(3_600_000);
    ctx.session.readRtLog.mockResolvedValueOnce([
      pass('2026-11-20T13:00:00', 1),
      pass('2026-11-20T13:00:01', 2),
    ]);
    const batch = await ctx.gateway.readEvents(c3Target, null, now);
    expect(batch.events.map((e) => e.key)).toEqual(['c3:C3-SN:1:301:1']);
  });
  it('reads the last three days from the table for a repair, never the queue', async () => {
    ctx.session.listTransactions.mockResolvedValueOnce([
      pass('2026-11-19T19:00:00', 10),
      pass('2026-11-19T20:00:00', 11, { inOutState: 1 }),
      pass('2026-11-19T20:10:00', 12, { eventType: 27 }),
    ]);
    const events = await ctx.gateway.readRepairEvents(c3Target, now);
    expect(events.map((e) => e.key)).toEqual(['c3:C3-SN:10:301:1']);
    expect(ctx.session.listTransactions).toHaveBeenCalledWith(
      'Asia/Tbilisi',
      '2026-11-17T12:00:00',
    );
    expect(ctx.session.readRtLog).not.toHaveBeenCalled();
    expect(ctx.c3.withImportSession).toHaveBeenCalledWith(
      c3Target.c3,
      expect.any(Function),
      C3_FULL_READ_LIMITS,
    );
    ctx.c3.withImportSession.mockRejectedValueOnce(new ZkC3Error('timeout'));
    await expect(ctx.gateway.readRepairEvents(c3Target, now)).rejects.toEqual(
      new ZktecoUnavailableError('timeout'),
    );
  });
});

describe('C3 settings and membership rules', () => {
  const facts = (status: SubscriptionStatus, card: string | null) => ({
    status: GymMemberStatus.ACTIVE,
    deletedAt: null,
    accessCardNumber: card,
    subscriptions: [{ status, currentPeriodStart: earlier, currentPeriodEnd: later }],
  });
  it('activates only members with a card, deletes on expiry and freeze', () => {
    const o = c3Target.options;
    expect(desiredState(facts(SubscriptionStatus.ACTIVE, '1'), o, 'c3', now).action).toBe(
      'activate',
    );
    expect(desiredState(facts(SubscriptionStatus.ACTIVE, null), o, 'c3', now).action).toBe(
      'delete',
    );
    expect(desiredState(facts(SubscriptionStatus.FROZEN, '1'), o, 'c3', now).action).toBe('delete');
    expect(desiredState(facts(SubscriptionStatus.EXPIRED, '1'), o, 'c3', now).action).toBe(
      'delete',
    );
    // The other types still ignore the card.
    const cardless = facts(SubscriptionStatus.ACTIVE, null);
    expect(desiredState(cardless, o, 'device', now).action).toBe('activate');
  });
  it('refuses what a C3 controller cannot do and coerces carried-over settings', () => {
    const o = DEFAULT_ZKTECO_C3_SETTINGS;
    expect(unsupportedSetting('c3', o)).toBeNull();
    expect(unsupportedSetting('c3', { ...o, syncCard: false })).toBe('syncCard');
    expect(unsupportedSetting('c3', { ...o, onExpiry: 'disable' })).toBe('onExpiry');
    expect(unsupportedSetting('c3', { ...o, checkInDoor: { kind: 'gate', id: '1' } })).toBe(
      'checkInDoor',
    );
    expect(unsupportedSetting('c3', { ...o, checkInDoor: { kind: 'door', id: '5' } })).toBe(
      'checkInDoor',
    );
    const coerced = coerceForType('c3', {
      ...o,
      syncPhoto: true,
      syncCard: false,
      onExpiry: 'remove_access',
      checkInDoor: { kind: 'door', id: 'D1' },
      insideZoneCode: 'z',
    });
    expect(unsupportedSetting('c3', coerced)).toBeNull();
    expect(coerced.checkInDoor).toEqual({ kind: 'door', id: '1' });
  });
  it('takes a C3 connection with a default port and an optional password', () => {
    expect(connectZktecoSchema.parse({ connectionType: 'c3', host: 'panel.example.ge' })).toEqual({
      connectionType: 'c3',
      host: 'panel.example.ge',
      port: 4370,
      commPassword: '',
    });
    expect(
      connectZktecoSchema.safeParse({ connectionType: 'c3', host: 'h', commPassword: 'a b' })
        .success,
    ).toBe(false);
    expect(ZKTECO_CAPABILITIES.c3).toMatchObject({
      onExpiry: ['delete'],
      syncPhoto: false,
      validityWindow: false,
      chooseDoor: true,
      authorizeDoors: true,
      cardRequired: true,
      deletesBiometrics: false,
    });
    expect(ZKTECO_CAPABILITIES.device.deletesBiometrics).toBe(true);
  });
  it('stores a C3 connection and resolves its target with the password', () => {
    const connection = {
      connectionType: 'c3' as const,
      baseUrl: null,
      host: '203.0.113.20',
      port: 4370,
      deviceNumber: null,
      recordSize: null,
    };
    const stored = readStored({ connection, options: {} });
    expect(stored.connection).toEqual(connection);
    expect(stored.options).toEqual(DEFAULT_ZKTECO_C3_SETTINGS);
    expect(toTarget(connection, 'pw', stored.options)).toEqual({
      type: 'c3',
      c3: { host: '203.0.113.20', port: 4370, password: 'pw' },
      options: DEFAULT_ZKTECO_C3_SETTINGS,
    });
  });
});
