import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  LIVE_SUBSCRIPTION_STATUSES,
  Prisma,
  SubscriptionPlanStatus,
  type SubscriptionInterval,
} from '@fit/db';
import {
  gymSettingsStoredSchema,
  MAX_START_DAYS_AHEAD,
  START_DATE_INVALID_CODE,
  SUBSCRIPTION_ALREADY_STARTED_CODE,
  type EnrolledSubscription,
  type EnrollSubscriptionResponse,
  type HostedPaymentProvider,
  type SelfEnrollSubscriptionResponse,
  type SubscriptionRenewalPreview,
  type PaymentAction,
  type PaymentReturnTarget,
} from '@fit/types';
import { InvoiceService, type IssuedInvoice } from '../billing/invoice.service';
import { TenantPrismaService } from '../common/prisma/tenant-prisma.service';
import { TenantContext } from '../common/tenant/tenant.context';
import { addZonedDays, zonedDayStart, zonedIsoDate } from '../reports/zoned-time.util';
import {
  FulfilmentConflictError,
  OnlinePaymentsService,
  resolvePurchaseMode,
} from '../payments/online-payments.service';
import {
  AlreadySubscribedError,
  continueSubscription,
  heldCounts,
  isUpcoming,
  movedPeriodEnd,
  nextManualPeriod,
  runningSubscriptionWhere,
  startSubscription,
} from './subscription-periods';

/** The plan columns enrolment (and the paid-online start) reads. */
const ENROLLABLE_PLAN_SELECT = {
  id: true,
  name: true,
  status: true,
  priceAmount: true,
  currency: true,
  interval: true,
  intervalCount: true,
  oneTime: true,
  trialDays: true,
} satisfies Prisma.SubscriptionPlanSelect;

/** What a staff sale of a plan may settle beyond the plan itself. */
export interface MembershipSaleTerms {
  /** The end of the held membership this one follows. */
  renewFrom?: string;
  /** The day it begins, when not today. */
  startDate?: string;
  /** What the member paid for it (minor units), when a discount made it less than the plan's price. */
  charged?: number;
}

/** A sold membership and the invoice it was billed with (`null` for a free trial). */
export interface MembershipSale extends EnrollSubscriptionResponse {
  invoice: IssuedInvoice | null;
}

interface EnrollablePlan {
  id: string;
  name: string;
  priceAmount: number;
  currency: string;
  interval: SubscriptionInterval;
  intervalCount: number;
  oneTime: boolean;
  trialDays: number;
}

/** The plan read enrolment makes — structural so both the client and a transaction fit. */
interface EnrollablePlanClient {
  subscriptionPlan: {
    findFirst(args: {
      where: { id: string };
      select: typeof ENROLLABLE_PLAN_SELECT;
    }): Promise<(EnrollablePlan & { status: SubscriptionPlanStatus }) | null>;
  };
}

/** Where the subscription provider key comes from for the instant (stub) path. */
const STUB_PROVIDER = 'stub';

/** What a member's self-purchase (`POST /checkout`, productType `subscription`) produced. */
export type SelfPurchaseResult =
  | { subscriptionId: string; orderId: null; payment?: undefined }
  | { subscriptionId: null; orderId: string; payment: PaymentAction };

/** The columns projected off a created {@link Subscription} for the enrolment response. */
const ENROLLED_SUBSCRIPTION_SELECT = {
  id: true,
  status: true,
  planId: true,
  priceAmount: true,
  currency: true,
  interval: true,
  intervalCount: true,
  currentPeriodStart: true,
  currentPeriodEnd: true,
  cancelAtPeriodEnd: true,
  createdAt: true,
  plan: { select: { name: true } },
} satisfies Prisma.SubscriptionSelect;

type EnrolledSubscriptionRecord = Prisma.SubscriptionGetPayload<{
  select: typeof ENROLLED_SUBSCRIPTION_SELECT;
}>;

