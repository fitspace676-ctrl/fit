import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import {
  DEFAULT_FREEZE_DAYS_PER_PERIOD,
  InvoiceStatus,
  LIVE_SUBSCRIPTION_STATUSES,
  Prisma,
  isLiveStatus,
  subscriptionInvoiceDescription,
  SubscriptionStatus,
  type SubscriptionInterval,
} from '@fit/db';
import {
  gymSettingsStoredSchema,
  ONLINE_PAYMENTS_UNAVAILABLE_CODE,
  SUBSCRIPTION_NOT_PAYABLE_CODE,
  type GetMeSubscriptionResponse,
  type HostedPaymentProvider,
  type MeInvoice,
  type MeSubscription,
  type MeSubscriptionPayment,
  type PaySubscriptionResponse,
  type PaymentReturnTarget,
} from '@fit/types';
import { TenantPrismaService } from '../common/prisma/tenant-prisma.service';
import { TenantContext } from '../common/tenant/tenant.context';
import {
  FulfilmentConflictError,
  OnlinePaymentsService,
} from '../payments/online-payments.service';
import type { OrderFulfilment } from '../payments/order-fulfilment';
import {
  MANUAL_PAY_PROVIDERS,
  nextManualPeriod,
  currentFirst,
  RENEWAL_TERMS_SELECT,
  renewalTerms,
  runningSubscriptionWhere,
  type SubscriptionTerms,
} from '../subscriptions/subscription-periods';

/** How many of the member's most recent invoices the billing-history read returns. */
const INVOICE_HISTORY_LIMIT = 50;

/** The columns projected off an {@link Invoice} for the member's billing-history row. */
const ME_INVOICE_SELECT = {
  id: true,
  number: true,
  issuedAt: true,
  amount: true,
  currency: true,
  status: true,
} satisfies Prisma.InvoiceSelect;

type MeInvoiceRecord = Prisma.InvoiceGetPayload<{ select: typeof ME_INVOICE_SELECT }>;

/** The plan's name, its freeze allowance and what its next period costs today. */
const ME_PLAN_SELECT = {
  ...RENEWAL_TERMS_SELECT,
  name: true,
  freezeDaysPerPeriod: true,
} satisfies Prisma.SubscriptionPlanSelect;

type MeSubscriptionRecord = Prisma.SubscriptionGetPayload<{
  include: { plan: { select: typeof ME_PLAN_SELECT } };
}>;

/**
 * Member-facing read of the caller's own membership (`GET /me/subscription`).
 *
 * Runs on the tenant-scoped Prisma client, so the `gymMember` / `subscription` /
 * `invoice` lookups are auto-constrained to the caller's gym; the subscription is
 * pinned to the caller's resolved membership, never an id off the wire (mirroring
 * {@link SubscriptionFreezeService}). The response pairs the current membership (or
 * `null`) with the caller's billing history (their {@link Invoice}s, newest first, T5.9)
 * — so a member with no live subscription still sees what they were charged, and one
 * who never subscribed is the empty `{ subscription: null, invoices: [] }`.
 */
@Injectable()
export class MeSubscriptionService {
  constructor(
    private readonly prisma: TenantPrismaService,
    private readonly tenant: TenantContext,
    // Optional so the specs that build this by hand need not pass it; provided by
    // `PaymentsModule` in the running app. Without it nothing is payable online.
    @Optional() private readonly payments?: OnlinePaymentsService,
  ) {}

