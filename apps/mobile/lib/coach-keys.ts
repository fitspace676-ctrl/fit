// @fit/mobile — query keys for the coach shell.
//
// A second factory rather than more entries on `queryKeys`, for one reason:
// every coach key lives under a single `['coach', gymId]` root, so "the coach
// did something to their schedule" is one invalidation of a sub-tree instead of
// a row in the member app's mutation matrix. The index-[1] invariant that file
// states still holds — the gym id is the second segment of every key here — so
// `evictGym` and the sign-out clear treat these exactly like the rest.

import type { Filters, QueryKey } from './query-keys';

export const coachKeys = {
  /** Everything the coach shell has cached for a gym. */
  root: (gymId: string) => ['coach', gymId] as const,

  /** The coach's own profile and staff record ids. */
  identity: (gymId: string) => ['coach', gymId, 'identity'] as const,
  /** What the gym lets a trainer do. */
  permissions: (gymId: string) => ['coach', gymId, 'permissions'] as const,

  /**
   * Classes, slots and a class's roster. One root, because one action moves
   * more than one of them: booking a member into a slot changes the slot list
   * AND the day's agenda, and marking attendance changes a class's status.
   */
  schedule: (gymId: string) => ['coach', gymId, 'schedule'] as const,
  classes: (gymId: string, filters?: Filters) =>
    ['coach', gymId, 'schedule', 'classes', filters ?? null] as const,
  classDetail: (gymId: string, id: string) => ['coach', gymId, 'schedule', 'class', id] as const,
  slots: (gymId: string, filters?: Filters) =>
    ['coach', gymId, 'schedule', 'slots', filters ?? null] as const,

  /** The services the coach may open a slot on. */
  ownServices: (gymId: string) => ['coach', gymId, 'ownServices'] as const,
  /** Members with sessions with this coach. */
  clients: (gymId: string, trainerId: string) => ['coach', gymId, 'clients', trainerId] as const,
  /** The coach's own clients with their packs, under the same root as the counts. */
  ownClients: (gymId: string) => ['coach', gymId, 'clients', 'own'] as const,
  /** One client's packs and sessions with the coach. */
  ownClient: (gymId: string, memberId: string) =>
    ['coach', gymId, 'clients', 'own', memberId] as const,
  /** The coach's weekly hours. */
  availability: (gymId: string, trainerId: string) =>
    ['coach', gymId, 'availability', trainerId] as const,

  /** The roster, searched and opened. */
  members: (gymId: string) => ['coach', gymId, 'members'] as const,
  memberSearch: (gymId: string, search: string) =>
    ['coach', gymId, 'members', 'search', search] as const,
  member: (gymId: string, id: string) => ['coach', gymId, 'members', 'detail', id] as const,
} as const satisfies Record<string, (...args: never[]) => QueryKey>;
