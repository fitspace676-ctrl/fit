// @fit/types — gym-member admin contracts (Zod schemas + inferred types).
//
// Shapes crossing the API boundary for the staff console's member management
// (T4.2): the paginated `GET /members` roster the admin table renders, the
// `GET /members/:id` detail view its tabs read, and the `POST /members/bulk-export`
// async CSV job. The API validates inbound queries/bodies with these Zod schemas
// and the `@fit/admin` console reuses the inferred types, so the table / detail
// page and the controller can never drift on the wire format.
//
// Several MemberRow fields have no backing model yet — `phone` lands with the
// member profile (T4.3), and `planName` / `lastVisitAt` / `nextBillingAt` plus
// the detail's `subscriptions` / `bookings` / `payments` come with billing +
// class-attendance (Phase 5/6). Like the trainers (T3.6) and classes (T3.4)
// contracts, this file fixes the *final* wire shape now; the service returns
// `null` / `[]` for the deferred fields until their sources exist, so no client
// change is needed when they land.

import { z } from 'zod';
import type { StaffRole } from './staff';
import type { HeldMemberships } from './subscriptions';

/**
 * A member's standing within the gym, mirroring the Prisma `GymMemberStatus`
 * enum. `ACTIVE` is a current member; `INVITED` has been added but not yet
 * onboarded; `SUSPENDED` is frozen/deactivated (T4.3). The roster filter and the
 * status badge both key off this.
 */
export const memberStatusSchema = z.enum(['ACTIVE', 'INVITED', 'SUSPENDED']);

/** A member's lifecycle state — {@link memberStatusSchema}. */
export type MemberStatus = z.infer<typeof memberStatusSchema>;

/**
 * What a person currently is to the gym. `member` holds a live subscription;
 * `guest` never has (a drop-in, a free session, a walk-in who bought a drink at
 * the till); `inactive` did once and no longer does.
 */
export const memberKindSchema = z.enum(['MEMBER', 'GUEST', 'INACTIVE']);

/** A person's standing with the gym — {@link memberKindSchema}. */
export type MemberKind = z.infer<typeof memberKindSchema>;

/**
 * What the roster DERIVES a person to be: the three {@link MemberKind}s staff can
 * pin, plus `FROZEN` — a member whose membership is frozen and who has none in
 * force. Frozen is derived only (it cannot be pinned), and it is its own standing
 * so the roster's tabs partition "All": members + frozen + guests + inactive.
 */
export const memberStandingSchema = z.enum(['MEMBER', 'FROZEN', 'GUEST', 'INACTIVE']);

/** A derived roster standing — {@link memberStandingSchema}. */
export type MemberStanding = z.infer<typeof memberStandingSchema>;

/**
 * How long a soft-deleted (trashed) member is retained before the purge cron
 * permanently deletes it. Staff can restore any time within this window; after it
 * the member and its cascade-owned history are gone. The UI computes the
 * "purges in N days" countdown from `deletedAt + this`.
 */
export const MEMBER_TRASH_RETENTION_DAYS = 30;

/** Sortable columns for the roster. Mirrors the `orderBy` keys the service maps. */
export const memberSortSchema = z.enum(['name', 'status', 'joinedAt', 'lastVisitAt']);

/** A column the roster may be sorted by — {@link memberSortSchema}. */
export type MemberSort = z.infer<typeof memberSortSchema>;

/** Sort direction. */
export const sortDirSchema = z.enum(['asc', 'desc']);

/** Ascending or descending sort — {@link sortDirSchema}. */
export type SortDir = z.infer<typeof sortDirSchema>;

/**
 * A member's gender on their profile — mirrors the Prisma `Gender` enum. Kept
 * deliberately small (the gym serves a single region and staff pick from a short
 * list); `null` when not recorded.
 */
export const genderSchema = z.enum(['MALE', 'FEMALE', 'OTHER']);

/** A member's recorded gender — {@link genderSchema}. */
export type Gender = z.infer<typeof genderSchema>;

/** Lifecycle of a member follow-up task — mirrors the Prisma `MemberTaskStatus` enum. */
export const memberTaskStatusSchema = z.enum(['PENDING', 'DONE']);

/** A task's completion state — {@link memberTaskStatusSchema}. */
export type MemberTaskStatus = z.infer<typeof memberTaskStatusSchema>;

/** The dashboard figures the roster can open as a list — see `listMembersQuerySchema.focus`. */
export const memberListFocusSchema = z.enum(['active', 'pastDue', 'expiring', 'renewals']);

/** A dashboard figure opened as the roster — {@link memberListFocusSchema}. */
export type MemberListFocus = z.infer<typeof memberListFocusSchema>;

/** A calendar day, `YYYY-MM-DD`. */
const isoDaySchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

/**
 * Query for `GET /members`. Pagination is **mandatory server-side** (the roster
 * must scale to 10k+ members, never loaded into memory): `page` is 1-based and
 * `limit` is capped at 100. `search` matches name/email; `status` and `planId`
 * narrow the list; `sort` + `dir` drive server-side ordering. Every field is
 * optional with a sensible default so a bare `GET /members` is valid. Numbers
 * are coerced because they arrive as query strings.
 */
