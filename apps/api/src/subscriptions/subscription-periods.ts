import {
  InvoiceType,
  Prisma,
  SubscriptionStatus,
  addInterval,
  applyEvent,
  initialBillingPeriod,
  isLiveStatus,
  subscriptionInvoiceDescription,
  trialBillingPeriod,
  type SubscriptionInterval,
} from '@fit/db';
import { HOSTED_PAYMENT_PROVIDERS, type HeldMemberships } from '@fit/types';
import type { InvoiceService, InvoiceTxClient, IssuedInvoice } from '../billing/invoice.service';

/**
 * The two subscription writes that more than one path performs, as plain
 * transaction-callable functions so every path runs the same code:
 *
 * - {@link startSubscription} — enrol a member on a plan. Called by the stub
 *   enrolment (`SubscriptionEnrollmentService`, tenant-scoped transaction) and by
 *   the Flitt capture of a `subscription_start` order (`OnlinePaymentsService`,
 *   unscoped transaction) — so a paid-online subscription is created exactly as a
 *   stub-paid one is, only later.
 * - {@link applyRenewal} — persist one successfully paid period. Called by the
 *   renewal job after a gateway charge succeeds and by the Flitt capture of a
 *   `subscription_renewal` order (the member paid the period by hand).
 *
 * Plain functions rather than a service so `PaymentsModule` (a leaf module) can
 * call them without importing `SubscriptionsModule`.
 */

/**
 * The provider keys of a subscription the member pays by hand, each period, on the
 * hosted page of whichever provider the gym takes payment through; the key names the
 * one that took the last period. No card is stored and nothing is charged
 * automatically: the renewal job treats such a subscription's period end as an
 * unpaid charge (PAST_DUE → grace → expiry) without calling any gateway.
 */
export const MANUAL_PAY_PROVIDERS: string[] = [...HOSTED_PAYMENT_PROVIDERS];

/**
 * How many days before its period end a manually paid subscription's member is
 * reminded to pay ("your membership ends on <date> — pay to continue").
 */
export const MANUAL_RENEWAL_REMINDER_DAYS = 3;

/** Live statuses that lapse by date: everything live except FROZEN, which is paused. */
const LAPSABLE_STATUSES = [
  SubscriptionStatus.TRIAL,
  SubscriptionStatus.ACTIVE,
  SubscriptionStatus.PAST_DUE,
] as const;

/**
 * A subscription that still holds its plan's slot at `now`: FROZEN (paused, not
 * over), or any other live status whose period has not ended yet. A live status
 * past its period end is over — the renewal job only moves it on when billing is
 * enabled — and does not stop the member buying the plan again.
 */
export function runningSubscriptionWhere(now: Date): Prisma.SubscriptionWhereInput {
  return {
    OR: [
      { status: SubscriptionStatus.FROZEN },
      { status: { in: [...LAPSABLE_STATUSES] }, currentPeriodEnd: { gte: now } },
    ],
  };
}

/** A membership bought for a later day: paid for, not in force until its period begins. */
export function isUpcoming(sub: { currentPeriodStart: Date }, now: Date): boolean {
  return sub.currentPeriodStart > now;
}

/** {@link HeldMemberships} of the memberships a member holds now. */
export function heldCounts(
  held: readonly { status: SubscriptionStatus; currentPeriodStart: Date }[],
  now: Date,
): Required<HeldMemberships> {
  const begun = held.filter((sub) => !isUpcoming(sub, now));
  return {
    heldCount: held.length,
    heldFrozen: begun.filter((sub) => sub.status === SubscriptionStatus.FROZEN).length,
    heldUpcoming: held.length - begun.length,
  };
}

/**
 * A member's memberships as a reader should take them: those that have begun first
 * (latest-ending first), then the ones bought for later (next to begin first). The
 * first one is the member's current membership, or their next when none has begun.
 */
export function currentFirst<T extends { currentPeriodStart: Date; currentPeriodEnd: Date }>(
  subs: readonly T[],
  now: Date,
): T[] {
  const begun = subs.filter((sub) => !isUpcoming(sub, now));
  const upcoming = subs.filter((sub) => isUpcoming(sub, now));
  begun.sort((a, b) => b.currentPeriodEnd.getTime() - a.currentPeriodEnd.getTime());
  upcoming.sort((a, b) => a.currentPeriodStart.getTime() - b.currentPeriodStart.getTime());
  return [...begun, ...upcoming];
}

