// Online payment contracts — the hosted-checkout flow a gym's own payment
// provider (Flitt, Bank of Georgia) drives, shared by the API and the web / mobile clients.
//
// A purchase that goes through a provider does not finish in the purchase
// response: the order is created PENDING and the response carries a `payment`
// block whose `checkoutUrl` the client opens. The provider then sends the buyer's
// browser back through the API, which redirects it to the member-facing result
// location (`/checkout/result?orderId=…` on the gym's portal, or
// `<scheme>://checkout/result?orderId=…` in the app). The result screen reads
// `GET /checkout/:orderId` — or `POST /checkout/:orderId/payment/sync` to ask the
// API to check with the provider right now — until `payment.status` is final.
//
// All money is integer MINOR units; nothing here is ever trusted from a client.

import { z } from 'zod';

/**
 * The providers that take a payment on their own hosted page. A gym may have both
 * switched on; the first one here is used when the buyer did not say which.
 */
export const HOSTED_PAYMENT_PROVIDERS = ['flitt', 'bog'] as const;
export const hostedPaymentProviderSchema = z.enum(HOSTED_PAYMENT_PROVIDERS);
export type HostedPaymentProvider = z.infer<typeof hostedPaymentProviderSchema>;

/** Whether a stored `provider` tag names a hosted-page provider (not `stub` / `pos`). */
export function isHostedPaymentProvider(
  provider: string | null | undefined,
): provider is HostedPaymentProvider {
  return (HOSTED_PAYMENT_PROVIDERS as readonly (string | null | undefined)[]).includes(provider);
}

/** Where the provider should send the buyer once they have paid (or given up). */
export const paymentReturnTargetSchema = z.enum(['web', 'app']);
export type PaymentReturnTarget = z.infer<typeof paymentReturnTargetSchema>;

/**
 * The optional fields every online purchase body accepts. `returnTo` is only
 * optional where nothing has to be paid online (the stub path, a free order):
 * a purchase that opens a provider checkout without it is refused with
 * `409 PAYMENT_CLIENT_OUTDATED`.
 */
export const onlinePurchaseOptionsSchema = z.object({
  returnTo: paymentReturnTargetSchema.optional(),
  /** Which of the gym's active providers to pay through; the gym's first when absent. */
  paymentProvider: hostedPaymentProviderSchema.optional(),
});

/**
 * The `payment` block a purchase (or a retry) returns when the buyer still has
 * to pay on the provider's hosted page.
 *
 * - `requires_action` — open `checkoutUrl` (a browser / in-app browser tab);
 *   it stops accepting payment at `expiresAt` (ISO-8601).
 * - `paid` — nothing left to pay (a fully discounted basket); `checkoutUrl` and
 *   `expiresAt` are `null`.
 */
export const paymentActionSchema = z.object({
  status: z.enum(['requires_action', 'paid']),
  orderId: z.string().min(1),
  checkoutUrl: z.string().url().nullable(),
  expiresAt: z.string().nullable(),
});
export type PaymentAction = z.infer<typeof paymentActionSchema>;

/**
 * The payment state of an order as the member's result / order screens show it
 * (`GET /checkout/:orderId` → `order.payment`).
 *
 * - `pending` — nothing for the member to do right now: a pay-at-pickup shop
 *   order, or a provider payment the API is still waiting to hear about.
 * - `requires_action` — an open hosted checkout; `checkoutUrl` resumes it.
 * - `paid` / `refunded` — final (a partial refund still reads `paid`).
 * - `failed` / `expired` — the last attempt did not go through; when `retry` is
 *   true, `POST /checkout/:orderId/payment/retry` opens a new one.
 */
export const orderPaymentStatusSchema = z.enum([
  'pending',
  'requires_action',
  'paid',
  'failed',
  'expired',
  'refunded',
]);
export type OrderPaymentStatus = z.infer<typeof orderPaymentStatusSchema>;

