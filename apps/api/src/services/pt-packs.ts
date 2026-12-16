import { ConflictException } from '@nestjs/common';
import { CreditPackStatus, ServiceSessionStatus } from '@fit/db';
import type { CreditPackTransactionClient } from '../billing/credit-packs.service';

/**
 * How a pack of service sessions ("10 sessions with Dato") is spent.
 *
 * Booking HOLDS a session on the pack and a confirmed visit SPENDS it:
 * `remainingCredits` drops only on COMPLETED, while every BOOKED session naming
 * the pack counts against what can still be booked. So a no-show or a
 * cancellation gives the session back by itself, and ten credits can never hold
 * eleven bookings.
 */

/** `409` when a session can no longer be taken from the pack. */
function packEmpty(): ConflictException {
  return new ConflictException({
    message: 'The pack has no sessions left',
    code: 'PACK_EMPTY',
  });
}

/**
 * Take the pack's row lock for the rest of the transaction, then say whether a
 * session is still free on it. The write is what serialises two bookings racing
 * for the last session: the second waits here and counts the first one's hold.
 */
async function hasFreeSession(tx: CreditPackTransactionClient, packId: string): Promise<boolean> {
  const locked = await tx.creditPack.updateMany({
    where: { id: packId },
    data: { updatedAt: new Date() },
  });
  if (locked.count === 0) return false;
  const pack = await tx.creditPack.findFirst({
    where: { id: packId },
    select: { remainingCredits: true },
  });
  const held = await tx.serviceSession.count({
    where: { creditPackId: packId, status: ServiceSessionStatus.BOOKED },
  });
  return (pack?.remainingCredits ?? 0) > held;
}

/** The member's live packs for `serviceId` that still have a session free to book. */
export async function bookablePacks(
  db: Pick<CreditPackTransactionClient, 'creditPack'>,
  memberId: string,
  serviceId: string,
): Promise<{ expiresAt: Date | null }[]> {
  const packs = await db.creditPack.findMany({
    where: {
      memberId,
      serviceId,
      status: CreditPackStatus.ACTIVE,
      OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
    },
    select: {
      expiresAt: true,
      remainingCredits: true,
      _count: {
        select: { serviceSessions: { where: { status: ServiceSessionStatus.BOOKED } } },
      },
    },
  });
  return packs.filter((pack) => pack.remainingCredits > pack._count.serviceSessions);
}

/**
 * The pack that pays for this member's session of `serviceId`, or `null` when
 * none can. Soonest to lapse first; a pack that
 * lapses before the session starts does not count. Runs inside the booking's
 * transaction, before the session is tied to the pack.
 */
export async function findPayingPack(
  tx: CreditPackTransactionClient,
  session: { memberId: string; serviceId: string; startsAt: Date },
): Promise<string | null> {
  const packs = await tx.creditPack.findMany({
    where: {
      memberId: session.memberId,
      serviceId: session.serviceId,
      status: CreditPackStatus.ACTIVE,
      remainingCredits: { gt: 0 },
      OR: [{ expiresAt: null }, { expiresAt: { gt: session.startsAt } }],
    },
    orderBy: [{ expiresAt: { sort: 'asc', nulls: 'last' } }, { createdAt: 'asc' }],
    select: { id: true },
  });
  for (const pack of packs) {
    if (await hasFreeSession(tx, pack.id)) return pack.id;
  }
  return null;
}

/**
 * Spend one session for a confirmed visit. Deliberately blind to the pack's
 * expiry: the session was booked in time, and a trainer may confirm it late.
 */
export async function spendPackSession(
  tx: CreditPackTransactionClient,
  packId: string,
): Promise<void> {
  const spent = await tx.creditPack.updateMany({
    where: { id: packId, remainingCredits: { gt: 0 } },
    data: { remainingCredits: { decrement: 1 } },
  });
  if (spent.count === 0) throw packEmpty();
}

/** Undo {@link spendPackSession} when a confirmed visit turns out to be a mistake. */
export async function returnPackSession(
  tx: CreditPackTransactionClient,
  packId: string,
): Promise<void> {
  await tx.creditPack.updateMany({
    where: { id: packId },
    data: { remainingCredits: { increment: 1 } },
  });
}

/** Hold a session again when a no-show is undone; `409 PACK_EMPTY` if it went elsewhere. */
export async function holdPackSession(
  tx: CreditPackTransactionClient,
  packId: string,
): Promise<void> {
  if (!(await hasFreeSession(tx, packId))) throw packEmpty();
}
