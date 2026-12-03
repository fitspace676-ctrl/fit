// @fit/types — recurring-membership subscription-plan admin contracts (Zod schemas + types).
//
// Shapes crossing the API boundary for the staff console's subscription-plan
// management (T8.2): the paginated `GET /admin/subscriptions` roster the admin
// table renders, the `GET /admin/subscriptions/:id` detail view, and the create /
// edit / deactivate writes. The API validates inbound queries/bodies with these
// Zod schemas and the `@fit/admin` console reuses the inferred types, so the table
// / form and the controller can never drift on the wire format.
//
// A subscription plan is a gym-curated *recurring* membership offering with a
// per-interval price, a renewal cadence, and a flat list of perk features —
// distinct from the one-off PT `PackagePlan` (T4.11) and a retail `Product`
// (T4.6). Price is carried in the currency's MINOR units (cents/tetri) as an
// integer, so no float rounding crosses the wire; the client formats it with
// `Intl.NumberFormat` against `currency` (ISO 4217). The features list mirrors the
// package plan's (a flat list edited as a whole on the form). Unlike a package
// plan there is no `sessionCount` (a recurring membership is open-ended) and the
// period is `intervalCount` × `interval` (a day, a week, ten days, three months,
// a year); a plan marked `oneTime` is sold once and does not renew.

import { z } from 'zod';
import { sortDirSchema } from './members';
import { branchAvailabilityQuerySchema, branchExclusivitySchema } from './locations-admin';

/**
 * A subscription plan's lifecycle within the gym, mirroring the Prisma
 * `SubscriptionPlanStatus` enum. `ACTIVE` is a plan the gym currently offers;
 * `INACTIVE` is soft-deactivated — hidden but retained (T8.2). The roster filter
 * and the status badge both key off this.
 */
export const subscriptionPlanStatusSchema = z.enum(['ACTIVE', 'INACTIVE']);

/** A subscription plan's lifecycle state — {@link subscriptionPlanStatusSchema}. */
export type SubscriptionPlanStatus = z.infer<typeof subscriptionPlanStatusSchema>;

/**
 * The unit a plan's period is counted in, mirroring the Prisma
 * `SubscriptionInterval` enum. A period is `intervalCount` of these — see
 * {@link MAX_INTERVAL_COUNT} for how many of each a plan may ask for.
 */
export const subscriptionIntervalSchema = z.enum(['DAY', 'WEEK', 'MONTH', 'YEAR']);

/** The unit of a plan's period — {@link subscriptionIntervalSchema}. */
export type SubscriptionInterval = z.infer<typeof subscriptionIntervalSchema>;

/**
 * The longest period a plan may have, per unit: up to a year of days or weeks,
 * one to twelve months, and exactly one year.
 */
export const MAX_INTERVAL_COUNT: Record<SubscriptionInterval, number> = {
  DAY: 365,
  WEEK: 52,
  MONTH: 12,
  YEAR: 1,
};

/** Whether `count` `interval`s is a period a plan may have. */
export function isValidPlanPeriod(interval: SubscriptionInterval, count: number): boolean {
  return Number.isInteger(count) && count >= 1 && count <= MAX_INTERVAL_COUNT[interval];
}

/**
 * Roughly how many days `count` `interval`s last (a month as 30, a year as 365) —
 * for comparing plans of different lengths, never for a period's real dates.
 */
export function approximatePlanPeriodDays(interval: SubscriptionInterval, count = 1): number {
  const steps = Math.max(1, Math.trunc(count));
  const days = { DAY: 1, WEEK: 7, MONTH: 30, YEAR: 365 } as const;
  return steps * days[interval];
}

/**
 * A price charged every `count` `interval`s as its monthly equivalent, in the same
 * minor units, not rounded: exact for months and years, a 30-day month for days
 * and weeks.
 */
export function planMonthlyEquivalent(
  priceAmount: number,
  interval: SubscriptionInterval,
  count = 1,
): number {
  const steps = Math.max(1, Math.trunc(count));
  if (interval === 'MONTH') return priceAmount / steps;
  if (interval === 'YEAR') return priceAmount / (steps * 12);
  return (priceAmount * 30) / approximatePlanPeriodDays(interval, steps);
}

/** Sortable columns for the subscription-plan roster. Mirrors the `orderBy` keys the service maps. */
export const subscriptionPlanSortSchema = z.enum(['name', 'price', 'status', 'createdAt']);

/** A column the subscription-plan roster may be sorted by — {@link subscriptionPlanSortSchema}. */
export type SubscriptionPlanSort = z.infer<typeof subscriptionPlanSortSchema>;

