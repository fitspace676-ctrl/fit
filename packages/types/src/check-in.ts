// @fit/types — reception check-in contracts (Zod schemas + inferred types).
//
// Shapes crossing the API boundary for the staff console's Reception screen
// (T4.12): recording a member's arrival (`POST /admin/check-ins`), the live
// "today's arrivals" feed (`GET /admin/check-ins/today`), the reception KPI
// snapshot (`GET /admin/check-ins/stats`), and a single member's current
// eligibility for the manual-lookup card (`GET /admin/check-ins/eligibility`).
// The API validates inbound bodies/queries with these Zod schemas and the
// `@fit/admin` console reuses the inferred types, so the reception UI and the
// controller can never drift on the wire format.

import { z } from 'zod';

/* -------------------------------------------------------------------------- */
/*  Shared vocab                                                               */
/* -------------------------------------------------------------------------- */

/**
 * How an arrival was recorded, mirroring the Prisma `CheckInMethod` enum. `QR` is
 * a scanned member code at the reception kiosk; `MANUAL` is a receptionist
 * looking the member up and checking them in by hand; `TURNSTILE` is a passage
 * imported from the gym's ZKTeco turnstile or door controller.
 */
export const checkInMethodSchema = z.enum(['QR', 'MANUAL', 'TURNSTILE', 'APP_DOOR']);

/**
 * The methods the desk may record itself. `TURNSTILE` is written only by the
 * ZKTeco event import, never sent by a client.
 */
export const deskCheckInMethodSchema = z.enum(['QR', 'MANUAL']);

/** How a check-in was recorded — {@link checkInMethodSchema}. */
export type CheckInMethod = z.infer<typeof checkInMethodSchema>;

/**
 * A member's access eligibility at check-in time, derived from their gym
 * membership standing and current subscription. `ACTIVE` may enter; `FROZEN` has
 * paused their membership; `EXPIRED` has no active membership (suspended, lapsed,
 * canceled, or never subscribed); `UPCOMING` has only one bought for a later day.
 * The reception eligibility card colour-codes off
 * this and staff can still record the arrival regardless.
 */
export const eligibilityStatusSchema = z.enum(['ACTIVE', 'FROZEN', 'UPCOMING', 'EXPIRED']);

/** A member's access standing at check-in — {@link eligibilityStatusSchema}. */
export type EligibilityStatus = z.infer<typeof eligibilityStatusSchema>;

/**
 * A member's current eligibility, as the manual-lookup card renders it. `planName`
 * is the member's current subscription plan name, or `null` when they have no
 * active plan (the field exists on the contract now even though billing may not
 * yet populate it for every member).
 */
export const memberEligibilitySchema = z.object({
  gymMemberId: z.string().min(1),
  name: z.string(),
  email: z.string(),
  status: eligibilityStatusSchema,
  /** Current subscription plan name, or `null` when the member has no active plan. */
  planName: z.string().nullable(),
  /** ISO instant the membership begins, for an `UPCOMING` one; `null` otherwise. */
  startsAt: z.string().nullable(),
});

/** A member's access standing + plan for the reception card — {@link memberEligibilitySchema}. */
export type MemberEligibility = z.infer<typeof memberEligibilitySchema>;

/* -------------------------------------------------------------------------- */
/*  POST /admin/check-ins                                                       */
/* -------------------------------------------------------------------------- */

/**
 * Body for `POST /admin/check-ins` — record one member's arrival. `gymMemberId` is
 * the arriving member (tenant-scoped; a cross-gym id is a `404` from the API);
 * `method` records how they were checked in and defaults to `MANUAL`.
 */
