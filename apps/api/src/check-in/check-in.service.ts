import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { contactEmail } from '../common/directory-identity';
import { AutomationTriggerType, CheckInMethod, Prisma, Role, SubscriptionStatus } from '@fit/db';
import type {
  ActivityEvent,
  CardScanInput,
  CardScanResponse,
  CheckInRow,
  CheckInStatsQuery,
  CheckInStatsResponse,
  EligibilityStatus,
  ListTodayCheckInsQuery,
  MemberEligibility,
  RecordCheckInInput,
  RecordCheckInResponse,
  TodayCheckInsResponse,
} from '@fit/types';
import { AutomationExecutorService } from '../automation/automation-executor.service';
import { atLocation } from '../common/location-filter.util';
import { inGymSince } from './in-gym-window';
import { TenantPrismaService } from '../common/prisma/tenant-prisma.service';
import { TenantContext } from '../common/tenant/tenant.context';
import { ActivityStreamService } from '../live/activity-stream.service';
import { findDefaultLocationId } from '../locations/default-location';
import { LoyaltyPointsService } from '../loyalty/loyalty-points.service';

/**
 * The identity fields the arrivals feed / eligibility card select off a
 * `GymMember`, joined to the (cross-tenant) `User`. Kept narrow on purpose — the
 * reception endpoints only need the member's display name + email, never the PII
 * the `User` row also carries (`passwordHash`, OAuth subject ids, tokens).
 */
const MEMBER_IDENTITY_SELECT = {
  id: true,
  status: true,
  user: { select: { name: true, email: true } },
} satisfies Prisma.GymMemberSelect;

type MemberIdentity = Prisma.GymMemberGetPayload<{ select: typeof MEMBER_IDENTITY_SELECT }>;

/**
 * What every check-in read/write selects: the row, its member's identity, and the
 * ONE hop to the branch's name for {@link CheckInRow.locationName}. Declared once
 * so the create, the feed and any later reader project identically — three copies
 * of a select is how a row ends up carrying a branch on one endpoint and not the
 * other.
 */
const CHECK_IN_ROW_SELECT = {
  id: true,
  gymMemberId: true,
  method: true,
  checkedInAt: true,
  checkedOutAt: true,
  member: { select: MEMBER_IDENTITY_SELECT },
  location: { select: { name: true } },
} satisfies Prisma.CheckInSelect;

/** A queried check-in joined to its member's identity, as the feed renders it. */
type CheckInRecord = Prisma.CheckInGetPayload<{ select: typeof CHECK_IN_ROW_SELECT }>;

/**
 * Staff-console reception (check-in) management for a gym (T4.12).
 *
 * Runs on the **tenant-scoped** {@link TenantPrismaService}. `CheckIn` joined the
 * extension's `TENANT_SCOPED_MODELS` in Stage 3 of the multi-branch roadmap, so
 * `gymId` is now injected into every `where` and stamped on every create
 * automatically; the explicit `gymId` this file still passes is redundant
 * belt-and-braces rather than the load-bearing guard it used to be. The member and
 * location lookups are auto-scoped the same way, so a receptionist can only ever
 * check in — or read the standing of — their own gym's members, at their own gym's
 * branches; there is no `gymId` on the wire.
 *
 * **Two location concepts meet here and must not be conflated.** A `CheckIn`'s
 * `locationId` is the branch the member physically WALKED INTO — an event at a
 * place. `GymMember.locationId` is their home branch — a property of the person. A
 * drop-in makes the two differ, which is exactly why the arrival records its own:
 * defaulting a visit's branch off the member's home branch would invent a visit
 * that did not happen, so the fallback for an unstated branch is the gym's default
 * (see {@link CheckInService.resolveArrivalBranch}) and never the member's.
 *
 * Eligibility is derived from the member's gym-membership standing plus their most
 * recent subscription: an active membership with a live (or period-current)
 * subscription is `ACTIVE`, a frozen subscription is `FROZEN`, and anything else
 * (suspended, lapsed, canceled, or never subscribed) is `EXPIRED`. Staff may
 * record an arrival regardless of eligibility — the status only drives the card's
 * warning colour.
 */
