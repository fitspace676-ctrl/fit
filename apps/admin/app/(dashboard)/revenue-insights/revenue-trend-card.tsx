'use client';

// Revenue over the tab's window, split into the two streams it actually arrives in.
//
// Captured payments form the column base; invoices settled without a payment
// stack above them. Both use the same scale and retain their separate totals.
//
// The control lives here but its state is lifted to `RevenueView`: it scopes the
// whole tab. Scoping it to this card alone would leave the KPI strip describing one
// window and this chart another.

import { DashboardCard } from '../work-area';
import { useLocale, useTranslations } from 'next-intl';
import { DashboardSegmented } from '../dashboard-controls';
import { SALES_GRANULARITIES, type RevenueGranularity, type RevenueStreamPoint } from '@fit/types';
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
  points: RevenueStreamPoint[];
  /** Formats the tooltip's figures. Both series are MINOR units. */
  money: NumberFormatter;
  granularity: RevenueGranularity;
  onSelectGranularity: (next: RevenueGranularity) => void;
  disabled: boolean;
}) {
  const t = useTranslations('admin.dashboard.revenue');
  const locale = useLocale();

  // Money is carried in MINOR units; the chart plots major units. The till's
  // takings are the column's base and the invoices settled without a payment sit
  // on top, so a column's height is everything that came in that bucket.
  const data: ColumnDatum[] = points.map((point) => ({
    label: point.label,
    value: point.oneOff / 100,
    stack: point.recurring / 100,
  }));
  const hasData = data.some((point) => point.value !== 0 || point.stack !== 0);
  const payments = points.reduce((sum, point) => sum + point.oneOff, 0) / 100;
  const invoiced = points.reduce((sum, point) => sum + point.recurring, 0) / 100;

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
            stats={[
              { label: t('trend.oneOff'), value: money.format(payments), swatch: 'up' },
              { label: t('trend.recurring'), value: money.format(invoiced), swatch: 'stack' },
              { label: t('trend.total'), value: money.format(payments + invoiced) },
            ]}
          />
          <ColumnChart
            data={data}
            ariaLabel={t('trend.chartAria')}
            formatValue={(value) => money.format(value)}
            formatLabel={(label) => formatBucket(locale, label)}
            valueName={t('trend.oneOff')}
            stackName={t('trend.recurring')}
            totalName={t('trend.total')}
          />
        </>
      ) : (
        <EmptyState>{t('trend.empty')}</EmptyState>
      )}
    </DashboardCard>
  );
}
