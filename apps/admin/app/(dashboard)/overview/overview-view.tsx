'use client';

import { useMemo, useTransition } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useLocale } from 'next-intl';
import { createNumberFormat } from '@fit/i18n';
import * as stylex from '@stylexjs/stylex';
import type { DashboardOverviewResponse, DashboardRange } from '@fit/types';
import { InGymNow } from './in-gym-now';
import { MetricStrip, RevenueTiles } from './metric-strip';
import { RevenueCard } from './revenue-card';
import { PlanMixCard } from './plan-mix-card';
import { ScheduleCard } from './schedule-card';
import { AlertsCard } from './alerts-card';
import { RecentActivityCard } from './recent-activity-card';

const styles = stylex.create({
  page: { display: 'flex', flexDirection: 'column', gap: '1rem' },
  pending: { opacity: 0.7 },
  workArea: {
    display: 'grid',
    alignItems: 'start',
    gap: '1rem',
    gridTemplateColumns: {
      default: 'minmax(0, 1fr)',
      '@media (min-width: 1024px)': 'minmax(0, 2fr) minmax(300px, 1fr)',
    },
  },
  column: { display: 'flex', flexDirection: 'column', minWidth: 0, gap: '1rem' },
  lead: {
    display: 'grid',
    gap: '1rem',
    alignItems: 'stretch',
    gridTemplateColumns: {
      default: 'minmax(0, 1fr)',
      '@media (min-width: 1024px)': 'minmax(0, 1.7fr) minmax(0, 1fr)',
    },
  },
});

export function OverviewView({
  data,
  recordsExits = false,
}: {
  data: DashboardOverviewResponse;
  recordsExits?: boolean;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const [isPending, startTransition] = useTransition();
  const locale = useLocale();

  const money = useMemo(
    () =>
      createNumberFormat(locale, {
        style: 'currency',
        currency: data.currency,
        maximumFractionDigits: 0,
      }),
    [data.currency, locale],
  );

  function selectRange(next: DashboardRange): void {
    const params = new URLSearchParams(searchParams.toString());
    params.set('range', next);
    startTransition(() => router.replace(`${pathname}?${params.toString()}`));
  }

  return (
    <div {...stylex.props(styles.page, isPending && styles.pending)}>
      <div {...stylex.props(styles.lead)}>
        <InGymNow data={data} recordsExits={recordsExits} />
        <RevenueTiles data={data} />
      </div>
      <MetricStrip data={data} />
      <div {...stylex.props(styles.workArea)}>
        <div {...stylex.props(styles.column)}>
          <RevenueCard data={data} money={money} onSelectRange={selectRange} disabled={isPending} />
          <ScheduleCard data={data} />
          <PlanMixCard data={data} />
        </div>
        <div {...stylex.props(styles.column)}>
          <AlertsCard data={data} />
          <RecentActivityCard data={data} />
        </div>
      </div>
    </div>
  );
}
