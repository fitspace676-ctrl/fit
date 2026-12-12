import { describe, expect, it, vi } from 'vitest';
import type { PrismaClient } from '@fit/db';
import { personalIdPassword, planPhonePasswords } from './phone-passwords';

const GYM = 'gym-1';

function member(
  id: string,
  opts: {
    personalId?: string | null;
    phone?: string | null;
    credentialPhone?: string | null;
    passwordHash?: string | null;
    verified?: boolean;
    credential?: boolean;
    realm?: string;
    status?: string;
  } = {},
) {
  return {
    id,
    status: opts.status ?? 'ACTIVE',
    archivedAt: null as Date | null,
    personalId: opts.personalId === undefined ? '01001012345' : opts.personalId,
    user: {
      id: `u-${id}`,
      name: id,
      phone: opts.phone === undefined ? '+995 593 10 07 33' : opts.phone,
      realm: opts.realm ?? `${GYM}:member`,
      credentials:
        opts.credential === false
          ? []
          : [
              {
                id: `c-${id}`,
                passwordHash: opts.passwordHash ?? null,
                emailVerifiedAt: opts.verified ? new Date() : null,
                name: null,
                phone: opts.credentialPhone ?? null,
              },
            ],
    },
  };
}

function prisma(rows: ReturnType<typeof member>[]) {
  return {
    gym: { findUnique: vi.fn().mockResolvedValue({ id: GYM }) },
    gymMember: { findMany: vi.fn().mockResolvedValue(rows) },
  } as unknown as PrismaClient;
}

describe('planPhonePasswords', () => {
  it('sets the personal id only for members who can sign in by phone and have no password', async () => {
    const plan = await planPhonePasswords(
      prisma([
        member('ok', { verified: true }),
        member('no-credential', { credential: false, personalId: '01001054321' }),
        member('has-pw', { passwordHash: 'hash' }),
        member('no-phone', { phone: null }),
        member('no-id', { personalId: '  ' }),
        member('short-id', { personalId: '123' }),
        member('legacy', { realm: `gym:${GYM}` }),
      ]),
      'synergy',
    );

    expect(plan.toSet.map((m) => [m.memberId, m.password, m.stampVerified])).toEqual([
      ['ok', '01001012345', false],
      ['no-credential', '01001054321', true],
    ]);
    expect(plan.toSet[1]?.credentialId).toBeNull();
    expect(Object.fromEntries(plan.skipped.map((s) => [s.memberId, s.reason]))).toEqual({
      'has-pw': 'has_password',
      'no-phone': 'no_phone',
      'no-id': 'no_personal_id',
      'short-id': 'short_personal_id',
      legacy: 'not_member_account',
    });
  });

  it('accepts the phone on the gym credential when the account has none', async () => {
    const plan = await planPhonePasswords(
      prisma([member('m', { phone: null, credentialPhone: '593100733' })]),
      'synergy',
    );
    expect(plan.toSet).toHaveLength(1);
  });

  it('leaves out both members of a duplicate (same number, same id) but not a family', async () => {
    const plan = await planPhonePasswords(
      prisma([
        member('dup-1', { phone: '593100733' }),
        member('dup-2', { phone: '+995593100733' }),
        member('sibling', { phone: '593100733', personalId: '01001099999' }),
      ]),
      'synergy',
    );
    expect(plan.toSet.map((m) => m.memberId)).toEqual(['sibling']);
    expect(plan.skipped.map((s) => s.reason)).toEqual(['same_phone_and_id', 'same_phone_and_id']);
  });

  it('counts ids that are not 11 digits but still sets them', async () => {
    const plan = await planPhonePasswords(
      prisma([member('passport', { personalId: 'AB 123-456' })]),
      'synergy',
    );
    expect(plan.toSet[0]?.password).toBe('AB123456');
    expect(plan.unusualIds).toBe(1);
  });

  it('with only11Digits, leaves out every id that is not 11 digits', async () => {
    const plan = await planPhonePasswords(
      prisma([
        member('georgian'),
        member('passport', { personalId: 'AB123456', phone: '599000001' }),
        member('nine', { personalId: '100101234', phone: '599000002' }),
      ]),
      'synergy',
      { only11Digits: true },
    );
    expect(plan.toSet.map((m) => m.memberId)).toEqual(['georgian']);
    expect(plan.skipped.map((s) => [s.memberId, s.reason])).toEqual([
      ['passport', 'not_11_digits'],
      ['nine', 'not_11_digits'],
    ]);
    expect(plan.unusualIds).toBe(0);
  });

  it('leaves out a member whose personal id field holds their phone number', async () => {
    const plan = await planPhonePasswords(
      prisma([
        member('same', { phone: '593100733', personalId: '593100733' }),
        member('prefixed', { phone: '593100734', personalId: '995593100734' }),
      ]),
      'synergy',
    );
    expect(plan.toSet).toEqual([]);
    expect(plan.skipped.map((s) => s.reason)).toEqual(['id_is_phone', 'id_is_phone']);
  });

  it('refuses an unknown gym', async () => {
    const client = prisma([]);
    (client.gym.findUnique as ReturnType<typeof vi.fn>).mockResolvedValue(null);
    await expect(planPhonePasswords(client, 'nope')).rejects.toThrow('No gym');
  });
});

it('sets an invited member too, flagged as unable to sign in until activated', async () => {
  const plan = await planPhonePasswords(
    prisma([member('active'), member('invited', { status: 'INVITED', personalId: '01001000001' })]),
    'synergy',
  );
  expect(plan.toSet.map((m) => [m.memberId, m.inactive])).toEqual([
    ['active', false],
    ['invited', true],
  ]);
});

describe('personalIdPassword', () => {
  it('drops spaces and dashes only', () => {
    expect(personalIdPassword(' 010 010-12345 ')).toBe('01001012345');
    expect(personalIdPassword(null)).toBe('');
  });
});
