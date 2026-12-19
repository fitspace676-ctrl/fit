import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import en from '@fit/i18n/locales/en.json';
import type { MemberMessageRow } from '@fit/types';
import { ToastProvider } from '@/components/ui';

vi.mock('@/components/gym-timezone', () => ({ useGymTimeZone: () => 'Asia/Tbilisi' }));
vi.mock('../actions', () => ({ fetchMemberMessagesAction: vi.fn(), sendMemberSmsAction: vi.fn() }));

import { fetchMemberMessagesAction, sendMemberSmsAction } from '../actions';
import { SmsMemberDrawer } from './sms-member-drawer';

const copy = en.admin.members.sms;
const load = vi.mocked(fetchMemberMessagesAction);
const sendSms = vi.mocked(sendMemberSmsAction);

const sms = (id: string, body: string | null): MemberMessageRow => ({
  id,
  channel: 'SMS',
  kind: 'DIRECT',
  status: 'SENT',
  recipient: '555000000',
  subject: null,
  body,
  createdAt: '2026-12-18T10:00:00.000Z',
});
const page = (data: MemberMessageRow[]) =>
  ({ ok: true, data: { data, total: data.length, page: 1, limit: 20 } }) as const;

function open(over: { memberPhone?: string | null; canReadMessages?: boolean } = {}) {
  render(
    <NextIntlClientProvider locale="en" messages={en}>
      <ToastProvider>
        <SmsMemberDrawer
          memberId="gm-1"
          memberName="Ana"
          memberPhone="+995 555 00 00 00"
          canReadMessages
          {...over}
        />
      </ToastProvider>
    </NextIntlClientProvider>,
  );
  fireEvent.click(screen.getByRole('button', { name: copy.button }));
}
const box = () => screen.getByRole<HTMLTextAreaElement>('textbox');
const write = (value: string) => fireEvent.change(box(), { target: { value } });

describe('texting a member', () => {
  beforeEach(() => {
    load.mockReset();
    sendSms.mockReset();
    load.mockResolvedValue(page([]));
  });

  it('shows earlier texts oldest first, and the new one after sending', async () => {
    load.mockResolvedValueOnce(page([sms('2', 'second'), sms('1', 'first')]));
    sendSms.mockResolvedValue({ ok: true, data: undefined });
    open();
    const thread = await screen.findByRole('list', { name: copy.historyLabel });
    expect(thread.textContent?.indexOf('first')).toBeLessThan(
      thread.textContent?.indexOf('second') ?? -1,
    );
    load.mockResolvedValueOnce(page([sms('3', 'third')]));
    write('  third ');
    fireEvent.click(screen.getByRole('button', { name: copy.send }));
    expect(await screen.findByText('third')).toBeTruthy();
    expect(sendSms).toHaveBeenCalledWith('gm-1', { body: 'third' });
    await waitFor(() => expect(box().value).toBe(''));
  });

  it('keeps the text when it did not go out', async () => {
    sendSms.mockResolvedValue({ ok: false, error: copy.notConfigured });
    open();
    write('Hello');
    fireEvent.click(screen.getByRole('button', { name: copy.send }));
    expect(await screen.findByText(copy.notConfigured)).toBeTruthy();
    expect(box().value).toBe('Hello');
  });

  it('offers no box without a phone number', () => {
    open({ memberPhone: null });
    expect(screen.getByText(copy.noPhone)).toBeTruthy();
    expect(screen.queryByRole('textbox')).toBeNull();
  });

  it('does not ask for a history the viewer may not read', () => {
    open({ canReadMessages: false });
    expect(box()).toBeTruthy();
    expect(load).not.toHaveBeenCalled();
  });
});
