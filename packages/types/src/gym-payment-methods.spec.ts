import { describe, expect, it } from 'vitest';
import { gymPaymentMethodsSchema } from './gym-settings';
import {
  builtinPaymentMethodId,
  createGymPaymentMethodSchema,
  defaultGymPaymentMethods,
  parseBuiltinPaymentMethodId,
  reorderGymPaymentMethodsSchema,
  togglesForMethods,
  updateGymPaymentMethodSchema,
} from './gym-payment-methods';
import { recordPosSaleSchema } from './orders';

describe('defaultGymPaymentMethods', () => {
  it('serves the built-ins in the old till order, switched on by the legacy toggles', () => {
    const methods = defaultGymPaymentMethods(gymPaymentMethodsSchema.parse({}), 'en');
    expect(methods.map((method) => [method.kind, method.name, method.active])).toEqual([
      ['cash', 'Cash', true],
      ['card', 'Card', true],
      ['bank_transfer', 'Bank transfer', false],
      ['member_account', 'Member account', true],
    ]);
    expect(methods.every((method) => method.virtual && method.isSystem && !method.used)).toBe(true);
  });

  it('names them in Georgian for a Georgian gym', () => {
    const [cash] = defaultGymPaymentMethods(gymPaymentMethodsSchema.parse({}), 'ka');
    expect(cash?.name).toBe('ნაღდი ფული');
  });

  it('keeps a switched-off kind switched off', () => {
    const methods = defaultGymPaymentMethods(
      gymPaymentMethodsSchema.parse({ acceptCash: false }),
      'en',
    );
    expect(methods.find((method) => method.kind === 'cash')?.active).toBe(false);
  });
});

describe('builtin ids', () => {
  it('round-trips a kind and rejects anything else', () => {
    expect(parseBuiltinPaymentMethodId(builtinPaymentMethodId('card'))).toBe('card');
    expect(parseBuiltinPaymentMethodId('builtin:voucher')).toBeNull();
    expect(parseBuiltinPaymentMethodId('cm_row_1')).toBeNull();
  });
});

describe('togglesForMethods', () => {
  it('accepts a kind while any active method of it exists', () => {
    expect(
      togglesForMethods([
        { kind: 'cash', active: false },
        { kind: 'card', active: true },
        { kind: 'card', active: false },
        { kind: 'member_account', active: true },
      ]),
    ).toEqual({
      acceptCash: false,
      acceptCard: true,
      acceptBankTransfer: false,
      acceptPrepaidCredits: true,
    });
  });
});

describe('method bodies', () => {
  it('trims the name and caps it at 40 characters', () => {
    expect(createGymPaymentMethodSchema.parse({ name: '  Gift card ', kind: 'card' }).name).toBe(
      'Gift card',
    );
    expect(
      createGymPaymentMethodSchema.safeParse({ name: 'x'.repeat(41), kind: 'card' }).success,
    ).toBe(false);
    expect(createGymPaymentMethodSchema.safeParse({ name: '   ', kind: 'card' }).success).toBe(
      false,
    );
  });

  it('turns an empty second line into null', () => {
    expect(updateGymPaymentMethodSchema.parse({ description: '  ' }).description).toBeNull();
  });

  it('refuses an empty update and a repeated id in a reorder', () => {
    expect(updateGymPaymentMethodSchema.safeParse({}).success).toBe(false);
    expect(reorderGymPaymentMethodsSchema.safeParse({ ids: ['a', 'a'] }).success).toBe(false);
  });

  it('lets a sale name a gym method, and older sales without one still parse', () => {
    const receipt = {
      currency: 'GEL',
      items: [{ name: 'Water', quantity: 1, unitPrice: 200, amount: 200 }],
      subtotal: 200,
      discountTotal: 0,
      total: 200,
      paymentMethod: 'card',
      cashTendered: 0,
      changeDue: 0,
    };
    expect(recordPosSaleSchema.safeParse({ receipt }).success).toBe(true);
    expect(
      recordPosSaleSchema.safeParse({
        receipt: { ...receipt, paymentMethodLabel: 'Front terminal' },
        gymPaymentMethodId: 'pm_test_1',
      }).success,
    ).toBe(true);
  });
});
