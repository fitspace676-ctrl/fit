import { Logger } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('../../config/env', () => ({ env: { SENDER_API_URL: 'https://sender.ge/api/' } }));
import { SenderClient } from './sender-client';

const fetchMock = vi.fn<typeof fetch>();
const client = new SenderClient();
const input = { destination: '599123456', content: 'გამარჯობა & test', smsno: 1 as const };
beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('SenderClient', () => {
  it('posts encoded fields and reads the balance', async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ data: { balance: '12.34' } })));
    expect(await client.getBalance('private&key')).toEqual({ ok: true, balance: '12.34' });
    const [url, options] = fetchMock.mock.calls[0]!;
    expect(url).toBe('https://sender.ge/api/getBalance.php');
    expect(options?.method).toBe('POST');
    expect(options?.headers).toMatchObject({ 'Content-Type': 'application/x-www-form-urlencoded' });
    expect(
      new URLSearchParams(typeof options?.body === 'string' ? options.body : '').get('apikey'),
    ).toBe('private&key');
  });
  it('sends a single encoded request and reads only its message id', async () => {
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ data: [{ messageId: 'm1', statusId: 1 }] })),
    );
    expect(await client.send('key', input)).toEqual({ ok: true, messageId: 'm1' });
    const [url, options] = fetchMock.mock.calls[0]!;
    expect(url).toBe('https://sender.ge/api/send.php');
    expect(
      Object.fromEntries(
        new URLSearchParams(typeof options?.body === 'string' ? options.body : ''),
      ),
    ).toEqual({
      apikey: 'key',
      ...input,
      smsno: '1',
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
  it.each([400, 401, 403, 429, 500, 503])('maps HTTP %s safely', async (status) => {
    fetchMock.mockImplementation(() => Promise.resolve(new Response('{}', { status })));
    expect(await client.getBalance('key')).toEqual({
      ok: false,
      reason: status >= 500 ? 'unreachable' : 'bad_key',
    });
    expect(await client.send('key', input)).toEqual({
      ok: false,
      reason: status >= 500 ? 'unreachable' : 'rejected',
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
  it.each([{}, { data: {} }, { data: [] }, null])(
    'rejects JSON missing success fields: %o',
    async (body) => {
      fetchMock.mockImplementation(() => Promise.resolve(new Response(JSON.stringify(body))));
      expect(await client.getBalance('key')).toEqual({ ok: false, reason: 'bad_key' });
      expect(await client.send('key', input)).toEqual({ ok: false, reason: 'rejected' });
    },
  );
  it('reads the balance from the one-row list the live API returns', async () => {
    // Recorded from sender.ge on 2026-12-04: a valid key was refused as a bad one.
    fetchMock.mockResolvedValue(
      new Response(
        JSON.stringify({ data: [{ balance: '0.27', overdraft: '95.1200', overdue: '2.53' }] }),
      ),
    );
    expect(await client.getBalance('key')).toEqual({ ok: true, balance: '0.27' });
  });

  it('accepts a numeric balance and message id', async () => {
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ data: { balance: 0 } })));
    expect(await client.getBalance('key')).toEqual({ ok: true, balance: '0' });
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ data: [{ messageId: 42 }] })));
    expect(await client.send('key', input)).toEqual({ ok: true, messageId: '42' });
  });
  it('never reads success fields from a refusal', async () => {
    fetchMock.mockImplementation(() =>
      Promise.resolve(new Response(JSON.stringify({ data: { balance: '5' } }), { status: 404 })),
    );
    expect(await client.getBalance('key')).toEqual({ ok: false, reason: 'bad_key' });
  });
  it('logs the status and shape of a refusal, never its values', async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ message: 'secret-text 599123456' }), { status: 404 }),
    );
    await client.getBalance('private-key');
    fetchMock.mockResolvedValueOnce(new Response('<html>private-key</html>'));
    await client.getBalance('private-key');
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ data: [{ statusId: 3, qnt: 'x' }] })),
    );
    await client.send('private-key', input);
    const lines = warn.mock.calls.map((call) => String(call[0]));
    expect(lines).toEqual([
      'Sender getBalance refused: HTTP 404, body {message:string}',
      'Sender getBalance refused: HTTP 200, body not-json',
      'Sender send refused: HTTP 200, body {data:array(1) of {statusId:number,qnt:string}}',
    ]);
    expect(lines.join(' ')).not.toMatch(/private-key|599123456|secret-text|გამარჯობა/);
    warn.mockRestore();
  });
  it('does not expose or retry a transport failure', async () => {
    fetchMock.mockRejectedValue(new Error('private key and phone from upstream'));
    expect(await client.send('key', input)).toEqual({ ok: false, reason: 'unreachable' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
  it('aborts after 15 seconds without retrying', async () => {
    vi.useFakeTimers();
    fetchMock.mockImplementation(
      (_url, options) =>
        new Promise((_resolve, reject) => {
          options?.signal?.addEventListener('abort', () => reject(new Error('abort')));
        }),
    );
    const sending = client.send('key', input);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(await sending).toEqual({ ok: false, reason: 'unreachable' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