/** The most features a single subscription plan may list (keeps the form + stored row sane). */
export const MAX_SUBSCRIPTION_FEATURES = 20;

/**
 * Upper bound on a plan's editable freeze allowance (`freezeDaysPerPeriod`) and
 * class-credit allowance (`includedCredits`). A generous cap that keeps a fat-
 * fingered entry (or a hostile body) from storing an absurd value while staying
 * well above any realistic plan — no gym freezes a membership for years or grants
 * thousands of classes a period. Mirrored by the admin form's `max` attribute.
 */
export const MAX_SUBSCRIPTION_ALLOWANCE = 3650;

/**
 * Query for `GET /admin/subscriptions`. Pagination is mandatory server-side (`page`
 * is 1-based, `limit` capped at 100); `search` matches the plan name/description,
 * `status` narrows the list, and `sort` + `dir` drive ordering. Every field is
 * optional with a sensible default so a bare `GET /admin/subscriptions` is valid.
 * Numbers are coerced because they arrive as query strings.
 */
export const listAdminSubscriptionPlansQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  search: z.string().trim().max(100).optional(),
  status: subscriptionPlanStatusSchema.optional(),
  /**
   * Which branch the operator is looking at. Returns the plans that branch may
   * SELL — its exclusives plus every gym-wide plan — not the plans "belonging"
   * to it. See {@link branchAvailabilityQuerySchema}; omitted is every plan.
   */
  locationId: branchAvailabilityQuerySchema,
  sort: subscriptionPlanSortSchema.default('name'),
  dir: sortDirSchema.default('asc'),
});

/** Validated `GET /admin/subscriptions` query — {@link listAdminSubscriptionPlansQuerySchema}. */
export type ListAdminSubscriptionPlansQuery = z.infer<typeof listAdminSubscriptionPlansQuerySchema>;

/**
 * One subscription plan as the roster / billing-plans cards render it.
 * `priceAmount` is the per-interval price in `currency`'s minor units the UI
 * formats. `interval` and `intervalCount` are the period that price buys and
 * drive the price suffix; `oneTime` is a plan that does not renew. `featureCount` is the size of the
 * features list so the roster can show "3 features" without shipping the whole
 * list, and `features` is the ordered perk list itself (the billing-plans cards
 * show the first few as a checklist). `freezeDaysPerPeriod` is the plan's freeze
 * allowance (surfaced as a badge on the billing-plans card; `0` = freezing
 * disabled). `includedCredits` is the plan's per-period class-credit allowance
 * (`0` = unlimited classes). `trialDays` is the free-trial length in days (`0` = no
 * trial; a positive value enrols a member in a `TRIAL` before the first charge).
 * `subscriberCount` is the number of *live* subscriptions (`TRIAL` / `ACTIVE` /
 * `PAST_DUE` / `FROZEN`) currently on this plan — what the billing-plans screen
 * totals into subscriber counts and monthly-recurring-revenue. `popular` flags the
 * emphasised plan. `createdAt` is an ISO-8601 instant the UI formats locally.
 */
/**
 * The products a membership plan can be listed in. The admin billing board is
 * not one of them: staff always see every plan there, hidden or not.
 */
export const PLAN_CHANNELS = ['mobile', 'member', 'pos'] as const;
export type PlanChannel = (typeof PLAN_CHANNELS)[number];

export interface AdminSubscriptionPlanRow {
  id: string;
  name: string;
  priceAmount: number;
  currency: string;
  interval: SubscriptionInterval;
  /** How many `interval`s one period lasts. */
  intervalCount: number;
  /** Sold once: the subscription ends with its period instead of renewing. */
  oneTime: boolean;
  featureCount: number;
  features: string[];
  freezeDaysPerPeriod: number;
  includedCredits: number;
  trialDays: number;
  subscriberCount: number;
  popular: boolean;
  /** Listed in the mobile app ({@link PLAN_CHANNELS}). */
  visibleMobile: boolean;
  /** Listed in the member portal on the web. */
  visibleMember: boolean;
  /** Offered at the POS till. */
  visiblePos: boolean;
  status: SubscriptionPlanStatus;
  /**
   * The branch this plan is exclusive to, or **`null` for "sold at every
   * branch"** — the state of very nearly every row, and the opposite of what a
   * `null` branch means on a member or an order. The roster prints it as a badge
   * only when it is set; there is nothing to show for a gym-wide plan.
   */
  locationName: string | null;
  createdAt: string;
}

