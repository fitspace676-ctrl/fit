'use client';

import { useTranslations } from 'next-intl';
import type { NumberFormatter } from '@fit/i18n';
import type { SalesGranularity, SalesKpis, SalesProductType } from '@fit/types';
import { KpiStrip } from '../kpi-tile';
import type { IconName } from '@/components/ui';

/** The tiles, in reading order. `hint` marks the one that needs a qualifier. */
const TILES = [
  { key: 'netSales', hint: false, icon: 'card' },
  { key: 'refunded', hint: true, icon: 'retry' },
  { key: 'avgSale', hint: false, icon: 'tag' },
] as const satisfies readonly {
  key: keyof SalesKpis;
  hint: boolean;
  icon: IconName;
}[];

export function SalesKpiStrip({
  kpis,
  granularity,
  windowLabel,
  productType,
  money,
}: {
  kpis: SalesKpis;
  granularity: SalesGranularity;
  /** The window the response covers, named by the view; falls back to the rolling label. */
  windowLabel?: string;
  productType: SalesProductType;
  money: NumberFormatter;
}) {
  const t = useTranslations('admin.dashboard.sales');

  return (
    <KpiStrip
      tiles={TILES.map((tile) => ({
        icon: tile.icon,
        label: t(`kpi.${tile.key}`),
        // Money is carried in MINOR units; the strip shows major units.
        value: money.format(kpis[tile.key] / 100),
        hint: tile.hint ? t('refundedHint') : undefined,
        art: tile.key === 'netSales' ? 'c-terminal' : undefined,
      }))}
      caption={t('kpiCaption', {
        window: windowLabel ?? t(`window.${granularity}`),
        productType: t(`productType.${productType}`),
      })}
    />
  );
}
