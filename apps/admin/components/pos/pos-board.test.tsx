import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { en } from '@fit/i18n';
import type { GymPaymentMethod } from '@fit/types';
import type { PosMemberRow } from '@/app/(dashboard)/pos/actions';

const none = () => Promise.resolve({ ok: true, data: [] });
const recordPosSaleAction = vi.fn();
vi.mock('@/app/(dashboard)/pos/actions', () => ({
  recordPosSaleAction: (...args: unknown[]): unknown => recordPosSaleAction(...args) as unknown,
  emailReceiptAction: vi.fn(),
  fetchPosRenewalAction: vi.fn(),
  fetchPosLocationsAction: none,
  fetchPosMembershipsAction: none,
  fetchPosServicesAction: none,
  fetchPosPacksAction: none,
  fetchPosCategoriesAction: none,
  lookupPosMembersAction: none,
  searchPosProductsAction: () => Promise.resolve({ ok: true, data: { rows: [], pageCount: 1 } }),
  fetchPosMembersAction: () => Promise.resolve({ ok: true, data: { rows: [], pageCount: 1 } }),
}));
vi.mock('@/components/active-location', () => ({
  useActiveLocation: () => ({ locationId: null }),
}));

const { PosBoard } = await import('./pos-board');
const { usePosCart } = await import('@/stores/pos-cart-store');

const card: GymPaymentMethod = {
  id: 'pm_card',
  name: 'Terminal',
  kind: 'card',
  description: null,
  active: true,
  sortOrder: 0,
  isSystem: false,
  virtual: false,
  used: false,
};
const member = {
  id: 'gm_1',
  name: 'Nino Example',
  email: 'nino@example.com',
  phone: null,
} as PosMemberRow;

/** Attach the member, put a pack in the cart and take the payment. */
async function sellPack() {
  render(
    <NextIntlClientProvider locale="en" messages={en}>
      <PosBoard
        intakeConfig={null}
        paymentMethods={[card]}
        receipt={{ emailEnabled: false, printEnabled: false }}
        initialMember={member}
      />
    </NextIntlClientProvider>,
  );
  expect(screen.getByText('Nino Example')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: /charge/i }));
  fireEvent.click(screen.getByRole('button', { name: /terminal/i }));
  fireEvent.click(screen.getByRole('button', { name: en.admin.pos.payment.complete }));
  await screen.findByText(en.admin.pos.payment.success.title);
}

describe('PosBoard after a sale', () => {
  beforeEach(() => {
    usePosCart.getState().clear();
    usePosCart.getState().addItem({
      productId: 'pack_1',
      packId: 'pack_1',
      name: '10 sessions',
      unitPrice: 40000,
      currency: 'GEL',
    });
    recordPosSaleAction.mockResolvedValue({ ok: true, data: { orderId: 'o', paymentId: 'p' } });
  });
  afterEach(() => vi.clearAllMocks());

  it('empties the cart and the member while the confirmation still shows the sale', async () => {
    await sellPack();
    expect(screen.getByRole('dialog').textContent).toContain('Nino Example');
    expect(screen.getByRole('dialog').textContent).toContain('400');
    expect(usePosCart.getState().items).toEqual([]);
    expect(usePosCart.getState().memberId).toBeUndefined();
  });

  it.each([
    ['Escape', () => fireEvent.keyDown(window, { key: 'Escape' })],
    ['a click outside', () => fireEvent.click(screen.getByRole('dialog').parentElement!)],
  ])('leaves nothing behind when the confirmation is closed with %s', async (_, close) => {
    await sellPack();
    close();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.queryByText('Nino Example')).toBeNull();
    expect(screen.queryByText('10 sessions')).toBeNull();
  });

  it('keeps the cart and the member when the sale is refused', async () => {
    recordPosSaleAction.mockResolvedValue({ ok: false, error: 'Refused' });
    await sellPack().catch(() => undefined);
    expect(usePosCart.getState().items).toHaveLength(1);
    expect(usePosCart.getState().memberId).toBe('gm_1');
  });
});
