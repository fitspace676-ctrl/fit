import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { NextIntlClientProvider } from 'next-intl';
import type { GymPaymentMethod } from '@fit/types';
import type { PosMemberRow } from '@/app/(dashboard)/pos/actions';
import messages from '@fit/i18n/locales/en.json';

const recordPosSaleAction = vi.fn();
const fetchPosRenewalAction = vi.fn();
vi.mock('@/app/(dashboard)/pos/actions', () => ({
  recordPosSaleAction: (...args: unknown[]): unknown => recordPosSaleAction(...args) as unknown,
  emailReceiptAction: vi.fn(),
  fetchPosRenewalAction: (...args: unknown[]): unknown => fetchPosRenewalAction(...args) as unknown,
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

/** A walk-in sale unless a member is given. */
function renderPayment(member: PosMemberRow | null = null) {
  return render(
    <NextIntlClientProvider locale="en" messages={messages}>
      <PosPayment
        member={member}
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

  it('shows when a held plan is extended to, and sends the end it was shown', async () => {
    const user = userEvent.setup();
    usePosCart.getState().clear();
    usePosCart.getState().addItem({
      productId: 'plan_test',
      planId: 'plan_test',
      name: 'Monthly',
      unitPrice: 12000,
      currency: 'GEL',
    });
    const from = '2026-12-31T10:00:00.000Z';
    fetchPosRenewalAction.mockResolvedValue({
      ok: true,
      data: {
        renewal: { from, until: '2027-01-31T10:00:00.000Z' },
        heldUntil: from,
        heldCount: 2,
        heldUpcoming: 1,
      },
    });
    renderPayment({ id: 'member_test', name: 'Test Member' } as PosMemberRow);
    const notice = await screen.findByRole('status');
    expect(notice).toHaveTextContent('already holds 1 active, 1 upcoming memberships');
    expect(notice).toHaveTextContent('Dec 31, 2026');
    expect(notice).toHaveTextContent('Jan 31, 2027');
    await user.click(screen.getByRole('button', { name: /Front terminal/ }));
    await user.click(screen.getByRole('button', { name: messages.admin.pos.payment.complete }));
    await waitFor(() =>
      expect(recordPosSaleAction).toHaveBeenCalledWith(
        expect.objectContaining({ planId: 'plan_test', renewFrom: from }),
      ),
    );
  });

  it('sells a held plan to start on a later day as a separate membership', async () => {
    const user = userEvent.setup();
    usePosCart.getState().clear();
    usePosCart.getState().addItem({
      productId: 'plan_test',
      planId: 'plan_test',
      name: 'Monthly',
      unitPrice: 12000,
      currency: 'GEL',
    });
    const at = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();
    const from = at(10);
    const later = at(20).slice(0, 10);
    fetchPosRenewalAction.mockResolvedValue({
      ok: true,
      data: { renewal: { from, until: at(40) }, heldUntil: from },
    });
    renderPayment({ id: 'member_test', name: 'Test Member' } as PosMemberRow);
    // The usual choice first: when the held one ends. A day is asked for only on request.
    const { startChoice, startDate } = messages.admin.pos.payment;
    expect(await screen.findByRole('radio', { name: startChoice.AFTER })).toBeChecked();
    expect(screen.queryByRole('radio', { name: startChoice.NOW })).not.toBeInTheDocument();
    expect(screen.queryByLabelText(startDate)).not.toBeInTheDocument();
    await user.click(screen.getByRole('radio', { name: startChoice.DATE }));
    const field = screen.getByLabelText(startDate);
    await user.click(screen.getByRole('button', { name: /Front terminal/ }));

    // Not before the held one ends.
    fireEvent.change(field, { target: { value: at(3).slice(0, 10) } });
    expect(screen.getByRole('alert')).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: messages.admin.pos.payment.complete }),
    ).toBeDisabled();

    fireEvent.change(field, { target: { value: later } });
    await user.click(screen.getByRole('button', { name: messages.admin.pos.payment.complete }));
    await waitFor(() => expect(recordPosSaleAction).toHaveBeenCalledTimes(1));
    const input = recordPosSaleAction.mock.calls[0]![0] as Record<string, unknown>;
    expect(input).toMatchObject({ planId: 'plan_test', startDate: later });
    expect(input).not.toHaveProperty('renewFrom');
  });

  it('lets another plan follow the held one, or start today alongside it', async () => {
    const user = userEvent.setup();
    const sell = async (choice: 'AFTER' | 'NOW') => {
      usePosCart.getState().clear();
      usePosCart.getState().addItem({
        productId: 'plan_test',
        planId: 'plan_test',
        name: 'Monthly',
        unitPrice: 12000,
        currency: 'GEL',
      });
      fetchPosRenewalAction.mockResolvedValue({ ok: true, data: { renewal: null, heldUntil } });
      const { unmount } = renderPayment({ id: 'member_test', name: 'Test' } as PosMemberRow);
      const { startChoice, complete } = messages.admin.pos.payment;
      await user.click(await screen.findByRole('radio', { name: startChoice[choice] }));
      await user.click(screen.getByRole('button', { name: /Front terminal/ }));
      await user.click(screen.getByRole('button', { name: complete }));
      await waitFor(() => expect(recordPosSaleAction).toHaveBeenCalledTimes(1));
      const input = recordPosSaleAction.mock.calls[0]![0] as { startDate?: string };
      recordPosSaleAction.mockClear();
      unmount();
      return input.startDate;
    };
    const heldUntil = `${new Date(Date.now() + 10 * 86_400_000).toISOString().slice(0, 10)}T10:00:00.000Z`;
    expect(await sell('AFTER')).toBe(heldUntil.slice(0, 10));
    expect(await sell('NOW')).toBeUndefined();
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
  it('completes a sale that comes to 0.00', async () => {
    usePosCart.getState().clear();
    usePosCart.getState().addItem({
      productId: 'prod_free',
      name: 'Guest pass',
      unitPrice: 0,
      currency: 'GEL',
    });
    const user = userEvent.setup();
    renderPayment();

    await user.click(screen.getByRole('button', { name: /Gift card/ }));
    const complete = screen.getByRole('button', { name: 'Complete sale' });
    expect(complete).toBeEnabled();
    await user.click(complete);

    await waitFor(() => expect(recordPosSaleAction).toHaveBeenCalledTimes(1));
    const input = recordPosSaleAction.mock.calls[0]![0] as {
      receipt: { total: number; items: { amount: number }[] };
    };
    expect(input.receipt.total).toBe(0);
    expect(input.receipt.items).toHaveLength(1);
  });

  it('cannot complete with nothing in the cart', () => {
    usePosCart.getState().clear();
    renderPayment();

    expect(screen.getByRole('button', { name: 'Complete sale' })).toBeDisabled();
  });
});