export const listMembersQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  search: z.string().trim().max(100).optional(),
  status: memberStatusSchema.optional(),
  /**
   * The roster's primary segment — member / guest / lapsed. Derived server-side
   * from subscriptions (or a staff override), so it is its own filter rather than
   * a value of `status`, which describes the account instead.
   */
  kind: memberStandingSchema.optional(),
  planId: z.string().min(1).optional(),
  /**
   * Narrow the roster to one branch — the member's HOME branch
   * (`GymMember.locationId`), not anywhere they happen to have trained. Omit for
   * every branch, which is what the console's "All locations" sends.
   */
  locationId: z.string().min(1).optional(),
  // Newest registration first: the front desk looks for the person it just signed
  // up, not for a name near the top of the alphabet.
  sort: memberSortSchema.default('joinedAt'),
  dir: sortDirSchema.default('desc'),
  // The "Frozen" tab: the same rows as `kind=FROZEN` (frozen, nothing in force),
  // kept as its own flag for links that already carry it. Arrives as the string
  // `"true"`; absent → `false` (no frozen filter).
  frozen: z
    .enum(['true', 'false'])
    .optional()
    .transform((value) => value === 'true'),
  // Which slice of the roster: `active` (the default — live members, trashed
  // excluded) or `trash` (only soft-deleted members, for the Trash tab). A `status`
  // filter is ignored in the trash view. Kept separate from `status` so the
  // trash tab is orthogonal to the status segments.
  view: z.enum(['active', 'trash']).default('active'),
  /**
   * A dashboard figure opened as its list — the same people the figure counts:
   * `active` (a membership in force), `pastDue` (a PAST_DUE subscription),
   * `expiring` (a live one ending within 7 days) or `renewals` (a live one ending
   * this calendar month, on the gym's clock).
   */
  focus: memberListFocusSchema.optional(),
  /** Joined on or after this gym-local day (`YYYY-MM-DD`), e.g. the dashboard's period. */
  joinedFrom: isoDaySchema.optional(),
  /** Joined on or before this gym-local day (`YYYY-MM-DD`), inclusive. */
  joinedTo: isoDaySchema.optional(),
});

/** Validated `GET /members` query — {@link listMembersQuerySchema}. */
export type ListMembersQuery = z.infer<typeof listMembersQuerySchema>;

/**
 * `GET /members/export` query: the roster's own filters (so the file is the view
 * on screen, every page of it) plus an optional comma-separated `ids` for "export
 * the selected rows".
 */
export const exportMembersQuerySchema = listMembersQuerySchema
  .omit({ page: true, limit: true })
  .extend({
    ids: z
      .string()
      .max(50_000)
      .optional()
      .transform((value) => {
        const ids = (value ?? '')
          .split(',')
          .map((id) => id.trim())
          .filter(Boolean);
        return ids.length > 0 ? ids : undefined;
      }),
  });

/** Validated `GET /members/export` query — {@link exportMembersQuerySchema}. */
export type ExportMembersQuery = z.infer<typeof exportMembersQuerySchema>;

/**
 * A member's live plan, denormalised for the roster's PLAN cell (Planflow
 * "formacore"). Derived from the member's live {@link Subscription} + its
 * catalogue {@link SubscriptionPlan}: `name` is the plan name, `interval` its
 * billing period, `detail` a short human hint (e.g. "annual" / "monthly" /
 * "paused" / "overdue" / a lari price), and `color` a hex swatch for the row dot.
 * `null` when the member holds no live subscription.
 */
export interface MemberPlan extends HeldMemberships {
  /** Catalogue plan id, or `null` for a live subscription whose plan was deleted. */
  planId: string | null;
  /** Plan name (`"No plan"` when the subscription's plan was deleted). */
  name: string;
  /** The unit of the billing period, or `null` when unknown. */
  interval: 'DAY' | 'WEEK' | 'MONTH' | 'YEAR' | null;
  /** How many `interval`s one period lasts. */
  intervalCount: number;
  /** Price in minor currency units (tetri) snapshotted on the subscription. */
  priceAmount: number;
  /** ISO-4217 currency code of {@link priceAmount}. */
  currency: string;
  /** Short PLAN-cell detail, e.g. "annual" / "monthly" / "paused" / "overdue". */
  detail: string;
  /** A hex swatch for the row's plan dot. */
  color: string | null;
  /** ISO instant the membership begins when it was bought for a later day, else `null`. */
  startsAt: string | null;
  /** ISO instant the last of them ends. */
  heldUntil?: string | null;
}

/**
 * The kind of a member's NEXT-BILLING cell, so the table can render a date, a
 * paused/overdue chip, or an em dash without re-deriving it from the raw dates.
 */
/**
 * `ended`: the subscription still reads TRIAL / ACTIVE but its period is over and
 * nothing renewed it (billing off for the gym, or a manual payment not yet
 * recorded). `nextBillingAt` then carries the day it ended, not a day to come.
 */
export type MemberBillingState = 'due' | 'paused' | 'overdue' | 'ended' | 'none';

