import { NextIntlClientProvider } from 'next-intl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { OwnClient } from '@fit/types';
import en from '@fit/i18n/locales/en.json';
import { listOwnClientsAction, searchMembersForSlotAction } from './pt-session-actions';
import { SlotBookMember } from './slot-book-member';

vi.mock('./pt-session-actions', () => ({
  listOwnClientsAction: vi.fn(),
  searchMembersForSlotAction: vi.fn(),
}));

const clients: OwnClient[] = [
  {
    memberId: 'holder',
    name: 'Ana Holder',
    packs: [
      {
        id: 'pack-1',
        serviceId: 'svc-1',
        name: '5 sessions',
        totalCredits: 5,
        remainingCredits: 4,
        freeCredits: 4,
        expiresAt: null,
      },
    ],
  },
  { memberId: 'client', name: 'Gio Client', packs: [] },
];

function show({ packOnly, own }: { packOnly: boolean; own: boolean }) {
  const onBook = vi.fn();
  render(
    <NextIntlClientProvider locale="en" messages={en} timeZone="UTC">
      <SlotBookMember
        slot={{ serviceId: 'svc-1', startsAt: '2027-01-11T10:00:00.000Z', packOnly }}
        own={own}
        onBook={onBook}
        bookingMemberId={null}
        busy={false}
      />
    </NextIntlClientProvider>,
  );
  return onBook;
}

beforeEach(() => {
  vi.mocked(listOwnClientsAction).mockResolvedValue({ ok: true, data: clients });
  vi.mocked(searchMembersForSlotAction).mockResolvedValue({
    ok: true,
    data: [
      { id: 'client', name: 'Gio Client', email: 'gio@example.com' },
      { id: 'other', name: 'Gio Other', email: 'other@example.com' },
    ],
  });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('SlotBookMember', () => {
  it("lists a coach's pack holders with what is left, and nobody without a pack", async () => {
    const onBook = show({ packOnly: true, own: true });

    fireEvent.click(await screen.findByRole('button', { name: /Ana Holder/ }));
    expect(onBook).toHaveBeenCalledWith('holder');
    expect(screen.getByText(/5 sessions · .*4/)).toBeTruthy();
    expect(screen.queryByText('Gio Client')).toBeNull();
  });

  it('lists every own client on a single session, and searches the rest without repeating them', async () => {
    show({ packOnly: false, own: true });
    await screen.findByText('Gio Client');
    expect(screen.getByText('Ana Holder')).toBeTruthy();

    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'gio' } });
    await screen.findByText('Gio Other');
    expect(screen.getAllByText('Gio Client')).toHaveLength(1);
    expect(screen.queryByText('Ana Holder')).toBeNull();
  });

  it('leaves the desk with the search alone', async () => {
    show({ packOnly: true, own: false });
    expect(listOwnClientsAction).not.toHaveBeenCalled();

    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'gio' } });
    expect(await screen.findByText('Gio Other')).toBeTruthy();
  });
});