@Injectable()
export class CheckInService {
  constructor(
    private readonly prisma: TenantPrismaService,
    private readonly tenant: TenantContext,
    private readonly activityStream: ActivityStreamService,
    private readonly loyalty: LoyaltyPointsService,
    private readonly automation: AutomationExecutorService,
  ) {}

  /**
   * Record one member's arrival (`POST /admin/check-ins`). The member id must
   * resolve to a `MEMBER`-role membership in the caller's gym (the scoped lookup
   * makes a cross-tenant id a `404`); `gymId` is stamped from the tenant context.
   * Returns the created row plus the member's eligibility at check-in time so the
   * reception UI can confirm the arrival and surface an access warning in one call.
   *
   * The arrival is stamped with the branch it happened at — the one the body named,
   * or the gym's default when it named none (see
   * {@link CheckInService.resolveArrivalBranch}). A check-in with no branch is the
   * hole Stage 3 exists to close, so the fallback is the default branch and never
   * `null`.
   */
  async recordCheckIn(
    input: RecordCheckInInput,
    internal: InternalCheckInOptions = {},
  ): Promise<RecordCheckInResponse> {
    const member = await this.requireMember(input.gymMemberId);
    // Resolved before the create so a bad branch fails without having written an
    // arrival, and so the failure names the branch rather than a foreign key.
    const locationId = await this.resolveArrivalBranch(input.locationId);

    const created = await this.prisma.client.checkIn.create({
      data: {
        gymId: this.tenant.gymId,
        gymMemberId: member.id,
        method: internal.appDoor
          ? CheckInMethod.APP_DOOR
          : internal.turnstile
            ? CheckInMethod.TURNSTILE
            : input.method === 'QR'
              ? CheckInMethod.QR
              : CheckInMethod.MANUAL,
        locationId,
        // A turnstile passage keeps the moment the gate saw it, not the moment
        // the import job got to it.
        ...(internal.checkedInAt ? { checkedInAt: internal.checkedInAt } : {}),
      },
      select: CHECK_IN_ROW_SELECT,
    });

    // Push the arrival onto the live activity stream (T8.9) so the reception board
    // and activity feed update without polling. Best-effort and fire-and-forget:
    // `publish` swallows a Redis outage internally, and the trailing `.catch` is a
    // belt-and-braces guard, so a live-stream hiccup can never fail the check-in
    // the receptionist just recorded — the client's poll catches the row up.
    void this.activityStream
      .publish(this.tenant.gymId, this.toActivityEvent(created))
      .catch(() => undefined);

    // Award loyalty points for the arrival (T12.10), same best-effort contract as
    // the live-stream publish: the service no-ops when the program is disabled and
    // swallows its own errors, so a loyalty hiccup can never fail the check-in.
    void this.loyalty
      .awardForCheckIn(this.tenant.gymId, created.gymMemberId, created.id)
      .catch(() => undefined);

    // `checkin_milestone` automation trigger (T12.5), same best-effort contract.
    void this.dispatchMilestone(created.gymMemberId).catch(() => undefined);

    return {
      checkIn: this.toRow(created),
      eligibility: await this.buildEligibility(member),
    };
  }

