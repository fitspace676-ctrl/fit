import { describe, expect, it, vi } from 'vitest';
import { Prisma, SubscriptionInterval, SubscriptionStatus } from '@fit/db';
import type { InvoiceService } from '../billing/invoice.service';
import { parseFulfilment } from '../payments/order-fulfilment';
import {
  AlreadySubscribedError,
  applyRenewal,
  joinFollowed,
  nextManualPeriod,
  runsUntil,
  startSubscription,
  type RenewalClient,
  type SubscriptionStartClient,
} from './subscription-periods';

const ISSUED = { id: 'inv-1', number: '2026-0001', seq: 1, year: 2026 };

function invoices() {
  const issue = vi.fn<(tx: unknown, input: Record<string, unknown>) => Promise<typeof ISSUED>>(() =>
    Promise.resolve(ISSUED),
  );
  return { issue, service: { issue } as unknown as Pick<InvoiceService, 'issue'> };
}

describe('nextManualPeriod', () => {
  const end = new Date('2026-01-31T00:00:00.000Z');

  it('starts where the current period ends, so no paid day is lost', () => {
    expect(
      nextManualPeriod(end, SubscriptionInterval.MONTH, 1, new Date('2026-01-05T00:00:00.000Z')),
    ).toEqual({ nextPeriodStart: end, nextPeriodEnd: new Date('2026-02-28T00:00:00.000Z') });
  });

  it('starts today once the period is over, so the days without access are not billed', () => {
    const now = new Date('2026-02-10T00:00:00.000Z');
    expect(nextManualPeriod(end, SubscriptionInterval.MONTH, 1, now)).toEqual({
      nextPeriodStart: now,
      nextPeriodEnd: new Date('2026-03-10T00:00:00.000Z'),
    });
  });
});

describe('applyRenewal', () => {
  const sub = {
    id: 'sub-1',
    gymId: 'gym-1',
    memberId: 'member-1',
    status: SubscriptionStatus.PAST_DUE,
    currentPeriodEnd: new Date('2026-06-01T00:00:00.000Z'),
    priceAmount: 9000,
    currency: 'GEL',
    interval: SubscriptionInterval.MONTH,
    planName: 'Premium',
  };

  function client(count: number) {
    const updateMany = vi.fn((_args: { where: unknown; data: Record<string, unknown> }) =>
      Promise.resolve({ count }),
    );
    return { updateMany, tx: { subscription: { updateMany } } as unknown as RenewalClient };
  }

  it('keeps the running period in force when the next one is paid early', async () => {
    const { tx, updateMany } = client(1);
    const { issue, service } = invoices();
    const now = new Date('2026-05-10T00:00:00.000Z');
    await applyRenewal(tx, service, {
      sub: { ...sub, status: SubscriptionStatus.ACTIVE },
      ...nextManualPeriod(sub.currentPeriodEnd, sub.interval, 1, now),
      provider: 'flitt',
      now,
    });
    const data = updateMany.mock.calls[0]![0].data;
    expect(data).not.toHaveProperty('currentPeriodStart');
    expect(data.currentPeriodEnd).toEqual(new Date('2026-07-01T00:00:00.000Z'));
    expect(issue.mock.calls[0]![1]).toMatchObject({ issuedAt: now });
  });

  it('leaves a paused membership paused', async () => {
    const { tx, updateMany } = client(1);
    await applyRenewal(tx, invoices().service, {
      sub: { ...sub, status: SubscriptionStatus.FROZEN },
      ...nextManualPeriod(sub.currentPeriodEnd, sub.interval),
      provider: 'flitt',
    });
    expect(updateMany.mock.calls[0]![0].data.status).toBe(SubscriptionStatus.FROZEN);
  });

  it('advances once, guarded on the observed period end + status, and mints the invoice', async () => {
    const { tx, updateMany } = client(1);
    const { issue, service } = invoices();

    const issued = await applyRenewal(tx, service, {
      sub,
      ...nextManualPeriod(sub.currentPeriodEnd, sub.interval, 1, sub.currentPeriodEnd),
      provider: 'flitt',
      orderId: 'order-1',
    });

    expect(issued).toEqual(ISSUED);
    expect(updateMany.mock.calls[0]![0]).toEqual({
      where: { id: 'sub-1', currentPeriodEnd: sub.currentPeriodEnd, status: sub.status },
      data: {
        status: SubscriptionStatus.ACTIVE,
        currentPeriodStart: new Date('2026-06-01T00:00:00.000Z'),
        currentPeriodEnd: new Date('2026-07-01T00:00:00.000Z'),
        freezeDaysUsed: 0,
        canceledAt: null,
        paymentRetries: 0,
        provider: 'flitt',
      },
    });
    expect(issue.mock.calls[0]![1]).toMatchObject({
      subscriptionId: 'sub-1',
      orderId: 'order-1',
      amount: 9000,
      currency: 'GEL',
      issuedAt: new Date('2026-06-01T00:00:00.000Z'),
    });
  });

  it('advances nothing and mints nothing when the period already moved', async () => {
    const { tx } = client(0);
    const { issue, service } = invoices();

    const issued = await applyRenewal(tx, service, {
      sub,
      ...nextManualPeriod(sub.currentPeriodEnd, sub.interval),
      provider: 'flitt',
    });

    expect(issued).toBeNull();
    expect(issue).not.toHaveBeenCalled();
  });
});