type ChainLink = {
  memberId: string;
  planId: string | null;
  currentPeriodStart: Date;
  currentPeriodEnd: Date;
};

/** Whether `next` is the same plan bought again to begin the moment `sub` ends. */
function follows(next: ChainLink, sub: ChainLink): boolean {
  return (
    sub.planId !== null &&
    next.planId === sub.planId &&
    next.memberId === sub.memberId &&
    next.currentPeriodStart > sub.currentPeriodStart &&
    Math.abs(next.currentPeriodStart.getTime() - sub.currentPeriodEnd.getTime()) <= 1000
  );
}

/**
 * The same plan bought again to follow itself, read as the one unbroken membership it
 * is: it began when the first was bought and ends, or renews, as the last one does.
 * For figures about people and recurring money, where a renewal is neither a member
 * lost nor a second membership.
 */
export function joinFollowed<T extends ChainLink & { status: SubscriptionStatus; createdAt: Date }>(
  subs: readonly T[],
): T[] {
  const joined: T[] = [];
  /** The last link of each member's plan so far, and where its chain sits in `joined`. */
  const tails = new Map<string, { tail: T; index: number }>();
  const inOrder = [...subs].sort(
    (a, b) => a.currentPeriodStart.getTime() - b.currentPeriodStart.getTime(),
  );
  for (const sub of inOrder) {
    const key = `${sub.memberId}:${sub.planId}`;
    const chain = tails.get(key);
    if (!chain || !follows(sub, chain.tail)) {
      tails.set(key, { tail: sub, index: joined.push(sub) - 1 });
      continue;
    }
    const first = joined[chain.index]!;
    joined[chain.index] = {
      ...sub,
      createdAt: first.createdAt,
      currentPeriodStart: first.currentPeriodStart,
      // Paused or unpaid is said by the one in force, not by what waits behind it.
      status: isLiveStatus(first.status) ? first.status : sub.status,
    };
    chain.tail = sub;
  }
  return joined;
}

/** Until when `sub` runs on without a gap, whatever is bought to follow it included. */
export function runsUntil<
  T extends { status: SubscriptionStatus; currentPeriodStart: Date; currentPeriodEnd: Date },
>(sub: T, held: readonly T[]): Date {
  let end = sub.currentPeriodEnd;
  const later = held
    .filter((other) => isLiveStatus(other.status) && other.currentPeriodEnd > end)
    .sort((a, b) => a.currentPeriodStart.getTime() - b.currentPeriodStart.getTime());
  for (const next of later) {
    if (next.currentPeriodStart.getTime() - end.getTime() > 1000) break;
    if (next.currentPeriodEnd > end) end = next.currentPeriodEnd;
  }
  return end;
}

/** Thrown by {@link startSubscription} when the member already holds this plan, still running. */
export class AlreadySubscribedError extends Error {
  constructor() {
    super('The member already holds a live subscription to this plan');
    this.name = 'AlreadySubscribedError';
  }
}

/**
 * The slice of a transaction client {@link startSubscription} needs — structural so
 * both the tenant-scoped enrolment transaction and the unscoped capture
 * transaction satisfy it (the {@link InvoiceTxClient} pattern).
 */
export interface SubscriptionStartClient extends InvoiceTxClient {
  subscription: {
    findFirst(args: {
      where: Prisma.SubscriptionWhereInput;
      orderBy: { currentPeriodEnd: 'desc' };
      select: { id: true; currentPeriodEnd: true };
    }): Promise<{ id: string; currentPeriodEnd: Date } | null>;
    updateMany(args: {
      where: Prisma.SubscriptionWhereInput;
      data: Prisma.SubscriptionUpdateManyMutationInput;
    }): Promise<{ count: number }>;
    create(args: {
      data: Prisma.SubscriptionUncheckedCreateInput;
      select: { id: true };
    }): Promise<{ id: string }>;
  };
}

/** What an invoice says of a period: the money paid, and what a discount took off. */
function billed(priceAmount: number, charged = priceAmount) {
  return { amount: charged, discountAmount: Math.max(0, priceAmount - charged) };
}