  /**
   * One tap of an access card on the desk's reader (`POST /admin/check-ins/card`).
   *
   * An entry is recorded at once for a member whose membership is valid now. For
   * anyone else, and for a member whose earlier entry is still open, nothing is
   * written until staff confirm: a tap is automatic, so a member turned away at the
   * desk must not be counted as a visit. An exit closes the member's open entries,
   * whichever branch they entered.
   */
  async scanCard(input: CardScanInput): Promise<CardScanResponse> {
    const gymId = this.tenant.gymId;
    const member = await this.requireScanned(input);

    const { endsAt, ...eligibility } = await this.standing(member);
    const respond = (
      result: CardScanResponse['result'],
      checkedInAt: Date | string | null,
      checkedOutAt: Date | null = null,
    ): CardScanResponse => ({
      result,
      member: {
        id: member.id,
        name: eligibility.name,
        photoUrl: member.photoUrl,
        status: eligibility.status,
        planName: eligibility.planName,
        startsAt: eligibility.startsAt,
        endsAt,
      },
      checkedInAt: checkedInAt ? new Date(checkedInAt).toISOString() : null,
      checkedOutAt: checkedOutAt?.toISOString() ?? null,
    });

    const now = new Date();
    const open = {
      gymId,
      gymMemberId: member.id,
      checkedOutAt: null,
      checkedInAt: { gte: new Date(now.getTime() - OPEN_VISIT_MS), lte: now },
    } satisfies Prisma.CheckInWhereInput;
    const visit = await this.prisma.client.checkIn.findFirst({
      where: open,
      orderBy: { checkedInAt: 'desc' },
      select: { checkedInAt: true },
    });

    if (input.direction === 'OUT') {
      if (!visit) return respond('NOT_INSIDE', null);
      await this.prisma.client.checkIn.updateMany({ where: open, data: { checkedOutAt: now } });
      return respond('LEFT', visit.checkedInAt, now);
    }

    if (!input.confirm) {
      if (eligibility.status !== 'ACTIVE') return respond('NOT_ACTIVE', null);
      if (visit) return respond('ALREADY_INSIDE', visit.checkedInAt);
    }
    const { checkIn } = await this.recordCheckIn({
      gymMemberId: member.id,
      method: 'MANUAL',
      locationId: input.locationId,
    });
    return respond('ENTERED', checkIn.checkedInAt);
  }

  /** The live member a desk scan names: by card, or by id when staff found them by name. */
  private async requireScanned({ cardNumber, gymMemberId }: CardScanInput) {
    const select = { ...MEMBER_IDENTITY_SELECT, photoUrl: true, accessCardNumber: true } as const;
    const live = { role: Role.MEMBER, deletedAt: null };
    if (cardNumber === undefined) {
      const member = await this.prisma.client.gymMember.findFirst({
        where: { ...live, id: gymMemberId ?? '' },
        select,
      });
      if (member) return member;
      throw new NotFoundException({ message: 'Member not found', code: 'MEMBER_NOT_FOUND' });
    }
    // Desk readers type the number zero-padded; cards are usually stored without.
    const bare = cardNumber.replace(/^0+(?=\d)/, '');
    const found = await this.prisma.client.gymMember.findMany({
      where: { ...live, accessCardNumber: { in: [...new Set([cardNumber, bare])] } },
      select,
    });
    const member = found.find((m) => m.accessCardNumber === cardNumber) ?? found[0];
    if (member) return member;
    throw new NotFoundException({ message: 'No member has this card', code: 'CARD_NOT_FOUND' });
  }

  /**
   * Count the member's arrivals (this one included) and dispatch
   * `checkin_milestone` with that count; the executor fires only the rules whose
   * configured visit number equals it.
   */
  private async dispatchMilestone(gymMemberId: string): Promise<void> {
    const gymId = this.tenant.gymId;
    const milestone = await this.prisma.client.checkIn.count({
      where: { gymId, gymMemberId },
    });
    await this.automation.dispatchForGym(gymId, AutomationTriggerType.checkin_milestone, {
      entityId: gymMemberId,
      entityType: 'member',
      milestone,
    });
  }

  /**
   * Today's arrivals (`GET /admin/check-ins/today`), most recent first — the live
   * reception feed. Bounded to the current calendar day in the server's zone and
   * explicitly tenant-scoped; an empty day is a normal result.
   *
   * `query.locationId` narrows the feed to the people who walked into ONE branch —
   * {@link atLocation} on the check-in's own column, plain equality, served by the
   * `(gymId, locationId, checkedInAt)` composite. Omitted, the desk sees every
   * branch's arrivals and the `(gymId, checkedInAt)` index serves it unchanged.
   */
  async listToday(query: ListTodayCheckInsQuery = {}): Promise<TodayCheckInsResponse> {
    const rows = await this.prisma.client.checkIn.findMany({
      where: {
        gymId: this.tenant.gymId,
        checkedInAt: { gte: startOfToday() },
        ...atLocation(query.locationId),
      },
      orderBy: { checkedInAt: 'desc' },
      select: CHECK_IN_ROW_SELECT,
    });
    return { checkIns: rows.map((row) => this.toRow(row)) };
  }

