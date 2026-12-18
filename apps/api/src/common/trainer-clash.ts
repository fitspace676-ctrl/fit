import { ConflictException } from '@nestjs/common';
import { InstanceStatus, ServiceSessionStatus } from '@fit/db';
import type { TenantPrismaService } from './prisma/tenant-prisma.service';

type Db = Pick<
  TenantPrismaService['client'],
  'classInstance' | 'ptSession' | 'serviceSession' | 'trainer'
>;

/** A stretch of a trainer's time. */
export interface TimeSlot {
  startsAt: Date;
  endsAt: Date;
}

/**
 * A trainer works one thing at a time: a group class and a personal session never
 * share an hour. The two live in different tables and name the trainer differently
 * (`Trainer.id` on classes, the staff member's `GymMember.id` on service sessions),
 * so both directions are asked here.
 *
 * Both refusals carry the start of what is in the way in `data.startsAt`, because
 * a recurring class can collide weeks from the day being looked at.
 */

/** `409 TRAINER_HAS_CLASS` when the staff member teaches a group class in `slot`. */
export async function assertNoGroupClass(db: Db, staffId: string, slot: TimeSlot): Promise<void> {
  const clash = await db.classInstance.findFirst({
    where: {
      status: InstanceStatus.SCHEDULED,
      startsAt: { lt: slot.endsAt },
      endsAt: { gt: slot.startsAt },
      // An occurrence's own trainer wins; without one it is taught by its template's.
      OR: [{ trainer: { staffId } }, { trainerId: null, template: { trainer: { staffId } } }],
    },
    select: { startsAt: true },
    orderBy: { startsAt: 'asc' },
  });
  if (clash) {
    throw new ConflictException({
      message: 'The trainer teaches a group class at that time',
      code: 'TRAINER_HAS_CLASS',
      data: { startsAt: clash.startsAt.toISOString() },
    });
  }
}

/**
 * `409 TRAINER_HAS_SESSION` when the trainer has a personal session, open or booked,
 * in any of `slots`. Slots that are already over are not asked about.
 */
export async function assertNoPersonalSession(
  db: Db,
  trainerId: string,
  slots: TimeSlot[],
): Promise<void> {
  const now = Date.now();
  const ahead = slots.filter((slot) => slot.endsAt.getTime() > now);
  if (ahead.length === 0) return;

  const trainer = await db.trainer.findFirst({
    where: { id: trainerId },
    select: { staffId: true },
  });
  const range = {
    startsAt: { lt: new Date(Math.max(...ahead.map((slot) => slot.endsAt.getTime()))) },
    endsAt: { gt: new Date(Math.min(...ahead.map((slot) => slot.startsAt.getTime()))) },
  };
  const select = { startsAt: true, endsAt: true };
  const [sessions, ptSessions] = await Promise.all([
    trainer?.staffId
      ? db.serviceSession.findMany({
          where: {
            ...range,
            staffId: trainer.staffId,
            status: { in: [ServiceSessionStatus.OPEN, ServiceSessionStatus.BOOKED] },
          },
          select,
        })
      : [],
    db.ptSession.findMany({
      where: { ...range, trainerId, status: InstanceStatus.SCHEDULED },
      select,
    }),
  ]);
  const clash = [...sessions, ...ptSessions]
    .sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime())
    .find((busy) =>
      ahead.some((slot) => busy.startsAt < slot.endsAt && busy.endsAt > slot.startsAt),
    );
  if (clash) {
    throw new ConflictException({
      message: 'The trainer has a personal session at that time',
      code: 'TRAINER_HAS_SESSION',
      data: { startsAt: clash.startsAt.toISOString() },
    });
  }
}
