'use client';

// The window's best-selling lines, ranked.
//
// Rows are `OrderItem.label`s snapshotted at sale time, so a renamed plan does
// not rewrite past sales — the label is what was actually rung up. Discount and
// promo lines (negative amounts) never appear: they are adjustments, not products.

import { DashboardCard } from '../work-area';
import { BarRows } from '../charts';
import { useTranslations } from 'next-intl';
import type { NumberFormatter } from '@fit/i18n';
import type { SalesTopSeller } from '@fit/types';
import { EmptyState } from '../overview/format';
import { CardHead } from '../card-title';

export function TopSellersCard({
  rows,
  money,
}: {
  rows: SalesTopSeller[];
  money: NumberFormatter;
}) {
  const t = useTranslations('admin.dashboard.sales');
  const best = Math.max(1, ...rows.map((row) => row.value));

  return (
    <DashboardCard>
      <CardHead icon="star" art="c-shaker" title={t('topSellers.title')} />
      {rows.length === 0 ? (
        <EmptyState>{t('topSellers.empty')}</EmptyState>
      ) : (
        <BarRows
          ranked
          rows={rows.map((row) => ({
            name: row.label,
            value: money.format(row.value / 100),
            sub: t('topSellers.orders', { count: row.orders }),
            parts: [{ pct: (row.value / best) * 100, tone: 'a' }],
          }))}
        />
      )}
    </DashboardCard>
  );
}
