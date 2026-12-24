// @fit/types — service sessions: the bookable slots of a Service
// (docs/superpowers/specs/2026-08-25-services-design.md, stage 2 + 3).
//
// Staff open slots on the PT calendar (`POST /admin/service-sessions`); the
// member portal lists the OPEN ones (`GET /service-sessions`, public) and a
// member books one (`POST /me/service-sessions/:id/book`), which raises a
// PENDING invoice for the service price. The three surfaces share these shapes.

import { z } from 'zod';
import type { InvoiceStatus } from './invoices-admin';
import { MAX_SCHEDULE_WINDOW_DAYS } from './schedule-admin';
import { serviceTypeSchema } from './services-admin';

const MAX_WINDOW_MS = MAX_SCHEDULE_WINDOW_DAYS * 24 * 60 * 60 * 1000;

export const serviceSessionStatusSchema = z.enum([
  'OPEN',
  'BOOKED',
  'COMPLETED',
  'CANCELLED',
  'NO_SHOW',
]);
export type ServiceSessionStatus = z.infer<typeof serviceSessionStatusSchema>;

/** A `[from, to)` window of at most {@link MAX_SCHEDULE_WINDOW_DAYS} days. */
const windowFields = {
  from: z.string().datetime(),
  to: z.string().datetime(),
};
const windowRefine = <T extends { from: string; to: string }>(schema: z.ZodType<T>) =>
  schema
    .refine((q) => new Date(q.from).getTime() <= new Date(q.to).getTime(), {
      message: 'from must be on or before to',
      path: ['from'],
    })
    .refine((q) => new Date(q.to).getTime() - new Date(q.from).getTime() <= MAX_WINDOW_MS, {
      message: `The window cannot exceed ${MAX_SCHEDULE_WINDOW_DAYS} days`,
      path: ['to'],
    });

// ── Admin (PT calendar) ───────────────────────────────────────────────────────

/**
 * Query for `GET /admin/service-sessions` — the calendar feed.
 *
 * `locationId` narrows to the slots running at one branch, plain equality on
 * `ServiceSession.locationId`. **The PT calendar renders these blocks beside
 * `PtSession` blocks, so the two had to gain a branch together**: give one a filter
 * and not the other and a branch-filtered calendar is assembled from two
 * populations — the defect the trainer-performance report was held gym-wide to
 * avoid.
 *
 * Note what does NOT filter with it: the `Service` catalogue's own branch is
 * derived from its staff member's roster and is a statement about availability,
 * whereas this is one appointment at one door. A coach who moves branches does not
 * move the sessions they have already booked.
 */
export const listAdminServiceSessionsQuerySchema = windowRefine(
  z.object({
    ...windowFields,
    staffId: z.string().min(1).optional(),
    serviceId: z.string().min(1).optional(),
    locationId: z.string().min(1).optional(),
    /** Only slots of services filed under this category (see `ServiceCategory`). */
    categoryId: z.string().min(1).optional(),
  }),
);
export type ListAdminServiceSessionsQuery = z.infer<typeof listAdminServiceSessionsQuerySchema>;

/**
 * Body for `POST /admin/service-sessions` — open one slot of a service.
 *
 * `locationId` is optional and resolved exactly as {@link createPtSessionSchema}
 * resolves its own: sent wins; otherwise a staff member rostered at exactly one
 * branch supplies the only possible answer; otherwise the slot is unattributed.
 * Never the gym default. Frozen at creation, like `staffId`, so reassigning the
 * service later never moves a slot a member has already booked — a past event does
 * not move because a person later did.
 */
export const createServiceSessionSchema = z.object({
  serviceId: z.string().min(1, 'Pick a service'),
  startsAt: z.string().datetime({ message: 'A valid start time is required' }),
  notes: z.string().trim().max(2000).default(''),
  locationId: z.string().min(1).optional(),
  /**
   * Open it for holders of a pack for this service: only they see it, and it is
   * paid from the pack. Otherwise it is an individual session at the service price.
   */
  packOnly: z.boolean().default(false),
});
export type CreateServiceSessionInput = z.input<typeof createServiceSessionSchema>;
export type CreateServiceSessionData = z.infer<typeof createServiceSessionSchema>;

