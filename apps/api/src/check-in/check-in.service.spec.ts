import { describe, expect, it, vi } from 'vitest';
import { CheckInMethod } from '@fit/db';
import type { ActivityEvent } from '@fit/types';
import { CheckInService } from './check-in.service';
import type { AutomationExecutorService } from '../automation/automation-executor.service';
import type { TenantPrismaService } from '../common/prisma/tenant-prisma.service';
import type { TenantContext } from '../common/tenant/tenant.context';
import type { ActivityStreamService } from '../live/activity-stream.service';
import type { LoyaltyPointsService } from '../loyalty/loyalty-points.service';

const GYM_ID = 'gym-1';

/** A `MEMBER`-role membership as the reception lookups select it. */
function member() {
  return {
    id: 'gm-1',
    status: 'ACTIVE',
    user: { name: 'Ada Lovelace', email: 'ada@example.com' },
  };
}

/**
 * A queried check-in as every read/write selects it. `location` is typed nullable
 * only so a test can pin that `toRow` degrades to a null name rather than throwing;
 * the column is NOT NULL with `onDelete: Restrict`, so a real row always has one.
 */
interface CheckInRecordFixture {
  id: string;
  gymMemberId: string;
  method: CheckInMethod;
  checkedInAt: Date;
  checkedOutAt: Date | null;
  member: ReturnType<typeof member>;
  location: { name: string } | null;
}

/** A created `CheckIn` row as `recordCheckIn`'s create projects it. */
function createdCheckIn(method: CheckInMethod = CheckInMethod.MANUAL): CheckInRecordFixture {
  return {
    id: 'ci-1',
    gymMemberId: 'gm-1',
    method,
    checkedInAt: new Date('2026-07-04T10:00:00.000Z'),
    checkedOutAt: null,
    member: member(),
    location: { name: 'Vake' },
  };
}

function setup() {
  const gymMember = { findFirst: vi.fn().mockResolvedValue(member()) };
  // Typed narrowly enough that the assertions can read `data.locationId` / `where`
  // off `mock.calls` without casting through `any`.
  const checkIn = {
    create: vi
      .fn<(args: { data: { locationId: string | null } }) => Promise<CheckInRecordFixture>>()
      .mockResolvedValue(createdCheckIn()),
    findMany: vi
      .fn<(args: { where: Record<string, unknown> }) => Promise<unknown[]>>()
      .mockResolvedValue([]),
    count: vi
      .fn<(args: { where: Record<string, unknown> }) => Promise<number>>()
      .mockResolvedValue(1),
  };
  // The branch lookups `resolveArrivalBranch` makes: a named branch is validated
  // through the scoped client, an unnamed one falls back to `isDefault`. Both are
  // the same `location.findFirst`, so the mock answers off the `where` it is given.
  const location = {
    findFirst: vi.fn(
      ({
        where,
      }: {
        where: { id?: string; isDefault?: boolean };
      }): Promise<{ id: string } | null> =>
        Promise.resolve(where.isDefault ? { id: 'loc-default' } : { id: where.id! }),
    ),
  };
  const subscription = {
    findMany: vi.fn().mockResolvedValue([
      {
        status: 'ACTIVE',
        currentPeriodStart: new Date('2000-01-01T00:00:00.000Z'),
        currentPeriodEnd: new Date('2099-01-01T00:00:00.000Z'),
        plan: { name: 'Unlimited' },
      },
    ]),
  };
  const gym = { findUnique: vi.fn().mockResolvedValue({ settings: {} }) };
  const prisma = {
    client: { gymMember, checkIn, location, subscription, gym },
  } as unknown as TenantPrismaService;
  const tenant = { gymId: GYM_ID } as unknown as TenantContext;
  const activityStream = {
    publish: vi.fn<(gymId: string, event: ActivityEvent) => Promise<void>>().mockResolvedValue(),
  };
  const loyalty = {
    awardForCheckIn: vi.fn<() => Promise<void>>().mockResolvedValue(),
  };
  // `checkin_milestone` (T12.5) fires best-effort after the arrival is written.
  const automation = {
    dispatchForGym: vi.fn<(...args: unknown[]) => Promise<number>>(() => Promise.resolve(0)),
  };
  const service = new CheckInService(
    prisma,
    tenant,
    activityStream as unknown as ActivityStreamService,
    loyalty as unknown as LoyaltyPointsService,
    automation as unknown as AutomationExecutorService,
  );
  return {
    service,
    checkIn,
    gym,
    gymMember,
    location,
    subscription,
    activityStream,
    loyalty,
    automation,
  };
}

