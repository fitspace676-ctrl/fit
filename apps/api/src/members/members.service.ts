import {
  activeMemberWhere,
  liveSubscriptionWhere,
  membershipPlanMix,
  nothingBoughtNextWhere,
} from '../common/live-membership.util';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  Inject,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { contactEmail, isPlaceholderEmail, placeholderEmail } from '../common/directory-identity';
import { randomUUID } from 'node:crypto';
import {
  AutomationTriggerType,
  DEFAULT_FREEZE_DAYS_PER_PERIOD,
  Gender,
  GymMemberStatus,
  InvoiceStatus,
  MemberKind as MemberKindEnum,
  PaymentStatus,
  Prisma,
  Role,
  SubscriptionPlanStatus,
  addInterval,
  SubscriptionStatus,
} from '@fit/db';
import type {
  BulkExportMembersInput,
  BulkExportMembersResponse,
  CreateMemberInput,
  CreateMemberNoteInput,
  CreateMemberResponse,
  CreateMemberTaskInput,
  GetMemberResponse,
  ListMemberMessagesQuery,
  ListMemberMessagesResponse,
  ListMembersQuery,
  MemberListFocus,
  ListMembersResponse,
  MemberAccessLogEntry,
  MemberActivity,
  MemberAttendanceWeek,
  MemberBillingState,
  MemberKind,
  MemberStanding,
  MemberCurrentPlan,
  MemberDetail,
  MemberEmailHolder,
  MemberNoteEntry,
  MemberPlan,
  MemberPlanMix,
  MemberPurchase,
  MemberRow,
  MemberTabCounts,
  MemberTaskEntry,
  SendMemberEmailInput,
  SendMemberEmailResponse,
  SendMemberSmsInput,
  SendMemberSmsResponse,
  SetMemberStatusResponse,
  UpdateMemberInput,
  UpdateMemberTaskInput,
  UpdateMemberResponse,
} from '@fit/types';
import {
  gymSettingsStoredSchema,
  updateMemberSchema,
  interpolateMergeFields,
  requiredIntakeFields,
  resolveMemberKind,
} from '@fit/types';
import { staffRoleSchema, type StaffRole } from '@fit/types';
import type { ExportMembersQuery, GymLanguage, MemberIntakeField } from '@fit/types';
import { buildMembersWorkbook, type MemberExportLang } from './members-export';
import { AutomationExecutorService } from '../automation/automation-executor.service';
import { atLocation } from '../common/location-filter.util';
import { isPayableByHand } from '../billing/invoice-payable';
import { TenantPrismaService } from '../common/prisma/tenant-prisma.service';
import { TenantContext } from '../common/tenant/tenant.context';
import { GymMemberIntakeService } from '../gyms/gym-member-intake.service';
import { GymLocaleService } from '../gyms/gym-locale.service';
import { addZonedDays, zonedDayStart, zonedParts } from '../reports/zoned-time.util';
import { findDefaultLocationId } from '../locations/default-location';
import { LoyaltyPointsService } from '../loyalty/loyalty-points.service';
import { env } from '../config/env';
import { RedisService } from '../redis/redis.service';
import { SmsService } from '../sms/sms.service';
import { buildPasswordResetUrl } from '../auth/email.service';
import { memberRealm } from '../auth/account-realm';
import { buildMemberWelcomeEmail } from '../mail/member-welcome';
import { emailFrom, MailerService } from '../mail/mailer.service';
import { renderBrandedEmail, escapeHtml, renderEmailParagraphs } from '../mail/branded-email';
import { resolveEmailLocale } from '../mail/email-locale';
import { emailStrings } from '../mail/email-strings';
import {
  currentFirst,
  heldCounts,
  runsUntil,
  isUpcoming,
  runningSubscriptionWhere,
} from '../subscriptions/subscription-periods';
import { buildMemberMergeValues } from './member-merge-values';
import { assertMemberPhoto } from './member-photo.service';
import {
  personalIdPasswordAfterEdit,
  startingPassword,
  startingPasswordHash,
  type StartingPasswordProblem,
} from './phone-passwords';

/** A subscription is "live" (occupies the member's slot) in these states — including
 *  TRIAL, a free trial that still holds the slot before it converts (T5.6). */
const LIVE_SUBSCRIPTION_STATUSES = [
  SubscriptionStatus.TRIAL,
  SubscriptionStatus.ACTIVE,
  SubscriptionStatus.PAST_DUE,
  SubscriptionStatus.FROZEN,
] as const;

/** The plan-mix / plan-dot swatch palette, shared with the dashboard's plan mix. */
const PLAN_COLORS = ['#7C3AED', '#EC4899', '#2563EB', '#0EA5E9', '#10B981', '#F59E0B'];

const DAY_MS = 24 * 60 * 60 * 1000;
/** How many trailing weeks the detail's attendance chart spans. */
const ATTENDANCE_WEEKS = 8;
/** How many rows each recent-activity source contributes before the merge/cap. */
const ACTIVITY_SOURCE_LIMIT = 8;
/** How many merged activity rows the detail timeline surfaces. */
const ACTIVITY_LIMIT = 12;

/**
 * The live subscription the roster/detail joins onto a member for their plan,
 * next-billing and current-plan panels. A member may hold several, also ones
 * bought for a later day: {@link currentFirst} decides which one speaks for them.
 */
const LIVE_SUBSCRIPTION_SELECT = {
  id: true,
  planId: true,
  status: true,
  priceAmount: true,
  currency: true,
  interval: true,
  intervalCount: true,
  currentPeriodStart: true,
  currentPeriodEnd: true,
  canceledAt: true,
  frozenUntil: true,
  freezeDaysUsed: true,
  plan: { select: { name: true, freezeDaysPerPeriod: true } },
} satisfies Prisma.SubscriptionSelect;

/**
 * What ends an account's old way in when its sign-in address changes: every
 * access token (`tokenVersion`) and the Google / Apple identity tied to it.
 */
const SIGNED_OUT_USER = {
  googleId: null,
  appleId: null,
  tokenVersion: { increment: 1 },
} satisfies Prisma.UserUpdateInput;

/**
 * Shape the roster/detail queries select off `GymMember`, joined to the
 * (cross-tenant) `User` for the member's identity plus the member's live
 * `Subscription` (for the plan + next-billing cells) and the latest `CheckIn`
 * (for `lastVisitAt`). Kept narrow on purpose — the member endpoints must never
 * leak PII the table doesn't need (`passwordHash`, OAuth subject ids, tokens),
 * so only `name` / `email` / `phone` are pulled from `User`.
 */
function memberUserSelect(gymId: string) {
  return {
    name: true,
    email: true,
    phone: true,
    credentials: { where: { gymId }, select: { name: true, phone: true }, take: 1 },
  } satisfies Prisma.UserSelect;
}

function memberDisplayFields(row: {
  user: {
    name: string | null;
    phone: string | null;
    credentials?: { name: string | null; phone: string | null }[];
  };
}) {
  const credential = row.user.credentials?.[0];
  return {
    name: credential?.name ?? row.user.name,
    phone: credential?.phone ?? row.user.phone,
  };
}

const MEMBER_SELECT = (gymId: string) =>
  ({
    photoUrl: true,
    id: true,
    status: true,
    joinedAt: true,
    deletedAt: true,
    dateOfBirth: true,
    startDate: true,
    personalId: true,
    gender: true,
    address: true,
    emergencyContactName: true,
    emergencyContactPhone: true,
    medicalNotes: true,
    user: { select: memberUserSelect(gymId) },
    kindOverride: true,
    subscriptions: {
      where: { status: { in: [...LIVE_SUBSCRIPTION_STATUSES] } },
      orderBy: { currentPeriodEnd: 'desc' },
      select: LIVE_SUBSCRIPTION_SELECT,
    },
    // Every subscription this person has ever held, live or not. One number is all
    // the derivation needs, and it is what separates a lapsed member from someone
    // who only ever dropped in — counted here rather than fetched, so the roster
    // does not grow a second query per page.
    _count: { select: { subscriptions: true } },
    checkIns: {
      orderBy: { checkedInAt: 'desc' },
      take: 1,
      select: { checkedInAt: true },
    },
    // Unsettled invoices — summed into the roster's "owes" badge.
    invoices: {
      where: { status: InvoiceStatus.PENDING },
      select: { amount: true, currency: true },
    },
    // The member's home branch, for the roster's LOCATION cell. A one-hop relation
    // select on the page query — Prisma resolves it inside the same `findMany`, so
    // it costs no extra round trip and is not an N+1. Only the name: the roster
    // prints it and nothing more, and selecting the whole `Location` would drag its
    // address, hours and settings JSON across for one string.
    location: { select: { name: true } },
  }) satisfies Prisma.GymMemberSelect;

/** Members read per query while building an export. */
const MEMBER_EXPORT_BATCH = 500;
/** The most rows one export will write. */
const MEMBER_EXPORT_MAX_ROWS = 20_000;

type MemberRecord = Prisma.GymMemberGetPayload<{ select: ReturnType<typeof MEMBER_SELECT> }>;
type LiveSubscription = MemberRecord['subscriptions'][number];

/**
 * Staff-console member management for a gym (read + write, T4.2 + T4.3), reskinned
 * to the Planflow "formacore" reference.
 *
 * Runs on the **tenant-scoped** {@link TenantPrismaService}: every query is
 * auto-constrained to (and, on create, stamped with) the caller's gym by the
 * Prisma tenant extension, so a staff member can only ever read or mutate their
 * own gym's members — there is no `gymId` to pass or to forget. The roster is the
 * gym's `MEMBER`-role memberships (staff are managed separately in T4.7),
 * paginated server-side. A member is the gym's member ACCOUNT (a `User` in the
 * gym's member realm, see `auth/account-realm`), so create makes one; staff of the
 * gym and other gyms' accounts are never linked.
 *
 * Every "formacore" figure is a REAL tenant-scoped query: each row's `plan` +
 * `nextBilling` come from the member's live `Subscription`, `lastVisitAt` from the
 * latest `CheckIn`; the gym-wide `planMix` / tab `counts` are aggregates; the
 * detail adds `lifetimeValue` (SUM captured `Payment`), `totalVisits` (`CheckIn`
 * count), `currentPlan` (live subscription + days-remaining), `recentActivity`
 * (merged recent check-ins / bookings / payments), and `attendance8w` (per-week
 * check-ins). The detail also carries the member's `purchases` (POS `Order`s),
 * `accessLog` (`CheckIn`s), the profile extras (DOB / gender / address /
 * emergency contact / medical notes), and the member's staff `notes`
 * (`MemberNote`) and follow-up `tasks` (`MemberTask`). Every figure is a REAL
 * tenant-scoped query — never fabricated.
 */