  /** The caller's current membership + billing history (most recent first). */
  async getMySubscription(): Promise<GetMeSubscriptionResponse> {
    const userId = this.tenant.userId;
    if (!userId) {
      throw new ForbiddenException({
        message: 'A member session is required',
        code: 'MEMBER_SESSION_REQUIRED',
      });
    }

    const member = await this.prisma.client.gymMember.findFirst({
      where: { userId },
      select: { id: true, joinedAt: true },
    });
    if (!member) {
      return { subscription: null, invoices: [] };
    }
    const memberId = member.id;

    // The member's billing history (T5.9) — every invoice raised for them, newest
    // first — surfaced whether or not they currently hold a live subscription, so a
    // lapsed/cancelled member still sees what they were charged.
    const invoices = await this.listInvoices(member.id);

    const now = new Date();
    const running = currentFirst(
      await this.prisma.client.subscription.findMany({
        where: { memberId, ...runningSubscriptionWhere(now) },
        orderBy: { currentPeriodEnd: 'desc' },
        include: { plan: { select: ME_PLAN_SELECT } },
      }),
      now,
    );
    const newest =
      running[0] ??
      asOver(
        await this.prisma.client.subscription.findFirst({
          where: { memberId },
          orderBy: { createdAt: 'desc' },
          include: { plan: { select: ME_PLAN_SELECT } },
        }),
      );
    if (!newest) {
      return { subscription: null, subscriptions: [], invoices };
    }

    const freezeBounds = await this.freezeBounds();
    const toMe = (sub: MeSubscriptionRecord) =>
      this.toMeSubscription(
        memberId,
        member.joinedAt,
        sub,
        hasSuccessor(sub, running),
        freezeBounds,
      );
    return {
      subscription: await toMe(newest),
      subscriptions: await Promise.all(running.map(toMe)),
      invoices,
    };
  }

  private async toMeSubscription(
    memberId: string,
    joinedAt: Date,
    subscription: MeSubscriptionRecord,
    followed: boolean,
    freezeBounds: { minFreezeDays: number; maxFreezeDays: number },
  ): Promise<MeSubscription> {
    // The plan's freeze allowance and this period's committed usage, so the
    // Membership screen can show "N days remaining" and pre-empt the server's
    // 422 EXCEEDS_FREEZE_ALLOWANCE. A plan-less subscription falls back to the
    // schema default the freeze service also assumes.
    const freezeDaysPerPeriod =
      subscription.plan?.freezeDaysPerPeriod ?? DEFAULT_FREEZE_DAYS_PER_PERIOD;
    const freezeDaysUsed = subscription.freezeDaysUsed;
    const freezeDaysRemaining = Math.max(0, freezeDaysPerPeriod - freezeDaysUsed);

    return {
      id: subscription.id,
      status: subscription.status,
      planId: subscription.planId,
      planName: subscription.plan?.name ?? null,
      priceAmount: subscription.priceAmount,
      currency: subscription.currency,
      interval: subscription.interval,
      intervalCount: subscription.intervalCount,
      currentPeriodStart: subscription.currentPeriodStart.toISOString(),
      currentPeriodEnd: subscription.currentPeriodEnd.toISOString(),
      cancelAtPeriodEnd: subscription.cancelAtPeriodEnd,
      frozenAt: subscription.frozenAt ? subscription.frozenAt.toISOString() : null,
      frozenUntil: subscription.frozenUntil ? subscription.frozenUntil.toISOString() : null,
      freezeDaysPerPeriod,
      freezeDaysUsed,
      freezeDaysRemaining,
      freezeMinDays: freezeBounds.minFreezeDays,
      freezeMaxDays: freezeBounds.maxFreezeDays,
      memberSince: joinedAt.toISOString(),
      payment: await this.paymentState(memberId, subscription, followed),
    };
  }

  /** The gym's per-freeze bounds the freeze flow enforces on a member freeze. */
  private async freezeBounds(): Promise<{ minFreezeDays: number; maxFreezeDays: number }> {
    const gym = await this.prisma.client.gym.findFirst({
      where: { id: this.tenant.gymId },
      select: { settings: true },
    });
    const { minFreezeDays, maxFreezeDays } = gymSettingsStoredSchema.parse(
      gym?.settings ?? {},
    ).freeze;
    return { minFreezeDays, maxFreezeDays };
  }