/**
 * One member as the roster table renders it — a denormalised row, never the raw
 * `GymMember` + `User`. Enriched (Planflow "formacore") with the member's live
 * `plan`, latest `lastVisitAt` (from `CheckIn`), and the `nextBilling` cell state.
 * `planName` is retained (the plan's name, or `null`) so older callers keep
 * working. Dates are ISO-8601 instants the table formats in the staff member's
 * local zone.
 */
export interface MemberRow {
  /** Photo on this gym membership only; absent on older API versions. */
  photoUrl?: string | null;
  id: string;
  name: string;
  email: string;
  phone: string | null;
  status: MemberStatus;
  /**
   * What this person is to the gym — member / guest / lapsed. Derived from their
   * subscriptions unless staff pinned it; see {@link resolveMemberKind}. This is
   * what the roster's status pill and its tabs show.
   */
  kind: MemberStanding;
  /** Staff's pinned standing, or `null` when the derivation is in charge. */
  kindOverride: MemberKind | null;
  /** The live plan's name (or `null`), kept for backwards compatibility. */
  planName: string | null;
  /** The live plan denormalised for the roster's PLAN cell, or `null`. */
  plan: MemberPlan | null;
  /**
   * The member's home branch, denormalised for the roster's LOCATION cell —
   * `null` for a member with no branch recorded. The name rather than the id
   * because the table only ever prints it; the same shape
   * `AdminClassTemplateRow.locationName` uses.
   */
  locationName: string | null;
  /** ISO instant of the member's most recent `CheckIn`, or `null` for none. */
  lastVisitAt: string | null;
  /** ISO instant the live subscription next bills, or `null` (see `billingState`). */
  nextBillingAt: string | null;
  /** How the NEXT-BILLING cell should read (`due` date / `paused` / `overdue` / `none`). */
  billingState: MemberBillingState;
  /**
   * What the member still owes: the sum of their PENDING invoices in the gym
   * currency, or `null` when nothing is outstanding. The till shows it as a badge
   * so staff can collect at the counter.
   */
  outstanding: { amount: number; currency: string } | null;
  /**
   * ISO instant the member was moved to trash (soft-deleted), or `null` for a live
   * member. When set, the UI shows the trash banner + restore, and computes the
   * "purges in N days" countdown from this instant + {@link MEMBER_TRASH_RETENTION_DAYS}.
   */
  deletedAt: string | null;
}

/** One plan in the roster's gym-wide "plan mix" bar. Mirrors `DashboardPlanSlice`. */
export interface MemberPlanSlice {
  /** Catalogue plan id, or `null` for live subscriptions whose plan was deleted. */
  planId: string | null;
  /** Plan name for the legend (`"No plan"` when unattributed). */
  name: string;
  /** Live subscribers on this plan. */
  count: number;
  /** A hex colour for the stacked bar + legend dot. */
  color: string | null;
}

/**
 * The roster's gym-wide "plan mix" bar: the paid-members total plus one slice per
 * live plan (subscribers grouped by their catalogue plan, richest first). Every
 * figure is a real tenant-scoped aggregate over live subscriptions.
 */
export interface MemberPlanMix {
  /** Paying members: `active + frozen`, one person each. The slices sum to it. */
  total: number;
  /** One slice per plan, richest first. */
  plans: MemberPlanSlice[];
  /** Of `total`, members with a membership in force (same as `counts.active`). */
  active?: number;
  /** Of `total`, members whose membership is frozen and who have none in force. */
  frozen?: number;
}

/**
 * The roster's segmented tab counts — the gym-wide member count in each state,
 * so the tabs render "All 128 / Active 96 / Frozen 4 / Trial 2 / Expired 26"
 * without a per-tab request. `frozen` counts members with a live `FROZEN`
 * subscription; `trial` / `expired` mirror the `INVITED` / `SUSPENDED` roster
 * states (the reference's segment labels); `all` counts accounts and `active`
 * counts accounts with a membership currently in force.
 */
export interface MemberTabCounts {
  /** Every `MEMBER`-role membership. */
  all: number;
  /**
   * The "Members" segment: a membership in force on an ACTIVE account (or pinned
   * MEMBER). `member + frozen + guest + inactive === all`.
   */
  member: number;
  /** Never held a subscription — drop-ins, free sessions, till walk-ins. */
  guest: number;
  /** Suspended, or nothing in force and nothing frozen — the "Inactive" segment. */
  inactive: number;
  /** Non-deleted ACTIVE accounts with a membership currently in force; excludes frozen. */
  active: number;
  /** The "Frozen" segment: a frozen membership and none in force (not pinned, not suspended). */
  frozen: number;
  /** `INVITED` memberships (the reference's "Trial" segment). */
  trial: number;
  /** `SUSPENDED` memberships (the reference's "Expired" segment). */
  expired: number;
  /** Soft-deleted memberships awaiting purge — the Trash tab's count. */
  trash: number;
}

/**
 * Successful `GET /members` response — one page of the roster plus the totals the
 * pager needs, and the gym-wide `planMix` + tab `counts` the "formacore" header
 * renders. `total` is the count *after* filters (so the pager is accurate),
 * `page` / `limit` echo the request. An empty `data` is a normal result the table
 * renders as its empty state.
 */
