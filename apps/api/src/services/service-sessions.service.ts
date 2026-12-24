import {
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  AutomationTriggerType,
  CreditPackStatus,
  InvoiceStatus,
  InvoiceType,
  Prisma,
  ServiceSessionStatus,
  ServiceStatus,
} from '@fit/db';
import { Permission } from '@fit/types';
import type {
  AdminOwnService,
  AdminServiceSession,
  AdminServiceSessionsResponse,
  BookServiceSessionResult,
  CreateServiceSessionData,
  ListAdminServiceSessionsQuery,
  ListAdminOwnServicesResponse,
  ListMemberServiceSessionsResponse,
  ListOwnClientsResponse,
  ListPackSlotsQuery,
  ListServiceSlotsQuery,
  ListServiceSlotsResponse,
  MemberServiceSession,
  OwnClient,
  OwnClientPack,
  OwnClientSessionsResponse,
  ServiceSessionPack,
  ServiceSlot,
} from '@fit/types';
import { AutomationExecutorService } from '../automation/automation-executor.service';
import { InvoiceService } from '../billing/invoice.service';
import { TenantPrismaService } from '../common/prisma/tenant-prisma.service';
import { assertFullOrOwn } from '../common/rbac/own-scope';
import {
  REQUEST_ACCESS_RESOLVER,
  sharedRequestAccessResolver,
  type RequestAccessResolver,
} from '../common/rbac/request-access';
import { TenantContext } from '../common/tenant/tenant.context';
import { PrismaService } from '../prisma/prisma.service';
import { atLocation } from '../common/location-filter.util';
import { assertNoGroupClass } from '../common/trainer-clash';
import { ServiceSessionNotices } from './service-session-notices';
import {
  bookablePacks,
  findPayingPack,
  holdPackSession,
  returnPackSession,
  spendPackSession,
} from './pt-packs';

/** A staff / member row as the session names it. */
const PERSON_SELECT = {
  id: true,
  firstName: true,
  lastName: true,
  user: { select: { name: true } },
} satisfies Prisma.GymMemberSelect;

const SESSION_SELECT = {
  id: true,
  serviceId: true,
  staffId: true,
  memberId: true,
  locationId: true,
  startsAt: true,
  endsAt: true,
  status: true,
  packOnly: true,
  confirmedAt: true,
  notes: true,
  service: {
    select: {
      name: true,
      type: true,
      coverUrl: true,
      durationMinutes: true,
      priceMinor: true,
      currency: true,
    },
  },
  staff: { select: PERSON_SELECT },
  member: { select: PERSON_SELECT },
  confirmedBy: { select: PERSON_SELECT },
  location: { select: { name: true } },
  invoice: { select: { id: true, number: true, amount: true, currency: true, status: true } },
  creditPack: {
    select: { id: true, name: true, totalCredits: true, remainingCredits: true, expiresAt: true },
  },
} satisfies Prisma.ServiceSessionSelect;

type SessionRecord = Prisma.ServiceSessionGetPayload<{ select: typeof SESSION_SELECT }>;
type OwnPackRecord = Prisma.CreditPackGetPayload<{ select: typeof PACK_SELECT }>;
type PersonRecord = Prisma.GymMemberGetPayload<{ select: typeof PERSON_SELECT }>;

const PACK_SELECT = {
  id: true,
  memberId: true,
  serviceId: true,
  name: true,
  totalCredits: true,
  remainingCredits: true,
  expiresAt: true,
  member: { select: PERSON_SELECT },
  _count: {
    select: { serviceSessions: { where: { status: ServiceSessionStatus.BOOKED } } },
  },
} satisfies Prisma.CreditPackSelect;

/** How many of a client's sessions their page lists. */
const CLIENT_SESSIONS_LIMIT = 50;

/** The statuses that hold a staff member's time — an overlap with these is a clash. */
const BUSY: ServiceSessionStatus[] = [ServiceSessionStatus.OPEN, ServiceSessionStatus.BOOKED];