  /**
   * The reception KPI snapshot (`GET /admin/check-ins/stats`). All figures are
   * "today", scoped to the caller's gym: total arrivals, members on-site now
   * (distinct members who checked in within the {@link inGymSince} window and have not
   * checked out), the busiest single hour's arrival count, and no-shows (0 until an
   * expected-attendance source exists). The distinct + peak figures derive from
   * the day's arrival timestamps in one pass, so this is a single scoped query.
   *
   * `query.locationId` narrows every figure to one branch at once — because all
   * four derive from the same filtered set, `peakToday` is the busiest hour AT that
   * branch rather than the gym's peak hour counted there, and `inGymNow` counts the
   * people on THAT floor. This endpoint also backs the console's sidebar check-in
   * badge, so the branch filter is what lets the badge count one branch's arrivals.
   */
  async getStats(query: CheckInStatsQuery = {}): Promise<CheckInStatsResponse> {
    const dayStart = startOfToday();
    const since = await inGymSince(this.prisma.client, this.tenant.gymId, new Date());
    // One read covers both windows: just after midnight the last hour reaches back
    // into yesterday, so the read starts at whichever bound is earlier.
    const recent = await this.prisma.client.checkIn.findMany({
      where: {
        gymId: this.tenant.gymId,
        checkedInAt: { gte: since < dayStart ? since : dayStart },
        ...atLocation(query.locationId),
      },
      select: { gymMemberId: true, checkedInAt: true, checkedOutAt: true },
    });
    const rows = recent.filter((row) => row.checkedInAt >= dayStart);

    const inGym = new Set<string>();
    for (const row of recent) {
      if (row.checkedInAt >= since && !row.checkedOutAt) inGym.add(row.gymMemberId);
    }
    const perHour = new Map<number, number>();
    for (const row of rows) {
      const hour = row.checkedInAt.getHours();
      perHour.set(hour, (perHour.get(hour) ?? 0) + 1);
    }
    const peakToday = perHour.size === 0 ? 0 : Math.max(...perHour.values());

    return {
      checkedInToday: rows.length,
      inGymNow: inGym.size,
      peakToday,
      // No expected-attendance source yet (bookings-driven, Phase 5/6); the field
      // is on the contract so the card renders without a later change.
      noShowsToday: 0,
    };
  }

  /**
   * One member's current eligibility for the manual-lookup card
   * (`GET /admin/check-ins/eligibility`). The member id must resolve to a
   * `MEMBER`-role membership in the caller's gym (a cross-tenant id is a `404`).
   */
  async getEligibility(gymMemberId: string): Promise<MemberEligibility> {
    const member = await this.requireMember(gymMemberId);
    return this.buildEligibility(member);
  }

  /**
   * Resolve a `MEMBER`-role membership in the caller's gym or throw a
   * `404 MEMBER_NOT_FOUND`. `GymMember` is auto-scoped by the tenant extension, so
   * a cross-tenant id simply never matches — the guard for every reception action.
   */
  private async requireMember(id: string): Promise<MemberIdentity> {
    const member = await this.prisma.client.gymMember.findFirst({
      where: { id, role: Role.MEMBER },
      select: MEMBER_IDENTITY_SELECT,
    });
    if (!member) {
      throw new NotFoundException({ message: 'Member not found', code: 'MEMBER_NOT_FOUND' });
    }
    return member;
  }

