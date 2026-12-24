// @fit/mobile — the coach shell's queries.
//
// Same shape as every other file here: a pure `*QueryOptions(gymId, …)` the
// spec can read without a renderer, and a `use*` hook that feeds it the active
// gym. A query that needs the coach's own id takes it as an argument and is
// disabled until it is known, so no screen has to sequence the two itself.

import { useQuery, type UseQueryOptions } from '@tanstack/react-query';
import type {
  AdminClassInstanceDetail,
  AdminOwnService,
  AdminScheduleInstance,
  AdminServiceSession,
  GetMemberResponse,
  ListMembersResponse,
  ListOwnClientsResponse,
  ListTrainerClientsResponse,
  MyScheduleTrainerResponse,
  OwnClientSessionsResponse,
  TrainerAvailabilityResponse,
} from '@fit/types';

import {
  getClassInstance,
  getCoachAvailability,
  getMember,
  getMyCoach,
  getMyPermissions,
  getOwnClientSessions,
  listCoachClients,
  listOwnClients,
  listOwnServices,
  listSchedule,
  listSlots,
  searchMembers,
  type CoachWindow,
  type MyPermissions,
} from '../../lib/api/coach';
import { coachKeys } from '../../lib/coach-keys';
import { useGymId } from '../useActiveGym';
import { gymScope } from './scope';

/** How many members one search asks for. A phone list, not a roster export. */
export const MEMBER_SEARCH_LIMIT = 20;

/** The fewest characters worth sending as a search. */
export const MEMBER_SEARCH_MIN = 2;

export function coachIdentityQueryOptions(
  gymId: string | null,
): UseQueryOptions<MyScheduleTrainerResponse> {
  const scope = gymScope(gymId);
  return {
    queryKey: coachKeys.identity(scope.gymId),
    queryFn: ({ signal }) => getMyCoach({ signal }),
    enabled: scope.enabled,
    // Who the coach is does not change while they use the app.
    staleTime: Infinity,
  };
}

export function useCoachIdentity() {
  return useQuery(coachIdentityQueryOptions(useGymId()));
}

export function coachPermissionsQueryOptions(gymId: string | null): UseQueryOptions<MyPermissions> {
  const scope = gymScope(gymId);
  return {
    queryKey: coachKeys.permissions(scope.gymId),
    queryFn: ({ signal }) => getMyPermissions({ signal }),
    enabled: scope.enabled,
  };
}

export function useCoachPermissions() {
  return useQuery(coachPermissionsQueryOptions(useGymId()));
}

/** Whose classes or slots a list asks for: everyone's, or one coach's. */
export interface ScheduleScope extends CoachWindow {
  /** The coach profile to narrow the class list to. Omit for the whole gym. */
  readonly trainerId?: string | undefined;
  /** The staff record to narrow the slot list to. Omit for the whole gym. */
  readonly staffId?: string | undefined;
}

export function coachClassesQueryOptions(
  gymId: string | null,
  scope: ScheduleScope,
  enabled = true,
): UseQueryOptions<{ instances: AdminScheduleInstance[] }> {
  const gym = gymScope(gymId);
  return {
    queryKey: coachKeys.classes(gym.gymId, {
      from: scope.from,
      to: scope.to,
      trainerId: scope.trainerId ?? null,
    }),
    queryFn: ({ signal }) =>
      listSchedule({ from: scope.from, to: scope.to, trainerId: scope.trainerId }, { signal }),
    enabled: gym.enabled && enabled,
  };
}

export function coachSlotsQueryOptions(
  gymId: string | null,
  scope: ScheduleScope,
  enabled = true,
): UseQueryOptions<{ sessions: AdminServiceSession[] }> {
  const gym = gymScope(gymId);
  return {
    queryKey: coachKeys.slots(gym.gymId, {
      from: scope.from,
      to: scope.to,
      staffId: scope.staffId ?? null,
    }),
    queryFn: ({ signal }) =>
      listSlots({ from: scope.from, to: scope.to, staffId: scope.staffId }, { signal }),
    enabled: gym.enabled && enabled,
  };
}

export function useCoachClasses(scope: ScheduleScope, enabled = true) {
  return useQuery(coachClassesQueryOptions(useGymId(), scope, enabled));
}

export function useCoachSlots(scope: ScheduleScope, enabled = true) {
  return useQuery(coachSlotsQueryOptions(useGymId(), scope, enabled));
}

