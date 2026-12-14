'use client';

// Five member metrics in the dashboard's shared KPI strip.
//
// Four tiles are counts and one is money, which is the only thing to get right
// here: `avgLtv` arrives in MINOR units and divides by 100; the counts do not.
//
// The caption carries the qualifier LTV needs. "Avg LTV" beside four counts
// reads as a forward-looking number; it is not — it is the money actually taken
// per member so far, and the caption says so.

import { useLocale, useTranslations } from 'next-intl';
import { createNumberFormat } from '@fit/i18n';
import type { NumberFormatter } from '@fit/i18n';
import type { DashboardMembersResponse, MembersGranularity, MembersKpis } from '@fit/types';
import { Sparkline } from '../charts';
import { KpiStrip } from '../kpi-tile';
import type { IconName } from '@/components/ui';

/** The tiles, in reading order. `money` marks the one carried in MINOR units. */
// Active and frozen side by side: active is the overview's figure, and active +
// frozen is the plan mix's "paying members".
const TILES = [
  { key: 'activeMembers', money: false, icon: 'users' },
  { key: 'frozenMembers', money: false, icon: 'clock' },
  { key: 'newSignups', money: false, icon: 'user' },
  { key: 'churned', money: false, icon: 'logout' },
  { key: 'avgLtv', money: true, icon: 'award' },
] as const satisfies readonly {
  key: keyof MembersKpis;
  money: boolean;
  icon: IconName;
}[];

/**
 * The series behind each tile — where one honestly exists.
 *
 * `avgLtv` gets none. It is money taken per member over the member's whole life,
 * averaged across the base; the payload carries no per-bucket history of it, and
 * nothing else here is a stand-in. A borrowed curve under a number is worse than
 * no curve.
 */
function tileSeries(key: keyof MembersKpis, data: DashboardMembersResponse) {
  switch (key) {
    case 'activeMembers':
      return data.activeOverTime.map((p) => p.value);
    case 'newSignups':
      return data.signupsVsChurn.map((p) => p.signups);
    case 'churned':
      return data.signupsVsChurn.map((p) => p.churned);
    default:
      return null;
  }
}

export function MembersKpiStrip({
  data,
  granularity,
  windowLabel,
  money,
}: {
  data: DashboardMembersResponse;
  granularity: MembersGranularity;
  /** The window the response covers, named by the view; falls back to the rolling label. */
  windowLabel?: string;
  money: NumberFormatter;
}) {
  const t = useTranslations('admin.dashboard.members');
  // The VIEWER's locale, not a fixed one — see `status-breakdown-card.tsx`.
  const count = createNumberFormat(useLocale());
  const kpis = data.kpis;

  return (
    <KpiStrip
      tiles={TILES.map((tile) => {
        const series = tileSeries(tile.key, data);
        return {
          icon: tile.icon,
          label: t(`kpi.${tile.key}`),
          value: tile.money ? money.format(kpis[tile.key] / 100) : count.format(kpis[tile.key]),
          art: tile.key === 'activeMembers' ? 'c-members' : undefined,
          sparkline: series && <Sparkline values={series} />,
        };
      })}
      caption={t('kpiCaption', { window: windowLabel ?? t(`window.${granularity}`) })}
    />
  );
}
