import { Injectable, Logger } from '@nestjs/common';
import { NotificationCategory, NotificationChannel } from '@fit/db';
import { gymSettingsStoredSchema } from '@fit/types';
import { NotificationService } from '../notifications/notification.service';
import { PrismaService } from '../prisma/prisma.service';

/** Where the coach's app opens when the notice is tapped. */
const COACH_SCHEDULE_HREF = '/coach/schedule';

/** What a member just did to a coach's slot. */
export type CoachSlotEvent = 'booked' | 'cancelled';

/**
 * Tells a coach, in their app and by push, that a member booked or gave back one
 * of their sessions. Staff acting on a slot is not reported: the coach, or the
 * desk they work beside, made that change.
 *
 * Reads through the unscoped {@link PrismaService} with the session id alone, so
 * it can run after the request's transaction has committed, and is best-effort:
 * a notice that fails is logged and never reaches the member's booking.
 */
@Injectable()
export class ServiceSessionNotices {
  private readonly logger = new Logger(ServiceSessionNotices.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationService,
  ) {}

  /** Report `event` on session `id`, booked by `memberId`, to the coach who gives it. */
  async notifyCoach(event: CoachSlotEvent, id: string, memberId: string): Promise<void> {
    try {
      const session = await this.prisma.client.serviceSession.findUnique({
        where: { id },
        select: {
          gymId: true,
          startsAt: true,
          service: { select: { name: true } },
          staff: { select: { userId: true } },
          gym: { select: { settings: true } },
        },
      });
      if (!session) return;
      const member = await this.prisma.client.gymMember.findFirst({
        where: { id: memberId, gymId: session.gymId },
        select: { firstName: true, lastName: true, user: { select: { name: true } } },
      });

      const locale = gymSettingsStoredSchema.parse(session.gym.settings ?? {}).locale;
      const ka = locale.language === 'ka';
      const at = new Intl.DateTimeFormat(ka ? 'ka-GE' : 'en-GB', {
        timeZone: locale.timezone || 'Asia/Tbilisi',
        day: 'numeric',
        month: 'long',
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
      }).format(session.startsAt);
      const name =
        [member?.firstName, member?.lastName].filter(Boolean).join(' ').trim() ||
        member?.user.name ||
        (ka ? 'წევრი' : 'A member');
      const line = `${name} · ${session.service.name} · ${at}`;

      await this.notifications.send({
        gymId: session.gymId,
        userId: session.staff.userId,
        category: NotificationCategory.BOOKING,
        channels: [NotificationChannel.IN_APP, NotificationChannel.PUSH],
        href: COACH_SCHEDULE_HREF,
        title:
          event === 'booked'
            ? ka
              ? 'ახალი ჯავშანი'
              : 'New booking'
            : ka
              ? 'ჯავშანი გაუქმდა'
              : 'Booking cancelled',
        body: line,
        // One notice per member per event on a slot; a retried request is not a second one.
        dedupeKey: `coach-slot:${event}:${id}:${memberId}`,
      });
    } catch (error) {
      this.logger.warn(`Coach notice (${event}) for session ${id} failed: ${String(error)}`);
    }
  }
}