  /**
   * The branch to stamp on an arrival: the one the desk named, or the gym's default
   * (`Location.isDefault`) when it named none.
   *
   * Follows `MembersService.resolveHomeBranch` rather than
   * `AdminScheduleService.requireGymLocation` — the two validate a named branch
   * identically (a `location.findFirst` through the scoped client, so another gym's
   * branch simply never matches and is rejected as unknown rather than leaking its
   * existence), but only the former also answers the question this write actually
   * has: what to store when the caller says nothing. Here that fallback matters
   * more than it does for a member, because `recordCheckInSchema.locationId` is
   * optional and today's callers omit it, so the fallback is the common path rather
   * than the edge.
   *
   * **The fallback is the gym's DEFAULT branch, never the member's home branch.**
   * A check-in records where somebody physically was; deriving that from a property
   * of the person would fabricate a visit to a site they may not have entered, and
   * would quietly make drop-ins invisible at the branch that actually served them.
   * The default branch is a stated approximation; the member's home branch would be
   * a wrong fact.
   *
   * A gym with no default branch is refused with `400 DEFAULT_LOCATION_REQUIRED`,
   * the same code the stock count uses. It used to degrade to an unattributed
   * arrival, but `CheckIn.locationId` is NOT NULL since
   * 20260915120000_class_template_check_in_location_not_null, so there is no
   * unattributed arrival left to record. Every gym is given a default by the Stage 0
   * migration, so this only happens if an operator has since cleared the flag — and
   * the desk can still check the member in by naming a branch.
   */
  private async resolveArrivalBranch(locationId: string | undefined): Promise<string> {
    if (locationId) {
      const location = await this.prisma.client.location.findFirst({
        where: { id: locationId },
        select: { id: true },
      });
      if (!location) {
        throw new NotFoundException({ message: 'Location not found', code: 'LOCATION_NOT_FOUND' });
      }
      return location.id;
    }

    const defaultLocationId = await findDefaultLocationId(this.prisma.client);
    if (!defaultLocationId) {
      throw new BadRequestException({
        code: 'DEFAULT_LOCATION_REQUIRED',
        message: 'Set a default branch, or name the branch this arrival is at.',
      });
    }
    return defaultLocationId;
  }

  /**
   * Derive a member's eligibility from their membership standing + subscriptions.
   * A suspended membership is always `EXPIRED`. A member may hold several plans at
   * once, so the best standing wins: any `TRIAL`/`ACTIVE`/`PAST_DUE` subscription
   * within its current period makes them `ACTIVE` (that plan is named, the
   * latest-ending if several); failing that, a `FROZEN` one makes them `FROZEN`;
   * then one bought for a later day makes them `UPCOMING`; otherwise (canceled,
   * expired, lapsed or absent) they are `EXPIRED`.
   */
  private async buildEligibility(member: MemberIdentity): Promise<MemberEligibility> {
    const { endsAt: _endsAt, ...eligibility } = await this.standing(member);
    return eligibility;
  }

  /** {@link buildEligibility} plus when the membership it names ends. */
  private async standing(
    member: MemberIdentity,
  ): Promise<MemberEligibility & { endsAt: string | null }> {
    const base = {
      gymMemberId: member.id,
      name: member.user.name ?? contactEmail(member.user.email),
      email: contactEmail(member.user.email),
    };

    if (member.status !== 'ACTIVE') {
      return { ...base, status: 'EXPIRED', planName: null, startsAt: null, endsAt: null };
    }

    const subscriptions = await this.prisma.client.subscription.findMany({
      where: { gymId: this.tenant.gymId, memberId: member.id },
      orderBy: { currentPeriodEnd: 'desc' },
      select: {
        status: true,
        currentPeriodStart: true,
        currentPeriodEnd: true,
        plan: { select: { name: true } },
      },
    });

    const standings = subscriptions.map((subscription) => ({
      subscription,
      status: eligibilityFromSubscription(subscription),
    }));
    const best =
      standings.find((s) => s.status === 'ACTIVE') ??
      standings.find((s) => s.status === 'FROZEN') ??
      // Latest-ending first, so the last one is the next to begin.
      standings.filter((s) => s.status === 'UPCOMING').at(-1) ??
      standings[0];

    if (!best) {
      return { ...base, status: 'EXPIRED', planName: null, startsAt: null, endsAt: null };
    }

    return {
      ...base,
      status: best.status,
      planName: best.subscription.plan?.name ?? null,
      startsAt:
        best.status === 'UPCOMING' ? best.subscription.currentPeriodStart.toISOString() : null,
      endsAt: best.subscription.currentPeriodEnd.toISOString(),
    };
  }

