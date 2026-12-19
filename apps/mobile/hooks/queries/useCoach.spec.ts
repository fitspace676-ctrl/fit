import { describe, expect, it } from 'vitest';
import {
  coachIdentityQueryOptions,
  coachPermissionsQueryOptions,
  coachClassesQueryOptions,
  coachSlotsQueryOptions,
  coachClassQueryOptions,
  coachClientsQueryOptions,
  coachAvailabilityQueryOptions,
  coachMemberQueryOptions,
  memberSearchQueryOptions,
  ownServicesQueryOptions,
} from './useCoach';

const window = { from: '2026-12-19T00:00:00Z', to: '2026-12-27T00:00:00Z' };
const cases = [
  coachIdentityQueryOptions,
  coachPermissionsQueryOptions,
  ownServicesQueryOptions,
  (gym: string | null) => coachClassesQueryOptions(gym, window),
  (gym: string | null) => coachSlotsQueryOptions(gym, window),
  (gym: string | null) => coachClassQueryOptions(gym, 'class-1'),
  (gym: string | null) => coachClientsQueryOptions(gym, 'trainer-1'),
  (gym: string | null) => coachAvailabilityQueryOptions(gym, 'trainer-1'),
  (gym: string | null) => coachMemberQueryOptions(gym, 'member-1'),
  (gym: string | null) => memberSearchQueryOptions(gym, 'Nino'),
];

describe('coach query isolation', () => {
  it('disables every request without a gym and separates tenant caches', () => {
    for (const build of cases) {
      expect(build(null).enabled).toBe(false);
      expect(build('gym-1').enabled).toBe(true);
      expect(build('gym-1').queryKey).not.toEqual(build('gym-2').queryKey);
    }
  });
  it('waits for identity before asking for own classes, slots and clients', () => {
    expect(coachClassesQueryOptions('gym-1', window, false).enabled).toBe(false);
    expect(coachSlotsQueryOptions('gym-1', window, false).enabled).toBe(false);
    expect(coachClientsQueryOptions('gym-1', null).enabled).toBe(false);
    expect(coachAvailabilityQueryOptions('gym-1', null).enabled).toBe(false);
    expect(coachClassQueryOptions('gym-1', null).enabled).toBe(false);
    expect(coachMemberQueryOptions('gym-1', null).enabled).toBe(false);
  });
  it('trims searches and does not request the whole roster for short input', () => {
    expect(memberSearchQueryOptions('gym-1', ' N ').enabled).toBe(false);
    expect(memberSearchQueryOptions('gym-1', ' Nino ').queryKey).toEqual(
      memberSearchQueryOptions('gym-1', 'Nino').queryKey,
    );
  });
  it('gives Mine and All separate cache keys', () => {
    expect(
      coachClassesQueryOptions('gym-1', { ...window, trainerId: 'trainer-1' }).queryKey,
    ).not.toEqual(coachClassesQueryOptions('gym-1', window).queryKey);
    expect(coachSlotsQueryOptions('gym-1', { ...window, staffId: 'staff-1' }).queryKey).not.toEqual(
      coachSlotsQueryOptions('gym-1', window).queryKey,
    );
  });
});
