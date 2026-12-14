'use client';

import { useTranslations } from 'next-intl';
import { DashboardCard } from '../work-area';
import * as stylex from '@stylexjs/stylex';
import type { DashboardAlert, DashboardOverviewResponse } from '@fit/types';
import { Icon, type IconName } from '@/components/ui';
import { EmptyState, timeAgo } from './format';
import { CardTitle } from '../card-title';
import { DashboardArt } from '../dashboard-art';

const styles = stylex.create({
  head: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: '0.5rem',
    marginBottom: '1rem',
  },
  metaText: {
    display: 'grid',
    placeItems: 'center',
    height: '1.5rem',
    minWidth: '1.5rem',
    borderRadius: 'var(--radius-full)',
    paddingInline: '0.375rem',
    backgroundColor: 'var(--color-background-muted)',
    fontFamily: 'var(--font-family-code)',
    fontSize: '0.75rem',
    color: 'var(--color-text-secondary)',
  },
  list: {
    position: 'relative',
    paddingRight: '6rem',
    listStyle: 'none',
    margin: 0,
    paddingBlock: 0,
    paddingLeft: 0,
    display: 'flex',
    flexDirection: 'column',
    gap: '0.5rem',
  },
  alertRow: {
    display: 'flex',
    alignItems: 'flex-start',
    gap: '0.75rem',
  },
  alertIcon: {
    marginTop: '0.125rem',
    display: 'grid',
    height: '2rem',
    width: '2rem',
    flexShrink: 0,
    placeItems: 'center',
    borderRadius: 'var(--radius-element)',
  },
  alertToneSuccess: {
    backgroundColor: 'var(--brand-tint)',
    color: 'var(--color-text-accent)',
  },
  alertToneWarning: {
    backgroundColor: 'var(--brand-tint)',
    color: 'var(--brand-ink)',
  },
  alertToneError: {
    backgroundColor: 'var(--color-error-muted)',
    color: 'var(--color-error)',
  },
  smIcon: {
    width: '1rem',
    height: '1rem',
  },
  alertMain: {
    minWidth: 0,
    flex: 1,
  },
  alertTitle: {
    display: 'block',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    fontSize: '0.875rem',
    fontWeight: 600,
    color: 'var(--color-text-primary)',
  },
  alertDetail: {
    display: 'block',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    fontSize: '0.75rem',
    color: 'var(--color-text-secondary)',
  },
});

/* -------------------------------------------------------------------------- */
/*  Alerts                                                                     */
/* -------------------------------------------------------------------------- */

const ALERT_ICON: Record<DashboardAlert['kind'], IconName> = {
  payment: 'card',
  class_full: 'users',
  payment_failed: 'info',
};

const ALERT_TONE: Record<DashboardAlert['kind'], keyof typeof styles> = {
  payment: 'alertToneSuccess',
  class_full: 'alertToneWarning',
  payment_failed: 'alertToneError',
};

export function AlertsCard({ data }: { data: DashboardOverviewResponse }) {
  const t = useTranslations('admin.dashboard');
  const alerts = data.alerts;
  return (
    <DashboardCard>
      <div {...stylex.props(styles.head)}>
        <CardTitle icon="bell">{t('alerts.title')}</CardTitle>
        <span {...stylex.props(styles.metaText)}>{alerts.length}</span>
      </div>
      <DashboardArt
        name="c-bell"
        style={{ position: 'absolute', right: 20, bottom: 4, width: 84, height: 84 }}
      />
      {alerts.length === 0 ? (
        <EmptyState>{t('alerts.empty')}</EmptyState>
      ) : (
        <ul {...stylex.props(styles.list)}>
          {alerts.map((alert, i) => (
            <li key={`${alert.kind}-${i}`} {...stylex.props(styles.alertRow)}>
              <span {...stylex.props(styles.alertIcon, styles[ALERT_TONE[alert.kind]])}>
                <Icon name={ALERT_ICON[alert.kind]} {...stylex.props(styles.smIcon)} />
              </span>
              <span {...stylex.props(styles.alertMain)}>
                <span {...stylex.props(styles.alertTitle)}>{alert.title}</span>
                <span {...stylex.props(styles.alertDetail)}>
                  {alert.detail} · {timeAgo(t, alert.at)}
                </span>
              </span>
            </li>
          ))}
        </ul>
      )}
    </DashboardCard>
  );
}
