import { describe, expect, it } from 'vitest';

import { shellForRole } from './role';

describe('shellForRole', () => {
  it('gives a trainer the coach shell', () => {
    expect(shellForRole('TRAINER')).toBe('coach');
  });

  it.each(['OWNER', 'MANAGER', 'RECEPTIONIST'])('sends %s to the console notice', (role) => {
    expect(shellForRole(role)).toBe('staff');
  });

  it.each(['MEMBER', null, undefined, '', 'SUPER_ADMIN', 'trainer', 'SOMETHING_NEW'])(
    'keeps %s in the member shell',
    (role) => {
      expect(shellForRole(role)).toBe('member');
    },
  );
});