export interface ListMembersResponse {
  data: MemberRow[];
  total: number;
  page: number;
  limit: number;
  /** Gym-wide live plan mix (independent of the page's filters). */
  planMix: MemberPlanMix;
  /** Gym-wide member counts per segment (independent of the page's filters). */
  counts: MemberTabCounts;
}

/** One subscription on a member's detail page — the member's `Subscription` rows. */
export interface MemberSubscription {
  id: string;
  planName: string;
  status: string;
  startedAt: string;
  /** ISO instant the subscription renews / ends, or `null` for open-ended. */
  renewsAt: string | null;
  /**
   * Still TRIAL / ACTIVE / PAST_DUE on paper, but its period is over and nothing
   * renewed it, so it is not in force. The row reads "ended" rather than its stale
   * status, and `renewsAt` is the day it ended. See {@link MemberCurrentPlan.periodEnded}.
   */
  periodEnded: boolean;
  /** Bought for a later day: `startedAt` is still to come. */
  upcoming: boolean;
  /** When staff cancelled it, or the coming day it is cancelled from; `null` otherwise. */
  canceledAt?: string | null;
}

/** One class booking on a member's detail page — the member's `Booking` rows. */
export interface MemberBooking {
  id: string;
  title: string;
  startsAt: string;
  status: string;
}

/** One payment on a member's detail page — a captured `Payment` on the member's orders. */
export interface MemberPayment {
  id: string;
  /** Amount in minor currency units (tetri). */
  amount: number;
  status: string;
  paidAt: string;
}

/**
 * One invoice on a member's detail page — a numbered {@link Invoice} raised for the
 * member (T5.9/T5.10), newest first. Distinct from {@link MemberPayment}: an invoice
 * is the billing *document* (with a per-gym `number` and a downloadable PDF), whereas a
 * payment is a captured charge on a shop order. The PDF is rendered on demand and
 * streamed from `GET /invoices/:id/pdf`, so there is no URL on the wire.
 */
export interface MemberInvoice {
  id: string;
  /** Per-gym, per-year sequential reference (e.g. `"2026-0001"`). */
  number: string;
  /** Amount in minor currency units (tetri). */
  amount: number;
  /** What a discount took off the price, see `invoiceDiscount`. */
  discountAmount: number;
  currency: string;
  /** Settlement state — `PAID` / `PENDING` / `FAILED` / `REFUNDED` / `CANCELLED`. */
  status: string;
  /** Whether staff may mark it paid by hand, see `AdminInvoiceRow.payable`. */
  payable: boolean;
  /** ISO instant the invoice was raised. */
  issuedAt: string;
}

/** The kind of a member-detail activity-timeline entry, driving its icon/tone. */
export type MemberActivityKind = 'checkin' | 'booking' | 'payment' | 'milestone';

/**
 * One entry of the member detail's "Recent activity" timeline — a merge of the
 * member's real recent check-ins / bookings / payments (+ the join milestone),
 * newest first. Never fabricated: an entry exists only for a real record.
 */
export interface MemberActivity {
  kind: MemberActivityKind;
  /** Short headline (e.g. "Checked in", "Booked Spin Express", "Payment captured"). */
  title: string;
  /** Secondary detail (e.g. the amount, the class time, the booking status). */
  detail: string;
  /** When the event happened, ISO-8601 instant. */
  at: string;
}

/** One week of the member detail's "Attendance · last 8 weeks" bar chart. */
export interface MemberAttendanceWeek {
  /** ISO instant of the week's Monday (client formats a short label). */
  weekStart: string;
  /** Check-ins recorded in that week. */
  count: number;
}

/**
 * The member's live plan on the detail page's "Current plan" panel — richer than
 * the row's {@link MemberPlan}: it also carries the period bounds so the panel can
 * draw a days-remaining bar. Falls back to the latest subscription when none is
 * running, so staff can extend an ended membership. `null` when none ever existed.
 */
export interface MemberCurrentPlan {
  /** The `Subscription` id (for Freeze / Extend affordances, including ended plans). */
  subscriptionId: string;
  planId: string | null;
  name: string;
  status: string;
  /** The unit of the billing period, or `null` when unknown. */
  interval: 'DAY' | 'WEEK' | 'MONTH' | 'YEAR' | null;
  /** How many `interval`s one period lasts. */
  intervalCount: number;
  /** Price in minor currency units (tetri). */
  priceAmount: number;
  currency: string;
  /** ISO instant the current period began. */
  currentPeriodStart: string;
  /** ISO instant the current period ends (renews / bills). */
  currentPeriodEnd: string;
  /** Whole days from now until `currentPeriodEnd` (clamped at 0), for the bar. */
  daysRemaining: number;
  /**
   * The period is over and the subscription was not renewed, so it is NOT in
   * force: the same rule the roster's standing, the dashboard and the door use.
   * The panel shows it as the membership that ended, not as the current one.
   * Always `false` for a frozen plan, which is paused rather than over.
   */
  periodEnded: boolean;
  /** Bought for a later day: paid for, and not in force before `currentPeriodStart`. */
  upcoming: boolean;
  /** When staff cancelled it, or the coming day it is cancelled from; `null` otherwise. */
  canceledAt?: string | null;
  color: string | null;
  /** ISO instant the freeze auto-resumes, or `null` when the plan is not frozen. */
  frozenUntil: string | null;
  /** The plan's freeze allowance — whole days of freeze granted per billing period. */
  freezeDaysPerPeriod: number;
  /** Days of freeze already committed against this period's allowance. */
  freezeDaysUsed: number;
}