export interface StartSubscriptionInput {
  gymId: string;
  memberId: string;
  /** The plan enrolled on; `null` when it was deleted between payment and capture. */
  planId: string | null;
  planName: string | null;
  /** Snapshotted terms: the price per period in MINOR units, currency and cadence. */
  priceAmount: number;
  currency: string;
  /** What was really paid for this period when a sale discounted it; the invoice carries it. */
  charged?: number;
  interval: SubscriptionInterval;
  /** How many `interval`s one period lasts; `1` when absent. */
  intervalCount?: number;
  /** A plan sold once: the subscription ends with its period instead of renewing. */
  oneTime?: boolean;
  /** `> 0` starts a free TRIAL (no invoice); `0` starts a paid ACTIVE period. */
  trialDays: number;
  /** `Subscription.provider` — `stub` (instant path) or one of {@link MANUAL_PAY_PROVIDERS}. */
  provider: string;
  /** The paid order the first-period invoice belongs to (hosted payment), else none. */
  orderId?: string | null;
  /** Enrolment time, or the moment the payment was confirmed: the period start unless {@link startsAt}. */
  now: Date;
  /** The later start the buyer chose; ignored once it has passed. */
  startsAt?: Date | null;
  /** The plan bought again to follow itself: its invoice says renewal. */
  renewal?: boolean;
}

/**
 * Create a member's subscription inside the caller's transaction: the plan's live
 * slot is checked (and backstopped by the partial unique index — a racing insert's
 * `P2002` is mapped to the same {@link AlreadySubscribedError}), the first period
 * (or the trial) is computed from `now`, the plan's terms are snapshotted, and a
 * paid start mints the numbered first-period invoice in the same transaction.
 * The caller announces the invoice (`InvoiceService.announcePaid`) after commit.
 *
 * With a later `startsAt` the membership is paid for now and begins then. It may
 * follow a running one of the same plan, never overlap it, and that one stops
 * renewing by itself: what comes after it is already bought.
 */
export async function startSubscription(
  tx: SubscriptionStartClient,
  invoices: Pick<InvoiceService, 'issue'>,
  input: StartSubscriptionInput,
): Promise<{ subscriptionId: string; invoice: IssuedInvoice | null }> {
  // A member may hold several memberships at once, but never two running copies
  // of the same plan. A subscription to a deleted plan (`planId: null`) holds no
  // plan's slot.
  const startsAt = input.startsAt && input.startsAt > input.now ? input.startsAt : null;
  if (input.planId) {
    const samePlan = { gymId: input.gymId, memberId: input.memberId, planId: input.planId };
    const running = await tx.subscription.findFirst({
      where: { ...samePlan, ...runningSubscriptionWhere(input.now) },
      orderBy: { currentPeriodEnd: 'desc' },
      select: { id: true, currentPeriodEnd: true },
    });
    if (running && !(startsAt && running.currentPeriodEnd <= startsAt)) {
      throw new AlreadySubscribedError();
    }
    if (running) {
      await tx.subscription.updateMany({
        where: { ...samePlan, ...runningSubscriptionWhere(input.now) },
        data: { cancelAtPeriodEnd: true },
      });
    }

    // The same plan, bought before and now over by date but still carrying a live
    // status — nothing moves it on while the renewal job is off. It is closed here
    // as EXPIRED, so it stops holding the plan's slot and reads as ended everywhere.
    await tx.subscription.updateMany({
      where: {
        ...samePlan,
        status: { in: [...LAPSABLE_STATUSES] },
        currentPeriodEnd: { lt: input.now },
      },
      data: { status: SubscriptionStatus.EXPIRED },
    });
  }

  const periodStart = startsAt ?? input.now;
  const isTrial = input.trialDays > 0;
  const { currentPeriodStart, currentPeriodEnd } = isTrial
    ? trialBillingPeriod(periodStart, input.trialDays)
    : initialBillingPeriod(periodStart, input.interval, input.intervalCount ?? 1);

  let subscriptionId: string;
  try {
    const created = await tx.subscription.create({
      data: {
        gymId: input.gymId,
        planId: input.planId,
        memberId: input.memberId,
        status: isTrial ? SubscriptionStatus.TRIAL : SubscriptionStatus.ACTIVE,
        priceAmount: input.priceAmount,
        currency: input.currency,
        interval: input.interval,
        intervalCount: input.intervalCount ?? 1,
        cancelAtPeriodEnd: input.oneTime ?? false,
        currentPeriodStart,
        currentPeriodEnd,
        scheduledFor: startsAt,
        provider: input.provider,
      },
      select: { id: true },
    });
    subscriptionId = created.id;
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      throw new AlreadySubscribedError();
    }
    throw error;
  }

  // A trial charges nothing yet (the renewal job — or the member's manual payment —
  // raises the first invoice when it converts), so none is minted for it.
  const invoice = isTrial
    ? null
    : await invoices.issue(tx, {
        gymId: input.gymId,
        memberId: input.memberId,
        subscriptionId,
        orderId: input.orderId ?? null,
        ...billed(input.priceAmount, input.charged),
        currency: input.currency,
        type: InvoiceType.MEMBERSHIP,
        description: subscriptionInvoiceDescription(
          input.planName,
          input.interval,
          input.renewal ? 'renewal' : 'enrolment',
          input.intervalCount ?? 1,
        ),
        // Paid now, whenever it starts.
        issuedAt: startsAt ? input.now : currentPeriodStart,
      });

  return { subscriptionId, invoice };
}

