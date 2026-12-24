import type {
  AdminClassInstanceDetail,
  AdminScheduleInstance,
  AdminServiceSession,
} from '@fit/types';
import { buildAgenda } from '../agenda';
import { addDays, localDayKey } from '../../services/date-format';
import { serviceTitle } from '../../services/service-card';
import type { MessageKey } from '../../../lib/i18n/keys';

export function scheduleAgenda(
  classes: AdminScheduleInstance[],
  slots: AdminServiceSession[],
  mine: boolean,
  identity: { trainerId: string | null; staffId: string | null },
  now: Date,
) {
  return buildAgenda({
    classes: mine
      ? classes.filter((row) => identity.trainerId !== null && row.trainerId === identity.trainerId)
      : classes,
    slots: mine
      ? slots.filter((row) => identity.staffId !== null && row.staffId === identity.staffId)
      : slots,
    now,
  });
}

/**
 * Mirrors `AttendanceService.assertCanMark`: the class's own coach
 * (`ClassManageOwn`), or anyone the gym lets mark every class
 * (`ClassAttendance`); never a cancelled class, and only once it has started.
 */
export function canMarkAttendance(
  instance: AdminClassInstanceDetail,
  trainerId: string | null,
  now: number,
  anyClass = false,
) {
  return (
    (anyClass || (trainerId !== null && instance.trainerId === trainerId)) &&
    instance.status !== 'CANCELED' &&
    Date.parse(instance.startsAt) <= now
  );
}

/**
 * A service's name as the member reads it: a personal-training service is stored
 * under a generated English name, so it is titled from its trainer instead.
 */
export function coachServiceTitle(
  service: { type: AdminServiceSession['serviceType']; name: string; staffName: string },
  t: (key: 'services.ptTitle', values: { staff: string }) => string,
): string {
  return serviceTitle({ ...service, staff: { name: service.staffName } }, (staff) =>
    t('services.ptTitle', { staff }),
  );
}

/** What the member picker needs to know about the slot it books into. */
export type PickedSlot = Pick<AdminServiceSession, 'serviceId' | 'startsAt' | 'packOnly'>;

/** Slot links carry their instant because the API only offers windowed lists. */
export function slotWindow(startsAt: string | undefined, now = new Date()) {
  const parsed = startsAt ? new Date(startsAt) : now;
  const day = Number.isFinite(parsed.getTime()) ? parsed : now;
  const midnight = new Date(day.getFullYear(), day.getMonth(), day.getDate());
  return { from: midnight.toISOString(), to: addDays(midnight, 1).toISOString() };
}

export function validateSlot(
  serviceId: string,
  day: string,
  time: string,
  now: number,
): { startsAt: string; error: null } | { startsAt: null; error: MessageKey } {
  if (!serviceId) return { startsAt: null, error: 'coach.newSlot.serviceRequired' };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day))
    return { startsAt: null, error: 'coach.newSlot.dayInvalid' };
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time))
    return { startsAt: null, error: 'coach.newSlot.timeInvalid' };
  const date = new Date(`${day}T${time}:00`);
  // Reject rollover (February 30) and nonexistent local clock times at DST changes.
  if (
    !Number.isFinite(date.getTime()) ||
    localDayKey(date) !== day ||
    date.getHours() !== Number(time.slice(0, 2)) ||
    date.getMinutes() !== Number(time.slice(3))
  )
    return { startsAt: null, error: 'coach.newSlot.dayInvalid' };
  if (date.getTime() <= now) return { startsAt: null, error: 'coach.newSlot.timePast' };
  return { startsAt: date.toISOString(), error: null };
}

const errors: Record<string, MessageKey> = {
  BRANCH_SCOPE_UNASSIGNED: 'coach.common.noBranchBody',
  BRANCH_FORBIDDEN: 'coach.common.noAccessBody',
  INSUFFICIENT_PERMISSION: 'coach.common.noAccessBody',
  NOT_YOUR_CLASS: 'coach.class.attendance.notYoursError',
  CLASS_NOT_STARTED: 'coach.class.attendance.notStarted',
  CLASS_NOT_ENDED: 'coach.class.attendance.notStarted',
  CLASS_INSTANCE_NOT_FOUND: 'coach.class.missingBody',
  ATTENDANCE_NOT_AVAILABLE: 'coach.class.attendance.unavailable',
  BOOKING_NOT_ATTENDABLE: 'coach.class.attendance.unavailable',
  BOOKING_NOT_FOUND: 'coach.class.attendance.unavailable',
  SESSION_TAKEN: 'coach.slot.errors.taken',
  SESSION_PAST: 'coach.slot.errors.past',
  SESSION_NOT_STARTED: 'coach.slot.errors.notStarted',
  SESSION_STATUS_INVALID: 'coach.slot.errors.statusChanged',
  PACK_REQUIRED: 'coach.slot.errors.packRequired',
  NOT_YOUR_SERVICE: 'coach.slot.errors.notYours',
  MEMBER_NOT_FOUND: 'coach.slot.errors.memberNotFound',
  SESSION_NOT_FOUND: 'coach.slot.errors.notFound',
  SERVICE_NOT_FOUND: 'coach.newSlot.noServicesBody',
  STAFF_BUSY: 'coach.newSlot.errors.busy',
  TRAINER_HAS_CLASS: 'coach.newSlot.errors.hasClass',
  LOCATION_INVALID: 'coach.newSlot.errors.location',
};
export function scheduleErrorKey(error: unknown): MessageKey {
  if (error && typeof error === 'object') {
    const value = error as { code?: string; message?: string; status?: number };
    return (
      errors[value.code ?? ''] ??
      errors[value.message ?? ''] ??
      (value.status === 403 ? 'coach.common.noAccessBody' : 'coach.slot.errors.generic')
    );
  }
  return 'coach.slot.errors.generic';
}
