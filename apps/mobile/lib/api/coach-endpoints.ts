// @fit/mobile — the coach shell's route table.
//
// A coach signs in to this app with their staff account and works from the
// same API the console uses. Those routes are kept OUT of `./endpoints.ts` on
// purpose: that table is checked against what a `MEMBER` may call, and its
// header's whole argument is that a route a member cannot call must not be in
// it. This is the second table, checked the same way against `TRAINER`
// (`scripts/check-mobile-endpoints.ts` reads both).
//
// ## Three kinds of policy
//
// The member table only ever meets "public" and "holds all of these". The
// console's routes add two more, and an entry says which one it is by the key
// it uses, because the difference decides what a gym's own role editor can
// switch off:
//
//   - `permission` — every listed capability (`@RequirePermissions`),
//   - `anyOf`      — one of them is enough (`@RequireAnyPermissions`); a coach
//                    holds the narrower "own" half and the handler then checks
//                    the record is theirs,
//   - `roles`      — a role list (`@Roles`), which no gym setting changes.
//
// ## What a table cannot say
//
// The default grant is only the default. A gym may take a capability away from
// its trainers, and a coach with no branch assigned is refused everything but
// `/me/*`. Both arrive as a `403` at runtime, so every coach screen draws a
// refusal as a state of its own rather than as a failure to retry.
//
// The account routes a coach shares with a member (`/me/profile`, the profile
// photo, the notification inbox, the push token) stay in `./endpoints.ts`:
// they are held by every signed-in user and are already checked there.
//
// Verified against `apps/api/src/**/*.controller.ts` on 2026-12-18.

import { Permission } from '@fit/types';

import type { HttpMethod } from './endpoints';

/** One coach route. Exactly one of `permission`, `anyOf` and `roles` is present. */
export interface CoachEndpointSpec {
  readonly method: HttpMethod;
  /** Path pattern, API-relative, with `:name` placeholders. */
  readonly path: string;
  /** Capabilities the caller must hold, all of them. */
  readonly permission?: readonly Permission[];
  /** Capabilities of which one is enough. */
  readonly anyOf?: readonly Permission[];
  /** Roles the route admits by name. */
  readonly roles?: readonly string[];
}

/** Every route the coach shell is allowed to call. */
export const COACH_ENDPOINTS = {
  // ── Who the coach is ─────────────────────────────────────────────────────
  /** Their coach profile and the staff record behind it. */
  getMyCoach: {
    method: 'GET',
    path: '/admin/schedule/my-trainer',
    permission: [Permission.ClassRead],
  },
  /** What this gym lets a trainer do, resolved. Gates the actions, not the screens. */
  getMyPermissions: {
    method: 'GET',
    path: '/me/permissions',
    permission: [Permission.ProfileManage],
  },

  // ── Group classes ────────────────────────────────────────────────────────
  listSchedule: { method: 'GET', path: '/admin/schedule', permission: [Permission.ClassRead] },
  /** One occurrence with its roster and waitlist. */
  getClassInstance: {
    method: 'GET',
    path: '/admin/schedule/instances/:id',
    permission: [Permission.ClassRead],
  },
  /** Attended / no-show, on a class that has started. Own classes only for a coach. */
  markAttendance: {
    method: 'POST',
    path: '/admin/class-instances/:id/attendance',
    anyOf: [Permission.ClassAttendance, Permission.ClassManageOwn],
  },

  // ── Session slots (PT and services) ──────────────────────────────────────
  listSlots: {
    method: 'GET',
    path: '/admin/service-sessions',
    permission: [Permission.PtSessionRead],
  },
  /** The services the coach may open a slot on. */
  listOwnServices: {
    method: 'GET',
    path: '/admin/service-sessions/own-services',
    anyOf: [Permission.PtSessionManage, Permission.PtSessionManageOwn],
  },
  openSlot: {
    method: 'POST',
    path: '/admin/service-sessions',
    anyOf: [Permission.PtSessionManage, Permission.PtSessionManageOwn],
  },
  bookSlotForMember: {
    method: 'POST',
    path: '/admin/service-sessions/:id/book',
    anyOf: [Permission.PtSessionManage, Permission.PtSessionManageOwn],
  },
  cancelSlot: {
    method: 'POST',
    path: '/admin/service-sessions/:id/cancel',
    anyOf: [Permission.PtSessionManage, Permission.PtSessionManageOwn],
  },
  completeSlot: {
    method: 'POST',
    path: '/admin/service-sessions/:id/complete',
    anyOf: [Permission.PtSessionManage, Permission.PtSessionManageOwn],
  },
  markSlotNoShow: {
    method: 'POST',
    path: '/admin/service-sessions/:id/no-show',
    anyOf: [Permission.PtSessionManage, Permission.PtSessionManageOwn],
  },
  /** Undo a complete / no-show. */
  reopenSlot: {
    method: 'POST',
    path: '/admin/service-sessions/:id/reopen',
    anyOf: [Permission.PtSessionManage, Permission.PtSessionManageOwn],
  },

  // ── Clients and members ──────────────────────────────────────────────────
  /** Members with sessions booked or completed with this coach. */
  listCoachClients: {
    method: 'GET',
    path: '/admin/trainers/:id/clients',
    permission: [Permission.TrainerRead, Permission.MemberRead],
  },
  /** The coach's weekly working hours. Read only. */
  getCoachAvailability: {
    method: 'GET',
    path: '/admin/trainers/:id/availability',
    permission: [Permission.TrainerRead],
  },
  searchMembers: { method: 'GET', path: '/members', permission: [Permission.MemberRead] },
  getMember: { method: 'GET', path: '/members/:id', permission: [Permission.MemberRead] },
  addMemberNote: {
    method: 'POST',
    path: '/members/:id/notes',
    permission: [Permission.MemberRead],
  },

  // ── Account ──────────────────────────────────────────────────────────────
  /** A staff account changes its password here; a member's lives elsewhere. */
  changeMyPassword: {
    method: 'POST',
    path: '/me/password',
    roles: ['OWNER', 'MANAGER', 'RECEPTIONIST', 'TRAINER'],
  },
} as const satisfies Record<string, CoachEndpointSpec>;

/** A coach route's name. */
export type CoachEndpointName = keyof typeof COACH_ENDPOINTS;
