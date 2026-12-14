'use client';

// When demand actually lands, by weekday and hour.
//
// Built from CLASS START TIMES, not check-ins: a check-in heatmap describes
// building traffic — every member who came for the floor — and
// `/reports/attendance` already draws exactly that. Two surfaces showing the same
// picture under different titles is worse than one.
//
// The grid is in the GYM'S time zone: the API reads each class start's weekday
// and hour in the zone from the gym's settings (`zonedParts`), the same calendar
// the rest of the console shows times in. The caption no longer says "(UTC)".
//
// Weekday names come from i18n here rather than from the API, so the contract
// stays locale-free — the Reports drill-down puts English labels on the wire and
// this deliberately does not copy that.

import { DashboardCard } from '../work-area';
import { useTranslations } from 'next-intl';
import { HEATMAP_COLS } from '@fit/types';
import { Heatmap } from '../charts';
import { EmptyState } from '../overview/format';
import { CardHead } from '../card-title';

/** Row order, Monday first — the same order the API fills its rows in. */
const WEEKDAY_KEYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;

export function DemandHeatmapCard({ cells }: { cells: number[][] }) {
  const t = useTranslations('admin.dashboard.classes');
  const hasData = cells.some((row) => row.some((value) => value > 0));

  return (
    <DashboardCard>
      <CardHead
        icon="flame"
        art="c-wallclock"
        title={t('heatmap.title')}
        caption={t('heatmap.caption')}
      />

      {hasData ? (
        <Heatmap
          rowLabels={WEEKDAY_KEYS.map((key) => t(`heatmap.weekday.${key}`))}
          colLabels={Array.from({ length: HEATMAP_COLS }, (_, hour) => String(hour))}
          cells={cells}
          ariaLabel={t('heatmap.chartAria')}
        />
      ) : (
        <EmptyState>{t('heatmap.empty')}</EmptyState>
      )}
    </DashboardCard>
  );
}
