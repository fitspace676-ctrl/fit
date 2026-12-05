import { randomUUID } from 'node:crypto';
import { HttpException, Injectable, Logger } from '@nestjs/common';
import { CheckInMethod, Role } from '@fit/db';
import {
  openMeDoorSchema,
  resolveMobileAppFeatures,
  type MeDoorErrorCode,
  type MeDoorResponse,
  type OpenMeDoorResponse,
} from '@fit/types';
import { CheckInService } from '../check-in/check-in.service';
import { TenantPrismaService } from '../common/prisma/tenant-prisma.service';
import { TenantContext } from '../common/tenant/tenant.context';
import { readStored } from '../integrations/zkteco/zkteco-config';
import { ZktecoIntegrationService } from '../integrations/zkteco/zkteco-integration.service';
import { RedisService } from '../redis/redis.service';

const COOLDOWN_SECONDS = 60;
const MAX_ACCURACY_METERS = 50;
// Longer than the gateway's bounded network timeout. Ambiguous failures retain
// the reservation: a timeout cannot prove that the physical door stayed shut.
const LEASE_SECONDS = 120;
const ATTEMPT_BURST = 5;
const COUNT_ATTEMPT = `
local count = redis.call('INCR', KEYS[1])
if count == 1 then redis.call('EXPIRE', KEYS[1], 60) end
return {count, redis.call('TTL', KEYS[1])}`;
const FINISH_LEASE = `
if redis.call('GET', KEYS[1]) == ARGV[1] then
  return redis.call('EXPIRE', KEYS[1], 60)
end
return 0`;

/** Member entry uses the reception eligibility rule and the existing device gateway. */
@Injectable()
export class MeDoorService {
  private readonly logger = new Logger(MeDoorService.name);

  constructor(
    private readonly prisma: TenantPrismaService,
    private readonly tenant: TenantContext,
    private readonly checkIns: CheckInService,
    private readonly zkteco: ZktecoIntegrationService,
    private readonly redis: RedisService,
  ) {}

  async get(): Promise<MeDoorResponse> {
    if (!this.tenant.userId || this.tenant.role !== Role.MEMBER) return { visible: false };
    const configuration = await this.configuration();
    if (!configuration.enabled) return { visible: false };
    const member = await this.member();
    return {
      visible: Boolean(member && this.configuredLocation(member.location, configuration.branchIds)),
    };
  }