/** What one period of a membership costs and how long it lasts. */
export type SubscriptionTerms = Pick<
  RenewableSubscription,
  'priceAmount' | 'currency' | 'interval'
> & { intervalCount: number };

/**
 * The terms the NEXT period is sold on: the plan's price and length today, not the
 * ones the member first bought at. A period already paid for is never touched. Only
 * a membership whose plan was deleted keeps its own terms.
 */
export function renewalTerms(
  sub: SubscriptionTerms & { plan: Partial<SubscriptionTerms> | null },
): SubscriptionTerms {
  const { plan } = sub;
  const own = {
    priceAmount: sub.priceAmount,
    currency: sub.currency,
    interval: sub.interval,
    intervalCount: sub.intervalCount,
  };
  if (plan?.priceAmount === undefined || !plan.interval) return own;
  return {
    priceAmount: plan.priceAmount,
    currency: plan.currency ?? sub.currency,
    interval: plan.interval,
    intervalCount: plan.intervalCount ?? 1,
  };
}

/** The plan columns {@link renewalTerms} reads. */
export const RENEWAL_TERMS_SELECT = {
  priceAmount: true,
  currency: true,
  interval: true,
  intervalCount: true,
} satisfies Prisma.SubscriptionPlanSelect;

/**
 * The end of a paid membership moved to begin at `start`: as many whole periods as
 * it was sold with, counted on the calendar from the new day (a month from 23
 * January, not 28 days because it used to start in February).
 */
export function movedPeriodEnd(
  sub: {
    status: SubscriptionStatus;
    currentPeriodStart: Date;
    currentPeriodEnd: Date;
    interval: SubscriptionInterval;
    intervalCount: number;
  },
  start: Date,
): Date {
  const from = sub.currentPeriodStart;
  const length = sub.currentPeriodEnd.getTime() - from.getTime();
  if (sub.status !== SubscriptionStatus.TRIAL) {
    for (let periods = 1; periods <= 60; periods += 1) {
      const count = sub.intervalCount * periods;
      const end = addInterval(from, sub.interval, count);
      // A period moved before may differ by a month's length from a fresh one.
      if (Math.abs(end.getTime() - sub.currentPeriodEnd.getTime()) < periodTolerance(sub.interval))
        return addInterval(start, sub.interval, count);
      if (end > sub.currentPeriodEnd) break;
    }
  }
  return new Date(start.getTime() + length);
}

const DAY_MS = 86_400_000;

function periodTolerance(interval: SubscriptionInterval): number {
  return interval === 'MONTH' || interval === 'YEAR' ? 4 * DAY_MS : DAY_MS / 4;
}

/** The slice of a transaction client {@link applyRenewal} needs. */
export interface RenewalClient extends InvoiceTxClient {
  subscription: {
    updateMany(args: {
      where: { id: string; currentPeriodEnd: Date; status: SubscriptionStatus };
      data: Prisma.SubscriptionUpdateManyMutationInput;
    }): Promise<{ count: number }>;
  };
}

/** The observed subscription a renewal applies to; `(currentPeriodEnd, status)` is the guard. */
export interface RenewableSubscription {
  id: string;
  gymId: string;
  memberId: string;
  status: SubscriptionStatus;
  currentPeriodEnd: Date;
  priceAmount: number;
  currency: string;
  interval: SubscriptionInterval;
  intervalCount?: number;
  planName: string | null;
}