describe('a plan bought again to follow itself', () => {
  const at = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
  const link = (from: string, to: string, over: Record<string, unknown> = {}) => ({
    memberId: 'm1',
    planId: 'p1' as string | null,
    status: SubscriptionStatus.ACTIVE as SubscriptionStatus,
    createdAt: at('2026-01-01'),
    currentPeriodStart: at(from),
    currentPeriodEnd: at(to),
    ...over,
  });

  it('reads as one unbroken membership, and nothing else does', () => {
    const first = link('2026-01-01', '2026-02-01', { status: SubscriptionStatus.EXPIRED });
    const second = link('2026-02-01', '2026-03-01', { createdAt: at('2026-01-20') });
    const third = link('2026-03-01', '2026-04-01', { createdAt: at('2026-01-21') });
    const gap = link('2026-05-01', '2026-06-01');
    const otherPlan = link('2026-04-01', '2026-05-01', { planId: 'p2' });
    const otherMember = link('2026-04-01', '2026-05-01', { memberId: 'm2' });
    const joined = joinFollowed([third, gap, otherPlan, first, otherMember, second]);
    expect(joined).toHaveLength(4);
    expect(joined[0]).toMatchObject({
      status: SubscriptionStatus.ACTIVE,
      createdAt: first.createdAt,
      currentPeriodStart: first.currentPeriodStart,
      currentPeriodEnd: third.currentPeriodEnd,
    });
  });

  it('is paused while the one in force is', () => {
    const [joined] = joinFollowed([
      link('2026-01-01', '2026-02-01', { status: SubscriptionStatus.FROZEN }),
      link('2026-02-01', '2026-03-01'),
    ]);
    expect(joined!.status).toBe(SubscriptionStatus.FROZEN);
  });

  it('runs until the last one with no gap before it', () => {
    const now = link('2026-01-01', '2026-02-01');
    const next = link('2026-02-01', '2026-03-01');
    const later = link('2026-03-05', '2026-04-05');
    const ended = link('2026-03-01', '2026-04-01', { status: SubscriptionStatus.CANCELED });
    expect(runsUntil(now, [later, next, ended, now])).toEqual(next.currentPeriodEnd);
    expect(runsUntil(now, [now])).toEqual(now.currentPeriodEnd);
  });
});

