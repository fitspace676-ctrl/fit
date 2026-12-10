import { vi } from 'vitest';
import type Redis from 'ioredis';
import { AuthService } from '../auth/auth.service';
import { memberRealm, staffRealm } from '../auth/account-realm';

export const PHONE = '599000321';
export const GYM = { id: 'phone-reset-test-gym', slug: 'phone-reset-test', name: 'Test Gym' };
export const INPUT = { phone: PHONE, gymSlug: GYM.slug, code: '123456', password: 'new-password' };
export const KEY = `phone-reset:${GYM.id}:${PHONE}`;
export function account(id = 'oldest', gymId = GYM.id, staff = false) {
  return {
    id,
    realm: staff ? staffRealm(gymId) : memberRealm(gymId),
    phone: '+995 599 00 03 21',
    passwordHash: null,
    emailVerifiedAt: null,
    isSuperAdmin: false,
    credentials: [
      {
        gymId,
        phone: null,
        passwordHash: null,
        emailVerifiedAt: null,
        gym: { slug: GYM.slug, name: GYM.name, status: 'ACTIVE' },
      },
    ],
  };
}

/** Invented accounts only. Integration specs supply Redis to exercise the actual Lua. */
export function phoneResetFixture(redisClient?: Redis) {
  const redis = {
    get: vi.fn<() => Promise<string | null>>().mockResolvedValue(null),
    set: vi.fn().mockResolvedValue('OK'),
    eval: vi.fn().mockResolvedValue(1),
  };
  const client = {
    gym: { findUnique: vi.fn().mockResolvedValue(GYM) },
    user: {
      findMany: vi.fn().mockResolvedValue([account()]),
      findUnique: vi.fn().mockResolvedValue({ tokenVersion: 0, isSuperAdmin: false }),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
    $queryRaw: vi.fn().mockResolvedValue([{ id: 'oldest' }]),
    gymCredential: {
      upsert: vi.fn().mockResolvedValue({}),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
    gymMember: {
      findFirst: vi.fn().mockResolvedValue({ id: 'membership' }),
      findMany: vi.fn().mockResolvedValue([
        {
          gymId: GYM.id,
          role: 'MEMBER',
          joinedAt: new Date(0),
          gym: { slug: GYM.slug, status: 'ACTIVE' },
        },
      ]),
    },
  };
  const transaction = vi.fn(async (fn: (db: typeof client) => Promise<void>) => fn(client));
  const tokens = {
    revokeAllForUser: vi.fn().mockResolvedValue(undefined),
    issueTokenPair: vi.fn().mockResolvedValue({ accessToken: 'access', refreshToken: 'refresh' }),
  };
  const sms = {
    isEnabled: vi.fn().mockResolvedValue(true),
    send: vi.fn().mockResolvedValue({ status: 'sent' }),
  };
  const service = new AuthService(
    { client: { ...client, $transaction: transaction } } as never,
    { client: redisClient ?? redis } as never,
    tokens as never,
    {} as never,
    {} as never,
    {} as never,
    sms as never,
  );
  return { service, redis, client, tokens, sms, transaction };
}
