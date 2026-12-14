'use client';

// Where the takings came from, for a gym that has more than one branch.
//
// The view renders this only when the API sends an ARRAY. A single-location gym
// gets `null` — not an empty list — because the question does not apply to it, and
// an empty chart would be a different, wrong answer.
//
// Only the till/shop stream is attributable: a subscription invoice names no
// location, and inventing one would be a fabricated figure. The caption says that
// rather than letting these bars silently fail to add up to the KPI tile.

import { DashboardCard } from '../work-area';
import { useTranslations } from 'next-intl';
import type { NumberFormatter } from '@fit/i18n';
import type { RevenueLocationSlice } from '@fit/types';
import { EmptyState } from '../overview/format';
import { BarRows } from '../charts';
import { CardHead } from '../card-title';

export function RevenueByLocationCard({
  slices,
  money,
}: {
  slices: RevenueLocationSlice[];
  money: NumberFormatter;
}) {
  const t = useTranslations('admin.dashboard.revenue');
  const total = slices.reduce((sum, slice) => sum + slice.value, 0);
  const pct = (value: number) => (total === 0 ? 0 : Math.round((value / total) * 100));

  return (
    <DashboardCard>
      <CardHead
        icon="pin"
        art="c-mappin"
        title={t('byLocation.title')}
        caption={t('byLocation.caption')}
      />
      {total === 0 ? (
        <EmptyState>{t('byLocation.empty')}</EmptyState>
      ) : (
        <BarRows
          rows={slices.map((slice) => ({
            name: slice.location,
            value: `${money.format(slice.value / 100)} · ${pct(slice.value)}%`,
            parts: [{ pct: (slice.value / total) * 100, tone: 'a' as const }],
          }))}
        />
      )}
    </DashboardCard>
  );
}
