import { afterEach, describe, expect, it, vi } from 'vitest';
import { Logger } from '@nestjs/common';
import { NotificationCategory } from '@fit/db';

vi.mock('../config/env', () => ({
  env: { RESEND_API_KEY: 're_test', EMAIL_FROM: 'FormaCore <no-reply@fit.app>' },
}));

import type { IntegrationsService } from '../integrations/integrations.service';
import type { SenderClient } from '../integrations/sender/sender-client';
import type { ExpoPushService } from '../notifications/expo-push.service';
import {
  InAppNotificationChannel,
  PushNotificationChannel,
} from '../notifications/notification-channels';
import type { NotificationDispatchService } from '../notifications/notification-dispatch.service';
import type { PrismaService } from '../prisma/prisma.service';
import { SmsService } from '../sms/sms.service';
import { MailerService } from './mailer.service';
import { MessageLogService } from './message-log.service';

/** Every transport leaves one line of history, and the history never breaks a send. */
function setup() {
  const create = vi.fn((_args: { data: Record<string, unknown> }) => Promise.resolve({}));
  const prisma = {
    client: {
      messageLog: { create },
      pushToken: {
        findMany: vi.fn().mockResolvedValue([{ token: 'a' }, { token: 'b' }]),
        deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
      },
    },
  } as unknown as PrismaService;
  return { create, prisma, log: new MessageLogService(prisma) };
}

const who = { gymId: 'gym-1', userId: 'user-1' };
const notification = {
  ...who,
  category: NotificationCategory.BOOKING,
  title: 'Booked',
  body: 'See you at 10:00',
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('the message history', () => {
  it('keeps that a code was sent, but not the code', async () => {
    const { create, log } = setup();
    await log.record({
      ...who,
      kind: 'ACCOUNT',
      secret: true,
      channel: 'SMS',
      status: 'SENT',
      body: 'code 123456',
    });
    expect(create.mock.calls[0]?.[0].data).toMatchObject({ kind: 'ACCOUNT', body: null });
    expect(JSON.stringify(create.mock.calls)).not.toContain('123456');
  });

  it('never throws when the line cannot be written', async () => {
    const { create, log } = setup();
    vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    create.mockRejectedValue(new Error('db down'));
    await expect(
      log.record({ ...who, kind: 'DIRECT', channel: 'EMAIL', status: 'SENT', body: 'x' }),
    ).resolves.toBeUndefined();
  });

  it.each([
    [{ ok: true, messageId: 's1' }, 'SENT'],
    [{ ok: false, reason: 'rejected' }, 'FAILED'],
  ] as const)('records an SMS the provider answered with %o', async (answer, status) => {
    const { create, log } = setup();
    const sms = new SmsService(
      { getActiveSenderKey: vi.fn().mockResolvedValue('key') } as unknown as IntegrationsService,
      { send: vi.fn().mockResolvedValue(answer) } as unknown as SenderClient,
      log,
    );
    await sms.send('gym-1', {
      to: '+995599000000',
      content: 'Hi',
      kind: 'informational',
      log: { userId: 'user-1', kind: 'AUTOMATION' },
    });
    expect(create).toHaveBeenCalledOnce();
    expect(create.mock.calls[0]?.[0].data).toMatchObject({
      ...who,
      channel: 'SMS',
      kind: 'AUTOMATION',
      status,
      recipient: '599000000',
      body: 'Hi',
    });
  });

  it('records nothing for an SMS that never left', async () => {
    const { create, log } = setup();
    const sms = new SmsService(
      { getActiveSenderKey: vi.fn().mockResolvedValue(null) } as unknown as IntegrationsService,
      {} as SenderClient,
      log,
    );
    await sms.send('gym-1', {
      to: '+995599000000',
      content: 'Hi',
      kind: 'informational',
      log: { userId: 'user-1', kind: 'AUTOMATION' },
    });
    expect(create).not.toHaveBeenCalled();
  });

  it('records a member email as sent or failed, and ignores mail to nobody in particular', async () => {
    const { create, log } = setup();
    vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const fetchMock = vi
      .fn()
      .mockImplementationOnce(() => Promise.resolve(new Response('{"id":"1"}', { status: 200 })))
      .mockImplementationOnce(() => Promise.resolve(new Response('no', { status: 500 })))
      .mockImplementationOnce(() => Promise.resolve(new Response('{"id":"2"}', { status: 200 })));
    vi.stubGlobal('fetch', fetchMock);
    const mailer = new MailerService(log);
    const mail = { to: 'a@b.com', subject: 'Hello', html: '<p>Hi</p>', text: 'Hi' };
    const logged = { ...mail, log: { ...who, kind: 'DIRECT' as const } };
    await mailer.send(logged);
    await expect(mailer.send(logged)).rejects.toThrow();
    await mailer.send(mail);
    expect(create.mock.calls.map(([arg]) => arg.data.status)).toEqual(['SENT', 'FAILED']);
    expect(create.mock.calls[0]?.[0].data).toMatchObject({
      channel: 'EMAIL',
      recipient: 'a@b.com',
      subject: 'Hello',
      body: 'Hi',
    });
  });

  it('records one line per push, sent if any device took it', async () => {
    const { create, log, prisma } = setup();
    const send = vi
      .fn()
      .mockResolvedValueOnce({
        sent: true,
        tickets: [{ status: 'error' }, { status: 'ok', id: '1' }],
      })
      .mockResolvedValueOnce({ sent: true, tickets: [{ status: 'error' }, { status: 'error' }] })
      .mockRejectedValueOnce(new Error('expo down'));
    const push = { isConfigured: true, send } as unknown as ExpoPushService;
    const channel = new PushNotificationChannel(prisma, push, log);
    await channel.deliver(notification);
    await channel.deliver(notification);
    await expect(channel.deliver(notification)).rejects.toThrow('expo down');
    expect(create.mock.calls.map(([arg]) => arg.data.status)).toEqual(['SENT', 'FAILED', 'FAILED']);
    expect(create.mock.calls[0]?.[0].data).toMatchObject({ channel: 'PUSH', kind: 'BOOKING' });
  });

  it('records an in-app message without passing the history label to the inbox', async () => {
    const { create, log } = setup();
    const dispatch = vi.fn().mockResolvedValue({ id: 'n1' });
    const channel = new InAppNotificationChannel(
      { dispatch } as unknown as NotificationDispatchService,
      log,
    );
    await channel.deliver({ ...notification, kind: 'AUTOMATION' });
    expect(dispatch).toHaveBeenCalledWith(notification);
    expect(create.mock.calls[0]?.[0].data).toMatchObject({ channel: 'IN_APP', kind: 'AUTOMATION' });
  });
});
