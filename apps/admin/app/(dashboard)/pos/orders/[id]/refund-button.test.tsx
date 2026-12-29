import { beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { en } from '@fit/i18n';
import { ToastProvider } from '@/components/ui';
import { refundOrderAction } from './actions';
import { RefundButton, parseAmount } from './refund-button';

const refresh = vi.hoisted(() => vi.fn());
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));
vi.mock('./actions', () => ({ refundOrderAction: vi.fn() }));
const t = en.admin.posOrders.detail.refundForm;

function show(props: Partial<Parameters<typeof RefundButton>[0]> = {}) {
  render(
    <NextIntlClientProvider locale="en" messages={en} timeZone="UTC">
      <ToastProvider>
        <RefundButton
          orderId="o1"
          refundable={2500}
          currency="GEL"
          toCard
          hasProducts={false}
          forMember
          {...props}
        />
      </ToastProvider>
    </NextIntlClientProvider>,
  );
  fireEvent.click(screen.getByRole('button', { name: t.button, hidden: true }));
}
const type = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const submit = () =>
  fireEvent.submit(screen.getByLabelText(t.amount).closest('form') as HTMLFormElement);

beforeEach(() => {
  cleanup();
  vi.resetAllMocks();
});

it('reads money typed with a point or a comma, and nothing looser', () => {
  expect(['25', '12.5', '12,05', ' 0.01 '].map(parseAmount)).toEqual([2500, 1250, 1205, 1]);
  expect(['', '-1', '1.005', '1e3', '1 000'].map(parseAmount)).toEqual(Array(5).fill(null));
});

it('starts from the full sum and needs a reason and a possible amount', () => {
  show();
  expect(screen.getByLabelText(t.amount)).toHaveValue('25.00');
  expect(screen.getByText(t.toCard)).toBeInTheDocument();
  type(t.amount, '25.01');
  submit();
  expect(screen.getAllByRole('alert')).toHaveLength(2);
  expect(refundOrderAction).not.toHaveBeenCalled();
});

it('sends a partial refund once and refreshes the sale', async () => {
  vi.mocked(refundOrderAction).mockResolvedValue({ ok: true });
  show();
  type(t.amount, '10,50');
  type(t.reason, ' Paid twice ');
  submit();
  await waitFor(() => expect(refresh).toHaveBeenCalled());
  expect(refundOrderAction).toHaveBeenCalledExactlyOnceWith('o1', {
    amount: 1050,
    reason: 'Paid twice',
    restockItems: false,
  });
});

it('does not let a refund with an unknown outcome be sent again', async () => {
  vi.mocked(refundOrderAction).mockResolvedValue({ ok: false, error: 'unexpected' });
  show();
  type(t.reason, 'Mistake');
  submit();
  expect(await screen.findByText(t.errors.unexpected)).toBeInTheDocument();
  submit();
  expect(refundOrderAction).toHaveBeenCalledTimes(1);
});

it('closes and says so when the bank has yet to confirm', async () => {
  vi.mocked(refundOrderAction).mockResolvedValue({ ok: false, error: 'pending' });
  show();
  type(t.reason, 'Mistake');
  submit();
  expect(await screen.findByText(t.errors.pending)).toBeInTheDocument();
  await waitFor(() => expect(refresh).toHaveBeenCalled());
});

it('says a cash refund is only recorded, and restocks products when asked', async () => {
  vi.mocked(refundOrderAction).mockResolvedValue({ ok: true });
  show({ toCard: false, hasProducts: true });
  expect(screen.getByText(t.byHand)).toBeInTheDocument();
  type(t.reason, 'Returned');
  submit();
  await waitFor(() => expect(refundOrderAction).toHaveBeenCalled());
  expect(vi.mocked(refundOrderAction).mock.calls[0]![1].restockItems).toBe(true);
});
