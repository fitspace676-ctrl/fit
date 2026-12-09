import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { NextIntlClientProvider } from 'next-intl';
import type { GymPaymentMethod } from '@fit/types';
import messages from '@fit/i18n/locales/en.json';

const recordPosSaleAction = vi.fn();
vi.mock('@/app/(dashboard)/pos/actions', () => ({
  recordPosSaleAction: (...args: unknown[]): unknown => recordPosSaleAction(...args) as unknown,
  emailReceiptAction: vi.fn(),
}));

const { PosPayment } = await import('./pos-payment');
const { usePosCart } = await import('@/stores/pos-cart-store');

/** Invented methods — a gym that renamed one built-in and added two of its own. */
function method(
  over: Partial<GymPaymentMethod> & Pick<GymPaymentMethod, 'id' | 'name' | 'kind'>,
): GymPaymentMethod {
  return {
    description: null,
    active: true,
    sortOrder: 0,
    isSystem: false,
    virtual: false,
    used: false,
    ...over,
  };
}

const METHODS: GymPaymentMethod[] = [
  method({ id: 'pm_card', name: 'Front terminal', kind: 'card', description: 'Bank terminal' }),
  // An unrenamed built-in: no stored text, labelled from the console's catalogue.
  method({ id: 'pm_cash', name: null, kind: 'cash', isSystem: true }),
  method({ id: 'pm_gift', name: 'Gift card', kind: 'card', description: 'Paper voucher' }),
  method({ id: 'pm_balance', name: 'Club balance', kind: 'member_account' }),
];

/** A walk-in sale: no member attached. */
function renderPayment() {
  return render(
    <NextIntlClientProvider locale="en" messages={messages}>
      <PosPayment
        member={null}
        methods={METHODS}
        receipt={{ emailEnabled: false, printEnabled: false }}
        onClose={() => undefined}
        onCompleted={() => undefined}
      />
    </NextIntlClientProvider>,
  );
}

describe('PosPayment', () => {
  beforeEach(() => {
    usePosCart.getState().clear();
    usePosCart.getState().addItem({
      productId: 'prod_test',
      name: 'Water',
      unitPrice: 250,
      currency: 'GEL',
    });
    recordPosSaleAction.mockResolvedValue({
      ok: true,
      data: { orderId: 'order_test', paymentId: 'pay_test' },
    });
  });
  afterEach(() => vi.clearAllMocks());

  it("renders the gym's own methods as tiles, in its order, with their second lines", () => {
    renderPayment();
    const tiles = screen.getAllByRole('button', { pressed: false }).map((tile) => tile.textContent);
    expect(tiles).toEqual([
      'Front terminalBank terminal',
      `${messages.admin.pos.payment.methods.cash}${messages.admin.pos.payment.methods.cashHint}`,
      'Gift cardPaper voucher',
      'Club balance',
    ]);
  });

  it('keeps a member-account method unavailable for a walk-in', () => {
    renderPayment();
    expect(screen.getByRole('button', { name: 'Club balance' })).toBeDisabled();
  });

  it('records the picked method by id, with its kind and its name', async () => {
    const user = userEvent.setup();
    renderPayment();

    await user.click(screen.getByRole('button', { name: /Gift card/ }));
    await user.click(screen.getByRole('button', { name: 'Complete sale' }));

    await waitFor(() => expect(recordPosSaleAction).toHaveBeenCalledTimes(1));
    const input = recordPosSaleAction.mock.calls[0]![0] as {
      gymPaymentMethodId?: string;
      receipt: { paymentMethod: string; paymentMethodLabel?: string };
    };
    expect(input.gymPaymentMethodId).toBe('pm_gift');
    expect(input.receipt.paymentMethod).toBe('card');
    expect(input.receipt.paymentMethodLabel).toBe('Gift card');
  });

  it('sends no label for an unrenamed built-in, so the receipt translates it', async () => {
    const user = userEvent.setup();
    renderPayment();

    await user.click(
      screen.getByRole('button', { name: new RegExp(messages.admin.pos.payment.methods.cash) }),
    );
    await user.type(screen.getByLabelText(messages.admin.pos.payment.cashReceived), '5');
    await user.click(screen.getByRole('button', { name: 'Complete sale' }));

    await waitFor(() => expect(recordPosSaleAction).toHaveBeenCalledTimes(1));
    const input = recordPosSaleAction.mock.calls[0]![0] as {
      gymPaymentMethodId?: string;
      receipt: { paymentMethod: string; paymentMethodLabel?: string };
    };
    expect(input.gymPaymentMethodId).toBe('pm_cash');
    expect(input.receipt.paymentMethod).toBe('cash');
    expect(input.receipt.paymentMethodLabel).toBeUndefined();
  });
});
