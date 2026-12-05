import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_ZKTECO_SETTINGS } from '@fit/types';
import type { CheckInService } from '../check-in/check-in.service';
import type { TenantPrismaService } from '../common/prisma/tenant-prisma.service';
import type { TenantContext } from '../common/tenant/tenant.context';
import type { ZktecoIntegrationService } from '../integrations/zkteco/zkteco-integration.service';
import type { RedisService } from '../redis/redis.service';
import { distanceInMeters, MeDoorService } from './me-door.service';

const position = { latitude: 40, longitude: 30, accuracy: 10 };
const location = {
  id: 'branch',
  isDefault: true,
  status: 'ACTIVE',
  latitude: 40,
  longitude: 30,
  appDoorRadiusMeters: 100,
};
const settings = {
  connection: {
    connectionType: 'device',
    baseUrl: null,
    host: '203.0.113.1',
    port: 4370,
    deviceNumber: 1,
    recordSize: 72,
  },
  options: DEFAULT_ZKTECO_SETTINGS,
};
function setup() {
  const db = {
    gym: {
      findUnique: vi.fn().mockResolvedValue({ mobileAppEnabled: true, mobileAppFeatures: {} }),
    },
    gymIntegration: { findFirst: vi.fn().mockResolvedValue({ settings }) },
    gymMember: { findFirst: vi.fn().mockResolvedValue({ id: 'member', location }) },
    checkIn: { findFirst: vi.fn().mockResolvedValue(null) },
    auditLog: {
      create: vi.fn().mockResolvedValue({ id: 'attempt' }),
      update: vi.fn().mockResolvedValue({}),
    },
  };
  const checkIns = {
    getEligibility: vi.fn().mockResolvedValue({ status: 'ACTIVE' }),
    recordCheckIn: vi.fn().mockResolvedValue({ checkIn: { id: 'visit' } }),
  };
  const zkteco = { openDoor: vi.fn().mockResolvedValue({ ok: true }) };
  const redis = {
    client: {
      eval: vi.fn().mockResolvedValue([1, 60]),
      set: vi.fn().mockResolvedValue('OK'),
      ttl: vi.fn().mockResolvedValue(45),
    },
  };
  const tenant = { userId: 'user', gymId: 'gym', role: 'MEMBER' };
  const service = new MeDoorService(
    { client: db } as unknown as TenantPrismaService,
    tenant as unknown as TenantContext,
    checkIns as unknown as CheckInService,
    zkteco as unknown as ZktecoIntegrationService,
    redis as unknown as RedisService,
  );
  return { service, db, tenant, checkIns, zkteco, redis };
}