/**
 * Subscription enrolment — the missing core that turns a {@link SubscriptionPlan}
 * into a member's live {@link Subscription} (T5.3). Before this, only the seed ever
 * created a subscription row; the freeze/renewal/billing flows all assumed one into
 * existence.
 *
 * One service backs both enrolment entry points so the invariants live in exactly
 * one place: the member self-checkout (`POST /subscriptions`, {@link enrollSelf})
 * and the staff-initiated enrolment (`POST /admin/subscriptions/enroll`,
 * {@link enrollMember}). Both run on the **tenant-scoped** {@link TenantPrismaService}
 * — every `subscription` / `subscriptionPlan` / `gymMember` query is auto-constrained
 * to the caller's gym — and additionally stamp `gymId` explicitly on the write, so a
 * cross-tenant plan or member can never be enrolled and the created row can never
 * escape its tenant.
 *
 * Enrolment is proration-free: the member pays for a whole period starting now, and
 * `currentPeriodStart` / `currentPeriodEnd` are computed from the plan's interval by
 * the shared {@link initialBillingPeriod} the recurring-billing job (T5.4) also
 * advances by, so the period cadence never drifts between enrolment and renewal.
 * The plan's `priceAmount` / `currency` / `interval` are snapshotted onto the
 * subscription (the buyer's agreed terms), so a later plan edit never re-prices a
 * period already bought; the next one is sold at the plan's price then
 * (`renewalTerms`).
 *
 * A plan with a free trial (`trialDays > 0`, T5.6) instead starts the member in a
 * `TRIAL` whose period runs a fixed {@link trialBillingPeriod} of days; the member is
 * entitled but uncharged until the recurring-billing job's first charge at trial end
 * auto-converts it to `ACTIVE` (and starts the first paid period there). A trial thus
 * occupies the same single live slot as any other live subscription.
 *
 * Payment depends on the gym's purchase mode ({@link resolvePurchaseMode}):
 * - `stub` — the instant path: the subscription is stamped `provider = "stub"`
 *   without settling a real payment (T5.11 / T8.8).
 * - `flitt` — the member pays each period by hand on the gym's Flitt page. A paid
 *   plan bought by the member ({@link purchaseSelf}) opens a PENDING order and
 *   creates NOTHING until Flitt approves it; the capture then runs the same
 *   `startSubscription` this service runs (provider `flitt`). A trial still starts
 *   at once, stamped `flitt`, so it is paid by hand when it converts.
 * - no provider and no stub → `409 ONLINE_PAYMENTS_UNAVAILABLE` for the member's
 *   own enrolment. Staff enrolment ({@link enrollMember}) is a desk sale and keeps
 *   the stub stamp.
 * A paid (non-trial) enrolment does, however, mint a numbered
 * {@link Invoice} for the first period via {@link InvoiceService} inside the same
 * transaction (T5.9), so the member's billing history — surfaced by
 * `GET /me/subscription` — reflects the charge from day one. A `TRIAL` enrolment charges
 * nothing yet, so it raises no invoice; the recurring-billing job mints the first one
 * when the trial converts.
 */
@Injectable()
export class SubscriptionEnrollmentService {
  constructor(
    private readonly prisma: TenantPrismaService,
    private readonly tenant: TenantContext,
    private readonly invoices: InvoiceService,
    // Optional so the unit specs that construct this by hand keep the stub path;
    // always provided by `PaymentsModule` in the running app.
    @Optional() private readonly payments?: OnlinePaymentsService,
  ) {}

  /**
   * Enrol the **calling member** on `planId` (member self-checkout, the legacy
   * `POST /subscriptions` older app builds still call). The member is resolved from
   * the session — never a member id on the wire — mirroring
   * {@link SubscriptionFreezeService}. Fails with `403` when there is no member
   * session / the caller is not a member of this gym, and shares enrolment's
   * `404` / `409` failure modes (see {@link enroll}).
   *
   * The same purchase-mode policy as `POST /checkout` ({@link purchaseSelf}): stub →
   * unchanged `{ subscription }`; Flitt + paid plan → `{ subscription: null,
   * orderId, payment }` (nothing created until Flitt approves); Flitt + trial →
   * `{ subscription }` (provider `flitt`); no provider and no stub → `409
   * ONLINE_PAYMENTS_UNAVAILABLE`.
   */
  async enrollSelf(
    planId: string,
    returnTo?: PaymentReturnTarget,
    provider?: HostedPaymentProvider,
  ): Promise<SelfEnrollSubscriptionResponse> {
    const result = await this.purchase(planId, returnTo, undefined, provider);
    if (result.kind === 'enrolled') return result.response;
    return { subscription: null, orderId: result.orderId, payment: result.payment };
  }