describe('startSubscription', () => {
  const input = {
    gymId: 'gym-1',
    memberId: 'member-1',
    planId: 'plan-1',
    planName: 'Premium',
    priceAmount: 9000,
    currency: 'GEL',
    interval: SubscriptionInterval.MONTH,
    trialDays: 0,
    provider: 'flitt',
    orderId: 'order-1',
    now: new Date('2026-06-01T00:00:00.000Z'),
  };

  function client(opts: { live?: boolean; createError?: Error } = {}) {
    const create = vi.fn((_args: { data: Record<string, unknown> }) =>
      opts.createError ? Promise.reject(opts.createError) : Promise.resolve({ id: 'sub-new' }),
    );
    const findFirst = vi.fn((_args: { where: Record<string, unknown> }) =>
      Promise.resolve(opts.live ? { id: 'sub-old' } : null),
    );
    const updateMany = vi.fn((_args: { where: Record<string, unknown>; data: unknown }) =>
      Promise.resolve({ count: 0 }),
    );
    return {
      create,
      findFirst,
      updateMany,
      tx: { subscription: { findFirst, create, updateMany } } as unknown as SubscriptionStartClient,
    };
  }

  it('creates the subscription with the provider and ties the first invoice to the order', async () => {
    const { tx, create } = client();
    const { issue, service } = invoices();

    const started = await startSubscription(tx, service, input);

    expect(started).toEqual({ subscriptionId: 'sub-new', invoice: ISSUED });
    expect(create.mock.calls[0]![0].data).toMatchObject({
      status: SubscriptionStatus.ACTIVE,
      provider: 'flitt',
      priceAmount: 9000,
      currentPeriodStart: input.now,
      currentPeriodEnd: new Date('2026-07-01T00:00:00.000Z'),
    });
    expect(issue.mock.calls[0]![1]).toMatchObject({
      subscriptionId: 'sub-new',
      orderId: 'order-1',
    });
  });

  it('gives the period its length: ten days, three months, and one interval by default', async () => {
    const period = async (over: Partial<Parameters<typeof startSubscription>[2]>) => {
      const { tx, create } = client();
      await startSubscription(tx, invoices().service, { ...input, ...over });
      return create.mock.calls[0]![0].data;
    };

    expect(await period({ interval: SubscriptionInterval.DAY, intervalCount: 10 })).toMatchObject({
      interval: SubscriptionInterval.DAY,
      intervalCount: 10,
      cancelAtPeriodEnd: false,
      currentPeriodEnd: new Date('2026-06-11T00:00:00.000Z'),
    });
    expect(await period({ interval: SubscriptionInterval.MONTH, intervalCount: 3 })).toMatchObject({
      intervalCount: 3,
      currentPeriodEnd: new Date('2026-09-01T00:00:00.000Z'),
    });
    expect(await period({ interval: SubscriptionInterval.WEEK })).toMatchObject({
      intervalCount: 1,
      currentPeriodEnd: new Date('2026-06-08T00:00:00.000Z'),
    });
  });

  it('starts a one-time plan already set to end with its period', async () => {
    const { tx, create } = client();
    const { issue, service } = invoices();

    await startSubscription(tx, service, {
      ...input,
      interval: SubscriptionInterval.DAY,
      intervalCount: 1,
      oneTime: true,
    });

    expect(create.mock.calls[0]![0].data).toMatchObject({
      status: SubscriptionStatus.ACTIVE,
      cancelAtPeriodEnd: true,
      currentPeriodEnd: new Date('2026-06-02T00:00:00.000Z'),
    });
    // It is still paid for: the first (and only) invoice is minted.
    expect(issue).toHaveBeenCalledTimes(1);
  });

  it('looks for a running subscription to the SAME plan only — other plans may run alongside', async () => {
    const { tx, findFirst } = client();
    await startSubscription(tx, invoices().service, input);

    expect(findFirst.mock.calls[0]![0].where).toEqual({
      gymId: 'gym-1',
      memberId: 'member-1',
      planId: 'plan-1',
      OR: [
        { status: SubscriptionStatus.FROZEN },
        {
          status: {
            in: [SubscriptionStatus.TRIAL, SubscriptionStatus.ACTIVE, SubscriptionStatus.PAST_DUE],
          },
          currentPeriodEnd: { gte: input.now },
        },
      ],
    });
  });

  it('closes the same plan bought before and over by date, so it can be bought again', async () => {
    const { tx, updateMany } = client();
    await startSubscription(tx, invoices().service, input);

    expect(updateMany).toHaveBeenCalledWith({
      where: {
        gymId: 'gym-1',
        memberId: 'member-1',
        planId: 'plan-1',
        status: {
          in: [SubscriptionStatus.TRIAL, SubscriptionStatus.ACTIVE, SubscriptionStatus.PAST_DUE],
        },
        currentPeriodEnd: { lt: input.now },
      },
      data: { status: SubscriptionStatus.EXPIRED },
    });
  });

  it('checks no slot for a plan-less start (its plan was deleted)', async () => {
    const { tx, findFirst, updateMany, create } = client({ live: true });
    await startSubscription(tx, invoices().service, { ...input, planId: null });

    expect(findFirst).not.toHaveBeenCalled();
    expect(updateMany).not.toHaveBeenCalled();
    expect(create).toHaveBeenCalledTimes(1);
  });

  it('refuses a member who already holds a live subscription, and maps the race backstop', async () => {
    const { issue, service } = invoices();
    await expect(
      startSubscription(client({ live: true }).tx, service, input),
    ).rejects.toBeInstanceOf(AlreadySubscribedError);
    const p2002 = new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
      code: 'P2002',
      clientVersion: 'test',
    });
    await expect(
      startSubscription(client({ createError: p2002 }).tx, service, input),
    ).rejects.toBeInstanceOf(AlreadySubscribedError);
    expect(issue).not.toHaveBeenCalled();
  });
});

describe('parseFulfilment — subscription kinds', () => {
  it('round-trips the snapshots and rejects malformed ones', () => {
    const start = {
      kind: 'subscription_start',
      planId: 'plan-1',
      planName: 'Premium',
      priceAmount: 9000,
      currency: 'GEL',
      interval: 'MONTH',
    };
    // An order opened before periods had a length reads as one interval, renewing.
    expect(parseFulfilment(start)).toEqual({ ...start, intervalCount: 1, oneTime: false });
    const tenDays = { ...start, interval: 'DAY', intervalCount: 10, oneTime: true };
    expect(parseFulfilment(tenDays)).toEqual(tenDays);
    expect(parseFulfilment({ ...start, interval: 'FORTNIGHT' })).toBeNull();
    const renewal = {
      kind: 'subscription_renewal',
      subscriptionId: 'sub-1',
      periodEnd: '2026-06-01T00:00:00.000Z',
    };
    expect(parseFulfilment(renewal)).toEqual(renewal);
    expect(parseFulfilment({ ...renewal, periodEnd: 'not a date' })).toBeNull();
  });
});
