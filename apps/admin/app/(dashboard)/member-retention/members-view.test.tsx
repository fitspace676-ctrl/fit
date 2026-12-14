import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { NextIntlClientProvider } from 'next-intl';
import type { DashboardMembersResponse, DashboardResolvedPeriod } from '@fit/types';

const loadMembersAction = vi.fn();
vi.mock('./actions', () => ({
  loadMembersAction: (...args: unknown[]): unknown => loadMembersAction(...args) as unknown,
}));

const { MembersView } = await import('./members-view');

const messages = {
  admin: {
    dashboard: {
      periodWindow: {
        today: 'Today · {from}',
        week: 'This week · {from} – {to}',
        month: 'This month · {from} – {to}',
        custom: '{from} – {to}',
      },
      members: {
        granularityLabel: 'Granularity',
        granularity: { daily: 'Daily', weekly: 'Weekly', monthly: 'Monthly' },
        window: { daily: 'Last 30 days', weekly: 'Last 12 weeks', monthly: 'Last 12 months' },
        kpi: {
          activeMembers: 'Active members',
          frozenMembers: 'Frozen members',
          newSignups: 'New signups',
          churned: 'Churned',
          avgLtv: 'Avg LTV',
        },
        kpiCaption: '{window}',
        active: {
          title: 'Total active members',
          caption: '{window} · {total} now',
          chartAria: 'Active members per period',
          empty: 'No members in this window.',
          start: 'At start',
          now: 'Now',
          change: 'Change',
          point: 'Active',
        },
        signupsVsChurn: {
          title: 'Signups vs cancellations',
          caption: 'Joins against memberships that ended',
          chartAria: 'Signups against cancellations per period',
          signups: 'Signups',
          churned: 'Cancellations',
          net: 'Net growth',
          empty: 'No joins or cancellations in this window.',
        },
        retention: {
          title: 'Retention rate',
          latest: 'Latest period',
          average: 'Average',
          lowest: 'Lowest',
          noData: 'Nobody to retain',
          windowLabel: 'Retention window',
          window: { '30': '30d', '60': '60d', '90': '90d' },
          caption: 'Members still here {days} days on',
          chartAria: 'Retention rate per period',
          gapNote: 'Gaps are periods with nobody to retain — not 0%.',
          empty: 'Not enough history to measure retention yet.',
        },
        status: {
          title: 'Members by status',
          caption: 'One row per person · {total} in all',
          name: {
            trial: 'Trial',
            active: 'Active',
            'past-due': 'Past due',
            frozen: 'Frozen',
            canceled: 'Cancelled',
            expired: 'Expired',
            suspended: 'Account not active',
            upcoming: 'Not started yet',
          },
          empty: 'No memberships on record.',
        },
        loadError: "Couldn't load members.",
        retry: 'Retry',
      },
    },
  },
};

function response(over: Partial<DashboardMembersResponse> = {}): DashboardMembersResponse {
  return {
    granularity: 'daily',
    retentionWindow: '30',
    expiringWindow: '7',
    currency: 'GEL',
    kpis: { activeMembers: 42, frozenMembers: 12, newSignups: 5, churned: 2, avgLtv: 18_000 },
    activeOverTime: [
      { label: '2026-08-01', value: 40 },
      { label: '2026-08-02', value: 42 },
    ],
    signupsVsChurn: [
      { label: '2026-08-01', signups: 3, churned: 1 },
      { label: '2026-08-02', signups: 2, churned: 1 },
    ],
    retention: [
      { label: '2026-08-01', value: 90 },
      { label: '2026-08-02', value: 91.5 },
    ],
    byStatus: [
      { status: 'active', count: 30 },
      { status: 'frozen', count: 12 },
    ],
    ...over,
  };
}

function renderView(period?: DashboardResolvedPeriod) {
  return render(
    <NextIntlClientProvider locale="en" messages={messages}>
      <MembersView period={period} />
    </NextIntlClientProvider>,
  );
}

