// @fit/admin — middleware-side session refresh (edge runtime).
//
// The access token is short-lived (15 min); without a refresh step an expired
// token bounces staff back to the web app's sign-in even though they hold a valid
// 30-day refresh token — the "logged out after a few minutes" symptom. This lets
// the admin middleware silently mint a new session from the refresh cookie.
//
// The API rotates the refresh token on every use and accepts a just-rotated one
// again for 20 seconds while its family is alive, so overlapping renewals are
// safe; reuse after that window revokes the family. `shouldRenewInMiddleware`
// decides which requests may spend it (see `sessionKeepAliveEnabled`).

import type { NextRequest } from 'next/server';
import { ACCESS_TOKEN_COOKIE } from '@/lib/auth-session';
import { REFRESH_TOKEN_COOKIE, sessionCookieOptions } from '@/lib/session-cookies';
import { tenantHostHeaders } from '@/lib/tenant-host';

export { REFRESH_TOKEN_COOKIE };

/** Base URL of the @fit/api backend. */
const API_URL = (process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:3000').replace(/\/+$/, '');

/** Refresh-cookie lifetime (seconds) — matches the API's 30-day refresh TTL. */
const REFRESH_MAX_AGE = 60 * 60 * 24 * 30;

/** Access-cookie lifetime when the token carries no `exp` (seconds). */
const DEFAULT_ACCESS_MAX_AGE = 60 * 60;

/** A freshly-rotated token pair from `POST /auth/refresh`. */
export interface RefreshedTokens {
  accessToken: string;
  refreshToken: string;
}

/** A `Set-Cookie`-ready descriptor for a refreshed session cookie. */
export interface SessionCookie {
  name: string;
  value: string;
  options: {
    httpOnly: true;
    sameSite: 'lax';
    secure: boolean;
    path: string;
    maxAge: number;
  };
}

/**
 * Whether this request is a genuine navigation we should spend a refresh on, so
 * rotation stays single-flight per user action.
 *
 * **Only a document load qualifies.** This used to also accept an RSC navigation
 * (`rsc: 1`) and to exclude prefetches by their headers, but none of those
 * headers survive to middleware: behind the tenant proxy the request arrives
 * carrying `sec-fetch-*` and `x-forwarded-*` and nothing else — no `rsc`, no
 * `next-router-prefetch`, no `purpose`. Those branches were therefore dead code
 * that read as though RSC navigations were covered when they never were, which is
 * how an expired token survived long enough to answer a `router.refresh()` with a
 * redirect to the sign-in page and empty the console's whole sidebar.
 *
 * The prefetch guards are kept for the case where the headers do reach us (a
 * direct, unproxied deployment): they cost nothing and still express the intent.
 */
export function isNavigationRequest(req: NextRequest): boolean {
  if (isPrefetchRequest(req)) return false;
  return req.headers.get('sec-fetch-dest') === 'document';
}

/** A link prefetch, when its headers survive to us (they do not behind the proxy). */
export function isPrefetchRequest(req: NextRequest): boolean {
  if (req.headers.get('next-router-prefetch')) return true;
  const purpose = req.headers.get('purpose') ?? req.headers.get('x-purpose');
  return purpose === 'prefetch';
}

/**
 * The session keep-alive: the browser renews the access token before it runs
 * out, the middleware renews an expired one on ANY console request (not only a
 * full page load), and the sign-in page restores a session the refresh cookie
 * can still renew. On unless `ADMIN_SESSION_KEEPALIVE` is `false`/`0`/`off` -
 * the switch that puts back the old, navigation-only renewal without a revert.
 *
 * Why it exists: with renewal on full page loads only, an operator working in
 * one tab clicked a sidebar link (an RSC request, not a document load) after the
 * 15-minute access token lapsed and was sent to the sign-in page with a
 * perfectly good 30-day refresh token in the jar. Production showed a front desk
 * signing in again every 15-30 minutes.
 */
export function sessionKeepAliveEnabled(): boolean {
  const raw = process.env.ADMIN_SESSION_KEEPALIVE?.trim().toLowerCase();
  return !(raw === 'false' || raw === '0' || raw === 'off');
}

/**
 * Whether the middleware should spend the refresh token on this request.
 *
 * With the keep-alive on: every request but a recognisable prefetch. Concurrent
 * renewals are safe - the API accepts a rotated token again for 20 seconds as
 * long as its family is alive - and the browser's own timer renews ahead of
 * expiry, so the middleware meets an expired token only after a sleep or a
 * failed timer. Off: genuine page loads only, as before.
 */
export function shouldRenewInMiddleware(req: NextRequest): boolean {
  if (!sessionKeepAliveEnabled()) return isNavigationRequest(req);
  return !isPrefetchRequest(req);
}

/**
 * `from` as a same-app return path under `basePath`, or `null`. Anything else -
 * another origin, a protocol-relative `//host`, a backslash trick, a path outside
 * the console - is refused, so the sign-in page cannot be turned into an open
 * redirect by a crafted link.
 */
export function safeReturnPath(from: string | null, basePath: string): string | null {
  if (!from || !from.startsWith('/') || from.startsWith('//') || from.includes('\\')) return null;
  let url: URL;
  try {
    url = new URL(from, 'https://console.invalid');
  } catch {
    return null;
  }
  if (url.origin !== 'https://console.invalid') return null;
  const root = basePath || '/';
  const inside =
    basePath === '' || url.pathname === basePath || url.pathname.startsWith(`${basePath}/`);
  if (!inside) return null;
  const login = `${basePath}/login`;
  if (url.pathname === login || url.pathname.startsWith(`${login}/`)) return root;
  return `${url.pathname}${url.search}`;
}

/**
 * The request's `cookie` header with the renewed pair written over the old
 * values, so the page or server action this request goes on to run reads the
 * NEW access token through `cookies()` rather than the expired one it arrived
 * with (a server action would otherwise call the API with it and fail).
 */
export function cookieHeaderWith(original: string | null, pair: RefreshedTokens): string {
  const replace = new Map<string, string>([
    [ACCESS_TOKEN_COOKIE, pair.accessToken],
    [REFRESH_TOKEN_COOKIE, pair.refreshToken],
  ]);
  const kept = (original ?? '')
    .split(';')
    .map((part) => part.trim())
    .filter((part) => part.length > 0 && !replace.has(part.split('=', 1)[0] ?? ''));
  for (const [name, value] of replace) kept.push(`${name}=${value}`);
  return kept.join('; ');
}

/**
 * Exchange a refresh token for a fresh pair via `POST /auth/refresh`, or `null`.
 * `tenantHost` is the public host the refresh happens on, so the API can keep a
 * token that predates its gym pin on this gym rather than the primary one.
 */
export async function refreshTokens(
  refreshToken: string,
  tenantHost?: string | null,
): Promise<RefreshedTokens | null> {
  try {
    const res = await fetch(`${API_URL}/auth/refresh`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...tenantHostHeaders(tenantHost) },
      body: JSON.stringify({ refreshToken }),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { accessToken?: unknown; refreshToken?: unknown };
    if (typeof data.accessToken === 'string' && typeof data.refreshToken === 'string') {
      return { accessToken: data.accessToken, refreshToken: data.refreshToken };
    }
    return null;
  } catch {
    return null;
  }
}

/** Seconds until the access token's `exp`, or the fallback lifetime (edge-safe). */
function accessTokenMaxAge(token: string): number {
  const payload = token.split('.')[1];
  if (!payload) return DEFAULT_ACCESS_MAX_AGE;
  try {
    const b64 = payload.replace(/-/g, '+').replace(/_/g, '/');
    const claims = JSON.parse(atob(b64)) as { exp?: unknown };
    if (typeof claims.exp === 'number') {
      return Math.max(0, claims.exp - Math.floor(Date.now() / 1000));
    }
  } catch {
    /* fall through to the default */
  }
  return DEFAULT_ACCESS_MAX_AGE;
}

/**
 * The two httpOnly cookie descriptors that carry a refreshed session forward —
 * host-only (see `lib/session-cookies.ts`). The caller appends the legacy
 * parent-domain clear after setting them.
 */
export function sessionCookies(pair: RefreshedTokens): SessionCookie[] {
  return [
    {
      name: ACCESS_TOKEN_COOKIE,
      value: pair.accessToken,
      options: sessionCookieOptions(accessTokenMaxAge(pair.accessToken)),
    },
    {
      name: REFRESH_TOKEN_COOKIE,
      value: pair.refreshToken,
      options: sessionCookieOptions(REFRESH_MAX_AGE),
    },
  ];
}
