// @fit/mobile — the coach shell's fetchers.
//
// One function per `COACH_ENDPOINTS` entry, in the table's order. Same rules as
// every other fetcher here: the method and path come from the table (never a
// template literal), the response type comes from `@fit/types`, and a non-2xx
// is thrown by `apiJson` as an `ApiError` the screens read `code` from.

import type {
  AdminClassInstanceDetail,
  AdminOwnService,
  AdminScheduleInstance,
  AdminServiceSession,
  AttendanceStatus,
  CreateServiceSessionInput,
  GetMemberResponse,
  ListMembersResponse,
  ListTrainerClientsResponse,
  MyScheduleTrainerResponse,
  Permission,
  TrainerAvailabilityResponse,
} from '@fit/types';

import { apiJson } from '../http/api-client';
import { COACH_ENDPOINTS, type CoachEndpointSpec } from './coach-endpoints';
import type { FetchOptions } from './endpoints';

const PLACEHOLDER = /:([A-Za-z0-9_]+)/g;

/** Fill a coach route's `:name` placeholders. Refuses a missing one, as `endpointPath` does. */
export function coachPath(
  endpoint: CoachEndpointSpec,
  params: Readonly<Record<string, string>> = {},
): string {
  return endpoint.path.replace(PLACEHOLDER, (_match, name: string) => {
    const value = params[name];
    if (value === undefined || value.trim() === '') {
      throw new Error(`Missing path parameter "${name}" for ${endpoint.method} ${endpoint.path}`);
    }
    return encodeURIComponent(value);
  });
}

/** A `from`/`to` pair of ISO instants. Both schedule lists cap it at 62 days. */
export interface CoachWindow {
  readonly from: string;
  readonly to: string;
}

/** `GET /me/permissions` — what this gym lets the signed-in role do. */
export interface MyPermissions {
  role: string;
  grants: Permission[];
  branchScope: string;
  assignedLocationIds: string[];
}

// ── Who the coach is ───────────────────────────────────────────────────────

export async function getMyCoach(options: FetchOptions = {}): Promise<MyScheduleTrainerResponse> {
  return apiJson<MyScheduleTrainerResponse>(coachPath(COACH_ENDPOINTS.getMyCoach), {
    method: COACH_ENDPOINTS.getMyCoach.method,
    signal: options.signal,
  });
}

export async function getMyPermissions(options: FetchOptions = {}): Promise<MyPermissions> {
  return apiJson<MyPermissions>(coachPath(COACH_ENDPOINTS.getMyPermissions), {
    method: COACH_ENDPOINTS.getMyPermissions.method,
    signal: options.signal,
  });
}

// ── Group classes ──────────────────────────────────────────────────────────

/** The gym's classes in a window; with `trainerId`, only the ones that coach teaches. */
export async function listSchedule(
  params: CoachWindow & { trainerId?: string | undefined },
  options: FetchOptions = {},
): Promise<{ instances: AdminScheduleInstance[] }> {
  return apiJson<{ instances: AdminScheduleInstance[] }>(coachPath(COACH_ENDPOINTS.listSchedule), {
    method: COACH_ENDPOINTS.listSchedule.method,
    query: { from: params.from, to: params.to, trainerId: params.trainerId },
    signal: options.signal,
  });
}

export async function getClassInstance(
  params: { id: string },
  options: FetchOptions = {},
): Promise<AdminClassInstanceDetail> {
  return apiJson<AdminClassInstanceDetail>(
    coachPath(COACH_ENDPOINTS.getClassInstance, { id: params.id }),
    { method: COACH_ENDPOINTS.getClassInstance.method, signal: options.signal },
  );
}

/** Record who came. The answer is the attendance roster, which the screen does not read. */
export async function markAttendance(
  input: { id: string; entries: readonly { bookingId: string; status: AttendanceStatus }[] },
  options: FetchOptions = {},
): Promise<unknown> {
  return apiJson<unknown>(coachPath(COACH_ENDPOINTS.markAttendance, { id: input.id }), {
    method: COACH_ENDPOINTS.markAttendance.method,
    json: { entries: input.entries },
    signal: options.signal,
  });
}

// ── Session slots ──────────────────────────────────────────────────────────

/** Session slots in a window; with `staffId`, only that staff member's. */
export async function listSlots(
  params: CoachWindow & { staffId?: string | undefined },
  options: FetchOptions = {},
): Promise<{ sessions: AdminServiceSession[] }> {
  return apiJson<{ sessions: AdminServiceSession[] }>(coachPath(COACH_ENDPOINTS.listSlots), {
    method: COACH_ENDPOINTS.listSlots.method,
    query: { from: params.from, to: params.to, staffId: params.staffId },
    signal: options.signal,
  });
}