export const recordCheckInSchema = z.object({
  gymMemberId: z.string().min(1),
  method: deskCheckInMethodSchema.default('MANUAL'),
  /**
   * The branch the member physically **walked into** for this arrival — the door
   * they came through, which is `CheckIn.locationId` and emphatically NOT
   * `GymMember.locationId`, their home branch. A drop-in at the other site makes
   * the two differ, and recording that difference is the entire point of the
   * column: occupancy, footfall and peak-hour figures are about the PLACE.
   *
   * **Optional on the wire, never optional in the database.** The desk always
   * knows which door somebody came through, so a real branch is expected on
   * essentially every call — but making it strictly required would 400 every
   * existing caller (the console's reception POST, the mobile QR flow, the e2e
   * fixtures) the moment this ships, and a front desk that cannot check anybody in
   * is a worse failure than an under-specified arrival. So the API fills the gap
   * instead of rejecting the request: an omitted branch falls back to the gym's
   * default (`Location.isDefault`), never to `null` and never to the member's home
   * branch — inferring the place from the person would invent a visit that did not
   * happen. Same expand/contract terms as `createMemberSchema.locationId`; it
   * tightens to required here, and to `NOT NULL` in the schema, once every caller
   * sends one.
   *
   * A branch belonging to another gym is a `404 LOCATION_NOT_FOUND`.
   */
  locationId: z.string().min(1).optional(),
});

/** Validated `POST /admin/check-ins` body — {@link recordCheckInSchema}. */
export type RecordCheckInInput = z.infer<typeof recordCheckInSchema>;

/**
 * One recorded check-in as the arrivals feed renders it — a denormalised row, not
 * the raw `CheckIn` + `GymMember` + `User`. `checkedInAt` is an ISO-8601 instant
 * the client formats as "time ago" in the staff member's local zone; `photoUrl` is
 * the member's avatar or `null` (no member avatar source yet, so `null` for now).
 */
export const checkInRowSchema = z.object({
  id: z.string().min(1),
  gymMemberId: z.string().min(1),
  name: z.string(),
  photoUrl: z.string().nullable(),
  method: checkInMethodSchema,
  /**
   * The branch this arrival happened at, denormalised off `CheckIn.location` — the
   * same one-hop projection `AdminClassTemplateRow.locationName`,
   * `adminOrderRowSchema.locationName` and `MemberRow.locationName` all make. The
   * name rather than the id because the feed only ever prints it.
   *
   * It earns its place because the arrivals feed is the one list where the branch
   * is the fact being reported rather than a filter already applied: in "All
   * locations" mode two people can arrive a minute apart at opposite sites, and
   * without this the row cannot say which. `null`, not `''`, for an arrival with
   * no branch — the relation is `onDelete: SetNull`, so retiring a branch genuinely
   * un-places its past visits (the history is kept on purpose) and the cell reads
   * as an explicit dash rather than the failed-load blank an empty string gives.
   */
  locationName: z.string().nullable(),
  checkedInAt: z.string(),
  /** When the member left, or `null` when no exit was recorded. */
  checkedOutAt: z.string().nullable(),
});

/** One live-arrivals row — {@link checkInRowSchema}. */
export type CheckInRow = z.infer<typeof checkInRowSchema>;

/**
 * `POST /admin/check-ins` response — the created arrival plus the member's
 * eligibility at the moment of check-in, so the reception UI can confirm the
 * arrival and surface an access warning in one round-trip.
 */
export interface RecordCheckInResponse {
  checkIn: CheckInRow;
  eligibility: MemberEligibility;
}

/* -------------------------------------------------------------------------- */
/*  POST /admin/check-ins/card                                                  */
/* -------------------------------------------------------------------------- */

/** Which button the desk pressed. */
export const cardScanDirectionSchema = z.enum(['IN', 'OUT']);

export type CardScanDirection = z.infer<typeof cardScanDirectionSchema>;

/**
 * Body for `POST /admin/check-ins/card` — one tap of an access card on the desk's
 * USB reader (`cardNumber`), or the member staff found by name when they came
 * without it (`gymMemberId`). Exactly one of the two. `confirm` records an entry the first call held back: the membership
 * is not active, or the member is already inside.
 */
export const cardScanSchema = z
  .object({
    cardNumber: z
      .string()
      .trim()
      .regex(/^\d{4,20}$/, 'Card number must be 4-20 digits')
      .optional(),
    gymMemberId: z.string().min(1).optional(),
    direction: cardScanDirectionSchema,
    confirm: z.boolean().default(false),
    /** The branch entered; the gym's default when omitted. Ignored for an exit. */
    locationId: z.string().min(1).optional(),
  })
  .refine((body) => (body.cardNumber === undefined) !== (body.gymMemberId === undefined), {
    message: 'Send either cardNumber or gymMemberId',
  });

export type CardScanInput = z.infer<typeof cardScanSchema>;

