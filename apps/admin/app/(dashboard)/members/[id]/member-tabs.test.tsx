import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { en } from '@fit/i18n';
import type { MemberCurrentPlan, MemberDetail } from '@fit/types';
import { ThemeProvider } from '@/components/theme/theme-provider';
import { ToastProvider } from '@/components/ui';
import { MemberTabs } from './member-tabs';
import {
  cancelMemberSubscriptionAction,
  extendMemberSubscriptionAction,
  freezeMemberSubscriptionAction,
} from '../actions';

const gymZone = vi.hoisted(() => ({ current: 'America/Los_Angeles' }));
vi.mock('@/components/gym-timezone', () => ({ useGymTimeZone: () => gymZone.current }));

// The panel under test renders no server action, but the module imports them, and
// those pull `next/headers` in through the session helper.
vi.mock('../actions', () => ({
  addMemberNoteAction: vi.fn(),
  freezeMemberSubscriptionAction: vi.fn(),
  unfreezeMemberSubscriptionAction: vi.fn(),
  cancelMemberSubscriptionAction: vi.fn(),
  extendMemberSubscriptionAction: vi.fn(),
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));

/** A member detail payload with every collection empty — only the profile matters here. */
function memberDetail(overrides: Partial<MemberDetail> = {}): MemberDetail {
  return {
    id: 'm-1',
    name: 'Ana Beridze',
    email: 'ana@example.com',
    phone: '555000111',
    status: 'ACTIVE',
    kind: 'MEMBER',
    kindOverride: null,
    planName: null,
    plan: null,
    // The member's home branch, denormalised onto every `MemberRow`. `null` is the
    // state of anyone enrolled before Stage 2 gave members a branch.
    locationName: null,
    lastVisitAt: null,
    nextBillingAt: null,
    billingState: 'none',
    outstanding: null,
    deletedAt: null,
    joinedAt: '2026-06-01T00:00:00.000Z',
    lifetimeValue: 0,
    currency: 'GEL',
    totalVisits: 0,
    currentPlan: null,
    currentPlans: [],
    recentActivity: [],
    attendance8w: [],
    subscriptions: [],
    bookings: [],
    payments: [],
    invoices: [],
    purchases: [],
    accessLog: [],
    dateOfBirth: '1994-03-02T00:00:00.000Z',
    startDate: '2026-07-01T00:00:00.000Z',
    personalId: '01001000000',
    gender: 'FEMALE',
    address: 'Rustaveli 1',
    emergencyContactName: 'Nino',
    emergencyContactPhone: '555000222',
    medicalNotes: null,
    notes: [],
    tasks: [],
    ...overrides,
  };
}

/** Render the tabs with the providers the dashboard layout supplies, on the Profile tab. */
function renderProfileTab(member: MemberDetail) {
  render(
    <NextIntlClientProvider locale="en" messages={en}>
      <ThemeProvider initial="light">
        <ToastProvider>
          <MemberTabs
            member={member}
            canManageMembership={false}
            canSellCredits={false}
            canExtendPacks={false}
            creditPacks={[]}
          />
        </ToastProvider>
      </ThemeProvider>
    </NextIntlClientProvider>,
  );
  fireEvent.click(screen.getByRole('tab', { name: 'Profile' }));
}

/** The value rendered beside a `FieldRow`'s label. */
function fieldValue(label: string): string {
  const labelNode = screen.getByText(label);
  return labelNode.nextElementSibling?.textContent ?? '';
}

describe('member profile — membership start row', () => {
  it('renders the recorded day as a formatted date', () => {
    renderProfileTab(memberDetail());

    const value = fieldValue('Membership start');
    expect(value).not.toBe('-');
    expect(value).toContain('2026');
    // Formatted, not the raw ISO instant the API hands over.
    expect(value).not.toContain('T00:00:00');
  });

  it('renders a dash when the membership predates the field', () => {
    // `null` is the common case, not an error state: every membership created
    // before the gym switched the start-date intake toggle on has none.
    renderProfileTab(memberDetail({ startDate: null }));

    expect(fieldValue('Membership start')).toBe('-');
  });

  it('does not reuse the plan card’s "Start date" label', () => {
    // `detail.startDate` belongs to the current-period start on the Membership
    // tab — a billing anchor, and a different number. Two rows reading the same
    // words would be read as the same fact.
    renderProfileTab(memberDetail());

    expect(screen.queryByText('Start date')).toBeNull();
    expect(screen.getByText('Membership start')).toBeTruthy();
  });

  it('sits with the other recorded facts, between date of birth and national ID', () => {
    renderProfileTab(memberDetail());

    const labels = ['Date of birth', 'Membership start', 'National ID'].map((label) =>
      screen.getByText(label),
    );
    // `compareDocumentPosition` returns FOLLOWING (4) when the argument comes
    // after the node — i.e. the three rows are in this order in the document.
    expect(labels[0]!.compareDocumentPosition(labels[1]!)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(labels[1]!.compareDocumentPosition(labels[2]!)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });
});

describe('member dates — gym instants and recorded calendar days', () => {
  it('keeps birth and membership start days unchanged in a western gym zone', () => {
    renderProfileTab(memberDetail());
    expect(fieldValue('Date of birth')).toBe('Mar 2, 1994');
    expect(fieldValue('Membership start')).toBe('Jul 1, 2026');
  });

  it('renders access instants on the gym clock across the UTC day boundary', () => {
    renderProfileTab(
      memberDetail({
        accessLog: [{ id: 'visit-1', at: '2026-07-01T01:30:00Z', method: 'QR', location: null }],
      }),
    );
    fireEvent.click(screen.getByRole('tab', { name: 'Access Log' }));
    expect(screen.getByText('Jun 30, 06:30 PM')).toBeInTheDocument();
  });
});

const extensionPlan: MemberCurrentPlan = {
  subscriptionId: 'sub-1',
  planId: 'plan-1',
  name: 'Monthly',
  status: 'ACTIVE',
  interval: 'MONTH',
  intervalCount: 1,
  priceAmount: 10000,
  currency: 'GEL',
  currentPeriodStart: '2026-06-01T00:00:00.000Z',
  currentPeriodEnd: '2026-07-01T00:00:00.000Z',
  daysRemaining: 21,
  periodEnded: false,
  upcoming: false,
  color: null,
  frozenUntil: null,
  freezeDaysPerPeriod: 7,
  freezeDaysUsed: 0,
};

function renderMembership(plan: MemberCurrentPlan, canManageMembership = true) {
  render(
    <NextIntlClientProvider locale="en" messages={en}>
      <ThemeProvider initial="light">
        <ToastProvider>
          <MemberTabs
            member={memberDetail({
              currentPlan: plan,
              currentPlans: plan.periodEnded ? [] : [plan],
            })}
            canManageMembership={canManageMembership}
            canSellCredits={false}
            canExtendPacks={false}
            creditPacks={[]}
          />
        </ToastProvider>
      </ThemeProvider>
    </NextIntlClientProvider>,
  );
  fireEvent.click(screen.getByRole('tab', { name: 'Membership' }));
}

afterEach(() => {
  vi.useRealTimers();
});

describe('the same plan bought twice', () => {
  it('shows two memberships, one starting when the other ends', () => {
    gymZone.current = 'Asia/Tbilisi';
    const next: MemberCurrentPlan = {
      ...extensionPlan,
      subscriptionId: 'sub_next',
      currentPeriodStart: extensionPlan.currentPeriodEnd,
      currentPeriodEnd: '2026-08-01T00:00:00.000Z',
      upcoming: true,
    };
    render(
      <NextIntlClientProvider locale="en" messages={en}>
        <ThemeProvider initial="light">
          <ToastProvider>
            <MemberTabs
              member={memberDetail({
                currentPlan: extensionPlan,
                currentPlans: [extensionPlan, next],
              })}
              canManageMembership
              canSellCredits={false}
              canExtendPacks={false}
              creditPacks={[]}
            />
          </ToastProvider>
        </ThemeProvider>
      </NextIntlClientProvider>,
    );
    fireEvent.click(screen.getByRole('tab', { name: 'Membership' }));
    expect(
      screen.getByText(/^1 active, 1 upcoming memberships; the last one ends Aug 1, 2026/),
    ).toBeVisible();
    expect(screen.getByText('Ends Jul 1, 2026, then the next one starts')).toBeVisible();
    expect(screen.getByText(/starts Jul 1, 2026, ends Aug 1, 2026/)).toBeVisible();
  });
});

describe('membership extension dialog', () => {
  function clock() {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-06-10T12:00:00.000Z'));
    gymZone.current = 'Asia/Tbilisi';
  }

  it('shows Extend but disables it without MembershipManage', () => {
    clock();
    renderMembership(extensionPlan, false);
    expect(screen.getByRole('button', { name: 'Extend' })).toBeDisabled();
  });

  it.each([
    {
      status: 'ACTIVE',
      periodEnded: false,
      end: '2026-07-01T00:00:00.000Z',
      expected: '2026-07-08T00:00:00.000Z',
    },
    {
      status: 'ACTIVE',
      periodEnded: true,
      end: '2026-06-01T00:00:00.000Z',
      expected: '2026-06-17T19:59:59.999Z',
    },
    {
      status: 'EXPIRED',
      periodEnded: true,
      end: '2026-06-01T00:00:00.000Z',
      expected: '2026-06-17T19:59:59.999Z',
    },
  ])(
    'shows the computed end for $status / ended=$periodEnded',
    ({ status, periodEnded, end, expected }) => {
      clock();
      renderMembership({ ...extensionPlan, status, periodEnded, currentPeriodEnd: end });
      fireEvent.click(screen.getByRole('button', { name: 'Extend' }));
      const expectedDate = new Intl.DateTimeFormat('en', {
        year: 'numeric',
        month: 'short',
        day: 'numeric',
        timeZone: 'Asia/Tbilisi',
      }).format(new Date(expected));
      expect(screen.getByText(`New end date: ${expectedDate}`)).toBeInTheDocument();
      expect(screen.getByRole('spinbutton', { name: 'Number of days' })).toHaveValue(7);
      if (periodEnded)
        expect(screen.queryByRole('button', { name: 'Freeze' })).not.toBeInTheDocument();
    },
  );

  it('previews from the gym date when the UTC date is still yesterday', () => {
    clock();
    vi.setSystemTime(new Date('2026-06-10T22:00:00Z'));
    renderMembership({
      ...extensionPlan,
      status: 'EXPIRED',
      periodEnded: true,
      currentPeriodEnd: '2026-06-01T00:00:00Z',
    });
    fireEvent.click(screen.getByRole('button', { name: 'Extend' }));
    expect(screen.getByText('New end date: Jun 18, 2026')).toBeInTheDocument();
  });

  it('sends the entered days and reason and closes on success', async () => {
    clock();
    vi.mocked(extendMemberSubscriptionAction).mockResolvedValue({
      ok: true,
      data: { newPeriodEnd: '2026-07-11T00:00:00.000Z', status: 'ACTIVE' },
    });
    renderMembership(extensionPlan);
    fireEvent.click(screen.getByRole('button', { name: 'Extend' }));
    const dialog = screen.getByRole('dialog', { name: 'Extend membership' });
    fireEvent.change(within(dialog).getByRole('spinbutton'), { target: { value: '10' } });
    fireEvent.change(within(dialog).getByRole('textbox', { name: 'Reason (optional)' }), {
      target: { value: 'Courtesy' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Extend' }));
    await waitFor(() =>
      expect(extendMemberSubscriptionAction).toHaveBeenCalledWith('m-1', 'sub-1', {
        days: 10,
        reason: 'Courtesy',
      }),
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('keeps confirmation disabled for fractional or out-of-range days', () => {
    clock();
    renderMembership(extensionPlan);
    fireEvent.click(screen.getByRole('button', { name: 'Extend' }));
    const dialog = screen.getByRole('dialog', { name: 'Extend membership' });
    for (const value of ['', '0', '1.5', '3651']) {
      fireEvent.change(within(dialog).getByRole('spinbutton'), { target: { value } });
      expect(within(dialog).getByRole('button', { name: 'Extend' })).toBeDisabled();
    }
  });
});

describe('cancelling a membership', () => {
  const running = {
    ...extensionPlan,
    status: 'ACTIVE',
    periodEnded: false,
    upcoming: false,
    currentPeriodEnd: '2026-07-01T00:00:00.000Z',
  };
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-06-10T12:00:00.000Z'));
    gymZone.current = 'Asia/Tbilisi';
    vi.mocked(cancelMemberSubscriptionAction).mockReset();
  });

  it('asks for the day, then says it is final, and only then cancels', async () => {
    vi.mocked(cancelMemberSubscriptionAction).mockResolvedValue({
      ok: true,
      data: { status: 'ACTIVE', canceledAt: '2026-06-24T20:00:00.000Z' },
    });
    renderMembership(running);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    const dialog = screen.getByRole('dialog', { name: 'Cancel membership' });
    const day = within(dialog).getByLabelText(/Cancel from/);
    expect(day).toHaveAttribute('min', '2026-06-10');
    expect(day).toHaveAttribute('max', '2026-07-01');
    fireEvent.change(day, { target: { value: '2026-06-25' } });
    expect(within(dialog).getByText(/Last day: June 24, 2026/)).toBeInTheDocument();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Continue' }));
    expect(cancelMemberSubscriptionAction).not.toHaveBeenCalled();
    expect(screen.getByText('A cancelled membership cannot be restored.')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Yes, cancel it' }));
    await waitFor(() =>
      expect(cancelMemberSubscriptionAction).toHaveBeenCalledWith('m-1', 'sub-1', {
        date: '2026-06-25',
        reason: '',
      }),
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('does not go on with a day outside the membership', () => {
    renderMembership(running);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    for (const value of ['', '2026-06-09', '2026-07-02']) {
      fireEvent.change(screen.getByLabelText(/Cancel from/), { target: { value } });
      expect(screen.getByRole('button', { name: 'Continue' })).toBeDisabled();
    }
  });

  it('is not offered without the permission, or once it is over', () => {
    renderMembership(running, false);
    expect(screen.queryByRole('button', { name: 'Cancel' })).not.toBeInTheDocument();
    cleanup();
    renderMembership({
      ...running,
      status: 'CANCELED',
      periodEnded: true,
      canceledAt: '2026-06-09T20:00:00.000Z',
    });
    expect(screen.queryByRole('button', { name: 'Cancel' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Extend' })).not.toBeInTheDocument();
    expect(screen.getByText('This membership was cancelled Jun 10, 2026.')).toBeInTheDocument();
  });
});

describe('staff membership pause', () => {
  it('enables Freeze with no member allowance left and accepts 400 days', async () => {
    vi.mocked(freezeMemberSubscriptionAction).mockResolvedValue({
      ok: true,
      data: { frozenUntil: '2027-07-15T00:00:00.000Z' },
    });
    renderMembership({ ...extensionPlan, freezeDaysPerPeriod: 0, freezeDaysUsed: 0 });
    const freeze = screen.getByRole('button', { name: 'Freeze' });
    expect(freeze).toBeEnabled();
    fireEvent.click(freeze);
    const dialog = screen.getByRole('dialog');
    const days = within(dialog).getByRole('spinbutton');
    expect(days).toHaveAttribute('min', '1');
    expect(days).toHaveAttribute('max', '3650');
    expect(
      within(dialog).getByText(
        "Choose how many days to pause the membership. Staff pauses do not use the member's freeze allowance.",
      ),
    ).toBeInTheDocument();
    fireEvent.change(days, { target: { value: '400' } });
    fireEvent.click(
      within(dialog).getByRole('button', { name: en.admin.members.detail.freezeConfirm }),
    );
    await waitFor(() =>
      expect(freezeMemberSubscriptionAction).toHaveBeenCalledWith('m-1', 'sub-1', {
        startDate: expect.any(String) as string,
        durationDays: 400,
      }),
    );
  });
  it('keeps Freeze disabled without permission', () => {
    renderMembership(extensionPlan, false);
    expect(screen.getByRole('button', { name: 'Freeze' })).toBeDisabled();
  });
  it.each(['TRIAL', 'PAST_DUE'])('keeps Freeze disabled for %s', (status) => {
    renderMembership({ ...extensionPlan, status });
    expect(screen.getByRole('button', { name: 'Freeze' })).toBeDisabled();
  });
});

describe('member comments', () => {
  it('names each author and their role, and only the name once they have left', () => {
    renderProfileTab(
      memberDetail({
        notes: [
          {
            id: 'n-2',
            author: 'Sandro K.',
            authorRole: 'TRAINER',
            body: 'Sore knee',
            createdAt: '2026-12-18T10:00:00.000Z',
          },
          {
            id: 'n-1',
            author: 'Former Colleague',
            authorRole: null,
            body: 'Called back',
            createdAt: '2026-12-17T10:00:00.000Z',
          },
        ],
      }),
    );
    fireEvent.click(screen.getByRole('tab', { name: 'Overview' }));

    expect(screen.getByText('Sandro K.').parentElement?.textContent).toBe('Sandro K.Trainer');
    expect(screen.getByText('Former Colleague').parentElement?.textContent).toBe(
      'Former Colleague',
    );
  });
});
