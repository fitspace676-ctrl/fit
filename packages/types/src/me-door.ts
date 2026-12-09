import { z } from 'zod';

/** No member, branch or device identifier is accepted from a member. */
export const openMeDoorSchema = z
  .object({
    latitude: z.number().finite().min(-90).max(90),
    longitude: z.number().finite().min(-180).max(180),
    accuracy: z.number().finite().nonnegative(),
  })
  .strict();
export type OpenMeDoorInput = z.infer<typeof openMeDoorSchema>;
export interface MeDoorResponse {
  visible: boolean;
}
export interface OpenMeDoorResponse {
  opened: true;
  checkInId: string;
}
export type MeDoorErrorCode =
  | 'DOOR_DISABLED'
  | 'DOOR_LOCATION_UNCONFIGURED'
  | 'DOOR_MEMBERSHIP_INACTIVE'
  | 'DOOR_TOO_FAR'
  | 'DOOR_LOCATION_INACCURATE'
  | 'DOOR_RATE_LIMITED'
  | 'DOOR_UNREACHABLE'
  | 'DOOR_INVALID_LOCATION'
  | 'DOOR_UNAVAILABLE'
  | 'DOOR_CHECK_IN_FAILED';
