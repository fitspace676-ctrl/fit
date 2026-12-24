// Ending a freeze — the one write a member's unfreeze, a staff unfreeze and the
// hourly auto-resume all make.
//
// A resume does three things at once: the subscription is live again, its period
// is pushed out by the days it actually spent frozen (so the member loses no paid
// time), and the allowance days the freeze took but did not use go back to the
// period's `freezeDaysUsed`. A member who books 30 days and comes back on day 5
// has their membership extended by 5 days and 25 days of allowance left to use.

import {
  addDays,
  freezeDaysToReturn,
  resumeExtensionDays,
  type Prisma,
  type SubscriptionStatus,
} from '@fit/db';

import { pushUpcoming, type PushUpcomingClient } from './subscription-periods';

/** The structural slice of a Prisma client (tenant-scoped or not) a resume writes through. */
export interface ResumeClient extends PushUpcomingClient {
  subscription: PushUpcomingClient['subscription'] & {
    updateMany(args: {
      where: Prisma.SubscriptionWhereInput;
      data: Prisma.SubscriptionUpdateManyMutationInput;
    }): Promise<{ count: number }>;
  };
}

/** The frozen subscription, as read inside the resuming transaction. */
export interface FrozenSubscription {
  id: string;
  gymId: string;
  memberId: string;
  planId: string | null;
  status: SubscriptionStatus;
  frozenAt: Date;
  frozenUntil: Date | null;
  currentPeriodEnd: Date;
  freezeDaysUsed: number;
  freezeDaysCharged: number;
}

export interface ResumeOutcome {
  newPeriodEnd: Date;
  /** Days the period was extended by: the days the freeze actually ran. */
  extendedDays: number;
  /** Allowance days given back to the period. */
  returnedDays: number;
}

/**
 * Resume `subscription` to `nextStatus` at `now`. Claimed, not read-then-written
 * (docs/adr/atomic-counters.md): the update matches the observed `status` and
 * `frozenAt`, and the allowance comes back as a bounded `decrement`, so a resume
 * that raced another (a member tapping Resume as the hourly job runs) lands once.
 * Returns `null` when the claim lost that race — the subscription is already live.
 */
export async function resumeFrozenSubscription(
  tx: ResumeClient,
  subscription: FrozenSubscription,
  nextStatus: SubscriptionStatus,
  now: Date,
): Promise<ResumeOutcome | null> {
  const extendedDays = resumeExtensionDays(subscription.frozenAt, subscription.frozenUntil, now);
  const returnedDays = freezeDaysToReturn(
    subscription.freezeDaysCharged,
    extendedDays,
    subscription.freezeDaysUsed,
  );
  const newPeriodEnd = addDays(subscription.currentPeriodEnd, extendedDays);

  const claimed = await tx.subscription.updateMany({
    where: {
      id: subscription.id,
      status: subscription.status,
      frozenAt: subscription.frozenAt,
      ...(returnedDays > 0 ? { freezeDaysUsed: { gte: returnedDays } } : {}),
    },
    data: {
      status: nextStatus,
      frozenAt: null,
      frozenUntil: null,
      currentPeriodEnd: newPeriodEnd,
      freezeDaysCharged: 0,
      ...(returnedDays > 0 ? { freezeDaysUsed: { decrement: returnedDays } } : {}),
    },
  });
  if (claimed.count === 0) return null;

  await pushUpcoming(
    tx,
    { ...subscription, from: subscription.currentPeriodEnd, end: newPeriodEnd },
    now,
  );
  return { newPeriodEnd, extendedDays, returnedDays };
}
