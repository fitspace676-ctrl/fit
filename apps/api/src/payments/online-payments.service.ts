import { randomUUID } from 'node:crypto';
import {
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import {
  AutomationTriggerType,
  OrderStatus,
  PaymentAttemptStatus,
  PaymentStatus,
  StockMovementReason,
  isLiveStatus,
  type PaymentAttempt as AttemptRow,
  type Prisma,
} from '@fit/db';
import {
  HOSTED_PAYMENT_PROVIDERS,
  gymSettingsStoredSchema,
  isHostedPaymentProvider,
  ONLINE_PAYMENTS_UNAVAILABLE_CODE,
  PAYMENT_CLIENT_OUTDATED_CODE,
  ORDER_NOT_PAYABLE_CODE,
  PAYMENT_IN_PROGRESS_CODE,
  PAYMENT_PROVIDER_UNAVAILABLE_CODE,
  type HostedPaymentProvider,
  type PaymentAction,
  type PaymentReturnTarget,
} from '@fit/types';
import { AutomationExecutorService } from '../automation/automation-executor.service';
import { InvoiceService, type IssuedInvoice } from '../billing/invoice.service';
import { buildMemberUrl } from '../common/console-url';
import { env, onlinePaymentsStubEnabled } from '../config/env';
import { verifyBogSignature } from '../integrations/bog/bog-signature';
import { verifyFlittSignature, type FlittParams } from '../integrations/flitt/flitt-signature';
import { IntegrationsService } from '../integrations/integrations.service';
import { PromoRedemptionService, type ResolvedPromo } from '../marketing/promo-redemption.service';
import { dispatchSaleAutomation } from '../orders/order-automation';
import { PrismaService } from '../prisma/prisma.service';
import { applyOrderStockMovements, type OrderStockLine } from '../products/order-stock';
import {
  AlreadySubscribedError,
  continueSubscription,
  pushUpcoming,
  runningSubscriptionWhere,
  startSubscription,
} from '../subscriptions/subscription-periods';
import { mintCreditPack, parseFulfilment, type OrderFulfilment } from './order-fulfilment';
import { isLiveAttempt } from './order-payment-state';
import {
  GatewayOrderNotFoundError,
  PaymentGateways,
  type GatewayStatus,
  type PaymentAccount,
} from './payment-gateways';

/** How long a hosted checkout accepts payment (sent to the provider). */
export const CHECKOUT_LIFETIME_SECONDS = 30 * 60;

/** How a purchase must be paid for at this gym right now. */
export type PurchaseMode = { mode: 'hosted'; account: PaymentAccount } | { mode: 'stub' };

/** Everything needed to place an online-paid order. Prices are server-resolved. */
export interface OnlinePurchaseSpec {
  gymId: string;
  memberId: string | null;
  purpose: OrderFulfilment['kind'];
  fulfilment: OrderFulfilment;
  /** Human product name for the provider's `order_desc` (gym name is prefixed). */
  description: string;
  /**
   * Where the provider sends the buyer back. `undefined` is a client that
   * predates online payments: {@link OnlinePaymentsService.begin} refuses it when
   * a checkout would have to be opened.
   */
  returnTo: PaymentReturnTarget | undefined;
  order: {
    packageId?: string | null;
    locationId?: string | null;
    total: number;
    currency: string;
    memberDiscountPercent?: number;
    memberDiscountAmount?: number;
    fulfillment?: Prisma.OrderCreateInput['fulfillment'];
    deliveryAddress?: string | null;
    items: Prisma.OrderItemCreateWithoutOrderInput[];
  };
  /** The branch the payment row is attributed to (mirrors the order's, or null). */
  paymentLocationId: string | null;
  /** A resolved promo, reserved with the order and released if it is abandoned. */
  promo: (ResolvedPromo & { discount: number }) | null;
  /** Shop lines whose stock is drawn down (reserved) with the order. */
  stockItems?: OrderStockLine[];
  /** A shop cart emptied once the buyer has a checkout to pay on. */
  cartId?: string;
}

/** What one settle call concluded — for callers that care (tests, logs). */
export type SettleOutcome =
  | { kind: 'unknown' }
  | { kind: 'final'; status: PaymentAttemptStatus }
  | { kind: 'unverifiable' }
  | { kind: 'unreachable' }
  | { kind: 'waiting'; providerStatus: string }
  | { kind: 'captured' }
  | { kind: 'failed'; status: PaymentAttemptStatus }
  | { kind: 'needs_review'; reason: string };

/**
 * Thrown inside the capture transaction when the paid-for grant can no longer be
 * honoured (the member subscribed meanwhile, the period was already paid). The
 * transaction rolls back — nothing is granted, the order stays as it was — and the
 * attempt is parked NEEDS_REVIEW for staff to reverse, like `order_not_pending`.
 */
export class FulfilmentConflictError extends Error {
  constructor(readonly reason: string) {
    super(`Fulfilment conflict: ${reason}`);
    this.name = 'FulfilmentConflictError';
  }
}

/** Who a paid order is granted to, and the provider it was paid through. */
interface FulfilTarget {
  gymId: string;
  memberId: string | null;
  orderId: string;
  provider: string;
}

/** What a committed fulfilment still has to announce (after the transaction). */
interface FulfilmentEffects {
  invoice: IssuedInvoice | null;
  renewedSubscriptionId: string | null;
}

const NO_EFFECTS: FulfilmentEffects = { invoice: null, renewedSubscriptionId: null };

/** Callback verdict → HTTP status the webhook replies with. */
export type CallbackVerdict = 'accepted' | 'bad_request' | 'unknown_order';

/**
 * Per-gym online payments on a provider's hosted page (Flitt, Bank of Georgia) —
 * see `docs/adr/payment-provider.md`, "Per-gym Flitt flow" and "Bank of Georgia".
 *
 * - {@link begin} places a PENDING order + PENDING payment + one attempt and
 *   opens a checkout. Nothing is granted.
 * - {@link settleAttempt} is the ONLY place an attempt (and so an order) changes
 *   state. It asks the provider for the authoritative status with the gym's own
 *   credentials and applies it in one transaction behind a conditional claim, so
 *   the callback, the browser return, the member's sync and the sweep can all
 *   race it and the product is granted once.
 * - {@link abandonOrder} cancels an unpaid order, returning its reserved stock and
 *   promo redemption.
 *
 * Runs on the unscoped {@link PrismaService} with an explicit `gymId` on every
 * query: the webhook, the browser return and the sweep have no tenant in scope.
 */
@Injectable()
export class OnlinePaymentsService {
  private readonly logger = new Logger(OnlinePaymentsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly integrations: IntegrationsService,
    private readonly gateways: PaymentGateways,
    private readonly promos: PromoRedemptionService,
    private readonly automation: AutomationExecutorService,
    // Stateless (it works on the caller's transaction); optional so the specs that
    // build this service by hand need not pass it. Wired by `InvoiceModule`.
    @Optional() private readonly invoices: InvoiceService = new InvoiceService(),
  ) {}

  // ── Policy ──────────────────────────────────────────────────────────────

  /**
   * How a package / credit-pack purchase is paid at `gymId`: through the gym's
   * active provider ({@link hostedAccount}), else the instant stub where
   * `ONLINE_PAYMENTS_STUB` allows it, else `409 ONLINE_PAYMENTS_UNAVAILABLE`.
   */
  async purchaseMode(gymId: string, provider?: HostedPaymentProvider): Promise<PurchaseMode> {
    const account = await this.hostedAccount(gymId, provider);
    if (account) return { mode: 'hosted', account };
    if (onlinePaymentsStubEnabled()) return { mode: 'stub' };
    throw onlinePaymentsUnavailable();
  }

  /**
   * The account a new payment goes through: the one the buyer chose, else the gym's
   * first active one (clients that predate the choice send none). `null` when the gym
   * has none — the shop basket then keeps pay-at-pickup. A chosen provider the gym
   * has since switched off is refused, never swapped for another behind the buyer.
   */
  async hostedAccount(
    gymId: string,
    provider?: HostedPaymentProvider,
  ): Promise<PaymentAccount | null> {
    const accounts = await this.integrations.getActivePaymentAccounts(gymId);
    if (!provider || accounts.length === 0) return accounts[0] ?? null;
    const chosen = accounts.find((account) => account.provider === provider);
    if (!chosen) throw onlinePaymentsUnavailable('provider');
    return chosen;
  }

  // ── Starting a payment ──────────────────────────────────────────────────

  /**
   * Place an online-paid order and open its first checkout. The order, its
   * PENDING payment, its first attempt, the promo reservation and (shop) the
   * stock draw-down commit together; the provider is called after the commit so no
   * transaction is held open across the network. If it cannot open the
   * checkout the order is abandoned at once — stock and promo returned, nothing
   * paid — and a `503 PAYMENT_PROVIDER_UNAVAILABLE` is raised.
   *
   * A fully discounted order (total 0) has nothing to charge: it is paid and
   * fulfilled in the same transaction and reported as `status: 'paid'`.
   */
  async begin(
    spec: OnlinePurchaseSpec,
    account: PaymentAccount,
  ): Promise<{ orderId: string; payment: PaymentAction }> {
    const { gymId, memberId } = spec;
    const total = spec.order.total;
    if (total > 0 && spec.order.currency !== 'GEL') {
      // Merchants here settle in GEL; refusing beats charging a wrong currency.
      throw onlinePaymentsUnavailable('currency');
    }

    const free = total <= 0;
    const returnTo = spec.returnTo;
    // Before anything is written: a client that cannot follow a checkout must not
    // leave an unpaid order (and reserved stock) behind while showing "bought".
    if (!free && !returnTo) throw clientOutdated();

    const attemptId = randomUUID();
    const expiresAt = new Date(Date.now() + CHECKOUT_LIFETIME_SECONDS * 1000);

    let freeEffects: FulfilmentEffects = NO_EFFECTS;
    const orderId = await this.prisma.client.$transaction(async (tx) => {
      const order = await tx.order.create({
        data: {
          gymId,
          memberId,
          packageId: spec.order.packageId ?? null,
          locationId: spec.order.locationId ?? null,
          total: Math.max(0, total),
          currency: spec.order.currency,
          memberDiscountPercent: spec.order.memberDiscountPercent ?? 0,
          memberDiscountAmount: spec.order.memberDiscountAmount ?? 0,
          ...(spec.order.fulfillment ? { fulfillment: spec.order.fulfillment } : {}),
          deliveryAddress: spec.order.deliveryAddress ?? null,
          status: free ? OrderStatus.PAID : OrderStatus.PENDING,
          items: { create: spec.order.items },
          statusEvents: {
            create: free
              ? [{ status: OrderStatus.PENDING }, { status: OrderStatus.PAID }]
              : [{ status: OrderStatus.PENDING }],
          },
        },
        select: { id: true },
      });

      if (spec.stockItems?.length) {
        await applyOrderStockMovements(tx, {
          gymId,
          orderId: order.id,
          reason: StockMovementReason.SALE,
          items: spec.stockItems,
        });
      }
      if (spec.promo) {
        // Reserved now and released if the order is abandoned: the usage cap is
        // decided BEFORE the buyer is charged, never after.
        await this.promos.consume(tx, { ...spec.promo, gymId, memberId, orderId: order.id });
      }

      const payment = await tx.payment.create({
        data: {
          gymId,
          orderId: order.id,
          amount: Math.max(0, total),
          currency: spec.order.currency,
          locationId: spec.paymentLocationId,
          status: free ? PaymentStatus.CAPTURED : PaymentStatus.PENDING,
          provider: account.provider,
        },
        select: { id: true },
      });

      if (free) {
        // A conflict here (`FulfilmentConflictError`) rolls the whole order back
        // and reaches the caller, which maps it to its own 409.
        freeEffects = await this.fulfil(
          tx,
          { gymId, memberId, orderId: order.id, provider: account.provider },
          spec.fulfilment,
        );
      } else {
        await tx.paymentAttempt.create({
          data: {
            id: attemptId,
            gymId,
            orderId: order.id,
            paymentId: payment.id,
            provider: account.provider,
            merchantId: account.merchantId,
            providerOrderId: attemptId,
            amount: total,
            currency: spec.order.currency,
            purpose: spec.purpose,
            fulfilment: spec.fulfilment,
            returnTo: returnTo!,
            expiresAt,
          },
        });
      }
      if (free && spec.cartId) {
        await tx.cart.deleteMany({ where: { id: spec.cartId, gymId } });
      }
      return order.id;
    });

    if (free) {
      this.announce(gymId, freeEffects);
      dispatchSaleAutomation(this.automation, null, { gymId, orderId, memberId, paid: true });
      return {
        orderId,
        payment: { status: 'paid', orderId, checkoutUrl: null, expiresAt: null },
      };
    }

    const checkoutUrl = await this.openCheckout(account, {
      attemptId,
      gymId,
      orderId,
      amount: total,
      description: spec.description,
    }).catch(async (error: unknown) => {
      await this.markAttempt(attemptId, PaymentAttemptStatus.CANCELLED, 'open_failed');
      await this.abandonOrder(gymId, orderId).catch(() => false);
      throw providerUnavailable(error);
    });

    if (spec.cartId) {
      // Only now: a buyer whose checkout could not be opened keeps their basket.
      await this.prisma.client.cart.deleteMany({ where: { id: spec.cartId, gymId } });
    }
    return {
      orderId,
      payment: {
        status: 'requires_action',
        orderId,
        checkoutUrl,
        expiresAt: expiresAt.toISOString(),
      },
    };
  }

  /**
   * `POST /checkout/:orderId/payment/retry` — a fresh checkout for one of the
   * member's own still-pending online orders. An attempt that is still live is
   * handed back instead of opening a second one, so a buyer can never hold two
   * payable checkouts for one order — also when they ask for another provider. A
   * failure to reach the provider leaves the order
   * pending (the member may try again) and raises `503`.
   */
  async retry(input: {
    gymId: string;
    orderId: string;
    memberId: string;
    returnTo: PaymentReturnTarget | undefined;
    /** The provider the buyer chose; the order's own (while active) when absent. */
    provider?: HostedPaymentProvider;
  }): Promise<PaymentAction> {
    const { gymId, orderId } = input;
    const order = await this.loadOwnOrder(gymId, orderId, input.memberId);
    if (order.status === OrderStatus.PAID) {
      return { status: 'paid', orderId, checkoutUrl: null, expiresAt: null };
    }
    const returnTo = input.returnTo;
    // A client that cannot follow a checkout is never handed one (see `begin`).
    if (!returnTo) throw clientOutdated();
    if (order.status !== OrderStatus.PENDING || !isHostedPaymentProvider(order.payment?.provider)) {
      throw notPayable();
    }
    if (order.paymentAttempts.some((a) => a.status === PaymentAttemptStatus.NEEDS_REVIEW)) {
      // Money may already have moved for this order; staff resolve it first.
      throw paymentInProgress();
    }

    // Settle whatever is still open first — it may already be paid.
    for (const attempt of order.paymentAttempts) {
      if (attempt.status !== PaymentAttemptStatus.PENDING) continue;
      if (isLiveAttempt(attempt)) {
        return {
          status: 'requires_action',
          orderId,
          checkoutUrl: attempt.checkoutUrl,
          expiresAt: attempt.expiresAt.toISOString(),
        };
      }
      await this.settleAttempt(attempt.id);
    }

    const account = await this.retryAccount(gymId, input.provider, order.payment?.provider);
    const template = order.paymentAttempts[0];
    if (!template || !order.payment) throw notPayable();

    const attemptId = randomUUID();
    const expiresAt = new Date(Date.now() + CHECKOUT_LIFETIME_SECONDS * 1000);
    const created = await this.prisma.client.$transaction(async (tx) => {
      // Lock the order row: an abandon (or a parallel retry) serialises behind this.
      const locked = await tx.order.updateMany({
        where: { id: orderId, gymId, status: OrderStatus.PENDING },
        data: { updatedAt: new Date() },
      });
      if (locked.count === 0) return 'not_payable' as const;
      const open = await tx.paymentAttempt.count({
        where: {
          orderId,
          gymId,
          status: { in: [PaymentAttemptStatus.PENDING, PaymentAttemptStatus.NEEDS_REVIEW] },
        },
      });
      if (open > 0) return 'in_progress' as const;
      await tx.payment.updateMany({
        where: {
          id: order.payment!.id,
          gymId,
          status: { in: [PaymentStatus.FAILED, PaymentStatus.PENDING] },
        },
        data: { status: PaymentStatus.PENDING, provider: account.provider },
      });
      await tx.paymentAttempt.create({
        data: {
          id: attemptId,
          gymId,
          orderId,
          paymentId: order.payment!.id,
          provider: account.provider,
          merchantId: account.merchantId,
          providerOrderId: attemptId,
          amount: order.payment!.amount,
          currency: order.payment!.currency,
          purpose: template.purpose,
          fulfilment: template.fulfilment ?? undefined,
          returnTo,
          expiresAt,
        },
      });
      return 'created' as const;
    });
    if (created === 'not_payable') {
      const now = await this.loadOwnOrder(gymId, orderId, input.memberId);
      if (now.status === OrderStatus.PAID) {
        return { status: 'paid', orderId, checkoutUrl: null, expiresAt: null };
      }
      throw notPayable();
    }
    if (created === 'in_progress') throw paymentInProgress();

    const checkoutUrl = await this.openCheckout(account, {
      attemptId,
      gymId,
      orderId,
      amount: order.payment.amount,
      description: order.items[0]?.label ?? 'Order',
    }).catch(async (error: unknown) => {
      await this.markAttempt(attemptId, PaymentAttemptStatus.CANCELLED, 'open_failed');
      throw providerUnavailable(error);
    });
    return {
      status: 'requires_action',
      orderId,
      checkoutUrl,
      expiresAt: expiresAt.toISOString(),
    };
  }

  // ── Settling ────────────────────────────────────────────────────────────

  /**
   * The one place a payment attempt changes state. Idempotent and safe to call
   * concurrently from the callback, the browser return, the member's sync and the
   * sweep: the authoritative status is re-read from the provider (never taken from a
   * caller), checked against what the attempt was opened for, and applied behind
   * a conditional `PENDING → …` claim on the attempt row, so exactly one caller
   * wins and the product is granted once.
   */
  async settleAttempt(attemptId: string): Promise<SettleOutcome> {
    const attempt = await this.prisma.client.paymentAttempt.findUnique({
      where: { id: attemptId },
    });
    if (!attempt) return { kind: 'unknown' };
    if (attempt.status !== PaymentAttemptStatus.PENDING) {
      return { kind: 'final', status: attempt.status };
    }

    const account = await this.settlementAccount(attempt.gymId, attempt.provider);
    if (!account || account.merchantId !== attempt.merchantId) {
      // Disconnected, or reconnected to another merchant: this attempt cannot be
      // read with what we hold. Left pending for staff; never guessed.
      this.logger.warn(`Payment attempt ${attempt.id}: no matching merchant credentials`);
      return { kind: 'unverifiable' };
    }

    let status: GatewayStatus;
    try {
      status = await this.gateways.readStatus(account, attempt);
    } catch (error) {
      if (error instanceof GatewayOrderNotFoundError) {
        // The provider never created it (the open failed mid-flight). Once past its
        // lifetime nobody can pay it, so close it out.
        if (attempt.expiresAt.getTime() < Date.now()) {
          return this.finishUnpaid(attempt, PaymentAttemptStatus.CANCELLED, 'not_found');
        }
        return { kind: 'waiting', providerStatus: 'not_found' };
      }
      const kind = error instanceof Error ? error.name : 'error';
      this.logger.warn(`Payment attempt ${attempt.id}: status read failed (${kind})`);
      return { kind: 'unreachable' };
    }

    if (status.orderRef !== attempt.providerOrderId) {
      return this.needsReview(attempt, 'order_mismatch', status.word);
    }

    switch (status.state) {
      case 'approved': {
        const mismatch = paymentMismatch(attempt, status);
        if (mismatch) return this.needsReview(attempt, mismatch, status.word);
        return this.capture(attempt, status);
      }
      case 'declined':
        return this.finishUnpaid(attempt, PaymentAttemptStatus.FAILED, 'declined');
      case 'expired':
        return this.finishUnpaid(attempt, PaymentAttemptStatus.EXPIRED, 'expired');
      case 'reversed':
        // Approved and fully returned before we saw it: the buyer has their money.
        return this.finishUnpaid(attempt, PaymentAttemptStatus.FAILED, 'reversed');
      case 'review':
        // Money moved in a way this order cannot represent (partly returned already).
        return this.needsReview(attempt, `provider_${status.word}`, status.word);
      case 'open':
        await this.prisma.client.paymentAttempt.updateMany({
          where: { id: attempt.id, status: PaymentAttemptStatus.PENDING },
          data: { providerStatus: status.word, lastCheckedAt: new Date() },
        });
        return { kind: 'waiting', providerStatus: status.word };
    }
  }

  /** Settle every still-open attempt of one order (the member's sync button). */
  async syncOrder(gymId: string, orderId: string): Promise<void> {
    const open = await this.prisma.client.paymentAttempt.findMany({
      where: { gymId, orderId, status: PaymentAttemptStatus.PENDING },
      select: { id: true },
    });
    for (const attempt of open) {
      await this.settleAttempt(attempt.id);
    }
  }

  /**
   * The member's newest unpaid online order whose grant matches `match` (e.g. a
   * renewal of one subscription period), or `null`. An order parked for staff (a
   * NEEDS_REVIEW attempt) is never offered again. Used to hand back an existing
   * checkout instead of opening a second order for the same thing.
   */
  async findOpenOrder(
    gymId: string,
    memberId: string,
    match: (fulfilment: OrderFulfilment) => boolean,
  ): Promise<string | null> {
    const orders = await this.prisma.client.order.findMany({
      where: {
        gymId,
        memberId,
        status: OrderStatus.PENDING,
        payment: { is: { provider: { in: [...HOSTED_PAYMENT_PROVIDERS] } } },
      },
      orderBy: { createdAt: 'desc' },
      take: 20,
      select: {
        id: true,
        paymentAttempts: {
          select: { status: true, fulfilment: true },
          orderBy: { createdAt: 'desc' },
        },
      },
    });
    for (const order of orders) {
      if (order.paymentAttempts.some((a) => a.status === PaymentAttemptStatus.NEEDS_REVIEW)) {
        continue;
      }
      const fulfilment = parseFulfilment(order.paymentAttempts[0]?.fulfilment);
      if (fulfilment && match(fulfilment)) return order.id;
    }
    return null;
  }

  /**
   * Member cancel of an unpaid online order. Open attempts are settled first (a
   * payment that already went through wins); a checkout that may still be paid
   * refuses the cancel with `409 PAYMENT_IN_PROGRESS`.
   */
  async cancelOwnOrder(gymId: string, orderId: string, memberId: string): Promise<void> {
    const order = await this.loadOwnOrder(gymId, orderId, memberId);
    if (order.status !== OrderStatus.PENDING || !isHostedPaymentProvider(order.payment?.provider)) {
      throw notPayable();
    }
    await this.syncOrder(gymId, orderId);
    if (!(await this.abandonOrder(gymId, orderId))) {
      const after = await this.loadOwnOrder(gymId, orderId, memberId);
      if (after.status === OrderStatus.PENDING) throw paymentInProgress();
      throw notPayable();
    }
  }

  /**
   * Cancel an unpaid online order: CANCELLED + status event, payment FAILED,
   * reserved shop stock returned (a `REFUND_RESTOCK` movement through the shared
   * ledger helper), and the promo redemption released. Refuses — returning
   * `false` — while any attempt is still open. Idempotent.
   */
  async abandonOrder(gymId: string, orderId: string): Promise<boolean> {
    try {
      return await this.prisma.client.$transaction(async (tx) => {
        // The conditional flip takes the order row lock first, so a concurrent
        // retry (which locks the same row before adding an attempt) serialises.
        const cancelled = await tx.order.updateMany({
          where: {
            id: orderId,
            gymId,
            status: OrderStatus.PENDING,
            payment: { is: { provider: { in: [...HOSTED_PAYMENT_PROVIDERS] } } },
          },
          data: { status: OrderStatus.CANCELLED },
        });
        if (cancelled.count === 0) return false;
        // An open checkout may still be paid; a NEEDS_REVIEW one may already have
        // been (approved but not grantable) — cancelling would hide money staff
        // must reverse.
        const open = await tx.paymentAttempt.count({
          where: {
            gymId,
            orderId,
            status: { in: [PaymentAttemptStatus.PENDING, PaymentAttemptStatus.NEEDS_REVIEW] },
          },
        });
        if (open > 0) throw new OpenAttemptError();

        await tx.orderStatusEvent.create({ data: { orderId, status: OrderStatus.CANCELLED } });
        await tx.payment.updateMany({
          where: { gymId, orderId, status: PaymentStatus.PENDING },
          data: { status: PaymentStatus.FAILED },
        });
        const sold = await tx.stockMovement.count({
          where: { gymId, orderId, reason: StockMovementReason.SALE },
        });
        if (sold > 0) {
          const items = await tx.orderItem.findMany({
            where: { orderId },
            select: { productVariantId: true, qty: true },
          });
          await applyOrderStockMovements(tx, {
            gymId,
            orderId,
            reason: StockMovementReason.REFUND_RESTOCK,
            items,
          });
        }
        await this.promos.release(tx, { gymId, orderId });
        return true;
      });
    } catch (error) {
      if (error instanceof OpenAttemptError) return false;
      throw error;
    }
  }

  // ── Callback + browser return ───────────────────────────────────────────

  /**
   * `POST /webhooks/flitt`. The attempt is found by `order_id`, the signature is
   * verified with THAT gym's secret, and only then is {@link settleAttempt} run —
   * which re-reads the status from Flitt rather than trusting the callback's.
   * Anything authentic is `accepted` (Flitt retries until it gets a 200).
   */
  async handleCallback(payload: unknown): Promise<CallbackVerdict> {
    if (!isFlatParams(payload)) return 'bad_request';
    const providerOrderId = payload.order_id;
    if (typeof providerOrderId !== 'string' || providerOrderId.length === 0) return 'bad_request';

    const attempt = await this.prisma.client.paymentAttempt.findUnique({
      where: { providerOrderId },
      select: { id: true, gymId: true, merchantId: true },
    });
    if (!attempt) return 'unknown_order';

    const account = await this.settlementAccount(attempt.gymId, 'flitt');
    if (
      !account ||
      !verifyFlittSignature(account.secretKey, payload) ||
      String(payload.merchant_id ?? '') !== attempt.merchantId
    ) {
      this.logger.warn(`Rejected Flitt callback for attempt ${attempt.id}`);
      return 'bad_request';
    }

    await this.settleAfterCallback(attempt.id);
    return 'accepted';
  }

  /**
   * `POST /webhooks/bog`. The signature covers the exact bytes received and is made
   * with one key for all the bank's merchants. A callback that carries a wrong one is
   * refused; the bank documents the header as optional, so one without it is still
   * acted on — it grants nothing by itself, since {@link settleAttempt} re-reads the
   * status with the gym's own credentials (as the public browser return does).
   */
  async handleBogCallback(input: {
    rawBody: Buffer | undefined;
    signature: string | undefined;
    payload: unknown;
  }): Promise<{ verdict: CallbackVerdict; orderId?: string }> {
    const payload = input.payload as { body?: Record<string, unknown> } | null | undefined;
    const externalId = payload?.body?.external_order_id;
    const bankOrderId = payload?.body?.order_id;
    if (typeof externalId !== 'string' || !externalId || typeof bankOrderId !== 'string') {
      return { verdict: 'bad_request' };
    }
    if (
      input.signature !== undefined &&
      !(input.rawBody && verifyBogSignature(input.rawBody, input.signature))
    ) {
      this.logger.warn('Rejected BOG callback: signature does not match');
      return { verdict: 'bad_request' };
    }
    const attempt = await this.prisma.client.paymentAttempt.findUnique({
      where: { providerOrderId: externalId },
      select: { id: true, orderId: true, provider: true, providerPaymentId: true },
    });
    if (!attempt || attempt.provider !== 'bog' || attempt.providerPaymentId !== bankOrderId) {
      return { verdict: 'unknown_order' };
    }
    await this.settleAfterCallback(attempt.id);
    return { verdict: 'accepted', orderId: attempt.orderId };
  }

  private async settleAfterCallback(attemptId: string): Promise<void> {
    try {
      await this.settleAttempt(attemptId);
    } catch (error) {
      // Authentic: still a 200. The sweep settles it on its next tick.
      const kind = error instanceof Error ? error.name : 'error';
      this.logger.error(`Settling attempt ${attemptId} after callback failed (${kind})`);
    }
  }

  /**
   * The browser's way back from the hosted page. Settles (best effort — nothing
   * in the browser's request is read) and returns where to send the buyer, or
   * `null` for an unknown attempt.
   */
  async handleReturn(attemptId: string): Promise<string | null> {
    const attempt = await this.prisma.client.paymentAttempt.findUnique({
      where: { id: attemptId },
      select: { id: true, orderId: true, returnTo: true, gym: { select: { slug: true } } },
    });
    if (!attempt) return null;
    try {
      await this.settleAttempt(attempt.id);
    } catch {
      // The result page polls `/payment/sync`; the redirect must not fail.
    }
    return buildResultUrl(attempt.returnTo, attempt.orderId, attempt.gym.slug);
  }

  // ── Internals ───────────────────────────────────────────────────────────

  private async capture(attempt: AttemptRow, status: GatewayStatus): Promise<SettleOutcome> {
    const now = new Date();
    const providerRef = status.paymentRef ?? attempt.providerPaymentId;
    const result = await this.prisma.client
      .$transaction(async (tx) => {
        // The claim: only one settler moves the attempt out of PENDING. A racing
        // transaction blocks on the row lock, re-evaluates the predicate after this
        // one commits, and matches nothing (docs/adr/atomic-counters.md).
        const claimed = await tx.paymentAttempt.updateMany({
          where: { id: attempt.id, status: PaymentAttemptStatus.PENDING },
          data: {
            status: PaymentAttemptStatus.CAPTURED,
            providerStatus: status.word,
            providerPaymentId: providerRef,
            settledAt: now,
            lastCheckedAt: now,
          },
        });
        if (claimed.count === 0) return { kind: 'lost' as const };

        const paid = await tx.order.updateMany({
          where: { id: attempt.orderId, gymId: attempt.gymId, status: OrderStatus.PENDING },
          data: { status: OrderStatus.PAID },
        });
        if (paid.count === 0) {
          // Abandoned, or paid by another attempt: money arrived that this order
          // cannot take. Grant nothing; staff reverse it.
          await tx.paymentAttempt.update({
            where: { id: attempt.id },
            data: { status: PaymentAttemptStatus.NEEDS_REVIEW, failureCode: 'order_not_pending' },
          });
          return { kind: 'review' as const };
        }
        await tx.orderStatusEvent.create({
          data: { orderId: attempt.orderId, status: OrderStatus.PAID },
        });
        await tx.payment.update({
          where: { id: attempt.paymentId },
          data: { status: PaymentStatus.CAPTURED, providerRef, provider: attempt.provider },
        });
        const order = await tx.order.findFirst({
          where: { id: attempt.orderId, gymId: attempt.gymId },
          select: { memberId: true },
        });
        const fulfilment = parseFulfilment(attempt.fulfilment);
        const effects = fulfilment
          ? await this.fulfil(
              tx,
              {
                gymId: attempt.gymId,
                memberId: order?.memberId ?? null,
                orderId: attempt.orderId,
                provider: attempt.provider,
              },
              fulfilment,
              now,
            )
          : NO_EFFECTS;
        return { kind: 'captured' as const, memberId: order?.memberId ?? null, effects };
      })
      .catch((error: unknown) => {
        // The grant could not be honoured: everything above rolled back (the
        // attempt is PENDING again, the order unpaid) and the attempt is parked
        // for staff below. Never a retry loop: NEEDS_REVIEW is final.
        if (error instanceof FulfilmentConflictError) {
          return { kind: 'conflict' as const, reason: error.reason };
        }
        throw error;
      });

    if (result.kind === 'conflict') {
      return this.needsReview(attempt, result.reason, status.word);
    }

    if (result.kind === 'lost') {
      const current = await this.prisma.client.paymentAttempt.findUnique({
        where: { id: attempt.id },
        select: { status: true },
      });
      return { kind: 'final', status: current?.status ?? PaymentAttemptStatus.CAPTURED };
    }
    if (result.kind === 'review') {
      this.logger.error(
        `Payment attempt ${attempt.id} approved for an order that is no longer pending — needs review`,
      );
      return { kind: 'needs_review', reason: 'order_not_pending' };
    }
    this.logger.log(`Payment attempt ${attempt.id} captured`);
    this.announce(attempt.gymId, result.effects);
    dispatchSaleAutomation(this.automation, null, {
      gymId: attempt.gymId,
      orderId: attempt.orderId,
      memberId: result.memberId,
      paid: true,
    });
    return { kind: 'captured' };
  }

  private async finishUnpaid(
    attempt: AttemptRow,
    status: PaymentAttemptStatus,
    code: string,
  ): Promise<SettleOutcome> {
    const now = new Date();
    await this.prisma.client.$transaction(async (tx) => {
      const claimed = await tx.paymentAttempt.updateMany({
        where: { id: attempt.id, status: PaymentAttemptStatus.PENDING },
        data: {
          status,
          failureCode: code,
          providerStatus: code,
          settledAt: now,
          lastCheckedAt: now,
        },
      });
      if (claimed.count === 0) return;
      // The order stays PENDING so the member can retry; the sweep abandons it later.
      await tx.payment.updateMany({
        where: { id: attempt.paymentId, status: PaymentStatus.PENDING },
        data: { status: PaymentStatus.FAILED },
      });
    });
    return { kind: 'failed', status };
  }

  private async needsReview(
    attempt: AttemptRow,
    reason: string,
    providerStatus: string,
  ): Promise<SettleOutcome> {
    await this.prisma.client.paymentAttempt.updateMany({
      where: { id: attempt.id, status: PaymentAttemptStatus.PENDING },
      data: {
        status: PaymentAttemptStatus.NEEDS_REVIEW,
        failureCode: reason,
        providerStatus,
        lastCheckedAt: new Date(),
      },
    });
    this.logger.error(`Payment attempt ${attempt.id} needs review: ${reason}`);
    return { kind: 'needs_review', reason };
  }

  private async markAttempt(
    attemptId: string,
    status: PaymentAttemptStatus,
    code: string,
  ): Promise<void> {
    await this.prisma.client.paymentAttempt
      .updateMany({
        where: { id: attemptId, status: PaymentAttemptStatus.PENDING },
        data: { status, failureCode: code, settledAt: new Date() },
      })
      .catch(() => undefined);
  }

  /**
   * Grant what an order bought, inside the capture (or free-order) transaction.
   * Throws {@link FulfilmentConflictError} when a subscription grant can no longer
   * be honoured, which rolls the whole transaction back.
   */
  private async fulfil(
    tx: Prisma.TransactionClient,
    target: FulfilTarget,
    fulfilment: OrderFulfilment,
    now?: Date,
  ): Promise<FulfilmentEffects> {
    switch (fulfilment.kind) {
      case 'package':
      case 'shop':
        return NO_EFFECTS;
      case 'credit_pack':
        if (!target.memberId) {
          this.logger.error(`Order ${target.orderId}: credit pack paid with no member to mint for`);
          return NO_EFFECTS;
        }
        await mintCreditPack(tx, {
          gymId: target.gymId,
          memberId: target.memberId,
          orderId: target.orderId,
          planId: fulfilment.planId,
          name: fulfilment.name,
          credits: fulfilment.credits,
          validityDays: fulfilment.validityDays,
          serviceId: fulfilment.serviceId ?? null,
          now,
        });
        return NO_EFFECTS;
      case 'subscription_start':
        return this.fulfilSubscriptionStart(tx, target, fulfilment, now ?? new Date());
      case 'subscription_renewal':
        return this.fulfilSubscriptionRenewal(tx, target, fulfilment, now ?? new Date());
    }
  }

  /**
   * The paid first period: the same `startSubscription` the stub enrolment runs,
   * on the terms snapshotted when the order was opened, starting at the moment
   * the payment was confirmed. The live-slot check runs again here — a member who
   * subscribed while paying gets nothing granted (NEEDS_REVIEW).
   */
  private async fulfilSubscriptionStart(
    tx: Prisma.TransactionClient,
    target: FulfilTarget,
    fulfilment: Extract<OrderFulfilment, { kind: 'subscription_start' }>,
    now: Date,
  ): Promise<FulfilmentEffects> {
    if (!target.memberId) throw new FulfilmentConflictError('no_member');
    // A plan deleted while the buyer paid: the paid terms still apply, plan-less.
    const plan = await tx.subscriptionPlan.findFirst({
      where: { id: fulfilment.planId, gymId: target.gymId },
      select: { id: true },
    });
    let startsAt = fulfilment.startsAt ? new Date(fulfilment.startsAt) : null;
    if (startsAt && plan) {
      // The membership it follows may have been extended while the buyer paid: the
      // paid period then begins when that one ends.
      const before = await tx.subscription.findFirst({
        where: {
          gymId: target.gymId,
          memberId: target.memberId,
          planId: plan.id,
          ...runningSubscriptionWhere(now),
        },
        orderBy: { currentPeriodEnd: 'desc' },
        select: { currentPeriodEnd: true },
      });
      if (before && before.currentPeriodEnd > startsAt) startsAt = before.currentPeriodEnd;
    }
    try {
      const started = await startSubscription(tx, this.invoices, {
        gymId: target.gymId,
        memberId: target.memberId,
        planId: plan?.id ?? null,
        planName: fulfilment.planName,
        priceAmount: fulfilment.priceAmount,
        currency: fulfilment.currency,
        interval: fulfilment.interval,
        intervalCount: fulfilment.intervalCount ?? 1,
        oneTime: fulfilment.oneTime ?? false,
        trialDays: 0,
        provider: target.provider,
        orderId: target.orderId,
        now,
        startsAt,
      });
      return { invoice: started.invoice, renewedSubscriptionId: null };
    } catch (error) {
      if (error instanceof AlreadySubscribedError) {
        throw new FulfilmentConflictError('already_subscribed');
      }
      throw error;
    }
  }

  /**
   * One manually paid period: a membership of its own that follows the one still
   * running, or that one paid up (`continueSubscription`), guarded on the period end the order was opened
   * for — so a second paid order for the same period, or a subscription that
   * lapsed / froze meanwhile, advances nothing (NEEDS_REVIEW).
   */
  private async fulfilSubscriptionRenewal(
    tx: Prisma.TransactionClient,
    target: FulfilTarget,
    fulfilment: Extract<OrderFulfilment, { kind: 'subscription_renewal' }>,
    now: Date,
  ): Promise<FulfilmentEffects> {
    const sub = await tx.subscription.findFirst({
      where: { id: fulfilment.subscriptionId, gymId: target.gymId },
      select: {
        id: true,
        gymId: true,
        memberId: true,
        planId: true,
        status: true,
        currentPeriodEnd: true,
        priceAmount: true,
        currency: true,
        interval: true,
        intervalCount: true,
        plan: { select: { name: true, oneTime: true } },
      },
    });
    if (!sub || sub.memberId !== target.memberId) {
      throw new FulfilmentConflictError('subscription_missing');
    }
    if (sub.currentPeriodEnd.toISOString() !== new Date(fulfilment.periodEnd).toISOString()) {
      throw new FulfilmentConflictError('period_already_paid');
    }
    if (!isLiveStatus(sub.status)) {
      throw new FulfilmentConflictError('subscription_not_payable');
    }
    const terms = fulfilment.terms ?? {
      priceAmount: sub.priceAmount,
      currency: sub.currency,
      interval: sub.interval,
      intervalCount: sub.intervalCount,
    };
    const next = await continueSubscription(tx, this.invoices, {
      sub: { ...sub, planName: sub.plan?.name ?? null },
      terms,
      oneTime: sub.plan?.oneTime ?? false,
      provider: target.provider,
      orderId: target.orderId,
      now,
    });
    // Another writer advanced or moved it between the read and the update.
    if (!next) throw new FulfilmentConflictError('period_already_paid');
    if (next.subscriptionId === sub.id) {
      await pushUpcoming(tx, { ...sub, from: sub.currentPeriodEnd, end: next.periodEnd }, now);
    }
    return { invoice: next.invoice, renewedSubscriptionId: next.subscriptionId };
  }

  /** Post-commit announcements of a fulfilment (best-effort, never awaited). */
  private announce(gymId: string, effects: FulfilmentEffects): void {
    if (effects.invoice) this.invoices.announcePaid({ gymId }, effects.invoice);
    if (effects.renewedSubscriptionId) {
      void this.automation.dispatchForGym(gymId, AutomationTriggerType.membership_renewed, {
        entityId: effects.renewedSubscriptionId,
        entityType: 'subscription',
      });
    }
  }

  private async openCheckout(
    account: PaymentAccount,
    input: {
      attemptId: string;
      gymId: string;
      orderId: string;
      amount: number;
      description: string;
    },
  ): Promise<string> {
    const gym = await this.prisma.client.gym.findUnique({
      where: { id: input.gymId },
      select: { name: true, settings: true },
    });
    const language = gymLanguage(gym?.settings);
    const base = env.API_PUBLIC_URL.replace(/\/+$/, '');
    const result = await this.gateways.openCheckout(account, {
      attemptId: input.attemptId,
      amount: input.amount,
      description: `${gym?.name ?? 'Gym'} — ${input.description}`,
      returnUrl: `${base}/payments/${account.provider}/return/${encodeURIComponent(input.attemptId)}`,
      callbackUrl: `${base}/webhooks/${account.provider}`,
      lang: language,
      lifetimeSeconds: CHECKOUT_LIFETIME_SECONDS,
    });
    await this.prisma.client.paymentAttempt.updateMany({
      where: { id: input.attemptId, gymId: input.gymId },
      data: { checkoutUrl: result.checkoutUrl, providerPaymentId: result.paymentRef },
    });
    return result.checkoutUrl;
  }

  /** The account a retry pays through — see {@link retry}. */
  private async retryAccount(
    gymId: string,
    chosen: HostedPaymentProvider | undefined,
    previous: string | undefined,
  ): Promise<PaymentAccount> {
    const accounts = await this.integrations.getActivePaymentAccounts(gymId);
    const account = chosen
      ? accounts.find((entry) => entry.provider === chosen)
      : (accounts.find((entry) => entry.provider === previous) ?? accounts[0]);
    if (!account) throw onlinePaymentsUnavailable();
    return account;
  }

  private async settlementAccount(gymId: string, provider: string): Promise<PaymentAccount | null> {
    if (!isHostedPaymentProvider(provider)) return null;
    try {
      return await this.integrations.getPaymentAccountForSettlement(gymId, provider);
    } catch {
      // No encryption key configured / undecryptable: cannot verify anything.
      return null;
    }
  }

  private async loadOwnOrder(gymId: string, orderId: string, memberId: string) {
    const order = await this.prisma.client.order.findFirst({
      where: { id: orderId, gymId, memberId },
      select: {
        id: true,
        status: true,
        items: { select: { label: true }, orderBy: { createdAt: 'asc' }, take: 1 },
        payment: {
          select: { id: true, provider: true, status: true, amount: true, currency: true },
        },
        paymentAttempts: { orderBy: { createdAt: 'desc' } },
      },
    });
    if (!order) {
      throw new NotFoundException({ message: 'Order not found', code: 'ORDER_NOT_FOUND' });
    }
    return order;
  }
}

/**
 * {@link OnlinePaymentsService.purchaseMode} for a caller whose payments
 * dependency is optional (hand-built in unit specs): without the service the
 * gym has no provider, so only the stub flag decides.
 */
export async function resolvePurchaseMode(
  payments: OnlinePaymentsService | undefined,
  gymId: string,
  provider?: HostedPaymentProvider,
): Promise<PurchaseMode> {
  if (payments) return payments.purchaseMode(gymId, provider);
  if (onlinePaymentsStubEnabled()) return { mode: 'stub' };
  throw onlinePaymentsUnavailable();
}

/** Internal signal that rolls an abandon back while an attempt is still open. */
class OpenAttemptError extends Error {}

/** The member-facing result location the browser is sent to after paying. */
export function buildResultUrl(returnTo: string, orderId: string, gymSlug: string | null): string {
  const query = `orderId=${encodeURIComponent(orderId)}`;
  if (returnTo === 'app') return `${env.MOBILE_APP_SCHEME}://checkout/result?${query}`;
  return buildMemberUrl(`checkout/result?${query}`, gymSlug);
}

/** Whether the provider's report matches what the attempt was opened for. */
export function paymentMismatch(
  attempt: { amount: number; currency: string; merchantId: string },
  status: Pick<GatewayStatus, 'merchantId' | 'amount' | 'currency'>,
): string | null {
  if (status.merchantId !== null && status.merchantId !== attempt.merchantId) {
    return 'merchant_mismatch';
  }
  if (status.amount !== attempt.amount) {
    return 'amount_mismatch';
  }
  if (status.currency !== attempt.currency) {
    return 'currency_mismatch';
  }
  return null;
}

function gymLanguage(settings: unknown): string {
  const parsed = gymSettingsStoredSchema.safeParse(settings ?? {});
  return parsed.success ? String(parsed.data.locale.language) : 'ka';
}

function isFlatParams(value: unknown): value is FlittParams {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.values(value as Record<string, unknown>).every(
      (entry) => entry === null || ['string', 'number', 'boolean'].includes(typeof entry),
    )
  );
}

function onlinePaymentsUnavailable(reason?: string): ConflictException {
  return new ConflictException({
    code: ONLINE_PAYMENTS_UNAVAILABLE_CODE,
    message: 'This gym does not accept online payments right now',
    ...(reason ? { details: [reason] } : {}),
  });
}

function clientOutdated(): ConflictException {
  return new ConflictException({
    code: PAYMENT_CLIENT_OUTDATED_CODE,
    message: 'Update the app to pay online',
  });
}

function notPayable(): ConflictException {
  return new ConflictException({
    code: ORDER_NOT_PAYABLE_CODE,
    message: 'This order is not awaiting payment',
  });
}

function paymentInProgress(): ConflictException {
  return new ConflictException({
    code: PAYMENT_IN_PROGRESS_CODE,
    message: 'A payment for this order is still in progress',
  });
}

function providerUnavailable(error: unknown): ServiceUnavailableException {
  const reason = PaymentGateways.isProviderAnswer(error) ? 'provider_error' : 'unreachable';
  return new ServiceUnavailableException({
    code: PAYMENT_PROVIDER_UNAVAILABLE_CODE,
    message: 'The payment provider could not start the payment; nothing was charged',
    details: [reason],
  });
}