  /**
   * The member's own purchase of a plan (`POST /checkout`, productType
   * `subscription`) — see {@link purchase}.
   */
  async purchaseSelf(
    planId: string,
    returnTo: PaymentReturnTarget | undefined,
    startDate?: string,
    provider?: HostedPaymentProvider,
  ): Promise<SelfPurchaseResult> {
    const result = await this.purchase(planId, returnTo, startDate, provider);
    if (result.kind === 'enrolled') {
      return { subscriptionId: result.response.subscription.id, orderId: null };
    }
    return { subscriptionId: null, orderId: result.orderId, payment: result.payment };
  }

  /**
   * The purchase-mode policy both member routes share:
   *
   * - `stub` mode: the instant enrolment, exactly as before.
   * - `hosted` mode, trial plan: the trial starts at once, to be paid by hand.
   * - `hosted` mode, paid plan: `409 ALREADY_SUBSCRIBED` if the member still holds
   *   this plan; otherwise a PENDING order for the first period (the plan's
   *   price, GEL only) and a hosted checkout. Nothing is created until the provider approves
   *   the payment — the capture runs `startSubscription` and re-checks the live slot
   *   (a member who subscribed meanwhile gets a NEEDS_REVIEW attempt, not a second
   *   subscription). A member who already has an unpaid start order for the SAME
   *   plan and start gets that order's checkout back instead of a second order.
   *
   * With `startDate` the membership begins that day (see {@link resolveStart}), so
   * the same plan may be bought again to follow the one still running.
   * - neither → `409 ONLINE_PAYMENTS_UNAVAILABLE` (from {@link resolvePurchaseMode}).
   */
  private async purchase(
    planId: string,
    returnTo: PaymentReturnTarget | undefined,
    startDate?: string,
    provider?: HostedPaymentProvider,
  ): Promise<
    | { kind: 'enrolled'; response: EnrollSubscriptionResponse }
    | { kind: 'payment'; orderId: string; payment: PaymentAction }
  > {
    const memberId = await this.requireCallerMembership();
    const gymId = this.requireGymId();
    const mode = await resolvePurchaseMode(this.payments, gymId, provider);
    const startsAt = await this.resolveStart(memberId, planId, startDate);
    if (mode.mode === 'stub') {
      return {
        kind: 'enrolled',
        response: this.announced(await this.enroll(memberId, planId, STUB_PROVIDER, startsAt)),
      };
    }

    const plan = await this.loadEnrollablePlan(this.prisma.client, planId);
    if (plan.trialDays > 0) {
      return {
        kind: 'enrolled',
        response: this.announced(
          await this.enroll(memberId, planId, mode.account.provider, startsAt),
        ),
      };
    }

    const running = await this.prisma.client.subscription.findFirst({
      where: { memberId, planId: plan.id, ...runningSubscriptionWhere(new Date()) },
      select: { id: true },
    });
    // A later start was already checked to come after it.
    if (running && !startsAt) throw this.alreadySubscribed();

    const payments = this.payments!;
    const open = await payments.findOpenOrder(
      gymId,
      memberId,
      (fulfilment) =>
        fulfilment.kind === 'subscription_start' &&
        fulfilment.planId === plan.id &&
        // An unpaid order from before the plan's price changed is not handed back.
        fulfilment.priceAmount === plan.priceAmount &&
        (fulfilment.startsAt ?? null) === (startsAt?.toISOString() ?? null),
    );
    if (open) {
      const payment = await payments.retry({
        gymId,
        orderId: open,
        memberId,
        returnTo,
        provider,
      });
      return { kind: 'payment', orderId: open, payment };
    }

    // The payment is attributed to the member's home branch — the same branch the
    // first-period invoice is stamped with (`InvoiceService.issue`).
    const member = await this.prisma.client.gymMember.findFirst({
      where: { id: memberId },
      select: { locationId: true },
    });
    const locationId = member?.locationId ?? null;

    try {
      const { orderId, payment } = await payments.begin(
        {
          gymId,
          memberId,
          purpose: 'subscription_start',
          fulfilment: {
            kind: 'subscription_start',
            planId: plan.id,
            planName: plan.name,
            priceAmount: plan.priceAmount,
            currency: plan.currency,
            interval: plan.interval,
            intervalCount: plan.intervalCount,
            oneTime: plan.oneTime,
            ...(startsAt ? { startsAt: startsAt.toISOString() } : {}),
          },
          description: plan.name,
          returnTo,
          order: {
            locationId,
            total: plan.priceAmount,
            currency: plan.currency,
            items: [{ label: plan.name, amount: plan.priceAmount }],
          },
          paymentLocationId: locationId,
          promo: null,
        },
        mode.account,
      );
      return { kind: 'payment', orderId, payment };
    } catch (error) {
      // A free (0-priced) plan is fulfilled inside `begin`'s own transaction.
      if (error instanceof FulfilmentConflictError) throw this.alreadySubscribed();
      throw error;
    }
  }