describe('CheckInService.recordCheckIn', () => {
  it('publishes the arrival to the live activity stream, tagged with the caller gym', async () => {
    const { service, activityStream } = setup();

    await service.recordCheckIn({ gymMemberId: 'gm-1', method: 'MANUAL' });

    expect(activityStream.publish).toHaveBeenCalledTimes(1);
    const [gymId, event] = activityStream.publish.mock.calls[0]!;
    expect(gymId).toBe(GYM_ID);
    expect(event).toEqual({
      id: 'checkin:ci-1',
      type: 'checkin',
      title: 'Checked in',
      detail: 'Front desk',
      memberId: 'gm-1',
      memberName: 'Ada Lovelace',
      amount: null,
      currency: null,
      at: '2026-07-04T10:00:00.000Z',
    } satisfies ActivityEvent);
  });

  it('labels the live event "QR scan" when the arrival was a QR check-in', async () => {
    const { service, checkIn, activityStream } = setup();
    checkIn.create.mockResolvedValueOnce(createdCheckIn(CheckInMethod.QR));

    await service.recordCheckIn({ gymMemberId: 'gm-1', method: 'QR' });

    expect(activityStream.publish.mock.calls[0]![1]).toMatchObject({ detail: 'QR scan' });
  });

  it('records a confirmed app opening with its branch and app method', async () => {
    const { service, checkIn, activityStream } = setup();
    checkIn.create.mockResolvedValueOnce(createdCheckIn(CheckInMethod.APP_DOOR));
    const result = await service.recordCheckIn(
      { gymMemberId: 'gm-1', method: 'MANUAL', locationId: 'loc-vake' },
      { appDoor: true },
    );
    expect(checkIn.create.mock.calls[0]![0].data).toMatchObject({
      method: CheckInMethod.APP_DOOR,
      locationId: 'loc-vake',
    });
    expect(result.checkIn.method).toBe('APP_DOOR');
    expect(activityStream.publish.mock.calls[0]![1]).toMatchObject({ detail: 'Mobile app' });
  });

  it('records a turnstile passage at the gate time, labelled "Turnstile"', async () => {
    const { service, checkIn, activityStream } = setup();
    checkIn.create.mockResolvedValueOnce(createdCheckIn(CheckInMethod.TURNSTILE));
    const at = new Date('2026-07-04T09:59:30.000Z');

    const result = await service.recordCheckIn(
      { gymMemberId: 'gm-1', method: 'MANUAL', locationId: 'loc-vake' },
      { turnstile: true, checkedInAt: at },
    );

    expect(checkIn.create.mock.calls[0]![0].data).toMatchObject({
      method: CheckInMethod.TURNSTILE,
      checkedInAt: at,
      locationId: 'loc-vake',
    });
    expect(result.checkIn.method).toBe('TURNSTILE');
    expect(activityStream.publish.mock.calls[0]![1]).toMatchObject({ detail: 'Turnstile' });
  });

  it('never lets the desk body choose TURNSTILE or the arrival time', async () => {
    const { service, checkIn } = setup();

    await service.recordCheckIn({ gymMemberId: 'gm-1', method: 'QR' });

    const data = checkIn.create.mock.calls[0]![0].data as Record<string, unknown>;
    expect(data.method).toBe(CheckInMethod.QR);
    expect(data).not.toHaveProperty('checkedInAt');
  });

  it('still resolves the check-in when the live publish rejects', async () => {
    const { service, activityStream } = setup();
    activityStream.publish.mockRejectedValueOnce(new Error('redis down'));

    await expect(
      service.recordCheckIn({ gymMemberId: 'gm-1', method: 'MANUAL' }),
    ).resolves.toMatchObject({ checkIn: { id: 'ci-1', name: 'Ada Lovelace' } });
  });
});