/**
 * Service sessions — the bookable slots of a service. Three surfaces share it:
 * staff open, cancel and complete slots on the PT calendar (tenant-scoped
 * client); the portal lists OPEN slots without a session (base client, explicit
 * `gymId`); a member books a slot. A slot is opened as one of two kinds: an individual session,
 * which raises a PENDING invoice for the service price, or one for pack holders only
 * (`packOnly`), which their pack pays for (see `pt-packs.ts`) and nobody else sees.
 */
@Injectable()
export class ServiceSessionsService {
  constructor(
    private readonly prisma: TenantPrismaService,
    private readonly base: PrismaService,
    private readonly tenant: TenantContext,
    private readonly invoices: InvoiceService,
    private readonly automation: AutomationExecutorService,
    @Optional()
    @Inject(REQUEST_ACCESS_RESOLVER)
    private readonly access: RequestAccessResolver = sharedRequestAccessResolver(),
    @Optional() private readonly notices?: ServiceSessionNotices,
  ) {}

  // ── Admin ────────────────────────────────────────────────────────────────

  async list(query: ListAdminServiceSessionsQuery): Promise<AdminServiceSessionsResponse> {
    const rows = await this.prisma.client.serviceSession.findMany({
      where: {
        ...(query.staffId ? { staffId: query.staffId } : {}),
        ...(query.serviceId ? { serviceId: query.serviceId } : {}),
        // The branch this slot runs at. The PT calendar draws these blocks beside
        // `PtSession` blocks, so the two narrow on the same kind of column — give
        // one a filter and not the other and a branch-filtered calendar is
        // assembled from two populations.
        ...atLocation(query.locationId),
        ...(query.categoryId ? { service: { categoryId: query.categoryId } } : {}),
        startsAt: { gte: new Date(query.from), lt: new Date(query.to) },
      },
      select: SESSION_SELECT,
      orderBy: [{ startsAt: 'asc' }, { id: 'asc' }],
    });
    return { sessions: rows.map(toAdmin) };
  }

  /**
   * The caller's own ACTIVE services — the "Open a slot" picker for a coach who
   * may only open slots on their own (`PtSessionManageOwn`). Matched through the
   * service's staff member's user, the same rule {@link create} enforces.
   */
  async listOwnServices(): Promise<ListAdminOwnServicesResponse> {
    const userId = this.tenant.current?.userId;
    if (!userId) {
      return { services: [] };
    }
    const rows = await this.prisma.client.service.findMany({
      where: { status: ServiceStatus.ACTIVE, staff: { userId } },
      select: {
        id: true,
        type: true,
        name: true,
        durationMinutes: true,
        category: { select: { name: true } },
        staff: { select: { firstName: true, lastName: true, user: { select: { name: true } } } },
      },
      orderBy: { name: 'asc' },
    });
    return {
      services: rows.map(
        (row): AdminOwnService => ({
          id: row.id,
          type: row.type,
          name: row.name,
          staffName:
            [row.staff.firstName, row.staff.lastName].filter(Boolean).join(' ').trim() ||
            row.staff.user.name ||
            '',
          category: row.category?.name ?? null,
          durationMinutes: row.durationMinutes,
        }),
      ),
    };
  }

  /**
   * The members the caller trains: anyone holding a live pack for a service of
   * theirs, or with a session they did not cancel. Branch does not narrow it, as
   * it does not narrow {@link bookFor}.
   */
  async listOwnClients(): Promise<ListOwnClientsResponse> {
    const userId = this.tenant.current?.userId;
    if (!userId) return { clients: [] };
    const [packs, sessions] = await Promise.all([
      this.ownPacks(userId),
      this.prisma.client.serviceSession.findMany({
        where: {
          staff: { userId },
          member: { deletedAt: null },
          status: { not: ServiceSessionStatus.CANCELLED },
        },
        distinct: ['memberId'],
        select: { member: { select: PERSON_SELECT } },
      }),
    ]);
    const clients = new Map<string, OwnClient>();
    const client = (person: PersonRecord): OwnClient => {
      const known = clients.get(person.id);
      if (known) return known;
      const added = { memberId: person.id, name: personName(person) ?? 'Member', packs: [] };
      clients.set(person.id, added);
      return added;
    };
    for (const pack of packs) client(pack.member).packs.push(toOwnPack(pack));
    for (const row of sessions) if (row.member) client(row.member);
    return { clients: [...clients.values()].sort((a, b) => a.name.localeCompare(b.name)) };
  }