/** Body for `POST /admin/service-sessions/:id/book` - staff book an open slot for a member. */
export const bookServiceSessionForMemberSchema = z.object({
  memberId: z.string().min(1, 'Pick a member'),
});
export type BookServiceSessionForMemberInput = z.infer<typeof bookServiceSessionForMemberSchema>;

/** The invoice a booked session raised, as the calendar and the portal show it. */
export interface ServiceSessionInvoice {
  id: string;
  number: string;
  amount: number;
  currency: string;
  status: InvoiceStatus;
}

/**
 * The pack paying for a session, with its live balance. `remainingCredits` drops
 * when the visit is confirmed, not when the session is booked.
 */
export const serviceSessionPackSchema = z.object({
  id: z.string(),
  name: z.string(),
  totalCredits: z.number().int(),
  remainingCredits: z.number().int(),
  expiresAt: z.string().nullable(),
});
export type ServiceSessionPack = z.infer<typeof serviceSessionPackSchema>;

/** One session as the admin PT calendar renders it. */
export interface AdminServiceSession {
  id: string;
  serviceId: string;
  serviceName: string;
  serviceType: z.infer<typeof serviceTypeSchema>;
  /** The service's cover image, when it has one. */
  serviceCoverUrl: string | null;
  staffId: string;
  staffName: string;
  memberId: string | null;
  memberName: string | null;
  /**
   * The branch this slot runs at, and its name for the block's badge. Both `null`
   * for an unattributed slot, and for one whose branch was later closed — the
   * session still happened, so the row survives with no branch.
   */
  locationId: string | null;
  locationName: string | null;
  startsAt: string;
  endsAt: string;
  durationMinutes: number;
  status: ServiceSessionStatus;
  invoice: ServiceSessionInvoice | null;
  /** Opened for pack holders only, rather than as an individual session. */
  packOnly: boolean;
  /** The pack this session is booked on; such a session has no invoice. */
  pack: ServiceSessionPack | null;
  /** Who marked the visit and when. Null until it is marked, or when nobody of the gym did. */
  confirmedByName: string | null;
  confirmedAt: string | null;
  notes: string;
}

export interface AdminServiceSessionsResponse {
  sessions: AdminServiceSession[];
}

// ── Public (portal calendar) ──────────────────────────────────────────────────

/** Query for the public `GET /service-sessions?gymId&serviceId?&from&to` — OPEN slots. */
export const listServiceSlotsQuerySchema = windowRefine(
  z.object({
    gymId: z.string().min(1),
    serviceId: z.string().min(1).optional(),
    /**
     * Show one branch's slots. Omitted, a signed-in member sees their home branch's
     * and a visitor every branch's; a branch that is not an active one of `gymId`
     * is a `404`.
     */
    locationId: z.string().min(1).optional(),
    ...windowFields,
  }),
);
export type ListServiceSlotsQuery = z.infer<typeof listServiceSlotsQuerySchema>;

/**
 * Query for `GET /me/service-sessions/pack-slots?serviceId&from&to` — the OPEN slots
 * of one service that the caller's pack can pay for. The public list never has them.
 */
export const listPackSlotsQuerySchema = windowRefine(
  z.object({ serviceId: z.string().min(1), ...windowFields }),
);
export type ListPackSlotsQuery = z.infer<typeof listPackSlotsQuerySchema>;

/** One OPEN slot a visitor can book. Parsed client-side. */
export const serviceSlotSchema = z.object({
  id: z.string(),
  serviceId: z.string(),
  serviceName: z.string(),
  serviceType: serviceTypeSchema,
  staffName: z.string(),
  startsAt: z.string(),
  endsAt: z.string(),
  durationMinutes: z.number().int(),
  priceMinor: z.number().int(),
  currency: z.string(),
});
export type ServiceSlot = z.infer<typeof serviceSlotSchema>;

export const listServiceSlotsResultSchema = z.object({ slots: serviceSlotSchema.array() });
export interface ListServiceSlotsResponse {
  slots: ServiceSlot[];
}

// ── Member (`/me/service-sessions`) ───────────────────────────────────────────

export const serviceSessionInvoiceSchema = z.object({
  id: z.string(),
  number: z.string(),
  amount: z.number().int(),
  currency: z.string(),
  status: z.enum(['PAID', 'PENDING', 'FAILED', 'REFUNDED']),
});