/**
 * One staff note on a member's detail page — free-text internal notes, newest
 * first. Real rows from the `MemberNote` model (T4.x); never fabricated.
 */
export interface MemberNoteEntry {
  id: string;
  /** Display name of the staff member who wrote the note. */
  author: string;
  /** The author's current role at the gym, or `null` once they no longer work there. */
  authorRole: StaffRole | null;
  /** The note body. */
  body: string;
  /** ISO instant the note was created. */
  createdAt: string;
}

/**
 * One follow-up task on a member's detail page — a to-do a staff member logged
 * against the member (call back, chase payment, …). Real `MemberTask` rows.
 */
export interface MemberTaskEntry {
  id: string;
  /** Short task headline. */
  title: string;
  /** ISO date the task is due, or `null` when open-ended. */
  dueDate: string | null;
  /** Who the task is assigned to (free text: a team or a person), or `null`. */
  assignee: string | null;
  /** Whether the task is still pending or done — {@link memberTaskStatusSchema}. */
  status: MemberTaskStatus;
  /** ISO instant the task was created. */
  createdAt: string;
}

/**
 * One entry of a member's access log — a single `CheckIn` row (our model records
 * arrivals only, no check-out), newest first.
 */
export interface MemberAccessLogEntry {
  id: string;
  /** ISO instant of the check-in. */
  at: string;
  /** How the member checked in — `"QR"` / `"MANUAL"` (the `CheckInMethod` enum). */
  method: string;
  /** The location/branch id the check-in was recorded at, or `null`. */
  location: string | null;
}

/** One line item of a member POS purchase — an `OrderItem` label + quantity. */
export interface MemberPurchaseItem {
  /** The item's display label as snapshotted on the order. */
  label: string;
  /** Quantity purchased. */
  qty: number;
}

/**
 * One point-of-sale purchase on a member's detail page — an `Order` linked to the
 * member (`Order.memberId`) with its captured `Payment`, newest first.
 */
export interface MemberPurchase {
  id: string;
  /** ISO instant the order was placed. */
  at: string;
  /** The order's line items (label + qty). */
  items: MemberPurchaseItem[];
  /** Order total in minor currency units (tetri). */
  total: number;
  /** ISO-4217 currency code of {@link total}. */
  currency: string;
  /** Payment method (`"CARD"` / `"CASH"` / …), or `null` when unpaid. */
  method: string | null;
  /** The location/branch id the sale was made at, or `null`. */
  location: string | null;
}

/**
 * One member as the detail page needs it — the same row the table renders, plus
 * the "formacore" KPIs (`lifetimeValue` / `totalVisits` / `nextBilling`), the
 * live `currentPlan`, the `recentActivity` timeline, the `attendance8w` series,
 * the tabbed history (subscriptions / bookings / payments / invoices / POS
 * purchases / access log), the profile extras (DOB, gender, address, emergency
 * contact, medical notes), and the member's staff `notes` and follow-up
 * `tasks`. Every figure is a real tenant-scoped query — never fabricated (see
 * `members.service.ts`).
 */
export interface MemberDetail extends MemberRow {
  /** ISO instant the member joined the gym (the "Member since" KPI). */
  joinedAt: string;
  /** Sum of the member's CAPTURED payments, in minor currency units (tetri). */
  lifetimeValue: number;
  /** ISO-4217 currency code of {@link lifetimeValue}. */
  currency: string;
  /** Total `CheckIn` count for the member (the "Total visits" KPI). */
  totalVisits: number;
  /** The running plan, or latest ended plan; `null` if the member never subscribed. */
  currentPlan: MemberCurrentPlan | null;
  /**
   * Every membership the member holds that is still running (frozen, or live within
   * its period), latest-ending first — a member may hold several plans at once.
   * Empty when none is running; `currentPlan` then still names the last one.
   */
  currentPlans: MemberCurrentPlan[];
  /** Merged recent activity timeline, newest first. */
  recentActivity: MemberActivity[];
  /** Per-week check-in counts for the last 8 weeks, oldest → newest. */
  attendance8w: MemberAttendanceWeek[];
  subscriptions: MemberSubscription[];
  bookings: MemberBooking[];
  payments: MemberPayment[];
  /** The member's numbered invoices (billing documents), newest first (T5.10). */
  invoices: MemberInvoice[];
  /** The member's POS purchases (orders + captured payment), newest first. */
  purchases: MemberPurchase[];
  /** The member's access log (check-ins), newest first. */
  accessLog: MemberAccessLogEntry[];
  /** ISO date of birth, or `null` when not recorded. */
  dateOfBirth: string | null;
  /**
   * ISO day the membership was recorded as beginning, or `null` — which is every
   * membership created before the gym switched the `startDate` intake toggle on.
   * A recorded fact shown on the profile: it drives no billing, renewal or
   * check-in decision (see `GymMember.startDate`), so a member with none is in no
   * way lesser than one with it.
   */
  startDate: string | null;
  /**
   * National identity number, or `null`. Required by the public self-signup
   * wizard, so every self-joined member has one; memberships created before it
   * existed — and staff added through the directory or an invite — do not.
   */
  personalId: string | null;
  /** Recorded gender — {@link genderSchema}, or `null`. */
  gender: Gender | null;
  /** Postal / home address, or `null`. */
  address: string | null;
  /** Emergency contact's name, or `null`. */
  emergencyContactName: string | null;
  /** Emergency contact's phone, or `null`. */
  emergencyContactPhone: string | null;
  /** Free-text medical notes (allergies, conditions), or `null`. */
  medicalNotes: string | null;
  /** Free-text staff notes, newest first (real `MemberNote` rows). */
  notes: MemberNoteEntry[];
  /** Follow-up tasks logged against the member, newest first. */
  tasks: MemberTaskEntry[];
}