/** Let the fire-and-forget milestone count + dispatch settle. */
const flush = () => new Promise((resolve) => setImmediate(resolve));

describe('CheckInService.recordCheckIn — checkin_milestone (T12.5)', () => {
  it("passes the member's check-in count in this gym as the milestone", async () => {
    const { service, checkIn, automation } = setup();
    checkIn.count.mockResolvedValueOnce(10);

    await service.recordCheckIn({ gymMemberId: 'gm-1', method: 'MANUAL' });
    await flush();

    expect(checkIn.count).toHaveBeenCalledWith({ where: { gymId: GYM_ID, gymMemberId: 'gm-1' } });
    expect(automation.dispatchForGym).toHaveBeenCalledTimes(1);
    expect(automation.dispatchForGym).toHaveBeenCalledWith(GYM_ID, 'checkin_milestone', {
      entityId: 'gm-1',
      entityType: 'member',
      milestone: 10,
    });
  });

  it('still resolves the check-in when the count fails', async () => {
    const { service, checkIn, automation } = setup();
    checkIn.count.mockRejectedValueOnce(new Error('db hiccup'));

    await expect(
      service.recordCheckIn({ gymMemberId: 'gm-1', method: 'MANUAL' }),
    ).resolves.toMatchObject({ checkIn: { id: 'ci-1' } });
    await flush();
    expect(automation.dispatchForGym).not.toHaveBeenCalled();
  });

  it('dispatches nothing when the arrival could not be written', async () => {
    const { service, checkIn, automation } = setup();
    checkIn.create.mockRejectedValueOnce(new Error('insert failed'));

    await expect(service.recordCheckIn({ gymMemberId: 'gm-1', method: 'MANUAL' })).rejects.toThrow(
      'insert failed',
    );
    await flush();
    expect(checkIn.count).not.toHaveBeenCalled();
    expect(automation.dispatchForGym).not.toHaveBeenCalled();
  });
});

