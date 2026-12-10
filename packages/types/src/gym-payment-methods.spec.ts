import { describe, expect, it } from 'vitest';
import { gymPaymentMethodsSchema } from './gym-settings';
import {
  builtinPaymentMethodId,
  createGymPaymentMethodSchema,
  defaultGymPaymentMethods,
  parseBuiltinPaymentMethodId,
  paymentMethodText,
  reorderGymPaymentMethodsSchema,
  togglesForMethods,
  updateGymPaymentMethodSchema,
} from './gym-payment-methods';
import { recordPosSaleSchema } from './orders';

describe('defaultGymPaymentMethods', () => {
  it('serves the built-ins in the old till order, switched on by the legacy toggles', () => {
    const methods = defaultGymPaymentMethods(gymPaymentMethodsSchema.parse({}));
    expect(methods.map((method) => [method.kind, method.active])).toEqual([
      ['cash', true],
      ['card', true],
      ['bank_transfer', false],
      ['member_account', true],
    ]);
    expect(methods.every((method) => method.virtual && method.isSystem && !method.used)).toBe(true);
  });

  it('stores no label, so each reader translates it', () => {
    const methods = defaultGymPaymentMethods(gymPaymentMethodsSchema.parse({}));
    expect(methods.every((method) => method.name === null && method.description === null)).toBe(
      true,
    );
  });

  it('keeps a switched-off kind switched off', () => {
    const methods = defaultGymPaymentMethods(gymPaymentMethodsSchema.parse({ acceptCash: false }));
    expect(methods.find((method) => method.kind === 'cash')?.active).toBe(false);
  });
});

describe('paymentMethodText', () => {
  const builtin = (kind: string) => ({ label: `label:${kind}`, hint: `hint:${kind}` });

  it("translates an unrenamed built-in in the reader's language", () => {
    expect(
      paymentMethodText({ name: null, kind: 'cash', description: null, isSystem: true }, builtin),
    ).toEqual({ label: 'label:cash', hint: 'hint:cash' });
  });

  it("shows a gym's own name and second line as stored", () => {
    expect(
      paymentMethodText(
        { name: 'Front terminal', kind: 'card', description: null, isSystem: true },
        builtin,
      ),
    ).toEqual({ label: 'Front terminal', hint: 'hint:card' });
    expect(
      paymentMethodText(
        { name: 'Gift card', kind: 'card', description: null, isSystem: false },
        builtin,
      ),
    ).toEqual({ label: 'Gift card', hint: null });
  });

  it("drops a built-in's second line the gym cleared", () => {
    expect(
      paymentMethodText({ name: null, kind: 'card', description: '', isSystem: true }, builtin),
    ).toEqual({ label: 'label:card', hint: null });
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
