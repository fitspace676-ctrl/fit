import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Role } from '@fit/db';
import { DEFAULT_ZKTECO_SETTINGS } from '@fit/types';
import { asTenant, disconnect, prisma, resetDb, tenantPrisma } from '../test/integration-db';
import { TenantContext, type TenantState } from '../common/tenant/tenant.context';
import { CheckInService } from '../check-in/check-in.service';
import type { ActivityStreamService } from '../live/activity-stream.service';
import type { LoyaltyPointsService } from '../loyalty/loyalty-points.service';
import type { AutomationExecutorService } from '../automation/automation-executor.service';
import type { ZktecoIntegrationService } from '../integrations/zkteco/zkteco-integration.service';
import { RedisService } from '../redis/redis.service';
import { MeDoorService } from './me-door.service';

// Real Postgres, tenant extension, reception eligibility/recording and Redis Lua.
// Hardware alone is mocked; no real door is touched by these specs.
const redis = new RedisService();
const tenant = new TenantContext();
const checkIns = new CheckInService(
  { client: tenantPrisma },
  tenant,
  { publish: vi.fn().mockResolvedValue(undefined) } as unknown as ActivityStreamService,
  { awardForCheckIn: vi.fn().mockResolvedValue(undefined) } as unknown as LoyaltyPointsService,
  { dispatchForGym: vi.fn().mockResolvedValue(undefined) } as unknown as AutomationExecutorService,
);
const device = { openDoor: vi.fn().mockResolvedValue({ ok: true }) };
function makeService() {
  return new MeDoorService(
    { client: tenantPrisma },
    tenant,
    checkIns,
    device as unknown as ZktecoIntegrationService,
    redis,
  );
}
const service = makeService();
let state: TenantState;
let memberId: string;
let locationId: string;
const position = { latitude: 40, longitude: 30, accuracy: 10 };

describe('MeDoorService (Postgres + Redis)', () => {
  beforeEach(async () => {
    await resetDb();
    device.openDoor.mockReset().mockResolvedValue({ ok: true });
    const gym = await prisma.gym.create({
      data: { name: 'Door fixture', slug: 'door-fixture', mobileAppEnabled: true },
    });
    const location = await prisma.location.create({
      data: {
        gymId: gym.id,
        name: 'Main',
        isDefault: true,
        latitude: 40,
        longitude: 30,
      },
    });
    locationId = location.id;
    const user = await prisma.user.create({ data: { email: 'member@door-fixture.example' } });
    const member = await prisma.gymMember.create({
      data: { gymId: gym.id, userId: user.id, role: Role.MEMBER, locationId },
    });
    memberId = member.id;
    state = { gymId: gym.id, userId: user.id, role: Role.MEMBER, allowCrossTenant: false };
    await prisma.subscription.create({
      data: {
        gymId: gym.id,
        memberId,
        status: 'ACTIVE',
        currentPeriodEnd: new Date(Date.now() + 86400_000),
      },
    });
    await prisma.gymIntegration.create({
      data: {
        gymId: gym.id,
        provider: 'zkteco',
        enabled: true,
        verifiedAt: new Date(),
        secretCiphertext: 'fixture-only',
        settings: {
          connection: {
            connectionType: 'device',
            baseUrl: null,
            host: '203.0.113.1',
            port: 4370,
            deviceNumber: 1,
            recordSize: 72,
          },
          options: DEFAULT_ZKTECO_SETTINGS,
        },
      },
    });
  });
  afterEach(async () => {
    await redis.client.del(
      `member-door:${state.gymId}:${state.userId}:attempts`,
      `member-door:${state.gymId}:${memberId}:lease`,
    );
  });
  afterAll(async () => {
    await redis.onModuleDestroy();
    await disconnect();
  });

  it('creates exactly one APP_DOOR arrival visible in the reception today list', async () => {
    await asTenant(state, async () => {
      expect(await service.get()).toEqual({ visible: true });
      const result = await service.open(position);
      expect(result.opened).toBe(true);
      const today = await checkIns.listToday();
      expect(today.checkIns).toEqual([
        expect.objectContaining({
          id: result.checkInId,
          method: 'APP_DOOR',
          gymMemberId: memberId,
          locationName: 'Main',
        }),
      ]);
      await expect(service.open(position)).rejects.toMatchObject({
        response: { code: 'DOOR_RATE_LIMITED' },
      });
    });
    expect(device.openDoor).toHaveBeenCalledTimes(1);
    expect(await prisma.checkIn.count()).toBe(1);
    const audits = await prisma.auditLog.findMany({ where: { action: 'member.door_open' } });
    expect(audits).toHaveLength(2);
    expect(JSON.stringify(audits)).not.toContain('latitude');
  });

  it('serializes competing API instances through Redis', async () => {
    const second = makeService();
    const results = await asTenant(state, () =>
      Promise.allSettled([service.open(position), second.open(position)]),
    );
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(device.openDoor).toHaveBeenCalledTimes(1);
    expect(await prisma.checkIn.count()).toBe(1);
  });

  it('keeps the door shut for frozen memberships and distant positions', async () => {
    await prisma.subscription.updateMany({ where: { memberId }, data: { status: 'FROZEN' } });
    await expect(asTenant(state, () => service.open(position))).rejects.toMatchObject({
      response: { code: 'DOOR_MEMBERSHIP_INACTIVE' },
    });
    await prisma.subscription.updateMany({ where: { memberId }, data: { status: 'ACTIVE' } });
    await expect(
      asTenant(state, () => service.open({ ...position, latitude: 41 })),
    ).rejects.toMatchObject({ response: { code: 'DOOR_TOO_FAR' } });
    expect(device.openDoor).not.toHaveBeenCalled();
    expect(await prisma.checkIn.count()).toBe(0);
  });

  it('records no check-in when hardware refuses the command', async () => {
    device.openDoor.mockResolvedValue({ ok: false });
    await expect(asTenant(state, () => service.open(position))).rejects.toMatchObject({
      response: { code: 'DOOR_UNREACHABLE' },
    });
    expect(await prisma.checkIn.count()).toBe(0);
  });

  it('cannot borrow another gym membership from the same user', async () => {
    const otherGym = await prisma.gym.create({
      data: { name: 'Other', slug: 'other-door-fixture', mobileAppEnabled: true },
    });
    const otherState = { ...state, gymId: otherGym.id };
    expect(await asTenant(otherState, () => service.get())).toEqual({ visible: false });
    await expect(asTenant(otherState, () => service.open(position))).rejects.toMatchObject({
      response: { code: 'DOOR_DISABLED' },
    });
    await redis.client.del(`member-door:${otherGym.id}:${state.userId}:attempts`);
    expect(device.openDoor).not.toHaveBeenCalled();
  });
});
