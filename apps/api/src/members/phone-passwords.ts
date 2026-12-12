import * as argon2 from 'argon2';
import { Prisma, type PrismaClient } from '@fit/db';
import { memberRealm } from '../auth/account-realm';
import { phoneLoginKey } from '@fit/types';

/**
 * A one-off for gyms whose members cannot get an SMS code: every live member who
 * has never had a password is given their personal id as one, so they can sign in
 * with their phone number and that id. Members with a password keep it.
 *
 * {@link planPhonePasswords} only reads; {@link applyPhonePasswords} writes what
 * the plan says and returns what it did, which {@link rollbackPhonePasswords}
 * undoes as long as the member has not chosen a password of their own since.
 */

/** Why a member is left alone. */
export type SkipReason =
  | 'not_member_account'
  | 'has_password'
  | 'no_phone'
  | 'no_personal_id'
  | 'short_personal_id'
  | 'id_is_phone'
  | 'same_phone_and_id'
  | 'not_11_digits';

export interface PlannedMember {
  memberId: string;
  userId: string;
  name: string;
  credentialId: string | null;
  /** The credential would need its verification stamped to let a sign-in through. */
  stampVerified: boolean;
  /**
   * Invited, suspended or archived: sign-in refuses the membership itself
   * (`MEMBERSHIP_NOT_ACTIVE`) until staff activate it. The password is set anyway.
   */
  inactive: boolean;
  password: string;
}

export interface PhonePasswordPlan {
  gymId: string;
  total: number;
  toSet: PlannedMember[];
  skipped: { memberId: string; name: string; reason: SkipReason }[];
  /** Personal ids that are not the usual 11 Georgian digits, set anyway. */
  unusualIds: number;
}

/** What a member types: the id as stored, without spaces or dashes. */
export function personalIdPassword(raw: string | null | undefined): string {
  return (raw ?? '').replace(/[\s-]/g, '');
}

const MIN_PASSWORD = 6;

/** The "personal id" holds the phone number itself: anyone with the number would be in. */
function idIsPhone(password: string, phoneKey: string): boolean {
  return password.replace(/\D/g, '').includes(phoneKey);
}

/** The two reads {@link startingPasswordHash} makes; the tenant client qualifies. */
export interface StartingPasswordDb {
  $queryRaw<T>(query: Prisma.Sql): Prisma.PrismaPromise<T>;
  gymCredential: {
    findMany(args: {
      where: Prisma.GymCredentialWhereInput;
      select: { passwordHash: true };
    }): Promise<{ passwordHash: string | null }[]>;
  };
}

/** Why a member cannot sign in with phone + personal id. */
export type StartingPasswordProblem =
  | 'no_phone'
  | 'no_personal_id'
  | 'short_personal_id'
  | 'id_is_phone'
  | 'same_phone_and_id';

/**
 * The starting password of a member staff add: their personal id, when they also
 * have a phone number to sign in with. `null` leaves them without one (as before):
 * no phone or id, or another member of the gym already signs in with the same
 * number and id, which would make the two accounts indistinguishable at sign-in.
 */
export async function startingPasswordHash(
  prisma: StartingPasswordDb,
  gymId: string,
  phone: string | null | undefined,
  personalId: string | null | undefined,
  /** The member's own account, when they already have one: not a twin of itself. */
  selfUserId?: string,
): Promise<string | null> {
  const result = await startingPassword(prisma, gymId, phone, personalId, selfUserId);
  return 'hash' in result ? result.hash : null;
}

/** {@link startingPasswordHash}, saying why when there is none. */
export async function startingPassword(
  prisma: StartingPasswordDb,
  gymId: string,
  phone: string | null | undefined,
  personalId: string | null | undefined,
  selfUserId?: string,
): Promise<{ hash: string } | { problem: StartingPasswordProblem }> {
  const key = phoneLoginKey(phone);
  const password = personalIdPassword(personalId);
  if (!key) return { problem: 'no_phone' };
  if (!password) return { problem: 'no_personal_id' };
  if (password.length < MIN_PASSWORD) return { problem: 'short_personal_id' };
  if (idIsPhone(password, key)) return { problem: 'id_is_phone' };
  // Same lookup as sign-in (`AuthService.findAccountsByPhone`), in this gym's member realm.
  const realm = memberRealm(gymId);
  const rows = await prisma.$queryRaw<{ id: string }[]>(Prisma.sql`
    SELECT u.id FROM "users" u
     WHERE u.realm = ${realm}
       AND right(regexp_replace(u."phone", '\\D', '', 'g'), 9) = ${key}
    UNION
    SELECT c."userId" AS id FROM "gym_credentials" c
      JOIN "users" u ON u.id = c."userId" AND u.realm = ${realm}
     WHERE c."gymId" = ${gymId}
       AND right(regexp_replace(c."phone", '\\D', '', 'g'), 9) = ${key}
  `);
  const others = rows.filter((row) => row.id !== selfUserId);
  if (others.length > 0) {
    const hashes = await prisma.gymCredential.findMany({
      where: { gymId, userId: { in: others.map((row) => row.id) }, passwordHash: { not: null } },
      select: { passwordHash: true },
    });
    for (const { passwordHash } of hashes) {
      if (passwordHash && (await argon2.verify(passwordHash, password).catch(() => false))) {
        return { problem: 'same_phone_and_id' };
      }
    }
  }
  return { hash: await argon2.hash(password, { type: argon2.argon2id }) };
}