export async function listOwnServices(
  options: FetchOptions = {},
): Promise<{ services: AdminOwnService[] }> {
  return apiJson<{ services: AdminOwnService[] }>(coachPath(COACH_ENDPOINTS.listOwnServices), {
    method: COACH_ENDPOINTS.listOwnServices.method,
    signal: options.signal,
  });
}

export async function openSlot(
  input: CreateServiceSessionInput,
  options: FetchOptions = {},
): Promise<AdminServiceSession> {
  return apiJson<AdminServiceSession>(coachPath(COACH_ENDPOINTS.openSlot), {
    method: COACH_ENDPOINTS.openSlot.method,
    json: input,
    signal: options.signal,
  });
}

export async function bookSlotForMember(
  input: { id: string; memberId: string },
  options: FetchOptions = {},
): Promise<AdminServiceSession> {
  return apiJson<AdminServiceSession>(
    coachPath(COACH_ENDPOINTS.bookSlotForMember, { id: input.id }),
    {
      method: COACH_ENDPOINTS.bookSlotForMember.method,
      json: { memberId: input.memberId },
      signal: options.signal,
    },
  );
}

/** The four status changes a coach makes to a slot, by the route that makes each. */
export const SLOT_ACTIONS = {
  cancel: COACH_ENDPOINTS.cancelSlot,
  complete: COACH_ENDPOINTS.completeSlot,
  noShow: COACH_ENDPOINTS.markSlotNoShow,
  reopen: COACH_ENDPOINTS.reopenSlot,
} as const;

export type SlotAction = keyof typeof SLOT_ACTIONS;

export async function changeSlot(
  input: { id: string; action: SlotAction },
  options: FetchOptions = {},
): Promise<AdminServiceSession> {
  const endpoint = SLOT_ACTIONS[input.action];
  return apiJson<AdminServiceSession>(coachPath(endpoint, { id: input.id }), {
    method: endpoint.method,
    signal: options.signal,
  });
}

// ── Clients and members ────────────────────────────────────────────────────

export async function listCoachClients(
  params: { trainerId: string },
  options: FetchOptions = {},
): Promise<ListTrainerClientsResponse> {
  return apiJson<ListTrainerClientsResponse>(
    coachPath(COACH_ENDPOINTS.listCoachClients, { id: params.trainerId }),
    { method: COACH_ENDPOINTS.listCoachClients.method, signal: options.signal },
  );
}

export async function getCoachAvailability(
  params: { trainerId: string },
  options: FetchOptions = {},
): Promise<TrainerAvailabilityResponse> {
  return apiJson<TrainerAvailabilityResponse>(
    coachPath(COACH_ENDPOINTS.getCoachAvailability, { id: params.trainerId }),
    { method: COACH_ENDPOINTS.getCoachAvailability.method, signal: options.signal },
  );
}

/** Members matching `search`, by name. The gym's roster within the coach's branch. */
export async function searchMembers(
  params: { search: string; limit: number; page?: number },
  options: FetchOptions = {},
): Promise<ListMembersResponse> {
  return apiJson<ListMembersResponse>(coachPath(COACH_ENDPOINTS.searchMembers), {
    method: COACH_ENDPOINTS.searchMembers.method,
    query: {
      search: params.search,
      limit: params.limit,
      page: params.page,
      sort: 'name',
      dir: 'asc',
    },
    signal: options.signal,
  });
}

export async function getMember(
  params: { id: string },
  options: FetchOptions = {},
): Promise<GetMemberResponse> {
  return apiJson<GetMemberResponse>(coachPath(COACH_ENDPOINTS.getMember, { id: params.id }), {
    method: COACH_ENDPOINTS.getMember.method,
    signal: options.signal,
  });
}

/** Add a staff note. Answers with the member, notes included. */
export async function addMemberNote(
  input: { id: string; body: string },
  options: FetchOptions = {},
): Promise<GetMemberResponse> {
  return apiJson<GetMemberResponse>(coachPath(COACH_ENDPOINTS.addMemberNote, { id: input.id }), {
    method: COACH_ENDPOINTS.addMemberNote.method,
    json: { body: input.body },
    signal: options.signal,
  });
}

// ── Account ────────────────────────────────────────────────────────────────

/**
 * Change the staff account's password. `refreshToken` is this device's own: the
 * API keeps the session it names and ends every other one.
 */
export async function changeMyPassword(
  input: { currentPassword: string; password: string; refreshToken: string },
  options: FetchOptions = {},
): Promise<{ success: true }> {
  return apiJson<{ success: true }>(coachPath(COACH_ENDPOINTS.changeMyPassword), {
    method: COACH_ENDPOINTS.changeMyPassword.method,
    json: input,
    signal: options.signal,
  });
}
