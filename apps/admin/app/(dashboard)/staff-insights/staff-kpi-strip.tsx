'use client';

// The Staff tab's four metrics in the shared dashboard strip.
//
// Three KINDS in four tiles: two counts, one nullable percentage, one hours
// figure. The percentage renders an em-dash when null, because a gym whose
// trainers have no availability set has no utilization rather than none of it.
//
// The caption carries the qualifier the last tile needs: scheduled hours are a
// standing weekly rota, so unlike its three neighbours it does not move when the
// granularity does.

import { useLocale, useTranslations } from 'next-intl';
import { createNumberFormat } from '@fit/i18n';
import type { NumberFormatter } from '@fit/i18n';
import type { DashboardStaffResponse, StaffGranularity, StaffKpis } from '@fit/types';
import { Sparkline } from '../charts';
import { KpiStrip } from '../kpi-tile';
import type { IconName } from '@/components/ui';
import type { T } from '../overview/format';

/** The tiles, in reading order, with how each renders. */
const TILES = [
  { key: 'trainersDelivering', kind: 'count', icon: 'dumbbell' },
  { key: 'sessionsDelivered', kind: 'count', icon: 'check' },
  { key: 'utilizationRate', kind: 'rate', icon: 'target' },
  { key: 'scheduledHoursPerWeek', kind: 'hours', icon: 'clock' },
] as const satisfies readonly {
  key: keyof StaffKpis;
  kind: 'count' | 'rate' | 'hours';
  icon: IconName;
}[];

/**
 * A tile's value as text. `null` is the em-dash, never `0%`.
 *
 * The count goes through the shared formatter rather than `toLocaleString()`,
 * which would format in the RUNTIME's default locale — the server's in Node, the
 * viewer's OS setting in the browser.
 */
function formatTile(
  t: T,
  count: NumberFormatter,
  kind: 'count' | 'rate' | 'hours',
  value: number | null,
): string {
  if (value === null) return t('noValue');
  if (kind === 'rate') return `${value}%`;
  if (kind === 'hours') return `${value}h`;
  return count.format(value);
}

/**
 * The series behind each tile — where one honestly exists.
 *
 * Only one does. `trainersDelivering` is a distinct count over the whole window,
 * which does not decompose into per-bucket points (the same trainer in two
 * buckets is one trainer, not two); `utilizationRate` and `scheduledHoursPerWeek`
 * are read off the standing rota, which has no dates to bucket by at all.
 */
function tileSeries(key: keyof StaffKpis, data: DashboardStaffResponse) {
  // Both halves of what a trainer delivers, which is what the tile counts.
  return key === 'sessionsDelivered' ? data.sessionsOverTime.map((p) => p.classes + p.pt) : null;
}

export function StaffKpiStrip({
  data,
  granularity,
  windowLabel,
}: {
  data: DashboardStaffResponse;
  granularity: StaffGranularity;
  /** The window the response covers, named by the view; falls back to the rolling label. */
  windowLabel?: string;
}) {
  const kpis = data.kpis;
  const t = useTranslations('admin.dashboard.staff');
  const count = createNumberFormat(useLocale());

  return (
    <KpiStrip
      tiles={TILES.map((tile, i) => {
        const series = tileSeries(tile.key, data);
        return {
          icon: tile.icon,
          label: t(`kpi.${tile.key}`),
          value: formatTile(t, count, tile.kind, kpis[tile.key]),
          art: i === 0 ? 'c-staff' : undefined,
          sparkline: series && <Sparkline values={series} />,
        };
      })}
      caption={t('kpiCaption', { window: windowLabel ?? t(`window.${granularity}`) })}
    />
  );
}
