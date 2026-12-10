// @fit/web — member subscription (membership) API helper.
//
// Server-only read of the signed-in member's current membership + billing
// history from `GET /me/subscription` (the live subscription, its plan/status,
// billing dates, freeze allowance, and recent invoices). It is deliberately
// tolerant: any absent session, 404, or non-OK resolves to the empty
// `{ subscription: null, invoices: [] }`, so the Membership screen falls back to
// its "no active plan" state instead of erroring. Parsing is done with plain
// guards (web has no `zod` dependency).

import { meSubscriptionPaymentSchema, type MeSubscriptionPayment } from '@fit/types';
import { cookies } from 'next/headers';
import { ACCESS_TOKEN_COOKIE } from './auth-session';
import { tenantHeaders } from './tenant-headers';

const API_URL = (process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:3000').replace(/\/+$/, '');

export type SubscriptionStatus =
  | 'TRIAL'
  | 'ACTIVE'
  | 'FROZEN'
  | 'CANCELED'
  | 'PAST_DUE'
  | 'EXPIRED';
export type SubscriptionInterval = 'MONTH' | 'YEAR' | 'WEEK' | 'DAY';
export type InvoiceStatus = 'PAID' | 'PENDING' | 'FAILED' | 'REFUNDED';

/** The membership fields the screen renders. Mirrors the planned API response. */
export interface MemberSubscription {
  id: string;
  status: SubscriptionStatus;
  /**
   * The plan behind this subscription. `null` when the API omits it or the plan
   * was deleted — the screen only uses it to mark the member's live plan in the
   * change-plan picker, so an absent id costs a highlight, not a feature.
   */
  planId: string | null;
  planName: string | null;
  priceAmount: number;
  currency: string;
  interval: SubscriptionInterval;
  currentPeriodStart: string | null;
  currentPeriodEnd: string | null;
  cancelAtPeriodEnd: boolean;
  frozenAt: string | null;
  frozenUntil: string | null;
  /** The plan's freeze allowance — whole days of freeze granted per billing period. */
  freezeDaysPerPeriod: number;
  /** Days of freeze already committed against this period's allowance. */
  freezeDaysUsed: number;
  /** Days of the allowance still available this period. */
  freezeDaysRemaining: number;
  memberSince: string | null;
  payment?: MeSubscriptionPayment;
}

export interface MemberInvoice {
  id: string;
  /** The gym's reference (e.g. `INV-01`); the id when an older API sends none. */
  number: string;
  date: string;
  amount: number;
  currency: string;
  status: InvoiceStatus;
}

export interface MembershipData {
  subscription: MemberSubscription | null;
  /**
   * Every membership still running — a member may hold several plans at once,
   * latest-ending first. An older API sends none: then the one `subscription`.
   */
  subscriptions: MemberSubscription[];
  invoices: MemberInvoice[];
}

const STATUSES: SubscriptionStatus[] = [
  'TRIAL',
  'ACTIVE',
  'FROZEN',
  'CANCELED',
  'PAST_DUE',
  'EXPIRED',
];
const INTERVALS: SubscriptionInterval[] = ['MONTH', 'YEAR', 'WEEK', 'DAY'];
const INVOICE_STATUSES: InvoiceStatus[] = ['PAID', 'PENDING', 'FAILED', 'REFUNDED'];

const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const oneOf = <T extends string>(v: unknown, allowed: T[], fallback: T): T =>
  typeof v === 'string' && (allowed as string[]).includes(v) ? (v as T) : fallback;

function parseSubscription(raw: unknown): MemberSubscription | null {
  if (!raw || typeof raw !== 'object') {
    return null;
  }
  const r = raw as Record<string, unknown>;
  const id = str(r.id);
  if (!id) {
    return null;
  }
  const payment = meSubscriptionPaymentSchema.safeParse(r.payment);
  return {
    id,
    status: oneOf(r.status, STATUSES, 'ACTIVE'),
    planId: str(r.planId),
    planName: str(r.planName),
    priceAmount: num(r.priceAmount),
    currency: str(r.currency) ?? 'GEL',
    interval: oneOf(r.interval, INTERVALS, 'MONTH'),
    currentPeriodStart: str(r.currentPeriodStart),
    currentPeriodEnd: str(r.currentPeriodEnd),
    cancelAtPeriodEnd: r.cancelAtPeriodEnd === true,
    frozenAt: str(r.frozenAt),
    frozenUntil: str(r.frozenUntil),
    freezeDaysPerPeriod: num(r.freezeDaysPerPeriod),
    freezeDaysUsed: num(r.freezeDaysUsed),
    freezeDaysRemaining: num(r.freezeDaysRemaining),
    memberSince: str(r.memberSince),
    payment: payment.success ? payment.data : undefined,
  };
}

function parseInvoices(raw: unknown): MemberInvoice[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  return raw
    .map((entry): MemberInvoice | null => {
      if (!entry || typeof entry !== 'object') {
        return null;
      }
      const r = entry as Record<string, unknown>;
      const id = str(r.id);
      const date = str(r.date);
      if (!id || !date) {
        return null;
      }
      return {
        id,
        number: str(r.number) ?? id,
        date,
        amount: num(r.amount),
        currency: str(r.currency) ?? 'GEL',
        status: oneOf(r.status, INVOICE_STATUSES, 'PAID'),
      };
    })
    .filter((x): x is MemberInvoice => x !== null);
}

/**
 * Fetch the caller's membership + recent invoices, or `{ subscription: null,
 * invoices: [] }` when there is no session / the endpoint is absent or errors.
 */
export async function fetchMembership({
  signal,
}: { signal?: AbortSignal } = {}): Promise<MembershipData> {
  const empty: MembershipData = { subscription: null, subscriptions: [], invoices: [] };
  const token = (await cookies()).get(ACCESS_TOKEN_COOKIE)?.value;
  if (!token) {
    return empty;
  }

  let response: Response;
  try {
    response = await fetch(`${API_URL}/me/subscription`, {
      method: 'GET',
      headers: {
        ...(await tenantHeaders()),
        Accept: 'application/json',
        Authorization: `Bearer ${token}`,
      },
      cache: 'no-store',
      signal,
    });
  } catch {
    return empty;
  }
  if (!response.ok) {
    return empty;
  }

  const body = (await response.json().catch(() => null)) as {
    subscription?: unknown;
    subscriptions?: unknown;
    invoices?: unknown;
  } | null;
  if (!body) {
    return empty;
  }

  const subscription = parseSubscription(body.subscription);
  const subscriptions = Array.isArray(body.subscriptions)
    ? body.subscriptions.map(parseSubscription).filter((x): x is MemberSubscription => x !== null)
    : subscription
      ? [subscription]
      : [];
  return { subscription, subscriptions, invoices: parseInvoices(body.invoices) };
}