/**
 * Successful `GET /admin/subscriptions` response — one page of the roster plus the
 * totals the pager needs. `total` is the count *after* filters, `page` / `limit`
 * echo the request. An empty `data` is a normal result the table renders as its
 * empty state.
 */
export interface ListAdminSubscriptionPlansResponse {
  data: AdminSubscriptionPlanRow[];
  total: number;
  page: number;
  limit: number;
}

/**
 * One subscription plan as the detail / edit page needs it — the roster row (which
 * already carries the ordered `features` list) plus the `description` and the
 * `updatedAt` instant. A missing / cross-tenant id is a `404`, not an empty body,
 * so the page distinguishes "no such plan" from a valid record.
 */
export interface AdminSubscriptionPlanDetail extends AdminSubscriptionPlanRow {
  description: string;
  /**
   * The raw branch id the edit form binds its select to — `null` meaning **"sold
   * at every branch"**, which is the select's default option and not an empty
   * value to be filled in. The roster gets the resolved
   * {@link AdminSubscriptionPlanRow.locationName} instead, since it only prints.
   */
  locationId: string | null;
  updatedAt: string;
}

/** Successful `GET /admin/subscriptions/:id` response — the plan detail spread flat. */
export type GetAdminSubscriptionPlanResponse = AdminSubscriptionPlanDetail;

/**
 * The editable subscription-plan fields shared by the create + update bodies.
 * `name` is required; `description` is free text (empty allowed, normalised to
 * `''`). `priceAmount` is the per-interval price in the currency's minor units — a
 * non-negative integer, defaulting to `0`. `currency` is not client-settable — the
 * API stamps the gym's own `settings.locale.currency` when the plan is created, so
 * every plan is priced in the currency the gym configured. `interval` defaults to
 * `MONTH`. `features`
 * is the ordered perk list, each a short non-empty label, capped at
 * {@link MAX_SUBSCRIPTION_FEATURES}. `popular` defaults to `false`.
 * `freezeDaysPerPeriod` is the freeze allowance (max days a member may pause the
 * membership per period; `0` disables freezing) and `includedCredits` the per-
 * period class-credit allowance (`0` = unlimited) — both non-negative integers
 * capped at {@link MAX_SUBSCRIPTION_ALLOWANCE}, defaulting to the recurring-
 * membership defaults (30 freeze days, unlimited classes). `trialDays` is the free-
 * trial length (`0` = no trial), same bounds and default. Numbers are coerced
 * because the admin form submits them as strings.
 */
const subscriptionPlanProfileFields = {
  name: z.string().trim().min(1, 'Name is required').max(160),
  description: z.string().trim().max(2000).default(''),
  priceAmount: z.coerce
    .number()
    .int('Price must be a whole number of minor units')
    .nonnegative('Price cannot be negative')
    .default(0),
  interval: subscriptionIntervalSchema.default('MONTH'),
  /**
   * How many `interval`s one period lasts. The bound here is the widest any unit
   * allows; the API holds each unit to its own ({@link isValidPlanPeriod}).
   */
  intervalCount: z.coerce
    .number()
    .int('The period must be a whole number')
    .min(1, 'The period must be at least 1')
    .max(MAX_INTERVAL_COUNT.DAY, `The period cannot exceed ${MAX_INTERVAL_COUNT.DAY}`)
    .default(1),
  /** Sold once and not renewed. A real boolean: the form posts JSON. */
  oneTime: z.boolean().default(false),
  features: z
    .array(z.string().trim().min(1, 'A feature cannot be empty').max(120))
    .max(MAX_SUBSCRIPTION_FEATURES, `A plan can have at most ${MAX_SUBSCRIPTION_FEATURES} features`)
    .default([]),
  popular: z.coerce.boolean().default(false),
  /**
   * Where the plan is listed ({@link PLAN_CHANNELS}). Real booleans (the form
   * posts JSON). OPTIONAL here, unlike the rest of the profile: an edit that
   * omits them (an MCP tool changing only the price) must leave a hidden plan
   * hidden, so `undefined` means "unchanged". Create defaults them to `true`.
   */
  visibleMobile: z.boolean().optional(),
  visibleMember: z.boolean().optional(),
  visiblePos: z.boolean().optional(),
  freezeDaysPerPeriod: z.coerce
    .number()
    .int('Freeze days must be a whole number')
    .min(0, 'Freeze days cannot be negative')
    .max(MAX_SUBSCRIPTION_ALLOWANCE, `Freeze days cannot exceed ${MAX_SUBSCRIPTION_ALLOWANCE}`)
    .default(30),
  includedCredits: z.coerce
    .number()
    .int('Credits must be a whole number')
    .min(0, 'Credits cannot be negative')
    .max(MAX_SUBSCRIPTION_ALLOWANCE, `Credits cannot exceed ${MAX_SUBSCRIPTION_ALLOWANCE}`)
    .default(0),
  trialDays: z.coerce
    .number()
    .int('Trial days must be a whole number')
    .min(0, 'Trial days cannot be negative')
    .max(MAX_SUBSCRIPTION_ALLOWANCE, `Trial days cannot exceed ${MAX_SUBSCRIPTION_ALLOWANCE}`)
    .default(0),
  /**
   * The branch this plan is exclusive to, or **`null` for "sold at every
   * branch"** — see {@link branchExclusivitySchema}. Shared by create and edit,
   * so an edit that omits it widens the plan back to the whole gym, exactly as
   * omitting `features` clears them; the form posts the whole profile.
   */
  locationId: branchExclusivitySchema,
};