/**
 * Successful `GET /members/:id` response. Per the contract the body is the member
 * detail spread flat (not wrapped), so a missing / cross-tenant id is a `404`
 * rather than an empty body — the page distinguishes "no such member" from "a
 * member with no history yet".
 */
export type GetMemberResponse = MemberDetail;

/**
 * A contact phone field shared by the create/update bodies: trimmed, optional,
 * length-bounded, and normalised so an empty string is treated as "not set"
 * (`undefined`) rather than persisting a blank. Format is intentionally loose —
 * the gym serves a single region and staff type numbers in their own convention.
 */
const memberPhoneSchema = z
  .string()
  .trim()
  .max(32)
  .optional()
  .transform((value) => (value ? value : undefined));

/**
 * A nullable, editable free-text profile field shared by the create/update
 * bodies. Trimmed and length-bounded; when **omitted** it stays `undefined` (the
 * service leaves the column untouched), when sent **empty** it becomes `null`
 * (clears the column) — mirroring the reference's full-profile edit semantics.
 *
 * `null` is accepted on the way in as well as produced on the way out, because the
 * console parses the form and then sends that *parsed* body to the API, which
 * parses it again with this same schema. A schema whose output isn't valid input
 * fails that second parse — so every emptied field must survive the round trip.
 */
const editableText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullish()
    .transform((value) => (value === undefined ? undefined : value ? value : null));

/**
 * The profile-extra fields shared by create + update (T4.x): date of birth,
 * membership start date, gender, national id, address, emergency contact and
 * medical notes. Every field is optional so a minimal create still validates;
 * `null`/empty clears on edit. Note the asymmetry with signup: the join wizard
 * *requires* a national id, but a staff-created member may legitimately not have
 * one on file yet.
 */
/** A photo uploaded through `POST /uploads`, by its public URL. */
const memberPhotoUrlSchema = z.string().url().max(2048);

/** Body for `PATCH /members/:id/photo`: the uploaded photo, or `null` to remove it. */
export const setMemberPhotoSchema = z
  .object({ photoUrl: memberPhotoUrlSchema.nullable() })
  .strict();

export type SetMemberPhotoInput = z.infer<typeof setMemberPhotoSchema>;

export interface SetMemberPhotoResponse {
  photoUrl: string | null;
}

const memberProfileShape = {
  dateOfBirth: editableText(40),
  /**
   * The day the membership is meant to BEGIN, as the desk recorded it — a fact on
   * the profile, edited like any other. It is deliberately NOT a billing anchor:
   * see `GymMember.startDate`. On a create it doubles as the period start of the
   * optional `planId` enrolment, which is the one place it reaches billing at all,
   * and only because the desk stated it in the same breath as the plan.
   */
  startDate: editableText(40),
  personalId: editableText(64),
  gender: genderSchema.nullish(),
  address: editableText(200),
  emergencyContactName: editableText(120),
  emergencyContactPhone: editableText(32),
  medicalNotes: editableText(2000),
} as const;

/**
 * Body for `POST /members` — create a member (T4.3). `name` identifies the
 * person; an `email`, when given, is their sign-in address in this gym (a member
 * who already holds it here is refused, a former one's account gives it up). `phone` is
 * optional contact info; `status` defaults to `ACTIVE` (a staff-added member is a
 * current member unless explicitly invited). The API re-validates with this exact
 * schema, so the admin form and the controller can never drift.
 */