/**
 * Persist one successfully paid period, inside the caller's transaction: `RENEW`
 * the status (`PAST_DUE`/`TRIAL` → `ACTIVE`, or the `ACTIVE` self-loop; a FROZEN
 * one stays paused), roll the period end forward, reset the per-period freeze
 * allowance, clear the dunning ladder, stamp the provider that settled it, and mint
 * the renewal invoice. The update is conditional on the OBSERVED
 * `(currentPeriodEnd, status)`, so a period is advanced at most once however many
 * runners (the job, a replica, two paid orders for the same period) try: the loser
 * matches nothing and gets `null` — no advance, no invoice.
 *
 * Paid before the current period is over, the new one is added to its end and
 * `currentPeriodStart` stays: moving it to the future would read as a membership
 * not yet in force and lock the member out of the days they still have.
 */
export async function applyRenewal(
  tx: RenewalClient,
  invoices: Pick<InvoiceService, 'issue'>,
  input: {
    sub: RenewableSubscription;
    nextPeriodStart: Date;
    nextPeriodEnd: Date;
    provider: string;
    /** Overwrites `Subscription.providerRef` only when defined (the stub returns none). */
    providerRef?: string | null;
    /** The paid order this period belongs to (manual payment), else none. */
    orderId?: string | null;
    /** The terms the new period was sold on, when they may differ from its own ({@link renewalTerms}). */
    terms?: SubscriptionTerms;
    /** What was really paid for this period when a sale discounted it; the invoice carries it. */
    charged?: number;
    now?: Date;
  },
): Promise<IssuedInvoice | null> {
  const sub = { ...input.sub, ...input.terms };
  const now = input.now ?? new Date();
  const early = input.nextPeriodStart > now;
  const frozen = sub.status === SubscriptionStatus.FROZEN;
  const data: Prisma.SubscriptionUpdateManyMutationInput = {
    status: frozen ? sub.status : applyEvent(sub.status, 'RENEW'),
    ...(early ? {} : { currentPeriodStart: input.nextPeriodStart }),
    currentPeriodEnd: input.nextPeriodEnd,
    freezeDaysUsed: 0,
    paymentRetries: 0,
    // A period paid after the membership was cancelled is a membership in force again.
    canceledAt: null,
    provider: input.provider,
    ...input.terms,
  };
  if (input.providerRef !== undefined) data.providerRef = input.providerRef;

  const { count } = await tx.subscription.updateMany({
    where: { id: sub.id, currentPeriodEnd: sub.currentPeriodEnd, status: sub.status },
    data,
  });
  if (count === 0) return null;

  return invoices.issue(tx, {
    gymId: sub.gymId,
    memberId: sub.memberId,
    subscriptionId: sub.id,
    orderId: input.orderId ?? null,
    ...billed(sub.priceAmount, input.charged),
    currency: sub.currency,
    type: InvoiceType.MEMBERSHIP,
    description: subscriptionInvoiceDescription(
      sub.planName,
      sub.interval,
      'renewal',
      sub.intervalCount ?? 1,
    ),
    // Paid today for a period that starts later: the invoice carries today's date.
    issuedAt: early ? now : input.nextPeriodStart,
  });
}

/**
 * One more period of the plan `sub` holds, paid at `now`. While `sub` still runs it is a
 * membership of its own that begins the moment `sub` ends: no day is lost, and the
 * member is seen to hold two. Otherwise (its period is over, or a charge on it is
 * overdue) the row itself is paid up and rolls on ({@link applyRenewal}).
 *
 * `null` when `sub` changed since it was read, or something already follows it.
 */
