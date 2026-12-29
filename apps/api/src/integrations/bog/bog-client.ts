import { createHash } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import type { TestIntegrationResponse } from '@fit/types';
import { env } from '../../config/env';

/** `merchantId` is the bank's `client_id`, `secretKey` its `client_secret`. */
export interface BogCredentials {
  merchantId: string;
  secretKey: string;
}

export interface BogCheckoutInput {
  /** Our attempt id: sent as `external_order_id` and as the idempotency key. */
  attemptId: string;
  /** MINOR units; the bank is sent lari. */
  amount: number;
  currency: 'GEL';
  description: string;
  callbackUrl: string;
  returnUrl: string;
  lang: string;
  lifetimeSeconds: number;
}

export interface BogReceiptAction {
  id: string;
  channel: string;
  kind: string;
  status: string;
  /** MINOR units, or `null` when the bank's figure cannot be read exactly. */
  amount: number | null;
}

/** The parts of `GET /receipt/:order_id` the payment flow decides on. */
export interface BogReceipt {
  orderId: string;
  externalOrderId: string | null;
  /** `order_status.key`, verbatim. */
  status: string;
  /** What was really taken, in MINOR units. */
  transferAmount: number | null;
  currency: string | null;
  rejectReason: string | null;
  actions: BogReceiptAction[];
}

/** The bank answered and said no: `status` is its HTTP status. Never holds its text. */
export class BogApiError extends Error {
  constructor(readonly status: number) {
    super(`BOG request failed (${status})`);
    this.name = 'BogApiError';
  }
}
/** The bank would not issue a token for the stored credentials. */
export class BogAuthError extends Error {
  constructor() {
    super('BOG refused the credentials');
    this.name = 'BogAuthError';
  }
}
/** No usable answer: whether the request took effect is unknown. */
export class BogTransportError extends Error {
  constructor(readonly reason: 'network' | 'timeout' | 'http' | 'invalid_response') {
    super(`BOG transport failed (${reason})`);
    this.name = 'BogTransportError';
  }
}

const TIMEOUT_MS = 15_000;
/** A token is reused for at most this long, whatever lifetime the bank reports. */
const TOKEN_MAX_AGE_MS = 5 * 60_000;
const TOKEN_MARGIN_MS = 30_000;

/**
 * Bank of Georgia's Online Payment API (https://api.bog.ge/docs/en/payments).
 * Credentials belong to the call; only the short-lived access tokens they buy are
 * kept, per credential pair.
 */
@Injectable()
export class BogClient {
  private readonly logger = new Logger(BogClient.name);
  private readonly tokens = new Map<string, { value: string; expiresAt: number }>();

  async createCheckout(
    creds: BogCredentials,
    input: BogCheckoutInput,
  ): Promise<{ orderId: string; checkoutUrl: string }> {
    const amount = toMajor(input.amount);
    const reply = await this.request(creds, 'POST', '/payments/v1/ecommerce/orders', {
      idempotencyKey: input.attemptId,
      lang: input.lang === 'ka' ? 'ka' : 'en',
      body: {
        callback_url: input.callbackUrl,
        external_order_id: input.attemptId,
        capture: 'automatic',
        purchase_units: {
          currency: input.currency,
          total_amount: amount,
          basket: [
            {
              product_id: input.attemptId,
              description: input.description,
              quantity: 1,
              unit_price: amount,
            },
          ],
        },
        redirect_urls: { success: input.returnUrl, fail: input.returnUrl },
        ttl: Math.min(1440, Math.max(2, Math.round(input.lifetimeSeconds / 60))),
        payment_method: ['card'],
      },
    });
    const links = isRecord(reply._links) ? reply._links : {};
    const redirect = isRecord(links.redirect) ? links.redirect.href : undefined;
    if (typeof reply.id !== 'string' || typeof redirect !== 'string') {
      throw new BogTransportError('invalid_response');
    }
    return { orderId: reply.id, checkoutUrl: redirect };
  }

  async getReceipt(creds: BogCredentials, orderId: string): Promise<BogReceipt> {
    const reply = await this.request(
      creds,
      'GET',
      `/payments/v1/receipt/${encodeURIComponent(orderId)}`,
    );
    const status = isRecord(reply.order_status) ? reply.order_status.key : undefined;
    if (typeof reply.order_id !== 'string' || typeof status !== 'string') {
      throw new BogTransportError('invalid_response');
    }
    const units = isRecord(reply.purchase_units) ? reply.purchase_units : {};
    return {
      orderId: reply.order_id,
      externalOrderId: text(reply.external_order_id),
      status,
      transferAmount: toMinor(units.transfer_amount),
      currency: text(units.currency_code),
      rejectReason: text(reply.reject_reason),
      actions: (Array.isArray(reply.actions) ? reply.actions : []).filter(isRecord).map((a) => ({
        id: text(a.action_id) ?? '',
        channel: text(a.request_channel) ?? '',
        kind: text(a.action) ?? '',
        status: text(a.status) ?? '',
        amount: toMinor(a.amount),
      })),
    };
  }

  /** Ask for a refund. The bank only acknowledges it; the receipt says how it ended. */
  async requestRefund(
    creds: BogCredentials,
    input: { orderId: string; amount: number; idempotencyKey: string },
  ): Promise<{ actionId: string }> {
    const reply = await this.request(
      creds,
      'POST',
      `/payments/v1/payment/refund/${encodeURIComponent(input.orderId)}`,
      { idempotencyKey: input.idempotencyKey, body: { amount: toMajor(input.amount) } },
    );
    if (typeof reply.action_id !== 'string') throw new BogTransportError('invalid_response');
    return { actionId: reply.action_id };
  }

