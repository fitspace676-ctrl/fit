import { beforeEach, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { en } from '@fit/i18n';
import type { ZktecoMemberCard } from '@fit/types';
import { AccessCard } from './access-card';
import { getZktecoMemberCard, setZktecoMemberCard } from '../../integrations/zkteco-actions';
vi.mock('../../integrations/zkteco-actions', () => ({
  getZktecoMemberCard: vi.fn(),
  setZktecoMemberCard: vi.fn(),
}));
const t = en.admin.integrations.zkteco;
const card: ZktecoMemberCard = {
  gymMemberId: 'member-id',
  cardNumber: '001234',
  pin: '20042',
  turnstile: 'synced',
  syncedAt: '2026-10-01T10:00:00Z',
  lastError: null,
};
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(getZktecoMemberCard).mockResolvedValue({ ok: true, data: card });
});
async function show(canWrite = true) {
  render(
    <NextIntlClientProvider locale="en" messages={en}>
      <AccessCard memberId="member-id" canWrite={canWrite} />
    </NextIntlClientProvider>,
  );
  await waitFor(() => expect(screen.queryByText(t.cardLoading)).not.toBeInTheDocument());
}
it('shows the saved number and turnstile status', async () => {
  await show();
  expect(screen.getByText('001234')).toBeInTheDocument();
  expect(screen.getByText(t.cardStatus.synced)).toBeInTheDocument();
  expect(screen.getByRole('button', { name: t.saveCard })).toBeDisabled();
});
it('shows no card when none is saved', async () => {
  vi.mocked(getZktecoMemberCard).mockResolvedValue({
    ok: true,
    data: { ...card, cardNumber: null, turnstile: 'not_sent' },
  });
  await show();
  expect(screen.getByText(t.noCard)).toBeInTheDocument();
});
it('refreshes the number and status from the save response', async () => {
  vi.mocked(setZktecoMemberCard).mockResolvedValue({
    ok: true,
    data: { ...card, cardNumber: '987654', turnstile: 'pending' },
  });
  await show();
  fireEvent.change(screen.getByLabelText(t.cardNumber), { target: { value: '987654' } });
  fireEvent.click(screen.getByRole('button', { name: t.saveCard }));
  await screen.findByText('987654');
  expect(screen.queryByText('001234')).not.toBeInTheDocument();
  expect(screen.getByText(t.cardStatus.pending)).toBeInTheDocument();
  expect(setZktecoMemberCard).toHaveBeenCalledWith('member-id', '987654');
});
it('requires confirmation to clear and allows cancellation', async () => {
  vi.mocked(setZktecoMemberCard).mockResolvedValue({
    ok: true,
    data: { ...card, cardNumber: null, turnstile: 'not_sent' },
  });
  await show();
  fireEvent.click(screen.getByRole('button', { name: t.clearCard }));
  const dialog = await screen.findByRole('dialog');
  expect(setZktecoMemberCard).not.toHaveBeenCalled();
  fireEvent.click(within(dialog).getByRole('button', { name: t.cancel }));
  expect(setZktecoMemberCard).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: t.clearCard }));
  fireEvent.click(
    within(await screen.findByRole('dialog')).getByRole('button', { name: t.clearCard }),
  );
  await screen.findByText(t.noCard);
  expect(setZktecoMemberCard).toHaveBeenCalledWith('member-id', null);
});
it.each(['4294967296', '12345678901', 'abc'])('rejects invalid card %s', async (value) => {
  await show();
  fireEvent.change(screen.getByLabelText(t.cardNumber), { target: { value } });
  fireEvent.click(screen.getByRole('button', { name: t.saveCard }));
  expect(await screen.findByRole('alert')).toHaveTextContent(t.errors.invalidCard);
  expect(setZktecoMemberCard).not.toHaveBeenCalled();
});
it('explains duplicate card conflicts and preserves the current number', async () => {
  vi.mocked(setZktecoMemberCard).mockResolvedValue({ ok: false, error: 'cardInUse' });
  await show();
  fireEvent.change(screen.getByLabelText(t.cardNumber), { target: { value: '123' } });
  fireEvent.click(screen.getByRole('button', { name: t.saveCard }));
  expect(await screen.findByRole('alert')).toHaveTextContent(t.errors.cardInUse);
  expect(screen.getByText('001234')).toBeInTheDocument();
});
it('maps a failed sync error to the existing translation', async () => {
  vi.mocked(getZktecoMemberCard).mockResolvedValue({
    ok: true,
    data: { ...card, turnstile: 'failed', lastError: 'timeout' },
  });
  await show();
  expect(screen.getByText(`${t.cardStatus.failed}: ${t.errors.timeout}`)).toBeInTheDocument();
});
it('keeps read-only staff access free of write controls', async () => {
  await show(false);
  expect(screen.getByText('001234')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: t.saveCard })).not.toBeInTheDocument();
});
it('does not present a failed read as an empty card', async () => {
  vi.mocked(getZktecoMemberCard).mockResolvedValue({ ok: false, error: 'unreachable' });
  await show();
  expect(screen.getByRole('alert')).toHaveTextContent(t.errors.unreachable);
  expect(screen.queryByText(t.noCard)).not.toBeInTheDocument();
});