/**
 * Body for `POST /admin/subscriptions` — create a subscription plan (T8.2). The
 * profile fields plus an initial `status` that defaults to `ACTIVE` (a staff-added
 * plan is live unless explicitly created inactive). The API re-validates with this
 * exact schema, so the admin form and the controller can never drift.
 */
export const createSubscriptionPlanSchema = z.object({
  ...subscriptionPlanProfileFields,
  // A new plan is listed everywhere unless a channel is switched off.
  visibleMobile: z.boolean().default(true),
  visibleMember: z.boolean().default(true),
  visiblePos: z.boolean().default(true),
  status: subscriptionPlanStatusSchema.default('ACTIVE'),
});

/** Validated `POST /admin/subscriptions` body — {@link createSubscriptionPlanSchema}. */
export type CreateSubscriptionPlanInput = z.input<typeof createSubscriptionPlanSchema>;

/** Parsed `POST /admin/subscriptions` body (after defaults/transforms applied). */
export type CreateSubscriptionPlanData = z.infer<typeof createSubscriptionPlanSchema>;

/**
 * Body for `PATCH /admin/subscriptions/:id` — edit a subscription plan (T8.2). The
 * same mutable profile fields as create; `status` is changed through the dedicated
 * deactivate / reactivate actions, not here.
 */
export const updateSubscriptionPlanSchema = z.object(subscriptionPlanProfileFields);

/** Validated `PATCH /admin/subscriptions/:id` body — {@link updateSubscriptionPlanSchema}. */
export type UpdateSubscriptionPlanInput = z.input<typeof updateSubscriptionPlanSchema>;

/** Parsed `PATCH /admin/subscriptions/:id` body (after defaults/transforms applied). */
export type UpdateSubscriptionPlanData = z.infer<typeof updateSubscriptionPlanSchema>;

/**
 * Successful `POST /admin/subscriptions` response (`201 Created`) — the newly
 * created subscription plan as the detail page renders it.
 */
export type CreateSubscriptionPlanResponse = AdminSubscriptionPlanDetail;

/** Successful `PATCH /admin/subscriptions/:id` response — the updated plan detail. */
export type UpdateSubscriptionPlanResponse = AdminSubscriptionPlanDetail;

/**
 * Successful `POST /admin/subscriptions/:id/deactivate` and `.../reactivate`
 * response — the plan detail with the new `status` (`INACTIVE` / `ACTIVE`).
 */
export type SetSubscriptionPlanStatusResponse = AdminSubscriptionPlanDetail;

/* -------------------------------------------------------------------------- */
/*  POST /admin/subscriptions/enroll  (staff-initiated enrolment, T5.3)         */
/* -------------------------------------------------------------------------- */

/**
 * Body for `POST /admin/subscriptions/enroll` — staff enrolling a *specific*
 * member on a plan from the console. Unlike the member self-checkout
 * (`POST /subscriptions`, `enrollSubscriptionSchema` in `subscriptions.ts`), this
 * carries the `memberId` of the member being enrolled; both the member and the
 * plan are validated to belong to the caller's gym server-side. The successful
 * response is the shared {@link EnrollSubscriptionResponse}.
 */
export const adminEnrollSubscriptionSchema = z.object({
  memberId: z.string().trim().min(1, 'A member is required'),
  planId: z.string().trim().min(1, 'A plan is required'),
});

/** Validated `POST /admin/subscriptions/enroll` body — {@link adminEnrollSubscriptionSchema}. */
export type AdminEnrollSubscriptionData = z.infer<typeof adminEnrollSubscriptionSchema>;