  /** One member's live packs and sessions with the caller; empty for anyone they do not train. */
  async listOwnClientSessions(memberId: string): Promise<OwnClientSessionsResponse> {
    const userId = this.tenant.current?.userId;
    if (!userId) return { packs: [], sessions: [] };
    const [packs, rows] = await Promise.all([
      this.ownPacks(userId, memberId),
      this.prisma.client.serviceSession.findMany({
        where: { memberId, staff: { userId }, status: { not: ServiceSessionStatus.CANCELLED } },
        select: SESSION_SELECT,
        orderBy: [{ startsAt: 'desc' }, { id: 'asc' }],
        take: CLIENT_SESSIONS_LIMIT,
      }),
    ]);
    return { packs: packs.map(toOwnPack), sessions: rows.map(toAdmin) };
  }

  /**
   * Live packs with sessions left for the services `userId` gives. A service handed
   * to another coach still counts while this one has slots of it.
   */
  private ownPacks(userId: string, memberId?: string): Promise<OwnPackRecord[]> {
    const staff = { userId };
    return this.prisma.client.creditPack.findMany({
      where: {
        ...(memberId ? { memberId } : {}),
        member: { deletedAt: null },
        service: { OR: [{ staff }, { sessions: { some: { staff } } }] },
        status: CreditPackStatus.ACTIVE,
        remainingCredits: { gt: 0 },
        OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
      },
      select: PACK_SELECT,
      orderBy: [{ expiresAt: { sort: 'asc', nulls: 'last' } }, { createdAt: 'asc' }],
    });
  }

  /**
   * Open one slot. `endsAt` follows the service's duration and `staffId` is
   * snapshotted from the service. The staff member must be free: any OPEN or
   * BOOKED session of theirs overlapping the new one is a `409 STAFF_BUSY`, and a
   * group class they teach at that time a `409 TRAINER_HAS_CLASS`.
   */
  async create(data: CreateServiceSessionData): Promise<AdminServiceSession> {
    const service = await this.prisma.client.service.findFirst({
      where: { id: data.serviceId, status: ServiceStatus.ACTIVE },
      select: {
        id: true,
        staffId: true,
        durationMinutes: true,
        staff: { select: { userId: true } },
      },
    });
    if (!service) {
      throw new NotFoundException({ message: 'Service not found', code: 'SERVICE_NOT_FOUND' });
    }
    // `PtSessionManageOwn` opens slots only on the caller's own services.
    await assertFullOrOwn({
      tenant: this.tenant,
      access: this.access,
      full: Permission.PtSessionManage,
      own: Permission.PtSessionManageOwn,
      ownerUserId: service.staff?.userId,
      denied: () =>
        new ForbiddenException({
          message: 'You can only open slots on your own services',
          code: 'NOT_YOUR_SERVICE',
        }),
    });
    const startsAt = new Date(data.startsAt);
    const endsAt = new Date(startsAt.getTime() + service.durationMinutes * 60 * 1000);

    const clash = await this.prisma.client.serviceSession.findFirst({
      where: {
        staffId: service.staffId,
        status: { in: BUSY },
        startsAt: { lt: endsAt },
        endsAt: { gt: startsAt },
      },
      select: { id: true },
    });
    if (clash) {
      throw new ConflictException({
        message: 'The staff member already has a session at that time',
        code: 'STAFF_BUSY',
      });
    }
    await assertNoGroupClass(this.prisma.client, service.staffId, { startsAt, endsAt });

    const created = await this.prisma.client.serviceSession.create({
      data: {
        gymId: this.tenant.gymId,
        serviceId: service.id,
        staffId: service.staffId,
        locationId: await this.resolveLocation(data.locationId, service.staffId),
        startsAt,
        endsAt,
        packOnly: data.packOnly,
        notes: data.notes,
      },
      select: { id: true },
    });
    return this.getAdmin(created.id);
  }

  /**
   * Staff call a slot off. The unpaid invoice of a booked one is closed with it;
   * a paid one is left for staff to refund.
   */
  async cancel(id: string): Promise<AdminServiceSession> {
    await this.assertCanManageSlot(id);
    return this.transition(id, BUSY, ServiceSessionStatus.CANCELLED);
  }

