import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { GymStatus, Role, type MessageChannel } from '@fit/db';
import { listMemberMessagesQuerySchema } from '@fit/types';
import type { TenantPrismaService } from '../common/prisma/tenant-prisma.service';
import { TenantContext } from '../common/tenant/tenant.context';
import { asTenant, disconnect, prisma, resetDb, tenantPrisma } from '../test/integration-db';
import { MembersService } from './members.service';

/** A member's message history: theirs alone, filtered, newest first, page by page. */
const DAY = 86_400_000;
const scoped = { client: tenantPrisma } as unknown as TenantPrismaService;
const members = new MembersService(
  scoped,
  new TenantContext(),
  {} as never,
  {} as never,
  {} as never,
  {} as never,
);

describe('Member message history (integration)', () => {
  let gymId: string;
  let otherGymId: string;
  let userId: string;
  let memberId: string;

  const read = (query: Record<string, unknown> = {}, asGym = gymId) =>
    asTenant({ userId: 'owner', gymId: asGym, role: Role.OWNER, allowCrossTenant: false }, () =>
      members.listMessages(memberId, listMemberMessagesQuerySchema.parse(query)),
    );
  const send = (body: string, channel: MessageChannel, daysAgo: number, over = {}) =>
    prisma.messageLog.create({
      data: {
        gymId,
        userId,
        channel,
        kind: 'BOOKING',
        status: 'SENT',
        body,
        createdAt: new Date(Date.now() - daysAgo * DAY),
        ...over,
      },
    });

  beforeEach(async () => {
    await resetDb();
    const gym = (slug: string) =>
      prisma.gym.create({ data: { name: slug, slug, status: GymStatus.ACTIVE } });
    gymId = (await gym('one')).id;
    otherGymId = (await gym('two')).id;
    const user = (name: string) =>
      prisma.user.create({ data: { email: `${name}@example.com`, name } });
    userId = (await user('ana')).id;
    const strangerId = (await user('nino')).id;
    memberId = (await prisma.gymMember.create({ data: { gymId, userId, role: Role.MEMBER } })).id;
    await send('old sms', 'SMS', 40);
    await send('email', 'EMAIL', 10);
    await send('push', 'PUSH', 2);
    await send('new sms', 'SMS', 1);
    await send('from the other gym', 'SMS', 0, { gymId: otherGymId });
    await send('to someone else', 'SMS', 0, { userId: strangerId });
  });
  afterAll(disconnect);

  const bodies = async (query?: Record<string, unknown>) =>
    (await read(query)).data.map((m) => m.body);

  it('lists only what this gym sent this member, newest first', async () => {
    expect(await bodies()).toEqual(['new sms', 'push', 'email', 'old sms']);
  });

  it('filters by channel and by period', async () => {
    expect(await bodies({ channel: 'SMS' })).toEqual(['new sms', 'old sms']);
    expect(await bodies({ days: 7 })).toEqual(['new sms', 'push']);
    expect(await bodies({ channel: 'SMS', days: 30 })).toEqual(['new sms']);
  });

  it('pages without repeating or losing a message, even for equal times', async () => {
    const createdAt = new Date(Date.now() - 5 * DAY);
    await Promise.all(['a', 'b', 'c'].map((b) => send(b, 'IN_APP', 0, { createdAt })));
    const pages = await Promise.all([1, 2, 3, 4].map((page) => read({ page, limit: 2 })));
    expect(pages.map((p) => p.data.length)).toEqual([2, 2, 2, 1]);
    expect(pages[0]?.total).toBe(7);
    expect(new Set(pages.flatMap((p) => p.data.map((m) => m.id))).size).toBe(7);
  });

  it("is a 404 from another gym, whatever the member's id", async () => {
    await expect(read({}, otherGymId)).rejects.toMatchObject({
      response: { code: 'MEMBER_NOT_FOUND' },
    });
  });
});
