import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { PrismaClient } from '@fit/db';
import {
  applyPhonePasswords,
  clearPersonalIdPasswords,
  planPhonePasswords,
  rollbackPhonePasswords,
  type AppliedChange,
  type SkipReason,
} from './phone-passwords';

/**
 * `pnpm --filter @fit/api jobs:phone-passwords --gym <slug> [--only-11-digits] [--list] [--apply [--limit N]]`
 * `pnpm --filter @fit/api jobs:phone-passwords --rollback <journal>`
 * `pnpm --filter @fit/api jobs:phone-passwords --gym <slug> --clear [--apply]`
 *
 * Without `--apply` nothing is written: it reports how many members would get
 * their personal id as a password, and who is left out and why. `--apply` writes
 * it, at most `--limit` members, and journals every change as it is made (one JSON
 * line each, after a header with the state before) to a file `--rollback` undoes.
 * `--clear` takes the personal-id password off everyone who still has it. Never
 * prints a personal id or a phone number.
 */
const REASONS: Record<SkipReason, string> = {
  not_member_account: 'not a member sign-in account (cannot sign in either way)',
  has_password: 'already has a password (kept)',
  no_phone: 'no phone number',
  no_personal_id: 'no personal id',
  short_personal_id: 'personal id under 6 characters',
  id_is_phone: 'personal id field holds the phone number',
  same_phone_and_id: 'same phone + id as another member (duplicate)',
  not_11_digits: 'personal id not 11 digits (--only-11-digits)',
};

function arg(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  return index === -1 ? undefined : process.argv[index + 1];
}
const flag = (name: string) => process.argv.includes(name);

async function main(): Promise<void> {
  const prisma = new PrismaClient();
  try {
    const journal = arg('--rollback');
    if (journal) {
      const changes = readFileSync(journal, 'utf8')
        .split('\n')
        .filter((line) => line.trim())
        .map((line) => JSON.parse(line) as AppliedChange & { header?: true })
        .filter((entry) => !entry.header);
      const result = await rollbackPhonePasswords(prisma, changes);
      console.log(
        `Rolled back ${result.undone}; kept ${result.kept} the member has changed since.`,
      );
      return;
    }

    const gym = arg('--gym');
    if (!gym) throw new Error('Pass --gym <slug>');
    const apply = flag('--apply');

    if (flag('--clear')) {
      const result = await clearPersonalIdPasswords(prisma, gym, apply);
      console.log(
        `Gym ${gym}: ${result.cleared} of ${result.checked} passwords are the personal id` +
          (apply
            ? ' and were removed.'
            : '.\n\nDRY RUN: nothing was changed. Add --apply to remove them.'),
      );
      return;
    }

    const plan = await planPhonePasswords(prisma, gym, { only11Digits: flag('--only-11-digits') });
    const counts = new Map<SkipReason, number>();
    for (const s of plan.skipped) counts.set(s.reason, (counts.get(s.reason) ?? 0) + 1);
    const name = await prisma.gym.findUnique({ where: { slug: gym }, select: { name: true } });
    console.log(`Gym ${gym} (${name?.name}): ${plan.total} live members`);
    console.log(`  will get personal id as password: ${plan.toSet.length}`);
    console.log(`    of which the id is not 11 digits: ${plan.unusualIds}`);
    console.log(
      `    of which sign-in was blocked until now (unverified): ${plan.toSet.filter((m) => m.stampVerified).length}`,
    );
    console.log(
      `    of which the membership is invited / suspended / archived (cannot sign in until activated): ${plan.toSet.filter((m) => m.inactive).length}`,
    );
    for (const [reason, label] of Object.entries(REASONS) as [SkipReason, string][]) {
      console.log(`  skipped, ${label}: ${counts.get(reason) ?? 0}`);
    }
    if (flag('--list')) {
      for (const s of plan.skipped.filter((x) => x.reason !== 'has_password')) {
        console.log(`    - ${s.name} (${s.memberId}): ${REASONS[s.reason]}`);
      }
    }
    if (!apply) {
      console.log('\nDRY RUN: nothing was changed. Re-run with --apply to write.');
      return;
    }

    const limit = arg('--limit') ? Number(arg('--limit')) : Infinity;
    if (!(limit > 0)) throw new Error('--limit must be a positive number');
    const file = `phone-passwords-${gym}-${new Date().toISOString().replace(/[:.]/g, '-')}.jsonl`;
    // The state before, member by member — none of them had a password.
    writeFileSync(
      file,
      JSON.stringify({
        header: true,
        gym,
        gymId: plan.gymId,
        at: new Date().toISOString(),
        before: plan.toSet.map((m) => ({
          memberId: m.memberId,
          userId: m.userId,
          credentialId: m.credentialId,
          passwordHash: null,
          verified: !m.stampVerified,
        })),
      }) + '\n',
    );
    console.log(`\nJournal: ${file} (keep it; undo with --rollback ${file})`);
    const made = await applyPhonePasswords(
      prisma,
      plan,
      (change) => appendFileSync(file, JSON.stringify(change) + '\n'),
      limit,
    );
    console.log(`Set ${made} passwords. Undo with: --rollback ${file}`);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
