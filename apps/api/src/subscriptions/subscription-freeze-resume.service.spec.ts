import { describe, expect, it, vi } from 'vitest';
import { SubscriptionStatus } from '@fit/db';

import type { PrismaService } from '../prisma/prisma.service';
import type { RedisService } from '../redis/redis.service';
import { SubscriptionFreezeResumeService } from './subscription-freeze-resume.service';

const NOW = new Date('2026-06-20T01:05:00.000Z');

const frozen = (over: Record<string, unknown> = {}) => ({
  id: 'sub-1',
  gymId: 'gym-1',
  memberId: 'member-1',
  planId: 'plan-1',
  status: SubscriptionStatus.FROZEN,
  frozenAt: new Date('2026-06-10T00:00:00.000Z'),
  frozenUntil: new Date('2026-06-20T00:00:00.000Z'),
  currentPeriodEnd: new Date('2026-07-01T00:00:00.000Z'),
  freezeDaysUsed: 10,
  freezeDaysCharged: 10,
  ...over,
});

function setup(rows: ReturnType<typeof frozen>[], claimCounts: number[] = []) {
  let call = 0;
  const findMany = vi.fn((args: { where: Record<string, unknown> }) =>
    // The first query is the sweep's; later ones are pushUpcoming's (nothing follows).
    Promise.resolve('frozenUntil' in args.where ? rows : []),
  );
  const updateMany = vi.fn(() => Promise.resolve({ count: claimCounts[call++] ?? 1 }));
  const client: Record<string, unknown> = {
    subscription: { findMany, updateMany },
    $transaction: (cb: (tx: unknown) => unknown) => cb(client),
  };
  const redis = { client: { set: vi.fn(() => Promise.resolve('OK')) } };
  const service = new SubscriptionFreezeResumeService(
    { client } as unknown as PrismaService,
    redis as unknown as RedisService,
  );
  return { service, findMany, updateMany };
}

describe('SubscriptionFreezeResumeService.resumeDue', () => {
  it('asks only for freezes with a booked end that has passed', async () => {
    const { service, findMany } = setup([]);

    await service.resumeDue({ now: NOW });

    expect(findMany.mock.calls[0]?.[0]).toMatchObject({
      where: {
        status: SubscriptionStatus.FROZEN,
        frozenAt: { not: null },
        frozenUntil: { not: null, lte: NOW },
      },
    });
  });

  it('resumes a freeze on its date, extending the period by the full booked length', async () => {
    const { service, updateMany } = setup([frozen()]);

    const summary = await service.resumeDue({ now: NOW });

    expect(summary).toEqual({ due: 1, resumed: 1, errors: 0 });
    expect(updateMany).toHaveBeenCalledWith({
      where: {
        id: 'sub-1',
        status: SubscriptionStatus.FROZEN,
        frozenAt: new Date('2026-06-10T00:00:00.000Z'),
      },
      data: {
        status: SubscriptionStatus.ACTIVE,
        frozenAt: null,
        frozenUntil: null,
        // Booked 10 days, all spent: the period moves out 10 days, nothing returns.
        currentPeriodEnd: new Date('2026-07-11T00:00:00.000Z'),
        freezeDaysCharged: 0,
      },
    });
  });

  it('counts a resume a member made first as not resumed, and goes on', async () => {
    const { service } = setup([frozen(), frozen({ id: 'sub-2' })], [0, 1]);

    const summary = await service.resumeDue({ now: NOW });

    expect(summary).toEqual({ due: 2, resumed: 1, errors: 0 });
  });

  it('keeps going past a row that fails', async () => {
    const { service, updateMany } = setup([frozen(), frozen({ id: 'sub-2' })]);
    updateMany.mockRejectedValueOnce(new Error('boom'));

    const summary = await service.resumeDue({ now: NOW });

    expect(summary).toEqual({ due: 2, resumed: 1, errors: 1 });
  });
});
