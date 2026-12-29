import { Injectable, Logger } from '@nestjs/common';
import type { HostedPaymentProvider } from '@fit/types';
import {
  BogApiError,
  BogAuthError,
  BogClient,
  type BogReceipt,
} from '../integrations/bog/bog-client';
import { FlittApiError, FlittClient } from '../integrations/flitt/flitt-client';

/** One gym's own account with a hosted-page provider, decrypted for a call. */
export interface PaymentAccount {
  provider: HostedPaymentProvider;
  /** Flitt's merchant id, or Bank of Georgia's `client_id`. */
  merchantId: string;
  secretKey: string;
}

export interface OpenCheckoutInput {
  attemptId: string;
  amount: number;
  description: string;
  lang: string;
  lifetimeSeconds: number;
  returnUrl: string;
  callbackUrl: string;
}

/** How a provider knows an attempt. */
export interface AttemptRef {
  providerOrderId: string;
  providerPaymentId: string | null;
  expiresAt: Date;
}

/** What the provider says about an attempt, in one vocabulary. Amounts are MINOR units. */
export interface GatewayStatus {
  /**
   * `open` nothing final yet; `reversed` taken and fully returned; `review` money
   * moved in a way the order cannot represent (staff resolve it).
   */
  state: 'open' | 'approved' | 'declined' | 'expired' | 'reversed' | 'review';
  /** The provider's own word, stored on the attempt. */
  word: string;
  /** Our id for the attempt as the provider reports it. */
  orderRef: string;
  paymentRef: string | null;
  amount: number | null;
  currency: string | null;
  merchantId: string | null;
}

/** The provider has no such order: the checkout was never opened there. */
export class GatewayOrderNotFoundError extends Error {
  constructor() {
    super('The provider does not know this order');
    this.name = 'GatewayOrderNotFoundError';
  }
}

export type RefundOutcome = 'succeeded' | 'refused' | 'unknown';

export interface RefundInput {
  reversalId: string;
  amount: number;
  reason: string;
  /** This reversal was sent before and its outcome never learned. */
  resend: boolean;
  /** The provider's id for it, once one was given. */
  actionId: string | null;
  /** Provider ids of the order's other refunds, which are not this one. */
  otherActionIds: string[];
  /** Called as soon as the provider names the refund, before its outcome is known. */
  onAccepted: (actionId: string) => Promise<void>;
}

/** Flitt's "order not found" — the status read for an order it never created. */
const FLITT_ORDER_NOT_FOUND = 1018;
/** Payment-page languages Flitt supports that a gym locale may name. */
const FLITT_LANGS = new Set(['ka', 'en', 'ru', 'uk', 'az', 'pl', 'de', 'fr', 'es', 'it', 'lv']);
/** Past its lifetime by this much, an order nobody tried to pay is over. */
const BOG_UNPAID_GRACE_MS = 10 * 60_000;
/** How long a refund request waits for the bank's outcome before the sweep takes over. */
const BOG_REFUND_POLLS_MS = [1_000, 2_000, 3_000];

/**
 * The hosted-page providers behind one interface, so the payment and refund
 * services decide on a single vocabulary and never on a provider's own.
 */
@Injectable()
export class PaymentGateways {
  private readonly logger = new Logger(PaymentGateways.name);
  /** Replaced in tests. */
  wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

  constructor(
    private readonly flitt: FlittClient,
    private readonly bog: BogClient,
  ) {}

  async openCheckout(
    account: PaymentAccount,
    input: OpenCheckoutInput,
  ): Promise<{ checkoutUrl: string; paymentRef: string }> {
    if (account.provider === 'bog') {
      const result = await this.bog.createCheckout(account, {
        attemptId: input.attemptId,
        amount: input.amount,
        currency: 'GEL',
        description: input.description.slice(0, 255),
        callbackUrl: input.callbackUrl,
        returnUrl: input.returnUrl,
        lang: input.lang,
        lifetimeSeconds: input.lifetimeSeconds,
      });
      return { checkoutUrl: result.checkoutUrl, paymentRef: result.orderId };
    }
    const result = await this.flitt.createCheckout(account, {
      orderId: input.attemptId,
      amount: input.amount,
      currency: 'GEL',
      description: input.description.slice(0, 1000),
      responseUrl: input.returnUrl,
      serverCallbackUrl: input.callbackUrl,
      lang: FLITT_LANGS.has(input.lang) ? input.lang : 'ka',
      lifetimeSeconds: input.lifetimeSeconds,
    });
    return { checkoutUrl: result.checkout_url, paymentRef: String(result.payment_id) };
  }

  /** The authoritative status, read with the gym's own credentials. */
  async readStatus(account: PaymentAccount, attempt: AttemptRef): Promise<GatewayStatus> {
    if (account.provider === 'bog') return this.readBogStatus(account, attempt);
    try {
      const status = await this.flitt.getOrderStatus(account, attempt.providerOrderId);
      const merchant = (status as { merchant_id?: string | number }).merchant_id;
      return {
        state:
          status.order_status === 'created' || status.order_status === 'processing'
            ? 'open'
            : status.order_status,
        word: status.order_status,
        orderRef: String(status.order_id),
        paymentRef: status.payment_id === undefined ? null : String(status.payment_id),
        amount: status.amount === undefined ? null : Number(status.amount),
        currency: status.currency === undefined ? null : String(status.currency),
        merchantId: merchant === undefined ? null : String(merchant),
      };
    } catch (error) {
      if (error instanceof FlittApiError && error.error_code === FLITT_ORDER_NOT_FOUND) {
        throw new GatewayOrderNotFoundError();
      }
      throw error;
    }
  }