describe('CheckInService.recordCheckIn — the branch walked into', () => {
  it('stamps the branch the desk named, after validating it against the tenant', async () => {
    const { service, checkIn, location } = setup();

    await service.recordCheckIn({ gymMemberId: 'gm-1', method: 'MANUAL', locationId: 'loc-vake' });

    // Validated through the SCOPED client, so another gym's branch never matches.
    expect(location.findFirst).toHaveBeenCalledWith({
      where: { id: 'loc-vake' },
      select: { id: true },
    });
    expect(checkIn.create.mock.calls[0]![0].data).toMatchObject({ locationId: 'loc-vake' });
  });

  it("falls back to the gym's default branch when the body names none", async () => {
    const { service, checkIn, location } = setup();

    await service.recordCheckIn({ gymMemberId: 'gm-1', method: 'MANUAL' });

    expect(location.findFirst).toHaveBeenCalledWith({
      where: { isDefault: true },
      select: { id: true },
    });
    // The default branch, NOT null: an unattributed arrival is the hole Stage 3
    // closes, so the write path never re-opens it.
    expect(checkIn.create.mock.calls[0]![0].data).toMatchObject({ locationId: 'loc-default' });
  });

  it("never falls back to the member's HOME branch — a visit is an event at a place", async () => {
    const { service, checkIn, gymMember } = setup();
    // A member whose home branch is Saburtalo, checking in with no branch stated.
    gymMember.findFirst.mockResolvedValueOnce({ ...member(), locationId: 'loc-saburtalo' });

    await service.recordCheckIn({ gymMemberId: 'gm-1', method: 'MANUAL' });

    expect(checkIn.create.mock.calls[0]![0].data.locationId).toBe('loc-default');
    expect(checkIn.create.mock.calls[0]![0].data.locationId).not.toBe('loc-saburtalo');
  });

  it('404s an unknown or cross-tenant branch without recording the arrival', async () => {
    const { service, checkIn, location } = setup();
    location.findFirst.mockResolvedValueOnce(null);

    await expect(
      service.recordCheckIn({ gymMemberId: 'gm-1', method: 'MANUAL', locationId: 'loc-other-gym' }),
    ).rejects.toMatchObject({ response: { code: 'LOCATION_NOT_FOUND' } });
    expect(checkIn.create).not.toHaveBeenCalled();
  });

  it('400s when no branch is named and the gym has no default, without recording', async () => {
    const { service, checkIn, location } = setup();
    // `CheckIn.locationId` is NOT NULL — there is no unattributed arrival to fall back to.
    location.findFirst.mockResolvedValueOnce(null);

    await expect(
      service.recordCheckIn({ gymMemberId: 'gm-1', method: 'MANUAL' }),
    ).rejects.toMatchObject({ response: { code: 'DEFAULT_LOCATION_REQUIRED' } });
    expect(checkIn.create).not.toHaveBeenCalled();
  });

  it("carries the branch's name on the created row", async () => {
    const { service } = setup();

    const result = await service.recordCheckIn({ gymMemberId: 'gm-1', method: 'MANUAL' });

    expect(result.checkIn.locationName).toBe('Vake');
  });

  it('renders a missing branch as a null name rather than dropping the arrival', async () => {
    const { service, checkIn } = setup();
    // Defensive only: the FK is `Restrict`, so a branch with arrivals is never deleted.
    checkIn.create.mockResolvedValueOnce({ ...createdCheckIn(), location: null });

    const result = await service.recordCheckIn({ gymMemberId: 'gm-1', method: 'MANUAL' });

    expect(result.checkIn.locationName).toBeNull();
  });
});

describe('CheckInService.listToday', () => {
  it('narrows the feed to the branch people walked into', async () => {
    const { service, checkIn } = setup();

    await service.listToday({ locationId: 'loc-vake' });

    expect(checkIn.findMany.mock.calls[0]![0].where).toMatchObject({ locationId: 'loc-vake' });
  });

  it('leaves the where untouched with no branch, so every branch shows', async () => {
    const { service, checkIn } = setup();

    await service.listToday({});

    expect(checkIn.findMany.mock.calls[0]![0].where).not.toHaveProperty('locationId');
  });

  it("projects each row's branch name for the all-branches feed", async () => {
    const { service, checkIn } = setup();
    checkIn.findMany.mockResolvedValueOnce([
      createdCheckIn(),
      { ...createdCheckIn(), id: 'ci-2', location: { name: 'Saburtalo' } },
    ]);

    const { checkIns } = await service.listToday({});

    expect(checkIns.map((row) => row.locationName)).toEqual(['Vake', 'Saburtalo']);
  });
});

