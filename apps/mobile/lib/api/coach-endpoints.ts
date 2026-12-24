// Compatibility names for coach consumers. All paths live in endpoints.ts.
import { COACH_ENDPOINTS as ENDPOINTS } from './endpoints';
export type { CoachEndpointSpec, CoachEndpointName } from './endpoints';
export const COACH_ENDPOINTS = {
  getMyCoach: ENDPOINTS.getMyCoach,
  getMyPermissions: ENDPOINTS.getMyPermissions,
  listSchedule: ENDPOINTS.listSchedule,
  getClassInstance: ENDPOINTS.getClassInstance,
  markAttendance: ENDPOINTS.markAttendance,
  listSlots: ENDPOINTS.listSlots,
  listOwnServices: ENDPOINTS.listOwnServices,
  listOwnClients: ENDPOINTS.listOwnClients,
  getOwnClientSessions: ENDPOINTS.getOwnClientSessions,
  openSlot: ENDPOINTS.openSlot,
  bookSlotForMember: ENDPOINTS.bookSlotForMember,
  cancelSlot: ENDPOINTS.cancelSlot,
  completeSlot: ENDPOINTS.completeSlot,
  markSlotNoShow: ENDPOINTS.markSlotNoShow,
  reopenSlot: ENDPOINTS.reopenSlot,
  listCoachClients: ENDPOINTS.listCoachClients,
  getCoachAvailability: ENDPOINTS.getCoachAvailability,
  searchMembers: ENDPOINTS.searchMembers,
  getMember: ENDPOINTS.getMember,
  addMemberNote: ENDPOINTS.addMemberNote,
  changeMyPassword: ENDPOINTS.changeMyPassword,
} as const;
