// @fit/types — member-facing subscription freeze/pause contracts (Zod schemas + types).
//
// Shapes crossing the API boundary for the freeze (pause) flow (T8.4): the
// `POST /subscriptions/:id/freeze` request a member submits to pause their
// membership, and the freeze / unfreeze responses. The API validates the inbound
// body with `freezeSubscriptionSchema` and the member clients reuse the inferred
// types, so the panel and the controller can never drift on the wire format.
//
// Distinct from the staff console's subscription-*plan* CRUD (`subscriptions-admin.ts`,
// T8.2): this is a member acting on their *own* `Subscription`. The per-plan freeze
// allowance (`freezeDaysPerPeriod`) is enforced server-side — a request that would
// overrun it is a `422 EXCEEDS_FREEZE_ALLOWANCE` carrying `remainingDays` — and a
// re-freeze of an already-frozen subscription is a `409 ALREADY_FROZEN`.

import { z } from 'zod';
import {
  hostedPaymentProviderSchema,
  paymentReturnTargetSchema,
  type PaymentAction,
} from './online-payments';

/* -------------------------------------------------------------------------- */
/*  POST /subscriptions  &  POST /admin/subscriptions/enroll  (enrolment, T5.3) */
/* -------------------------------------------------------------------------- */

/**
 * Body for `POST /subscriptions` — a member enrolling *themselves* on a plan. Only
 * the `planId` crosses the wire; the member is resolved from the session (never a
 * member id on the wire) and the price / currency / interval are snapshotted
 * server-side from the plan, so the client can't dictate the terms it pays.
 */
export const enrollSubscriptionSchema = z.object({
  planId: z.string().trim().min(1, 'A plan is required'),
  /**
   * Where the payment provider sends the member back to when the plan must be
   * paid online first (`web`, the default, or `app`). Ignored on the stub path.
   */
  returnTo: paymentReturnTargetSchema.optional(),
  /** Which of the gym's active providers to pay through; the gym's first when absent. */
  paymentProvider: hostedPaymentProviderSchema.optional(),
});

/** Validated `POST /subscriptions` body — {@link enrollSubscriptionSchema}. */
export type EnrollSubscriptionData = z.infer<typeof enrollSubscriptionSchema>;

/**
 * A subscription's lifecycle state on the wire — mirrors the Prisma
 * `SubscriptionStatus` enum. A fresh enrolment is `ACTIVE`, or `TRIAL` when the plan
 * has a free trial (`trialDays > 0`) that has yet to convert on the first charge.
 */
export const enrolledSubscriptionStatusSchema = z.enum([
  'TRIAL',
  'ACTIVE',
  'PAST_DUE',
  'FROZEN',
  'CANCELED',
  'EXPIRED',
]);

/**
 * The subscription an enrolment created, echoed back so the caller (member
 * checkout or the staff console) can render the new membership without a follow-up
 * read. `priceAmount` is in the currency's MINOR units, snapshotted from the plan
 * at enrolment; `planName` is `null` only if the plan is later deleted (the
 * subscription survives via `SetNull`). `currentPeriodStart` / `currentPeriodEnd`
 * are ISO-8601 instants bounding the first paid period.
 */
export const enrolledSubscriptionSchema = z.object({
  id: z.string().min(1),
  status: enrolledSubscriptionStatusSchema,
  planId: z.string().nullable(),
  planName: z.string().nullable(),
  priceAmount: z.number().int().nonnegative(),
  currency: z.string(),
  interval: z.enum(['DAY', 'WEEK', 'MONTH', 'YEAR']),
  intervalCount: z.number().int().positive().default(1),
  currentPeriodStart: z.string(),
  currentPeriodEnd: z.string(),
  cancelAtPeriodEnd: z.boolean(),
  createdAt: z.string(),
});
export type EnrolledSubscription = z.infer<typeof enrolledSubscriptionSchema>;

