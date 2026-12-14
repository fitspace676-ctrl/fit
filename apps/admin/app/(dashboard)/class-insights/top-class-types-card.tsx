'use client';

// Which classes people actually book.
//
// The bars rank by seats, but seats alone hide the thing an owner acts on: a
// class can top this list and still run half empty because it is scheduled
// twelve times. So each row repeats underneath with its session count and its own
// fill rate — a popular class at 40% full is a timetabling problem, and a bar
// chart on its own would never say so.
//
// Capped at eight rows, and the caption says so rather than letting a ninth class
// vanish silently.

import { DashboardCard } from '../work-area';
import { BarRows } from '../charts';
import { useTranslations } from 'next-intl';
import { TOP_CLASS_TYPES } from '@fit/types';
import type { ClassTypeSlice } from '@fit/types';
import { EmptyState } from '../overview/format';
import { CardHead } from '../card-title';

export function TopClassTypesCard({ slices }: { slices: ClassTypeSlice[] }) {
  const t = useTranslations('admin.dashboard.classes');
  const best = Math.max(1, ...slices.map((slice) => slice.seatsBooked));

  return (
    <DashboardCard>
      <CardHead
        icon="star"
        art="c-gloves"
        title={t('topTypes.title')}
        caption={t('topTypes.caption', { count: TOP_CLASS_TYPES })}
      />
      {slices.length === 0 ? (
        <EmptyState>{t('topTypes.empty')}</EmptyState>
      ) : (
        <BarRows
          rows={slices.map((slice) => ({
            name: slice.name,
            value: t('topTypes.seats', { count: slice.seatsBooked }),
            meta: t('topTypes.row', {
              sessions: slice.sessions,
              utilization:
                slice.utilizationRate === null ? t('noValue') : `${slice.utilizationRate}%`,
            }),
            parts: [{ pct: (slice.seatsBooked / best) * 100, tone: 'a' }],
          }))}
        />
      )}
    </DashboardCard>
  );
}
