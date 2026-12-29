import { createPublicKey, createSign, generateKeyPairSync } from 'node:crypto';
import { Logger } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('../../config/env', () => ({
  env: { BOG_API_URL: 'https://api.bog.ge', BOG_AUTH_URL: 'https://oauth2.bog.ge/token' },
}));
import {
  BogApiError,
  BogAuthError,
  BogClient,
  BogTransportError,
  toMajor,
  toMinor,
} from './bog-client';
import { BOG_CALLBACK_PUBLIC_KEY, verifyBogSignature } from './bog-signature';

const creds = { merchantId: '10000', secretKey: 'bank-secret' };
const fetchMock = vi.fn<typeof fetch>();
let client: BogClient;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const token = (value = 'jwt') =>
  json({ access_token: value, token_type: 'Bearer', expires_in: 1634719923245 });
const sent = (call: number) => {
  const [url, init] = fetchMock.mock.calls[call]!;
  return { url, init: init!, headers: init!.headers as Record<string, string> };
};
beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
  client = new BogClient();
});
afterEach(() => vi.unstubAllGlobals());

const checkout = {
  attemptId: 'att-1',
  amount: 1050,
  currency: 'GEL' as const,
  description: 'აბონემენტი',
  callbackUrl: 'https://api.test/webhooks/bog',
  returnUrl: 'https://api.test/payments/bog/return/att-1',
  lang: 'ka',
  lifetimeSeconds: 1800,
};
const created = {
  id: 'bank-1',
  _links: { redirect: { href: 'https://payment.bog.ge/?order_id=bank-1' } },
};

