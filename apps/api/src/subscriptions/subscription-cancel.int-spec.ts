import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  GymStatus,
  Role,
  SubscriptionInterval,
  SubscriptionPlanStatus,
  SubscriptionStatus,
  type Prisma,
} from '@fit/db';
import { SubscriptionFreezeService } from './subscription-freeze.service';
import { startSubscription } from './subscription-periods';
import { TenantContext, type TenantState } from '../common/tenant/tenant.context';
import { asTenant, disconnect, prisma, resetDb, tenantPrisma } from '../test/integration-db';
import type { AutomationExecutorService } from '../automation/automation-executor.service';

/** Staff cancelling a membership, against a real Postgres: what changes and what must not. */
const dispatch = vi.fn(() => Promise.resolve(0));
const service = new SubscriptionFreezeService({ client: tenantPrisma }, new TenantContext(), {
  dispatchForGym: dispatch,
} as unknown as AutomationExecutorService);

const NOW = new Date('2027-01-10T08:00:00.000Z');
const START = new Date('2026-12-31T20:00:00.000Z');
/** 31 January, 23:59:59.999 in Tbilisi. */
const END = new Date('2027-01-31T19:59:59.999Z');
/** 25 January, 00:00 in Tbilisi. */
const FROM_25 = new Date('2027-01-24T20:00:00.000Z');

