'use client';

import { useLocale, useTranslations } from 'next-intl';
import { createNumberFormat } from '@fit/i18n';
import * as stylex from '@stylexjs/stylex';
import type { DashboardOverviewResponse } from '@fit/types';
import { DashboardCard } from '../work-area';
import { CardTitle } from '../card-title';
import { DashboardArt } from '../dashboard-art';
import { LiveNowPill, RecentCheckInsBody } from './recent-cards';
import { DeltaChip } from './metric-strip';

const styles = stylex.create({
  head: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.75rem' },
  body: {
    display: 'grid',
    gap: '1.5rem',
    marginTop: '1.5rem',
    gridTemplateColumns: {
      default: 'minmax(0, 1fr)',
      '@media (min-width: 768px)': '264px minmax(0, 1fr)',
    },
  },
  ringRow: { display: 'flex', alignItems: 'center', justifyContent: 'space-between' },
  ring: { position: 'relative', width: '136px', height: '136px', flexShrink: 0 },
  ringValue: {
    position: 'absolute',
    inset: 0,
    display: 'grid',
    placeContent: 'center',
    fontSize: '2.5rem',
    fontWeight: 800,
    fontVariantNumeric: 'tabular-nums',
    color: 'var(--color-text-primary)',
  },
  title: {
    margin: 0,
    marginTop: '1rem',
    fontSize: '0.875rem',
    fontWeight: 600,
    color: 'var(--color-text-primary)',
  },
  caption: {
    margin: 0,
    marginTop: '0.25rem',
    fontSize: '0.75rem',
    color: 'var(--color-text-secondary)',
  },
  areas: {
    listStyle: 'none',
    margin: 0,
    marginTop: '0.75rem',
    padding: 0,
    display: 'flex',
    flexDirection: 'column',
    gap: '0.75rem',
  },
  areaHead: {
    display: 'flex',
    justifyContent: 'space-between',
    gap: '0.5rem',
    fontSize: '0.75rem',
    color: 'var(--color-text-secondary)',
  },
  track: {
    display: 'block',
    height: '0.375rem',
    marginTop: '0.375rem',
    overflow: 'hidden',
    borderRadius: 'var(--radius-full)',
    backgroundColor: 'var(--color-border)',
  },
  bar: {
    display: 'block',
    height: '100%',
    borderRadius: 'var(--radius-full)',
    backgroundColor: 'var(--chart-series-2)',
  },
  today: { marginTop: '1rem', paddingTop: '1rem', borderTop: '1px solid var(--color-border)' },
  total: { display: 'flex', alignItems: 'center', gap: '0.5rem', marginTop: '0.375rem' },
  value: {
    fontSize: '1.875rem',
    lineHeight: 1,
    fontWeight: 800,
    fontVariantNumeric: 'tabular-nums',
    color: 'var(--color-text-primary)',
  },
});

export function InGymNow({
  data,
  recordsExits = false,
}: {
  data: DashboardOverviewResponse;
  recordsExits?: boolean;
}) {
  const t = useTranslations('admin.dashboard');
  const count = createNumberFormat(useLocale());
  const { current, areas } = data.inGymNow;
  return (
    <DashboardCard>
      <div {...stylex.props(styles.head)}>
        <CardTitle icon="qr">{t('recentCheckIns.title')}</CardTitle>
        <LiveNowPill />
      </div>
      <div {...stylex.props(styles.body)}>
        <div>
          <div {...stylex.props(styles.ringRow)}>
            {/* The API supplies occupancy, not capacity. A neutral ring must not imply a percentage. */}
            <div {...stylex.props(styles.ring)}>
              <svg viewBox="0 0 136 136" aria-hidden="true">
                <circle
                  cx="68"
                  cy="68"
                  r="58"
                  fill="none"
                  strokeWidth="10"
                  stroke="var(--color-border)"
                />
              </svg>
              <span {...stylex.props(styles.ringValue)}>{count.format(current)}</span>
            </div>
            <DashboardArt name="c-turnstile" style={{ width: 112, height: 136 }} />
          </div>
          <p {...stylex.props(styles.title)}>{t('inGymNow.title')}</p>
          <p {...stylex.props(styles.caption)}>
            {recordsExits
              ? t('inGymNow.untilExit')
              : current === 0
                ? t('inGymNow.quiet')
                : t('inGymNow.caption', { count: current })}
          </p>
          {areas.length > 1 && (
            <ul {...stylex.props(styles.areas)}>
              {areas.map((area) => (
                <li key={area.name}>
                  <div {...stylex.props(styles.areaHead)}>
                    <span>{area.name}</span>
                    <span>{count.format(area.occupancy)}</span>
                  </div>
                  <span {...stylex.props(styles.track)} aria-hidden="true">
                    <span
                      {...stylex.props(styles.bar)}
                      style={{
                        width: `${Math.min(100, (area.occupancy / Math.max(current, 1)) * 100)}%`,
                      }}
                    />
                  </span>
                </li>
              ))}
            </ul>
          )}
          <div {...stylex.props(styles.today)}>
            <p {...stylex.props(styles.caption)}>{t('kpi.checkIns')}</p>
            <div {...stylex.props(styles.total)}>
              <span {...stylex.props(styles.value)}>
                {count.format(data.kpis.checkInsToday.value)}
              </span>
              <DeltaChip kpi={data.kpis.checkInsToday} />
            </div>
          </div>
        </div>
        <RecentCheckInsBody data={data} />
      </div>
    </DashboardCard>
  );
}