  /** The member came: the visit is confirmed, and a pack it was booked on spends one session. */
  async complete(id: string): Promise<AdminServiceSession> {
    await this.assertCanManageSlot(id);
    await this.assertStarted(id);
    return this.transition(id, [ServiceSessionStatus.BOOKED], ServiceSessionStatus.COMPLETED);
  }

  /**
   * The member did not come. Costs a pack nothing - the session stops being held
   * and can be booked again until the pack lapses.
   */
  async noShow(id: string): Promise<AdminServiceSession> {
    await this.assertCanManageSlot(id);
    await this.assertStarted(id);
    return this.transition(id, [ServiceSessionStatus.BOOKED], ServiceSessionStatus.NO_SHOW);
  }

  /**
   * A visit is marked only once it has started (`409 SESSION_NOT_STARTED`), so a
   * slip on tomorrow's session cannot spend one. Before that it is a cancellation.
   */
  private async assertStarted(id: string): Promise<void> {
    const slot = await this.prisma.client.serviceSession.findFirst({
      where: { id },
      select: { startsAt: true },
    });
    if (slot && slot.startsAt.getTime() > Date.now()) {
      throw new ConflictException({
        message: 'The session has not started yet',
        code: 'SESSION_NOT_STARTED',
      });
    }
  }

  /** Undo a mistaken {@link complete} or {@link noShow}: the session is booked again. */
  async reopen(id: string): Promise<AdminServiceSession> {
    await this.assertCanManageSlot(id);
    return this.transition(
      id,
      [ServiceSessionStatus.COMPLETED, ServiceSessionStatus.NO_SHOW],
      ServiceSessionStatus.BOOKED,
    );
  }

  /**
   * Booking, cancelling and completing a slot admit `PtSessionManage`, or
   * `PtSessionManageOwn` on a slot whose staff member is the caller. An unknown
   * id passes through so the action itself answers with its usual `404`.
   */
  private async assertCanManageSlot(id: string): Promise<void> {
    const slot = await this.prisma.client.serviceSession.findFirst({
      where: { id },
      select: { staff: { select: { userId: true } } },
    });
    if (!slot) {
      return;
    }
    await assertFullOrOwn({
      tenant: this.tenant,
      access: this.access,
      full: Permission.PtSessionManage,
      own: Permission.PtSessionManageOwn,
      ownerUserId: slot.staff?.userId,
      denied: () =>
        new ForbiddenException({
          message: 'You can only manage your own slots',
          code: 'NOT_YOUR_SERVICE',
        }),
    });
  }

  private async transition(
    id: string,
    from: ServiceSessionStatus[],
    to: ServiceSessionStatus,
  ): Promise<AdminServiceSession> {
    const existing = await this.prisma.client.serviceSession.findFirst({
      where: { id },
      select: { status: true, memberId: true, creditPackId: true },
    });
    if (!existing) throw this.notFound();
    const invalid = () =>
      new ConflictException({
        message: `A ${existing.status.toLowerCase()} session cannot be marked ${to.toLowerCase()}`,
        code: 'SESSION_STATUS_INVALID',
      });
    if (!from.includes(existing.status)) throw invalid();
    // An undone visit with no member on it was never booked; there is nothing to
    // put back.
    if (to === ServiceSessionStatus.BOOKED && !existing.memberId) throw invalid();

    const marked = to === ServiceSessionStatus.COMPLETED || to === ServiceSessionStatus.NO_SHOW;
    const confirmedById = marked ? await this.callerMembershipId() : null;

    const packId = existing.creditPackId;
    await this.prisma.client.$transaction(async (tx) => {
      // Before the status moves, so the session is not counted against itself.
      if (packId && existing.status === ServiceSessionStatus.NO_SHOW) {
        await holdPackSession(tx, packId);
      }
      // Conditional on the status just read: a trainer and the desk confirming the
      // same visit together must spend one session, not two.
      const moved = await tx.serviceSession.updateMany({
        where: { id, status: existing.status },
        data: { status: to, confirmedById, confirmedAt: marked ? new Date() : null },
      });
      if (moved.count === 0) throw invalid();
      if (packId && to === ServiceSessionStatus.COMPLETED) await spendPackSession(tx, packId);
      if (packId && existing.status === ServiceSessionStatus.COMPLETED) {
        await returnPackSession(tx, packId);
      }
      if (to === ServiceSessionStatus.CANCELLED) {
        await tx.invoice.updateMany({
          where: { status: InvoiceStatus.PENDING, serviceSessions: { some: { id } } },
          data: { status: InvoiceStatus.CANCELLED },
        });
      }
    });
    // Cancelling a slot a member had booked tells automation (T12.5); an empty
    // OPEN slot has no one to notify. This path is staff-only, so the
    // `{{cancelled_by}}` merge value is always the trainer side.
    if (to === ServiceSessionStatus.CANCELLED && existing.memberId) {
      this.dispatch(AutomationTriggerType.pt_session_cancelled, id, { cancelled_by: 'trainer' });
    }
    return this.getAdmin(id);
  }

