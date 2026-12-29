import { beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { en } from '@fit/i18n';
import type { GymIntegration } from '@fit/types';
import { ToastProvider } from '@/components/ui';
import { changeBog } from './actions';
import { BogCard } from './bog-card';

vi.mock('./actions', () => ({ changeBog: vi.fn() }));
const disconnected: GymIntegration = {
  provider: 'bog',
  connected: false,
  enabled: false,
  merchantId: null,
  secretHint: null,
  verifiedAt: null,
  lastError: null,
  testMode: false,
};
const connected = { ...disconnected, connected: true, merchantId: '10000', secretHint: 'et' };
const t = en.admin.integrations;
function show(initial: GymIntegration) {
  render(
    <NextIntlClientProvider locale="en" messages={en} timeZone="UTC">
      <ToastProvider>
        <BogCard initial={initial} />
      </ToastProvider>
    </NextIntlClientProvider>,
  );
}
beforeEach(() => {
  cleanup();
  vi.resetAllMocks();
});

it('connects with the bank’s pair and forgets the secret', async () => {
  vi.mocked(changeBog).mockResolvedValue({ ok: true, data: connected });
  show(disconnected);
  fireEvent.click(screen.getByRole('button', { name: t.connect }));
  expect(screen.getAllByRole('alert')).toHaveLength(2);
  expect(changeBog).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText(t.bog.clientId), { target: { value: '10000' } });
  fireEvent.change(screen.getByLabelText(t.bog.clientSecret), { target: { value: 'secret' } });
  fireEvent.click(screen.getByRole('button', { name: t.connect }));
  await waitFor(() => expect(screen.getByText('••••et')).toBeInTheDocument());
  expect(changeBog).toHaveBeenCalledWith({
    kind: 'connect',
    clientId: '10000',
    clientSecret: 'secret',
  });
  expect(screen.queryByLabelText(t.bog.clientSecret)).toBeNull();
});

it('switches on, and explains a refused pair in the bank’s terms', async () => {
  vi.mocked(changeBog)
    .mockResolvedValueOnce({ ok: true, data: { ...connected, enabled: true } })
    .mockResolvedValueOnce({ ok: false, error: 'bad_key', data: connected });
  show(connected);
  fireEvent.click(screen.getByRole('switch', { name: t.enable }));
  await screen.findByText(t.bog.onConsequence);
  expect(changeBog).toHaveBeenCalledWith({ kind: 'enable', enabled: true });
  fireEvent.click(screen.getByRole('button', { name: t.test }));
  expect(await screen.findByText(t.bog.badKey)).toBeInTheDocument();
});
