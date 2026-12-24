import { describe, expect, it } from 'vitest';

import { coachKeys } from './coach-keys';

describe('coachKeys', () => {
  it('puts the gym id second in every key, so a gym can be evicted with one predicate', () => {
    const keys = [
      coachKeys.root('gym_a'),
      coachKeys.identity('gym_a'),
      coachKeys.permissions('gym_a'),
      coachKeys.schedule('gym_a'),
      coachKeys.classes('gym_a', { from: 'x' }),
      coachKeys.classDetail('gym_a', 'c1'),
      coachKeys.slots('gym_a'),
      coachKeys.ownServices('gym_a'),
      coachKeys.clients('gym_a', 't1'),
      coachKeys.ownClients('gym_a'),
      coachKeys.ownClient('gym_a', 'm1'),
      coachKeys.availability('gym_a', 't1'),
      coachKeys.members('gym_a'),
      coachKeys.memberSearch('gym_a', 'nino'),
      coachKeys.member('gym_a', 'm1'),
    ];
    expect(keys).toHaveLength(Object.keys(coachKeys).length);
    for (const key of keys) {
      expect(key[0]).toBe('coach');
      expect(key[1]).toBe('gym_a');
    }
  });

  it('nests the class list, a class and the slot list under the schedule root', () => {
    const root = coachKeys.schedule('gym_a');
    for (const key of [
      coachKeys.classes('gym_a'),
      coachKeys.classDetail('gym_a', 'c1'),
      coachKeys.slots('gym_a'),
    ]) {
      expect(key.slice(0, root.length)).toEqual([...root]);
    }
  });

  it('nests a search and a member under the members root', () => {
    const root = coachKeys.members('gym_a');
    expect(coachKeys.memberSearch('gym_a', 'a').slice(0, root.length)).toEqual([...root]);
    expect(coachKeys.member('gym_a', 'm1').slice(0, root.length)).toEqual([...root]);
  });
});
