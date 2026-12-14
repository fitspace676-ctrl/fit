'use client';

// What is owed, gym-wide.
//
// NOT scoped to the tab's window, and the caption says so: a debt does not stop
// being owed because the chart is showing last week. This is the one card here
// whose numbers do not move when the granularity does.
//
// Overdue and failed are reported separately because they need different
// responses — an overdue invoice is chased, a failed charge is retried — and they
// deliberately OVERLAP: a failed charge can also be past its due date. Neither
// line claims to partition the total, which is why neither is rendered as a share
// of it.

import * as stylex from '@stylexjs/stylex';
import { DashboardCard } from '../work-area';
import { useTranslations } from 'next-intl';
import type { NumberFormatter } from '@fit/i18n';
import type { OutstandingInvoices } from '@fit/types';
import { EmptyState } from '../overview/format';
import { CardHead } from '../card-title';

const styles = stylex.create({
  total: {
    display: 'block',
    marginTop: '1.25rem',
    fontFamily: 'var(--font-family-heading)',
    fontSize: '2rem',
    lineHeight: 1,
    fontWeight: 800,
    letterSpacing: '-0.025em',
    fontVariantNumeric: 'tabular-nums',
    color: 'var(--color-text-primary)',
  },
  count: {
    display: 'block',
    marginTop: '0.5rem',
    fontSize: '0.875rem',
    color: 'var(--color-text-secondary)',
  },
  lines: {
    display: 'flex',
    flexDirection: 'column',
    gap: '0.5rem',
    marginTop: '1rem',
    paddingTop: '1rem',
    borderTop: '1px solid var(--color-border)',
  },
  debt: { fontSize: '0.875rem', color: 'var(--alert-ink)' },
});

export function OutstandingInvoicesCard({
  outstanding,
  money,
}: {
  outstanding: OutstandingInvoices;
  money: NumberFormatter;
}) {
  const t = useTranslations('admin.dashboard.revenue');

  return (
    <DashboardCard>
      <CardHead
        icon="file"
        art="c-clipboard"
        title={t('outstanding.title')}
        caption={t('outstanding.caption')}
      />

      {outstanding.count === 0 ? (
        <EmptyState>{t('outstanding.empty')}</EmptyState>
      ) : (
        <>
          <span {...stylex.props(styles.total)}>{money.format(outstanding.total / 100)}</span>
          <span {...stylex.props(styles.count)}>
            {t('outstanding.count', { count: outstanding.count })}
          </span>
          <div {...stylex.props(styles.lines)}>
            {outstanding.overdueCount > 0 ? (
              <span {...stylex.props(styles.debt)}>
                {t('outstanding.overdue', {
                  count: outstanding.overdueCount,
                  total: money.format(outstanding.overdueTotal / 100),
                })}
              </span>
            ) : null}
            {outstanding.failedCount > 0 ? (
              <span {...stylex.props(styles.debt)}>
                {t('outstanding.failed', {
                  count: outstanding.failedCount,
                  total: money.format(outstanding.failedTotal / 100),
                })}
              </span>
            ) : null}
          </div>
        </>
      )}
    </DashboardCard>
  );
}