  /** Valid when the bank issues a token for them; nothing is created. */
  async verifyCredentials(creds: BogCredentials): Promise<TestIntegrationResponse> {
    try {
      await this.fetchToken(creds);
      return { ok: true };
    } catch (error) {
      // The bank does not say which half of the pair is wrong.
      if (error instanceof BogAuthError) return { ok: false, reason: 'bad_key' };
      if (error instanceof BogTransportError) return { ok: false, reason: 'unreachable' };
      throw error;
    }
  }

  private async request(
    creds: BogCredentials,
    method: 'GET' | 'POST',
    path: string,
    options: { idempotencyKey?: string; lang?: string; body?: unknown } = {},
  ): Promise<Record<string, unknown>> {
    const send = async (token: string) =>
      this.send(`${env.BOG_API_URL.replace(/\/$/, '')}${path}`, {
        method,
        headers: {
          Accept: 'application/json',
          Authorization: `Bearer ${token}`,
          ...(options.body === undefined ? {} : { 'Content-Type': 'application/json' }),
          ...(options.idempotencyKey ? { 'Idempotency-Key': options.idempotencyKey } : {}),
          ...(options.lang ? { 'Accept-Language': options.lang } : {}),
        },
        ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
      });

    let reply = await send(await this.token(creds));
    if (reply.status === 401) {
      // The token ran out early; a 401 changed nothing, so one resend is safe.
      this.tokens.delete(tokenKey(creds));
      reply = await send(await this.token(creds));
    }
    if (reply.status === 401) throw new BogAuthError();
    // Timeouts, throttling and server faults say nothing about the request itself.
    if (reply.status >= 500 || reply.status === 408 || reply.status === 429) {
      throw new BogTransportError('http');
    }
    if (reply.status >= 400) {
      // The bank's own reason, e.g. "callback url should start with 'https://'".
      this.logger.warn(`${method} refused (${reply.status}): ${refusalText(reply.body)}`);
      throw new BogApiError(reply.status);
    }
    if (!isRecord(reply.body)) throw new BogTransportError('invalid_response');
    return reply.body;
  }

  private async token(creds: BogCredentials): Promise<string> {
    const cached = this.tokens.get(tokenKey(creds));
    if (cached && cached.expiresAt > Date.now()) return cached.value;
    return this.fetchToken(creds);
  }

  private async fetchToken(creds: BogCredentials): Promise<string> {
    const basic = Buffer.from(`${creds.merchantId}:${creds.secretKey}`).toString('base64');
    const reply = await this.send(env.BOG_AUTH_URL, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        Authorization: `Basic ${basic}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: 'grant_type=client_credentials',
    });
    if (reply.status === 400 || reply.status === 401 || reply.status === 403) {
      this.tokens.delete(tokenKey(creds));
      throw new BogAuthError();
    }
    if (reply.status >= 400) throw new BogTransportError('http');
    const value = isRecord(reply.body) ? reply.body.access_token : undefined;
    if (!isRecord(reply.body) || typeof value !== 'string' || !value) {
      throw new BogTransportError('invalid_response');
    }
    const seconds = Number(reply.body.expires_in);
    const life = Number.isFinite(seconds) ? seconds * 1000 - TOKEN_MARGIN_MS : 0;
    this.tokens.set(tokenKey(creds), {
      value,
      expiresAt: Date.now() + Math.min(TOKEN_MAX_AGE_MS, Math.max(0, life)),
    });
    return value;
  }

  private async send(url: string, init: RequestInit): Promise<{ status: number; body: unknown }> {
    const signal = AbortSignal.timeout(TIMEOUT_MS);
    try {
      const response = await fetch(url, { ...init, signal, redirect: 'error' });
      const body: unknown = response.ok
        ? await response.json()
        : await response.json().catch(() => null);
      return { status: response.status, body };
    } catch (error) {
      if (signal.aborted) throw new BogTransportError('timeout');
      if (error instanceof SyntaxError) throw new BogTransportError('invalid_response');
      throw new BogTransportError('network');
    }
  }
}

/** The `message` of a refusal, on one line and cut short; nothing else of the body. */
function refusalText(body: unknown): string {
  const message = isRecord(body) ? body.message : undefined;
  return typeof message === 'string' ? message.replace(/\s+/g, ' ').slice(0, 200) : 'no reason';
}

/** The secret is hashed so the cache never holds it in the clear. */
function tokenKey(creds: BogCredentials): string {
  return `${creds.merchantId}:${createHash('sha256').update(creds.secretKey).digest('hex')}`;
}
function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function text(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null;
}

/** Tetri → lari, as the number the bank expects (1050 → 10.5). */
export function toMajor(minor: number): number {
  if (!Number.isSafeInteger(minor) || minor <= 0) {
    throw new RangeError('BOG amount must be a positive integer in minor units');
  }
  return Number((minor / 100).toFixed(2));
}

/** Lari as the bank writes it ("100.5", 100.5) → tetri; `null` if not exact. */
export function toMinor(value: unknown): number | null {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const match = /^(\d+)(?:\.(\d{1,2})0*)?$/.exec(String(value).trim());
  if (!match) return null;
  const minor = Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0'));
  return Number.isSafeInteger(minor) ? minor : null;
}
