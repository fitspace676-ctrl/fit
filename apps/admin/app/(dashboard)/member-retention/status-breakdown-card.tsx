'use client';

// The membership base split by billing state.
//
// All six states, not the four a dashboard obviously needs: `past-due` is a
// failed charge staff can still act on before it becomes a cancellation, and
// `canceled` (they left) is a different fact from `expired` (the billing ran out).
// A retention surface that merged those two would hide the distinction it exists
// to show.
//
// Nonempty states are shown in descending count order.

import * as stylex from '@stylexjs/stylex';
import { DashboardCard } from '../work-area';
import { SplitBar, Dot, type BarTone } from '../charts';
import { useLocale, useTranslations } from 'next-intl';
import type { MembershipStatus, MembershipStatusSlice } from '@fit/types';
import { createNumberFormat } from '@fit/i18n';
import { EmptyState } from '../overview/format';
import { CardHead } from '../card-title';

const styles = stylex.create({
  split: { marginTop: '1.25rem' },
  list: {
    listStyle: 'none',
    margin: 0,
    marginTop: '1.25rem',
    padding: 0,
    display: 'flex',
    flexDirection: 'column',
    gap: '0.75rem',
  },
  row: {
    display: 'grid',
    gridTemplateColumns: '0.5rem minmax(0, 1fr) auto 2.25rem',
    alignItems: 'center',
    columnGap: '0.625rem',
  },
  name: {
    minWidth: 0,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    fontSize: '0.875rem',
    color: 'var(--color-text-primary)',
  },
  count: {
    fontFamily: 'var(--font-family-code)',
    fontSize: '0.875rem',
    fontVariantNumeric: 'tabular-nums',
    color: 'var(--color-text-primary)',
  },
  share: {
    minWidth: '2.25rem',
    textAlign: 'end',
    fontFamily: 'var(--font-family-code)',
    fontSize: '0.75rem',
    fontVariantNumeric: 'tabular-nums',
    color: 'var(--color-text-secondary)',
  },
});

const STATUS_TONE: Record<MembershipStatus, BarTone> = {
  active: 'b',
  trial: 'a',
  upcoming: 'a',
  frozen: 'c',
  'past-due': 'bad',
  suspended: 'bad',
  canceled: 'mute',
  expired: 'dim',
};

export function StatusBreakdownCard({ slices }: { slices: MembershipStatusSlice[] }) {
  // The VIEWER's locale, not a fixed one: `en` groups as `12,345` and `ka` as
  // `12 345`, and formatting in `defaultLocale` put two different conventions on
  // one page for anyone not reading in Georgian.
  const count = createNumberFormat(useLocale());
  const t = useTranslations('admin.dashboard.members');

  const total = slices.reduce((sum, slice) => sum + slice.count, 0);
  const rows = [...slices].filter((slice) => slice.count > 0).sort((a, b) => b.count - a.count);
  const pct = (value: number) => (total === 0 ? 0 : Math.round((value / total) * 100));

  return (
    <DashboardCard>
      <CardHead
        icon="grid"
        art="c-badge"
        title={t('status.title')}
        caption={total > 0 ? t('status.caption', { total: count.format(total) }) : undefined}
      />
      {total === 0 ? (
        <EmptyState>{t('status.empty')}</EmptyState>
      ) : (
        <>
          <div {...stylex.props(styles.split)}>
            <SplitBar
              ariaLabel={rows
                .map((slice) => `${t(`status.name.${slice.status}`)} ${pct(slice.count)}%`)
                .join(', ')}
              parts={rows.map((slice) => ({
                pct: (slice.count / total) * 100,
                tone: STATUS_TONE[slice.status],
              }))}
            />
          </div>
          <ul {...stylex.props(styles.list)}>
            {rows.map((slice) => (
              <li key={slice.status} {...stylex.props(styles.row)}>
                <Dot tone={STATUS_TONE[slice.status]} />
                <span {...stylex.props(styles.name)}>{t(`status.name.${slice.status}`)}</span>
                <span {...stylex.props(styles.count)}>{count.format(slice.count)}</span>
                <span {...stylex.props(styles.share)}>{pct(slice.count)}%</span>
              </li>
            ))}
          </ul>
        </>
      )}
    </DashboardCard>
  );
}
