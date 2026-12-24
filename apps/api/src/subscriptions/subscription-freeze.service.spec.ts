import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ConflictException,
  ForbiddenException,
  type HttpException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { SubscriptionStatus } from '@fit/db';
import type { FreezeSubscriptionData } from '@fit/types';
import { SubscriptionFreezeService } from './subscription-freeze.service';
import type { TenantPrismaService } from '../common/prisma/tenant-prisma.service';
import type { TenantContext } from '../common/tenant/tenant.context';
import type { AutomationExecutorService } from '../automation/automation-executor.service';

/** A subscription row as the freeze/unfreeze projections select it. */
interface SubscriptionRecord {
  id: string;
  memberId: string;
  planId: string | null;
  member: { userId: string };
  status: SubscriptionStatus;
  freezeDaysUsed: number;
  freezeDaysCharged: number;
  frozenAt: Date | null;
  frozenUntil: Date | null;
  currentPeriodEnd: Date;
  plan: { freezeDaysPerPeriod: number } | null;
}

/** The `metadata` of the last audit row a mocked `auditLog.create` was asked to write. */
function auditMetadata(create: { mock: { calls: unknown[][] } }): unknown {
  const arg = create.mock.calls.at(-1)?.[0] as { data?: { metadata?: unknown } } | undefined;
  return arg?.data?.metadata;
}

const subscription = (over?: Partial<SubscriptionRecord>): SubscriptionRecord => ({
  id: 'sub-1',
  memberId: 'member-1',
  planId: 'plan-1',
  member: { userId: 'member-user-1' },
  status: SubscriptionStatus.ACTIVE,
  freezeDaysUsed: 0,
  freezeDaysCharged: 0,
  frozenAt: null,
  frozenUntil: null,
  currentPeriodEnd: new Date('2026-07-01T00:00:00.000Z'),
  plan: { freezeDaysPerPeriod: 14 },
  ...over,
});

function setup(overrides?: {
  member?: { id: string } | null;
  subscription?: SubscriptionRecord | null;
  gymSettings?: unknown;
  /** Rows the freeze claim matched. `0` is the lost race. */
  claimCount?: number;
  /** What the row looks like on the re-read after a claim that did not land. */
  afterRace?: SubscriptionRecord | null;
  /** Memberships bought to follow this one (none by default). */
  upcoming?: {
    id: string;
    planId: string | null;
    currentPeriodStart: Date;
    currentPeriodEnd: Date;
  }[];
}) {
  const memberFindFirst = vi.fn(() =>
    Promise.resolve(overrides?.member === undefined ? { id: 'member-1' } : overrides.member),
  );
  const initial = overrides?.subscription === undefined ? subscription() : overrides.subscription;
  let reads = 0;
  // The first read is the one the flow judges; a second read only happens when the
  // claim lost the race, and then it must be able to show the state that beat it.
  const subscriptionFindFirst = vi.fn(() =>
    Promise.resolve(
      reads++ === 0 || overrides?.afterRace === undefined ? initial : overrides.afterRace,
    ),
  );
  const subscriptionUpdate = vi.fn((args: { data: Record<string, unknown> }) =>
    Promise.resolve(args),
  );
  const subscriptionUpdateMany = vi.fn((_args: { where: unknown; data: unknown }) =>
    Promise.resolve({ count: overrides?.claimCount ?? 1 }),
  );
  const gymFindFirst = vi.fn(() => Promise.resolve({ settings: overrides?.gymSettings ?? null }));

  const auditCreate = vi.fn(() => Promise.resolve({}));
  const client: Record<string, unknown> = {
    auditLog: { create: auditCreate },
    gymMember: { findFirst: memberFindFirst },
    subscription: {
      findFirst: subscriptionFindFirst,
      update: subscriptionUpdate,
      updateMany: subscriptionUpdateMany,
      // Nothing bought to follow it, unless a test says so.
      findMany: vi.fn(() => Promise.resolve(overrides?.upcoming ?? [])),
    },
    gym: { findFirst: gymFindFirst },
    // Interactive transaction: run the callback against the same scoped client.
    $transaction: (cb: (tx: unknown) => unknown) => cb(client),
  };

  const prisma = { client } as unknown as TenantPrismaService;
  const tenant = { userId: 'user-1', gymId: 'gym-1' } as unknown as TenantContext;
  const dispatchForGym = vi
    .fn<(gymId: string, trigger: string, ctx: unknown) => Promise<number>>()
    .mockResolvedValue(1);
  const automation = { dispatchForGym } as unknown as AutomationExecutorService;

  return {
    service: new SubscriptionFreezeService(prisma, tenant, automation),
    dispatchForGym,
    auditCreate,
    memberFindFirst,
    subscriptionFindFirst,
    subscriptionUpdate,
    subscriptionUpdateMany,
    gymFindFirst,
  };
}