/**
 * The `where` fragment that selects one {@link MemberKind}, mirroring
 * `resolveMemberKind` in SQL.
 *
 * The two must agree: a row the derivation calls a guest has to be a row this
 * clause matches, or a tab would show a count its own list cannot reproduce.
 * Each kind is therefore "pinned to it, OR unpinned and deriving to it", in the
 * same precedence the function uses — the override first, then suspension, then
 * whether a subscription is live, then whether one ever was.
 */
function memberKindWhere(kind: MemberStanding, now = new Date()): Prisma.GymMemberWhereInput {
  // "In force" is the dashboard's active rule (`activeMemberWhere`): an ACTIVE
  // account with a TRIAL / ACTIVE / PAST_DUE membership whose period contains now.
  const inForce: Prisma.GymMemberWhereInput = {
    status: GymMemberStatus.ACTIVE,
    subscriptions: { some: liveSubscriptionWhere(now) },
  };
  const holdsFrozen: Prisma.GymMemberWhereInput = {
    subscriptions: { some: { status: SubscriptionStatus.FROZEN } },
  };

  if (kind === 'MEMBER') {
    return {
      OR: [{ kindOverride: MemberKindEnum.MEMBER }, { kindOverride: null, ...inForce }],
    };
  }

  // Derived only: a frozen membership, nothing in force, not suspended, not pinned.
  if (kind === 'FROZEN') {
    return {
      kindOverride: null,
      status: { not: GymMemberStatus.SUSPENDED },
      ...holdsFrozen,
      NOT: inForce,
    };
  }

  if (kind === 'GUEST') {
    return {
      OR: [
        { kindOverride: MemberKindEnum.GUEST },
        {
          kindOverride: null,
          status: { not: GymMemberStatus.SUSPENDED },
          subscriptions: { none: {} },
        },
      ],
    };
  }

  // Lapsed: suspended outright, or holding subscriptions of which none is in force
  // and none is frozen.
  return {
    OR: [
      { kindOverride: MemberKindEnum.INACTIVE },
      { kindOverride: null, status: GymMemberStatus.SUSPENDED },
      {
        kindOverride: null,
        subscriptions: { some: {} },
        AND: [{ NOT: inForce }, { NOT: holdsFrozen }],
      },
    ],
  };
}

/** When the roster's dated filters are read, and on whose calendar. */
interface RosterClock {
  now: Date;
  zone: string;
}

/**
 * The roster rule behind each dashboard figure (`DashboardService.secondaryKpis`),
 * so a figure and the list it opens name the same people.
 */
function focusWhere(
  focus: MemberListFocus,
  { now, zone }: RosterClock,
): Prisma.GymMemberWhereInput {
  const live = { in: [...LIVE_SUBSCRIPTION_STATUSES] };
  switch (focus) {
    case 'active':
      return activeMemberWhere(now);
    case 'pastDue':
      return { subscriptions: { some: { status: SubscriptionStatus.PAST_DUE } } };
    case 'expiring':
      return {
        subscriptions: {
          some: {
            status: live,
            currentPeriodStart: { lte: now },
            currentPeriodEnd: { gte: now, lte: new Date(now.getTime() + 7 * 86_400_000) },
            ...nothingBoughtNextWhere(now),
          },
        },
      };
    case 'renewals': {
      const { year, month } = zonedParts(now, zone);
      const monthStart = `${year}-${String(month).padStart(2, '0')}-01`;
      const next =
        month === 12 ? `${year + 1}-01-01` : `${year}-${String(month + 1).padStart(2, '0')}-01`;
      return {
        subscriptions: {
          some: {
            status: live,
            currentPeriodEnd: {
              gte: zonedDayStart(monthStart, zone),
              lt: zonedDayStart(next, zone),
            },
            ...nothingBoughtNextWhere(now),
          },
        },
      };
    }
  }
}

@Injectable()
export class MembersService {
  private readonly logger = new Logger(MembersService.name);
  @Inject(RedisService) private readonly redis!: RedisService;
  @Inject(SmsService) private readonly sms!: SmsService;
  @Inject(GymLocaleService) private readonly locales!: GymLocaleService;

  constructor(
    private readonly prisma: TenantPrismaService,
    private readonly tenant: TenantContext,
    private readonly automation: AutomationExecutorService,
    private readonly loyalty: LoyaltyPointsService,
    private readonly mailer: MailerService,
    private readonly intake: GymMemberIntakeService,
  ) {}

  /**
   * One page of the gym's members, filtered + sorted server-side, plus the
   * gym-wide `planMix` + tab `counts` the "formacore" header renders. `total` is
   * the filtered count (so the pager is accurate), and the page is bounded by
   * `skip`/`take` — the full roster is never loaded into memory. An empty page is
   * a normal result. All aggregations run concurrently.
   */
  async listMembers(query: ListMembersQuery): Promise<ListMembersResponse> {
    const where = this.buildWhere(query, await this.listClock(query));
    const skip = (query.page - 1) * query.limit;

    const [rows, total, planMix, counts] = await Promise.all([
      this.prisma.client.gymMember.findMany({
        where,
        select: MEMBER_SELECT(this.tenant.gymId),
        orderBy: this.buildOrderBy(query),
        skip,
        take: query.limit,
      }),
      this.prisma.client.gymMember.count({ where }),
      this.planMix(query.locationId),
      this.tabCounts(query.locationId),
    ]);

    return {
      data: rows.map((row) => this.toRow(row)),
      total,
      page: query.page,
      limit: query.limit,
      planMix,
      counts,
    };
  }

  /**
   * One member's detail for the tabbed detail page. A missing id — or one
   * belonging to another tenant (the scoped `where` already constrains `gymId`,
   * so a cross-tenant id simply never matches) — is a `404`. Assembles the
   * "formacore" KPIs / timeline / attendance from real tenant-scoped queries.
   */
  async getMember(id: string): Promise<GetMemberResponse> {
    const row = await this.prisma.client.gymMember.findFirst({
      where: { id, role: Role.MEMBER },
      select: MEMBER_SELECT(this.tenant.gymId),
    });
    if (!row) {
      throw new NotFoundException({ message: 'Member not found', code: 'MEMBER_NOT_FOUND' });
    }

    return this.buildDetail(row);
  }

