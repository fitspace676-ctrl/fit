import { describe, expect, it } from 'vitest';
import {
  extendSubscriptionSchema,
  freezeSubscriptionSchema,
  staffFreezeSubscriptionSchema,
} from './subscriptions';

describe('extendSubscriptionSchema', () => {
  it.each([1, 3650])('accepts the boundary of %i days', (days) => {
    expect(extendSubscriptionSchema.parse({ days })).toEqual({ days });
  });
  it.each([0, -1, 1.5, 3651, Infinity, NaN, '7', null, undefined])(
    'rejects invalid days %s',
    (days) => {
      expect(extendSubscriptionSchema.safeParse({ days }).success).toBe(false);
    },
  );
  it.each(['', '   '])('normalizes the blank reason %j to undefined', (reason) => {
    expect(extendSubscriptionSchema.parse({ days: 1, reason }).reason).toBeUndefined();
  });
  it('trims an optional reason before enforcing its length', () => {
    expect(extendSubscriptionSchema.parse({ days: 7, reason: ' Courtesy ' }).reason).toBe(
      'Courtesy',
    );
    expect(extendSubscriptionSchema.safeParse({ days: 7, reason: 'x'.repeat(301) }).success).toBe(
      false,
    );
    expect(
      extendSubscriptionSchema.safeParse({ days: 7, reason: ` ${'x'.repeat(300)} ` }).success,
    ).toBe(true);
  });
});

describe('staff versus member freeze duration', () => {
  const startDate = '2026-06-10T00:00:00.000Z';
  it.each([1, 3650])('staff accepts %i days', (durationDays) => {
    expect(staffFreezeSubscriptionSchema.parse({ startDate, durationDays }).durationDays).toBe(
      durationDays,
    );
  });
  it.each([0, -1, 1.5, 3651])('staff rejects %s days', (durationDays) => {
    expect(staffFreezeSubscriptionSchema.safeParse({ startDate, durationDays }).success).toBe(
      false,
    );
  });
  it('keeps the member ceiling at 365 days and its numeric coercion', () => {
    expect(freezeSubscriptionSchema.parse({ startDate, durationDays: '365' }).durationDays).toBe(
      365,
    );
    expect(freezeSubscriptionSchema.safeParse({ startDate, durationDays: 366 }).success).toBe(
      false,
    );
    expect(
      staffFreezeSubscriptionSchema.parse({ startDate, durationDays: '366' }).durationDays,
    ).toBe(366);
  });
});
