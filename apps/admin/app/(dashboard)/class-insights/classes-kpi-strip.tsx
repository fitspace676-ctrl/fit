'use client';

// The Classes tab's four numbers, using the shared dashboard KPI layout.
//
// Two tiles are counts and two are percentages, and the percentages are NULLABLE.
// `null` means "there was nothing to measure" — no marked bookings, or no class
// with any capacity — and it renders as an em-dash. Rendering it as 0% would be a
// confident claim about a fact nobody recorded.

import { useLocale, useTranslations } from 'next-intl';
import { createNumberFormat } from '@fit/i18n';
import type { ClassesGranularity, ClassesKpis, DashboardClassesResponse } from '@fit/types';
import { Sparkline } from '../charts';
import { KpiStrip } from '../kpi-tile';
import type { IconName } from '@/components/ui';
import type { T } from '../overview/format';

/** The tiles, in reading order. `rate` marks the two carried as percentages. */
const TILES = [
  { key: 'classesHeld', rate: false, icon: 'calendar' },
  { key: 'seatsBooked', rate: false, icon: 'ticket' },
  { key: 'noShowRate', rate: true, icon: 'x' },
  { key: 'utilizationRate', rate: true, icon: 'target' },
] as const satisfies readonly {
  key: keyof ClassesKpis;
  rate: boolean;
  icon: IconName;
}[];

/** A nullable percentage as text: the figure, or the em-dash placeholder. */
function formatRate(t: T, value: number | null): string {
  return value === null ? t('noValue') : `${value}%`;
}

/**
 * The series behind each tile — where one honestly exists.
 *
 * `noShowRate` gets none ON PURPOSE. The payload's `attendanceOverTime` is the
 * ATTENDED share, and attended and no-show are not two sides of one coin: a
 * booking can be marked late-cancelled and belong to neither. Plotting one under
 * the other would be an arithmetic claim the data does not support.
 *
 * `classesHeld` gets none because `bookingsOverTime` counts SEATS, not sessions.
 */
function tileSeries(key: keyof ClassesKpis, data: DashboardClassesResponse) {
  switch (key) {
    case 'seatsBooked':
      return data.bookingsOverTime.map((p) => p.value);
    case 'utilizationRate':
      return data.utilizationOverTime.map((p) => p.value);
    default:
      return null;
  }
}

export function ClassesKpiStrip({
  data,
  granularity,
  windowLabel,
}: {
  data: DashboardClassesResponse;
  granularity: ClassesGranularity;
  /** The window the response covers, named by the view; falls back to the rolling label. */
  windowLabel?: string;
}) {
  const kpis = data.kpis;
  const t = useTranslations('admin.dashboard.classes');
  // NOT `toLocaleString()`: that formats in the RUNTIME's default locale, which is
  // the server's in Node and the viewer's OS setting in the browser — the same
  // hydration mismatch the money figures had, waiting for a count above 999.
  const count = createNumberFormat(useLocale());

  return (
    <KpiStrip
      tiles={TILES.map((tile, i) => {
        const series = tileSeries(tile.key, data);
        return {
          icon: tile.icon,
          label: t(`kpi.${tile.key}`),
          value: tile.rate ? formatRate(t, kpis[tile.key]) : count.format(kpis[tile.key] ?? 0),
          art: i === 0 ? 'c-classes' : undefined,
          sparkline: series && <Sparkline values={series} />,
        };
      })}
      caption={t('kpiCaption', { window: windowLabel ?? t(`window.${granularity}`) })}
    />
  );
}
