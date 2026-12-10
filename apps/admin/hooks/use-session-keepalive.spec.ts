import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const USER = { userId: 'u1', gymId: 'g1', role: 'OWNER' };

/** A fresh copy of the hook module: its session state is module-level. */
async function loadHook() {
  vi.resetModules();
  return import('./use-session');
}

const sessionAnswer = (body: Record<string, unknown>) => Response.json(body);
const urls = (fetchMock: ReturnType<typeof vi.fn>) =>
  fetchMock.mock.calls.map((call) => String(call[0]));

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('keepAliveDelay', () => {
  it('renews a minute before expiry, never sooner than the floor', async () => {
    const { keepAliveDelay, MIN_RENEW_DELAY_MS } = await loadHook();
    expect(keepAliveDelay(900, true)).toBe(840_000);
    expect(keepAliveDelay(70, true)).toBe(MIN_RENEW_DELAY_MS);
    expect(keepAliveDelay(0, true)).toBe(MIN_RENEW_DELAY_MS);
  });

  it('schedules nothing when switched off or without a token', async () => {
    const { keepAliveDelay } = await loadHook();
    expect(keepAliveDelay(900, false)).toBeNull();
    expect(keepAliveDelay(undefined, true)).toBeNull();
  });
});

describe('the keep-alive timer', () => {
  it('renews before the access token runs out, again and again, without any page load', async () => {
    const fetchMock = vi
      .fn()
      .mockImplementation(() =>
        Promise.resolve(sessionAnswer({ user: USER, accessExpiresIn: 900, keepAlive: true })),
      );
    vi.stubGlobal('fetch', fetchMock);
    const { ensureSessionChecked } = await loadHook();

    await ensureSessionChecked();
    expect(urls(fetchMock)).toEqual(['/api/session']);

    // 14 minutes in: the renewal asks, a minute ahead of the 15-minute expiry.
    await vi.advanceTimersByTimeAsync(839_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(urls(fetchMock)[1]).toBe('/api/session?renew=1');

    // And it keeps going for a whole shift.
    await vi.advanceTimersByTimeAsync(840_000 * 3);
    expect(fetchMock).toHaveBeenCalledTimes(5);
  });

  it('stops after a sign-out', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(sessionAnswer({ user: USER, accessExpiresIn: 900, keepAlive: true }))
      .mockResolvedValue(sessionAnswer({ user: null, recoverable: false, keepAlive: true }));
    vi.stubGlobal('fetch', fetchMock);
    const { ensureSessionChecked } = await loadHook();

    await ensureSessionChecked();
    await vi.advanceTimersByTimeAsync(840_000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('does nothing when the server switched the keep-alive off', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(sessionAnswer({ user: USER, accessExpiresIn: 900, keepAlive: false }));
    vi.stubGlobal('fetch', fetchMock);
    const { ensureSessionChecked } = await loadHook();

    await ensureSessionChecked();
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('retries a renewal that could not reach the server, keeping the session', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(sessionAnswer({ user: USER, accessExpiresIn: 900, keepAlive: true }))
      .mockRejectedValueOnce(new TypeError('network down'))
      .mockResolvedValue(sessionAnswer({ user: USER, accessExpiresIn: 900, keepAlive: true }));
    vi.stubGlobal('fetch', fetchMock);
    const hook = await loadHook();

    await hook.ensureSessionChecked();
    await vi.advanceTimersByTimeAsync(840_000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(hook.RENEW_RETRY_MS);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(urls(fetchMock)[2]).toBe('/api/session?renew=1');
  });

  it('keeps trying when an expired token could not be renewed this time', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(sessionAnswer({ user: null, recoverable: true, keepAlive: true }))
      .mockResolvedValue(sessionAnswer({ user: USER, accessExpiresIn: 900, keepAlive: true }));
    vi.stubGlobal('fetch', fetchMock);
    const hook = await loadHook();

    await hook.ensureSessionChecked();
    await vi.advanceTimersByTimeAsync(hook.RENEW_RETRY_MS);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('renews through the browser lock so tabs take turns', async () => {
    const request = vi.fn((_name: string, work: () => Promise<unknown>) => work());
    vi.stubGlobal('navigator', { locks: { request } });
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(sessionAnswer({ user: USER, accessExpiresIn: 900, keepAlive: true })),
    );
    const { ensureSessionChecked } = await loadHook();

    await ensureSessionChecked();
    expect(request).toHaveBeenCalledWith('fit-admin-session-renew', expect.any(Function));
  });
});
