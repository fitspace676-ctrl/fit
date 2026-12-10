// @fit/admin — session cookie endpoint.
//
// The console signs operators in at `/admin/login`, so this route covers the
// whole session lifecycle: *set* it (`POST`, from that sign-in), *read* it
// (`GET`, for the client `useSession()` hook, which can't read an httpOnly
// cookie) and *clear* it (`DELETE`, sign-out).
//
// The console writes admin-only cookies; the member portal owns its separate
// session. Verified consumers accept only staff roles.

import { cookies, headers } from 'next/headers';
import { NextResponse, type NextRequest } from 'next/server';
import { ACCESS_TOKEN_COOKIE, IMPERSONATION_TOKEN_COOKIE } from '@/lib/auth-session';
import { getServerSession } from '@/lib/session';
import { refreshTokens, sessionCookies, sessionKeepAliveEnabled } from '@/lib/session-refresh';
import { renewSession } from '@/lib/session-renewal';
import { verifyAccessToken } from '@/lib/auth-session';
import {
  REFRESH_TOKEN_COOKIE,
  appendLegacySessionClear,
  clearImpersonationCookies,
  clearSessionCookies,
  sessionCookieOptions,
} from '@/lib/session-cookies';
import { resolveTenantHost } from '@/lib/tenant-host';

/** Refresh-cookie lifetime (seconds) — mirrors the web app's. */
const REFRESH_MAX_AGE = 60 * 60 * 24 * 30;

/** Access-cookie lifetime when the token carries no `exp` (seconds). */
const DEFAULT_ACCESS_MAX_AGE = 60 * 60;

/**
 * A keep-alive request renews the access token once it has this many seconds
 * left or fewer. The browser asks a minute before expiry, so this leaves room
 * for a late timer without renewing a token that has most of its life ahead.
 */
const RENEW_AHEAD_SEC = 120;

/**
 * Seconds until the access token's `exp`, or the fallback lifetime. The token is
 * *not* verified here — the cookie's lifetime is a storage detail, and every
 * consumer re-verifies the signature before trusting a claim.
 */
function accessTokenMaxAge(token: string): number {
  const payload = token.split('.')[1];
  if (!payload) return DEFAULT_ACCESS_MAX_AGE;
  try {
    const b64 = payload.replace(/-/g, '+').replace(/_/g, '/');
    const claims = JSON.parse(Buffer.from(b64, 'base64').toString('utf8')) as { exp?: unknown };
    if (typeof claims.exp === 'number') {
      return Math.max(0, claims.exp - Math.floor(Date.now() / 1000));
    }
  } catch {
    /* fall through to the default */
  }
  return DEFAULT_ACCESS_MAX_AGE;
}

/**
 * `GET /api/session` — the verified session, for the client `useSession()` hook.
 *
 * When the access cookie is not valid, the answer also says whether the session is
 * **recoverable**: whether a refresh token is sitting beside it.
 *
 * That flag is the difference between two states this route used to conflate. The
 * access token lives 15 minutes and the refresh token 30 days, so an operator who
 * left the tab open over lunch comes back with the first expired and the second
 * perfectly good. `middleware.ts` renews it silently — but only on genuine
 * navigations, and this route is reached by `fetch()`, which carries neither
 * `sec-fetch-dest: document` nor the RSC header. So the honest answer was "no
 * valid access token", and the client read it as "signed out" and emptied the
 * whole sidebar.
 *
 * This route deliberately does **not** refresh the token itself. The API rotates
 * the refresh token on every use and revokes the family when one is reused, so
 * rotation has exactly one owner — the middleware — and adding a second one here
 * raced it: the rotated token landed in the cookie jar, the next RSC refresh sent
 * the stale one, and the reuse detector logged the operator out for real. Instead
 * the flag lets the client keep its nav and ask for a navigation, which the
 * middleware then refreshes through the single path built for it.
 */
/**
 * `GET /api/session` - the session as the browser sees it, renewed in place when
 * the access token has expired. See {@link renewSession} for why it renews here
 * rather than leaving that to a navigation.
 */