/**
 * After staff edit a member: the hash to store so the member signs in with the
 * personal id now on file, or `null` to leave the password as it is. A member
 * without a password gets one (a phone or id was just added or fixed); a member
 * whose password is still their previous personal id follows the corrected id.
 * A password the member chose themselves is never touched.
 */
export async function personalIdPasswordAfterEdit(
  prisma: StartingPasswordDb,
  edit: {
    gymId: string;
    userId: string;
    phone: string | null | undefined;
    previousPersonalId: string | null | undefined;
    personalId: string | null | undefined;
    currentHash: string | null;
  },
): Promise<string | null> {
  if (edit.currentHash) {
    const previous = personalIdPassword(edit.previousPersonalId);
    if (!previous || personalIdPassword(edit.personalId) === previous) return null;
    if (!(await argon2.verify(edit.currentHash, previous).catch(() => false))) return null;
  }
  return startingPasswordHash(prisma, edit.gymId, edit.phone, edit.personalId, edit.userId);
}

export async function planPhonePasswords(
  prisma: PrismaClient,
  gymSlug: string,
  /** Leave out members whose id is not the usual 11 Georgian digits. */
  options: { only11Digits?: boolean } = {},
): Promise<PhonePasswordPlan> {
  const gym = await prisma.gym.findUnique({ where: { slug: gymSlug }, select: { id: true } });
  if (!gym) throw new Error(`No gym with slug "${gymSlug}"`);

  const rows = await prisma.gymMember.findMany({
    where: { gymId: gym.id, role: 'MEMBER', deletedAt: null },
    orderBy: { joinedAt: 'asc' },
    select: {
      id: true,
      personalId: true,
      status: true,
      archivedAt: true,
      user: {
        select: {
          id: true,
          name: true,
          phone: true,
          realm: true,
          credentials: {
            where: { gymId: gym.id },
            select: {
              id: true,
              passwordHash: true,
              emailVerifiedAt: true,
              name: true,
              phone: true,
            },
          },
        },
      },
    },
  });

  const plan: PhonePasswordPlan = {
    gymId: gym.id,
    total: rows.length,
    toSet: [],
    skipped: [],
    unusualIds: 0,
  };
  const candidates: (PlannedMember & { phone: string })[] = [];
  for (const row of rows) {
    const credential = row.user.credentials[0] ?? null;
    const name = credential?.name ?? row.user.name ?? row.id;
    const skip = (reason: SkipReason) => plan.skipped.push({ memberId: row.id, name, reason });
    // Member sign-in only looks at the gym's member accounts.
    if (row.user.realm !== memberRealm(gym.id)) {
      skip('not_member_account');
      continue;
    }
    if (credential?.passwordHash) {
      skip('has_password');
      continue;
    }
    // Sign-in matches the number on the account or on this gym's credential.
    const phone = phoneLoginKey(credential?.phone) ?? phoneLoginKey(row.user.phone);
    if (!phone) {
      skip('no_phone');
      continue;
    }
    const password = personalIdPassword(row.personalId);
    if (!password) {
      skip('no_personal_id');
      continue;
    }
    if (password.length < MIN_PASSWORD) {
      skip('short_personal_id');
      continue;
    }
    if (idIsPhone(password, phone)) {
      skip('id_is_phone');
      continue;
    }
    candidates.push({
      memberId: row.id,
      userId: row.user.id,
      name,
      credentialId: credential?.id ?? null,
      stampVerified: !credential?.emailVerifiedAt,
      inactive: row.status !== 'ACTIVE' || row.archivedAt !== null,
      password,
      phone,
    });
  }

  // The same number and id twice (a person registered twice) would open whichever
  // account sign-in meets first: leave both for staff to merge.
  const seen = new Map<string, number>();
  for (const c of candidates) {
    const key = `${c.phone}|${c.password}`;
    seen.set(key, (seen.get(key) ?? 0) + 1);
  }
  for (const { phone, ...member } of candidates) {
    if ((seen.get(`${phone}|${member.password}`) ?? 0) > 1) {
      plan.skipped.push({
        memberId: member.memberId,
        name: member.name,
        reason: 'same_phone_and_id',
      });
      continue;
    }
    if (!/^\d{11}$/.test(member.password)) {
      if (options.only11Digits) {
        plan.skipped.push({
          memberId: member.memberId,
          name: member.name,
          reason: 'not_11_digits',
        });
        continue;
      }
      plan.unusualIds += 1;
    }
    plan.toSet.push(member);
  }
  return plan;
}

