'use client';

import { useTranslations } from 'next-intl';
import type { NumberFormatter } from '@fit/i18n';
import * as stylex from '@stylexjs/stylex';
import type { DashboardOverviewResponse, DashboardRange } from '@fit/types';
import { EmptyState } from './format';
import { CardTitle } from '../card-title';
import { DashboardCard } from '../work-area';
import { DashboardArt } from '../dashboard-art';
import { DashboardSegmented } from '../dashboard-controls';
import { ColumnChart } from '../column-chart';

const RANGE_VALUES = ['7d', '30d', '12w'] as const satisfies readonly DashboardRange[];
const WEEKDAY_KEYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const;
const styles = stylex.create({
  head: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: '0.75rem',
  },
  summary: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'flex-end',
    justifyContent: 'space-between',
    gap: '1rem',
    marginTop: '1.25rem',
    marginBottom: 0,
  },
  total: {
    fontSize: '2.25rem',
    fontWeight: 800,
    lineHeight: 1,
    letterSpacing: '-0.025em',
    fontVariantNumeric: 'tabular-nums',
    color: 'var(--color-text-primary)',
  },
  caption: {
    margin: 0,
    marginTop: '0.5rem',
    fontSize: '0.75rem',
    color: 'var(--color-text-secondary)',
  },
  stats: { display: 'flex', gap: '1.5rem', textAlign: 'right', margin: 0 },
  statLabel: { fontSize: '0.75rem', color: 'var(--color-text-secondary)' },
  statValue: {
    margin: 0,
    marginTop: '0.25rem',
    fontSize: '1rem',
    fontWeight: 700,
    fontVariantNumeric: 'tabular-nums',
    color: 'var(--color-text-primary)',
  },
  art: {
    display: { default: 'none', '@media (min-width: 640px)': 'block' },
    position: 'absolute',
    left: '252px',
    top: '64px',
    width: '80px',
    height: '80px',
  },
});

export function RevenueCard({
  data,
  money,
  onSelectRange,
  disabled,
}: {
  data: DashboardOverviewResponse;
  money: NumberFormatter;
  onSelectRange: (next: DashboardRange) => void;
  disabled: boolean;
}) {
  const t = useTranslations('admin.dashboard');
  const range = data.revenue.range;
  const columns = data.revenue.series.map((p) => ({ label: p.date, value: (p.value ?? 0) / 100 }));
  function dayLabel(key: string) {
    const date = new Date(`${key}T00:00:00.000Z`);
    return range === '7d'
      ? t(`weekdays.${WEEKDAY_KEYS[date.getUTCDay()]}`)
      : `${String(date.getUTCDate()).padStart(2, '0')}.${String(date.getUTCMonth() + 1).padStart(2, '0')}`;
  }
  const hasData = columns.some((c) => c.value > 0);
  const average = columns.length > 0 ? data.revenue.total / 100 / columns.length : 0;
  const peak = columns.reduce((best, c) => (c.value > best.value ? c : best), {
    value: 0,
    label: '',
  });
  return (
    <DashboardCard>
      <div {...stylex.props(styles.head)}>
        <CardTitle icon="chart">{t('revenueCard.title')}</CardTitle>
        <DashboardSegmented
          label={t('revenueCard.rangeAria')}
          value={range}
          onChange={onSelectRange}
          disabled={disabled}
          options={RANGE_VALUES.map((value) => ({ value, label: t(`ranges.${value}`) }))}
        />
      </div>
      <DashboardArt name="c-banknotes" {...stylex.props(styles.art)} />
      <div {...stylex.props(styles.summary)}>
        <div>
          <span {...stylex.props(styles.total)}>{money.format(data.revenue.total / 100)}</span>
          <p {...stylex.props(styles.caption)}>{t(rangeCaptionKey(range))}</p>
        </div>
        {hasData && (
          <dl {...stylex.props(styles.stats)}>
            <div>
              <dt {...stylex.props(styles.statLabel)}>{t('revenueCard.average')}</dt>
              <dd {...stylex.props(styles.statValue)}>{money.format(average)}</dd>
            </div>
            <div>
              <dt {...stylex.props(styles.statLabel)}>
                {t('revenueCard.peak')} · {dayLabel(peak.label)}
              </dt>
              <dd {...stylex.props(styles.statValue)}>{money.format(peak.value)}</dd>
            </div>
          </dl>
        )}
      </div>
      {hasData ? (
        <ColumnChart
          data={columns}
          formatValue={(value) => money.format(value)}
          formatLabel={dayLabel}
          ariaLabel={t('revenueCard.chartAria')}
          valueName={t('revenueCard.title')}
          height={160}
          labelAll
          formatShort={(value) => String(Math.round(value))}
        />
      ) : (
        <EmptyState>{t('revenueCard.empty')}</EmptyState>
      )}
    </DashboardCard>
  );
}

function rangeCaptionKey(range: DashboardRange): string {
  switch (range) {
    case '7d':
      return 'revenueCard.range7d';
    case '30d':
      return 'revenueCard.range30d';
    case '12w':
      return 'revenueCard.range12w';
  }
}
