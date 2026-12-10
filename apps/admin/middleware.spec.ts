import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { middleware } from './middleware';

const SECRET = 'test-secret';

/** A signed HS256 access token, as the API mints them. */
async function accessToken(claims: Record<string, unknown>): Promise<string> {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const body = `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode({
    type: 'access',
    exp: Math.floor(Date.now() / 1000) + 600,
    ...claims,
  })}`;
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(SECRET),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const signature = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(body));
  return `${body}.${Buffer.from(signature).toString('base64url')}`;
}

/** A console request as it arrives behind the web app's `/admin` rewrite. */
function request(path: string, cookie: string, headers: Record<string, string> = {}) {
  return new NextRequest(`https://fit-admin.vercel.app${path}`, {
    headers: {
      host: 'fit-admin.vercel.app',
      'x-forwarded-host': 'downtown.formacore.io',
      'x-forwarded-proto': 'https',
      cookie,
      ...headers,
    },
  });
}

const cleared = (res: Response, name: string) =>
  res.headers.getSetCookie().filter((c) => c.startsWith(`${name}=;`));

beforeEach(() => {
  vi.stubEnv('JWT_SECRET', SECRET);
  vi.stubEnv('NEXT_PUBLIC_ROOT_DOMAIN', 'formacore.io');
  vi.stubEnv('COOKIE_DOMAIN', '.formacore.io');
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('admin middleware — wrong-gym sessions', () => {
  it('lets staff through on their own gym’s host', async () => {
    const token = await accessToken({ sub: 'u1', role: 'OWNER', gymSlug: 'downtown' });
    const res = await middleware(request('/members', `adminAccessToken=${token}`));
    expect(res.headers.get('location')).toBeNull();
  });

  it('sends another gym’s session to this host’s sign-in, clearing it everywhere', async () => {
    const token = await accessToken({ sub: 'u1', role: 'OWNER', gymSlug: 'riverside' });
    const res = await middleware(request('/members?page=2', `adminAccessToken=${token}`));
    const location = new URL(res.headers.get('location') ?? '');
    expect(location.origin).toBe('https://downtown.formacore.io');
    expect(location.pathname).toBe('/admin/login');
    expect(location.searchParams.get('from')).toBe('/admin/members?page=2');
    // Host-only and legacy parent-domain copies of both cookies.
    expect(cleared(res, 'adminAccessToken')).toHaveLength(2);
    expect(cleared(res, 'adminRefreshToken')).toHaveLength(2);
  });

  it('drops only the impersonation when that is what names another gym', async () => {
    const token = await accessToken({ sub: 'owner', role: 'OWNER', gymSlug: 'riverside' });
    const res = await middleware(request('/members', `impersonationToken=${token}`));
    expect(new URL(res.headers.get('location') ?? '').pathname).toBe('/admin/login');
    expect(cleared(res, 'impersonationToken')).toHaveLength(1);
    expect(cleared(res, 'adminAccessToken')).toHaveLength(0);
  });

  it('compares nothing on a host that names no gym, or for a token without the claim', async () => {
    const other = await accessToken({ sub: 'u1', role: 'OWNER', gymSlug: 'riverside' });
    const onApp = await middleware(
      request('/members', `adminAccessToken=${other}`, { 'x-forwarded-host': 'app.formacore.io' }),
    );
    expect(onApp.headers.get('location')).toBeNull();

    const legacy = await accessToken({ sub: 'u1', role: 'OWNER', gymId: 'g-riverside' });
    const noClaim = await middleware(request('/members', `adminAccessToken=${legacy}`));
    expect(noClaim.headers.get('location')).toBeNull();
  });

  it('clears the session on the sign-in page when the API refused it', async () => {
    const res = await middleware(request('/login?reason=tenant', 'adminAccessToken=whatever'));
    expect(res.headers.get('location')).toBeNull();
    expect(cleared(res, 'adminAccessToken')).toHaveLength(2);
    expect(cleared(res, 'impersonationToken')).toHaveLength(1);
  });

  it('leaves an ordinary visit to the sign-in page alone', async () => {
    const token = await accessToken({ sub: 'u1', role: 'OWNER', gymSlug: 'downtown' });
    const res = await middleware(request('/login', `adminAccessToken=${token}`));
    expect(res.headers.getSetCookie()).toEqual([]);
  });

  it('refreshes with the tenant host and refuses a pair minted for another gym', async () => {
    const renewed = await accessToken({ sub: 'u1', role: 'OWNER', gymSlug: 'riverside' });
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(Response.json({ accessToken: renewed, refreshToken: 'rt2' }));
    vi.stubGlobal('fetch', fetchMock);

    const res = await middleware(
      request('/members', 'adminRefreshToken=rt', { 'sec-fetch-dest': 'document' }),
    );

    const init = fetchMock.mock.calls[0]?.[1];
    expect(new Headers(init?.headers).get('x-tenant-host')).toBe('downtown.formacore.io');
    expect(new URL(res.headers.get('location') ?? '').pathname).toBe('/admin/login');
    expect(res.headers.getSetCookie().some((c) => c.startsWith('adminRefreshToken=rt2'))).toBe(
      false,
    );
  });

  it('writes a matching refreshed pair host-only and expires the legacy copy', async () => {
    const renewed = await accessToken({ sub: 'u1', role: 'OWNER', gymSlug: 'downtown' });
    vi.stubGlobal(
      'fetch',
      vi
        .fn<typeof fetch>()
        .mockResolvedValue(Response.json({ accessToken: renewed, refreshToken: 'rt2' })),
    );

    const res = await middleware(
      request('/members', 'adminRefreshToken=rt', { 'sec-fetch-dest': 'document' }),
    );

    const cookies = res.headers.getSetCookie();
    expect(res.headers.get('location')).toBeNull();
    expect(cookies.find((c) => c.startsWith('adminRefreshToken=rt2'))).not.toMatch(/Domain=/i);
    expect(cleared(res, 'adminRefreshToken')).toHaveLength(1);
  });
});

describe('admin middleware — keep-alive renewal beyond page loads', () => {
  /** A fetch that hands back a renewed pair for `downtown`. */
  async function stubRenewal(gymSlug = 'downtown') {
    const renewed = await accessToken({ sub: 'u1', role: 'OWNER', gymSlug });
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(Response.json({ accessToken: renewed, refreshToken: 'rt2' }));
    vi.stubGlobal('fetch', fetchMock);
    return { renewed, fetchMock };
  }

  it('renews on a sidebar click (an RSC request, not a page load) instead of bouncing to sign-in', async () => {
    const { renewed, fetchMock } = await stubRenewal();
    const res = await middleware(
      request('/trainers', 'adminRefreshToken=rt; NEXT_LOCALE=ka', { 'sec-fetch-dest': 'empty' }),
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(res.headers.get('location')).toBeNull();
    expect(
      res.headers.getSetCookie().some((c) => c.startsWith(`adminAccessToken=${renewed}`)),
    ).toBe(true);
  });

  it('hands the renewed token to the page or server action that runs next', async () => {
    const { renewed } = await stubRenewal();
    const res = await middleware(
      new NextRequest('https://fit-admin.vercel.app/members', {
        method: 'POST',
        headers: {
          host: 'fit-admin.vercel.app',
          'x-forwarded-host': 'downtown.formacore.io',
          'sec-fetch-dest': 'empty',
          'next-action': 'abc123',
          cookie: 'adminAccessToken=expired; adminRefreshToken=rt; NEXT_LOCALE=ka',
        },
      }),
    );
    expect(res.headers.get('location')).toBeNull();
    // What Next hands the route as the request's cookies.
    const forwarded = res.headers.get('x-middleware-request-cookie') ?? '';
    expect(forwarded).toContain(`adminAccessToken=${renewed}`);
    expect(forwarded).toContain('adminRefreshToken=rt2');
    expect(forwarded).toContain('NEXT_LOCALE=ka');
    expect(forwarded).not.toContain('adminAccessToken=expired');
  });

  it('does not spend the refresh token on a recognisable prefetch', async () => {
    const { fetchMock } = await stubRenewal();
    const res = await middleware(
      request('/trainers', 'adminRefreshToken=rt', { 'next-router-prefetch': '1' }),
    );
    expect(fetchMock).not.toHaveBeenCalled();
    expect(new URL(res.headers.get('location') ?? '').pathname).toBe('/admin/login');
  });

  it('goes back to page-load-only renewal when ADMIN_SESSION_KEEPALIVE is off', async () => {
    vi.stubEnv('ADMIN_SESSION_KEEPALIVE', 'false');
    const { fetchMock } = await stubRenewal();
    const res = await middleware(
      request('/trainers', 'adminRefreshToken=rt', { 'sec-fetch-dest': 'empty' }),
    );
    expect(fetchMock).not.toHaveBeenCalled();
    expect(new URL(res.headers.get('location') ?? '').pathname).toBe('/admin/login');
  });

  it('still sends a session the API refuses to renew to the sign-in', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockResolvedValue(Response.json({ code: 'X' }, { status: 401 })),
    );
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const res = await middleware(request('/trainers', 'adminRefreshToken=rt'));
    expect(new URL(res.headers.get('location') ?? '').pathname).toBe('/admin/login');
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('refresh-failed'));
    warn.mockRestore();
  });
});