  /**
   * Fire a session-scoped automation trigger. Not awaited: the executor swallows
   * its own errors, so automation can never block or fail the session flow.
   */
  private dispatch(
    triggerType: AutomationTriggerType,
    sessionId: string,
    extraValues?: Record<string, string>,
  ): void {
    void this.automation.dispatchForGym(this.tenant.gymId, triggerType, {
      entityId: sessionId,
      entityType: 'service_session',
      ...(extraValues ? { extraValues } : {}),
    });
  }

  private async getAdmin(id: string): Promise<AdminServiceSession> {
    const row = await this.prisma.client.serviceSession.findFirst({
      where: { id },
      select: SESSION_SELECT,
    });
    if (!row) throw this.notFound();
    return toAdmin(row);
  }

  // ── Public (portal) ──────────────────────────────────────────────────────

  /**
   * The OPEN, still-future individual slots of a gym (optionally one service, optionally one
   * branch) in `[from, to)`. `locationId` is the branch the controller already
   * resolved and checked against `gymId`; a slot with no branch shows only when
   * none is asked for.
   */
  async listOpenSlots(query: ListServiceSlotsQuery): Promise<ListServiceSlotsResponse> {
    const from = new Date(Math.max(new Date(query.from).getTime(), Date.now()));
    const rows = await this.base.client.serviceSession.findMany({
      where: {
        gymId: query.gymId,
        status: ServiceSessionStatus.OPEN,
        packOnly: false,
        ...(query.serviceId ? { serviceId: query.serviceId } : {}),
        ...atLocation(query.locationId),
        service: { status: ServiceStatus.ACTIVE },
        startsAt: { gte: from, lt: new Date(query.to) },
      },
      select: SESSION_SELECT,
      orderBy: [{ startsAt: 'asc' }, { id: 'asc' }],
    });
    return { slots: rows.map(toSlot) };
  }

  // ── Member ───────────────────────────────────────────────────────────────

  async listMine(): Promise<ListMemberServiceSessionsResponse> {
    const memberId = await this.requireCallerMembership();
    const rows = await this.prisma.client.serviceSession.findMany({
      where: { memberId },
      select: SESSION_SELECT,
      orderBy: [{ startsAt: 'asc' }, { id: 'asc' }],
    });
    return { sessions: rows.map(toMember) };
  }

  /**
   * The slots of one service opened for pack holders, as far as the caller's own
   * packs reach: none without a free session on one, none after the last one lapses.
   */
  async listPackSlots(query: ListPackSlotsQuery): Promise<ListServiceSlotsResponse> {
    const memberId = await this.requireCallerMembership();
    const packs = await bookablePacks(this.prisma.client, memberId, query.serviceId);
    if (packs.length === 0) return { slots: [] };
    const rows = await this.prisma.client.serviceSession.findMany({
      where: {
        serviceId: query.serviceId,
        status: ServiceSessionStatus.OPEN,
        packOnly: true,
        service: { status: ServiceStatus.ACTIVE },
        startsAt: {
          gte: new Date(Math.max(new Date(query.from).getTime(), Date.now())),
          lt: new Date(query.to),
        },
      },
      select: SESSION_SELECT,
      orderBy: [{ startsAt: 'asc' }, { id: 'asc' }],
    });
    const covered = rows.filter((row) =>
      packs.some((pack) => pack.expiresAt === null || pack.expiresAt > row.startsAt),
    );
    return { slots: covered.map(toSlot) };
  }

