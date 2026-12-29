import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Role } from '@fit/db';
import type { CardScanDirection } from '@fit/types';
import { asTenant, disconnect, prisma, resetDb, tenantPrisma } from '../test/integration-db';
import { TenantContext, type TenantState } from '../common/tenant/tenant.context';
import type { ActivityStreamService } from '../live/activity-stream.service';
import type { LoyaltyPointsService } from '../loyalty/loyalty-points.service';
import type { AutomationExecutorService } from '../automation/automation-executor.service';
import { CheckInService } from './check-in.service';

const DAY_MS = 24 * 60 * 60 * 1000;
const service = new CheckInService(
  { client: tenantPrisma },
  new TenantContext(),
  { publish: vi.fn().mockResolvedValue(undefined) } as unknown as ActivityStreamService,
  { awardForCheckIn: vi.fn().mockResolvedValue(undefined) } as unknown as LoyaltyPointsService,
  { dispatchForGym: vi.fn().mockResolvedValue(undefined) } as unknown as AutomationExecutorService,
);

let state: TenantState;
let memberId: string;

const scan = (cardNumber: string, direction: CardScanDirection, confirm = false) =>
  asTenant(state, () => service.scanCard({ cardNumber, direction, confirm }));
const visits = () => prisma.checkIn.findMany({ where: { gymMemberId: memberId } });

/** A gym with a default branch and one member holding card 7654321. */
async function gymWithMember(slug: string): Promise<{ gymId: string; memberId: string }> {
  const gym = await prisma.gym.create({ data: { name: slug, slug } });
  const location = await prisma.location.create({
    data: { gymId: gym.id, name: 'Main', isDefault: true },
  });
  const user = await prisma.user.create({
    data: { email: `member@${slug}.example`, name: `Member of ${slug}` },
  });
  const member = await prisma.gymMember.create({
    data: {
      gymId: gym.id,
      userId: user.id,
      role: Role.MEMBER,
      locationId: location.id,
      accessCardNumber: '7654321',
      photoUrl: `https://media.example/${slug}.jpg`,
    },
  });
  await prisma.subscription.create({
    data: {
      gymId: gym.id,
      memberId: member.id,
      status: 'ACTIVE',
      currentPeriodStart: new Date(Date.now() - DAY_MS),
      currentPeriodEnd: new Date(Date.now() + DAY_MS),
    },
  });
  return { gymId: gym.id, memberId: member.id };
}

describe('CheckInService.scanCard (Postgres)', () => {
  beforeEach(async () => {
    await resetDb();
    const mine = await gymWithMember('card-desk');
    // Another gym's member with the same card number.
    await gymWithMember('card-other');
    memberId = mine.memberId;
    state = { gymId: mine.gymId, userId: 'staff', role: Role.OWNER, allowCrossTenant: false };
  });
  afterAll(disconnect);

  it('records an entry, then the exit of that same visit', async () => {
    const entry = await scan('0007654321', 'IN');
    expect(entry).toMatchObject({
      result: 'ENTERED',
      member: {
        id: memberId,
        name: 'Member of card-desk',
        photoUrl: 'https://media.example/card-desk.jpg',
        status: 'ACTIVE',
      },
      checkedOutAt: null,
    });
    expect(entry.member.endsAt).not.toBeNull();

    const exit = await scan('7654321', 'OUT');
    expect(exit).toMatchObject({ result: 'LEFT', checkedInAt: entry.checkedInAt });
    const rows = await visits();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.checkedOutAt?.toISOString()).toBe(exit.checkedOutAt);

    expect(await scan('7654321', 'OUT')).toMatchObject({ result: 'NOT_INSIDE' });
    expect(await scan('7654321', 'IN')).toMatchObject({ result: 'ENTERED' });
  });

  it('holds back an entry without an active membership until staff confirm it', async () => {
    await prisma.subscription.updateMany({
      where: { memberId },
      data: { currentPeriodEnd: new Date(Date.now() - 1000) },
    });

    expect(await scan('7654321', 'IN')).toMatchObject({
      result: 'NOT_ACTIVE',
      member: { status: 'EXPIRED' },
    });
    expect(await visits()).toHaveLength(0);

    expect(await scan('7654321', 'IN', true)).toMatchObject({ result: 'ENTERED' });
    expect(await visits()).toHaveLength(1);
  });

  it('does not count a second tap as a second visit', async () => {
    const entry = await scan('7654321', 'IN');
    expect(await scan('7654321', 'IN')).toMatchObject({
      result: 'ALREADY_INSIDE',
      checkedInAt: entry.checkedInAt,
    });
    expect(await visits()).toHaveLength(1);
  });

  it("ignores yesterday's visit that was never closed", async () => {
    const { locationId } = await prisma.gymMember.findUniqueOrThrow({ where: { id: memberId } });
    await prisma.checkIn.create({
      data: {
        gymId: state.gymId!,
        gymMemberId: memberId,
        locationId: locationId!,
        checkedInAt: new Date(Date.now() - DAY_MS),
      },
    });
    expect(await scan('7654321', 'OUT')).toMatchObject({ result: 'NOT_INSIDE' });
    expect(await scan('7654321', 'IN')).toMatchObject({ result: 'ENTERED' });
  });

  it('records the entry and exit of a member picked by name, only in the own gym', async () => {
    const pick = (gymMemberId: string, direction: CardScanDirection) =>
      asTenant(state, () => service.scanCard({ gymMemberId, direction, confirm: false }));
    expect(await pick(memberId, 'IN')).toMatchObject({
      result: 'ENTERED',
      member: { id: memberId },
    });
    expect(await pick(memberId, 'OUT')).toMatchObject({ result: 'LEFT' });

    const other = await prisma.gymMember.findFirstOrThrow({ where: { id: { not: memberId } } });
    await expect(pick(other.id, 'IN')).rejects.toMatchObject({
      response: { code: 'MEMBER_NOT_FOUND' },
    });
    await prisma.gymMember.update({ where: { id: memberId }, data: { deletedAt: new Date() } });
    await expect(pick(memberId, 'IN')).rejects.toMatchObject({
      response: { code: 'MEMBER_NOT_FOUND' },
    });
  });

  it('refuses a card nobody in the gym holds, and one of a removed member', async () => {
    await expect(scan('1111111', 'IN')).rejects.toMatchObject({
      response: { code: 'CARD_NOT_FOUND' },
    });
    await prisma.gymMember.update({ where: { id: memberId }, data: { deletedAt: new Date() } });
    await expect(scan('7654321', 'IN')).rejects.toMatchObject({
      response: { code: 'CARD_NOT_FOUND' },
    });
  });
});
