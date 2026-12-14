import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import type { DashboardOverviewResponse } from '@fit/types';
import { InGymNow } from './in-gym-now';
import { RecentActivityCard } from './recent-activity-card';

vi.mock('./recent-cards', () => ({
  RecentCheckInsBody: () => <a href="/members/check-in">check-ins feed</a>,
  RecentMembersBody: () => <a href="/members/new">members feed</a>,
  LiveNowPill: () => <span>live</span>,
}));

const messages = {
  admin: {
    dashboard: {
      recentCheckIns: { title: 'Recent check-ins' },
      recentMembers: { title: 'Recent members' },
      inGymNow: { title: 'In gym now', quiet: 'Quiet' },
      kpi: { checkIns: 'Today check-ins', noPriorData: 'No prior data' },
    },
  },
};
function renderCards() {
  const data = {
    inGymNow: { current: 0, areas: [] },
    kpis: { checkInsToday: { value: 0, deltaPct: null } },
  } as unknown as DashboardOverviewResponse;
  render(
    <NextIntlClientProvider locale="en" messages={messages}>
      <InGymNow data={data} />
      <RecentActivityCard data={data} />
    </NextIntlClientProvider>,
  );
}

describe('separate recent feeds', () => {
  it('opens with the check-ins feed and live indicator visible', () => {
    renderCards();
    expect(screen.getByText('check-ins feed')).toBeInTheDocument();
    expect(screen.getByText('live')).toBeInTheDocument();
  });
  it('also exposes new members without switching away from check-ins', () => {
    renderCards();
    expect(screen.getByText('members feed')).toBeInTheDocument();
    expect(screen.getByText('check-ins feed')).toBeInTheDocument();
  });
  it('keeps links in both feeds available to the keyboard', () => {
    renderCards();
    for (const link of screen.getAllByRole('link')) expect(link.tabIndex).toBe(0);
    expect(screen.queryByRole('tab')).not.toBeInTheDocument();
  });
  it('gives both feeds their own visible heading', () => {
    renderCards();
    expect(
      screen.getByRole('heading', { name: 'Recent check-ins' }).closest('section'),
    ).toContainElement(screen.getByText('check-ins feed'));
    expect(
      screen.getByRole('heading', { name: 'Recent members' }).closest('section'),
    ).toContainElement(screen.getByText('members feed'));
  });
});