  /**
   * Book an OPEN slot for the calling member, on their pack (a pack slot) or with an
   * invoice raised for it (an individual one), in one transaction. The claim is a conditional `updateMany` (`status = OPEN`),
   * so two members racing for the same slot cannot both win: the loser's update
   * touches 0 rows and is a `409 SESSION_TAKEN`. The invoice is PENDING — the
   * member pays at the front desk (or online later); its `dueDate` is the
   * session itself.
   */
  async book(id: string): Promise<BookServiceSessionResult> {
    const memberId = await this.requireCallerMembership();
    await this.claim(id, memberId);
    // The coach hears about a booking the member made; not awaited, never fatal.
    void this.notices?.notifyCoach('booked', id, memberId);
    const row = await this.prisma.client.serviceSession.findFirst({
      where: { id },
      select: SESSION_SELECT,
    });
    if (!row) throw this.notFound();
    return { session: toMember(row) };
  }

  /**
   * A member gives back a session they booked on a pack, any time before it
   * starts. The row stays CANCELLED as history and the same time opens again for
   * someone else. An invoiced session is refused (`409 SESSION_CANCEL_AT_DESK`):
   * its invoice has to be settled by staff.
   */
  async cancelMine(id: string): Promise<BookServiceSessionResult> {
    const memberId = await this.requireCallerMembership();
    const session = await this.prisma.client.serviceSession.findFirst({
      where: { id, memberId },
      select: {
        status: true,
        creditPackId: true,
        serviceId: true,
        staffId: true,
        locationId: true,
        startsAt: true,
        endsAt: true,
      },
    });
    if (!session) throw this.notFound();
    const invalid = () =>
      new ConflictException({
        message: 'This session can no longer be cancelled',
        code: 'SESSION_STATUS_INVALID',
      });
    if (session.status !== ServiceSessionStatus.BOOKED) throw invalid();
    if (session.startsAt.getTime() <= Date.now()) {
      throw new ConflictException({
        message: 'That session has already started',
        code: 'SESSION_PAST',
      });
    }
    if (!session.creditPackId) {
      throw new ConflictException({
        message: 'Ask the front desk to cancel this session',
        code: 'SESSION_CANCEL_AT_DESK',
      });
    }
    await this.prisma.client.$transaction(async (tx) => {
      const released = await tx.serviceSession.updateMany({
        where: { id, status: ServiceSessionStatus.BOOKED },
        data: { status: ServiceSessionStatus.CANCELLED },
      });
      if (released.count === 0) throw invalid();
      await tx.serviceSession.create({
        data: {
          gymId: this.tenant.gymId,
          serviceId: session.serviceId,
          staffId: session.staffId,
          locationId: session.locationId,
          startsAt: session.startsAt,
          endsAt: session.endsAt,
          packOnly: true,
        },
        select: { id: true },
      });
    });
    this.dispatch(AutomationTriggerType.pt_session_cancelled, id, { cancelled_by: 'member' });
    void this.notices?.notifyCoach('cancelled', id, memberId);
    const row = await this.prisma.client.serviceSession.findFirst({
      where: { id },
      select: SESSION_SELECT,
    });
    if (!row) throw this.notFound();
    return { session: toMember(row) };
  }

  /**
   * Staff book an OPEN slot for a member from the PT calendar - the same claim,
   * invoice and `pt_session_booked` trigger as {@link book}, for a member the
   * staff picked instead of the caller. The member must belong to this gym
   * (`404 MEMBER_NOT_FOUND` otherwise).
   */
  async bookFor(id: string, memberId: string): Promise<AdminServiceSession> {
    await this.assertCanManageSlot(id);
    const member = await this.prisma.client.gymMember.findFirst({
      where: { id: memberId },
      select: { id: true },
    });
    if (!member) {
      throw new NotFoundException({ message: 'Member not found', code: 'MEMBER_NOT_FOUND' });
    }
    await this.claim(id, member.id);
    return this.getAdmin(id);
  }