describe('BogClient', () => {
  it('buys a token, then opens a card-only order in lari', async () => {
    fetchMock.mockResolvedValueOnce(token()).mockResolvedValueOnce(json(created));
    await expect(client.createCheckout(creds, checkout)).resolves.toEqual({
      orderId: 'bank-1',
      checkoutUrl: 'https://payment.bog.ge/?order_id=bank-1',
    });
    expect(sent(0).url).toBe('https://oauth2.bog.ge/token');
    expect(sent(0).headers.Authorization).toBe(
      `Basic ${Buffer.from('10000:bank-secret').toString('base64')}`,
    );
    expect(sent(1).url).toBe('https://api.bog.ge/payments/v1/ecommerce/orders');
    expect(sent(1).headers).toMatchObject({
      Authorization: 'Bearer jwt',
      'Idempotency-Key': 'att-1',
      'Accept-Language': 'ka',
    });
    expect(JSON.parse(sent(1).init.body as string)).toMatchObject({
      external_order_id: 'att-1',
      callback_url: checkout.callbackUrl,
      redirect_urls: { success: checkout.returnUrl, fail: checkout.returnUrl },
      purchase_units: { currency: 'GEL', total_amount: 10.5 },
      payment_method: ['card'],
      ttl: 30,
    });
  });

  it('reuses a token per gym and replaces one the bank stopped accepting', async () => {
    const receipt = { order_id: 'bank-1', order_status: { key: 'created' } };
    fetchMock
      .mockResolvedValueOnce(token('old'))
      .mockResolvedValueOnce(json(receipt))
      .mockResolvedValueOnce(json({}, 401))
      .mockResolvedValueOnce(token('new'))
      .mockResolvedValueOnce(json(receipt));
    await client.getReceipt(creds, 'bank-1');
    await client.getReceipt(creds, 'bank-1');
    expect(fetchMock).toHaveBeenCalledTimes(5);
    expect(sent(4).headers.Authorization).toBe('Bearer new');

    fetchMock.mockResolvedValueOnce(token('other')).mockResolvedValueOnce(json(receipt));
    await client.getReceipt({ merchantId: '20000', secretKey: 'x' }, 'bank-1');
    expect(sent(6).headers.Authorization).toBe('Bearer other');
  });

  it('reads the documented receipt', async () => {
    fetchMock.mockResolvedValueOnce(token()).mockResolvedValueOnce(
      json({
        order_id: 'bank-1',
        external_order_id: 'att-1',
        order_status: { key: 'refunded_partially', value: '' },
        purchase_units: {
          request_amount: '100.5',
          transfer_amount: '100.5',
          currency_code: 'GEL',
        },
        actions: [
          {
            action_id: 'act-1',
            request_channel: 'public_api',
            action: 'partial_refund',
            status: 'completed',
            amount: '10.0',
          },
        ],
        reject_reason: null,
      }),
    );
    await expect(client.getReceipt(creds, 'bank-1')).resolves.toEqual({
      orderId: 'bank-1',
      externalOrderId: 'att-1',
      status: 'refunded_partially',
      transferAmount: 10050,
      currency: 'GEL',
      rejectReason: null,
      actions: [
        {
          id: 'act-1',
          channel: 'public_api',
          kind: 'partial_refund',
          status: 'completed',
          amount: 1000,
        },
      ],
    });
  });

  it('tells a refusal from an unknown outcome', async () => {
    const refund = () =>
      client.requestRefund(creds, { orderId: 'bank-1', amount: 100, idempotencyKey: 'r' });
    fetchMock.mockResolvedValueOnce(token()).mockResolvedValueOnce(json({}, 400));
    await expect(refund()).rejects.toBeInstanceOf(BogApiError);
    fetchMock.mockResolvedValueOnce(json({}, 503));
    await expect(refund()).rejects.toBeInstanceOf(BogTransportError);
    fetchMock.mockRejectedValueOnce(new TypeError('fetch failed'));
    await expect(refund()).rejects.toBeInstanceOf(BogTransportError);
    fetchMock.mockResolvedValueOnce(json({}, 401)).mockResolvedValueOnce(json({}, 401));
    await expect(refund()).rejects.toBeInstanceOf(BogAuthError);
  });

  it('logs the reason a request was refused, and only that', async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    fetchMock
      .mockResolvedValueOnce(token())
      .mockResolvedValueOnce(
        json({ message: "callback url should start with 'https://'", payer: 'Nino' }, 400),
      );
    await expect(client.createCheckout(creds, checkout)).rejects.toBeInstanceOf(BogApiError);
    expect(warn).toHaveBeenCalledExactlyOnceWith(
      "POST refused (400): callback url should start with 'https://'",
    );
    warn.mockRestore();
  });

  it('verifies credentials by asking for a token only', async () => {
    fetchMock.mockResolvedValueOnce(token());
    await expect(client.verifyCredentials(creds)).resolves.toEqual({ ok: true });
    fetchMock.mockResolvedValueOnce(json({}, 401));
    await expect(client.verifyCredentials(creds)).resolves.toEqual({
      ok: false,
      reason: 'bad_key',
    });
    fetchMock.mockResolvedValueOnce(json({}, 502));
    await expect(client.verifyCredentials(creds)).resolves.toEqual({
      ok: false,
      reason: 'unreachable',
    });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });
});

describe('amounts', () => {
  it('converts between tetri and lari exactly', () => {
    for (const minor of [1, 29, 1050, 1999, 123456789]) expect(toMinor(toMajor(minor))).toBe(minor);
    expect(toMinor('100.5')).toBe(10050);
    expect(toMinor('0.0')).toBe(0);
    for (const bad of ['1.005', '-1', '', 'x', null, undefined]) expect(toMinor(bad)).toBeNull();
    expect(() => toMajor(0)).toThrow(RangeError);
  });
});

describe('callback signature', () => {
  it('accepts only the exact signed bytes', () => {
    const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const pem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
    const body = Buffer.from('{"event":"order_payment","body":{"a":1}}');
    const signature = createSign('RSA-SHA256').update(body).sign(privateKey, 'base64');
    expect(verifyBogSignature(body, signature, pem)).toBe(true);
    expect(verifyBogSignature(Buffer.from(`${body.toString()} `), signature, pem)).toBe(false);
    expect(verifyBogSignature(body, signature)).toBe(false);
    expect(verifyBogSignature(body, 'not base64!', pem)).toBe(false);
  });
  it('ships a readable bank key', () => {
    expect(createPublicKey(BOG_CALLBACK_PUBLIC_KEY).asymmetricKeyType).toBe('rsa');
  });
});
