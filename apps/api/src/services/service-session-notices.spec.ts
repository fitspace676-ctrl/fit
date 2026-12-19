import { describe, expect, it, vi } from 'vitest';
import { ServiceSessionNotices } from './service-session-notices';
import type { PrismaService } from '../prisma/prisma.service';
import type { NotificationService } from '../notifications/notification.service';

function setup(language = 'en') {
  const session = vi
    .fn()
    .mockResolvedValue({
      gymId: 'gym-test',
      startsAt: new Date('2026-12-20T08:30:00Z'),
      service: { name: 'Training' },
      staff: { userId: 'coach-user' },
      gym: { settings: { locale: { language, timezone: 'Asia/Tbilisi' } } },
    });
  const member = vi
    .fn()
    .mockResolvedValue({ firstName: 'Nino', lastName: 'Example', user: { name: 'Example' } });
  const send = vi.fn().mockResolvedValue({});
  const service = new ServiceSessionNotices(
    {
      client: { serviceSession: { findUnique: session }, gymMember: { findFirst: member } },
    } as unknown as PrismaService,
    { send } as unknown as NotificationService,
  );
  return { service, session, member, send };
}
describe('coach session notices', () => {
  it.each(['booked', 'cancelled'] as const)(
    'sends %s to the coach in-app and by push within the slot tenant',
    async (event) => {
      const { service, member, send } = setup();
      await service.notifyCoach(event, 'slot-test', 'member-test');
      expect(member).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: 'member-test', gymId: 'gym-test' } }),
      );
      expect(send).toHaveBeenCalledWith(
        expect.objectContaining({
          gymId: 'gym-test',
          userId: 'coach-user',
          channels: ['IN_APP', 'PUSH'],
          category: 'BOOKING',
          href: '/coach/schedule',
          dedupeKey: `coach-slot:${event}:slot-test:member-test`,
          title: event === 'booked' ? 'New booking' : 'Booking cancelled',
        }),
      );
      const sent = send.mock.calls[0]?.[0] as { body: string };
      expect(sent.body).toContain('Nino Example');
      expect(sent.body).toContain('12:30');
    },
  );
  it('uses the gym language for Georgian notices', async () => {
    const { service, send } = setup('ka');
    await service.notifyCoach('booked', 'slot-test', 'member-test');
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ title: 'ახალი ჯავშანი' }));
  });
  it('does not send for a missing slot', async () => {
    const { service, session, send } = setup();
    session.mockResolvedValue(null);
    await service.notifyCoach('booked', 'missing', 'member-test');
    expect(send).not.toHaveBeenCalled();
  });
  it('never rolls a booking back when delivery fails', async () => {
    const { service, send } = setup();
    send.mockRejectedValue(new Error('Transport unavailable'));
    await expect(
      service.notifyCoach('booked', 'slot-test', 'member-test'),
    ).resolves.toBeUndefined();
  });
});
