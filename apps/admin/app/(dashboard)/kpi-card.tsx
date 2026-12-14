import Link from 'next/link';
import type { ReactNode } from 'react';
import type { IconName } from '@/components/ui';
import { createNumberFormat, defaultLocale } from '@fit/i18n';
import { KpiTile } from './kpi-tile';
import type { DashboardArtName } from './dashboard-art';

/** Legacy numeric KPI contract; optional lead/art props share the new tile anatomy. */
export interface KpiCardProps {
  label: string;
  value: number;
  total: number;
  href?: string;
  icon?: IconName;
  hero?: boolean;
  art?: DashboardArtName;
  sparkline?: ReactNode;
}
export function KpiCard({
  label,
  value,
  total,
  href,
  icon = 'chart',
  hero,
  art,
  sparkline,
}: KpiCardProps) {
  const format = createNumberFormat(defaultLocale);
  const inactive = total - value;
  const inner = (
    <KpiTile
      icon={icon}
      label={label}
      value={format.format(value)}
      hero={hero}
      art={art}
      sparkline={sparkline}
      hint={`${format.format(total)} total${inactive > 0 ? ` · ${format.format(inactive)} inactive` : ''}`}
    />
  );
  return href ? <Link href={href}>{inner}</Link> : inner;
}