export async function GET(req?: NextRequest): Promise<NextResponse> {
  const [current, cookieStore, requestHeaders] = await Promise.all([
    getServerSession(),
    cookies(),
    headers(),
  ]);
  const secret = process.env.JWT_SECRET;
  // The renewal happens on this gym's host, like the middleware's: the API keeps a
  // token that predates its gym pin on this gym rather than the primary one.
  const tenantHost = resolveTenantHost(
    requestHeaders.get('x-forwarded-host'),
    requestHeaders.get('host'),
  );
  const keepAlive = sessionKeepAliveEnabled();
  const currentAccess = cookieStore.get(ACCESS_TOKEN_COOKIE)?.value;
  // `?renew=1` is the browser's keep-alive timer asking shortly before expiry.
  // Never for an impersonation: that session is meant to run out, and renewing the
  // tenant session underneath it would not extend it anyway.
  const impersonated = Boolean(cookieStore.get(IMPERSONATION_TOKEN_COOKIE)?.value);
  const renewAhead =
    keepAlive && !impersonated && current && currentAccess && req?.nextUrl.searchParams.get('renew')
      ? { expiresInSec: accessTokenMaxAge(currentAccess), withinSec: RENEW_AHEAD_SEC }
      : undefined;
  const { user, recoverable, refreshed } = await renewSession({
    current,
    refreshToken: cookieStore.get(REFRESH_TOKEN_COOKIE)?.value ?? null,
    refresh: (token) => refreshTokens(token, tenantHost),
    verify: (token) => (secret ? verifyAccessToken(token, secret) : Promise.resolve(null)),
    renewAhead,
  });

  // The client hook's own expiry check: how long the access token it is riding on
  // (the renewed one, if this call renewed) stays valid. `accessExpiresIn` is in
  // seconds and RELATIVE, so a browser whose clock is off still schedules its
  // renewal correctly; `accessExpiresAt` (Unix ms, server clock) is kept for
  // older tabs still running the previous script.
  const activeAccess = refreshed?.accessToken ?? currentAccess;
  const accessExpiresIn = user && activeAccess ? accessTokenMaxAge(activeAccess) : undefined;
  const accessExpiresAt =
    accessExpiresIn !== undefined ? Date.now() + accessExpiresIn * 1000 : undefined;

  const res = NextResponse.json({
    user,
    recoverable,
    accessExpiresAt,
    accessExpiresIn,
    keepAlive: keepAlive && !impersonated,
  });
  if (refreshed) {
    for (const cookie of sessionCookies(refreshed)) {
      res.cookies.set(cookie.name, cookie.value, cookie.options);
    }
    // Last, as in the middleware: a later `cookies.set` would drop the raw clear.
    appendLegacySessionClear(res);
  }
  return res;
}

/**
 * `POST /api/session` — persist a freshly-issued token pair as httpOnly cookies.
 *
 * Used by staff sign-in, invitation acceptance and staff password recovery.
 * Stores the console's own httpOnly cookies, separate from member cookies.
 */
export async function POST(req: NextRequest): Promise<NextResponse> {
  const body = (await req.json().catch(() => null)) as {
    accessToken?: unknown;
    refreshToken?: unknown;
  } | null;
  const accessToken = typeof body?.accessToken === 'string' ? body.accessToken : null;
  const refreshToken = typeof body?.refreshToken === 'string' ? body.refreshToken : null;
  if (!accessToken || !refreshToken) {
    return NextResponse.json({ error: 'INVALID_BODY' }, { status: 400 });
  }

  const res = new NextResponse(null, { status: 204 });
  res.cookies.set(
    ACCESS_TOKEN_COOKIE,
    accessToken,
    sessionCookieOptions(accessTokenMaxAge(accessToken)),
  );
  res.cookies.set(REFRESH_TOKEN_COOKIE, refreshToken, sessionCookieOptions(REFRESH_MAX_AGE));
  // A parent-domain session from before the switch would otherwise sit beside
  // the new one under the same names, and the browser sends both.
  appendLegacySessionClear(res);
  return res;
}

/**
 * `DELETE /api/session` — clear the session cookies (sign-out).
 *
 * The impersonation cookies go too — a "sign out" that left an operator still
 * acting as the gym's owner would be a sign-out in name only. Signing out is the
 * blunter sibling of `/impersonation/exit`, which drops only the impersonation
 * and puts back the session underneath. They are cleared FIRST: the session
 * clear appends raw legacy `Set-Cookie` headers that a later `cookies.set` would
 * wipe.
 */
export function DELETE(): NextResponse {
  const res = new NextResponse(null, { status: 204 });
  clearImpersonationCookies(res);
  clearSessionCookies(res);
  return res;
}