/**
 * What a tap did. Only `ENTERED` and `LEFT` wrote anything:
 *   • `NOT_ACTIVE`     — entry held back: no membership that is valid now.
 *   • `ALREADY_INSIDE` — entry held back: an earlier entry has no exit yet.
 *   • `NOT_INSIDE`     — exit with no open entry to close.
 */
export type CardScanResult = 'ENTERED' | 'LEFT' | 'NOT_ACTIVE' | 'ALREADY_INSIDE' | 'NOT_INSIDE';

/** `POST /admin/check-ins/card` response — the member and what was recorded. */
export interface CardScanResponse {
  result: CardScanResult;
  member: {
    id: string;
    name: string;
    photoUrl: string | null;
    status: EligibilityStatus;
    planName: string | null;
    /** ISO instant an `UPCOMING` membership begins; `null` otherwise. */
    startsAt: string | null;
    /** ISO instant the named membership ends or ended; `null` with no membership. */
    endsAt: string | null;
  };
  /** ISO instant of the entry this tap made, found open, or closed; `null` with none. */
  checkedInAt: string | null;
  /** ISO instant of the exit this tap recorded; `null` otherwise. */
  checkedOutAt: string | null;
}

/* -------------------------------------------------------------------------- */
/*  GET /admin/check-ins/today                                                  */
/* -------------------------------------------------------------------------- */

/**
 * `GET /admin/check-ins/today` query — the live reception feed, optionally
 * narrowed to one branch. Follows the `list*QuerySchema` convention
 * (`listMembersQuerySchema`, `listOrdersQuerySchema`): `locationId` omitted means
 * every branch, which is what the console's "All locations" sends.
 *
 * The branch is the one people arrived AT (`CheckIn.locationId`), not the home
 * branch of the people who arrived — a member dropping in at the other site
 * belongs to that site's feed for the day, because the desk reading it is standing
 * at that door.
 */
export const listTodayCheckInsQuerySchema = z.object({
  locationId: z.string().min(1).optional(),
});

/** Validated `GET /admin/check-ins/today` query — {@link listTodayCheckInsQuerySchema}. */
export type ListTodayCheckInsQuery = z.infer<typeof listTodayCheckInsQuerySchema>;

/**
 * `GET /admin/check-ins/today` response — today's arrivals, most recent first
 * (the live reception feed). Empty until the first arrival of the day.
 */
export interface TodayCheckInsResponse {
  checkIns: CheckInRow[];
}

/* -------------------------------------------------------------------------- */
/*  GET /admin/check-ins/stats                                                  */
/* -------------------------------------------------------------------------- */

/**
 * `GET /admin/check-ins/stats` query — the reception KPI snapshot, optionally
 * narrowed to one branch. Same single-field shape as
 * {@link listTodayCheckInsQuerySchema} and the same meaning of an omitted
 * `locationId`: every branch.
 *
 * This one backs the console's sidebar check-in badge as well as the reception
 * cards, so it is what makes the badge count one branch's arrivals rather than the
 * whole company's. All four figures narrow together — `peakToday` is the busiest
 * hour AT that branch, not the gym's peak hour counted at that branch, because
 * every figure derives from the same filtered set in one pass.
 */
export const checkInStatsQuerySchema = z.object({
  locationId: z.string().min(1).optional(),
});

/** Validated `GET /admin/check-ins/stats` query — {@link checkInStatsQuerySchema}. */
export type CheckInStatsQuery = z.infer<typeof checkInStatsQuerySchema>;

/**
 * `GET /admin/check-ins/stats` response — the reception KPI snapshot. All four are
 * "today" figures scoped to the caller's gym (and to one branch when the query
 * names one):
 *   • `checkedInToday`  — total arrivals recorded today.
 *   • `inGymNow`        — members taken to be on-site: distinct members who
 *                         checked in within the last hour and have not checked
 *                         out. A gym with the card desk on records exits, so
 *                         there an entry counts until its exit, up to 4 hours.
 *   • `peakToday`       — the busiest single hour's arrival count today.
 *   • `noShowsToday`    — expected members who have not checked in yet (0 until an
 *                         expected-attendance source exists; on the contract now
 *                         so the card can render without a later change).
 */
export interface CheckInStatsResponse {
  checkedInToday: number;
  inGymNow: number;
  peakToday: number;
  noShowsToday: number;
}