export async function continueSubscription(
  tx: SubscriptionStartClient & RenewalClient,
  invoices: Pick<InvoiceService, 'issue'>,
  input: {
    sub: RenewableSubscription & { planId: string | null };
    terms: SubscriptionTerms;
    /** A plan sold once: the new membership ends with its period too. */
    oneTime: boolean;
    provider: string;
    orderId?: string | null;
    /** What was really paid for this period when a sale discounted it; the invoice carries it. */
    charged?: number;
    now: Date;
  },
): Promise<{ subscriptionId: string; periodEnd: Date; invoice: IssuedInvoice } | null> {
  const { sub, terms, now } = input;
  const next = nextManualPeriod(sub.currentPeriodEnd, terms.interval, terms.intervalCount, now);
  if (
    sub.planId === null ||
    sub.currentPeriodEnd <= now ||
    sub.status === SubscriptionStatus.PAST_DUE
  ) {
    const invoice = await applyRenewal(tx, invoices, {
      sub,
      ...next,
      provider: input.provider,
      orderId: input.orderId,
      charged: input.charged,
      terms,
      now,
    });
    return invoice && { subscriptionId: sub.id, periodEnd: next.nextPeriodEnd, invoice };
  }
  // Claims the row, so an extension or a pause running at the same time either lands
  // before (and this sale is refused) or sees the new membership and moves it along.
  const { count } = await tx.subscription.updateMany({
    where: { id: sub.id, currentPeriodEnd: sub.currentPeriodEnd, status: sub.status },
    data: { cancelAtPeriodEnd: true },
  });
  if (count === 0) return null;
  try {
    const { subscriptionId, invoice } = await startSubscription(tx, invoices, {
      gymId: sub.gymId,
      memberId: sub.memberId,
      planId: sub.planId,
      planName: sub.planName,
      ...terms,
      oneTime: input.oneTime,
      trialDays: 0,
      provider: input.provider,
      orderId: input.orderId,
      charged: input.charged,
      now,
      startsAt: sub.currentPeriodEnd,
      renewal: true,
    });
    return invoice && { subscriptionId, periodEnd: next.nextPeriodEnd, invoice };
  } catch (error) {
    if (error instanceof AlreadySubscribedError) return null;
    throw error;
  }
}

/**
 * The period a payment made at `now` buys: from the end of the current one, so no
 * day already paid for is lost, or from today when that end has passed (the member
 * had no access since, and does not pay for those days).
 */
export function nextManualPeriod(
  periodEnd: Date,
  interval: SubscriptionInterval,
  intervalCount = 1,
  now = new Date(),
): { nextPeriodStart: Date; nextPeriodEnd: Date } {
  const start = periodEnd > now ? periodEnd : now;
  return {
    nextPeriodStart: start,
    nextPeriodEnd: addInterval(start, interval, intervalCount),
  };
}

/** The slice of a transaction client {@link pushUpcoming} needs. */
export interface PushUpcomingClient {
  subscription: {
    findMany(args: {
      where: Prisma.SubscriptionWhereInput;
      orderBy: { currentPeriodStart: 'asc' };
      select: { id: true; planId: true; currentPeriodStart: true; currentPeriodEnd: true };
    }): Promise<
      { id: string; planId: string | null; currentPeriodStart: Date; currentPeriodEnd: Date }[]
    >;
    updateMany(args: {
      where: Prisma.SubscriptionWhereInput;
      data: Prisma.SubscriptionUpdateManyMutationInput;
    }): Promise<{ count: number }>;
  };
}

/**
 * A membership now ends later than `from` (a pause given back, a later payment): what
 * was bought to follow it moves with it, so every paid day is still there. That is
 * every upcoming one of the same plan it would overlap, and one of another plan that
 * was to begin the moment it ended; whatever follows those moves in turn.
 */
export async function pushUpcoming(
  tx: PushUpcomingClient,
  after: {
    id: string;
    gymId: string;
    memberId: string;
    planId: string | null;
    from: Date;
    end: Date;
  },
  now: Date,
): Promise<void> {
  const upcoming = await tx.subscription.findMany({
    where: {
      id: { not: after.id },
      gymId: after.gymId,
      memberId: after.memberId,
      status: { in: [...LAPSABLE_STATUSES] },
      currentPeriodStart: { gt: now },
    },
    orderBy: { currentPeriodStart: 'asc' },
    select: { id: true, planId: true, currentPeriodStart: true, currentPeriodEnd: true },
  });
  /** Where a period that began at an old end begins now. */
  const moved = new Map([[after.from.getTime(), after.end.getTime()]]);
  let samePlanFree = after.end.getTime();
  for (const sub of upcoming) {
    const samePlan = after.planId !== null && sub.planId === after.planId;
    const start = sub.currentPeriodStart.getTime();
    const overlap = Math.max(moved.get(start) ?? 0, samePlan ? samePlanFree : 0) - start;
    if (overlap <= 0) continue;
    const end = sub.currentPeriodEnd.getTime() + overlap;
    await tx.subscription.updateMany({
      where: { id: sub.id },
      data: {
        currentPeriodStart: new Date(start + overlap),
        currentPeriodEnd: new Date(end),
      },
    });
    moved.set(sub.currentPeriodEnd.getTime(), end);
    if (samePlan) samePlanFree = end;
  }
}