describe('MembersView', () => {
  beforeEach(() => {
    loadMembersAction.mockReset();
    loadMembersAction.mockResolvedValue({ ok: true, data: response() });
  });

  it('fetches with the defaults and renders every card', async () => {
    renderView();

    expect(await screen.findByText('Total active members')).toBeInTheDocument();
    expect(screen.getByText('Signups vs cancellations')).toBeInTheDocument();
    expect(screen.getByText('Retention rate')).toBeInTheDocument();
    expect(screen.getByText('Members by status')).toBeInTheDocument();
    expect(screen.getByText('Active members')).toBeInTheDocument();
    expect(loadMembersAction).toHaveBeenCalledWith({
      granularity: 'daily',
      retentionWindow: '30',
      expiringWindow: '7',
    });
  });

  // Four tiles are counts and one is money. Nothing else in this suite asserts a
  // formatted figure, so a stray `/ 100` on a count — or a missing one on the LTV
  // — would leave the whole admin suite green.
  // Scoped to the KPI strip, not the whole tab: the charts now label their last
  // point with a value chip, so a bare `getByText('42')` matches the tile AND
  // the chip. The tile is what this case is about.
  it('renders counts as counts and the LTV as money', async () => {
    renderView();
    await screen.findByText('Total active members');

    const strip = screen.getByText('Active members').closest('[data-dashboard-kpi-strip]');
    expect(strip).not.toBeNull();
    expect(within(strip as HTMLElement).getByText('42')).toBeInTheDocument();
    expect(screen.getByText('GEL 180')).toBeInTheDocument();
  });

  it('refetches when the granularity changes', async () => {
    const user = userEvent.setup();
    renderView();
    await screen.findByText('Total active members');

    await user.click(screen.getByRole('radio', { name: 'Monthly' }));

    await waitFor(() =>
      expect(loadMembersAction).toHaveBeenCalledWith({
        granularity: 'monthly',
        retentionWindow: '30',
        expiringWindow: '7',
      }),
    );
  });

  it('refetches when the retention window changes', async () => {
    const user = userEvent.setup();
    renderView();
    await screen.findByText('Retention rate');

    await user.click(screen.getByRole('radio', { name: '90d' }));

    await waitFor(() =>
      expect(loadMembersAction).toHaveBeenCalledWith({
        granularity: 'daily',
        retentionWindow: '90',
        expiringWindow: '7',
      }),
    );
  });

  it('serves a revisited combination from cache without a second call', async () => {
    const user = userEvent.setup();
    renderView();
    await screen.findByText('Total active members');

    await user.click(screen.getByRole('radio', { name: 'Monthly' }));
    await waitFor(() => expect(loadMembersAction).toHaveBeenCalledTimes(2));

    await user.click(screen.getByRole('radio', { name: 'Daily' }));
    await waitFor(() => expect(screen.getByText('Total active members')).toBeInTheDocument());
    expect(loadMembersAction).toHaveBeenCalledTimes(2);
  });

  it('shows a full-page alert with a working retry when the first load fails', async () => {
    const user = userEvent.setup();
    loadMembersAction.mockResolvedValueOnce({ ok: false, error: "Couldn't load members." });
    renderView();

    expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't load members.");

    loadMembersAction.mockResolvedValue({ ok: true, data: response() });
    await user.click(screen.getByRole('button', { name: 'Retry' }));

    expect(await screen.findByText('Total active members')).toBeInTheDocument();
  });

  // Losing the controls on a failure would strand the user on the combination
  // that just failed — the Sales tab's review found exactly this.
  it('keeps the controls mounted when a later load fails', async () => {
    const user = userEvent.setup();
    renderView();
    await screen.findByText('Total active members');

    loadMembersAction.mockResolvedValue({ ok: false, error: "Couldn't load members." });
    await user.click(screen.getByRole('radio', { name: 'Monthly' }));

    expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't load members.");
    expect(screen.getByRole('radio', { name: 'Daily' })).toBeInTheDocument();
    expect(screen.getByText('Total active members')).toBeInTheDocument();
  });

  // A gap is "nobody to retain", not 0%. The note is what stops a broken line
  // reading as a rendering bug.
  it('explains a retention gap rather than drawing it as zero', async () => {
    loadMembersAction.mockResolvedValue({
      ok: true,
      data: response({
        retention: [
          { label: '2026-08-01', value: null },
          { label: '2026-08-02', value: 91.5 },
        ],
      }),
    });
    renderView();

    expect(
      await screen.findByText('Gaps are periods with nobody to retain — not 0%.'),
    ).toBeInTheDocument();
  });

  // The header period is the dashboard's one time filter: the tab asks for the
  // overview's window and names it, instead of a rolling "Last 30 days".
  it('asks for the header period and names its window', async () => {
    const month: DashboardResolvedPeriod = {
      period: 'month',
      from: '2026-11-01',
      to: '2026-11-30',
    };
    loadMembersAction.mockResolvedValue({ ok: true, data: response({ period: month }) });
    renderView(month);

    await screen.findByText('Total active members');
    expect(loadMembersAction).toHaveBeenCalledWith(
      expect.objectContaining({ period: 'month', from: '2026-11-01', to: '2026-11-30' }),
    );
    expect(screen.getByText('This month · Nov 1 – Nov 30')).toBeInTheDocument();
  });

  // Active and frozen are separate figures, and the status rows are people that
  // add up to the caption's total.
  it('shows frozen beside active and totals the status rows', async () => {
    renderView();
    await screen.findByText('Total active members');

    expect(screen.getByText('Frozen members')).toBeInTheDocument();
    expect(screen.getByText('One row per person · 42 in all')).toBeInTheDocument();
  });

  it('shows each card its own empty state', async () => {
    loadMembersAction.mockResolvedValue({
      ok: true,
      data: response({
        kpis: { activeMembers: 0, frozenMembers: 0, newSignups: 0, churned: 0, avgLtv: 0 },
        activeOverTime: [{ label: '2026-08-01', value: 0 }],
        signupsVsChurn: [{ label: '2026-08-01', signups: 0, churned: 0 }],
        retention: [{ label: '2026-08-01', value: null }],
        byStatus: [],
      }),
    });
    renderView();

    expect(await screen.findByText('No members in this window.')).toBeInTheDocument();
    expect(screen.getByText('No joins or cancellations in this window.')).toBeInTheDocument();
    expect(screen.getByText('Not enough history to measure retention yet.')).toBeInTheDocument();
    expect(screen.getByText('No memberships on record.')).toBeInTheDocument();
  });
});
