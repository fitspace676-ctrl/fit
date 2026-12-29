import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { GymStatus, Role } from '@fit/db';
import { TenantContext } from '../common/tenant/tenant.context';
import type { MediaCleanupService } from '../storage/media-cleanup.service';
import { asTenant, disconnect, prisma, resetDb, tenantPrisma } from '../test/integration-db';
import { MemberPhotoService } from './member-photo.service';

const discardUnreferenced = vi.fn(() => Promise.resolve());
const photos = new MemberPhotoService({ client: tenantPrisma }, new TenantContext(), {
  discardUnreferenced,
} as unknown as MediaCleanupService);

describe('a member photo set by staff (integration)', () => {
  let gymId: string;
  let otherGymId: string;
  let userId: string;
  let memberId: string;
  const url = (gym: string, entity = 'memberphotos', file = 'a.jpg') => `${gym}/${entity}/${file}`;
  const as = <T>(gym: string, work: () => Promise<T>) =>
    asTenant({ userId, gymId: gym, role: Role.OWNER, allowCrossTenant: false }, work);
  const stored = async () =>
    (await prisma.gymMember.findUniqueOrThrow({ where: { id: memberId } })).photoUrl;

  beforeEach(async () => {
    discardUnreferenced.mockClear();
    await resetDb();
    const gym = (slug: string) =>
      prisma.gym.create({ data: { name: slug, slug, status: GymStatus.ACTIVE } });
    gymId = (await gym('alpha-gym')).id;
    otherGymId = (await gym('beta-gym')).id;
    userId = (await prisma.user.create({ data: { email: 'member@example.com' } })).id;
    memberId = (await prisma.gymMember.create({ data: { userId, gymId, role: Role.MEMBER } })).id;
  });
  afterAll(disconnect);

  it('sets, replaces and removes it, discards the old file and records who did it', async () => {
    const first = url(gymId);
    const second = url(gymId, 'memberphotos', 'b.jpg');
    await as(gymId, () => photos.setPhoto(memberId, first));
    await as(gymId, () => photos.setPhoto(memberId, second));
    expect(await stored()).toBe(second);
    expect(discardUnreferenced).toHaveBeenLastCalledWith(gymId, [first], [second]);

    await as(gymId, () => photos.setPhoto(memberId, null));
    expect(await stored()).toBeNull();
    const log = await prisma.auditLog.findMany({ where: { gymId }, orderBy: { createdAt: 'asc' } });
    expect(log.map((row) => row.action)).toEqual([
      'member.photo_set',
      'member.photo_set',
      'member.photo_removed',
    ]);
  });

  it('refuses a file of another gym, or one that is not a member photo', async () => {
    for (const foreign of [url(otherGymId), url(gymId, 'logos')]) {
      await expect(as(gymId, () => photos.setPhoto(memberId, foreign))).rejects.toMatchObject({
        response: { code: 'MEDIA_NOT_OWNED' },
      });
    }
    expect(await stored()).toBeNull();
  });

  it('does not reach a member of another gym', async () => {
    await expect(
      as(otherGymId, () => photos.setPhoto(memberId, url(otherGymId))),
    ).rejects.toMatchObject({ response: { code: 'MEMBER_NOT_FOUND' } });
  });
});