  /**
   * Enrol a **specific member** on `planId` (staff console,
   * `POST /admin/subscriptions/enroll`). `memberId` is validated to belong to the
   * caller's gym (the scoped `gymMember` lookup makes a cross-tenant id a `404
   * MEMBER_NOT_FOUND`) before enrolling. Shares enrolment's `404` / `409` failure
   * modes (see {@link enroll}). With `renewFrom` a member who still holds the plan
   * gets a second membership that follows it (see {@link renew}); with `startDate`
   * a separate membership begins that day (see {@link resolveStart}).
   */
  async enrollMember(
    memberId: string,
    planId: string,
    terms: MembershipSaleTerms = {},
  ): Promise<EnrollSubscriptionResponse> {
    return this.announced(await this.sellToMember(memberId, planId, terms));
  }

  /** Announce a committed sale's invoice, when it has one, and answer with the membership. */
  private announced({ subscription, invoice }: MembershipSale): EnrollSubscriptionResponse {
    if (invoice) this.invoices.announcePaid({ gymId: this.requireGymId() }, invoice);
    return { subscription };
  }

  /**
   * {@link enrollMember} for a sale that records its own order. The invoice comes
   * back with the membership and is NOT announced: the till links it to the order it
   * is about to write and announces it then, so a message about the payment can name
   * how it was paid.
   */
  async sellToMember(
    memberId: string,
    planId: string,
    { renewFrom, startDate, charged }: MembershipSaleTerms = {},
  ): Promise<MembershipSale> {
    const member = await this.prisma.client.gymMember.findFirst({
      where: { id: memberId },
      select: { id: true },
    });
    if (!member) {
      throw new NotFoundException({
        message: 'Member not found',
        code: 'MEMBER_NOT_FOUND',
      });
    }
    if (renewFrom) {
      const renewed = await this.renew(member.id, planId, new Date(renewFrom), charged);
      if (renewed) return renewed;
    }
    const startsAt = await this.resolveStart(member.id, planId, startDate);
    return this.enroll(member.id, planId, STUB_PROVIDER, startsAt, charged);
  }

  /**
   * The instant a membership bought for `startDate` (a day on the gym's calendar)
   * begins, or undefined for "now". `422 START_DATE_INVALID` for a past or far-off
   * day (the day a held one ends is never too far), `409 ALREADY_SUBSCRIBED` when the
   * member still holds the plan past that day. On the very day a held one ends the new
   * one begins the moment it does.
   */
  private async resolveStart(
    memberId: string,
    planId: string,
    startDate: string | undefined,
  ): Promise<Date | undefined> {
    if (!startDate) return undefined;
    const now = new Date();
    const [zone, running] = await Promise.all([
      this.gymZone(),
      this.prisma.client.subscription.findMany({
        where: { memberId, ...runningSubscriptionWhere(now) },
        select: { planId: true, currentPeriodEnd: true },
      }),
    ]);
    const held = running.map((sub) => ({ ...sub, day: zonedIsoDate(sub.currentPeriodEnd, zone) }));
    if (held.some((sub) => sub.planId === planId && sub.day > startDate)) {
      throw this.alreadySubscribed();
    }
    const ending = held.filter((sub) => sub.day === startDate);
    if (ending.length === 0) this.assertStartDay(startDate, zone, now);
    const start = new Date(
      Math.max(
        zonedDayStart(startDate, zone).getTime(),
        ...ending.map((sub) => sub.currentPeriodEnd.getTime()),
      ),
    );
    return start > now ? start : undefined;
  }

