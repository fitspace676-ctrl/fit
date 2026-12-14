'use client';

import { useGymTimeZone } from '@/components/gym-timezone';
import { useLocale, useTranslations } from 'next-intl';
import { DashboardCard } from '../work-area';
import * as stylex from '@stylexjs/stylex';
import type { DashboardOverviewResponse } from '@fit/types';
import { EmptyState, formatTime } from './format';
import { CardTitle } from '../card-title';
import { DashboardArt } from '../dashboard-art';

const styles = stylex.create({
  list: {
    listStyle: 'none',
    margin: 0,
    marginTop: '1rem',
    padding: 0,
    display: 'flex',
    flexDirection: 'column',
    gap: 0,
  },
  fillOk: { color: 'var(--color-text-accent)' },
  // Nobody booked yet is not news; it should not wear the accent.
  fillNone: { color: 'var(--color-text-secondary)' },
  scheduleRow: {
    display: 'flex',
    alignItems: 'center',
    gap: '0.75rem',
    borderBottomWidth: '1px',
    borderBottomStyle: 'solid',
    borderBottomColor: 'var(--color-border)',
    ':last-child': { borderBottomWidth: 0 },
    paddingBlock: '0.875rem',
  },
  scheduleTime: {
    width: '3rem',
    flexShrink: 0,
    fontFamily: 'var(--font-family-code)',
    fontSize: '0.75rem',
    fontVariantNumeric: 'tabular-nums',
    color: 'var(--color-text-secondary)',
  },
  scheduleMain: {
    minWidth: 0,
    flex: 1,
  },
  scheduleTitle: {
    display: 'block',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    fontSize: '0.875rem',
    fontWeight: 600,
    color: 'var(--color-text-primary)',
  },
  scheduleSub: {
    display: 'block',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    fontSize: '0.75rem',
    color: 'var(--color-text-secondary)',
  },
  scheduleRight: {
    flexShrink: 0,
    width: { default: '7rem', '@media (min-width: 640px)': '11rem' },
    display: 'grid',
    gridTemplateColumns: '1fr auto',
    alignItems: 'baseline',
    gap: '0.375rem',
  },
  scheduleCount: {
    gridColumn: 2,
    gridRow: 1,
    display: 'block',
    fontFamily: 'var(--font-family-code)',
    fontSize: '0.875rem',
    fontVariantNumeric: 'tabular-nums',
    color: 'var(--color-text-primary)',
  },
  // How full the class is, as a bar the eye can compare down the list.
  fillTrack: {
    gridColumn: '1 / -1',
    gridRow: 2,
    display: 'block',
    width: '100%',
    height: '0.375rem',
    marginTop: '0.375rem',
    marginInlineStart: 'auto',
    overflow: 'hidden',
    borderRadius: 'var(--radius-full)',
    backgroundColor: 'var(--color-background-muted)',
  },
  fillBar: {
    display: 'block',
    height: '100%',
    borderRadius: 'var(--radius-full)',
    backgroundColor: 'var(--chart-series-1)',
  },
  scheduleFill: {
    gridColumn: 1,
    gridRow: 1,
    display: 'block',
    fontFamily: 'var(--font-family-code)',
    fontSize: '0.625rem',
    fontVariantNumeric: 'tabular-nums',
  },
});

/* -------------------------------------------------------------------------- */
/*  Today's schedule                                                          */
/* -------------------------------------------------------------------------- */

export function ScheduleCard({ data }: { data: DashboardOverviewResponse }) {
  const t = useTranslations('admin.dashboard');
  const locale = useLocale();
  const timeZone = useGymTimeZone();
  const rows = data.todaysSchedule;

  return (
    <DashboardCard>
      <CardTitle icon="calendar">{t('schedule.title')}</CardTitle>
      <DashboardArt
        name="c-calendar"
        style={{ position: 'absolute', right: 20, top: 12, width: 68, height: 68 }}
      />
      {rows.length === 0 ? (
        <EmptyState>{t('schedule.empty')}</EmptyState>
      ) : (
        <ul {...stylex.props(styles.list)}>
          {rows.map((row, i) => {
            const fill = row.capacity > 0 ? Math.round((row.booked / row.capacity) * 100) : 0;
            const fillTone = fill === 0 ? styles.fillNone : styles.fillOk;
            return (
              <li key={`${row.startsAt}-${i}`} {...stylex.props(styles.scheduleRow)}>
                <span {...stylex.props(styles.scheduleTime)}>
                  {formatTime(locale, row.startsAt, timeZone)}
                </span>
                <span {...stylex.props(styles.scheduleMain)}>
                  <span {...stylex.props(styles.scheduleTitle)}>{row.title}</span>
                  <span {...stylex.props(styles.scheduleSub)}>
                    {row.trainerName ?? t('schedule.unassigned')}
                  </span>
                </span>
                <span {...stylex.props(styles.scheduleRight)}>
                  <span {...stylex.props(styles.scheduleCount)}>
                    {row.booked}/{row.capacity}
                  </span>
                  <span {...stylex.props(styles.fillTrack, fillTone)} aria-hidden>
                    <span
                      {...stylex.props(styles.fillBar)}
                      style={{ width: `${Math.min(100, Math.max(0, fill))}%` }}
                    />
                  </span>
                  <span {...stylex.props(styles.scheduleFill, fillTone)}>
                    {t('schedule.full', { fill })}
                  </span>
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </DashboardCard>
  );
}