export const createMemberSchema = z.object({
  name: z.string().trim().min(1, 'Name is required').max(120),
  /**
   * Optional: a member the desk adds without one signs in with their phone number
   * (and personal id, where the gym has it on) and can be given an email later.
   * Empty is the same as absent.
   */
  email: z
    .string()
    .trim()
    .toLowerCase()
    .max(200)
    .refine((value) => value === '' || z.string().email().safeParse(value).success, {
      message: 'A valid email is required',
    })
    .nullish()
    .transform((value) => (value ? value : undefined)),
  phone: memberPhoneSchema,
  status: memberStatusSchema.default('ACTIVE'),
  ...memberProfileShape,
  /** A photo the desk uploaded or took while adding the member. */
  photoUrl: memberPhotoUrlSchema.optional(),
  /**
   * Optional catalogue plan to enrol the new member on (creates a live
   * subscription). Its first period starts on the profile's `startDate` when the
   * desk gave one, and today otherwise.
   */
  planId: z.string().min(1).optional(),
  /** Preferred payment method recorded on the profile (`"CASH"` / `"CARD"` / …). */
  paymentMethod: editableText(40),
  /**
   * The branch this member belongs to. The console pre-fills the branch its
   * switcher is on, falling back to the gym's default (`Location.isDefault`) in
   * "All locations" mode, so a member is never created unattributed. Optional on
   * the wire only until every caller sends it — the column is on its way to
   * `NOT NULL`.
   */
  locationId: z.string().min(1).optional(),
});

/** Validated `POST /members` body — {@link createMemberSchema}. */
export type CreateMemberInput = z.infer<typeof createMemberSchema>;

/**
 * Body for `PATCH /members/:id` — edit a member's profile (T4.3). A full-profile
 * edit of the mutable contact fields: `name` is required and `phone` is sent on
 * every save, with an empty value clearing it (`null`) rather than being ignored.
 * `email` is the sign-in address: absent leaves it alone, an empty one (`null` on
 * the wire) takes it off the member so someone else can use it. Status is changed
 * through the dedicated deactivate/reactivate actions, not here.
 */
export const updateMemberSchema = z.object({
  email: z
    .string()
    .trim()
    .toLowerCase()
    .max(200)
    .refine((value) => value === '' || z.string().email().safeParse(value).success, {
      message: 'A valid email is required',
    })
    .nullable()
    .transform((value) => (value ? value : null))
    .optional(),
  name: z.string().trim().min(1, 'Name is required').max(120),
  // Required (a save always states the phone) but nullable, so a cleared phone
  // survives the console→API round trip — see {@link editableText}.
  phone: z
    .string()
    .trim()
    .max(32)
    .nullable()
    .transform((value) => (value ? value : null)),
  ...memberProfileShape,
  /**
   * Move the member to another branch. Deliberately NOT nullable: a member can
   * transfer, but "no branch" is not a state the product wants to be able to
   * re-enter once the backfill has given everyone one. Omitted leaves the current
   * branch untouched.
   */
  locationId: z.string().min(1).optional(),
});

/**
 * `data` on the `409` that refuses an email another member holds
 * (`MEMBER_EXISTS` on create, `EMAIL_IN_USE` on edit): whose it is, so staff can
 * go and take it off them.
 */
export interface MemberEmailHolder {
  memberId: string;
  memberName: string;
}

/** Validated `PATCH /members/:id` body — {@link updateMemberSchema}. */
export type UpdateMemberInput = z.infer<typeof updateMemberSchema>;

/**
 * Body for `POST /members/:id/notes` — add a staff note to a member. The author is
 * taken from the session server-side (never trusted from the client).
 */
export const createMemberNoteSchema = z.object({
  body: z.string().trim().min(1, 'Note is required').max(2000),
});

/** Validated `POST /members/:id/notes` body — {@link createMemberNoteSchema}. */
export type CreateMemberNoteInput = z.infer<typeof createMemberNoteSchema>;

/**
 * Body for `POST /members/:id/email` — a one-off staff email to the member. The
 * client sends the final `subject` / `body` (already merge-interpolated for this
 * member, and editable); the server runs a safety interpolation pass and delivers
 * it. Plain-text body; the server wraps it in the branded email shell.
 */
export const sendMemberEmailSchema = z.object({
  subject: z.string().trim().min(1, 'Subject is required').max(200),
  body: z.string().trim().min(1, 'Message is required').max(5000),
});

/** Validated `POST /members/:id/email` body — {@link sendMemberEmailSchema}. */
export type SendMemberEmailInput = z.infer<typeof sendMemberEmailSchema>;

/**
 * One selectable template in the member-email drawer, unified across the gym's two
 * reusable stores: marketing message templates (`{{first_name}}`-style tokens) and
 * automation email-action templates (`{{member_first_name}}`-style tokens). The
 * drawer fills both token conventions from the member, so either kind personalizes.
 */
export interface EmailTemplateOption {
  /** Source-prefixed id (e.g. `marketing:…` / `automation:…`) — unique across stores. */
  id: string;
  name: string;
  subject: string;
  body: string;
  source: 'marketing' | 'automation';
}

/** Successful `POST /members/:id/email` response — whether the email was dispatched. */
export interface SendMemberEmailResponse {
  sent: boolean;
}

/**
 * Body for `POST /members/:id/tasks` — log a follow-up task against a member.
 * `dueDate` / `assignee` are optional; a bare `title` is enough.
 */
export const createMemberTaskSchema = z.object({
  title: z.string().trim().min(1, 'Task title is required').max(200),
  dueDate: editableText(40),
  assignee: editableText(120),
});

/** Validated `POST /members/:id/tasks` body — {@link createMemberTaskSchema}. */
export type CreateMemberTaskInput = z.infer<typeof createMemberTaskSchema>;