  async open(body: unknown): Promise<OpenMeDoorResponse> {
    // TenantGuard rejects unauthenticated traffic; no untrusted actor id is stored.
    if (!this.tenant.userId || this.tenant.role !== Role.MEMBER) {
      if (this.tenant.userId) await this.auditRefusedSession();
      throw refusal('DOOR_MEMBERSHIP_INACTIVE', 403);
    }
    // Fail closed before touching hardware if we cannot persist the attempt.
    const attempt = await this.prisma.client.auditLog
      .create({
        data: {
          gymId: this.tenant.gymId,
          actorId: this.tenant.userId,
          action: 'member.door_open',
          targetId: this.tenant.userId,
          metadata: { reason: 'STARTED' },
        },
        select: { id: true },
      })
      .catch(() => {
        throw refusal('DOOR_UNAVAILABLE', 503);
      });
    let reason: string = 'DOOR_UNAVAILABLE';
    let distanceMeters: number | undefined;
    let opened = false;
    let checkInId: string | undefined;
    let gymMemberId: string | undefined;
    try {
      // Count every authenticated attempt, including configuration/validation
      // refusals. This outer abuse budget is distinct from the success cooldown.
      const attemptKey = `member-door:${this.tenant.gymId}:${this.tenant.userId}:attempts`;
      const [count, ttl] = (await this.redis.client.eval(COUNT_ATTEMPT, 1, attemptKey)) as number[];
      if (Number(count) > ATTEMPT_BURST)
        throw refusal('DOOR_RATE_LIMITED', 429, Math.max(1, Number(ttl)));
      const config = await this.configuration();
      if (!config.enabled) throw refusal('DOOR_DISABLED', 403);
      const member = await this.member();
      gymMemberId = member?.id;
      if (!member) throw refusal('DOOR_MEMBERSHIP_INACTIVE', 403);
      const location = member.location;
      if (!this.configuredLocation(location, config.branchIds)) {
        throw refusal('DOOR_LOCATION_UNCONFIGURED', 409);
      }
      const key = `member-door:${this.tenant.gymId}:${member.id}`;
      const eligibility = await this.checkIns.getEligibility(member.id);
      if (eligibility.status !== 'ACTIVE') throw refusal('DOOR_MEMBERSHIP_INACTIVE', 403);
      const parsed = openMeDoorSchema.safeParse(body);
      if (!parsed.success) throw refusal('DOOR_INVALID_LOCATION', 400);
      const position = parsed.data;
      if (position.accuracy > MAX_ACCURACY_METERS) throw refusal('DOOR_LOCATION_INACCURATE', 400);
      // configuredLocation has established the coordinates. Never persist these
      // reported coordinates, including in error metadata or logger messages.
      const distance = distanceInMeters(
        position.latitude,
        position.longitude,
        location!.latitude!,
        location!.longitude!,
      );
      distanceMeters = Math.round(distance);
      if (distance > location!.appDoorRadiusMeters + position.accuracy)
        throw refusal('DOOR_TOO_FAR', 403);

      const last = await this.prisma.client.checkIn.findFirst({
        where: { gymMemberId: member.id, method: CheckInMethod.APP_DOOR },
        orderBy: { checkedInAt: 'desc' },
        select: { checkedInAt: true },
      });
      if (last) {
        const remaining = Math.ceil(
          (last.checkedInAt.getTime() + COOLDOWN_SECONDS * 1000 - Date.now()) / 1000,
        );
        if (remaining > 0) throw refusal('DOOR_RATE_LIMITED', 429, remaining);
      }
      const token = randomUUID();
      const acquired = await this.redis.client.set(
        `${key}:lease`,
        token,
        'EX',
        LEASE_SECONDS,
        'NX',
      );
      if (acquired !== 'OK') {
        const remaining = await this.redis.client.ttl(`${key}:lease`);
        throw refusal('DOOR_RATE_LIMITED', 429, Math.max(1, remaining));
      }
      // Persist a pre-command boundary for operational recovery after a crash.
      await this.prisma.client.auditLog.update({
        where: { id: attempt.id },
        data: {
          metadata: {
            reason: 'OPENING',
            gymMemberId: member.id,
            locationId: location!.id,
            distanceMeters,
          },
        },
      });
      let result;
      try {
        result = await this.zkteco.openDoor();
      } catch {
        throw refusal('DOOR_UNREACHABLE', 503);
      }
      if (!result.ok) throw refusal('DOOR_UNREACHABLE', 503);
      opened = true;
      // Once the device confirms, always try to write the visit even if Redis
      // disappears. The original lease remains and DB history backs the cooldown.
      await this.redis.client.eval(FINISH_LEASE, 1, `${key}:lease`, token).catch(() => undefined);
      try {
        const recorded = await this.checkIns.recordCheckIn(
          { gymMemberId: member.id, locationId: location!.id, method: 'MANUAL' },
          { appDoor: true },
        );
        checkInId = recorded.checkIn.id;
      } catch {
        throw refusal('DOOR_CHECK_IN_FAILED', 503);
      }
      reason = 'OPENED';
      return { opened: true, checkInId };
    } catch (error) {
      if (error instanceof HttpException) {
        const response = error.getResponse();
        if (
          typeof response === 'object' &&
          response &&
          'code' in response &&
          typeof response.code === 'string' &&
          response.code.startsWith('DOOR_')
        ) {
          reason = response.code;
          throw error;
        }
      }
      throw refusal('DOOR_UNAVAILABLE', 503);
    } finally {
      // The STARTED/OPENING row remains if this update fails; never turn a
      // confirmed opening into a retryable response due only to audit failure.
      await this.prisma.client.auditLog
        .update({
          where: { id: attempt.id },
          data: {
            metadata: {
              reason,
              opened,
              ...(gymMemberId ? { gymMemberId } : {}),
              ...(checkInId ? { checkInId } : {}),
              ...(distanceMeters === undefined ? {} : { distanceMeters }),
            },
          },
        })
        .catch(() => this.logger.error(`Door attempt audit update failed: ${attempt.id}`));
    }
  }