/**
 * Successful enrolment response (`201`) for both `POST /subscriptions` (member)
 * and `POST /admin/subscriptions/enroll` (staff): the newly created
 * {@link EnrolledSubscription}. Enrolment is rejected with `404
 * SUBSCRIPTION_PLAN_NOT_FOUND` (unknown / cross-tenant plan), `409
 * SUBSCRIPTION_PLAN_INACTIVE` (a deactivated plan), and `409 ALREADY_SUBSCRIBED`
 * (the member already holds a live subscription — one live membership per member
 * per gym).
 */
export interface EnrollSubscriptionResponse {
  subscription: EnrolledSubscription;
}

/**
 * `POST /subscriptions` (the member's own enrolment) response. Identical to
 * {@link EnrollSubscriptionResponse} on the stub path and for a free trial. At a
 * gym that takes payment online through its own provider (Flitt), a paid plan is
 * NOT enrolled yet: `subscription` is `null` and `orderId` + `payment` describe the
 * first-period order the member must pay on `payment.checkoutUrl` (then follow
 * `GET /checkout/:orderId`, exactly as for `POST /checkout`). The subscription is
 * created when the payment is captured. `409 ONLINE_PAYMENTS_UNAVAILABLE` when the
 * gym has no provider and the stub is off.
 */
export interface SelfEnrollSubscriptionResponse {
  subscription: EnrolledSubscription | null;
  orderId?: string;
  payment?: PaymentAction;
}

/** Query for `GET /admin/subscriptions/enroll/renewal`. */
export const subscriptionRenewalQuerySchema = z.object({
  memberId: z.string().min(1),
  planId: z.string().min(1),
});

/** How many memberships a member holds now, and how many of those are not in force. */
export interface HeldMemberships {
  /** All of them: running, paused, and bought for later. */
  heldCount?: number;
  /** Of {@link heldCount}, the paused ones. */
  heldFrozen?: number;
  /** Of {@link heldCount}, the ones bought for later that have not begun. */
  heldUpcoming?: number;
}

/**
 * What selling `planId` to a member who still holds it would do: they get a second
 * membership, from `from` (the end of the last one) to `until`. `null` when they do not hold it
 * and the sale starts a new membership today.
 */
export interface SubscriptionRenewalPreview extends HeldMemberships {
  renewal: { from: string; until: string } | null;
  /** When the last of the member's memberships ends, of any plan; `null` for none. */
  heldUntil: string | null;
}

/** A calendar day of the gym (`YYYY-MM-DD`) a membership starts on. */
export const membershipStartDateSchema = z.string().date();

/** When a membership being bought begins: now, when the one held ends, or on a chosen day. */
export type MembershipStartChoice = 'NOW' | 'AFTER' | 'DATE';

/**
 * The starts offered to a buyer, the usual one first. Someone who holds a membership
 * mostly wants the new one to take over when it ends; a plan they already hold cannot
 * begin before that.
 */
export function membershipStartChoices(held: {
  samePlan: boolean;
  any: boolean;
}): MembershipStartChoice[] {
  if (held.samePlan) return ['AFTER', 'DATE'];
  return held.any ? ['AFTER', 'NOW', 'DATE'] : ['NOW', 'DATE'];
}

/** How far ahead a membership may be bought. */
export const MAX_START_DAYS_AHEAD = 365;

/** `422` code for a start day in the past or further than {@link MAX_START_DAYS_AHEAD}. */
export const START_DATE_INVALID_CODE = 'START_DATE_INVALID';

/** `409` code for moving the start of a membership already in force. */
export const SUBSCRIPTION_ALREADY_STARTED_CODE = 'SUBSCRIPTION_ALREADY_STARTED';

/** Body for `PATCH /admin/subscriptions/:id/start-date`: the day a bought-for-later membership begins. */
export const changeSubscriptionStartSchema = z.object({ startDate: membershipStartDateSchema });

/** The most days a single freeze request may span (one year — a generous ceiling the schema rejects past). */
export const MAX_FREEZE_DURATION_DAYS = 365;