/** Body for `PATCH /members/:id/tasks/:taskId` — flip a task between pending and done. */
export const updateMemberTaskSchema = z.object({
  status: memberTaskStatusSchema,
});

/** Validated `PATCH /members/:id/tasks/:taskId` body — {@link updateMemberTaskSchema}. */
export type UpdateMemberTaskInput = z.infer<typeof updateMemberTaskSchema>;

/**
 * Successful `POST /members` response (`201 Created`) — the newly created member
 * as the detail page renders it (history tabs empty for a brand-new member).
 */
export type CreateMemberResponse = MemberDetail;

/** Successful `PATCH /members/:id` response — the updated member detail. */
export type UpdateMemberResponse = MemberDetail;

/**
 * Successful `POST /members/:id/deactivate` and `POST /members/:id/reactivate`
 * response — the member detail with the new `status` (`SUSPENDED` / `ACTIVE`).
 */
export type SetMemberStatusResponse = MemberDetail;

/**
 * Body for `POST /members/bulk-export`. Either an explicit `ids` selection (the
 * rows the staff member ticked) or a `filters` object mirroring the roster query
 * (export everything matching the current view). Both optional — an empty body
 * exports the whole gym. The export runs async (streamed CSV, never an in-memory
 * array), so the endpoint only enqueues the job.
 */
export const bulkExportMembersSchema = z.object({
  ids: z.array(z.string().min(1)).optional(),
  filters: z.record(z.unknown()).optional(),
});

/** Validated `POST /members/bulk-export` body — {@link bulkExportMembersSchema}. */
export type BulkExportMembersInput = z.infer<typeof bulkExportMembersSchema>;

/**
 * Successful `POST /members/bulk-export` response (`202 Accepted`). The CSV is
 * generated asynchronously; `jobId` is the handle the client polls / downloads
 * once the streamed export completes.
 */
export interface BulkExportMembersResponse {
  jobId: string;
}

// ── Relationship kind: member / guest / inactive ──────────────────────────────
//
// The question the roster is actually read to settle is "who is this person to
// us?", and neither existing vocabulary answers it. `GymMemberStatus`
// (ACTIVE/INVITED/SUSPENDED) describes the account, and `SubscriptionStatus`
// describes the billing. This third axis sits on top of both, and is what the
// status pill and the roster tabs show.
//
// It is derived, not stored, so it can never drift from the subscriptions it
// describes — with one escape hatch (`kindOverride`) for the standing that
// billing genuinely cannot explain.

/**
 * Body for `PATCH /members/:id/kind` — pin a person's standing, or hand it back
 * to the derivation. `kind: null` clears the override, which is the normal state
 * and the way staff undo a pin.
 */
export const setMemberKindSchema = z.object({
  kind: memberKindSchema.nullable(),
});

/** Validated `PATCH /members/:id/kind` body — {@link setMemberKindSchema}. */
export type SetMemberKindInput = z.infer<typeof setMemberKindSchema>;

/** The facts the derivation needs. All of them come off the roster row already. */
export interface MemberKindInput {
  /** Staff's explicit standing for this person, or `null` to derive it. */
  kindOverride?: MemberKind | null;
  /** The account's own state — a suspended account is not an active member. */
  status?: MemberStatus;
  /**
   * Whether a membership is in force now: TRIAL / ACTIVE / PAST_DUE with
   * `currentPeriodStart <= now <= currentPeriodEnd`. A period that is over is not
   * in force whatever the status column says.
   */
  hasLiveSubscription: boolean;
  /** Whether a FROZEN membership is held (only matters when nothing is in force). */
  hasFrozenMembership?: boolean;
  /** Whether this person has ever held one — what separates a lapsed member from a guest. */
  hasEverSubscribed: boolean;
}

/**
 * Resolve a person's standing with the gym.
 *
 * The order matters. A staff override wins outright: it exists precisely for the
 * cases the rules get wrong, so nothing may quietly overrule it. A suspended
 * account reads `inactive` regardless of billing — whatever is still being
 * charged, that person is not walking in today. Otherwise a membership in force
 * makes someone a member, a frozen one (with none in force) makes them frozen, and
 * the difference between the two remaining states is whether they ever had one:
 * never → a guest, once → lapsed. The members-page tabs and the dashboard's
 * active / frozen figures use these same rules.
 *
 * `PAST_DUE` deliberately counts as live. A failed card is a billing problem, not
 * a change in who the person is, and the dunning ladder is what decides when it
 * becomes one.
 */
export function resolveMemberKind(input: MemberKindInput): MemberStanding {
  if (input.kindOverride) {
    return input.kindOverride;
  }
  if (input.status === 'SUSPENDED') {
    return 'INACTIVE';
  }
  // The dashboard's "active member" rule: an ACTIVE account with a membership in
  // force. An invited account is not counted active even while one is.
  if (input.hasLiveSubscription && (input.status ?? 'ACTIVE') === 'ACTIVE') {
    return 'MEMBER';
  }
  if (input.hasFrozenMembership) {
    return 'FROZEN';
  }
  return input.hasEverSubscribed || input.hasLiveSubscription ? 'INACTIVE' : 'GUEST';
}
