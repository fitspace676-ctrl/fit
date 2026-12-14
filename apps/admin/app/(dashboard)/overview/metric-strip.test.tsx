import { describe, expect, it } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import type { DashboardOverviewResponse } from '@fit/types';
import { MetricStrip, RevenueTiles } from './metric-strip';
import { InGymNow } from './in-gym-now';

const messages = {
  admin: {
    dashboard: {
      metrics: { aria: 'Key metrics' },
      inGymNow: { title: 'In gym now', live: 'Live', caption: '{count} people', quiet: 'Quiet' },
      recentCheckIns: { title: 'Recent check-ins', empty: 'No check-ins' },
      kpi: {
        revenue: 'Revenue',
        checkIns: 'Check-ins',
        newMembers: 'New members',
        noPriorData: 'no prior data',
      },
      secondaryKpi: {
        activeMembers: 'Active members',
        revenueThisMonth: 'Revenue this month',
        overduePayments: 'Overdue payments',
        classes: 'Classes',
        classesTodayHint: 'Scheduled today',
        expiringSoon: 'Expiring soon',
        renewalsDue: 'Renewals due',
        expiringSoonHint: 'Within 7 days',
        renewalsDueHint: 'This month',
      },
    },
  },
};

function overview(overrides: Partial<DashboardOverviewResponse> = {}) {
  return {
    currency: 'GEL',
    period: { period: 'week', from: '2026-12-08', to: '2026-12-14' },
    inGymNow: { current: 4, areas: [] },
    recentCheckIns: [],
    kpis: {
      todaysRevenue: { value: 124000, deltaPct: 8 },
      checkInsToday: { value: 86, deltaPct: -3 },
      newMembers7d: { value: 12, deltaPct: null },
    },
    secondaryKpis: {
      activeMembers: 840,
      revenueThisMonth: { value: 3100000, deltaPct: 12 },
      overduePayments: 0,
      classesToday: 14,
      expiringSoon: 23,
      renewalsDue: 31,
    },
    ...overrides,
  } as DashboardOverviewResponse;
}

function renderStrip(data = overview()) {
  render(
    <NextIntlClientProvider locale="en" messages={messages}>
      <div role="group" aria-label="Overview metrics">
        <InGymNow data={data} />
        <RevenueTiles data={data} />
        <MetricStrip data={data} />
      </div>
    </NextIntlClientProvider>,
  );
  return screen.getByRole('group', { name: 'Overview metrics' });
}

describe('MetricStrip', () => {
  it('renders all nine metrics', () => {
    const strip = renderStrip();
    for (const label of [
      'Revenue',
      'Check-ins',
      'New members',
      'Revenue this month',
      'Active members',
      'Overdue payments',
      'Classes',
      'Expiring soon',
      'Renewals due',
    ]) {
      expect(within(strip).getByText(label)).toBeInTheDocument();
    }
  });

  // Four metrics carry a period-over-period delta; the other five are standing
  // counts with no baseline, and inventing a trend for them would be a lie.
  it('shows a signed delta only for the four metrics that have one', () => {
    const strip = renderStrip();
    expect(within(strip).getByText((_, node) => node?.textContent === '▲8%')).toBeInTheDocument();
    expect(within(strip).getByText((_, node) => node?.textContent === '▼3%')).toBeInTheDocument();
    expect(within(strip).getByText((_, node) => node?.textContent === '▲12%')).toBeInTheDocument();
    expect(
      within(strip).queryByText((_, node) => node?.textContent === '▲0%'),
    ).not.toBeInTheDocument();
  });

  it('says so when a metric has no prior window to compare against', () => {
    const strip = renderStrip();
    expect(within(strip).getByText('no prior data')).toBeInTheDocument();
  });

  it('gives the count metrics their static hint, never a delta', () => {
    const strip = renderStrip();
    expect(within(strip).getByText('Within 7 days')).toBeInTheDocument();
    expect(within(strip).getByText('This month')).toBeInTheDocument();
  });

  // A figure is a doorway: each opens the list of the people or classes it counts.
  it('links every count to the list behind it', () => {
    const strip = renderStrip();
    const hrefOf = (label: string) =>
      within(strip).getByText(label).closest('a')?.getAttribute('href');
    expect(hrefOf('New members')).toBe('/members?joinedFrom=2026-12-08&joinedTo=2026-12-14');
    expect(hrefOf('Active members')).toBe('/members?focus=active');
    expect(hrefOf('Overdue payments')).toBe('/members?focus=pastDue');
    expect(hrefOf('Classes')).toBe('/classes/schedule?view=week');
    expect(hrefOf('Expiring soon')).toBe('/members?focus=expiring');
    expect(hrefOf('Renewals due')).toBe('/members?focus=renewals');
  });

  // A real zero is a fact about the gym, not a missing value.
  it('renders a genuine zero as 0', () => {
    const strip = renderStrip();
    expect(within(strip).getByText('0')).toBeInTheDocument();
  });
});

// The six real cells tile at 2, 3 and 6 columns; no placeholder cells are needed.
describe('metric strip tiling', () => {
  function strip() {
    render(
      <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
        <MetricStrip data={overview()} />
      </NextIntlClientProvider>,
    );
    return screen.getByRole('group', { name: 'Key metrics' });
  }
  it('tiles the count strip at both the 2-column and 3-column breakpoints', () => {
    const cells = strip().children.length;
    expect(cells % 2).toBe(0);
    expect(cells % 3).toBe(0);
  });
  it('has six real tiles at the 6-column breakpoint', () => {
    expect(
      [...strip().children].filter((el) => el.getAttribute('aria-hidden') !== 'true'),
    ).toHaveLength(6);
  });
});
