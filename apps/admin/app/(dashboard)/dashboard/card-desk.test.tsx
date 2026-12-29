import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { en } from '@fit/i18n';
import type { CardScanResponse } from '@fit/types';
import { CardDesk } from './card-desk';
import { scanCardAction, searchCheckInMembersAction } from './reception-actions';

vi.mock('./reception-actions', () => ({
  scanCardAction: vi.fn(),
  searchCheckInMembersAction: vi.fn(),
}));
const refresh = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));

const copy = en.admin.dashboard.cardDesk;

function response(overrides: Partial<CardScanResponse> = {}): CardScanResponse {
  return {
    result: 'ENTERED',
    member: {
      id: 'gm-1',
      name: 'Ada Lovelace',
      photoUrl: 'https://media.example/ada.jpg',
      status: 'ACTIVE',
      planName: 'Unlimited',
      startsAt: null,
      endsAt: '2099-01-01T00:00:00.000Z',
    },
    checkedInAt: '2026-07-04T10:00:00.000Z',
    checkedOutAt: null,
    ...overrides,
  };
}

/** What a USB reader does: the digits as key presses, usually then Enter. */
function tap(card: string, enter = true): void {
  const target = document.activeElement ?? document.body;
  for (const key of card) fireEvent.keyDown(target, { key });
  if (enter) fireEvent.keyDown(target, { key: 'Enter' });
}

function open(button: string): void {
  render(
    <NextIntlClientProvider locale="en" messages={en} timeZone="Asia/Tbilisi">
      <CardDesk locationId="loc-1" />
    </NextIntlClientProvider>,
  );
  fireEvent.click(screen.getByRole('button', { name: button }));
}

beforeEach(() => {
  refresh.mockReset();
  vi.mocked(scanCardAction).mockReset().mockResolvedValue({ ok: true, data: response() });
});
afterEach(() => vi.useRealTimers());

describe('CardDesk', () => {
  it('records an entry and shows whose card it is', async () => {
    open(copy.in);
    expect(screen.getByText(copy.waiting)).toBeInTheDocument();
    tap('0007654321');

    expect(await screen.findByText('Ada Lovelace')).toBeInTheDocument();
    expect(screen.getByText(copy.result.ENTERED)).toBeInTheDocument();
    expect(screen.getByText(copy.status.ACTIVE)).toBeInTheDocument();
    expect(screen.getByText('Unlimited')).toBeInTheDocument();
    expect(scanCardAction).toHaveBeenCalledWith({
      cardNumber: '0007654321',
      direction: 'IN',
      locationId: 'loc-1',
      confirm: false,
    });
    expect(refresh).toHaveBeenCalled();
  });

  it('records an exit from the exit button', async () => {
    vi.mocked(scanCardAction).mockResolvedValue({
      ok: true,
      data: response({ result: 'LEFT', checkedOutAt: '2026-07-04T11:00:00.000Z' }),
    });
    open(copy.out);
    tap('7654321');

    expect(await screen.findByText(copy.result.LEFT)).toBeInTheDocument();
    expect(vi.mocked(scanCardAction).mock.calls[0]![0]).toMatchObject({ direction: 'OUT' });
  });

  it('takes the next card without another press, and one card left on the reader once', async () => {
    open(copy.in);
    tap('7654321');
    await screen.findByText('Ada Lovelace');
    tap('7654321');
    expect(scanCardAction).toHaveBeenCalledTimes(1);
    tap('1234567');
    await waitFor(() => expect(scanCardAction).toHaveBeenCalledTimes(2));
  });

  it('lets staff admit a member without an active membership', async () => {
    const held = response({ result: 'NOT_ACTIVE', checkedInAt: null });
    held.member.status = 'EXPIRED';
    vi.mocked(scanCardAction).mockResolvedValueOnce({ ok: true, data: held });
    open(copy.in);
    tap('7654321');

    expect(await screen.findByText(copy.result.NOT_ACTIVE)).toBeInTheDocument();
    expect(refresh).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: copy.enterAnyway }));
    expect(await screen.findByText(copy.result.ENTERED)).toBeInTheDocument();
    expect(vi.mocked(scanCardAction).mock.calls[1]![0]).toMatchObject({ confirm: true });
  });

  it('accepts a reader that sends no Enter, and one that pastes', async () => {
    vi.useFakeTimers();
    open(copy.in);
    tap('7654321', false);
    expect(scanCardAction).not.toHaveBeenCalled();
    await act(() => vi.advanceTimersByTimeAsync(250));
    expect(scanCardAction).toHaveBeenCalledTimes(1);

    fireEvent.paste(document.body, { clipboardData: { getData: () => '1234567\n' } });
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(vi.mocked(scanCardAction).mock.calls[1]![0]).toMatchObject({ cardNumber: '1234567' });
  });

  it('listens only while the popup is open', () => {
    open(copy.in);
    fireEvent.click(screen.getByRole('button', { name: copy.close }));
    tap('7654321');
    expect(scanCardAction).not.toHaveBeenCalled();
  });

  it.each(['in', 'out'] as const)('records the %s of a member found by name', async (button) => {
    const direction = button === 'in' ? 'IN' : 'OUT';
    const held = response({ result: button === 'in' ? 'NOT_ACTIVE' : 'LEFT' });
    vi.mocked(scanCardAction).mockResolvedValueOnce({ ok: true, data: held });
    vi.mocked(searchCheckInMembersAction).mockResolvedValue({
      ok: true,
      data: [{ id: 'gm-1', name: 'Ada Lovelace', phone: null, email: 'a@b.c', planName: null }],
    });
    open(copy[button]);
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'lovelace ada' } });
    const row = await screen.findByRole('listitem');
    expect(searchCheckInMembersAction).toHaveBeenCalledWith('lovelace ada');
    fireEvent.click(within(row).getByRole('button', { name: copy[button] }));

    expect(await screen.findByText(copy.result[held.result])).toBeInTheDocument();
    const call = { gymMemberId: 'gm-1', direction, locationId: 'loc-1' };
    expect(scanCardAction).toHaveBeenLastCalledWith({ ...call, confirm: false });
    // Cleared for the next member.
    expect(screen.getByRole('searchbox')).toHaveValue('');
    expect(screen.queryByRole('listitem')).toBeNull();
    if (button === 'in') {
      fireEvent.click(screen.getByRole('button', { name: copy.enterAnyway }));
      expect(await screen.findByText(copy.result.ENTERED)).toBeInTheDocument();
      expect(scanCardAction).toHaveBeenLastCalledWith({ ...call, confirm: true });
    }
  });

  it('still reads a card while the search has the focus', async () => {
    open(copy.in);
    screen.getByRole('searchbox').focus();
    tap('7654321');
    expect(await screen.findByText('Ada Lovelace')).toBeInTheDocument();
    expect(vi.mocked(scanCardAction).mock.calls[0]![0]).toMatchObject({ cardNumber: '7654321' });
  });

  it('says so when no member has the card', async () => {
    vi.mocked(scanCardAction).mockResolvedValue({ ok: false, error: 'No member has card 999.' });
    open(copy.in);
    tap('9999999');
    expect(await screen.findByText('No member has card 999.')).toBeInTheDocument();
  });
});
