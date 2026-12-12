import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { en } from '@fit/i18n';
import { gymSettingsStoredSchema, type GymSettings } from '@fit/types';
import { ToastProvider } from '@/components/ui';
import { SettingsForm } from './settings-form';
import { updateGymSettingsAction } from './actions';

vi.mock('./actions', () => ({
  updateGymSettingsAction: vi.fn(),
  finalizeGymLogoAction: vi.fn(),
  renameLocationAction: vi.fn(),
  requestLogoUploadAction: vi.fn(),
}));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/settings',
  useSearchParams: () => new URLSearchParams(),
}));

const copy = en.admin.settings.memberLogin;

function renderForm(personalIdPassword?: boolean) {
  const stored = gymSettingsStoredSchema.parse(
    personalIdPassword === undefined ? {} : { memberLogin: { personalIdPassword } },
  );
  const initial: GymSettings = { ...stored, brand: { ...stored.brand, name: 'Synergy' } };
  vi.mocked(updateGymSettingsAction).mockResolvedValue({ ok: true, data: initial });
  render(
    <NextIntlClientProvider locale="en" messages={en}>
      <ToastProvider>
        <SettingsForm initial={initial} />
      </ToastProvider>
    </NextIntlClientProvider>,
  );
  fireEvent.click(
    screen.getByRole('button', { name: new RegExp(en.admin.settings.sections.membership) }),
  );
}

const toggle = () => screen.getByRole('switch', { name: new RegExp(copy.personalIdPasswordLabel) });

beforeEach(() => vi.mocked(updateGymSettingsAction).mockReset());

describe('Settings > Membership > member sign-in', () => {
  it('is off for a gym that never chose', () => {
    renderForm();
    expect(screen.getByText(copy.title)).toBeInTheDocument();
    expect(toggle()).not.toBeChecked();
  });

  it('saves the personal-id first password when switched on', async () => {
    renderForm(false);
    fireEvent.click(toggle());
    fireEvent.click(screen.getByRole('button', { name: en.admin.settings.saveBar.save }));
    await waitFor(() => expect(updateGymSettingsAction).toHaveBeenCalledTimes(1));
    expect(vi.mocked(updateGymSettingsAction).mock.calls[0]![0]).toMatchObject({
      memberLogin: { personalIdPassword: true },
    });
  });

  it('can be switched back off', async () => {
    renderForm(true);
    expect(toggle()).toBeChecked();
    fireEvent.click(toggle());
    fireEvent.click(screen.getByRole('button', { name: en.admin.settings.saveBar.save }));
    await waitFor(() => expect(updateGymSettingsAction).toHaveBeenCalledTimes(1));
    expect(vi.mocked(updateGymSettingsAction).mock.calls[0]![0]).toMatchObject({
      memberLogin: { personalIdPassword: false },
    });
  });
});
