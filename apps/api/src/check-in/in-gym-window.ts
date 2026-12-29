import { gymSettingsStoredSchema } from '@fit/types';
import type { TenantPrismaService } from '../common/prisma/tenant-prisma.service';

const HOUR_MS = 60 * 60 * 1000;

/**
 * How long an arrival counts as "in the gym now" where only entries are recorded
 * (a turnstile): leaving is assumed this long after the latest check-in. The gym's
 * owner set the figure.
 */
export const IN_GYM_WINDOW_MS = HOUR_MS;

/**
 * The same bound for a gym whose desk records exits. The exit is what ends a visit
 * there; this only stops a member who forgot to tap out from staying "inside".
 */
export const IN_GYM_WINDOW_WITH_EXITS_MS = 4 * HOUR_MS;

/** The earliest check-in time that still counts as "in the gym now" at `now`. */
export async function inGymSince(
  client: TenantPrismaService['client'],
  gymId: string,
  now: Date,
): Promise<Date> {
  const gym = await client.gym.findUnique({ where: { id: gymId }, select: { settings: true } });
  const { cardDesk } = gymSettingsStoredSchema.parse(gym?.settings ?? {}).reception;
  return new Date(now.getTime() - (cardDesk ? IN_GYM_WINDOW_WITH_EXITS_MS : IN_GYM_WINDOW_MS));
}
