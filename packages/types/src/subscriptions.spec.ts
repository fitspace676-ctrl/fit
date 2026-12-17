import { describe, expect, it } from 'vitest';
import { extendSubscriptionSchema } from './subscriptions';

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
