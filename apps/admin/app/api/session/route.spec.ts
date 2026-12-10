import { NextRequest } from 'next/server';
import { afterEach, describe, expect, it, vi } from 'vitest';

// The tab-return renewal: no valid access cookie, a refresh cookie beside it, and
// the request arriving on a gym's host through the web app's proxy.
const { refreshTokens, verifyAccessToken, getServerSession, jar } = vi.hoisted(() => ({
  refreshTokens: vi.fn(),
  verifyAccessToken: vi.fn(),
  getServerSession: vi.fn(),
  jar: new Map<string, { value: string }>(),
}));

vi.mock('next/headers', () => ({
  cookies: () => Promise.resolve(jar),
  headers: () =>
    Promise.resolve(
      new Headers({ host: 'fit-admin.vercel.app', 'x-forwarded-host': 'downtown.formacore.io' }),
    ),
}));
vi.mock('@/lib/session', () => ({ getServerSession }));
vi.mock('@/lib/session-refresh', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  refreshTokens,
}));
vi.mock('@/lib/auth-session', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  verifyAccessToken,
}));

const { GET } = await import('./route');

/** An (unsigned) access token whose `exp` is `inSec` seconds away - the route only reads `exp`. */
const tokenExpiringIn = (inSec: number) =>
  `h.${Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + inSec })).toString('base64url')}.s`;

const USER = { userId: 'u1', gymId: 'g1', gymSlug: 'downtown', role: 'OWNER' };
const keepAliveRequest = () => new NextRequest('https://fit-admin.vercel.app/api/session?renew=1');

afterEach(() => {
  vi.unstubAllEnvs();
  refreshTokens.mockReset();
  verifyAccessToken.mockReset();
  getServerSession.mockReset();
  jar.clear();
});

describe('GET /api/session — renewing in place', () => {
  it("renews on this host's gym and expires the legacy parent-domain session", async () => {
    vi.stubEnv('JWT_SECRET', 'secret');
    vi.stubEnv('COOKIE_DOMAIN', '.formacore.io');
    jar.set('adminRefreshToken', { value: 'rt-old' });
    getServerSession.mockResolvedValue(null);
    refreshTokens.mockResolvedValue({ accessToken: 'a.b.c', refreshToken: 'rt-new' });
    verifyAccessToken.mockResolvedValue({ sub: 'u1', role: 'OWNER', gymSlug: 'downtown' });

    const res = await GET();

    expect(refreshTokens).toHaveBeenCalledWith('rt-old', 'downtown.formacore.io');
    const cookies = res.headers.getSetCookie();
    // The renewed pair is host-only …
    expect(
      cookies.some((c) => c.startsWith('adminRefreshToken=rt-new') && !/Domain=/i.test(c)),
    ).toBe(true);
    // … and the parent-domain copies are expired after it, not dropped by it.
    expect(cookies.filter((c) => /Domain=\.formacore\.io/.test(c))).toHaveLength(2);
    expect(await res.json()).toMatchObject({ user: { gymSlug: 'downtown' }, recoverable: false });
  });
});

describe('GET /api/session?renew=1 — the keep-alive', () => {
  it('renews a token about to expire and tells the browser when to ask next', async () => {
    vi.stubEnv('JWT_SECRET', 'secret');
    jar.set('adminAccessToken', { value: tokenExpiringIn(60) });
    jar.set('adminRefreshToken', { value: 'rt-old' });
    getServerSession.mockResolvedValue(USER);
    refreshTokens.mockResolvedValue({ accessToken: tokenExpiringIn(900), refreshToken: 'rt-new' });
    verifyAccessToken.mockResolvedValue(USER);

    const res = await GET(keepAliveRequest());

    expect(refreshTokens).toHaveBeenCalledWith('rt-old', 'downtown.formacore.io');
    expect(res.headers.getSetCookie().some((c) => c.startsWith('adminRefreshToken=rt-new'))).toBe(
      true,
    );
    const body = (await res.json()) as { accessExpiresIn: number; keepAlive: boolean };
    expect(body.keepAlive).toBe(true);
    expect(body.accessExpiresIn).toBeGreaterThan(890);
  });

  it('spends nothing while the token still has most of its life (a second tab)', async () => {
    vi.stubEnv('JWT_SECRET', 'secret');
    jar.set('adminAccessToken', { value: tokenExpiringIn(880) });
    jar.set('adminRefreshToken', { value: 'rt-new' });
    getServerSession.mockResolvedValue(USER);

    const res = await GET(keepAliveRequest());

    expect(refreshTokens).not.toHaveBeenCalled();
    expect(res.headers.getSetCookie()).toEqual([]);
    expect(((await res.json()) as { accessExpiresIn: number }).accessExpiresIn).toBeGreaterThan(
      870,
    );
  });

  it('never renews underneath an impersonation, and tells the browser not to keep it alive', async () => {
    vi.stubEnv('JWT_SECRET', 'secret');
    jar.set('impersonationToken', { value: tokenExpiringIn(30) });
    jar.set('adminAccessToken', { value: tokenExpiringIn(30) });
    jar.set('adminRefreshToken', { value: 'rt' });
    getServerSession.mockResolvedValue(USER);

    const res = await GET(keepAliveRequest());

    expect(refreshTokens).not.toHaveBeenCalled();
    expect(((await res.json()) as { keepAlive: boolean }).keepAlive).toBe(false);
  });

  it('does not renew ahead when the keep-alive is switched off', async () => {
    vi.stubEnv('JWT_SECRET', 'secret');
    vi.stubEnv('ADMIN_SESSION_KEEPALIVE', 'false');
    jar.set('adminAccessToken', { value: tokenExpiringIn(30) });
    jar.set('adminRefreshToken', { value: 'rt' });
    getServerSession.mockResolvedValue(USER);

    const res = await GET(keepAliveRequest());

    expect(refreshTokens).not.toHaveBeenCalled();
    expect(((await res.json()) as { keepAlive: boolean }).keepAlive).toBe(false);
  });
});