describe('Cancelling a membership (integration)', () => {
  let staff: TenantState;
  let gymId: string;
  let memberId: string;
  let planId: string;

  beforeEach(async () => {
    vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
    dispatch.mockClear();
    await resetDb();
    const gym = await prisma.gym.create({
      data: {
        name: 'G',
        slug: 'cancel-gym',
        status: GymStatus.ACTIVE,
        settings: { locale: { timezone: 'Asia/Tbilisi' } },
      },
    });
    gymId = gym.id;
    const user = await prisma.user.create({ data: { email: 'm@example.com' } });
    const owner = await prisma.user.create({ data: { email: 'o@example.com' } });
    memberId = (
      await prisma.gymMember.create({ data: { userId: user.id, gymId, role: Role.MEMBER } })
    ).id;
    planId = (
      await prisma.subscriptionPlan.create({
        data: {
          gymId,
          name: 'Month',
          priceAmount: 10000,
          currency: 'GEL',
          interval: SubscriptionInterval.MONTH,
          status: SubscriptionPlanStatus.ACTIVE,
        },
      })
    ).id;
    staff = { userId: owner.id, gymId, role: Role.OWNER, allowCrossTenant: false };
  });
  afterEach(() => vi.useRealTimers());
  afterAll(disconnect);

  async function hold(data: Partial<Prisma.SubscriptionUncheckedCreateInput> = {}) {
    const sub = await prisma.subscription.create({
      data: {
        gymId,
        planId,
        memberId,
        priceAmount: 10000,
        currency: 'GEL',
        currentPeriodStart: START,
        currentPeriodEnd: END,
        ...data,
      },
    });
    return sub.id;
  }
  const row = (id: string) => prisma.subscription.findUniqueOrThrow({ where: { id } });
  const cancel = (id: string, date: string, reason?: string) =>
    asTenant(staff, () => service.cancelForStaff(id, { date, reason }));
  const buy = (now: Date) =>
    prisma.$transaction((tx) =>
      startSubscription(
        tx,
        { issue: () => Promise.resolve(null as never) },
        {
          gymId,
          memberId,
          planId,
          planName: 'Month',
          priceAmount: 10000,
          currency: 'GEL',
          interval: 'MONTH',
          trialDays: 0,
          provider: 'stub',
          now,
        },
      ),
    );

  it('ends it today, keeps the old end in the audit, and lets the same plan be sold again', async () => {
    const id = await hold();
    await expect(buy(NOW)).rejects.toThrow();

    await expect(cancel(id, '2027-01-10', 'Moves to another plan')).resolves.toEqual({
      status: 'CANCELED',
      canceledAt: NOW.toISOString(),
    });

    expect(await row(id)).toMatchObject({
      status: SubscriptionStatus.CANCELED,
      canceledAt: NOW,
      currentPeriodStart: START,
      currentPeriodEnd: NOW,
      priceAmount: 10000,
    });
    const audit = await prisma.auditLog.findFirstOrThrow({
      where: { action: 'subscription.canceled_by_staff' },
    });
    expect(audit).toMatchObject({ gymId, actorId: staff.userId });
    expect(audit.metadata).toMatchObject({
      subscriptionId: id,
      from: END.toISOString(),
      to: NOW.toISOString(),
      reason: 'Moves to another plan',
      statusFrom: 'ACTIVE',
    });
    expect(dispatch).toHaveBeenCalledTimes(1);

    const { subscriptionId } = await buy(NOW);
    expect(await row(subscriptionId)).toMatchObject({ status: 'ACTIVE', currentPeriodStart: NOW });
  });

  it('from a later day stays in force until that day begins at the gym, then frees the plan', async () => {
    const id = await hold();
    await cancel(id, '2027-01-25');

    expect(await row(id)).toMatchObject({
      status: 'ACTIVE',
      currentPeriodEnd: FROM_25,
      canceledAt: FROM_25,
      cancelAtPeriodEnd: true,
    });
    expect(dispatch).not.toHaveBeenCalled();
    await expect(buy(new Date(FROM_25.getTime() - 1000))).rejects.toThrow();
    await expect(buy(new Date(FROM_25.getTime() + 1000))).resolves.toBeDefined();
  });

  it('refuses a past day, and a day it would be over on anyway, changing nothing', async () => {
    const id = await hold();
    for (const date of ['2027-01-09', '2027-02-01', '2027-03-01']) {
      await expect(cancel(id, date)).rejects.toMatchObject({
        response: { code: 'CANCEL_DATE_INVALID' },
      });
    }
    expect(await row(id)).toMatchObject({ currentPeriodEnd: END, canceledAt: null });
    expect(await prisma.auditLog.count()).toBe(0);
  });

  it('cancels a paused one, or one not begun, only today', async () => {
    const paused = await hold({ status: 'FROZEN', frozenAt: START, frozenUntil: END });
    await expect(cancel(paused, '2027-01-25')).rejects.toMatchObject({ status: 422 });
    await cancel(paused, '2027-01-10');
    expect(await row(paused)).toMatchObject({
      status: 'CANCELED',
      frozenAt: null,
      frozenUntil: null,
    });

    const start = new Date('2027-02-01T20:00:00.000Z');
    const end = new Date('2027-03-01T20:00:00.000Z');
    const later = await hold({ currentPeriodStart: start, currentPeriodEnd: end });
    await expect(cancel(later, '2027-02-10')).rejects.toMatchObject({ status: 422 });
    await cancel(later, '2027-01-10');
    expect(await row(later)).toMatchObject({
      status: 'CANCELED',
      currentPeriodStart: start,
      currentPeriodEnd: end,
    });
  });

  it('leaves the member’s other memberships alone', async () => {
    const id = await hold();
    const next = await hold({
      planId: null,
      currentPeriodStart: END,
      currentPeriodEnd: new Date('2027-02-28T20:00:00.000Z'),
    });
    const before = await row(next);
    await cancel(id, '2027-01-10');
    expect(await row(next)).toEqual(before);
  });

  it('is final: no second cancel, extension or pause', async () => {
    const id = await hold();
    await cancel(id, '2027-01-25');
    await expect(
      asTenant(staff, () => service.extendForStaff(id, { days: 5 })),
    ).rejects.toMatchObject({ response: { code: 'SUBSCRIPTION_NOT_EXTENDABLE' } });
    await expect(
      asTenant(staff, () =>
        service.freezeForStaff(id, { startDate: NOW.toISOString(), durationDays: 5 }),
      ),
    ).rejects.toMatchObject({ response: { code: 'SUBSCRIPTION_NOT_FREEZABLE' } });

    await cancel(id, '2027-01-10');
    await expect(cancel(id, '2027-01-10')).rejects.toMatchObject({
      response: { code: 'SUBSCRIPTION_NOT_CANCELABLE' },
    });
  });

  it('two at once cancel it once', async () => {
    const id = await hold();
    const results = await Promise.allSettled([1, 2, 3].map(() => cancel(id, '2027-01-10')));
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(await prisma.auditLog.count()).toBe(1);
  });

  it('cannot reach another gym', async () => {
    const id = await hold();
    const other = await prisma.gym.create({ data: { name: 'O', slug: 'other-gym' } });
    await expect(
      asTenant({ ...staff, gymId: other.id }, () =>
        service.cancelForStaff(id, { date: '2027-01-10' }),
      ),
    ).rejects.toMatchObject({ status: 404 });
    expect((await row(id)).status).toBe('ACTIVE');
  });
});
