import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import type { DashboardOverviewResponse } from '@fit/types';
import { GymTimeZoneProvider } from '@/components/gym-timezone';
import { RecentCheckInsBody, RecentMembersBody } from './recent-cards';

const messages = {
  admin: {
    dashboard: {
      recentCheckIns: { empty: 'No check-ins yet.', noPlan: 'No plan' },
      recentMembers: { empty: 'No members yet.', noPlan: 'No plan', expires: 'Expires {date}' },
      timeAgo: { minutes: '{count}m ago', hours: '{count}h ago', days: '{count}d ago' },
    },
  },
};

/** A name long enough that the rail's 2-column grid must ellipsise it. */
const LONG_NAME = 'Ekaterine Kvaratskhelia-Beridze';

function data(): DashboardOverviewResponse {
  return {
    recentCheckIns: [
      {
        memberId: 'm1',
        name: LONG_NAME,
        planName: 'Unlimited annual membership',
        checkedInAt: '2026-08-07T10:00:00Z',
      },
    ],
    recentMembers: [
      {
        id: 'm1',
        name: LONG_NAME,
        planName: 'Unlimited annual membership',
        status: 'ACTIVE',
        expiresAt: null,
      },
    ],
  } as unknown as DashboardOverviewResponse;
}

function renderBody(node: React.ReactNode) {
  return render(
    <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
      {node}
    </NextIntlClientProvider>,
  );
}

// The row is the only place the console says who checked in or who joined, so it
// shows the whole name and plan, and opens the person.
describe('recent feeds', () => {
  it('shows the gym-local expiry date across UTC midnight', () => {
    const payload = data();
    payload.recentMembers[0]!.expiresAt = '2026-11-24T23:30:00Z';
    renderBody(
      <GymTimeZoneProvider timeZone="Asia/Tbilisi">
        <RecentMembersBody data={payload} />
      </GymTimeZoneProvider>,
    );
    expect(screen.getByRole('link').getAttribute('title')).toContain('Expires Nov 25, 2026');
  });

  it.each([
    ['check-ins', <RecentCheckInsBody key="c" data={data()} />],
    ['members', <RecentMembersBody key="m" data={data()} />],
  ])('carries the full name and detail in the %s feed row', (_label, node) => {
    renderBody(node);
    const title = screen.getByRole('link').getAttribute('title') ?? '';
    expect(title).toContain(LONG_NAME);
    expect(title).toContain('Unlimited annual membership');
  });

  // One row per line: the name is rendered whole, not as a floating copy.
  it.each([
    ['check-ins', <RecentCheckInsBody key="c" data={data()} />],
    ['members', <RecentMembersBody key="m" data={data()} />],
  ])('renders the whole name in the %s feed', (_label, node) => {
    renderBody(node);
    expect(screen.getByText(LONG_NAME)).toBeInTheDocument();
  });

  it('opens the member behind a check-in row', () => {
    renderBody(<RecentCheckInsBody data={data()} />);
    expect(screen.getByRole('link')).toHaveAttribute('href', '/members/m1');
  });

  it('opens the member behind a recent-members row', () => {
    renderBody(<RecentMembersBody data={data()} />);
    expect(screen.getByRole('link')).toHaveAttribute('href', '/members/m1');
  });
});
