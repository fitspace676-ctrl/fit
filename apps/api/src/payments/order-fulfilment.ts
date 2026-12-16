import { CreditPackStatus, MS_PER_DAY, SubscriptionInterval } from '@fit/db';
import type { SubscriptionTerms } from '../subscriptions/subscription-periods';

/**
 * What paying for an order grants, shared by the instant stub purchase and the
 * provider-settled one so both grant exactly the same thing.
 *
 * - `package` — a plain plan: the PAID order (+ captured payment) IS the grant.
 * - `credit_pack` — a {@link CreditPack} of `credits` is minted against the order.
 * - `shop` — the stock was already drawn down when the order was placed; paying
 *   only flips the order.
 * - `subscription_start` — the first paid period of a plan: paying enrols the
 *   member (subscription ACTIVE, provider `flitt`, first-period invoice tied to
 *   the order) on the snapshotted terms. See `subscriptions/subscription-periods.ts`.
 * - `subscription_renewal` — one manually paid period of an existing
 *   subscription: paying advances it from `periodEnd` exactly as a successful
 *   renewal charge does. `periodEnd` is the period end the order was opened
 *   against (ISO) — the guard that makes a second paid order for the same period
 *   advance nothing.
 *
 * Stored as a JSON snapshot on each `PaymentAttempt` so a later catalogue edit
 * (a pack's credit count, its validity) cannot change what was bought.
 */
export type OrderFulfilment =
  | { kind: 'package'; planId: string }
  | {
      kind: 'credit_pack';
      planId: string;
      name: string;
      credits: number;
      validityDays: number | null;
      /** The service the pack pays for; absent on an order opened before packs had one. */
      serviceId?: string | null;
    }
  | { kind: 'shop' }
  | {
      kind: 'subscription_start';
      planId: string;
      planName: string;
      /** The plan's price per period (MINOR units) — snapshotted onto the subscription. */
      priceAmount: number;
      currency: string;
      interval: SubscriptionInterval;
      /** Absent on an order opened before periods had a length: one interval. */
      intervalCount?: number;
      /** A plan sold once — the subscription does not renew. */
      oneTime?: boolean;
      /** The later start the buyer chose (ISO); absent when it begins with the payment. */
      startsAt?: string;
    }
  | {
      kind: 'subscription_renewal';
      subscriptionId: string;
      periodEnd: string;
      /** What the period was sold at; absent on an older order: the membership's own terms. */
      terms?: SubscriptionTerms;
    };

/** The slice of a transaction client {@link mintCreditPack} needs (tenant-scoped or base). */
export interface CreditPackMintClient {
  creditPack: {
    create(args: {
      data: {
        gymId: string;
        memberId: string;
        planId: string;
        orderId: string;
        serviceId: string | null;
        name: string;
        totalCredits: number;
        remainingCredits: number;
        expiresAt: Date | null;
        status: typeof CreditPackStatus.ACTIVE;
      };
      select: { id: true };
    }): Promise<{ id: string }>;
  };
}

/**
 * Mint the credit pack an order bought, inside the caller's transaction. The
 * expiry runs from `now` — the moment of purchase on the stub path, the moment
 * the payment was confirmed on the provider path (a buyer does not lose validity
 * days to a slow bank).
 */
export async function mintCreditPack(
  tx: CreditPackMintClient,
  input: {
    gymId: string;
    memberId: string;
    orderId: string;
    planId: string;
    name: string;
    credits: number;
    validityDays: number | null;
    serviceId: string | null;
    now?: Date;
  },
): Promise<string> {
  const now = input.now ?? new Date();
  const expiresAt =
    input.validityDays !== null ? new Date(now.getTime() + input.validityDays * MS_PER_DAY) : null;
  const pack = await tx.creditPack.create({
    data: {
      gymId: input.gymId,
      memberId: input.memberId,
      planId: input.planId,
      orderId: input.orderId,
      serviceId: input.serviceId,
      name: input.name,
      totalCredits: input.credits,
      remainingCredits: input.credits,
      expiresAt,
      status: CreditPackStatus.ACTIVE,
    },
    select: { id: true },
  });
  return pack.id;
}

/** Parse a stored snapshot defensively — an unknown shape grants nothing extra. */
export function parseFulfilment(value: unknown): OrderFulfilment | null {
  if (!value || typeof value !== 'object') return null;
  const record = value as Record<string, unknown>;
  switch (record.kind) {
    case 'package':
      return typeof record.planId === 'string' ? { kind: 'package', planId: record.planId } : null;
    case 'shop':
      return { kind: 'shop' };
    case 'credit_pack':
      if (
        typeof record.planId === 'string' &&
        typeof record.name === 'string' &&
        typeof record.credits === 'number' &&
        Number.isInteger(record.credits) &&
        record.credits > 0 &&
        (record.validityDays === null || typeof record.validityDays === 'number')
      ) {
        return {
          kind: 'credit_pack',
          planId: record.planId,
          name: record.name,
          credits: record.credits,
          validityDays: record.validityDays,
          serviceId: typeof record.serviceId === 'string' ? record.serviceId : null,
        };
      }
      return null;
    case 'subscription_start':
      if (
        typeof record.planId === 'string' &&
        typeof record.planName === 'string' &&
        typeof record.priceAmount === 'number' &&
        Number.isInteger(record.priceAmount) &&
        record.priceAmount >= 0 &&
        typeof record.currency === 'string' &&
        Object.values(SubscriptionInterval).includes(record.interval as SubscriptionInterval)
      ) {
        return {
          kind: 'subscription_start',
          planId: record.planId,
          planName: record.planName,
          priceAmount: record.priceAmount,
          currency: record.currency,
          interval: record.interval as SubscriptionInterval,
          intervalCount:
            typeof record.intervalCount === 'number' &&
            Number.isInteger(record.intervalCount) &&
            record.intervalCount >= 1
              ? record.intervalCount
              : 1,
          oneTime: record.oneTime === true,
          ...(typeof record.startsAt === 'string' && !Number.isNaN(Date.parse(record.startsAt))
            ? { startsAt: record.startsAt }
            : {}),
        };
      }
      return null;
    case 'subscription_renewal':
      if (
        typeof record.subscriptionId === 'string' &&
        typeof record.periodEnd === 'string' &&
        !Number.isNaN(Date.parse(record.periodEnd))
      ) {
        return {
          kind: 'subscription_renewal',
          subscriptionId: record.subscriptionId,
          periodEnd: record.periodEnd,
          ...parseTerms(record.terms),
        };
      }
      return null;
    default:
      return null;
  }
}

function parseTerms(value: unknown): { terms?: SubscriptionTerms } {
  if (typeof value !== 'object' || value === null) return {};
  const { priceAmount, currency, interval, intervalCount } = value as Record<string, unknown>;
  if (
    typeof priceAmount !== 'number' ||
    !Number.isInteger(priceAmount) ||
    priceAmount < 0 ||
    typeof currency !== 'string' ||
    !Object.values(SubscriptionInterval).includes(interval as SubscriptionInterval) ||
    typeof intervalCount !== 'number' ||
    !Number.isInteger(intervalCount) ||
    intervalCount < 1
  ) {
    return {};
  }
  return {
    terms: { priceAmount, currency, interval: interval as SubscriptionInterval, intervalCount },
  };
}