describe('admin middleware — the sign-in page restores a renewable session', () => {
  async function stubRenewal(gymSlug = 'downtown') {
    const renewed = await accessToken({ sub: 'u1', role: 'OWNER', gymSlug });
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(Response.json({ accessToken: renewed, refreshToken: 'rt2' }));
    vi.stubGlobal('fetch', fetchMock);
    return fetchMock;
  }

  it('sends the operator back where they were, signed in, without a password', async () => {
    await stubRenewal();
    const res = await middleware(
      request(`/login?from=${encodeURIComponent('/admin/members?page=2')}`, 'adminRefreshToken=rt'),
    );
    const location = new URL(res.headers.get('location') ?? '');
    expect(location.origin).toBe('https://downtown.formacore.io');
    expect(`${location.pathname}${location.search}`).toBe('/admin/members?page=2');
    const cookies = res.headers.getSetCookie();
    expect(cookies.some((c) => c.startsWith('adminRefreshToken=rt2'))).toBe(true);
    expect(cookies.some((c) => c.startsWith('adminSessionRestore=1'))).toBe(true);
  });

  it.each([
    'https://evil.example/steal',
    '//evil.example/steal',
    '/\\evil.example',
    '/members',
    '/admin/login?from=/admin/login',
  ])('never follows an unsafe or looping return path (%s)', async (from) => {
    await stubRenewal();
    const res = await middleware(
      request(`/login?from=${encodeURIComponent(from)}`, 'adminRefreshToken=rt'),
    );
    const location = new URL(res.headers.get('location') ?? '');
    expect(location.origin).toBe('https://downtown.formacore.io');
    expect(location.pathname.startsWith('/admin')).toBe(true);
    expect(location.pathname).not.toBe('/admin/login');
  });

  it('shows the form instead of restoring twice in a row (loop breaker)', async () => {
    const fetchMock = await stubRenewal();
    const res = await middleware(
      request('/login?from=%2Fadmin%2Fmembers', 'adminRefreshToken=rt; adminSessionRestore=1'),
    );
    expect(fetchMock).not.toHaveBeenCalled();
    expect(res.headers.get('location')).toBeNull();
  });

  it('shows the form when the refresh token is no longer accepted', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 401 })),
    );
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const res = await middleware(request('/login?from=%2Fadmin%2Fmembers', 'adminRefreshToken=rt'));
    expect(res.headers.get('location')).toBeNull();
    expect(res.headers.getSetCookie()).toEqual([]);
    warn.mockRestore();
  });

  it('does not restore a session renewed for another gym', async () => {
    await stubRenewal('riverside');
    const res = await middleware(request('/login?from=%2Fadmin%2Fmembers', 'adminRefreshToken=rt'));
    expect(res.headers.get('location')).toBeNull();
    expect(res.headers.getSetCookie().some((c) => c.startsWith('adminRefreshToken=rt2'))).toBe(
      false,
    );
  });

  it('does not restore after the API refused the session for this host', async () => {
    const fetchMock = await stubRenewal();
    await middleware(request('/login?reason=tenant', 'adminRefreshToken=rt'));
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('does not restore when the keep-alive is switched off', async () => {
    vi.stubEnv('ADMIN_SESSION_KEEPALIVE', 'off');
    const fetchMock = await stubRenewal();
    const res = await middleware(request('/login?from=%2Fadmin%2Fmembers', 'adminRefreshToken=rt'));
    expect(fetchMock).not.toHaveBeenCalled();
    expect(res.headers.get('location')).toBeNull();
  });
});