  async payNextPeriod(
    returnTo: PaymentReturnTarget,
    subscriptionId?: string,
    provider?: HostedPaymentProvider,
  ): Promise<PaySubscriptionResponse> {
    const memberId = await this.requireCallerMembership();
    const gymId = this.tenant.gymId;

    const sub = await this.prisma.client.subscription.findFirst({
      where: {
        memberId,
        status: { in: [...LIVE_SUBSCRIPTION_STATUSES] },
        ...(subscriptionId ? { id: subscriptionId } : {}),
      },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        planId: true,
        status: true,
        provider: true,
        cancelAtPeriodEnd: true,
        currentPeriodEnd: true,
        priceAmount: true,
        currency: true,
        interval: true,
        intervalCount: true,
        plan: { select: { name: true, ...RENEWAL_TERMS_SELECT } },
      },
    });
    if (!sub) {
      throw new NotFoundException({
        message: 'You have no membership to pay for',
        code: 'SUBSCRIPTION_NOT_FOUND',
      });
    }

    const followedBy = sub.planId
      ? await this.prisma.client.subscription.findFirst({
          where: {
            memberId,
            planId: sub.planId,
            id: { not: sub.id },
            status: { in: [...LIVE_SUBSCRIPTION_STATUSES] },
            currentPeriodStart: { gt: new Date() },
            currentPeriodEnd: { gt: sub.currentPeriodEnd },
          },
          select: { id: true },
        })
      : null;
    if (followedBy) {
      throw new ConflictException({
        message: 'The next period of this membership is already bought',
        code: SUBSCRIPTION_NOT_PAYABLE_CODE,
      });
    }

    const payments = this.payments;
    const mode = payments ? await payments.purchaseMode(gymId, provider) : null;
    if (!payments || mode?.mode !== 'hosted') {
      throw new ConflictException({
        message: 'This gym does not accept online payments right now',
        code: ONLINE_PAYMENTS_UNAVAILABLE_CODE,
      });
    }

    const terms = renewalTerms(sub);
    // One unpaid order per period and price: an open one is resumed (a live checkout handed
    // back, or a fresh attempt on the same order) — exactly the retry behaviour.
    const open = await payments.findOpenOrder(gymId, memberId, (fulfilment) =>
      isRenewalOf(fulfilment, sub, terms),
    );
    if (open) {
      return {
        payment: await payments.retry({ gymId, orderId: open, memberId, returnTo, provider }),
      };
    }

    const member = await this.prisma.client.gymMember.findFirst({
      where: { id: memberId },
      select: { locationId: true },
    });
    const locationId = member?.locationId ?? null;
    const label = subscriptionInvoiceDescription(
      sub.plan?.name ?? null,
      terms.interval,
      'renewal',
      terms.intervalCount,
    );
    try {
      const { payment } = await payments.begin(
        {
          gymId,
          memberId,
          purpose: 'subscription_renewal',
          fulfilment: {
            kind: 'subscription_renewal',
            subscriptionId: sub.id,
            periodEnd: sub.currentPeriodEnd.toISOString(),
            terms,
          },
          description: label,
          returnTo,
          order: {
            locationId,
            total: terms.priceAmount,
            currency: terms.currency,
            items: [{ label, amount: terms.priceAmount }],
          },
          paymentLocationId: locationId,
          promo: null,
        },
        mode.account,
      );
      return { payment };
    } catch (error) {
      // Only reachable for a 0-priced period, fulfilled inside `begin`.
      if (error instanceof FulfilmentConflictError) {
        throw new ConflictException({
          message: 'This membership cannot be paid online right now',
          code: SUBSCRIPTION_NOT_PAYABLE_CODE,
        });
      }
      throw error;
    }
  }

  /** The `payment` block of `GET /me/subscription` — see `MeSubscriptionPayment`. */
  private async paymentState(
    memberId: string,
    sub: {
      id: string;
      status: SubscriptionStatus;
      provider: string;
      currentPeriodEnd: Date;
      priceAmount: number;
      currency: string;
      interval: SubscriptionInterval;
      intervalCount: number;
      plan: Partial<SubscriptionTerms> | null;
    },
    followed: boolean,
  ): Promise<MeSubscriptionPayment> {
    const live = isLiveStatus(sub.status);
    const terms = renewalTerms(sub);
    const base = {
      amount: terms.priceAmount,
      currency: terms.currency,
      dueAt: live ? sub.currentPeriodEnd.toISOString() : null,
    };
    const gymId = this.tenant.gymId;
    const online =
      live && this.payments ? (await this.payments.hostedAccount(gymId)) !== null : false;
    // What follows this one is already bought: the last of them is the one to extend.
    // Any other running membership can be extended online, wherever it was bought; one
    // already paid by hand stays `manual` while the gym's payments are switched off.
    if (
      !live ||
      followed ||
      !this.payments ||
      (!online && !MANUAL_PAY_PROVIDERS.includes(sub.provider))
    ) {
      return {
        ...base,
        mode: live ? 'auto' : 'none',
        canPayNow: false,
        pendingOrderId: null,
      };
    }
    const next = nextManualPeriod(sub.currentPeriodEnd, terms.interval, terms.intervalCount);
    return {
      ...base,
      mode: 'manual',
      canPayNow: online,
      pendingOrderId: await this.payments.findOpenOrder(gymId, memberId, (fulfilment) =>
        isRenewalOf(fulfilment, sub, terms),
      ),
      nextPeriodStart: next.nextPeriodStart.toISOString(),
      nextPeriodEnd: next.nextPeriodEnd.toISOString(),
    };
  }

  /** The caller's own `GymMember` id: `403` without a member session / membership here. */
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
   * The caller's subscription invoices (T5.9), most recent first, capped at
   * {@link INVOICE_HISTORY_LIMIT}. Scoped to the member (and, by the tenant client, to
   * their gym); shop payments live under Orders, not here.
   */
  private async listInvoices(memberId: string): Promise<MeInvoice[]> {
    const rows = await this.prisma.client.invoice.findMany({
      // A cancelled invoice asks nothing of the member, and installed apps do not
      // know the status.
      where: { memberId, status: { not: InvoiceStatus.CANCELLED } },
      orderBy: { createdAt: 'desc' },
      take: INVOICE_HISTORY_LIMIT,
      select: ME_INVOICE_SELECT,
    });
    return rows.map(toMeInvoice);
  }
}

