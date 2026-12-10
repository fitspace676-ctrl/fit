import { NextRequest } from 'next/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  cookieHeaderWith,
  safeReturnPath,
  sessionKeepAliveEnabled,
  shouldRenewInMiddleware,
} from './session-refresh';

afterEach(() => {
  vi.unstubAllEnvs();
});

const req = (headers: Record<string, string>) =>
  new NextRequest('https://fit-admin.vercel.app/members', { headers });

describe('safeReturnPath', () => {
  it.each([
    ['/admin/members?page=2', '/admin/members?page=2'],
    ['/admin', '/admin'],
    ['/admin/login', '/admin'],
    ['/admin/login?from=%2Fadmin%2Flogin', '/admin'],
  ])('keeps a console path %s', (from, expected) => {
    expect(safeReturnPath(from, '/admin')).toBe(expected);
  });

  it.each([
    null,
    '',
    'https://evil.example/admin',
    '//evil.example/admin',
    '/\\evil.example',
    '/admin\\..\\x',
    'javascript:alert(1)',
    '/members',
    '/administrator',
  ])('refuses %s', (from) => {
    expect(safeReturnPath(from, '/admin')).toBeNull();
  });
});

describe('cookieHeaderWith', () => {
  it('replaces the session pair and keeps every other cookie', () => {
    const header = cookieHeaderWith(
      'NEXT_LOCALE=ka; adminAccessToken=old; adminRefreshToken=rt; theme=dark',
      {
        accessToken: 'new.access',
        refreshToken: 'rt2',
      },
    );
    const parts = header.split('; ');
    expect(parts).toContain('NEXT_LOCALE=ka');
    expect(parts).toContain('theme=dark');
    expect(parts).toContain('adminAccessToken=new.access');
    expect(parts).toContain('adminRefreshToken=rt2');
    expect(header).not.toContain('=old');
    expect(parts.filter((p) => p.startsWith('adminRefreshToken='))).toHaveLength(1);
  });

  it('writes the pair when the request carried no cookies', () => {
    expect(cookieHeaderWith(null, { accessToken: 'a', refreshToken: 'r' })).toBe(
      'adminAccessToken=a; adminRefreshToken=r',
    );
  });
});

describe('the keep-alive switch', () => {
  it('is on unless switched off', () => {
    expect(sessionKeepAliveEnabled()).toBe(true);
    for (const off of ['false', '0', 'off', ' FALSE ']) {
      vi.stubEnv('ADMIN_SESSION_KEEPALIVE', off);
      expect(sessionKeepAliveEnabled()).toBe(false);
    }
  });

  it('renews on any request but a prefetch while on, on page loads only while off', () => {
    expect(shouldRenewInMiddleware(req({ 'sec-fetch-dest': 'empty' }))).toBe(true);
    expect(shouldRenewInMiddleware(req({}))).toBe(true);
    expect(shouldRenewInMiddleware(req({ 'next-router-prefetch': '1' }))).toBe(false);
    expect(shouldRenewInMiddleware(req({ purpose: 'prefetch' }))).toBe(false);

    vi.stubEnv('ADMIN_SESSION_KEEPALIVE', 'false');
    expect(shouldRenewInMiddleware(req({ 'sec-fetch-dest': 'empty' }))).toBe(false);
    expect(shouldRenewInMiddleware(req({ 'sec-fetch-dest': 'document' }))).toBe(true);
  });
});