  /**
   * Project a just-recorded check-in onto the unified {@link ActivityEvent} the
   * live stream (T8.9) broadcasts. Kept byte-identical to the `checkin` projection
   * the paginated `GET /admin/activity` feed emits — same composite `checkin:<id>`
   * id, title, and `QR scan` / `Front desk` detail — so a live row and a later
   * polled row of the same arrival are indistinguishable to the client.
   */
  private toActivityEvent(row: CheckInRecord): ActivityEvent {
    return {
      id: `checkin:${row.id}`,
      type: 'checkin',
      title: 'Checked in',
      detail: methodDetail(row.method),
      memberId: row.gymMemberId,
      memberName: row.member.user.name ?? row.member.user.email,
      amount: null,
      currency: null,
      at: row.checkedInAt.toISOString(),
    };
  }

  /** Project a queried check-in onto the denormalised wire {@link CheckInRow}. */
  private toRow(row: CheckInRecord): CheckInRow {
    return {
      id: row.id,
      gymMemberId: row.gymMemberId,
      name: row.member.user.name ?? row.member.user.email,
      // No member-avatar source yet; the field is on the contract for a later API.
      photoUrl: null,
      method: row.method,
      // The branch walked into, not the member's home branch — `null` only for an
      // arrival whose branch was later deleted (`onDelete: SetNull` keeps the
      // footfall history), which the feed renders as a dash.
      locationName: row.location?.name ?? null,
      checkedInAt: row.checkedInAt.toISOString(),
      checkedOutAt: row.checkedOutAt?.toISOString() ?? null,
    };
  }
}

/**
 * How far back an entry with no exit still counts as the visit a card tap belongs
 * to. Long enough for any stay, short enough that last night's forgotten exit does
 * not hold up this morning's entry.
 */
const OPEN_VISIT_MS = 12 * 60 * 60 * 1000;

/**
 * Server-side options no client can send. `turnstile` is set only by the ZKTeco
 * event import, which also passes the passage time; the desk's body never
 * carries either.
 */
export interface InternalCheckInOptions {
  appDoor?: boolean;
  turnstile?: boolean;
  checkedInAt?: Date;
}

/** The activity feed's one-line "how", shared with `ActivityService`'s projection. */
export function methodDetail(method: CheckInMethod): string {
  if (method === CheckInMethod.APP_DOOR) return 'Mobile app';
  if (method === CheckInMethod.QR) return 'QR scan';
  if (method === CheckInMethod.TURNSTILE) return 'Turnstile';
  return 'Front desk';
}

/** Start of the current calendar day in the server's zone — the "today" bound. */
function startOfToday(): Date {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate());
}

/**
 * Map a subscription's status (+ period end) onto a member's access standing. A
 * live `TRIAL`/`ACTIVE`/`PAST_DUE` subscription still within its current period is
 * `ACTIVE` (a free trial grants full access during its introductory window); a
 * `FROZEN` one is `FROZEN`; anything canceled, expired, or lapsed past its period
 * end is `EXPIRED`. One bought for a later day is `UPCOMING` until that day comes.
 */
function eligibilityFromSubscription({
  status,
  currentPeriodStart,
  currentPeriodEnd,
}: {
  status: SubscriptionStatus;
  currentPeriodStart: Date;
  currentPeriodEnd: Date;
}): EligibilityStatus {
  if (status === SubscriptionStatus.FROZEN) {
    return 'FROZEN';
  }
  const live =
    status === SubscriptionStatus.TRIAL ||
    status === SubscriptionStatus.ACTIVE ||
    status === SubscriptionStatus.PAST_DUE;
  const now = Date.now();
  if (live && currentPeriodEnd.getTime() >= now) {
    return currentPeriodStart.getTime() <= now ? 'ACTIVE' : 'UPCOMING';
  }
  return 'EXPIRED';
}
