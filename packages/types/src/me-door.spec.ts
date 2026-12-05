import { describe, expect, it } from 'vitest';
import { openMeDoorSchema } from './me-door';
import { checkInMethodSchema, recordCheckInSchema } from './check-in';

describe('member door contracts', () => {
  it('accepts only a geographic position, never a caller-selected member or device', () => {
    const position = { latitude: 40, longitude: 30, accuracy: 12 };
    expect(openMeDoorSchema.parse(position)).toEqual(position);
    for (const extra of [{ gymId: 'g' }, { memberId: 'm' }, { door: 'd' }, { locationId: 'l' }]) {
      expect(openMeDoorSchema.safeParse({ ...position, ...extra }).success).toBe(false);
    }
  });
  it('exposes APP_DOOR on reads but never permits it on desk writes', () => {
    expect(checkInMethodSchema.parse('APP_DOOR')).toBe('APP_DOOR');
    expect(recordCheckInSchema.safeParse({ gymMemberId: 'm', method: 'APP_DOOR' }).success).toBe(
      false,
    );
  });
});
