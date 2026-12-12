import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { en } from '@fit/i18n';
import { ToastProvider } from '@/components/ui';
import { MemberActions } from './member-actions';
import { resetMemberPasswordAction } from '../actions';

vi.mock('../actions', () => ({
  resetMemberPasswordAction: vi.fn(),
  setMemberActiveAction: vi.fn(),
  setMemberTrashedAction: vi.fn(),
}));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }),
}));

const copy = en.admin.members.resetPassword;

function show(canResetPassword: boolean) {
  render(
    <NextIntlClientProvider locale="en" messages={en}>
      <ToastProvider>
        <MemberActions
          memberId="gm-1"
          status="ACTIVE"
          deletedAt={null}
          canResetPassword={canResetPassword}
        />
      </ToastProvider>
    </NextIntlClientProvider>,
  );
}

describe('reset password to personal id', () => {
  beforeEach(() => vi.resetAllMocks());

  it('is not offered where the gym does not sign members in with the personal id', () => {
    show(false);
    expect(screen.queryByRole('button', { name: copy.button })).not.toBeInTheDocument();
  });

  it('asks first, then resets and confirms', async () => {
    vi.mocked(resetMemberPasswordAction).mockResolvedValue({ ok: true, data: null });
    show(true);
    fireEvent.click(screen.getByRole('button', { name: copy.button }));
    expect(resetMemberPasswordAction).not.toHaveBeenCalled();
    expect(screen.getByText(copy.confirmMessage)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: copy.confirm }));
    await waitFor(() => expect(resetMemberPasswordAction).toHaveBeenCalledWith('gm-1'));
    expect(await screen.findByText(copy.toast)).toBeInTheDocument();
  });

  it('shows why when the member cannot sign in that way', async () => {
    vi.mocked(resetMemberPasswordAction).mockResolvedValue({
      ok: false,
      error: copy.errors.noPhone,
    });
    show(true);
    fireEvent.click(screen.getByRole('button', { name: copy.button }));
    fireEvent.click(screen.getByRole('button', { name: copy.confirm }));
    expect(await screen.findByRole('alert')).toHaveTextContent(copy.errors.noPhone);
  });
});
