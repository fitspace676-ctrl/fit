'use client';

import { useTranslations } from 'next-intl';
import { DashboardCard } from '../work-area';
import * as stylex from '@stylexjs/stylex';
import type { DashboardOverviewResponse } from '@fit/types';
import { EmptyState } from './format';
import { SplitBar, Dot, type BarTone } from '../charts';
import { CardHead } from '../card-title';

const styles = stylex.create({
  list: {
    listStyle: 'none',
    margin: 0,
    padding: 0,
    display: 'grid',
    gridTemplateColumns: {
      default: '1fr',
      '@media (min-width: 640px)': 'repeat(2, minmax(0, 1fr))',
    },
    columnGap: '2rem',
    rowGap: '0.625rem',
    marginTop: '1rem',
  },
  planRow: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: '0.75rem',
    fontSize: '0.875rem',
  },
  planName: {
    display: 'flex',
    minWidth: 0,
    alignItems: 'center',
    gap: '0.5rem',
    color: 'var(--color-text-secondary)',
  },
  truncate: {
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  planCount: {
    flexShrink: 0,
    fontFamily: 'var(--font-family-code)',
    fontVariantNumeric: 'tabular-nums',
    color: 'var(--color-text-primary)',
  },
});

/* -------------------------------------------------------------------------- */
/*  Plan mix                                                                   */
/* -------------------------------------------------------------------------- */

const PLAN_TONES: BarTone[] = ['a', 'b', 'c', 'mute', 'dim'];

export function PlanMixCard({ data }: { data: DashboardOverviewResponse }) {
  const t = useTranslations('admin.dashboard');
  const { total, plans } = data.planMix;

  return (
    <DashboardCard>
      <CardHead
        icon="ticket"
        title={t('planMix.title')}
        art="c-cardsfan"
        caption={
          data.planMix.active === undefined || data.planMix.frozen === undefined
            ? t('planMix.count', { total })
            : t('planMix.split', {
                total,
                active: data.planMix.active,
                frozen: data.planMix.frozen,
              })
        }
      />

      {plans.length === 0 || total === 0 ? (
        <EmptyState>{t('planMix.empty')}</EmptyState>
      ) : (
        <>
          <SplitBar
            ariaLabel={t('planMix.title')}
            parts={plans.map((plan, i) => ({
              pct: (plan.count / total) * 100,
              tone: PLAN_TONES[i % PLAN_TONES.length]!,
            }))}
          />
          <ul {...stylex.props(styles.list)}>
            {plans.map((plan, i) => (
              <li key={plan.planId ?? plan.name} {...stylex.props(styles.planRow)}>
                <span {...stylex.props(styles.planName)}>
                  <Dot tone={PLAN_TONES[i % PLAN_TONES.length]!} />
                  <span {...stylex.props(styles.truncate)}>{plan.name}</span>
                </span>
                <span {...stylex.props(styles.planCount)}>{plan.count}</span>
              </li>
            ))}
          </ul>
        </>
      )}
    </DashboardCard>
  );
}