describe('CheckInService.getStats', () => {
  it('narrows every figure to one branch — the badge counts that branch alone', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-07-04T12:30:00.000Z'));
    try {
      const { service, checkIn } = setup();
      checkIn.findMany.mockResolvedValueOnce([
        { gymMemberId: 'gm-1', checkedInAt: new Date('2026-07-04T10:05:00.000Z') },
        { gymMemberId: 'gm-1', checkedInAt: new Date('2026-07-04T10:40:00.000Z') },
        { gymMemberId: 'gm-2', checkedInAt: new Date('2026-07-04T12:00:00.000Z') },
      ]);

      const stats = await service.getStats({ locationId: 'loc-vake' });

      expect(checkIn.findMany.mock.calls[0]![0].where).toMatchObject({ locationId: 'loc-vake' });
      // All four derive from the same filtered set: peak is the busiest hour AT the
      // branch. Only entries are recorded, so in-gym-now is who checked in within
      // the last hour: gm-2 at 12:00, not gm-1, whose latest entry is 10:40.
      expect(stats).toEqual({ checkedInToday: 3, inGymNow: 1, peakToday: 2, noShowsToday: 0 });
    } finally {
      vi.useRealTimers();
    }
  });

  it('counts members until their exit where the desk records exits', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-07-04T12:30:00.000Z'));
    try {
      const { service, checkIn, gym } = setup();
      gym.findUnique.mockResolvedValue({ settings: { reception: { cardDesk: true } } });
      checkIn.findMany.mockResolvedValueOnce([
        // In for two hours, still here.
        { gymMemberId: 'gm-1', checkedInAt: new Date('2026-07-04T10:30:00.000Z') },
        // Came later, already gone.
        {
          gymMemberId: 'gm-2',
          checkedInAt: new Date('2026-07-04T12:00:00.000Z'),
          checkedOutAt: new Date('2026-07-04T12:20:00.000Z'),
        },
        // Forgot to tap out this morning.
        { gymMemberId: 'gm-3', checkedInAt: new Date('2026-07-04T07:00:00.000Z') },
      ]);

      expect(await service.getStats({})).toMatchObject({ checkedInToday: 3, inGymNow: 1 });
    } finally {
      vi.useRealTimers();
    }
  });

  it('stays gym-wide with no branch', async () => {
    const { service, checkIn } = setup();

    await service.getStats({});

    expect(checkIn.findMany.mock.calls[0]![0].where).not.toHaveProperty('locationId');
  });
});

// A member may hold several plans at once; the best standing decides the door.
describe('CheckInService.getEligibility — several plans', () => {
  const sub = (status: string, end: string, name: string, start = '1999-01-01T00:00:00.000Z') => ({
    status,
    currentPeriodStart: new Date(start),
    currentPeriodEnd: new Date(end),
    plan: { name },
  });

  it('lets a member in on a running plan even when another is frozen or over', async () => {
    const ctx = setup();
    ctx.subscription.findMany.mockResolvedValueOnce([
      sub('FROZEN', '2099-03-01T00:00:00.000Z', 'Monthly'),
      sub('ACTIVE', '2099-01-01T00:00:00.000Z', 'Evening day pass'),
      sub('ACTIVE', '2000-01-01T00:00:00.000Z', 'Old weekly'),
    ]);

    const eligibility = await ctx.service.getEligibility('member-1');

    expect(eligibility).toMatchObject({ status: 'ACTIVE', planName: 'Evening day pass' });
  });

  it('is FROZEN when the only plan not over is frozen', async () => {
    const ctx = setup();
    ctx.subscription.findMany.mockResolvedValueOnce([
      sub('FROZEN', '2099-03-01T00:00:00.000Z', 'Monthly'),
      sub('ACTIVE', '2000-01-01T00:00:00.000Z', 'Old weekly'),
    ]);

    expect(await ctx.service.getEligibility('member-1')).toMatchObject({
      status: 'FROZEN',
      planName: 'Monthly',
    });
  });

  it('keeps the door shut on a membership bought for a later day', async () => {
    const ctx = setup();
    ctx.subscription.findMany.mockResolvedValueOnce([
      sub('ACTIVE', '2099-04-01T00:00:00.000Z', 'Later', '2099-03-01T00:00:00.000Z'),
      sub('ACTIVE', '2099-02-01T00:00:00.000Z', 'Promo', '2099-01-01T00:00:00.000Z'),
      sub('ACTIVE', '2000-01-01T00:00:00.000Z', 'Old weekly'),
    ]);

    expect(await ctx.service.getEligibility('member-1')).toMatchObject({
      status: 'UPCOMING',
      planName: 'Promo',
      startsAt: '2099-01-01T00:00:00.000Z',
    });
  });

  it('is EXPIRED when every plan is over', async () => {
    const ctx = setup();
    ctx.subscription.findMany.mockResolvedValueOnce([
      sub('ACTIVE', '2000-01-01T00:00:00.000Z', 'Old weekly'),
    ]);

    expect(await ctx.service.getEligibility('member-1')).toMatchObject({ status: 'EXPIRED' });
  });
});