describe('admin middleware — the basePath root', () => {
  it('sends staff on to /dashboard, keeping the query', async () => {
    const token = await accessToken({ sub: 'u1', role: 'OWNER', gymSlug: 'downtown' });
    const res = await middleware(request('/?period=week', `adminAccessToken=${token}`));
    const location = new URL(res.headers.get('location') ?? 'about:blank');
    expect(location.origin).toBe('https://downtown.formacore.io');
    expect(location.pathname).toMatch(/\/dashboard$/);
    expect(location.searchParams.get('period')).toBe('week');
  });

  it('lets /dashboard itself through', async () => {
    const token = await accessToken({ sub: 'u1', role: 'RECEPTIONIST', gymSlug: 'downtown' });
    const res = await middleware(request('/dashboard', `adminAccessToken=${token}`));
    expect(res.headers.get('location')).toBeNull();
  });

  it('still sends a signed-out visit to the root to the sign-in', async () => {
    const res = await middleware(request('/', ''));
    expect(res.headers.get('location')).toContain('/login');
  });
});

describe('admin session isolation', () => {
  it('uses its own identity when both surface sessions coexist', async () => {
    const own = await accessToken({ sub: 'own-user', role: 'OWNER', gymSlug: 'downtown' });
    const other = await accessToken({ sub: 'other-user', role: 'MEMBER', gymSlug: 'downtown' });
    const res = await middleware(
      request('/dashboard', `memberAccessToken=${other}; adminAccessToken=${own}`),
    );
    expect(res.headers.get('location')).toBeNull();
  });

  it('ignores the other surface and the legacy shared jar without spending their refresh tokens', async () => {
    const token = await accessToken({
      sub: 'same-email-user',
      role: 'MEMBER',
      gymSlug: 'downtown',
    });
    const fetchMock = vi.fn<typeof fetch>();
    vi.stubGlobal('fetch', fetchMock);
    const res = await middleware(
      request(
        '/dashboard',
        `memberAccessToken=${token}; memberRefreshToken=other-rt; accessToken=${token}; refreshToken=legacy-rt`,
        { 'sec-fetch-dest': 'document' },
      ),
    );
    expect(new URL(res.headers.get('location') ?? '').pathname).toBe('/admin/login');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(res.headers.getSetCookie()).toEqual([]);
  });

  it('rejects the wrong role even when copied into this surface cookie', async () => {
    const token = await accessToken({
      sub: 'same-email-user',
      role: 'MEMBER',
      gymSlug: 'downtown',
    });
    const res = await middleware(request('/dashboard', `adminAccessToken=${token}`));
    expect(new URL(res.headers.get('location') ?? '').pathname).toBe('/admin/login');
  });

  it('renders login with legacy cookies without a redirect loop', async () => {
    const res = await middleware(request('/login', 'accessToken=legacy; refreshToken=legacy-rt'));
    expect(res.headers.get('location')).toBeNull();
  });
});

describe('staff password recovery', () => {
  it.each(['/forgot-password', '/reset-password?token=reset-token'])(
    'allows %s without either surface session',
    async (path) => {
      const res = await middleware(request(path, ''));
      expect(res.headers.get('location')).toBeNull();
      expect(res.status).toBe(200);
    },
  );
});