  private async configuration() {
    const [gym, integration] = await Promise.all([
      this.prisma.client.gym.findUnique({
        where: { id: this.tenant.gymId },
        select: { mobileAppEnabled: true, mobileAppFeatures: true },
      }),
      this.prisma.client.gymIntegration.findFirst({
        where: {
          gymId: this.tenant.gymId,
          provider: 'zkteco',
          enabled: true,
          verifiedAt: { not: null },
          secretCiphertext: { not: null },
        },
        select: { settings: true },
      }),
    ]);
    const stored = readStored(integration?.settings);
    return {
      enabled: Boolean(
        gym?.mobileAppEnabled &&
        resolveMobileAppFeatures(gym.mobileAppFeatures).doorOpening &&
        integration &&
        stored.connection &&
        (stored.connection.connectionType !== 'zkbio' || stored.options.checkInDoor),
      ),
      branchIds: Object.values(stored.options.deviceLocations),
    };
  }

  private member() {
    return this.prisma.client.gymMember.findFirst({
      where: { userId: this.tenant.userId!, role: Role.MEMBER, deletedAt: null },
      select: {
        id: true,
        location: {
          select: {
            id: true,
            isDefault: true,
            status: true,
            latitude: true,
            longitude: true,
            appDoorRadiusMeters: true,
          },
        },
      },
    });
  }

  private configuredLocation(
    location: {
      id: string;
      isDefault: boolean;
      status: string;
      latitude: number | null;
      longitude: number | null;
      appDoorRadiusMeters: number;
    } | null,
    mappedBranches: string[],
  ): boolean {
    // There is one gym-wide configured door, not a door per member's branch.
    // Until explicit door-to-branch targeting exists, refuse non-default branches
    // and conflicting device mappings rather than open a door at another site.
    return Boolean(
      location?.isDefault &&
      location.status === 'ACTIVE' &&
      location.latitude !== null &&
      location.longitude !== null &&
      mappedBranches.every((id) => id === location.id),
    );
  }

  private async auditRefusedSession() {
    await this.prisma.client.auditLog.create({
      data: {
        gymId: this.tenant.gymId,
        actorId: this.tenant.userId!,
        action: 'member.door_open',
        targetId: this.tenant.userId!,
        metadata: { reason: 'DOOR_MEMBERSHIP_INACTIVE', opened: false },
      },
    });
  }
}

function refusal(code: MeDoorErrorCode, status: number, retryAfterSeconds?: number): HttpException {
  return new HttpException(
    { code, message: code, ...(retryAfterSeconds === undefined ? {} : { retryAfterSeconds }) },
    status,
  );
}

/** Great-circle distance; clamp floating point round-off near antipodes. */
export function distanceInMeters(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const radians = (degrees: number) => (degrees * Math.PI) / 180;
  const a =
    Math.sin(radians(lat2 - lat1) / 2) ** 2 +
    Math.cos(radians(lat1)) * Math.cos(radians(lat2)) * Math.sin(radians(lon2 - lon1) / 2) ** 2;
  return 6_371_000 * 2 * Math.asin(Math.sqrt(Math.min(1, Math.max(0, a))));
}