const freezeInput = (over?: Partial<FreezeSubscriptionData>): FreezeSubscriptionData => ({
  startDate: '2026-06-10T00:00:00.000Z',
  durationDays: 10,
  ...over,
});

/** Run `promise`, returning the rejection so a test can assert on its type + code. */
async function rejection(promise: Promise<unknown>): Promise<HttpException> {
  return promise.then(
    () => {
      throw new Error('Expected the call to reject, but it resolved');
    },
    (error: HttpException) => error,
  );
}

afterEach(() => {
  vi.useRealTimers();
});

describe('SubscriptionFreezeService.freeze', () => {
  it('freezes an active subscription, stamping the dates and committing the days', async () => {
    const { service, subscriptionUpdateMany } = setup();

    const result = await service.freeze('sub-1', freezeInput({ durationDays: 10 }));

    expect(result).toEqual({ frozenUntil: '2026-06-20T00:00:00.000Z' });
    expect(subscriptionUpdateMany.mock.calls[0]?.[0]?.data).toMatchObject({
      status: SubscriptionStatus.FROZEN,
      frozenAt: new Date('2026-06-10T00:00:00.000Z'),
      frozenUntil: new Date('2026-06-20T00:00:00.000Z'),
      freezeDaysUsed: { increment: 10 },
      // Remembered, so resuming early can give the unused days back.
      freezeDaysCharged: 10,
    });
  });

  /**
   * The shape is the guarantee: the cap has to be a predicate the database
   * evaluates against the live row, because the `freezeDaysUsed` this request read
   * may already be stale by the time it writes. Asserting it here catches a
   * regression to `used + durationDays` without needing a database; that the bound
   * actually holds under real concurrency is proved in
   * `subscription-freeze-concurrency.int-spec.ts`.
   */
  it('claims the allowance with the cap inside the statement, not a computed total', async () => {
    // cap 14, 4 already used, asking for 10 → the claim may only land while no more
    // than 4 days are on the row (14 - 10).
    const { service, subscriptionUpdateMany } = setup({
      subscription: subscription({ freezeDaysUsed: 4, plan: { freezeDaysPerPeriod: 14 } }),
    });

    await service.freeze('sub-1', freezeInput({ durationDays: 10 }));

    expect(subscriptionUpdateMany.mock.calls[0]?.[0]?.where).toMatchObject({
      id: 'sub-1',
      // Pinned to the status the state machine judged, so a subscription frozen by
      // a concurrent request cannot be frozen a second time.
      status: SubscriptionStatus.ACTIVE,
      freezeDaysUsed: { lte: 4 },
    });
  });

  it('rejects a freeze that exceeds the plan allowance with the remaining days', async () => {
    // cap 14, 10 already used → only 4 left, asking for 5 → 422 remainingDays:4.
    const { service, subscriptionUpdateMany } = setup({
      subscription: subscription({ freezeDaysUsed: 10, plan: { freezeDaysPerPeriod: 14 } }),
    });

    const error = await rejection(service.freeze('sub-1', freezeInput({ durationDays: 5 })));

    expect(error).toBeInstanceOf(UnprocessableEntityException);
    expect(error.getResponse()).toMatchObject({
      code: 'EXCEEDS_FREEZE_ALLOWANCE',
      remainingDays: 4,
    });
    expect(subscriptionUpdateMany).not.toHaveBeenCalled();
  });

  it('refuses the freeze when the claim loses the race, with the allowance now left', async () => {
    // Both requests read `freezeDaysUsed: 0` against a cap of 14 and both passed the
    // check; the other one committed 10 days first, so this claim matches nothing.
    const { service, subscriptionUpdate } = setup({
      subscription: subscription({ freezeDaysUsed: 0, plan: { freezeDaysPerPeriod: 14 } }),
      claimCount: 0,
      afterRace: subscription({ status: SubscriptionStatus.ACTIVE, freezeDaysUsed: 10 }),
    });

    const error = await rejection(service.freeze('sub-1', freezeInput({ durationDays: 10 })));

    expect(error).toBeInstanceOf(UnprocessableEntityException);
    expect(error.getResponse()).toMatchObject({
      code: 'EXCEEDS_FREEZE_ALLOWANCE',
      // The honest figure after the winner's 10 days, not the 14 this request read.
      remainingDays: 4,
    });
    // Nothing was written: the loser is refused, never silently ignored.
    expect(subscriptionUpdate).not.toHaveBeenCalled();
  });

  it('reports ALREADY_FROZEN when the race was lost to a concurrent freeze', async () => {
    const { service } = setup({
      claimCount: 0,
      afterRace: subscription({ status: SubscriptionStatus.FROZEN, freezeDaysUsed: 10 }),
    });

    const error = await rejection(service.freeze('sub-1', freezeInput({ durationDays: 3 })));

    expect(error).toBeInstanceOf(ConflictException);
    expect(error.getResponse()).toMatchObject({ code: 'ALREADY_FROZEN' });
  });

  it('404s when the subscription is gone by the time the claim runs', async () => {
    const { service } = setup({ claimCount: 0, afterRace: null });

    await expect(service.freeze('sub-1', freezeInput())).rejects.toBeInstanceOf(NotFoundException);
  });

  it("rejects a freeze shorter than the gym's minimum (422 BELOW_MIN_FREEZE_DAYS)", async () => {
    const { service, subscriptionUpdateMany } = setup({
      gymSettings: { freeze: { minFreezeDays: 7 } },
    });

    const error = await rejection(service.freeze('sub-1', freezeInput({ durationDays: 3 })));

    expect(error).toBeInstanceOf(UnprocessableEntityException);
    expect(error.getResponse()).toMatchObject({ code: 'BELOW_MIN_FREEZE_DAYS', minFreezeDays: 7 });
    expect(subscriptionUpdateMany).not.toHaveBeenCalled();
  });

  it("rejects a freeze longer than the gym's maximum (422 EXCEEDS_MAX_FREEZE_DAYS)", async () => {
    const { service, subscriptionUpdateMany } = setup({
      subscription: subscription({ plan: { freezeDaysPerPeriod: 90 } }),
      gymSettings: { freeze: { maxFreezeDays: 14 } },
    });

    const error = await rejection(service.freeze('sub-1', freezeInput({ durationDays: 30 })));

    expect(error).toBeInstanceOf(UnprocessableEntityException);
    expect(error.getResponse()).toMatchObject({
      code: 'EXCEEDS_MAX_FREEZE_DAYS',
      maxFreezeDays: 14,
    });
    expect(subscriptionUpdateMany).not.toHaveBeenCalled();
  });

  it('allows a freeze within the gym min/max window', async () => {
    const { service, subscriptionUpdateMany } = setup({
      gymSettings: { freeze: { minFreezeDays: 5, maxFreezeDays: 30 } },
    });

    await service.freeze('sub-1', freezeInput({ durationDays: 10 }));

    expect(subscriptionUpdateMany).toHaveBeenCalled();
  });

  it('rejects re-freezing an already-frozen subscription (409 ALREADY_FROZEN)', async () => {
    const { service } = setup({
      subscription: subscription({ status: SubscriptionStatus.FROZEN }),
    });

    const error = await rejection(service.freeze('sub-1', freezeInput()));

    expect(error).toBeInstanceOf(ConflictException);
    expect(error.getResponse()).toMatchObject({ code: 'ALREADY_FROZEN' });
  });

  it('rejects freezing a non-active subscription (409 SUBSCRIPTION_NOT_FREEZABLE)', async () => {
    const { service } = setup({
      subscription: subscription({ status: SubscriptionStatus.PAST_DUE }),
    });

    const error = await rejection(service.freeze('sub-1', freezeInput()));

    expect(error).toBeInstanceOf(ConflictException);
    expect(error.getResponse()).toMatchObject({ code: 'SUBSCRIPTION_NOT_FREEZABLE' });
  });

  it('404s an unknown / cross-member subscription', async () => {
    const { service } = setup({ subscription: null });

    await expect(service.freeze('missing', freezeInput())).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('403s a caller who is not a member of the gym', async () => {
    const { service } = setup({ member: null });

    await expect(service.freeze('sub-1', freezeInput())).rejects.toBeInstanceOf(ForbiddenException);
  });
});

describe('SubscriptionFreezeService.unfreeze', () => {
  it('extends the period by the days actually spent frozen on an early unfreeze', async () => {
    // Frozen for 10 booked days but resumed after 3 → period end moves out by 3 days.
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-06-13T00:00:00.000Z'));
    const { service, subscriptionUpdateMany } = setup({
      subscription: subscription({
        status: SubscriptionStatus.FROZEN,
        frozenAt: new Date('2026-06-10T00:00:00.000Z'),
        frozenUntil: new Date('2026-06-20T00:00:00.000Z'),
        currentPeriodEnd: new Date('2026-07-01T00:00:00.000Z'),
      }),
    });

    const result = await service.unfreeze('sub-1');

    expect(result).toEqual({ newPeriodEnd: '2026-07-04T00:00:00.000Z' });
    expect(subscriptionUpdateMany.mock.calls[0]?.[0]?.data).toMatchObject({
      status: SubscriptionStatus.ACTIVE,
      frozenAt: null,
      frozenUntil: null,
      currentPeriodEnd: new Date('2026-07-04T00:00:00.000Z'),
    });
  });

  it('credits the full booked duration when resumed at/after the scheduled end', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-06-25T00:00:00.000Z'));
    const { service, subscriptionUpdateMany } = setup({
      subscription: subscription({
        status: SubscriptionStatus.FROZEN,
        frozenAt: new Date('2026-06-10T00:00:00.000Z'),
        frozenUntil: new Date('2026-06-20T00:00:00.000Z'),
        currentPeriodEnd: new Date('2026-07-01T00:00:00.000Z'),
      }),
    });

    const result = await service.unfreeze('sub-1');

    expect(result).toEqual({ newPeriodEnd: '2026-07-11T00:00:00.000Z' });
    expect(subscriptionUpdateMany.mock.calls[0]?.[0]?.data).toMatchObject({
      currentPeriodEnd: new Date('2026-07-11T00:00:00.000Z'),
    });
  });

  it('gives back the allowance days an early unfreeze did not use', async () => {
    // A member booked 10 days (charged 10) and came back after 3: 7 days return.
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-06-13T00:00:00.000Z'));
    const { service, subscriptionUpdateMany } = setup({
      subscription: subscription({
        status: SubscriptionStatus.FROZEN,
        frozenAt: new Date('2026-06-10T00:00:00.000Z'),
        frozenUntil: new Date('2026-06-20T00:00:00.000Z'),
        freezeDaysUsed: 10,
        freezeDaysCharged: 10,
      }),
    });

    await service.unfreeze('sub-1');

    expect(subscriptionUpdateMany).toHaveBeenCalledWith({
      where: {
        id: 'sub-1',
        status: SubscriptionStatus.FROZEN,
        frozenAt: new Date('2026-06-10T00:00:00.000Z'),
        freezeDaysUsed: { gte: 7 },
      },
      data: {
        status: SubscriptionStatus.ACTIVE,
        frozenAt: null,
        frozenUntil: null,
        currentPeriodEnd: new Date('2026-07-04T00:00:00.000Z'),
        freezeDaysCharged: 0,
        freezeDaysUsed: { decrement: 7 },
      },
    });
  });

  it('gives nothing back once the freeze has run its full course', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-06-25T00:00:00.000Z'));
    const { service, subscriptionUpdateMany } = setup({
      subscription: subscription({
        status: SubscriptionStatus.FROZEN,
        frozenAt: new Date('2026-06-10T00:00:00.000Z'),
        frozenUntil: new Date('2026-06-20T00:00:00.000Z'),
        freezeDaysUsed: 10,
        freezeDaysCharged: 10,
      }),
    });

    await service.unfreeze('sub-1');

    const data = subscriptionUpdateMany.mock.calls[0]?.[0]?.data as Record<string, unknown>;
    expect(data).not.toHaveProperty('freezeDaysUsed');
    expect(data).toMatchObject({ freezeDaysCharged: 0 });
  });

  it('gives nothing back for a pause that took no allowance (a staff grant or an import)', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-06-13T00:00:00.000Z'));
    const { service, subscriptionUpdateMany } = setup({
      subscription: subscription({
        status: SubscriptionStatus.FROZEN,
        frozenAt: new Date('2026-06-10T00:00:00.000Z'),
        frozenUntil: new Date('2026-06-20T00:00:00.000Z'),
        freezeDaysUsed: 4,
        freezeDaysCharged: 0,
      }),
    });

    await service.unfreeze('sub-1');

    const data = subscriptionUpdateMany.mock.calls[0]?.[0]?.data as Record<string, unknown>;
    expect(data).not.toHaveProperty('freezeDaysUsed');
  });

  it('never gives back more than the period has used (it renewed during the freeze)', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-06-13T00:00:00.000Z'));
    const { service, subscriptionUpdateMany } = setup({
      subscription: subscription({
        status: SubscriptionStatus.FROZEN,
        frozenAt: new Date('2026-06-10T00:00:00.000Z'),
        frozenUntil: new Date('2026-06-20T00:00:00.000Z'),
        freezeDaysUsed: 2,
        freezeDaysCharged: 10,
      }),
    });

    await service.unfreeze('sub-1');

    expect(subscriptionUpdateMany.mock.calls[0]?.[0]?.data).toMatchObject({
      freezeDaysUsed: { decrement: 2 },
    });
  });

  it('reports NOT_FROZEN when a concurrent resume got there first', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-06-13T00:00:00.000Z'));
    const { service } = setup({
      claimCount: 0,
      subscription: subscription({
        status: SubscriptionStatus.FROZEN,
        frozenAt: new Date('2026-06-10T00:00:00.000Z'),
        frozenUntil: new Date('2026-06-20T00:00:00.000Z'),
      }),
    });

    const error = await rejection(service.unfreeze('sub-1'));

    expect(error.getResponse()).toMatchObject({ code: 'NOT_FROZEN' });
  });

  it('rejects unfreezing a subscription that is not frozen (409 NOT_FROZEN)', async () => {
    const { service } = setup({
      subscription: subscription({ status: SubscriptionStatus.ACTIVE }),
    });

    const error = await rejection(service.unfreeze('sub-1'));

    expect(error).toBeInstanceOf(ConflictException);
    expect(error.getResponse()).toMatchObject({ code: 'NOT_FROZEN' });
  });

  it('404s an unknown / cross-member subscription', async () => {
    const { service } = setup({ subscription: null });

    await expect(service.unfreeze('missing')).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('SubscriptionFreezeService staff variants', () => {
  it('freezeForStaff freezes without resolving a caller membership or spending allowance', async () => {
    const { service, memberFindFirst, subscriptionUpdateMany, auditCreate } = setup();
    const result = await service.freezeForStaff('sub-1', freezeInput({ durationDays: 10 }));
    expect(result).toEqual({ frozenUntil: '2026-06-20T00:00:00.000Z' });
    expect(memberFindFirst).not.toHaveBeenCalled();
    expect(subscriptionUpdateMany).toHaveBeenCalledWith({
      where: { id: 'sub-1', status: 'ACTIVE' },
      data: {
        status: 'FROZEN',
        frozenAt: new Date('2026-06-10T00:00:00Z'),
        frozenUntil: new Date('2026-06-20T00:00:00Z'),
        freezeDaysCharged: 0,
      },
    });
    expect(auditCreate).toHaveBeenCalledWith({
      data: {
        gymId: 'gym-1',
        actorId: 'user-1',
        action: 'subscription.frozen_by_staff',
        targetId: 'member-user-1',
        metadata: {
          subscriptionId: 'sub-1',
          durationDays: 10,
          frozenAt: '2026-06-10T00:00:00.000Z',
          frozenUntil: '2026-06-20T00:00:00.000Z',
        },
      },
    });
  });

  it('freezeForStaff exceeds the plan allowance without touching freezeDaysUsed', async () => {
    const { service, subscriptionUpdateMany } = setup({
      subscription: subscription({ freezeDaysUsed: 14, plan: { freezeDaysPerPeriod: 14 } }),
    });
    await expect(
      service.freezeForStaff('sub-1', freezeInput({ durationDays: 400 })),
    ).resolves.toHaveProperty('frozenUntil');
    expect(subscriptionUpdateMany.mock.calls[0]?.[0]?.where).not.toHaveProperty('freezeDaysUsed');
    expect(subscriptionUpdateMany.mock.calls[0]?.[0]?.data).not.toHaveProperty('freezeDaysUsed');
  });

  it.each([1, 400])('staff bypasses gym minimum and maximum for %i days', async (durationDays) => {
    const { service, gymFindFirst } = setup({
      gymSettings: { freeze: { minFreezeDays: 7, maxFreezeDays: 14 } },
    });
    await expect(
      service.freezeForStaff('sub-1', freezeInput({ durationDays })),
    ).resolves.toHaveProperty('frozenUntil');
    expect(gymFindFirst).not.toHaveBeenCalled();
  });

  it('a staff freeze losing a race still returns ALREADY_FROZEN without audit or automation', async () => {
    const { service, auditCreate, dispatchForGym } = setup({
      claimCount: 0,
      afterRace: subscription({ status: 'FROZEN' }),
    });
    const error = await rejection(service.freezeForStaff('sub-1', freezeInput()));
    expect(error.getStatus()).toBe(409);
    expect(error.getResponse()).toMatchObject({ code: 'ALREADY_FROZEN' });
    expect(auditCreate).not.toHaveBeenCalled();
    expect(dispatchForGym).not.toHaveBeenCalled();
  });

  it.each(['TRIAL', 'PAST_DUE', 'CANCELED', 'EXPIRED'] as const)(
    'staff still cannot freeze %s',
    async (status) => {
      const { service, subscriptionUpdateMany, auditCreate } = setup({
        subscription: subscription({ status }),
      });
      const error = await rejection(service.freezeForStaff('sub-1', freezeInput()));
      expect(error.getStatus()).toBe(409);
      expect(error.getResponse()).toMatchObject({ code: 'SUBSCRIPTION_NOT_FREEZABLE' });
      expect(subscriptionUpdateMany).not.toHaveBeenCalled();
      expect(auditCreate).not.toHaveBeenCalled();
    },
  );

  it('freezeForStaff 404s an unknown / cross-tenant subscription', async () => {
    const { service } = setup({ subscription: null });

    await expect(service.freezeForStaff('missing', freezeInput())).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('unfreezeForStaff resumes a frozen subscription without a membership lookup', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-06-13T00:00:00.000Z'));
    const { service, memberFindFirst, subscriptionUpdateMany } = setup({
      subscription: subscription({
        status: SubscriptionStatus.FROZEN,
        frozenAt: new Date('2026-06-10T00:00:00.000Z'),
        frozenUntil: new Date('2026-06-20T00:00:00.000Z'),
        currentPeriodEnd: new Date('2026-07-01T00:00:00.000Z'),
      }),
    });

    const result = await service.unfreezeForStaff('sub-1');

    expect(result).toEqual({ newPeriodEnd: '2026-07-04T00:00:00.000Z' });
    expect(memberFindFirst).not.toHaveBeenCalled();
    expect(subscriptionUpdateMany.mock.calls[0]?.[0]?.data).toMatchObject({
      status: SubscriptionStatus.ACTIVE,
    });
  });

  it('resumes an open-ended pause (no frozenUntil), crediting every paused day', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-06-24T00:00:00.000Z'));
    const { service, subscriptionUpdateMany } = setup({
      subscription: subscription({
        status: SubscriptionStatus.FROZEN,
        frozenAt: new Date('2026-06-10T00:00:00.000Z'),
        frozenUntil: null,
        currentPeriodEnd: new Date('2026-07-01T00:00:00.000Z'),
      }),
    });

    const result = await service.unfreezeForStaff('sub-1');

    expect(result).toEqual({ newPeriodEnd: '2026-07-15T00:00:00.000Z' });
    expect(subscriptionUpdateMany.mock.calls[0]?.[0]?.data).toMatchObject({
      status: SubscriptionStatus.ACTIVE,
      frozenAt: null,
      frozenUntil: null,
    });
  });

  it('unfreezeForStaff rejects a subscription that is not frozen (409 NOT_FROZEN)', async () => {
    const { service } = setup({
      subscription: subscription({ status: SubscriptionStatus.ACTIVE }),
    });

    const error = await rejection(service.unfreezeForStaff('sub-1'));

    expect(error).toBeInstanceOf(ConflictException);
    expect(error.getResponse()).toMatchObject({ code: 'NOT_FROZEN' });
  });
});

describe('SubscriptionFreezeService membership_frozen (T12.5)', () => {
  const ctx = { entityId: 'sub-1', entityType: 'subscription' };

  it('fires membership_frozen after a member freeze commits', async () => {
    const { service, dispatchForGym } = setup();

    await service.freeze('sub-1', freezeInput());

    expect(dispatchForGym).toHaveBeenCalledTimes(1);
    expect(dispatchForGym).toHaveBeenCalledWith('gym-1', 'membership_frozen', ctx);
  });

  it('fires membership_frozen after a staff freeze commits', async () => {
    const { service, dispatchForGym } = setup();

    await service.freezeForStaff('sub-1', freezeInput());

    expect(dispatchForGym).toHaveBeenCalledWith('gym-1', 'membership_frozen', ctx);
  });

  it('fires nothing when the member freeze exceeds the allowance', async () => {
    const { service, dispatchForGym } = setup({
      subscription: subscription({ freezeDaysUsed: 12, plan: { freezeDaysPerPeriod: 14 } }),
    });

    await expect(service.freeze('sub-1', freezeInput({ durationDays: 5 }))).rejects.toBeInstanceOf(
      UnprocessableEntityException,
    );

    expect(dispatchForGym).not.toHaveBeenCalled();
  });

  it('fires nothing when the freeze claim lost the race', async () => {
    const { service, dispatchForGym } = setup({
      claimCount: 0,
      afterRace: subscription({ status: SubscriptionStatus.FROZEN }),
    });

    await expect(service.freeze('sub-1', freezeInput())).rejects.toBeInstanceOf(ConflictException);

    expect(dispatchForGym).not.toHaveBeenCalled();
  });

  it('does not fire on unfreeze', async () => {
    const { service, dispatchForGym } = setup({
      subscription: subscription({
        status: SubscriptionStatus.FROZEN,
        frozenAt: new Date('2026-06-10T00:00:00.000Z'),
        frozenUntil: new Date('2026-06-20T00:00:00.000Z'),
      }),
    });

    await service.unfreezeForStaff('sub-1');

    expect(dispatchForGym).not.toHaveBeenCalled();
  });
});

describe('SubscriptionFreezeService.extendForStaff', () => {
  const now = new Date('2026-06-10T12:00:00.000Z');
  function clock() {
    vi.useFakeTimers();
    vi.setSystemTime(now);
  }

  it('moves a membership bought to follow this one by the days given', async () => {
    clock();
    const { service, subscriptionUpdateMany } = setup({
      upcoming: [
        {
          id: 'sub-next',
          planId: 'plan-other',
          currentPeriodStart: new Date('2026-07-01T00:00:00.000Z'),
          currentPeriodEnd: new Date('2026-07-31T00:00:00.000Z'),
        },
      ],
    });

    await service.extendForStaff('sub-1', { days: 10 });

    expect(subscriptionUpdateMany).toHaveBeenLastCalledWith({
      where: { id: 'sub-next' },
      data: {
        currentPeriodStart: new Date('2026-07-11T00:00:00.000Z'),
        currentPeriodEnd: new Date('2026-08-10T00:00:00.000Z'),
      },
    });
  });

  it('extends an active future period from its end and audits the grant', async () => {
    clock();
    const { service, subscriptionFindFirst, subscriptionUpdateMany, auditCreate } = setup();
    await expect(
      service.extendForStaff('sub-1', { days: 10, reason: 'Courtesy' }),
    ).resolves.toEqual({
      newPeriodEnd: '2026-07-11T00:00:00.000Z',
      status: 'ACTIVE',
    });
    expect(subscriptionFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'sub-1' } }),
    );
    expect(subscriptionUpdateMany).toHaveBeenCalledWith({
      where: {
        id: 'sub-1',
        status: 'ACTIVE',
        currentPeriodEnd: new Date('2026-07-01T00:00:00.000Z'),
      },
      data: { status: 'ACTIVE', currentPeriodEnd: new Date('2026-07-11T00:00:00.000Z') },
    });
    expect(auditCreate).toHaveBeenCalledWith({
      data: {
        gymId: 'gym-1',
        actorId: 'user-1',
        action: 'subscription.extended',
        targetId: 'member-user-1',
        metadata: {
          subscriptionId: 'sub-1',
          days: 10,
          reason: 'Courtesy',
          from: '2026-07-01T00:00:00.000Z',
          to: '2026-07-11T00:00:00.000Z',
          statusFrom: 'ACTIVE',
          statusTo: 'ACTIVE',
        },
      },
    });
  });

  it('extends an active period already over through the final gym-local day', async () => {
    clock();
    const { service, auditCreate } = setup({
      subscription: subscription({ currentPeriodEnd: new Date('2026-06-01T00:00:00Z') }),
    });
    await expect(service.extendForStaff('sub-1', { days: 3 })).resolves.toEqual({
      newPeriodEnd: '2026-06-13T19:59:59.999Z',
      status: 'ACTIVE',
    });
    expect(auditMetadata(auditCreate)).toMatchObject({ reason: null });
  });

  it.each([
    { now: '2026-06-10T22:00:00Z', zone: 'Asia/Tbilisi', days: 5, end: '2026-06-16T19:59:59.999Z' },
    { now: '2026-06-10T12:00:00Z', zone: 'Asia/Tbilisi', days: 5, end: '2026-06-15T19:59:59.999Z' },
    {
      now: '2026-03-07T18:00:00Z',
      zone: 'America/New_York',
      days: 2,
      end: '2026-03-10T03:59:59.999Z',
    },
    {
      now: '2026-10-31T18:00:00Z',
      zone: 'America/New_York',
      days: 2,
      end: '2026-11-03T04:59:59.999Z',
    },
  ])(
    'uses the gym calendar and ends at local midnight minus 1ms ($zone / $now)',
    async ({ now: at, zone, days, end }) => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date(at));
      const { service, gymFindFirst } = setup({
        subscription: subscription({ currentPeriodEnd: new Date('2026-01-01T00:00:00Z') }),
        gymSettings: { locale: { timezone: zone } },
      });
      await expect(service.extendForStaff('sub-1', { days })).resolves.toEqual({
        newPeriodEnd: end,
        status: 'ACTIVE',
      });
      expect(gymFindFirst).toHaveBeenCalledWith({
        where: { id: 'gym-1' },
        select: { settings: true },
      });
    },
  );

  it('audits a blank reason as null', async () => {
    clock();
    const { service, auditCreate } = setup();
    await service.extendForStaff('sub-1', { days: 1, reason: '   ' });
    expect(auditMetadata(auditCreate)).toMatchObject({ reason: null });
  });

  it.each(['FROZEN', 'TRIAL', 'PAST_DUE'] as const)('keeps %s status', async (status) => {
    clock();
    const { service, subscriptionUpdateMany } = setup({ subscription: subscription({ status }) });
    await expect(service.extendForStaff('sub-1', { days: 1 })).resolves.toMatchObject({ status });
    expect(subscriptionUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { status, currentPeriodEnd: new Date('2026-07-02T00:00:00Z') },
      }),
    );
  });

  it('reactivates an expired subscription after checking the same-plan slot', async () => {
    clock();
    const { service, subscriptionFindFirst, auditCreate } = setup({
      subscription: subscription({
        status: 'EXPIRED',
        currentPeriodEnd: new Date('2026-06-01T00:00:00Z'),
      }),
      afterRace: null,
    });
    await expect(service.extendForStaff('sub-1', { days: 2 })).resolves.toEqual({
      newPeriodEnd: '2026-06-12T19:59:59.999Z',
      status: 'ACTIVE',
    });
    expect(subscriptionFindFirst).toHaveBeenLastCalledWith({
      where: {
        id: { not: 'sub-1' },
        memberId: 'member-1',
        planId: 'plan-1',
        OR: [
          { status: 'FROZEN' },
          { status: { in: ['TRIAL', 'ACTIVE', 'PAST_DUE'] }, currentPeriodEnd: { gte: now } },
        ],
      },
      select: { id: true },
    });
    expect(auditMetadata(auditCreate)).toMatchObject({ statusFrom: 'EXPIRED', statusTo: 'ACTIVE' });
  });

  it('skips the same-plan check when the expired plan was deleted', async () => {
    clock();
    const { service, subscriptionFindFirst } = setup({
      subscription: subscription({ status: 'EXPIRED', planId: null }),
    });
    await expect(service.extendForStaff('sub-1', { days: 1 })).resolves.toMatchObject({
      status: 'ACTIVE',
    });
    expect(subscriptionFindFirst).toHaveBeenCalledTimes(1);
  });

  it.each([
    {
      name: 'running same-plan membership',
      row: subscription({ status: 'EXPIRED' }),
      count: 1,
      code: 'ALREADY_SUBSCRIBED',
      http: 409,
    },
    {
      name: 'canceled membership',
      row: subscription({ status: 'CANCELED' }),
      count: 1,
      code: 'SUBSCRIPTION_NOT_EXTENDABLE',
      http: 409,
    },
    {
      name: 'unknown or cross-gym membership',
      row: null,
      count: 1,
      code: 'SUBSCRIPTION_NOT_FOUND',
      http: 404,
    },
    {
      name: 'lost concurrent claim',
      row: subscription(),
      count: 0,
      code: 'SUBSCRIPTION_CHANGED',
      http: 409,
    },
  ])('rejects $name without an audit entry', async ({ row, count, code, http }) => {
    clock();
    const { service, subscriptionUpdateMany, auditCreate } = setup({
      subscription: row,
      claimCount: count,
    });
    const error = await rejection(service.extendForStaff('sub-1', { days: 1 }));
    expect(error.getStatus()).toBe(http);
    expect(error.getResponse()).toMatchObject({ code });
    expect(auditCreate).not.toHaveBeenCalled();
    if (count !== 0) expect(subscriptionUpdateMany).not.toHaveBeenCalled();
  });
});