describe('MeDoorService', () => {
  it('only records a visit after the configured device confirms, using the session member', async () => {
    const c = setup();
    expect(await c.service.get()).toEqual({ visible: true });
    expect(await c.service.open(position)).toEqual({ opened: true, checkInId: 'visit' });
    expect(c.db.gymMember.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { userId: 'user', role: 'MEMBER', deletedAt: null } }),
    );
    expect(c.zkteco.openDoor).toHaveBeenCalledWith();
    expect(c.checkIns.recordCheckIn).toHaveBeenCalledWith(
      { gymMemberId: 'member', locationId: 'branch', method: 'MANUAL' },
      { appDoor: true },
    );
    expect(c.zkteco.openDoor.mock.invocationCallOrder[0]).toBeLessThan(
      c.checkIns.recordCheckIn.mock.invocationCallOrder[0]!,
    );
    expect(c.db.auditLog.update).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: {
          metadata: {
            reason: 'OPENED',
            opened: true,
            gymMemberId: 'member',
            checkInId: 'visit',
            distanceMeters: 0,
          },
        },
      }),
    );
  });

  it.each(['integration', 'feature', 'app'])(
    'hides and refuses when %s is disabled',
    async (disabled) => {
      const c = setup();
      if (disabled === 'integration') c.db.gymIntegration.findFirst.mockResolvedValue(null);
      if (disabled === 'feature')
        c.db.gym.findUnique.mockResolvedValue({
          mobileAppEnabled: true,
          mobileAppFeatures: { doorOpening: false },
        });
      if (disabled === 'app')
        c.db.gym.findUnique.mockResolvedValue({ mobileAppEnabled: false, mobileAppFeatures: {} });
      expect(await c.service.get()).toEqual({ visible: false });
      await expect(c.service.open(position)).rejects.toMatchObject({
        response: { code: 'DOOR_DISABLED' },
      });
      expect(c.zkteco.openDoor).not.toHaveBeenCalled();
    },
  );

  it.each([{ latitude: null }, { longitude: null }, { isDefault: false }, { status: 'INACTIVE' }])(
    'refuses an unconfigured or ambiguous branch %j',
    async (change) => {
      const c = setup();
      c.db.gymMember.findFirst.mockResolvedValue({
        id: 'member',
        location: { ...location, ...change },
      });
      expect(await c.service.get()).toEqual({ visible: false });
      await expect(c.service.open(position)).rejects.toMatchObject({
        response: { code: 'DOOR_LOCATION_UNCONFIGURED' },
      });
      expect(c.checkIns.getEligibility).not.toHaveBeenCalled();
      expect(c.zkteco.openDoor).not.toHaveBeenCalled();
    },
  );

  it('hides a ZKBio integration until a door has been selected', async () => {
    const c = setup();
    c.db.gymIntegration.findFirst.mockResolvedValue({
      settings: {
        connection: {
          connectionType: 'zkbio',
          baseUrl: 'https://bio.example.test',
          host: null,
          port: null,
          deviceNumber: null,
          recordSize: null,
        },
        options: DEFAULT_ZKTECO_SETTINGS,
      },
    });
    expect(await c.service.get()).toEqual({ visible: false });
    await expect(c.service.open(position)).rejects.toMatchObject({
      response: { code: 'DOOR_DISABLED' },
    });
  });

  it('refuses a configured door mapping that includes another branch', async () => {
    const c = setup();
    c.db.gymIntegration.findFirst.mockResolvedValue({
      settings: {
        ...settings,
        options: { ...DEFAULT_ZKTECO_SETTINGS, deviceLocations: { DEVICE: 'other-branch' } },
      },
    });
    expect(await c.service.get()).toEqual({ visible: false });
    await expect(c.service.open(position)).rejects.toMatchObject({
      response: { code: 'DOOR_LOCATION_UNCONFIGURED' },
    });
  });

  it.each(['EXPIRED', 'FROZEN'])(
    'reuses reception eligibility and rejects %s without opening',
    async (status) => {
      const c = setup();
      c.checkIns.getEligibility.mockResolvedValue({ status });
      await expect(c.service.open(position)).rejects.toMatchObject({
        response: { code: 'DOOR_MEMBERSHIP_INACTIVE' },
      });
      expect(c.checkIns.getEligibility).toHaveBeenCalledWith('member');
      expect(c.zkteco.openDoor).not.toHaveBeenCalled();
      expect(c.checkIns.recordCheckIn).not.toHaveBeenCalled();
    },
  );

  it('does not expose the door to staff sessions or absent members', async () => {
    const c = setup();
    c.tenant.role = 'OWNER';
    expect(await c.service.get()).toEqual({ visible: false });
    await expect(c.service.open(position)).rejects.toMatchObject({
      response: { code: 'DOOR_MEMBERSHIP_INACTIVE' },
    });
    expect(c.db.auditLog.create).toHaveBeenCalled();
    c.tenant.role = 'MEMBER';
    c.db.gymMember.findFirst.mockResolvedValue(null);
    await expect(c.service.open(position)).rejects.toMatchObject({
      response: { code: 'DOOR_MEMBERSHIP_INACTIVE' },
    });
    expect(c.zkteco.openDoor).not.toHaveBeenCalled();
  });

  it('refuses far away positions, auditing distance but never coordinates', async () => {
    const c = setup();
    await expect(c.service.open({ ...position, latitude: 41 })).rejects.toMatchObject({
      response: { code: 'DOOR_TOO_FAR' },
    });
    const audit = JSON.stringify(c.db.auditLog.update.mock.calls);
    expect(audit).toContain('distanceMeters');
    expect(audit).not.toContain('latitude');
    expect(audit).not.toContain('longitude');
    expect(c.zkteco.openDoor).not.toHaveBeenCalled();
  });

  it('accepts a near-boundary position only within capped accuracy', async () => {
    const c = setup();
    // Approximately 111 metres from the branch, within 100 + 20 metres.
    await expect(
      c.service.open({ ...position, latitude: 40.001, accuracy: 20 }),
    ).resolves.toMatchObject({ opened: true });
  });

  it('rejects kilometre-scale accuracy even at the exact coordinates', async () => {
    const c = setup();
    await expect(c.service.open({ ...position, accuracy: 5000 })).rejects.toMatchObject({
      response: { code: 'DOOR_LOCATION_INACCURATE' },
    });
    expect(c.zkteco.openDoor).not.toHaveBeenCalled();
  });

  it.each([
    { ...position, accuracy: -1 },
    { ...position, latitude: 91 },
    { ...position, longitude: NaN },
    { ...position, accuracy: Infinity },
    { ...position, gymMemberId: 'another' },
    {},
    null,
  ])('audits malformed input and rejects client identity %j', async (body) => {
    const c = setup();
    await expect(c.service.open(body)).rejects.toMatchObject({
      response: { code: 'DOOR_INVALID_LOCATION' },
    });
    expect(c.db.auditLog.update).toHaveBeenCalled();
    expect(c.zkteco.openDoor).not.toHaveBeenCalled();
  });

  it('backs the cooldown with durable check-in history', async () => {
    const c = setup();
    c.db.checkIn.findFirst.mockResolvedValue({ checkedInAt: new Date() });
    await expect(c.service.open(position)).rejects.toMatchObject({
      response: { code: 'DOOR_RATE_LIMITED', retryAfterSeconds: 60 },
    });
    expect(c.zkteco.openDoor).not.toHaveBeenCalled();
  });

  it('rejects a sixth attempt in a minute', async () => {
    const c = setup();
    c.redis.client.eval.mockResolvedValue([6, 32]);
    await expect(c.service.open(position)).rejects.toMatchObject({
      response: { code: 'DOOR_RATE_LIMITED', retryAfterSeconds: 32 },
    });
    expect(c.zkteco.openDoor).not.toHaveBeenCalled();
  });

  it('only admits one concurrent request across service instances', async () => {
    const c = setup();
    let claimed = false;
    c.redis.client.set.mockImplementation(() => {
      if (claimed) return Promise.resolve(null);
      claimed = true;
      return Promise.resolve('OK');
    });
    const results = await Promise.allSettled([c.service.open(position), c.service.open(position)]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(c.zkteco.openDoor).toHaveBeenCalledTimes(1);
    expect(c.checkIns.recordCheckIn).toHaveBeenCalledTimes(1);
  });

  it.each(['refused', 'throws'])(
    'never records a visit for an unconfirmed device result (%s)',
    async (mode) => {
      const c = setup();
      if (mode === 'refused') c.zkteco.openDoor.mockResolvedValue({ ok: false });
      else c.zkteco.openDoor.mockRejectedValue(new Error('network'));
      await expect(c.service.open(position)).rejects.toMatchObject({
        response: { code: 'DOOR_UNREACHABLE' },
      });
      expect(c.checkIns.recordCheckIn).not.toHaveBeenCalled();
      // Ambiguous device failures retain the reservation and are never retried.
      expect(c.redis.client.set).toHaveBeenCalledTimes(1);
    },
  );

  it('fails closed when audit or Redis is unavailable before the command', async () => {
    const c = setup();
    c.redis.client.eval.mockRejectedValueOnce(new Error('redis'));
    await expect(c.service.open(position)).rejects.toMatchObject({
      response: { code: 'DOOR_UNAVAILABLE' },
    });
    c.db.auditLog.create.mockRejectedValueOnce(new Error('db'));
    await expect(c.service.open(position)).rejects.toMatchObject({
      response: { code: 'DOOR_UNAVAILABLE' },
    });
    expect(c.zkteco.openDoor).not.toHaveBeenCalled();
  });

  it('still records a confirmed opening if Redis fails after the command', async () => {
    const c = setup();
    c.redis.client.eval.mockResolvedValueOnce([1, 60]).mockRejectedValueOnce(new Error('redis'));
    await expect(c.service.open(position)).resolves.toMatchObject({ opened: true });
    expect(c.checkIns.recordCheckIn).toHaveBeenCalledTimes(1);
  });

  it('reports an opened door with failed recording distinctly and audits it', async () => {
    const c = setup();
    c.checkIns.recordCheckIn.mockRejectedValueOnce(new Error('db'));
    await expect(c.service.open(position)).rejects.toMatchObject({
      response: { code: 'DOOR_CHECK_IN_FAILED' },
    });
    expect(c.db.auditLog.update).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: {
          metadata: {
            reason: 'DOOR_CHECK_IN_FAILED',
            opened: true,
            gymMemberId: 'member',
            distanceMeters: 0,
          },
        },
      }),
    );
  });
});

describe('distanceInMeters', () => {
  it('handles the antimeridian and antipodes without NaN', () => {
    expect(distanceInMeters(0, 0, 0, 0)).toBe(0);
    expect(distanceInMeters(0, 179.9999, 0, -179.9999)).toBeLessThan(25);
    expect(distanceInMeters(0, 0, 0, 180)).toBeCloseTo(Math.PI * 6_371_000, 1);
  });
});
