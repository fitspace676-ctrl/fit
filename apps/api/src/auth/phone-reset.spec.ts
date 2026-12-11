import { createHash } from 'node:crypto';
import { Logger } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { account, GYM, INPUT, KEY, PHONE, phoneResetFixture } from '../test/phone-reset.fixture';

vi.mock('argon2', () => ({ hash: vi.fn().mockResolvedValue('new-hash'), argon2id: 2 }));

const digest = (salt: string, code: string) =>
  createHash('sha256').update(`${salt}:${code}`).digest('hex');
const acknowledgement = {
  message: 'If an account exists for that address, a reset link has been sent',
};
const invalid = { response: { code: 'RESET_CODE_INVALID' }, status: 400 };

describe('phone password reset', () => {
  let ctx: ReturnType<typeof phoneResetFixture>;
  beforeEach(() => {
    ctx = phoneResetFixture();
  });

  it('sends a six-digit code to the stored number with a salted digest and ten-minute TTL', async () => {
    await expect(
      ctx.service.requestPasswordReset({ phone: PHONE }, 'en', GYM.slug),
    ).resolves.toEqual(acknowledgement);
    const [gymId, sms] = ctx.sms.send.mock.calls[0] as [
      string,
      { to: string; content: string; kind: string },
    ];
    expect(gymId).toBe(GYM.id);
    expect(sms.to).toBe('+995 599 00 03 21');
    expect(sms.kind).toBe('informational');
    expect(sms.content).toMatch(/^Test Gym: password reset code \d{6}\. Valid for 10 min\.$/);
    const code = sms.content.match(/\d{6}/)![0];
    const [key, raw, ex, ttl] = ctx.redis.set.mock.calls[0] as [string, string, string, number];
    const value = JSON.parse(raw) as { salt: string; hash: string; attempts: number };
    expect([key, ex, ttl]).toEqual([KEY, 'EX', 600]);
    expect(typeof value.salt).toBe('string');
    expect(value).toEqual({
      salt: value.salt,
      hash: digest(value.salt, code),
      attempts: 0,
    });
    expect(raw).not.toContain(`"code":"${code}"`);
  });

  it('uses the credential number and Georgian SMS when requested', async () => {
    const member = account();
    member.phone = '555000111';
    ctx.client.user.findMany.mockResolvedValue([
      { ...member, credentials: [{ ...member.credentials[0], phone: '+995599000321' }] },
    ]);
    await ctx.service.requestPasswordReset({ phone: PHONE, gymSlug: GYM.slug }, 'ka');
    const [, sms] = ctx.sms.send.mock.calls[0] as [string, { to: string; content: string }];
    expect(sms.to).toBe('+995599000321');
    expect(sms.content).toContain('პაროლის აღდგენის კოდი');
  });

  it.each(['missing', 'staff', 'other-gym', 'no-sender', 'rate-limited', 'no-gym'])(
    'returns the same response without sending: %s',
    async (scenario) => {
      if (scenario === 'missing') ctx.client.user.findMany.mockResolvedValue([]);
      if (scenario === 'staff')
        ctx.client.user.findMany.mockResolvedValue([account('staff', GYM.id, true)]);
      if (scenario === 'other-gym')
        ctx.client.user.findMany.mockResolvedValue([account('other', 'other-gym')]);
      if (scenario === 'no-sender') ctx.sms.isEnabled.mockResolvedValue(false);
      if (scenario === 'rate-limited') ctx.redis.eval.mockResolvedValue(0);
      await expect(
        ctx.service.requestPasswordReset({
          phone: PHONE,
          ...(scenario === 'no-gym' ? {} : { gymSlug: GYM.slug }),
        }),
      ).resolves.toEqual(acknowledgement);
      expect(ctx.sms.send).not.toHaveBeenCalled();
      expect(ctx.redis.set).not.toHaveBeenCalled();
    },
  );

  it('does not send for a staff audience or an unknown gym', async () => {
    await ctx.service.requestPasswordReset({ phone: PHONE, gymSlug: GYM.slug, audience: 'staff' });
    ctx.client.gym.findUnique.mockResolvedValue(null);
    await ctx.service.requestPasswordReset({ phone: PHONE, gymSlug: 'unknown' });
    expect(ctx.sms.send).not.toHaveBeenCalled();
  });

  it('uses the same account cap as phone sign-in', async () => {
    ctx.redis.get.mockResolvedValue(JSON.stringify({ salt: 'salt', hash: 'hash', attempts: 0 }));
    ctx.client.user.findMany.mockResolvedValue(
      Array.from({ length: 25 }, (_, i) => account(`member-${i}`)),
    );
    await ctx.service.resetPassword(INPUT);
    expect(ctx.client.gymCredential.upsert).toHaveBeenCalledTimes(8);
  });

  it('leaves a trace when the provider refuses the SMS, without the number or the code', async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    ctx.sms.send.mockResolvedValue({ status: 'failed', reason: 'rejected' });
    await expect(
      ctx.service.requestPasswordReset({ phone: PHONE, gymSlug: GYM.slug }),
    ).resolves.toEqual(acknowledgement);
    expect(warn).toHaveBeenCalledWith(
      `Phone password-reset SMS for gym ${GYM.id} was not sent: failed (rejected)`,
    );
    warn.mockRestore();
  });

  it('keeps provider failure generic', async () => {
    ctx.sms.send.mockRejectedValue(new Error('unreachable'));
    await expect(
      ctx.service.requestPasswordReset({ phone: PHONE, gymSlug: GYM.slug }),
    ).resolves.toEqual(acknowledgement);
  });

  it('sets only this gym’s member passwords, revokes each session, and signs in the oldest', async () => {
    ctx.redis.get.mockResolvedValue(
      JSON.stringify({ salt: 'salt', hash: digest('salt', INPUT.code), attempts: 0 }),
    );
    ctx.client.user.findMany.mockResolvedValue([
      account(),
      account('younger'),
      account('staff', GYM.id, true),
      account('other', 'other'),
    ]);
    await expect(ctx.service.resetPassword(INPUT)).resolves.toEqual({
      accessToken: 'access',
      refreshToken: 'refresh',
      sessionIssued: true,
    });
    expect(ctx.client.gymCredential.upsert.mock.calls).toEqual(
      ['oldest', 'younger'].map((userId) => [
        {
          where: { userId_gymId: { userId, gymId: GYM.id } },
          create: { userId, gymId: GYM.id, passwordHash: 'new-hash' },
          update: { passwordHash: 'new-hash' },
        },
      ]),
    );
    expect(ctx.tokens.revokeAllForUser.mock.calls).toEqual([
      ['oldest', GYM.id],
      ['younger', GYM.id],
    ]);
    expect(ctx.tokens.issueTokenPair).toHaveBeenCalledWith(
      'oldest',
      expect.objectContaining({ gymId: GYM.id }),
    );
    // The code proves the number, so both accounts pass the sign-in gate afterwards:
    // each gets its credential at this gym, and its identity, stamped verified.
    type Stamp = [{ where: Record<string, unknown>; data: { emailVerifiedAt: unknown } }];
    const credentialStamps = ctx.client.gymCredential.updateMany.mock.calls as Stamp[];
    expect(credentialStamps.map(([arg]) => arg.where)).toEqual(
      ['oldest', 'younger'].map((userId) => ({ userId, gymId: GYM.id, emailVerifiedAt: null })),
    );
    expect(credentialStamps.every(([arg]) => arg.data.emailVerifiedAt instanceof Date)).toBe(true);
    const userStamps = ctx.client.user.updateMany.mock.calls as Stamp[];
    expect(userStamps.map(([arg]) => arg.where)).toEqual([
      { id: 'oldest', emailVerifiedAt: null },
      { id: 'younger', emailVerifiedAt: null },
    ]);
  });

  it.each(['wrong', 'attempts-exhausted', 'expired'])(
    'rejects %s without changing a password',
    async (scenario) => {
      ctx.redis.get.mockResolvedValue(
        scenario === 'expired'
          ? null
          : JSON.stringify({
              salt: 'salt',
              hash: 'other',
              attempts: scenario === 'attempts-exhausted' ? 4 : 0,
            }),
      );
      ctx.redis.eval.mockResolvedValue(0);
      await expect(ctx.service.resetPassword(INPUT)).rejects.toMatchObject(invalid);
      expect(ctx.client.gymCredential.upsert).not.toHaveBeenCalled();
      expect(ctx.tokens.issueTokenPair).not.toHaveBeenCalled();
    },
  );

  it('sets the password but issues no session for an inactive membership', async () => {
    ctx.redis.get.mockResolvedValue(JSON.stringify({ salt: 'salt', hash: 'hash', attempts: 0 }));
    ctx.client.gymMember.findFirst.mockResolvedValue(null);
    await expect(ctx.service.resetPassword(INPUT)).resolves.toEqual({
      ok: true,
      sessionIssued: false,
    });
    expect(ctx.tokens.issueTokenPair).not.toHaveBeenCalled();
  });
});