/**
 * Body for `POST /admin/subscriptions/:id/cancel`. From `date`, a day of the gym, the
 * membership no longer works: today ends it at once, a later day at that day's start.
 */
export const cancelSubscriptionSchema = z.object({
  date: membershipStartDateSchema,
  reason: z
    .string()
    .trim()
    .max(300)
    .transform((value) => value || undefined)
    .optional(),
});
export type CancelSubscriptionInput = z.input<typeof cancelSubscriptionSchema>;
export type CancelSubscriptionData = z.infer<typeof cancelSubscriptionSchema>;
export interface CancelSubscriptionResponse {
  status: z.infer<typeof enrolledSubscriptionStatusSchema>;
  /** ISO instant from which the membership is no longer in force. */
  canceledAt: string;
}

/** `422` code for a cancellation day in the past, or on or after the day it ends anyway. */
export const CANCEL_DATE_INVALID_CODE = 'CANCEL_DATE_INVALID';

/** `409` code for cancelling a membership that is already over or cancelled. */
export const SUBSCRIPTION_NOT_CANCELABLE_CODE = 'SUBSCRIPTION_NOT_CANCELABLE';

/** Staff-only extension in whole days; ended periods finish at gym-local day end. */
export const extendSubscriptionSchema = z.object({
  days: z.number().int().min(1).max(3650),
  reason: z
    .string()
    .trim()
    .max(300)
    .transform((value) => value || undefined)
    .optional(),
});
export type ExtendSubscriptionInput = z.input<typeof extendSubscriptionSchema>;
export type ExtendSubscriptionData = z.infer<typeof extendSubscriptionSchema>;
export interface ExtendSubscriptionResponse {
  newPeriodEnd: string;
  status: z.infer<typeof enrolledSubscriptionStatusSchema>;
}

/**
 * Body for `POST /subscriptions/:id/freeze` — pause a membership from `startDate`
 * for `durationDays` whole days. `startDate` is an ISO-8601 instant; `durationDays`
 * is a positive integer (coerced, since a form may submit it as a string), capped
 * at {@link MAX_FREEZE_DURATION_DAYS}. The plan's `freezeDaysPerPeriod` allowance is
 * the real limit, enforced server-side against the period's prior usage.
 */
export const freezeSubscriptionSchema = z.object({
  startDate: z.string().datetime(),
  durationDays: z.coerce
    .number()
    .int('Duration must be a whole number of days')
    .min(1, 'Duration must be at least 1 day')
    .max(MAX_FREEZE_DURATION_DAYS, `A freeze can be at most ${MAX_FREEZE_DURATION_DAYS} days`),
});

/** Staff grants do not spend the member's allowance; the input ceiling is ten years. */
export const staffFreezeSubscriptionSchema = freezeSubscriptionSchema.extend({
  durationDays: z.coerce.number().int().min(1).max(3650),
});

/** Validated `POST /subscriptions/:id/freeze` body — {@link freezeSubscriptionSchema}. */
export type FreezeSubscriptionInput = z.input<typeof freezeSubscriptionSchema>;

/** Parsed `POST /subscriptions/:id/freeze` body (after coercion/defaults). */
export type FreezeSubscriptionData = z.infer<typeof freezeSubscriptionSchema>;

/**
 * Successful `POST /subscriptions/:id/freeze` response — the subscription is now
 * `FROZEN`; `frozenUntil` is the ISO-8601 instant it will auto-resume (the member
 * may unfreeze earlier).
 */
export interface FreezeSubscriptionResponse {
  frozenUntil: string;
}

/**
 * Successful `POST /subscriptions/:id/unfreeze` response — the subscription is back
 * to `ACTIVE` and `newPeriodEnd` is the ISO-8601 next-renewal instant after pushing
 * it out by the days actually spent frozen.
 */
export interface UnfreezeSubscriptionResponse {
  newPeriodEnd: string;
}