/**
 * A cancelled membership as the member's apps should read it: over, since the day it was
 * cancelled. They take `CANCELED` for one still paid up to its period end, which ours
 * never is, and would show a membership that no longer opens the door.
 */
function asOver(sub: MeSubscriptionRecord | null): MeSubscriptionRecord | null {
  if (sub?.status !== SubscriptionStatus.CANCELED) return sub;
  const { canceledAt, currentPeriodEnd } = sub;
  return {
    ...sub,
    status: SubscriptionStatus.EXPIRED,
    currentPeriodEnd: canceledAt && canceledAt < currentPeriodEnd ? canceledAt : currentPeriodEnd,
  };
}

/** Whether the same plan is already bought again to follow `sub`. */
function hasSuccessor(sub: MeSubscriptionRecord, running: MeSubscriptionRecord[]): boolean {
  return running.some(
    (other) =>
      other.id !== sub.id &&
      sub.planId !== null &&
      other.planId === sub.planId &&
      other.currentPeriodEnd > sub.currentPeriodEnd,
  );
}

/** Whether `fulfilment` pays the period after `sub`'s current one, at what it costs today. */
function isRenewalOf(
  fulfilment: OrderFulfilment,
  sub: SubscriptionTerms & { id: string; currentPeriodEnd: Date },
  terms: SubscriptionTerms,
): boolean {
  if (fulfilment.kind !== 'subscription_renewal' || fulfilment.subscriptionId !== sub.id) {
    return false;
  }
  const sold = fulfilment.terms ?? sub;
  return (
    new Date(fulfilment.periodEnd).getTime() === sub.currentPeriodEnd.getTime() &&
    sold.priceAmount === terms.priceAmount &&
    sold.interval === terms.interval &&
    sold.intervalCount === terms.intervalCount
  );
}

/** Project an {@link Invoice} row to the member-facing {@link MeInvoice} wire shape. */
function toMeInvoice(row: MeInvoiceRecord): MeInvoice {
  return {
    id: row.id,
    number: row.number,
    date: row.issuedAt.toISOString(),
    amount: row.amount,
    currency: row.currency,
    // The Prisma `InvoiceStatus` enum shares its member-relevant values with the wire
    // schema; CANCELLED, the one it lacks, is never read here (see `listInvoices`).
    status: row.status as MeInvoice['status'],
  };
}