export const orderPaymentStateSchema = z.object({
  status: orderPaymentStatusSchema,
  /** `flitt`, `bog`, `stub`, `pos`, … — `null` for an order with no payment record (pay at pickup). */
  provider: z.string().nullable(),
  /** Whether `POST /checkout/:orderId/payment/retry` would open a (new) checkout. */
  retry: z.boolean(),
  /** The open checkout to resume — set only while `status` is `requires_action`. */
  checkoutUrl: z.string().url().nullable(),
  expiresAt: z.string().nullable(),
  /**
   * True while the provider reports the payment itself in flight (the buyer has
   * submitted a card and the bank has not answered). False / absent on an open
   * checkout means nobody has paid yet, so a client need not keep waiting.
   */
  processing: z.boolean().optional(),
});
export type OrderPaymentState = z.infer<typeof orderPaymentStateSchema>;

/** Body for `POST /checkout/:orderId/payment/retry`. */
export const retryOrderPaymentSchema = onlinePurchaseOptionsSchema;
export type RetryOrderPaymentInput = z.infer<typeof retryOrderPaymentSchema>;

/** `POST /checkout/:orderId/payment/retry` → `201`. */
export interface RetryOrderPaymentResponse {
  payment: PaymentAction;
}

/**
 * Whether a gym sells online right now, and through what. Exposed on the public
 * gym lookup so clients can hide purchase buttons a gym cannot honour.
 * `provider: 'stub'` only ever appears outside production (or where the
 * deployment deliberately enabled the stub): a purchase "succeeds" without money.
 */
export const onlinePaymentsConfigSchema = z.object({
  enabled: z.boolean(),
  provider: z.enum([...HOSTED_PAYMENT_PROVIDERS, 'stub']).nullable(),
  /** Every hosted provider the buyer may choose from; absent from an older API. */
  providers: z.array(hostedPaymentProviderSchema).optional(),
});
export type OnlinePaymentsConfig = z.infer<typeof onlinePaymentsConfigSchema>;

/** `409` — the gym has no active online payment provider (and the stub is off). */
export const ONLINE_PAYMENTS_UNAVAILABLE_CODE = 'ONLINE_PAYMENTS_UNAVAILABLE';
/** `503` — the provider could not open a checkout; nothing was charged or kept. */
export const PAYMENT_PROVIDER_UNAVAILABLE_CODE = 'PAYMENT_PROVIDER_UNAVAILABLE';
/** `409` — retry/cancel on an order that is no longer awaiting payment. */
export const ORDER_NOT_PAYABLE_CODE = 'ORDER_NOT_PAYABLE';
/**
 * `409` — the purchase must be paid on the provider's page, but the client did
 * not say where to send the buyer back (`returnTo`). Every current client sends
 * it; one that does not predates online payments and would show the unpaid order
 * as bought, so it is refused before anything is created. Update the app.
 */
export const PAYMENT_CLIENT_OUTDATED_CODE = 'PAYMENT_CLIENT_OUTDATED';
/** `409` — cancel refused while a provider checkout may still be paid. */
export const PAYMENT_IN_PROGRESS_CODE = 'PAYMENT_IN_PROGRESS';
/** `502` — the provider refused a refund (reversal); no refund was recorded. */
export const PROVIDER_REFUND_FAILED_CODE = 'PROVIDER_REFUND_FAILED';
/**
 * `502` — the provider could not be reached to confirm a refund. The claimed
 * amount stays reserved and the API keeps retrying the SAME reversal in the
 * background; the refund appears once the provider confirms it.
 */
export const PROVIDER_REFUND_PENDING_CODE = 'PROVIDER_REFUND_PENDING';

/* -------------------------------------------------------------------------- */
/*  Subscriptions paid by hand, period by period                              */
/* -------------------------------------------------------------------------- */

/**
 * `409` — `POST /me/subscription/pay` before the payment window opens: the
 * current period ends more than the window (7 days) from now and the
 * subscription is not past due. `GET /me/subscription` → `payment.dueAt` says when.
 */
export const SUBSCRIPTION_NOT_DUE_CODE = 'SUBSCRIPTION_NOT_DUE';
/**
 * `409` — `POST /me/subscription/pay` on a subscription that is not paid by hand
 * (another provider), or is frozen, cancelling at period end, or over.
 */
export const SUBSCRIPTION_NOT_PAYABLE_CODE = 'SUBSCRIPTION_NOT_PAYABLE';