  /**
   * Claim an OPEN, future slot for `memberId` and tie it to their pack (a pack slot;
   * `409 PACK_REQUIRED` when none covers it) or raise its PENDING invoice (an
   * individual one) in one transaction, then fire `pt_session_booked`. Shared by the member's own
   * booking and the staff booking on a member's behalf.
   */
  private async claim(id: string, memberId: string): Promise<void> {
    const gymId = this.tenant.gymId;

    const slot = await this.prisma.client.serviceSession.findFirst({
      where: { id },
      select: {
        startsAt: true,
        status: true,
        packOnly: true,
        serviceId: true,
        service: { select: { name: true, type: true, priceMinor: true, currency: true } },
      },
    });
    if (!slot) throw this.notFound();
    if (slot.status !== ServiceSessionStatus.OPEN) {
      throw new ConflictException({
        message: 'That slot is no longer open',
        code: 'SESSION_TAKEN',
      });
    }
    if (slot.startsAt.getTime() <= Date.now()) {
      throw new ConflictException({
        message: 'That slot has already started',
        code: 'SESSION_PAST',
      });
    }

    await this.prisma.client.$transaction(async (tx) => {
      const claimed = await tx.serviceSession.updateMany({
        where: { id, status: ServiceSessionStatus.OPEN },
        data: { status: ServiceSessionStatus.BOOKED, memberId },
      });
      if (claimed.count === 0) {
        throw new ConflictException({
          message: 'That slot is no longer open',
          code: 'SESSION_TAKEN',
        });
      }
      // Paid for already: the pack's own purchase was the sale, so no invoice.
      if (slot.packOnly) {
        const creditPackId = await findPayingPack(tx, {
          memberId,
          serviceId: slot.serviceId,
          startsAt: slot.startsAt,
        });
        if (!creditPackId) {
          throw new ConflictException({
            message: 'No pack covers this session',
            code: 'PACK_REQUIRED',
          });
        }
        await tx.serviceSession.update({
          where: { id },
          data: { creditPackId },
          select: { id: true },
        });
        return;
      }
      const issued = await this.invoices.issue(tx, {
        gymId,
        memberId,
        amount: slot.service.priceMinor,
        currency: slot.service.currency,
        status: InvoiceStatus.PENDING,
        type:
          slot.service.type === 'PERSONAL_TRAINING'
            ? InvoiceType.PERSONAL_TRAINING
            : InvoiceType.SERVICE,
        description: `${slot.service.name} - ${slot.startsAt.toISOString().slice(0, 10)}`,
        dueDate: slot.startsAt,
      });
      await tx.serviceSession.update({
        where: { id },
        data: { invoiceId: issued.id },
        select: { id: true },
      });
    });

    // The slot now belongs to a member — the `pt_session_booked` automation
    // trigger (T12.5), fired best-effort after the claim commits.
    this.dispatch(AutomationTriggerType.pt_session_booked, id);
  }

  /** The calling user's membership in this gym — mirrors `MemberBookingsService`. */
  /** The caller's membership here, or null for someone who has none (a platform operator). */
  private async callerMembershipId(): Promise<string | null> {
    const userId = this.tenant.userId;
    if (!userId) return null;
    const member = await this.prisma.client.gymMember.findFirst({
      where: { userId },
      select: { id: true },
    });
    return member?.id ?? null;
  }

  private async requireCallerMembership(): Promise<string> {
    const userId = this.tenant.userId;
    if (!userId) {
      throw new ForbiddenException({
        message: 'A member session is required',
        code: 'MEMBER_SESSION_REQUIRED',
      });
    }
    const member = await this.prisma.client.gymMember.findFirst({
      where: { userId },
      select: { id: true },
    });
    if (!member) {
      throw new ForbiddenException({
        message: 'You are not a member of this gym',
        code: 'NOT_A_MEMBER',
      });
    }
    return member.id;
  }