  private async gymZone(): Promise<string> {
    const gym = await this.prisma.client.gym.findFirst({
      where: { id: this.requireGymId() },
      select: { settings: true },
    });
    return gymSettingsStoredSchema.parse(gym?.settings ?? {}).locale.timezone;
  }

  private assertStartDay(startDate: string, zone: string, now: Date): void {
    const today = zonedIsoDate(now, zone);
    if (startDate < today || startDate > addZonedDays(today, MAX_START_DAYS_AHEAD, zone)) {
      throw new UnprocessableEntityException({
        message: 'The start date must be today or a day within the next year',
        code: START_DATE_INVALID_CODE,
      });
    }
  }

  /**
   * Move a membership bought for later to begin on another day, today included (it is
   * then in force at once). It keeps every period it was sold with and may not run
   * alongside another of the same plan: `409 ALREADY_SUBSCRIBED`. One that has begun
   * cannot be moved: `409 SUBSCRIPTION_ALREADY_STARTED`.
   */
  async changeStart(id: string, startDate: string): Promise<EnrollSubscriptionResponse> {
    const zone = await this.gymZone();
    try {
      return await this.prisma.client.$transaction(async (tx) => {
        const now = new Date();
        const sub = await tx.subscription.findFirst({
          where: { id, status: { in: [...LIVE_SUBSCRIPTION_STATUSES] } },
          select: { ...ENROLLED_SUBSCRIPTION_SELECT, memberId: true },
        });
        if (!sub) {
          throw new NotFoundException({
            message: 'Subscription not found',
            code: 'SUBSCRIPTION_NOT_FOUND',
          });
        }
        if (!isUpcoming(sub, now)) throw this.alreadyStarted();

        const others = await tx.subscription.findMany({
          where: { id: { not: id }, memberId: sub.memberId, ...runningSubscriptionWhere(now) },
          select: { planId: true, currentPeriodStart: true, currentPeriodEnd: true },
        });
        const ending = others.filter(
          (other) => zonedIsoDate(other.currentPeriodEnd, zone) === startDate,
        );
        if (ending.length === 0) this.assertStartDay(startDate, zone, now);
        const start = new Date(
          Math.max(
            now.getTime(),
            zonedDayStart(startDate, zone).getTime(),
            ...ending.map((other) => other.currentPeriodEnd.getTime()),
          ),
        );
        const end = movedPeriodEnd(sub, start);
        const overlaps = others.some(
          (other) =>
            sub.planId !== null &&
            other.planId === sub.planId &&
            other.currentPeriodStart < end &&
            other.currentPeriodEnd > start,
        );
        if (overlaps) throw this.alreadySubscribed();

        const { count } = await tx.subscription.updateMany({
          where: { id, currentPeriodStart: sub.currentPeriodStart, status: sub.status },
          data: { currentPeriodStart: start, currentPeriodEnd: end, scheduledFor: start },
        });
        if (count === 0) throw this.alreadyStarted();
        return {
          subscription: this.toEnrolled({
            ...sub,
            currentPeriodStart: start,
            currentPeriodEnd: end,
          }),
        };
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw this.alreadySubscribed();
      }
      throw error;
    }
  }

  /** The member's last running membership of the plan, one bought for later included. */
  private latestRunning(
    client: {
      subscription: Pick<TenantPrismaService['client']['subscription'], 'findFirst'>;
    },
    memberId: string,
    planId: string,
    now: Date,
  ) {
    return client.subscription.findFirst({
      where: { memberId, planId, ...runningSubscriptionWhere(now) },
      orderBy: { currentPeriodEnd: 'desc' },
      select: { id: true, status: true, currentPeriodEnd: true, provider: true },
    });
  }

  /** What selling `planId` to this member would follow, or null when it starts anew. */
  async previewRenewal(memberId: string, planId: string): Promise<SubscriptionRenewalPreview> {
    const plan = await this.loadEnrollablePlan(this.prisma.client, planId);
    const now = new Date();
    const [running, all] = await Promise.all([
      this.latestRunning(this.prisma.client, memberId, planId, now),
      this.prisma.client.subscription.findMany({
        where: { memberId, ...runningSubscriptionWhere(now) },
        orderBy: { currentPeriodEnd: 'desc' },
        select: { status: true, currentPeriodStart: true, currentPeriodEnd: true },
      }),
    ]);
    const held = {
      heldUntil: all[0]?.currentPeriodEnd.toISOString() ?? null,
      ...heldCounts(all, now),
    };
    if (!running) return { renewal: null, ...held };
    const next = nextManualPeriod(running.currentPeriodEnd, plan.interval, plan.intervalCount);
    return {
      renewal: {
        from: running.currentPeriodEnd.toISOString(),
        until: next.nextPeriodEnd.toISOString(),
      },
      ...held,
    };
  }

  /**
   * Sell the plan again to a member whose last membership of it ends at `periodEnd`: a
   * second membership, on the plan's terms of today, that begins then. `409 ALREADY_SUBSCRIBED` when the member holds the plan but
   * it ends at another time (someone extended it meanwhile, or the sale was sent
   * twice); `null` when they no longer hold it and a new one should start.
   */
  private async renew(
    memberId: string,
    planId: string,
    periodEnd: Date,
    charged?: number,
  ): Promise<MembershipSale | null> {
    const gymId = this.requireGymId();
    const renewed = await this.prisma.client.$transaction(async (tx) => {
      const plan = await this.loadEnrollablePlan(tx, planId);
      const now = new Date();
      const running = await this.latestRunning(tx, memberId, planId, now);
      if (!running) return null;
      if (running.currentPeriodEnd.getTime() !== periodEnd.getTime()) {
        throw this.alreadySubscribed();
      }
      const terms = {
        priceAmount: plan.priceAmount,
        currency: plan.currency,
        interval: plan.interval,
        intervalCount: plan.intervalCount,
      };
      const next = await continueSubscription(tx, this.invoices, {
        sub: { ...running, ...terms, gymId, memberId, planId, planName: plan.name },
        terms,
        oneTime: plan.oneTime,
        provider: running.provider,
        charged,
        now,
      });
      if (!next) throw this.alreadySubscribed();
      const row = await tx.subscription.findFirst({
        where: { id: next.subscriptionId },
        select: ENROLLED_SUBSCRIPTION_SELECT,
      });
      if (!row) throw new Error('The renewed subscription could not be read back');
      return { row, invoice: next.invoice };
    });
    if (!renewed) return null;
    return { subscription: this.toEnrolled(renewed.row), invoice: renewed.invoice };
  }

  /**
   * Create a live {@link Subscription} for `memberId` from `planId`, in a single
   * interactive transaction so the "does this member already have a live
   * subscription?" read and the insert stay consistent under concurrency.
   *
   * Failure modes: `404 SUBSCRIPTION_PLAN_NOT_FOUND` (unknown / cross-tenant plan),
   * `409 SUBSCRIPTION_PLAN_INACTIVE` (a deactivated plan may not be enrolled on),
   * and `409 ALREADY_SUBSCRIBED` (the member still holds this plan — a FROZEN
   * subscription to it, or a live one whose period has not ended; other plans may
   * run alongside). The last is enforced both by the pre-check in
   * `startSubscription` and, as the ultimate guard against a race, by the partial
   * unique index on `(gymId, memberId, planId) WHERE status IN (live)` — a
   * concurrent second enrolment hits it and is mapped to the same `409`.
   */
  private async enroll(
    memberId: string,
    planId: string,
    provider: string = STUB_PROVIDER,
    startsAt?: Date,
    charged?: number,
  ): Promise<MembershipSale> {
    const gymId = this.requireGymId();

    const { row, invoice } = await this.prisma.client.$transaction(async (tx) => {
      const plan = await this.loadEnrollablePlan(tx, planId);

      // A plan with `trialDays > 0` starts the member in a free TRIAL that runs a
      // fixed number of days; the recurring-billing job's first charge at trial end
      // (or, for a manually paid subscription, the member's own payment) converts it
      // to ACTIVE. Otherwise enrolment is a normal ACTIVE membership whose first paid
      // period starts now and mints its invoice in this same transaction. Either way
      // the plan's price/currency/interval are snapshotted. The live-slot check, the
      // period arithmetic and the invoice live in the shared `startSubscription`, which
      // the Flitt capture of a `subscription_start` order runs too.
      try {
        const started = await startSubscription(tx, this.invoices, {
          gymId,
          memberId,
          planId: plan.id,
          planName: plan.name,
          priceAmount: plan.priceAmount,
          currency: plan.currency,
          interval: plan.interval,
          intervalCount: plan.intervalCount,
          oneTime: plan.oneTime,
          trialDays: plan.trialDays,
          provider,
          charged,
          now: new Date(),
          startsAt,
        });
        const created = await tx.subscription.findFirst({
          where: { id: started.subscriptionId },
          select: ENROLLED_SUBSCRIPTION_SELECT,
        });
        if (!created) throw new Error('The enrolled subscription could not be read back');
        return { row: created, invoice: started.invoice };
      } catch (error) {
        // The partial unique index is the race-safe backstop for the pre-check: a
        // concurrent enrolment that slipped between the read and the insert reads
        // identically to the checked case.
        if (error instanceof AlreadySubscribedError) throw this.alreadySubscribed();
        throw error;
      }
    });

    // Returned, not announced: the caller does it once everything it writes has
    // committed, so a rolled-back enrolment never fires a payment message.
    return { subscription: this.toEnrolled(row), invoice };
  }

  /**
   * Resolve the calling user's membership in the current gym — the subscription's
   * owner. Mirrors {@link SubscriptionFreezeService.requireCallerMembership}: the
   * session must carry a user and that user must be a member of this gym.
   */
  private async requireCallerMembership(): Promise<string> {
    const userId = this.tenant.userId;
    if (!userId) {
      throw new ForbiddenException({
        message: 'A member session is required to enrol in a subscription',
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
   * The plan a member may be enrolled on: `404 SUBSCRIPTION_PLAN_NOT_FOUND` for an
   * unknown / cross-tenant plan, `409 SUBSCRIPTION_PLAN_INACTIVE` for a retired one.
   * Takes the client so it runs inside the enrolment transaction too.
   */
  private async loadEnrollablePlan(
    client: EnrollablePlanClient,
    planId: string,
  ): Promise<EnrollablePlan> {
    const plan = await client.subscriptionPlan.findFirst({
      where: { id: planId },
      select: ENROLLABLE_PLAN_SELECT,
    });
    if (!plan) {
      throw new NotFoundException({
        message: 'Subscription plan not found',
        code: 'SUBSCRIPTION_PLAN_NOT_FOUND',
      });
    }
    if (plan.status === SubscriptionPlanStatus.INACTIVE) {
      throw new ConflictException({
        message: 'This subscription plan is not available for enrolment',
        code: 'SUBSCRIPTION_PLAN_INACTIVE',
      });
    }
    return plan;
  }

  private requireGymId(): string {
    const gymId = this.tenant.gymId;
    if (!gymId) {
      throw new ForbiddenException({
        message: 'Tenant scope is required to enrol a subscription',
        code: 'TENANT_CONTEXT_MISSING',
      });
    }
    return gymId;
  }

  /** `409` for a member who still holds the plan they are buying. */
  private alreadySubscribed(): ConflictException {
    return new ConflictException({
      message: 'This member already has an active subscription to this plan',
      code: 'ALREADY_SUBSCRIBED',
    });
  }

  /** `409` for moving the start of a membership that is already in force. */
  private alreadyStarted(): ConflictException {
    return new ConflictException({
      message: 'This membership has already started',
      code: SUBSCRIPTION_ALREADY_STARTED_CODE,
    });
  }

  /** Project a created row to the wire {@link EnrolledSubscription}. */
  private toEnrolled(row: EnrolledSubscriptionRecord): EnrolledSubscription {
    return {
      id: row.id,
      status: row.status,
      planId: row.planId,
      planName: row.plan?.name ?? null,
      priceAmount: row.priceAmount,
      currency: row.currency,
      interval: row.interval,
      intervalCount: row.intervalCount,
      currentPeriodStart: row.currentPeriodStart.toISOString(),
      currentPeriodEnd: row.currentPeriodEnd.toISOString(),
      cancelAtPeriodEnd: row.cancelAtPeriodEnd,
      createdAt: row.createdAt.toISOString(),
    };
  }
}