export function coachClassQueryOptions(
  gymId: string | null,
  id: string | null,
): UseQueryOptions<AdminClassInstanceDetail> {
  const scope = gymScope(gymId);
  return {
    queryKey: coachKeys.classDetail(scope.gymId, id ?? ''),
    queryFn: ({ signal }) => getClassInstance({ id: id ?? '' }, { signal }),
    enabled: scope.enabled && id !== null,
  };
}

export function useCoachClass(id: string | null) {
  return useQuery(coachClassQueryOptions(useGymId(), id));
}

export function ownServicesQueryOptions(
  gymId: string | null,
): UseQueryOptions<{ services: AdminOwnService[] }> {
  const scope = gymScope(gymId);
  return {
    queryKey: coachKeys.ownServices(scope.gymId),
    queryFn: ({ signal }) => listOwnServices({ signal }),
    enabled: scope.enabled,
  };
}

export function useOwnServices() {
  return useQuery(ownServicesQueryOptions(useGymId()));
}

export function coachClientsQueryOptions(
  gymId: string | null,
  trainerId: string | null,
): UseQueryOptions<ListTrainerClientsResponse> {
  const scope = gymScope(gymId);
  return {
    queryKey: coachKeys.clients(scope.gymId, trainerId ?? ''),
    queryFn: ({ signal }) => listCoachClients({ trainerId: trainerId ?? '' }, { signal }),
    enabled: scope.enabled && trainerId !== null,
  };
}

export function useCoachClients(trainerId: string | null) {
  return useQuery(coachClientsQueryOptions(useGymId(), trainerId));
}

export function ownClientsQueryOptions(
  gymId: string | null,
  enabled = true,
): UseQueryOptions<ListOwnClientsResponse> {
  const scope = gymScope(gymId);
  return {
    queryKey: coachKeys.ownClients(scope.gymId),
    queryFn: ({ signal }) => listOwnClients({ signal }),
    enabled: scope.enabled && enabled,
  };
}

export function useOwnClients(enabled = true) {
  return useQuery(ownClientsQueryOptions(useGymId(), enabled));
}

export function ownClientSessionsQueryOptions(
  gymId: string | null,
  memberId: string | null,
): UseQueryOptions<OwnClientSessionsResponse> {
  const scope = gymScope(gymId);
  return {
    queryKey: coachKeys.ownClient(scope.gymId, memberId ?? ''),
    queryFn: ({ signal }) => getOwnClientSessions({ memberId: memberId ?? '' }, { signal }),
    enabled: scope.enabled && memberId !== null,
  };
}

export function useOwnClientSessions(memberId: string | null) {
  return useQuery(ownClientSessionsQueryOptions(useGymId(), memberId));
}

export function coachAvailabilityQueryOptions(
  gymId: string | null,
  trainerId: string | null,
): UseQueryOptions<TrainerAvailabilityResponse> {
  const scope = gymScope(gymId);
  return {
    queryKey: coachKeys.availability(scope.gymId, trainerId ?? ''),
    queryFn: ({ signal }) => getCoachAvailability({ trainerId: trainerId ?? '' }, { signal }),
    enabled: scope.enabled && trainerId !== null,
  };
}

export function useCoachAvailability(trainerId: string | null) {
  return useQuery(coachAvailabilityQueryOptions(useGymId(), trainerId));
}

export function memberSearchQueryOptions(
  gymId: string | null,
  search: string,
  page = 1,
): UseQueryOptions<ListMembersResponse> {
  const scope = gymScope(gymId);
  const term = search.trim();
  return {
    queryKey:
      page === 1
        ? coachKeys.memberSearch(scope.gymId, term)
        : [...coachKeys.memberSearch(scope.gymId, term), page],
    queryFn: ({ signal }) =>
      searchMembers({ search: term, limit: MEMBER_SEARCH_LIMIT, page }, { signal }),
    // One or two letters match most of a roster; the list is not worth reading.
    enabled: scope.enabled && term.length >= MEMBER_SEARCH_MIN,
  };
}

export function useMemberSearch(search: string, page = 1) {
  return useQuery(memberSearchQueryOptions(useGymId(), search, page));
}

export function coachMemberQueryOptions(
  gymId: string | null,
  id: string | null,
): UseQueryOptions<GetMemberResponse> {
  const scope = gymScope(gymId);
  return {
    queryKey: coachKeys.member(scope.gymId, id ?? ''),
    queryFn: ({ signal }) => getMember({ id: id ?? '' }, { signal }),
    enabled: scope.enabled && id !== null,
  };
}

export function useCoachMember(id: string | null) {
  return useQuery(coachMemberQueryOptions(useGymId(), id));
}