  /**
   * The branch a new slot runs at — the same three-way resolution
   * {@link PtSessionsService} uses, and deliberately identical because the two
   * appear on one calendar and a member cannot tell them apart.
   *
   * A sent branch wins after a gym check (`422 LOCATION_INVALID` otherwise, not a
   * foreign-key 500). Otherwise a staff member rostered at exactly one branch
   * supplies the only possible answer. Otherwise `null` — never the gym's default,
   * because a slot is a plan and defaulting one books an appointment at a door
   * nobody chose.
   *
   * Frozen once written, like `staffId` beside it: reassigning the service later
   * moves neither, so a member who booked a Tuesday at the satellite still has one.
   */
  private async resolveLocation(
    requested: string | undefined,
    staffId: string,
  ): Promise<string | null> {
    if (requested !== undefined) {
      const location = await this.prisma.client.location.findFirst({
        where: { id: requested },
        select: { id: true },
      });
      if (!location) {
        throw new UnprocessableEntityException({
          message: 'Pick a branch of this gym',
          code: 'LOCATION_INVALID',
        });
      }
      return location.id;
    }
    // `take: 2` answers "is there exactly one" as well as reading them all would.
    const assignments = await this.prisma.client.locationStaff.findMany({
      where: { staffId },
      select: { locationId: true },
      take: 2,
    });
    return assignments.length === 1 ? (assignments[0]?.locationId ?? null) : null;
  }

  private notFound(): NotFoundException {
    return new NotFoundException({ message: 'Session not found', code: 'SESSION_NOT_FOUND' });
  }
}

function personName(person: PersonRecord | null): string | null {
  if (!person) return null;
  const scoped = [person.firstName, person.lastName].filter(Boolean).join(' ').trim();
  return scoped || person.user.name || 'Member';
}

function toOwnPack(row: OwnPackRecord): OwnClientPack {
  return {
    id: row.id,
    // The query matches through the service, so the pack always names one.
    serviceId: row.serviceId ?? '',
    name: row.name,
    totalCredits: row.totalCredits,
    remainingCredits: row.remainingCredits,
    freeCredits: Math.max(0, row.remainingCredits - row._count.serviceSessions),
    expiresAt: row.expiresAt?.toISOString() ?? null,
  };
}

function toPack(row: SessionRecord): ServiceSessionPack | null {
  if (!row.creditPack) return null;
  return { ...row.creditPack, expiresAt: row.creditPack.expiresAt?.toISOString() ?? null };
}

function toAdmin(row: SessionRecord): AdminServiceSession {
  return {
    id: row.id,
    serviceId: row.serviceId,
    serviceName: row.service.name,
    serviceType: row.service.type,
    serviceCoverUrl: row.service.coverUrl,
    staffId: row.staffId,
    staffName: personName(row.staff) ?? 'Staff member',
    memberId: row.memberId,
    memberName: personName(row.member),
    locationId: row.locationId,
    locationName: row.location?.name ?? null,
    startsAt: row.startsAt.toISOString(),
    endsAt: row.endsAt.toISOString(),
    durationMinutes: Math.round((row.endsAt.getTime() - row.startsAt.getTime()) / 60000),
    status: row.status,
    invoice: row.invoice,
    packOnly: row.packOnly,
    pack: toPack(row),
    confirmedByName: personName(row.confirmedBy),
    confirmedAt: row.confirmedAt?.toISOString() ?? null,
    notes: row.notes,
  };
}

function toSlot(row: SessionRecord): ServiceSlot {
  return {
    id: row.id,
    serviceId: row.serviceId,
    serviceName: row.service.name,
    serviceType: row.service.type,
    staffName: personName(row.staff) ?? 'Staff member',
    startsAt: row.startsAt.toISOString(),
    endsAt: row.endsAt.toISOString(),
    durationMinutes: Math.round((row.endsAt.getTime() - row.startsAt.getTime()) / 60000),
    priceMinor: row.service.priceMinor,
    currency: row.service.currency,
  };
}

function toMember(row: SessionRecord): MemberServiceSession {
  return {
    id: row.id,
    serviceId: row.serviceId,
    serviceName: row.service.name,
    serviceType: row.service.type,
    staffName: personName(row.staff) ?? 'Staff member',
    startsAt: row.startsAt.toISOString(),
    endsAt: row.endsAt.toISOString(),
    status: row.status,
    // A cancelled invoice asks nothing of the member, and installed apps do not know
    // the status.
    invoice:
      row.invoice && row.invoice.status !== InvoiceStatus.CANCELLED
        ? { ...row.invoice, status: row.invoice.status }
        : null,
    pack: toPack(row),
  };
}