  /**
   * Create a member (T4.3). The member is the gym's own member account for the
   * email (a `User` in the gym's member realm). An address that is on this gym's
   * staff, or known at another gym, gets a separate member account and those
   * accounts stay untouched. An address a live member of this gym holds is a
   * `409 MEMBER_EXISTS` naming them; one held by a deleted member is free, and is
   * taken off the old account. Wrapped in a transaction so a failed membership insert
   * never leaves an orphan user behind. Returns the new member's detail (`201`).
   *
   * The whole flow runs on the tenant-scoped client: `gymMember` reads/writes are
   * auto-constrained to (and stamped with) the caller's gym, so there is no
   * `gymId` to pass — the duplicate check and the insert are both this-gym-only by
   * construction.
   */
  async createMember(input: CreateMemberInput): Promise<CreateMemberResponse> {
    const { name, email, phone, status, planId, startDate, locationId } = input;
    if (email && isPlaceholderEmail(email)) {
      throw new BadRequestException({
        message: 'A valid email is required',
        code: 'INVALID_EMAIL',
      });
    }

    await this.assertIntakeSatisfied(input);
    assertMemberPhoto(this.tenant.gymId, input.photoUrl);

    // Resolved before the transaction so a bad branch fails fast, without having
    // opened one — and so the fallback lookup is not repeated per retry.
    const homeLocationId = await this.resolveHomeBranch(locationId);
    // Where the gym opted in (Settings → Membership), a member staff add signs in
    // with their phone number and personal id until they choose a password.
    const passwordHash = (await this.personalIdPasswordEnabled())
      ? await startingPasswordHash(this.prisma.client, this.tenant.gymId, phone, input.personalId)
      : null;

    const created = await this.prisma.client.$transaction(async (tx) => {
      const realm = memberRealm(this.tenant.gymId);
      // Without an email the account gets a reserved, never-deliverable address:
      // the member signs in by phone until staff add a real one.
      const existing = email
        ? await tx.user.findUnique({
            where: { email_realm: { email, realm } },
            select: { id: true },
          })
        : null;

      if (existing) {
        const holder = await this.emailHolder(tx, existing.id);
        if (holder) {
          throw new ConflictException({
            message: 'This person is already a member of your gym',
            code: 'MEMBER_EXISTS',
            data: holder,
          });
        }
        await this.releaseEmail(tx, existing.id);
      }

      const { id: userId } = await tx.user.create({
        data: { name, email: email ?? placeholderEmail(), phone, realm },
        select: { id: true },
      });

      // `gymId` is read from the request's tenant context. The tenant extension
      // also stamps it on create, so this is belt-and-braces — and it satisfies
      // the create input's static type (which always requires `gymId`).
      const member = await tx.gymMember.create({
        data: {
          userId,
          gymId: this.tenant.gymId,
          role: Role.MEMBER,
          status,
          photoUrl: input.photoUrl,
          locationId: homeLocationId,
          ...this.profileWriteData(input),
        },
        select: { id: true },
      });

      await tx.gymCredential.upsert({
        where: { userId_gymId: { userId, gymId: this.tenant.gymId } },
        create: {
          userId,
          gymId: this.tenant.gymId,
          passwordHash,
          name,
          phone: phone ?? null,
          // Staff vouch for the member; without it the phone sign-in is refused.
          ...(passwordHash ? { emailVerifiedAt: new Date() } : {}),
        },
        update: {},
      });

      // Optional plan enrolment (parity with the reference Add-Member form): a
      // staff-recorded ACTIVE subscription snapshotting the catalogue plan's
      // price/interval, no payment taken. A brand-new member holds no live
      // subscription, so the partial-unique "one live sub per member" is safe.
      if (planId) {
        const plan = await tx.subscriptionPlan.findFirst({
          where: { id: planId },
          select: {
            id: true,
            priceAmount: true,
            currency: true,
            interval: true,
            intervalCount: true,
            oneTime: true,
            status: true,
          },
        });
        if (!plan) {
          throw new BadRequestException({
            message: 'Selected membership plan was not found',
            code: 'PLAN_NOT_FOUND',
          });
        }
        if (plan.status !== SubscriptionPlanStatus.ACTIVE) {
          throw new BadRequestException({
            message: 'Selected membership plan is not active',
            code: 'PLAN_INACTIVE',
          });
        }
        const start = startDate ? new Date(startDate) : new Date();
        await tx.subscription.create({
          data: {
            gymId: this.tenant.gymId,
            planId: plan.id,
            memberId: member.id,
            status: SubscriptionStatus.ACTIVE,
            priceAmount: plan.priceAmount,
            currency: plan.currency,
            interval: plan.interval,
            intervalCount: plan.intervalCount,
            cancelAtPeriodEnd: plan.oneTime,
            currentPeriodStart: start,
            currentPeriodEnd: addInterval(start, plan.interval, plan.intervalCount),
          },
        });
      }

      return { ...member, userId };
    });

    // Account creation is durable even when the welcome message fails; there is
    // none to send without an email.
    if (email) {
      try {
        const gym = await this.prisma.client.gym.findUnique({
          where: { id: this.tenant.gymId },
          select: { name: true, slug: true, settings: true },
        });
        const locale = resolveEmailLocale(
          gymSettingsStoredSchema.parse(gym?.settings ?? {}).locale.language,
        );
        const token = randomUUID();
        // Same tenant-bound, single-use subject consumed by AuthService.resetPassword.
        await this.redis.client.set(
          `password-reset:${token}`,
          JSON.stringify({ userId: created.userId, gymId: this.tenant.gymId, email }),
          'EX',
          env.PASSWORD_RESET_TTL,
        );
        const gymName = gym?.name ?? 'FormaCore';
        const result = await this.mailer.send({
          to: email,
          from: emailFrom(gymName),
          ...buildMemberWelcomeEmail(buildPasswordResetUrl(token, gym?.slug), gymName, locale),
          // The mail carries a set-your-password link.
          log: {
            gymId: this.tenant.gymId,
            userId: created.userId,
            kind: 'ACCOUNT',
            secret: true,
          },
        });
        if (!result.sent)
          this.logger.warn(
            `Welcome email to ${email} was not sent: email delivery is not configured`,
          );
      } catch (error) {
        this.logger.error(
          `Welcome email to ${email} failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }

    // Fire the `member_joined` automation trigger (T12.5) — best-effort and
    // out-of-band: automation must never block or fail member creation, so the
    // dispatch is not awaited and its (already-swallowed) errors are ignored.
    void this.automation.dispatchForGym(this.tenant.gymId, AutomationTriggerType.member_joined, {
      entityId: created.id,
      entityType: 'member',
    });

    // Award the loyalty signup bonus (T12.10) — same best-effort, fire-and-forget
    // contract as the automation dispatch: it no-ops when the program is disabled
    // and never blocks or fails member creation.
    void this.loyalty.awardSignupBonus(this.tenant.gymId, created.id).catch(() => undefined);

    // Re-read through the full detail path so a brand-new member's response
    // carries every "formacore" field (empty history, zero KPIs) consistently.
    return this.getMember(created.id);
  }

  /**
   * Hold a create to the intake fields the gym configured in Settings → Membership:
   * a toggle that is on means the field is asked for *and* required, so a create
   * that leaves one blank is a `400 MEMBER_INTAKE_REQUIRED` naming what is missing.
   *
   * Checked here rather than in `createMemberSchema` because the answer depends on
   * the tenant's stored settings, which a static DTO cannot reach — and checked at
   * all because the console rendering a required input is not enforcement. A stale
   * browser tab opened before the setting changed, the POS till, and anything
   * hitting `POST /members` directly all reach this line.
   *
   * `surname` is skipped: the console joins it onto `name` before sending, so there
   * is no separate value here to find missing. `emergencyContact` is one toggle over
   * two columns and demands both — a next of kin with no number is not a next of kin.
   */
  private async assertIntakeSatisfied(input: CreateMemberInput): Promise<void> {
    const intake = await this.intake.get();

    const filled = (value: string | null | undefined): boolean => Boolean(value?.trim());
    // Exhaustive over `MemberIntakeField` on purpose: adding a toggle to the schema
    // without answering for it here becomes a compile error rather than a setting
    // the console renders as mandatory and the API quietly never checks.
    const present: Record<MemberIntakeField, boolean> = {
      name: filled(input.name),
      // Always satisfied: the console folds it into `name` before sending, so
      // treating it as missing here would reject every create.
      surname: true,
      email: filled(input.email),
      phone: filled(input.phone),
      gender: Boolean(input.gender),
      dateOfBirth: filled(input.dateOfBirth),
      startDate: filled(input.startDate),
      personalId: filled(input.personalId),
      address: filled(input.address),
      emergencyContact: filled(input.emergencyContactName) && filled(input.emergencyContactPhone),
      medicalNotes: filled(input.medicalNotes),
      // Never required (`requiredIntakeFields` exempts both), so the value is moot.
      membershipPlan: true,
      paymentMethod: true,
    };

    const missing = requiredIntakeFields(intake).filter((field) => !present[field]);
    if (missing.length > 0) {
      throw new BadRequestException({
        message: `Your gym’s member form requires: ${missing.join(', ')}`,
        code: 'MEMBER_INTAKE_REQUIRED',
        fields: missing,
      });
    }
  }

  /**
   * The `GymMember` profile columns to write from a create/update body. A field
   * that is **absent** (`undefined`) is omitted (left untouched); an **empty**
   * field arrives as `null` from the schema and clears the column. `dateOfBirth`
   * and `startDate` are coerced from their ISO strings to `Date`s — both are
   * calendar days, so a bare `YYYY-MM-DD` lands at UTC midnight and reads back as
   * the same day whatever zone the server runs in.
   */
  private profileWriteData(input: CreateMemberInput | UpdateMemberInput): {
    dateOfBirth?: Date | null;
    startDate?: Date | null;
    personalId?: string | null;
    gender?: Gender | null;
    address?: string | null;
    emergencyContactName?: string | null;
    emergencyContactPhone?: string | null;
    medicalNotes?: string | null;
  } {
    const data: ReturnType<MembersService['profileWriteData']> = {};
    if (input.dateOfBirth !== undefined) {
      data.dateOfBirth = input.dateOfBirth ? new Date(input.dateOfBirth) : null;
    }
    if (input.startDate !== undefined) {
      data.startDate = input.startDate ? new Date(input.startDate) : null;
    }
    if (input.personalId !== undefined) data.personalId = input.personalId;
    if (input.gender !== undefined) data.gender = input.gender;
    if (input.address !== undefined) data.address = input.address;
    if (input.emergencyContactName !== undefined) {
      data.emergencyContactName = input.emergencyContactName;
    }
    if (input.emergencyContactPhone !== undefined) {
      data.emergencyContactPhone = input.emergencyContactPhone;
    }
    if (input.medicalNotes !== undefined) data.medicalNotes = input.medicalNotes;
    return data;
  }

  /**
   * Edit a live member in this gym. A placeholder identity can receive its first
   * email, which staff may change or take off the member.
   */
  async updateMember(id: string, input: UpdateMemberInput): Promise<UpdateMemberResponse> {
    const parsedEmail = updateMemberSchema.shape.email.safeParse(input.email);
    if (!parsedEmail.success || (parsedEmail.data && isPlaceholderEmail(parsedEmail.data))) {
      throw new BadRequestException({
        message: 'A valid email is required',
        code: 'INVALID_EMAIL',
      });
    }
    const email = parsedEmail.data;
    if (input.locationId) await this.resolveHomeBranch(input.locationId);
    const gymId = this.tenant.gymId;
    // Hashed before the transaction: argon2 is slow, and the write below only
    // lands if the password is still the one read here.
    const password = await this.personalIdPasswordChange(id, input);
    try {
      await this.prisma.client.$transaction(async (tx) => {
        const member = await tx.gymMember.findFirst({
          where: { id, gymId, role: Role.MEMBER, deletedAt: null },
          select: { id: true, userId: true, user: { select: { email: true } } },
        });
        if (!member) {
          throw new NotFoundException({ message: 'Member not found', code: 'MEMBER_NOT_FOUND' });
        }
        const current = member.user.email;
        const held = isPlaceholderEmail(current) ? null : current;
        if (email !== undefined && email !== held) {
          const realm = memberRealm(gymId);
          if (email) {
            const clash = await tx.user.findUnique({
              where: { email_realm: { email, realm } },
              select: { id: true },
            });
            if (clash) {
              const holder = await this.emailHolder(tx, clash.id);
              if (holder) {
                throw new ConflictException({
                  message: 'Email is already in use',
                  code: 'EMAIL_IN_USE',
                  data: holder,
                });
              }
              await this.releaseEmail(tx, clash.id);
            }
          }
          if (email) {
            // Compare-and-set, so of two concurrent edits only one wins. The unique
            // constraint also guards concurrent claims.
            const changed = await tx.user.updateMany({
              where: { id: member.userId, realm, email: current },
              data: {
                email,
                emailVerifiedAt: new Date(),
                ...(held ? SIGNED_OUT_USER : {}),
              },
            });
            if (changed.count !== 1) {
              throw new ConflictException({
                message: 'The email was just changed by someone else',
                code: 'EMAIL_CHANGED',
              });
            }
            if (held) await this.endSessions(tx, member.userId);
          } else {
            await this.releaseEmail(tx, member.userId);
          }
          await tx.auditLog.create({
            data: {
              gymId,
              actorId: this.tenant.userId!,
              action: !held
                ? 'member.email_added'
                : email
                  ? 'member.email_changed'
                  : 'member.email_removed',
              targetId: id,
              metadata: { userId: member.userId, from: held, to: email },
            },
          });
        }
        if (input.name !== undefined || input.phone !== undefined || email) {
          const data = {
            name: input.name,
            phone: input.phone,
            // Staff vouch for the address: the member signs in with it at once,
            // with the password they already have.
            ...(email && email !== held ? { emailVerifiedAt: new Date() } : {}),
          };
          await tx.gymCredential.upsert({
            where: { userId_gymId: { userId: member.userId, gymId } },
            create: { userId: member.userId, gymId, passwordHash: null, ...data },
            update: data,
          });
        }
        const profile = {
          ...this.profileWriteData(input),
          ...(input.locationId ? { locationId: input.locationId } : {}),
        };
        if (Object.keys(profile).length > 0) {
          await tx.gymMember.update({ where: { id }, data: profile });
        }
        if (password) {
          const changed = await tx.gymCredential.updateMany({
            where: { userId: password.userId, gymId, passwordHash: password.from },
            // Staff vouch for the member, as when they add one with the setting on.
            data: {
              passwordHash: password.hash,
              ...(password.from ? {} : { emailVerifiedAt: new Date() }),
            },
          });
          if (changed.count === 0 && !password.from) {
            const exists = await tx.gymCredential.findUnique({
              where: { userId_gymId: { userId: password.userId, gymId } },
              select: { id: true },
            });
            if (!exists) {
              await tx.gymCredential.create({
                data: {
                  userId: password.userId,
                  gymId,
                  passwordHash: password.hash,
                  emailVerifiedAt: new Date(),
                },
              });
            }
          }
        }
      });
    } catch (error) {
      if (
        email !== undefined &&
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new ConflictException({ message: 'Email is already in use', code: 'EMAIL_IN_USE' });
      }
      throw error;
    }
    return this.getMember(id);
  }

  /**
   * Staff reset the member's password to their personal id, so they sign in with
   * their phone number and that id (a password they chose is replaced). Only where
   * the gym signs members in that way (Settings → Membership). Every session of
   * the member ends.
   */
  async resetPasswordToPersonalId(id: string): Promise<{ ok: true }> {
    if (!(await this.personalIdPasswordEnabled())) {
      throw new BadRequestException({
        message: 'Signing in with phone + personal id is off for this gym',
        code: 'PERSONAL_ID_PASSWORD_OFF',
      });
    }
    const gymId = this.tenant.gymId;
    const member = await this.prisma.client.gymMember.findFirst({
      where: { id, gymId, role: Role.MEMBER, deletedAt: null },
      select: { userId: true, personalId: true, user: { select: { phone: true } } },
    });
    if (!member) {
      throw new NotFoundException({ message: 'Member not found', code: 'MEMBER_NOT_FOUND' });
    }
    const credential = await this.prisma.client.gymCredential.findUnique({
      where: { userId_gymId: { userId: member.userId, gymId } },
      select: { phone: true, emailVerifiedAt: true },
    });
    const result = await startingPassword(
      this.prisma.client,
      gymId,
      credential?.phone || member.user.phone,
      member.personalId,
      member.userId,
    );
    if ('problem' in result) {
      const codes: Record<StartingPasswordProblem, string> = {
        no_phone: 'MEMBER_NO_PHONE',
        no_personal_id: 'MEMBER_NO_PERSONAL_ID',
        short_personal_id: 'PERSONAL_ID_TOO_SHORT',
        id_is_phone: 'PERSONAL_ID_IS_PHONE',
        same_phone_and_id: 'SAME_PHONE_AND_ID',
      };
      const body = {
        message: 'Cannot sign in with phone + personal id',
        code: codes[result.problem],
      };
      throw result.problem === 'same_phone_and_id'
        ? new ConflictException(body)
        : new BadRequestException(body);
    }
    await this.prisma.client.$transaction(async (tx) => {
      const now = new Date();
      await tx.gymCredential.upsert({
        where: { userId_gymId: { userId: member.userId, gymId } },
        create: { userId: member.userId, gymId, passwordHash: result.hash, emailVerifiedAt: now },
        update: {
          passwordHash: result.hash,
          ...(credential?.emailVerifiedAt ? {} : { emailVerifiedAt: now }),
        },
      });
      await tx.user.update({
        where: { id: member.userId },
        data: { tokenVersion: { increment: 1 } },
      });
      await this.endSessions(tx, member.userId);
      await tx.auditLog.create({
        data: {
          gymId,
          actorId: this.tenant.userId!,
          action: 'member.password_reset_to_personal_id',
          targetId: id,
          metadata: { userId: member.userId },
        },
      });
    });
    return { ok: true };
  }

  /**
   * Where the gym signs members in with phone + personal id (Settings → Membership),
   * an edit to the phone or the personal id carries over to the password: see
   * {@link personalIdPasswordAfterEdit}. `null` when nothing changes.
   */
  private async personalIdPasswordChange(
    id: string,
    input: UpdateMemberInput,
  ): Promise<{ userId: string; from: string | null; hash: string } | null> {
    if (input.personalId === undefined && input.phone === undefined) return null;
    if (!(await this.personalIdPasswordEnabled())) return null;
    const gymId = this.tenant.gymId;
    const member = await this.prisma.client.gymMember.findFirst({
      where: { id, gymId, role: Role.MEMBER, deletedAt: null },
      select: { userId: true, personalId: true, user: { select: { phone: true } } },
    });
    if (!member) return null;
    const credential = await this.prisma.client.gymCredential.findUnique({
      where: { userId_gymId: { userId: member.userId, gymId } },
      select: { passwordHash: true, phone: true },
    });
    const from = credential?.passwordHash ?? null;
    const hash = await personalIdPasswordAfterEdit(this.prisma.client, {
      gymId,
      userId: member.userId,
      // Sign-in matches the number on this gym's credential or on the account.
      phone: input.phone || credential?.phone || member.user.phone,
      previousPersonalId: member.personalId,
      personalId: input.personalId !== undefined ? input.personalId : member.personalId,
      currentHash: from,
    });
    return hash ? { userId: member.userId, from, hash } : null;
  }

  private async personalIdPasswordEnabled(): Promise<boolean> {
    const gym = await this.prisma.client.gym.findUnique({
      where: { id: this.tenant.gymId },
      select: { settings: true },
    });
    return gymSettingsStoredSchema.parse(gym?.settings ?? {}).memberLogin.personalIdPassword;
  }

  /** The live member of this gym signing in with account `userId`, if there is one. */
  private async emailHolder(
    tx: Pick<TenantPrismaService['client'], 'gymMember'>,
    userId: string,
  ): Promise<MemberEmailHolder | null> {
    const row = await tx.gymMember.findFirst({
      where: { userId, deletedAt: null },
      select: { id: true, user: { select: memberUserSelect(this.tenant.gymId) } },
    });
    if (!row) return null;
    const name = memberDisplayFields(row).name ?? contactEmail(row.user.email);
    return { memberId: row.id, memberName: name };
  }

  /**
   * Take the sign-in address off an account, so another member can have it. The
   * account stays — with its history, its phone and its password — but whoever
   * reached it through the address no longer does.
   */
  private async releaseEmail(
    tx: Pick<TenantPrismaService['client'], 'user' | 'refreshToken' | 'pushToken'>,
    userId: string,
  ): Promise<void> {
    await tx.user.update({
      where: { id: userId },
      data: { email: placeholderEmail(), emailVerifiedAt: null, ...SIGNED_OUT_USER },
    });
    await this.endSessions(tx, userId);
  }

  private async endSessions(
    tx: Pick<TenantPrismaService['client'], 'refreshToken' | 'pushToken'>,
    userId: string,
  ): Promise<void> {
    await tx.refreshToken.deleteMany({ where: { userId } });
    await tx.pushToken.deleteMany({ where: { userId } });
  }

  /**
   * Add a staff note to a member (T4.x). The author is resolved server-side from
   * the request's session (never trusted from the client body): the writing
   * staff `User`'s id + display name, snapshotted onto the note. 404s an unknown
   * / cross-tenant member. Returns the fresh detail.
   */
  async addNote(id: string, input: CreateMemberNoteInput): Promise<GetMemberResponse> {
    await this.requireMember(id);
    const authorId = this.tenant.userId ?? null;
    const author = authorId
      ? await this.prisma.client.user.findUnique({
          where: { id: authorId },
          select: { name: true, email: true },
        })
      : null;
    await this.prisma.client.memberNote.create({
      data: {
        gymId: this.tenant.gymId,
        memberId: id,
        authorId,
        authorName: author?.name ?? author?.email ?? 'Staff',
        body: input.body,
      },
    });
    return this.getMember(id);
  }

  /** The gym role each of these users holds today, for those who work here. */
  private async staffRoles(userIds: (string | null)[]): Promise<Map<string, StaffRole>> {
    const ids = [...new Set(userIds.filter((id): id is string => !!id))];
    if (ids.length === 0) return new Map();
    const staff = await this.prisma.client.gymMember.findMany({
      where: { userId: { in: ids }, role: { in: staffRoleSchema.options } },
      select: { userId: true, role: true },
    });
    return new Map(staff.map((s) => [s.userId, s.role as StaffRole]));
  }

  /** Log a follow-up task against a member (T4.x). 404s a bad id; returns the detail. */
  async addTask(id: string, input: CreateMemberTaskInput): Promise<GetMemberResponse> {
    await this.requireMember(id);
    await this.prisma.client.memberTask.create({
      data: {
        gymId: this.tenant.gymId,
        memberId: id,
        title: input.title,
        dueDate: input.dueDate ? new Date(input.dueDate) : null,
        assignee: input.assignee ?? null,
      },
    });
    return this.getMember(id);
  }

  /**
   * Toggle a member task between pending and done (T4.x). The task must belong to
   * the member (and, by tenant scope, the gym); an unknown member or task is a
   * `404`. Returns the fresh detail.
   */
  async setTaskStatus(
    id: string,
    taskId: string,
    input: UpdateMemberTaskInput,
  ): Promise<GetMemberResponse> {
    await this.requireMember(id);
    const task = await this.prisma.client.memberTask.findFirst({
      where: { id: taskId, memberId: id },
      select: { id: true },
    });
    if (!task) {
      throw new NotFoundException({ message: 'Task not found', code: 'MEMBER_TASK_NOT_FOUND' });
    }
    await this.prisma.client.memberTask.update({
      where: { id: taskId },
      data: { status: input.status },
    });
    return this.getMember(id);
  }

  /**
   * Deactivate a member (T4.3) — set the membership `status` to `SUSPENDED` so the
   * person can no longer obtain a member session for this gym while their record
   * (and history) is preserved. Idempotent: deactivating an already-suspended
   * member is a no-op `200`. A `404` for an unknown / cross-tenant id.
   */
  async deactivateMember(id: string): Promise<SetMemberStatusResponse> {
    return this.setStatus(id, GymMemberStatus.SUSPENDED);
  }

  /**
   * Reactivate a member (T4.3) — the inverse of {@link deactivateMember}, setting
   * the membership `status` back to `ACTIVE`. Idempotent and `404`-on-miss like
   * its counterpart.
   */
  async reactivateMember(id: string): Promise<SetMemberStatusResponse> {
    return this.setStatus(id, GymMemberStatus.ACTIVE);
  }

  /**
   * Pin a member's standing, or clear the pin and hand it back to the derivation
   * (`kind: null`).
   *
   * An override is a statement that the rules are wrong about this person — a
   * lifetime member who is never billed, a guest kept on the list deliberately.
   * It is stored rather than derived precisely because nothing in the data can
   * imply it, and it stays until staff clear it: a later subscription does not
   * silently take it back, since that would undo a decision someone made on
   * purpose.
   */
  async setMemberKind(id: string, kind: MemberKind | null): Promise<SetMemberStatusResponse> {
    await this.requireMember(id);
    await this.prisma.client.gymMember.update({
      where: { id },
      data: { kindOverride: kind },
    });
    return this.getMember(id);
  }

  /** Set a member's lifecycle `status`, 404-ing an unknown / cross-tenant id. */
  private async setStatus(id: string, status: GymMemberStatus): Promise<SetMemberStatusResponse> {
    await this.requireMember(id);
    await this.prisma.client.gymMember.update({ where: { id }, data: { status } });
    return this.getMember(id);
  }

  /**
   * Move a member to trash (soft-delete, T-members-trash) — stamp `deletedAt = now`
   * so the member drops out of the roster, tab counts, plan mix, check-in, and the
   * dashboard's live counts, while the row + history survive for restore. The purge
   * cron hard-deletes it after the retention window. Idempotent-ish: an
   * already-trashed member 404s from {@link requireMember} (it only resolves live
   * members), so the caller sees a clean "not found among live members". Returns
   * the trashed member's detail.
   */
  async softDeleteMember(id: string): Promise<SetMemberStatusResponse> {
    await this.requireMember(id);
    await this.prisma.client.gymMember.update({ where: { id }, data: { deletedAt: new Date() } });
    return this.getMember(id);
  }

  /**
   * Restore a trashed member (the inverse of {@link softDeleteMember}) — clear
   * `deletedAt` so the member returns to the live roster with its prior `status`
   * intact. Only a currently-trashed member resolves; a live or unknown id 404s.
   * Returns the restored member's detail.
   */
  async restoreMember(id: string): Promise<SetMemberStatusResponse> {
    await this.requireTrashedMember(id);
    await this.prisma.client.gymMember.update({ where: { id }, data: { deletedAt: null } });
    return this.getMember(id);
  }

  /** One page of what the gym sent this member, across every channel, newest first. */
  async listMessages(
    id: string,
    query: ListMemberMessagesQuery,
  ): Promise<ListMemberMessagesResponse> {
    // A trashed member's page still opens, so their history does too.
    const member = await this.prisma.client.gymMember.findFirst({
      where: { id, role: Role.MEMBER },
      select: { userId: true },
    });
    if (!member) {
      throw new NotFoundException({ message: 'Member not found', code: 'MEMBER_NOT_FOUND' });
    }
    const where: Prisma.MessageLogWhereInput = {
      gymId: this.tenant.gymId,
      userId: member.userId,
      ...(query.channel ? { channel: query.channel } : {}),
      ...(query.days ? { createdAt: { gte: new Date(Date.now() - query.days * 86_400_000) } } : {}),
    };
    const [rows, total] = await Promise.all([
      this.prisma.client.messageLog.findMany({
        where,
        select: {
          id: true,
          channel: true,
          kind: true,
          status: true,
          recipient: true,
          subject: true,
          body: true,
          createdAt: true,
        },
        // A push and its in-app twin share a moment; `id` keeps the pages stable.
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (query.page - 1) * query.limit,
        take: query.limit,
      }),
      this.prisma.client.messageLog.count({ where }),
    ]);
    return {
      data: rows.map((row) => ({ ...row, createdAt: row.createdAt.toISOString() })),
      total,
      page: query.page,
      limit: query.limit,
    };
  }

  /**
   * Send a one-off staff email to a member. Resolves the live member + recipient
   * address, runs a final merge-field interpolation pass over the (already
   * client-personalized, staff-editable) subject/body — a safety net that also
   * personalizes a from-scratch message — wraps the body in the branded email shell,
   * and dispatches via Resend ({@link MailerService}). It throws a clear
   * `EMAIL_NOT_CONFIGURED` when no `RESEND_API_KEY` is set so staff never see a false
   * success, and `EMAIL_SEND_FAILED` when the provider rejects the send. `MemberWrite`
   * is enforced at the controller.
   */
  async sendMemberEmail(id: string, input: SendMemberEmailInput): Promise<SendMemberEmailResponse> {
    const member = await this.findRecipient(id);

    // Fail loud (not a silent "sent") when outbound mail is disabled — this is the
    // dev/preview default until a `RESEND_API_KEY` is set.
    if (!this.mailer.isConfigured) {
      throw new ServiceUnavailableException({
        message: 'Email delivery is not configured yet.',
        code: 'EMAIL_NOT_CONFIGURED',
      });
    }

    const { gymName, language, values } = await this.recipientMergeValues(member);
    const subject = interpolateMergeFields(input.subject, values);
    const body = interpolateMergeFields(input.body, values);

    const locale = resolveEmailLocale(language);
    const html = renderBrandedEmail({
      locale,
      senderName: escapeHtml(gymName),
      heading: escapeHtml(subject),
      contentHtml: renderEmailParagraphs(body),
      footerNote: escapeHtml(emailStrings(locale).shell.sentBy(gymName)),
    });

    const { sent } = await this.mailer.send({
      to: member.user.email,
      from: emailFrom(gymName),
      subject,
      html,
      text: body,
      log: { gymId: this.tenant.gymId, userId: member.userId, kind: 'DIRECT' },
    });
    if (!sent) {
      throw new ServiceUnavailableException({
        message: 'The email could not be sent. Please try again.',
        code: 'EMAIL_SEND_FAILED',
      });
    }
    return { sent: true };
  }

  /**
   * Text a member from their page. It goes out on the gym's own Sender.ge account and
   * is logged in their message history by {@link SmsService}. An unanswered request
   * gets its own code: the text may have arrived, so staff should not just resend.
   */
  async sendMemberSms(id: string, input: SendMemberSmsInput): Promise<SendMemberSmsResponse> {
    const member = await this.findRecipient(id);
    const { values } = await this.recipientMergeValues(member);
    const result = await this.sms.send(this.tenant.gymId, {
      to: memberDisplayFields(member).phone,
      content: interpolateMergeFields(input.body, values),
      kind: 'informational',
      log: { userId: member.userId, kind: 'DIRECT' },
    });
    if (result.status === 'sent') return { sent: true };
    switch (result.reason) {
      case 'not_configured':
        throw new ServiceUnavailableException({
          message: 'SMS is not connected or is turned off',
          code: 'SMS_NOT_CONFIGURED',
        });
      case 'invalid_phone':
        throw new UnprocessableEntityException({
          message: 'The member has no Georgian mobile number',
          code: 'MEMBER_PHONE_INVALID',
        });
      case 'unreachable':
        throw new ServiceUnavailableException({
          message: 'The SMS provider did not answer; the text may still have gone out',
          code: 'SMS_UNCONFIRMED',
        });
      default:
        throw new UnprocessableEntityException({
          message: 'The SMS provider refused the text',
          code: 'SMS_SEND_FAILED',
        });
    }
  }

  /** The live member a staff message is for, with everything its merge fields quote. */
  private async findRecipient(id: string) {
    const member = await this.prisma.client.gymMember.findFirst({
      where: { id, role: Role.MEMBER, deletedAt: null },
      select: {
        id: true,
        userId: true,
        status: true,
        joinedAt: true,
        dateOfBirth: true,
        gender: true,
        tags: true,
        location: { select: { name: true, address: true, phone: true } },
        checkIns: { orderBy: { checkedInAt: 'desc' }, take: 1, select: { checkedInAt: true } },
        user: { select: memberUserSelect(this.tenant.gymId) },
        subscriptions: {
          where: { status: { in: [...LIVE_SUBSCRIPTION_STATUSES] } },
          orderBy: { currentPeriodEnd: 'desc' },
          select: {
            currentPeriodEnd: true,
            currentPeriodStart: true,
            frozenUntil: true,
            status: true,
            plan: { select: { name: true, priceAmount: true, currency: true } },
          },
        },
        // Backs `{{member_checkin_count}}`, which the drawer's picker can offer
        // via an automation rule body. Same select as `AutomationMergeService`'s
        // `MEMBER_SELECT`, so the two pipelines quote the same number.
        _count: { select: { checkIns: true } },
      },
    });
    if (!member) {
      throw new NotFoundException({ message: 'Member not found', code: 'MEMBER_NOT_FOUND' });
    }
    return member;
  }

  /** What `{{…}}` tokens stand for in a message to this member. */
  private async recipientMergeValues(member: Awaited<ReturnType<MembersService['findRecipient']>>) {
    const { gymName, business, language } = await this.resolveGymMergeContext();
    const values = buildMemberMergeValues({
      member: { ...member, user: { ...member.user, ...memberDisplayFields(member) } },
      gymName,
      business,
      language,
      pointsBalance: await this.pointsBalance(member.id),
      today: new Date(),
    });
    return { gymName, language, values };
  }

  /**
   * The gym's name, contact details and language, for a send. The language is
   * what `{{payment_amount}}` is formatted in, so the drawer quotes a price
   * exactly as an automation send would.
   */
  private async resolveGymMergeContext(): Promise<{
    gymName: string;
    business: { phone: string; email: string; address: string; website: string };
    language: GymLanguage;
  }> {
    const gym = await this.prisma.client.gym.findFirst({
      where: { id: this.tenant.gymId },
      select: { name: true, settings: true },
    });
    const stored = gymSettingsStoredSchema.parse(gym?.settings ?? {});
    return {
      gymName: gym?.name ?? 'Your gym',
      business: {
        phone: stored.business.phone ?? '',
        email: stored.business.email ?? '',
        address: stored.business.address ?? '',
        website: stored.business.website ?? '',
      },
      language: stored.locale.language,
    };
  }

  /**
   * The member's live points balance — the `balanceAfter` the loyalty ledger last
   * recorded, or `0` for a member who has never earned any. Backs
   * `{{member_points_balance}}`, which the drawer's picker can offer via an
   * automation rule body.
   *
   * A mirror of `AutomationMergeService.pointsBalance`, deliberately: one indexed
   * row, read separately rather than widening the send's member select with a
   * join. Scoped to `this.tenant.gymId` so a ledger row from another tenant can
   * never answer for this member.
   */
  private async pointsBalance(memberId: string): Promise<number> {
    const latest = await this.prisma.client.loyaltyLedgerEntry.findFirst({
      where: { gymId: this.tenant.gymId, memberId },
      orderBy: { createdAt: 'desc' },
      select: { balanceAfter: true },
    });
    return latest?.balanceAfter ?? 0;
  }

  /**
   * Resolve a **live** (`deletedAt: null`) `MEMBER`-role membership in the caller's
   * gym or throw a `404 MEMBER_NOT_FOUND`. The scoped `where` constrains `gymId`,
   * so a cross-tenant id simply never matches — the guard for every write, and it
   * deliberately excludes trashed members so nothing but restore can touch them.
   */
  private async requireMember(id: string): Promise<{ id: string; userId: string }> {
    const member = await this.prisma.client.gymMember.findFirst({
      where: { id, role: Role.MEMBER, deletedAt: null },
      select: { id: true, userId: true },
    });
    if (!member) {
      throw new NotFoundException({ message: 'Member not found', code: 'MEMBER_NOT_FOUND' });
    }
    return member;
  }

  /**
   * Resolve a currently-**trashed** (`deletedAt` set) `MEMBER`-role membership in
   * the caller's gym or throw a `404 MEMBER_NOT_FOUND` — the guard for {@link
   * restoreMember}, so restoring a live or unknown id is a clean 404.
   */
  private async requireTrashedMember(id: string): Promise<{ id: string }> {
    const member = await this.prisma.client.gymMember.findFirst({
      where: { id, role: Role.MEMBER, deletedAt: { not: null } },
      select: { id: true },
    });
    if (!member) {
      throw new NotFoundException({ message: 'Member not found', code: 'MEMBER_NOT_FOUND' });
    }
    return member;
  }

  /**
   * Enqueue an async CSV export of the selected members (or, with no `ids`, the
   * members matching `filters` / the whole gym). The export is generated off the
   * request path and streamed (never an in-memory array), so this only registers
   * the job and hands back its `jobId`; the worker that produces the file lands
   * with the export-job infrastructure. Returns `202 Accepted`.
   */
  bulkExport(_input: BulkExportMembersInput): Promise<BulkExportMembersResponse> {
    // The streaming CSV worker is deferred (see the class docstring); for now the
    // endpoint honours its contract by minting the job handle the client polls.
    return Promise.resolve({ jobId: randomUUID() });
  }

  /**
   * `GET /members/export` — the roster as an Excel workbook: every member the
   * current view matches (or just the selected `ids`), in the roster's order, with
   * the profile columns the Add-Member form collects. Read in batches so a large
   * gym never loads one giant result set; capped so a runaway export cannot hold
   * the API.
   */
  async exportMembers(query: ExportMembersQuery, lang: MemberExportLang): Promise<Buffer> {
    const { ids, ...filters } = query;
    const listQuery = { ...filters, page: 1, limit: 1 };
    const base = this.buildWhere(listQuery, await this.listClock(listQuery));
    const where: Prisma.GymMemberWhereInput = ids ? { AND: [base, { id: { in: ids } }] } : base;
    const orderBy = this.buildOrderBy(listQuery);

    const gym = await this.prisma.client.gym.findFirst({
      where: { id: this.tenant.gymId },
      select: { settings: true },
    });
    const timeZone = gymSettingsStoredSchema.parse(gym?.settings ?? {}).locale.timezone;

    const rows = [];
    for (let skip = 0; skip < MEMBER_EXPORT_MAX_ROWS; skip += MEMBER_EXPORT_BATCH) {
      const batch = await this.prisma.client.gymMember.findMany({
        where,
        select: MEMBER_SELECT(this.tenant.gymId),
        orderBy,
        skip,
        take: Math.min(MEMBER_EXPORT_BATCH, MEMBER_EXPORT_MAX_ROWS - skip),
      });
      for (const record of batch) {
        rows.push({
          ...this.toRow(record),
          joinedAt: record.joinedAt,
          dateOfBirth: record.dateOfBirth,
          gender: record.gender,
          personalId: record.personalId,
          address: record.address,
          emergencyContactName: record.emergencyContactName,
          emergencyContactPhone: record.emergencyContactPhone,
        });
      }
      if (batch.length < MEMBER_EXPORT_BATCH) break;
    }
    return buildMembersWorkbook(rows, lang, timeZone);
  }

  /* ---------------------------------------------------------------------- */
  /*  Roster aggregates                                                      */
  /* ---------------------------------------------------------------------- */

  /** Current paying members by plan, using the dashboard's exact definition.
   * Frozen is included; one person contributes to one slice. Search/status page
   * filters do not change the mix; the selected home branch does. */
  private async planMix(locationId?: string): Promise<MemberPlanMix> {
    return membershipPlanMix(this.prisma.client, locationId);
  }

  /** Account totals and roster segments, excluding trash. The header's `active`
   * is a current membership count, identical to the dashboard KPI; `all` keeps
   * every non-deleted account, including suspended/invited accounts, and the four
   * segments `member + frozen + guest + inactive` add up to it (each person in
   * exactly one, by {@link memberKindWhere}). `member` equals `active` unless staff
   * pinned someone MEMBER by hand. */
  private async tabCounts(locationId?: string): Promise<MemberTabCounts> {
    const db = this.prisma.client;
    // Every count carries the branch the roster is showing. A tab badge that
    // counts the whole gym above rows that show one branch is not a cosmetic
    // mismatch — it is the screen contradicting itself.
    const branch = atLocation(locationId);
    // The status segments and the frozen/plan aggregates describe the live roster,
    // so they exclude trashed members; `trash` counts the soft-deleted ones.
    const now = new Date();
    const kindCount = (kind: MemberStanding): Promise<number> =>
      db.gymMember.count({
        where: { role: Role.MEMBER, deletedAt: null, ...branch, ...memberKindWhere(kind, now) },
      });

    const [byStatus, frozen, trash, member, guest, inactive, active] = await Promise.all([
      db.gymMember.groupBy({
        by: ['status'],
        where: { role: Role.MEMBER, deletedAt: null, ...branch },
        _count: { _all: true },
      }),
      // Its own segment: frozen and nothing in force, so the four segments
      // (member + frozen + guest + inactive) partition `all`.
      kindCount('FROZEN'),
      db.gymMember.count({ where: { role: Role.MEMBER, deletedAt: { not: null }, ...branch } }),
      kindCount('MEMBER'),
      kindCount('GUEST'),
      kindCount('INACTIVE'),
      db.gymMember.count({ where: activeMemberWhere(now, locationId) }),
    ]);

    const countOf = (status: GymMemberStatus): number =>
      byStatus.find((g) => g.status === status)?._count._all ?? 0;

    const activeAccounts = countOf(GymMemberStatus.ACTIVE);
    const trial = countOf(GymMemberStatus.INVITED);
    const expired = countOf(GymMemberStatus.SUSPENDED);

    return {
      all: activeAccounts + trial + expired,
      member,
      guest,
      inactive,
      active,
      frozen,
      trial,
      expired,
      trash,
    };
  }

  /**
   * The tenant-scoped `where` for the roster: always the gym's `MEMBER`-role
   * memberships (the extension adds `gymId`), narrowed by an optional `status`, a
   * case-insensitive `search` across the member's name + email, an optional
   * and live-subscription `planId`.
   */
  /**
   * The instant and gym zone the roster's dated filters read. The zone costs a
   * settings read, so it is fetched only when a filter is a calendar question
   * (a joined-day range, or "this month").
   */
  private async listClock(query: ListMembersQuery): Promise<RosterClock> {
    const needsZone = Boolean(query.joinedFrom || query.joinedTo || query.focus === 'renewals');
    return { now: new Date(), zone: needsZone ? (await this.locales.get()).timezone : 'UTC' };
  }

  private buildWhere(query: ListMembersQuery, clock: RosterClock): Prisma.GymMemberWhereInput {
    const where: Prisma.GymMemberWhereInput = { role: Role.MEMBER };

    // The trash view lists only soft-deleted members; every other view lists live
    // members and excludes the trashed. The view swaps *which* members are in
    // scope — the search box and Filter panel stay on screen either way, so every
    // other narrow below still applies. Only the `status` segments are dropped:
    // the view stands in for them.
    const isTrash = query.view === 'trash';
    where.deletedAt = isTrash ? { not: null } : null;

    // The roster's primary segment. Derived, so it is expressed as the subscription
    // + override conditions `memberKindWhere` mirrors from `resolveMemberKind`.
    const and: Prisma.GymMemberWhereInput[] = [];
    if (query.kind) {
      and.push(memberKindWhere(query.kind));
    }
    // The Frozen tab's flag: the same rows as `kind=FROZEN`.
    if (query.frozen) {
      and.push(memberKindWhere('FROZEN'));
    }

    if (query.status && !isTrash) {
      where.status = query.status;
    }

    // The member's HOME branch (`GymMember.locationId`) — not anywhere they have
    // ever trained. Plain equality: the Stage 2 migration backfilled every member
    // onto their gym's default branch, so there are no unattributed rows left to
    // `OR … IS NULL` for, and `@@index([gymId, locationId, status])` serves it.
    Object.assign(where, atLocation(query.locationId));

    const search = query.search?.trim();
    if (search) {
      // Every word must match, so a surname typed before the name finds them too.
      const words = search
        .split(/\s+/)
        .map((word): Prisma.UserWhereInput => ({ name: { contains: word, mode: 'insensitive' } }));
      const user: Prisma.UserWhereInput = {
        OR: [
          words.length === 1 ? words[0]! : { AND: words },
          { email: { contains: search, mode: 'insensitive' } },
        ],
      };
      // A desk card reader types the number zero-padded to ten digits; cards are
      // stored without the padding.
      const card = /^\d{4,10}$/.test(search) ? search.replace(/^0+(?=\d)/, '') : '';
      if (card.length >= 4) {
        and.push({ OR: [{ user }, { accessCardNumber: { startsWith: card } }] });
      } else {
        where.user = user;
      }
    }

    // The plan filter (a live subscription on the given plan). Every narrow that
    // touches `subscriptions` or `OR` goes through `AND`, so none clobbers another.
    if (query.planId) {
      and.push({
        subscriptions: {
          some: { planId: query.planId, status: { in: [...LIVE_SUBSCRIPTION_STATUSES] } },
        },
      });
    }
    // A dashboard figure opened as its list: the same rule the figure counts with.
    if (query.focus) {
      and.push(focusWhere(query.focus, clock));
    }
    if (query.joinedFrom || query.joinedTo) {
      and.push({
        joinedAt: {
          ...(query.joinedFrom ? { gte: zonedDayStart(query.joinedFrom, clock.zone) } : {}),
          ...(query.joinedTo
            ? { lt: zonedDayStart(addZonedDays(query.joinedTo, 1, clock.zone), clock.zone) }
            : {}),
        },
      });
    }
    if (and.length > 0) {
      where.AND = and;
    }

    return where;
  }

  /**
   * Map the requested sort column to a Prisma `orderBy`. `name` sorts on the
   * joined user; `lastVisitAt` has no scalar column (visits live on `CheckIn`), so
   * it falls back to `joinedAt` — a stable, meaningful order the roster still
   * surfaces `lastVisitAt` for per-row.
   */
  private buildOrderBy(query: ListMembersQuery): Prisma.GymMemberOrderByWithRelationInput[] {
    // `id` breaks ties so paging is stable: an import stamps many members with
    // the same registration day, and an unbroken tie lets a row repeat or vanish
    // between pages.
    const tieBreak = { id: query.dir };
    switch (query.sort) {
      case 'name':
        return [{ user: { name: query.dir } }, tieBreak];
      case 'status':
        return [{ status: query.dir }, tieBreak];
      case 'joinedAt':
      case 'lastVisitAt':
      default:
        return [{ joinedAt: query.dir }, tieBreak];
    }
  }

  /* ---------------------------------------------------------------------- */
  /*  Row / detail projection                                                */
  /* ---------------------------------------------------------------------- */

  /**
   * The home branch to store for a member: the one the caller named, or the gym's
   * default when they named none.
   *
   * A named branch is validated against the tenant first — `location.findFirst`
   * goes through the scoped client, so a branch belonging to another gym simply
   * never matches and is rejected as unknown rather than leaking its existence.
   * Same shape as `AdminScheduleService.requireGymLocation`.
   *
   * **A gym with no default branch yields `null`, and that is deliberate.** Every
   * gym is given one by the Stage 0 migration, so this only happens if an operator
   * has since cleared the flag — and a half-configured branch list must not be the
   * reason a front desk cannot add a member. The member is created unattributed
   * and shows in every branch until someone edits them.
   */
  private async resolveHomeBranch(locationId: string | undefined): Promise<string | null> {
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

    return findDefaultLocationId(this.prisma.client);
  }

  /** Project a queried membership row to the denormalised wire {@link MemberRow}. */
  private toRow(row: MemberRecord): MemberRow {
    const now = new Date();
    const sub = currentFirst(row.subscriptions, now)[0] ?? null;
    const plan = this.toPlan(sub, row.subscriptions);
    const lastVisitAt = row.checkIns[0]?.checkedInAt.toISOString() ?? null;
    const { nextBillingAt, billingState } = this.toBilling(sub, row.subscriptions);

    const display = memberDisplayFields(row);
    return {
      id: row.id,
      photoUrl: row.photoUrl ?? null,
      name: display.name ?? contactEmail(row.user.email),
      email: contactEmail(row.user.email),
      phone: display.phone,
      status: row.status,
      kind: resolveMemberKind({
        kindOverride: row.kindOverride,
        status: row.status,
        // In force now, by the same rule as `memberKindWhere` (the roster loads
        // the member's one live-status subscription).
        hasLiveSubscription: sub !== null && isInForce(sub, now),
        hasFrozenMembership: sub?.status === SubscriptionStatus.FROZEN,
        // A live subscription is itself proof they have ever held one, so the
        // count only decides the lapsed-vs-guest split.
        hasEverSubscribed: row._count.subscriptions > 0 || sub !== null,
      }),
      kindOverride: row.kindOverride,
      planName: plan?.name ?? null,
      plan,
      // `null` rather than `''`: `locationId` is `SetNull`, so closing a branch
      // genuinely un-attributes the people who trained there, and the table must
      // be able to say so instead of printing an empty name.
      locationName: row.location?.name ?? null,
      lastVisitAt,
      nextBillingAt,
      billingState,
      outstanding: this.toOutstanding(row.invoices),
      deletedAt: row.deletedAt?.toISOString() ?? null,
    };
  }

  /** The sum of PENDING invoices, in the first one's currency; `null` when clear. */
  private toOutstanding(
    invoices: ReadonlyArray<{ amount: number; currency: string }>,
  ): MemberRow['outstanding'] {
    if (invoices.length === 0) return null;
    const currency = invoices[0]!.currency;
    const amount = invoices.reduce((sum, invoice) => sum + invoice.amount, 0);
    return amount > 0 ? { amount, currency } : null;
  }

  /** The live plan denormalised for the roster's PLAN cell, or `null` for none. */
  private toPlan(
    sub: LiveSubscription | null,
    all: readonly LiveSubscription[],
  ): MemberPlan | null {
    if (!sub) {
      return null;
    }
    const now = new Date();
    const held = all.filter((other) => !periodEnded(other, now));
    const heldUntil = held.reduce<Date | null>(
      (last, other) => (last && last > other.currentPeriodEnd ? last : other.currentPeriodEnd),
      null,
    );
    return {
      planId: sub.planId,
      name: sub.plan?.name ?? 'No plan',
      interval: sub.interval,
      intervalCount: sub.intervalCount,
      priceAmount: sub.priceAmount,
      currency: sub.currency,
      detail: this.planDetail(sub),
      startsAt: isUpcoming(sub, now) ? sub.currentPeriodStart.toISOString() : null,
      ...heldCounts(held, now),
      heldUntil: heldUntil?.toISOString() ?? null,
      // Stable per-member colour from the plan id, or the brand default.
      color: sub.planId ? this.planColor(sub.planId) : (PLAN_COLORS[0] ?? null),
    };
  }

  /**
   * A short PLAN-cell hint: a paused / overdue state when the subscription is
   * frozen / past-due, else the billing cadence ("annual" / "monthly").
   */
  private planDetail(sub: LiveSubscription): string {
    if (sub.status === SubscriptionStatus.FROZEN) {
      return 'paused';
    }
    if (sub.status === SubscriptionStatus.PAST_DUE) {
      return 'overdue';
    }
    if (isUpcoming(sub, new Date())) {
      return 'upcoming';
    }
    // Over and not renewed: the plan this person HAD, not one they hold.
    if (periodEnded(sub, new Date())) {
      return 'ended';
    }
    if (sub.intervalCount === 1 && sub.interval === 'YEAR') return 'annual';
    if (sub.intervalCount === 1 && sub.interval === 'MONTH') return 'monthly';
    return `${sub.intervalCount} ${sub.interval.toLowerCase()}`;
  }

  /**
   * The NEXT-BILLING cell for the live subscription: a `paused` frozen sub, an
   * `overdue` past-due one, else the `due` date at `currentPeriodEnd`, or at the end
   * of what is already bought to follow it. `none` (no date) when the member has no live subscription.
   */
  private toBilling(
    sub: LiveSubscription | null,
    all: readonly LiveSubscription[],
  ): {
    nextBillingAt: string | null;
    billingState: MemberBillingState;
  } {
    if (!sub) {
      return { nextBillingAt: null, billingState: 'none' };
    }
    if (sub.status === SubscriptionStatus.FROZEN) {
      return { nextBillingAt: null, billingState: 'paused' };
    }
    if (sub.status === SubscriptionStatus.PAST_DUE) {
      return { nextBillingAt: sub.currentPeriodEnd.toISOString(), billingState: 'overdue' };
    }
    // A period that is over is not a bill to come: say when it ended instead of
    // offering a date in the past as the next charge.
    if (periodEnded(sub, new Date())) {
      return { nextBillingAt: sub.currentPeriodEnd.toISOString(), billingState: 'ended' };
    }
    return { nextBillingAt: runsUntil(sub, all).toISOString(), billingState: 'due' };
  }

  /** A deterministic swatch for a plan id (so the roster + detail agree per plan). */
  private planColor(planId: string): string {
    let hash = 0;
    for (let i = 0; i < planId.length; i += 1) {
      hash = (hash * 31 + planId.charCodeAt(i)) >>> 0;
    }
    return PLAN_COLORS[hash % PLAN_COLORS.length] ?? PLAN_COLORS[0]!;
  }

  /**
   * Assemble the full member detail from the row plus its real history: the
   * `lifetimeValue` (SUM captured payments on the member's orders), `totalVisits`
   * (CheckIn count), `currentPlan` (+ days-remaining), the `recentActivity` merge
   * and the 8-week `attendance` series. `notes` are honest empty states
   * (no backing model). Every collection query is tenant-scoped by the extension.
   */
  private async buildDetail(row: MemberRecord): Promise<MemberDetail> {
    const db = this.prisma.client;
    const memberId = row.id;
    const now = new Date();
    // Detail-only fallback: expired memberships remain reachable for staff extensions.
    // Keep MEMBER_SELECT / toRow unchanged so the roster's active counts do not change.
    const sub =
      currentFirst(row.subscriptions, now).find((s) => !periodEnded(s, now)) ??
      (await db.subscription.findFirst({
        where: { memberId },
        orderBy: [{ currentPeriodEnd: 'desc' }, { createdAt: 'desc' }],
        select: LIVE_SUBSCRIPTION_SELECT,
      }));
    const since = new Date(Date.now() - ATTENDANCE_WEEKS * 7 * DAY_MS);

    const [
      running,
      lifetime,
      totalVisits,
      subscriptions,
      bookings,
      payments,
      invoices,
      recentCheckIns,
      attendanceCheckIns,
      accessLog,
      purchases,
      notes,
      tasks,
    ] = await Promise.all([
      // Every membership still running — a member may hold several plans at once.
      db.subscription.findMany({
        where: { memberId, ...runningSubscriptionWhere(new Date()) },
        orderBy: { currentPeriodEnd: 'desc' },
        select: LIVE_SUBSCRIPTION_SELECT,
      }),
      // Lifetime value: SUM of CAPTURED payments on the member's orders.
      db.payment.aggregate({
        where: { status: PaymentStatus.CAPTURED, order: { memberId } },
        _sum: { amount: true },
      }),
      db.checkIn.count({ where: { gymMemberId: memberId } }),
      // Subscriptions tab — every subscription the member has held, newest first.
      db.subscription.findMany({
        where: { memberId },
        orderBy: { currentPeriodStart: 'desc' },
        take: 20,
        select: {
          id: true,
          status: true,
          currentPeriodStart: true,
          currentPeriodEnd: true,
          canceledAt: true,
          plan: { select: { name: true } },
        },
      }),
      // Bookings tab — the member's class reservations, newest occurrence first.
      db.booking.findMany({
        where: { memberId },
        orderBy: { classInstance: { startsAt: 'desc' } },
        take: 20,
        select: {
          id: true,
          status: true,
          classInstance: {
            select: {
              startsAt: true,
              template: { select: { title: true } },
              classType: { select: { name: true } },
            },
          },
        },
      }),
      // Payments tab — captured payments on the member's orders, newest first.
      db.payment.findMany({
        where: { status: PaymentStatus.CAPTURED, order: { memberId } },
        orderBy: { createdAt: 'desc' },
        take: 20,
        select: { id: true, amount: true, status: true, currency: true, createdAt: true },
      }),
      // Invoices tab — the member's numbered billing documents, newest first (T5.10).
      // Distinct from payments: an invoice is the document (with a PDF), not the charge.
      db.invoice.findMany({
        where: { memberId },
        orderBy: { issuedAt: 'desc' },
        take: 20,
        select: {
          id: true,
          number: true,
          amount: true,
          discountAmount: true,
          currency: true,
          status: true,
          issuedAt: true,
          orderId: true,
          subscriptionId: true,
        },
      }),
      // Recent check-ins feeding the activity timeline.
      db.checkIn.findMany({
        where: { gymMemberId: memberId },
        orderBy: { checkedInAt: 'desc' },
        take: ACTIVITY_SOURCE_LIMIT,
        select: { id: true, checkedInAt: true },
      }),
      // Attendance chart — every check-in in the trailing window (bucketed below).
      db.checkIn.findMany({
        where: { gymMemberId: memberId, checkedInAt: { gte: since } },
        orderBy: { checkedInAt: 'asc' },
        select: { checkedInAt: true },
      }),
      // Access Log tab — the member's recent check-ins (arrivals), newest first.
      db.checkIn.findMany({
        where: { gymMemberId: memberId },
        orderBy: { checkedInAt: 'desc' },
        take: 30,
        select: { id: true, checkedInAt: true, method: true, locationId: true },
      }),
      // Purchases tab — the member's POS orders (+ captured payment method), newest first.
      db.order.findMany({
        where: { memberId },
        orderBy: { createdAt: 'desc' },
        take: 30,
        select: {
          id: true,
          createdAt: true,
          total: true,
          currency: true,
          locationId: true,
          items: { select: { label: true, qty: true } },
          payment: { select: { method: true } },
        },
      }),
      // Notes & Tasks tab — staff notes, newest first.
      db.memberNote.findMany({
        where: { memberId },
        orderBy: { createdAt: 'desc' },
        select: { id: true, authorId: true, authorName: true, body: true, createdAt: true },
      }),
      // Notes & Tasks tab — follow-up tasks, newest first.
      db.memberTask.findMany({
        where: { memberId },
        orderBy: { createdAt: 'desc' },
        select: {
          id: true,
          title: true,
          dueDate: true,
          assignee: true,
          status: true,
          createdAt: true,
        },
      }),
    ]);

    const currency = payments[0]?.currency ?? sub?.currency ?? 'GEL';
    const wireSubscriptions = subscriptions.map((s) => ({
      id: s.id,
      planName: s.plan?.name ?? 'No plan',
      status: s.status,
      startedAt: s.currentPeriodStart.toISOString(),
      renewsAt: s.currentPeriodEnd.toISOString(),
      // Only a live status can be stale; CANCELED / EXPIRED already say "over".
      periodEnded: isLiveStatus(s.status) && periodEnded(s, new Date()),
      upcoming: isLiveStatus(s.status) && isUpcoming(s, new Date()),
      canceledAt: s.canceledAt?.toISOString() ?? null,
    }));
    const wireBookings = bookings.map((b) => ({
      id: b.id,
      title: b.classInstance.template?.title ?? b.classInstance.classType?.name ?? 'Class',
      startsAt: b.classInstance.startsAt.toISOString(),
      status: b.status,
    }));
    const wirePayments = payments.map((p) => ({
      id: p.id,
      amount: p.amount,
      status: p.status,
      paidAt: p.createdAt.toISOString(),
    }));
    const wireInvoices = invoices.map((i) => ({
      id: i.id,
      number: i.number,
      amount: i.amount,
      discountAmount: i.discountAmount,
      currency: i.currency,
      status: i.status,
      payable: isPayableByHand(i),
      issuedAt: i.issuedAt.toISOString(),
    }));
    const wirePurchases: MemberPurchase[] = purchases.map((o) => ({
      id: o.id,
      at: o.createdAt.toISOString(),
      items: o.items.map((it) => ({ label: it.label, qty: it.qty })),
      total: o.total,
      currency: o.currency,
      method: o.payment?.method ?? null,
      location: o.locationId ?? null,
    }));
    const wireAccessLog: MemberAccessLogEntry[] = accessLog.map((c) => ({
      id: c.id,
      at: c.checkedInAt.toISOString(),
      method: c.method,
      location: c.locationId ?? null,
    }));
    const authorRoles = await this.staffRoles(notes.map((n) => n.authorId));
    const wireNotes: MemberNoteEntry[] = notes.map((n) => ({
      id: n.id,
      author: n.authorName,
      authorRole: (n.authorId && authorRoles.get(n.authorId)) || null,
      body: n.body,
      createdAt: n.createdAt.toISOString(),
    }));
    const wireTasks: MemberTaskEntry[] = tasks.map((t) => ({
      id: t.id,
      title: t.title,
      dueDate: t.dueDate ? t.dueDate.toISOString() : null,
      assignee: t.assignee ?? null,
      status: t.status,
      createdAt: t.createdAt.toISOString(),
    }));

    return {
      ...this.toRow(row),
      joinedAt: row.joinedAt.toISOString(),
      lifetimeValue: lifetime._sum.amount ?? 0,
      currency,
      totalVisits,
      currentPlan: this.toCurrentPlan(sub),
      currentPlans: currentFirst(running, now).flatMap((plan) => this.toCurrentPlan(plan) ?? []),
      recentActivity: this.buildActivity(row, recentCheckIns, wireBookings, wirePayments),
      attendance8w: this.bucketAttendance(attendanceCheckIns),
      subscriptions: wireSubscriptions,
      bookings: wireBookings,
      payments: wirePayments,
      invoices: wireInvoices,
      purchases: wirePurchases,
      accessLog: wireAccessLog,
      // Staff-managed profile extras (real `GymMember` columns; null when unset).
      dateOfBirth: row.dateOfBirth ? row.dateOfBirth.toISOString() : null,
      startDate: row.startDate ? row.startDate.toISOString() : null,
      personalId: row.personalId,
      gender: row.gender,
      address: row.address,
      emergencyContactName: row.emergencyContactName,
      emergencyContactPhone: row.emergencyContactPhone,
      medicalNotes: row.medicalNotes,
      notes: wireNotes,
      tasks: wireTasks,
    };
  }

  /** The live subscription projected to the detail's "Current plan" panel. */
  private toCurrentPlan(sub: LiveSubscription | null): MemberCurrentPlan | null {
    if (!sub) {
      return null;
    }
    const remainingMs = sub.currentPeriodEnd.getTime() - Date.now();
    const daysRemaining = Math.max(0, Math.ceil(remainingMs / DAY_MS));
    return {
      subscriptionId: sub.id,
      planId: sub.planId,
      name: sub.plan?.name ?? 'No plan',
      status: sub.status,
      interval: sub.interval,
      intervalCount: sub.intervalCount,
      priceAmount: sub.priceAmount,
      currency: sub.currency,
      currentPeriodStart: sub.currentPeriodStart.toISOString(),
      currentPeriodEnd: sub.currentPeriodEnd.toISOString(),
      daysRemaining,
      periodEnded:
        sub.status === SubscriptionStatus.EXPIRED ||
        sub.status === SubscriptionStatus.CANCELED ||
        periodEnded(sub, new Date()),
      upcoming:
        sub.status !== SubscriptionStatus.EXPIRED &&
        sub.status !== SubscriptionStatus.CANCELED &&
        isUpcoming(sub, new Date()),
      canceledAt: sub.canceledAt?.toISOString() ?? null,
      color: sub.planId ? this.planColor(sub.planId) : (PLAN_COLORS[0] ?? null),
      frozenUntil: sub.frozenUntil ? sub.frozenUntil.toISOString() : null,
      freezeDaysPerPeriod: sub.plan?.freezeDaysPerPeriod ?? DEFAULT_FREEZE_DAYS_PER_PERIOD,
      freezeDaysUsed: sub.freezeDaysUsed,
    };
  }

  /**
   * Merge the member's real recent check-ins / bookings / payments (+ the join
   * milestone) into one newest-first timeline, capped. Never fabricated — an entry
   * exists only for a real record.
   */
  private buildActivity(
    row: MemberRecord,
    checkIns: ReadonlyArray<{ id: string; checkedInAt: Date }>,
    bookings: ReadonlyArray<{ id: string; title: string; startsAt: string; status: string }>,
    payments: ReadonlyArray<{ id: string; amount: number; status: string; paidAt: string }>,
  ): MemberActivity[] {
    const entries: MemberActivity[] = [];

    for (const checkIn of checkIns) {
      entries.push({
        kind: 'checkin',
        title: 'Checked in',
        detail: 'Gym visit',
        at: checkIn.checkedInAt.toISOString(),
      });
    }
    for (const booking of bookings.slice(0, ACTIVITY_SOURCE_LIMIT)) {
      entries.push({
        kind: 'booking',
        title: `Booked ${booking.title}`,
        detail: booking.status,
        at: booking.startsAt,
      });
    }
    for (const payment of payments.slice(0, ACTIVITY_SOURCE_LIMIT)) {
      entries.push({
        kind: 'payment',
        title: 'Payment captured',
        detail: this.formatMinor(payment.amount, row.subscriptions[0]?.currency ?? 'GEL'),
        at: payment.paidAt,
      });
    }
    entries.push({
      kind: 'milestone',
      title: 'Joined the gym',
      detail: 'Membership started',
      at: row.joinedAt.toISOString(),
    });

    return entries
      .sort((a, b) => new Date(b.at).getTime() - new Date(a.at).getTime())
      .slice(0, ACTIVITY_LIMIT);
  }

  /**
   * Bucket the member's trailing-window check-ins into {@link ATTENDANCE_WEEKS}
   * consecutive weeks, oldest → newest, each a `weekStart` (that week's start
   * instant) + its check-in `count`. Empty weeks are present with `count: 0`, so
   * the chart always has a full 8-column frame.
   */
  private bucketAttendance(checkIns: ReadonlyArray<{ checkedInAt: Date }>): MemberAttendanceWeek[] {
    const now = Date.now();
    // The window's first week starts (ATTENDANCE_WEEKS - 1) weeks before this week.
    const weekMs = 7 * DAY_MS;
    const currentWeekStart = now - (now % weekMs || 0);
    const windowStart = currentWeekStart - (ATTENDANCE_WEEKS - 1) * weekMs;

    const weeks: MemberAttendanceWeek[] = Array.from({ length: ATTENDANCE_WEEKS }, (_, i) => ({
      weekStart: new Date(windowStart + i * weekMs).toISOString(),
      count: 0,
    }));

    for (const checkIn of checkIns) {
      const idx = Math.floor((checkIn.checkedInAt.getTime() - windowStart) / weekMs);
      if (idx >= 0 && idx < ATTENDANCE_WEEKS) {
        weeks[idx]!.count += 1;
      }
    }
    return weeks;
  }

  /** Format a minor-unit amount as a currency string (e.g. `₾45.00`). */
  private formatMinor(amount: number, currency: string): string {
    const symbol = currency === 'GEL' ? '₾' : currency === 'USD' ? '$' : `${currency} `;
    return `${symbol}${(amount / 100).toFixed(2)}`;
  }
}

/** Whether a loaded subscription is a membership in force at `now` — the row-side
 * twin of `liveSubscriptionWhere`. */
/**
 * A TRIAL / ACTIVE / PAST_DUE subscription whose period is behind us: not in force
 * ({@link isInForce}), yet still carrying a live status because nothing moved it on.
 * The renewal job only advances or expires a period when billing is enabled for
 * the gym, and even then a past-due one walks the dunning ladder for days first,
 * so this state is normal and every read must treat it as over. A frozen plan is
 * paused, not over, and is never "ended".
 */
function periodEnded(
  sub: { status: SubscriptionStatus; currentPeriodStart: Date; currentPeriodEnd: Date },
  now: Date,
): boolean {
  return sub.status !== SubscriptionStatus.FROZEN && sub.currentPeriodEnd < now;
}

/** A status that claims the membership is running: TRIAL, ACTIVE or PAST_DUE. */
function isLiveStatus(status: SubscriptionStatus): boolean {
  return (
    status === SubscriptionStatus.TRIAL ||
    status === SubscriptionStatus.ACTIVE ||
    status === SubscriptionStatus.PAST_DUE
  );
}

function isInForce(
  sub: { status: SubscriptionStatus; currentPeriodStart: Date; currentPeriodEnd: Date },
  now: Date,
): boolean {
  return (
    (sub.status === SubscriptionStatus.TRIAL ||
      sub.status === SubscriptionStatus.ACTIVE ||
      sub.status === SubscriptionStatus.PAST_DUE) &&
    sub.currentPeriodStart <= now &&
    sub.currentPeriodEnd >= now
  );
}
