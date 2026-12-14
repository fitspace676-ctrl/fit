'use client';

// Four separate KPI tiles, with a lead revenue tile.
//
// ALL FOUR are money, so all four divide by 100 on the way out. What differs is
// the period they describe, and the caption is where that is stated: total revenue
// and per-member are windowed, while recurring and outstanding are current. A strip
// that let those be read as one window would be quietly wrong twice.

import { useTranslations } from 'next-intl';
import type { NumberFormatter } from '@fit/i18n';
import type { DashboardRevenueResponse, RevenueGranularity, RevenueKpis } from '@fit/types';
import { Sparkline } from '../charts';
import { KpiStrip } from '../kpi-tile';
import type { IconName } from '@/components/ui';

/** The tiles, in reading order. Every one is money, in MINOR units. */
const TILES = [
  'totalRevenue',
  'mrr',
  'revenuePerMember',
  'outstandingTotal',
] as const satisfies readonly (keyof RevenueKpis)[];

/** Each tile's glyph and hue. */
const TILE_LOOK: Record<(typeof TILES)[number], { icon: IconName }> = {
  totalRevenue: { icon: 'card' },
  mrr: { icon: 'retry' },
  revenuePerMember: { icon: 'user' },
  outstandingTotal: { icon: 'file' },
};

/**
 * The series behind each tile — where one honestly exists.
 *
 * Two of the four have none, and they get no sparkline rather than a borrowed
 * one. `revenuePerMember` is a windowed average with no per-bucket history in
 * the payload, and `outstandingTotal` is a snapshot of what is owed right now —
 * a debt has no trend, it has an age. Drawing either against `revenueOverTime`
 * would put a curve under a number that curve does not describe.
 */
function tileSeries(key: (typeof TILES)[number], data: DashboardRevenueResponse) {
  switch (key) {
    // The tile IS this series' sum over the window: the captured-payment stream
    // when the API splits it out (see `RevenueKpiStrip`), else both streams.
    case 'totalRevenue':
      return data.kpis.takings === undefined
        ? data.revenueOverTime.map((p) => p.recurring + p.oneOff)
        : data.revenueOverTime.map((p) => p.oneOff);
    // The tile IS this series' last point.
    case 'mrr':
      return data.mrrOverTime.map((p) => p.value);
    default:
      return null;
  }
}

export function RevenueKpiStrip({
  data,
  granularity,
  windowLabel,
  money,
}: {
  data: DashboardRevenueResponse;
  granularity: RevenueGranularity;
  /** The window the response covers, named by the view; falls back to the rolling label. */
  windowLabel?: string;
  money: NumberFormatter;
}) {
  const kpis = data.kpis;
  const t = useTranslations('admin.dashboard.revenue');

  return (
    <KpiStrip
      caption={t('kpiCaption', { window: windowLabel ?? t(`window.${granularity}`) })}
      tiles={TILES.map((key, i) => {
        const series = tileSeries(key, data);
        const takings = key === 'totalRevenue' ? kpis.takings : undefined;
        const invoiced = kpis.invoicedWithoutPayment ?? 0;
        return {
          icon: TILE_LOOK[key].icon,
          art: i === 0 ? ('c-coins' as const) : undefined,
          label: takings === undefined ? t(`kpi.${key}`) : t('kpi.takings'),
          value: money.format((takings ?? kpis[key]) / 100),
          hint:
            takings !== undefined && invoiced > 0
              ? t('kpi.invoicedHint', { amount: money.format(invoiced / 100) })
              : undefined,
          sparkline: series && <Sparkline values={series} onFill={i === 0} />,
        };
      })}
    />
  );
}