  /** Whether `error` is the provider's own answer rather than a failure to reach it. */
  static isProviderAnswer(error: unknown): boolean {
    return (
      error instanceof FlittApiError ||
      error instanceof BogApiError ||
      error instanceof BogAuthError
    );
  }

  async refund(
    account: PaymentAccount,
    attempt: AttemptRef,
    input: RefundInput,
  ): Promise<RefundOutcome> {
    if (account.provider === 'bog') return this.refundBog(account, attempt, input);
    try {
      const result = await this.flitt.reverse(account, {
        orderId: attempt.providerOrderId,
        amount: input.amount,
        currency: 'GEL',
        reverseId: input.reversalId,
        comment: input.reason.slice(0, 1024),
      });
      if (result.reverse_status === 'approved' || result.reverse_status === 'reversed') {
        return 'succeeded';
      }
      return result.reverse_status === 'declined' ? 'refused' : 'unknown';
    } catch (error) {
      // A provider error response is a definite answer; transport trouble is not.
      return error instanceof FlittApiError ? 'refused' : 'unknown';
    }
  }

  private async readBogStatus(
    account: PaymentAccount,
    attempt: AttemptRef,
  ): Promise<GatewayStatus> {
    // The bank finds an order by its own id, which arrived with the checkout URL:
    // without one the buyer was never given a page to pay on.
    if (!attempt.providerPaymentId) throw new GatewayOrderNotFoundError();
    let receipt: BogReceipt;
    try {
      receipt = await this.bog.getReceipt(account, attempt.providerPaymentId);
    } catch (error) {
      if (error instanceof BogApiError && error.status === 404) {
        throw new GatewayOrderNotFoundError();
      }
      throw error;
    }
    return {
      state: bogState(receipt, attempt),
      word: receipt.status,
      orderRef: receipt.externalOrderId ?? '',
      paymentRef: receipt.orderId,
      amount: receipt.transferAmount,
      currency: receipt.currency,
      merchantId: null,
    };
  }

  /**
   * The bank acknowledges a refund first and settles it later, so the outcome is
   * read from the order's receipt by the action id it gave. A refund whose request
   * got no answer is looked for on the receipt before it is sent again, on top of
   * the idempotency key: money must never go back twice.
   */
  private async refundBog(
    account: PaymentAccount,
    attempt: AttemptRef,
    input: RefundInput,
  ): Promise<RefundOutcome> {
    const orderId = attempt.providerPaymentId;
    if (!orderId) return input.resend ? 'unknown' : 'refused';

    let actionId = input.actionId;
    try {
      if (!actionId && input.resend) {
        const receipt = await this.bog.getReceipt(account, orderId);
        if (receipt.status === 'refund_requested') return 'unknown';
        if (receipt.status === 'refunded') return 'succeeded';
        const sent = receipt.actions.find(
          (action) =>
            isRefundAction(action.kind) &&
            action.channel === 'public_api' &&
            action.amount === input.amount &&
            !input.otherActionIds.includes(action.id),
        );
        if (sent) {
          actionId = sent.id;
          await input.onAccepted(actionId);
        }
      }
      if (!actionId) {
        const accepted = await this.bog.requestRefund(account, {
          orderId,
          amount: input.amount,
          idempotencyKey: input.reversalId,
        });
        actionId = accepted.actionId;
        await input.onAccepted(actionId);
      }
    } catch (error) {
      if (error instanceof BogApiError) return 'refused';
      // Refused credentials: the first request reached nothing, but a later one
      // cannot say what became of the earlier.
      if (error instanceof BogAuthError) return input.resend ? 'unknown' : 'refused';
      this.logger.warn(`Refund ${input.reversalId}: no answer from the bank`);
      return 'unknown';
    }

    // The sweep and the callback ask once; a member of staff waits a few seconds.
    for (const delay of input.resend ? [0] : BOG_REFUND_POLLS_MS) {
      if (delay) await this.wait(delay);
      try {
        const receipt = await this.bog.getReceipt(account, orderId);
        const action = receipt.actions.find((entry) => entry.id === actionId);
        if (action?.status === 'completed' || receipt.status === 'refunded') return 'succeeded';
        if (action?.status === 'rejected') return 'refused';
      } catch {
        return 'unknown';
      }
    }
    return 'unknown';
  }
}

function isRefundAction(kind: string): boolean {
  return kind === 'refund' || kind === 'partial_refund';
}

function bogState(receipt: BogReceipt, attempt: AttemptRef): GatewayStatus['state'] {
  switch (receipt.status) {
    case 'completed':
      return 'approved';
    case 'rejected':
      return receipt.rejectReason === 'expiration' ? 'expired' : 'declined';
    case 'refunded':
      return 'reversed';
    case 'refunded_partially':
    case 'partial_completed':
    case 'blocked':
      return 'review';
    case 'created':
      // Nobody submitted a card and the page has closed.
      return attempt.expiresAt.getTime() + BOG_UNPAID_GRACE_MS < Date.now() ? 'expired' : 'open';
    default:
      return 'open';
  }
}
