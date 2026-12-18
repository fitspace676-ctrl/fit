import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import en from '@fit/i18n/locales/en.json';
import type { MemberMessageRow } from '@fit/types';

vi.mock('@/components/gym-timezone', () => ({ useGymTimeZone: () => 'Asia/Tbilisi' }));
vi.mock('../actions', () => ({ fetchMemberMessagesAction: vi.fn() }));

import { fetchMemberMessagesAction } from '../actions';
import { MessagesPanel } from './messages-panel';

const load = vi.mocked(fetchMemberMessagesAction);

function row(over: Partial<MemberMessageRow> = {}): MemberMessageRow {
  return {
    id: 'm1',
    channel: 'SMS',
    kind: 'AUTOMATION',
    status: 'SENT',
    recipient: '555000000',
    subject: null,
    body: 'Your plan ends soon',
    createdAt: '2026-12-18T10:00:00.000Z',
    ...over,
  };
}
const answer = (data: MemberMessageRow[], total = data.length, page = 1) =>
  ({ ok: true, data: { data, total, page, limit: 20 } }) as const;

const show = () =>
  render(
    <NextIntlClientProvider locale="en" messages={en}>
      <MessagesPanel memberId="gm-1" />
    </NextIntlClientProvider>,
  );

describe('a member’s message history', () => {
  // Braces: a returned mock would be run by vitest as the test's cleanup.
  beforeEach(() => {
    load.mockReset();
  });

  it('says when a message failed and why a code is not shown', async () => {
    load.mockResolvedValue(
      answer([row({ status: 'FAILED' }), row({ id: 'm2', kind: 'ACCOUNT', body: null })]),
    );
    show();
    expect(await screen.findByText('Your plan ends soon')).toBeTruthy();
    expect(screen.getAllByText('Not sent')).toHaveLength(1);
    expect(screen.getByText(en.admin.members.messages.hidden)).toBeTruthy();
  });

  it('asks for the next page, and starts from the first again when the filter changes', async () => {
    load.mockResolvedValue(answer([row()], 45));
    show();
    fireEvent.click(await screen.findByRole('button', { name: en.admin.listPager.next }));
    expect(load).toHaveBeenLastCalledWith('gm-1', { page: 2, limit: 20 });
    fireEvent.click(await screen.findByRole('radio', { name: 'Email' }));
    expect(load).toHaveBeenLastCalledWith('gm-1', { page: 1, limit: 20, channel: 'EMAIL' });
  });

  it('tells an empty history from a filter that matches nothing', async () => {
    load.mockResolvedValue(answer([]));
    show();
    expect(await screen.findByText(en.admin.members.messages.empty)).toBeTruthy();
    fireEvent.click(screen.getByRole('radio', { name: 'Push' }));
    expect(await screen.findByText(en.admin.members.messages.noMatch)).toBeTruthy();
  });

  it('shows the error instead of an empty history when loading fails', async () => {
    load.mockRejectedValue(new Error('offline'));
    show();
    expect((await screen.findByRole('alert')).textContent).toBe(
      en.admin.members.messages.loadFailed,
    );
  });
});
