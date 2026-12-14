'use client';

// Revenue over time — and the tab's two controls.
//
// The controls live here (this is the card they most obviously belong to) but
// their state is lifted to `SalesView`: both scope the WHOLE tab. Scoping them to
// this card alone would leave the KPI strip describing one window and this chart
// another, and the two sets of numbers would not reconcile.
//
import { DashboardCard } from '../work-area';
import { useLocale, useTranslations } from 'next-intl';
import type { NumberFormatter } from '@fit/i18n';
import { DashboardSegmented } from '../dashboard-controls';
import {
  SALES_GRANULARITIES,
  SALES_PRODUCT_TYPES,
  type ReportSeriesPoint,
  type SalesGranularity,
  type SalesProductType,
} from '@fit/types';
import { ColumnChart, type ColumnDatum } from '../column-chart';
import { EmptyState } from '../overview/format';
import { formatBucket } from '../format';
import { CardHead } from '../card-title';

export function SalesTrendCard({
  points,
  granularity,
  windowLabel,
  productType,
  total,
  money,
  onSelectGranularity,
  onSelectProductType,
  disabled,
}: {
  points: ReportSeriesPoint[];
  granularity: SalesGranularity;
  /** The window the response covers, named by the view; falls back to the rolling label. */
  windowLabel?: string;
  productType: SalesProductType;
  /** Net revenue across the window, MINOR units. */
  total: number;
  money: NumberFormatter;
  onSelectGranularity: (next: SalesGranularity) => void;
  onSelectProductType: (next: SalesProductType) => void;
  disabled: boolean;
}) {
  const t = useTranslations('admin.dashboard.sales');
  const locale = useLocale();

  // Money is carried in MINOR units; the chart plots major units.
  const data: ColumnDatum[] = points.map((point) => ({
    label: point.label,
    value: point.value / 100,
  }));
  const hasData = data.some((point) => point.value !== 0);

  return (
    <DashboardCard>
      <CardHead
        icon="chart"
        art="c-bag"
        title={t('trend.title')}
        caption={t('trend.caption', {
          window: windowLabel ?? t(`window.${granularity}`),
          productType: t(`productType.${productType}`),
          total: money.format(total / 100),
        })}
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
        <DashboardSegmented
          value={productType}
          onChange={onSelectProductType}
          label={t('productTypeLabel')}
          disabled={disabled}
          options={SALES_PRODUCT_TYPES.map((value) => ({
            value,
            label: t(`productType.${value}`),
          }))}
        />
      </CardHead>

      {hasData ? (
        <ColumnChart
          data={data}
          ariaLabel={t('trend.chartAria')}
          formatValue={(value) => money.format(value)}
          formatLabel={(label) => formatBucket(locale, label)}
          valueName={t('trend.net')}
          meanLabel={t('trend.mean')}
        />
      ) : (
        <EmptyState>{t('trend.empty')}</EmptyState>
      )}
    </DashboardCard>
  );
}
