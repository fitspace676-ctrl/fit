import type { MessageKey } from '../../lib/i18n/keys';

export const doorErrors: Record<string, MessageKey> = {
  permissionDenied: 'member.mobile.door.permissionDenied',
  servicesDisabled: 'member.mobile.door.servicesDisabled',
  locationFailed: 'member.mobile.door.locationFailed',
  DOOR_DISABLED: 'member.mobile.door.disabled',
  DOOR_LOCATION_UNCONFIGURED: 'member.mobile.door.unconfigured',
  DOOR_MEMBERSHIP_INACTIVE: 'member.mobile.door.inactive',
  DOOR_TOO_FAR: 'member.mobile.door.tooFar',
  DOOR_LOCATION_INACCURATE: 'member.mobile.door.inaccurate',
  DOOR_RATE_LIMITED: 'member.mobile.door.rateLimited',
  DOOR_UNREACHABLE: 'member.mobile.door.unreachable',
  DOOR_INVALID_LOCATION: 'member.mobile.door.inaccurate',
  DOOR_UNAVAILABLE: 'member.mobile.door.unavailable',
  DOOR_CHECK_IN_FAILED: 'member.mobile.door.checkInFailed',
};
