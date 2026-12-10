import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import Redis from 'ioredis';
import { GYM, INPUT, KEY, PHONE, phoneResetFixture } from '../test/phone-reset.fixture';

vi.mock('argon2', () => ({ hash: vi.fn().mockResolvedValue('new-hash'), argon2id: 2 }));

/** Actual Redis scripts, with fake accounts and SMS: no database or provider writes. */
describe('phone reset Redis limits and atomic consumption', () => {
  const redis = new Redis(process.env.REDIS_URL ?? 'redis://localhost:6379');
  let ctx: ReturnType<typeof phoneResetFixture>;
  const cleanup = () => redis.del(KEY, `${KEY}:cooldown`, `${KEY}:daily`);
  beforeEach(async () => {
    await cleanup();
    ctx = phoneResetFixture(redis);
  });
  afterAll(async () => {
    await cleanup();
    await redis.quit();
  });
  const request = () => ctx.service.requestPasswordReset({ phone: PHONE, gymSlug: GYM.slug }, 'en');
  const sentCode = () =>
    (ctx.sms.send.mock.calls.at(-1) as [string, { content: string }])[1].content.match(/\d{6}/)![0];

  it('allows one concurrent request, then only five messages in 24 hours', async () => {
    await Promise.all([request(), request(), request()]);
    expect(ctx.sms.send).toHaveBeenCalledTimes(1);
    expect(await redis.ttl(`${KEY}:cooldown`)).toBeGreaterThan(0);
    expect(await redis.ttl(`${KEY}:daily`)).toBeGreaterThan(86300);
    for (let i = 0; i < 5; i++) {
      await redis.del(`${KEY}:cooldown`);
      await request();
    }
    expect(ctx.sms.send).toHaveBeenCalledTimes(5);
    expect(await redis.get(`${KEY}:daily`)).toBe('5');
  });

  it('increments wrong attempts without extending TTL, deletes the fifth, refuses the correct code afterwards', async () => {
    await request();
    const correct = sentCode();
    const wrong = correct === '000000' ? '000001' : '000000';
    await redis.expire(KEY, 30);
    for (let attempt = 1; attempt <= 5; attempt++) {
      await expect(ctx.service.resetPassword({ ...INPUT, code: wrong })).rejects.toMatchObject({
        response: { code: 'RESET_CODE_INVALID' },
      });
      const raw = await redis.get(KEY);
      if (attempt < 5) {
        expect((JSON.parse(raw!) as { attempts: number }).attempts).toBe(attempt);
        expect(await redis.ttl(KEY)).toBeLessThanOrEqual(30);
      } else expect(raw).toBeNull();
    }
    await expect(ctx.service.resetPassword({ ...INPUT, code: correct })).rejects.toMatchObject({
      status: 400,
    });
  });

  it('consumes a correct code once under concurrent completion', async () => {
    await request();
    const input = { ...INPUT, code: sentCode() };
    const results = await Promise.allSettled([
      ctx.service.resetPassword(input),
      ctx.service.resetPassword(input),
    ]);
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(await redis.get(KEY)).toBeNull();
    expect(ctx.tokens.issueTokenPair).toHaveBeenCalledTimes(1);
  });

  it('refuses an expired code', async () => {
    await request();
    const code = sentCode();
    await redis.expire(KEY, 0);
    await expect(ctx.service.resetPassword({ ...INPUT, code })).rejects.toMatchObject({
      response: { code: 'RESET_CODE_INVALID' },
    });
  });
});
