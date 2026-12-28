'use client';

// Revenue over the tab's window: the money received, one column per bucket.
//
// The control lives here but its state is lifted to `RevenueView`: it scopes the
// whole tab. Scoping it to this card alone would leave the KPI strip describing one
// window and this chart another.

import { DashboardCard } from '../work-area';
import { useLocale, useTranslations } from 'next-intl';
import { DashboardSegmented } from '../dashboard-controls';
import { SALES_GRANULARITIES, type ReportSeriesPoint, type RevenueGranularity } from '@fit/types';
import { ColumnChart, type ColumnDatum } from '../column-chart';
import { StatRow } from '../stat-row';
import { EmptyState } from '../overview/format';
import type { NumberFormatter } from '@fit/i18n';
import { formatBucket } from '../format';
import { CardHead } from '../card-title';

export function RevenueTrendCard({
  points,
  money,
  granularity,
  onSelectGranularity,
  disabled,
}: {
  points: ReportSeriesPoint[];
  /** Formats the figures. The series is MINOR units. */
  money: NumberFormatter;
  granularity: RevenueGranularity;
  onSelectGranularity: (next: RevenueGranularity) => void;
  disabled: boolean;
}) {
  const t = useTranslations('admin.dashboard.revenue');
  const locale = useLocale();

  // Money is carried in MINOR units; the chart plots major units.
  const data: ColumnDatum[] = points.map((point) => ({
    label: point.label,
    value: point.value / 100,
  }));
  const hasData = data.some((point) => point.value !== 0);
  const total = points.reduce((sum, point) => sum + point.value, 0) / 100;

  return (
    <DashboardCard>
      <CardHead
        icon="chart"
        art="c-banknotes"
        title={t('trend.title')}
        caption={t('trend.caption')}
      >
        <DashboardSegmented
          value={granularity}
          onChange={onSelectGranularity}
          label={t('granularityLabel')}
          disabled={disabled}
          options={SALES_GRANULARITIES.map((value) => ({
            value,
            label: t(`granularity.${value}`),
          }))}
        />
      </CardHead>

      {hasData ? (
        <>
          <StatRow
            hidden={data.length <= 1}
            stats={[{ label: t('trend.received'), value: money.format(total), swatch: 'up' }]}
          />
          <ColumnChart
            data={data}
            ariaLabel={t('trend.chartAria')}
            formatValue={(value) => money.format(value)}
            formatLabel={(label) => formatBucket(locale, label)}
            valueName={t('trend.received')}
          />
        </>
      ) : (
        <EmptyState>{t('trend.empty')}</EmptyState>
      )}
    </DashboardCard>
  );
}
