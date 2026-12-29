import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Role } from '@fit/db';
import type { SetMemberPhotoResponse } from '@fit/types';
import { TenantPrismaService } from '../common/prisma/tenant-prisma.service';
import { TenantContext } from '../common/tenant/tenant.context';
import { MediaCleanupService } from '../storage/media-cleanup.service';
import { toObjectKey } from '../storage/media-key';
import { assertOwnedMedia, MEDIA_NOT_OWNED_CODE } from '../storage/media-ownership';

/** The upload prefix member photos live under, shared with the member's own upload. */
export const MEMBER_PHOTO_ENTITY = 'memberphotos';

/**
 * `400 MEDIA_NOT_OWNED` unless `photoUrl` is a member photo uploaded to this gym.
 * The prefix is checked too, so a member never shares a file with a product or logo.
 */
export function assertMemberPhoto(gymId: string, photoUrl: string | null | undefined): void {
  if (!photoUrl) return;
  assertOwnedMedia(gymId, [photoUrl]);
  if (toObjectKey(photoUrl)?.split('/')[1] !== MEMBER_PHOTO_ENTITY) {
    throw new BadRequestException({
      code: MEDIA_NOT_OWNED_CODE,
      message: 'Media reference is not a member photo',
    });
  }
}

/** Staff setting a member's photo from the console. */
@Injectable()
export class MemberPhotoService {
  constructor(
    private readonly prisma: TenantPrismaService,
    private readonly tenant: TenantContext,
    private readonly cleanup: MediaCleanupService,
  ) {}

  /** Set or, with `null`, remove the photo; the replaced file is discarded. */
  async setPhoto(id: string, photoUrl: string | null): Promise<SetMemberPhotoResponse> {
    const gymId = this.tenant.gymId;
    assertMemberPhoto(gymId, photoUrl);

    const previous = await this.prisma.client.$transaction(async (tx) => {
      const where = { id, gymId, role: Role.MEMBER, deletedAt: null };
      const member = await tx.gymMember.findFirst({ where, select: { photoUrl: true } });
      if (!member) {
        throw new NotFoundException({ message: 'Member not found', code: 'MEMBER_NOT_FOUND' });
      }
      // The old value is part of the match, so an overlapping change never leaves a
      // photo that the cleanup below has deleted.
      const updated = await tx.gymMember.updateMany({
        where: { ...where, photoUrl: member.photoUrl },
        data: { photoUrl },
      });
      if (updated.count !== 1) {
        throw new ConflictException({ message: 'Photo was just changed', code: 'PHOTO_CHANGED' });
      }
      await tx.auditLog.create({
        data: {
          gymId,
          actorId: this.tenant.userId!,
          action: photoUrl ? 'member.photo_set' : 'member.photo_removed',
          targetId: id,
        },
      });
      return member.photoUrl;
    });
    await this.cleanup.discardUnreferenced(gymId, [previous], [photoUrl]);
    return { photoUrl };
  }
}