/** One change made, enough to undo it. */
export interface AppliedChange {
  credentialId: string;
  created: boolean;
  stampedVerified: boolean;
}

/**
 * Write what the plan says, at most `limit` members, handing each change to
 * `record` the moment it is made, so an interrupted run can still be undone.
 */
export async function applyPhonePasswords(
  prisma: PrismaClient,
  plan: PhonePasswordPlan,
  record: (change: AppliedChange) => void,
  limit = Infinity,
): Promise<number> {
  let made = 0;
  for (const member of plan.toSet) {
    if (made >= limit) break;
    const passwordHash = await argon2.hash(member.password, { type: argon2.argon2id });
    const now = new Date();
    if (member.credentialId) {
      // Only while it still has no password: a member who chose one meanwhile keeps it.
      const changed = await prisma.gymCredential.updateMany({
        where: { id: member.credentialId, passwordHash: null },
        data: { passwordHash, ...(member.stampVerified ? { emailVerifiedAt: now } : {}) },
      });
      if (changed.count !== 1) continue;
      record({
        credentialId: member.credentialId,
        created: false,
        stampedVerified: member.stampVerified,
      });
    } else {
      // The member signed in somewhere meanwhile and got a credential: leave it.
      const exists = await prisma.gymCredential.findUnique({
        where: { userId_gymId: { userId: member.userId, gymId: plan.gymId } },
        select: { id: true },
      });
      if (exists) continue;
      const created = await prisma.gymCredential.create({
        data: { userId: member.userId, gymId: plan.gymId, passwordHash, emailVerifiedAt: now },
        select: { id: true },
      });
      record({ credentialId: created.id, created: true, stampedVerified: true });
    }
    made += 1;
  }
  return made;
}

/**
 * Undo {@link applyPhonePasswords}: the password goes again (and a credential the
 * run created is removed), except where the member has since set their own.
 */
export async function rollbackPhonePasswords(
  prisma: PrismaClient,
  changes: AppliedChange[],
): Promise<{ undone: number; kept: number }> {
  let undone = 0;
  for (const change of changes) {
    const credential = await prisma.gymCredential.findUnique({
      where: { id: change.credentialId },
      select: { passwordHash: true, userId: true, gymId: true },
    });
    if (!credential?.passwordHash) continue;
    if (!(await isPersonalIdHash(prisma, credential))) continue;
    if (change.created) {
      await prisma.gymCredential.delete({ where: { id: change.credentialId } });
    } else {
      await prisma.gymCredential.update({
        where: { id: change.credentialId },
        data: { passwordHash: null, ...(change.stampedVerified ? { emailVerifiedAt: null } : {}) },
      });
    }
    await endSessions(prisma, credential);
    undone += 1;
  }
  return { undone, kept: changes.length - undone };
}

/**
 * The way out that needs no journal: every live member of the gym whose password
 * is still their personal id loses it (members who chose their own keep theirs).
 * Covers members staff added while Settings → Membership had it switched on.
 * Counts only unless `apply`.
 */
export async function clearPersonalIdPasswords(
  prisma: PrismaClient,
  gymSlug: string,
  apply: boolean,
): Promise<{ checked: number; cleared: number }> {
  const gym = await prisma.gym.findUnique({ where: { slug: gymSlug }, select: { id: true } });
  if (!gym) throw new Error(`No gym with slug "${gymSlug}"`);
  const rows = await prisma.gymCredential.findMany({
    where: { gymId: gym.id, passwordHash: { not: null } },
    select: { id: true, userId: true, gymId: true, passwordHash: true },
  });
  let cleared = 0;
  for (const row of rows) {
    if (!(await isPersonalIdHash(prisma, row))) continue;
    cleared += 1;
    if (!apply) continue;
    await prisma.gymCredential.update({ where: { id: row.id }, data: { passwordHash: null } });
    await endSessions(prisma, row);
  }
  return { checked: rows.length, cleared };
}

/** Sign the account out everywhere: refresh tokens go, access tokens stop verifying. */
async function endSessions(
  prisma: PrismaClient,
  credential: { userId: string; gymId: string },
): Promise<void> {
  await prisma.refreshToken.deleteMany({ where: { userId: credential.userId } });
  await prisma.user.update({
    where: { id: credential.userId },
    data: { tokenVersion: { increment: 1 } },
  });
}

/** Whether the stored hash is still the member's personal id, i.e. not changed since. */
async function isPersonalIdHash(
  prisma: PrismaClient,
  credential: { userId: string; gymId: string; passwordHash: string | null },
): Promise<boolean> {
  if (!credential.passwordHash) return false;
  const member = await prisma.gymMember.findFirst({
    where: { userId: credential.userId, gymId: credential.gymId, role: 'MEMBER' },
    select: { personalId: true },
  });
  const password = personalIdPassword(member?.personalId);
  return password.length > 0 && argon2.verify(credential.passwordHash, password).catch(() => false);
}