/** One of the calling member's sessions, with the invoice it raised. */
export const memberServiceSessionSchema = z.object({
  id: z.string(),
  serviceId: z.string(),
  serviceName: z.string(),
  serviceType: serviceTypeSchema,
  staffName: z.string(),
  startsAt: z.string(),
  endsAt: z.string(),
  status: serviceSessionStatusSchema,
  invoice: serviceSessionInvoiceSchema.nullable(),
  pack: serviceSessionPackSchema.nullable().default(null),
});
export type MemberServiceSession = z.infer<typeof memberServiceSessionSchema>;

export const listMemberServiceSessionsResultSchema = z.object({
  sessions: memberServiceSessionSchema.array(),
});
export interface ListMemberServiceSessionsResponse {
  sessions: MemberServiceSession[];
}

/** `POST /me/service-sessions/:id/book` — the booked session with its invoice. */
export const bookServiceSessionResultSchema = z.object({ session: memberServiceSessionSchema });
export type BookServiceSessionResult = z.infer<typeof bookServiceSessionResultSchema>;

/**
 * One of the caller's own ACTIVE services, as `GET /admin/service-sessions/own-services`
 * returns it — what a coach holding only `PtSessionManageOwn` may open slots on,
 * without reading the whole (priced) catalogue.
 */
export interface AdminOwnService {
  id: string;
  type: z.infer<typeof serviceTypeSchema>;
  name: string;
  staffName: string;
  category: string | null;
  durationMinutes: number;
}

/** Successful `GET /admin/service-sessions/own-services` response. */
export interface ListAdminOwnServicesResponse {
  services: AdminOwnService[];
}

/** A client's live pack for one of the caller's services, as the coach reads it: no price. */
export interface OwnClientPack {
  id: string;
  serviceId: string;
  name: string;
  totalCredits: number;
  remainingCredits: number;
  /** Remaining sessions no booking holds yet, so what can still be booked. */
  freeCredits: number;
  expiresAt: string | null;
}

/** Someone the calling coach trains: they booked a session with them or hold a pack for one. */
export interface OwnClient {
  memberId: string;
  name: string;
  packs: OwnClientPack[];
}

/**
 * `GET /admin/service-sessions/own-clients` - everyone the caller trains, by name.
 * Not narrowed to the caller's branch: a client registered at another branch still
 * trains with this coach, and the booking itself admits them.
 */
export interface ListOwnClientsResponse {
  clients: OwnClient[];
}

/** `GET /admin/service-sessions/own-clients/:memberId` - one client's packs and sessions with the caller. */
export interface OwnClientSessionsResponse {
  packs: OwnClientPack[];
  /** Newest first, cancelled ones left out. */
  sessions: AdminServiceSession[];
}

/**
 * The pack that can pay for `slot`, by the API's rule (`findPayingPack`): the same
 * service, a session no booking holds, and not lapsed by the time it starts.
 */
export function coveringPack(
  packs: readonly OwnClientPack[],
  slot: Pick<AdminServiceSession, 'serviceId' | 'startsAt'>,
): OwnClientPack | null {
  return (
    packs.find(
      (pack) =>
        pack.serviceId === slot.serviceId &&
        pack.freeCredits > 0 &&
        (pack.expiresAt === null || Date.parse(pack.expiresAt) > Date.parse(slot.startsAt)),
    ) ?? null
  );
}

/** Booked sessions that have ended and still say neither came nor no show, newest first. */
export function unmarkedSlots(
  slots: readonly AdminServiceSession[],
  now: Date,
): AdminServiceSession[] {
  return slots
    .filter((slot) => slot.status === 'BOOKED' && Date.parse(slot.endsAt) <= now.getTime())
    .sort((a, b) => Date.parse(b.startsAt) - Date.parse(a.startsAt));
}

/**
 * A service named beside the staff member who delivers it, once. A
 * personal-training service is named after its trainer when it is created
 * ("Personal training - Nino"), so appending the trainer again would print the
 * name twice; only a service whose name does not already carry it gets the
 * " · staff" suffix.
 */
export function serviceLabel(name: string, staffName: string): string {
  const staff = staffName.trim();
  if (staff === '' || name.toLocaleLowerCase().includes(staff.toLocaleLowerCase())) return name;
  return `${name} · ${staff}`;
}
