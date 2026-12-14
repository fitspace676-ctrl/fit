'use client';

import { useMemo } from 'react';
import * as stylex from '@stylexjs/stylex';
import { useLocale, useTranslations } from 'next-intl';
import { createNumberFormat } from '@fit/i18n';
import type { DashboardKpi, DashboardOverviewResponse } from '@fit/types';
import { Icon } from '@/components/ui';
import { DashboardArt } from '../dashboard-art';

const styles = stylex.create({
  strip: {
    display: 'grid',
    gridTemplateColumns: {
      default: 'repeat(2, minmax(0, 1fr))',
      '@media (min-width: 640px)': 'repeat(3, minmax(0, 1fr))',
      '@media (min-width: 1024px)': 'repeat(6, minmax(0, 1fr))',
    },
    rowGap: '1.25rem',
    paddingBlock: '1rem',
    border: '1px solid var(--color-border)',
    borderRadius: 'var(--dashboard-radius-card)',
    backgroundColor: 'var(--color-background-surface)',
  },
  cell: {
    display: 'flex',
    flexDirection: 'column',
    gap: '0.375rem',
    paddingInline: '1rem',
    '@media (min-width: 1024px)': {
      ':not(:first-child)': { borderLeft: '1px solid var(--color-border)' },
    },
  },
  label: {
    fontSize: '0.75rem',
    lineHeight: 1.35,
    minHeight: '2.6em',
    color: 'var(--color-text-secondary)',
  },
  value: {
    fontSize: '1.25rem',
    fontWeight: 700,
    fontVariantNumeric: 'tabular-nums',
    color: 'var(--color-text-primary)',
  },
  valueAlert: { color: 'var(--alert-ink)' },
  valueWarn: { color: 'var(--brand-ink)' },
  tiles: { display: 'flex', flexDirection: 'column', gap: '1rem', minWidth: 0 },
  tile: {
    position: 'relative',
    display: 'flex',
    flex: 1,
    flexDirection: 'column',
    justifyContent: 'space-between',
    overflow: 'hidden',
    padding: '1.5rem',
    minHeight: '12.5rem',
    border: '1px solid var(--color-border)',
    borderRadius: 'var(--dashboard-radius-card)',
    backgroundColor: 'var(--color-background-surface)',
  },
  hero: {
    borderColor: 'var(--dashboard-lead-border)',
    backgroundColor: 'var(--dashboard-lead-fill)',
    backgroundImage: 'var(--dashboard-lead-image)',
  },
  head: {
    position: 'relative',
    display: 'flex',
    alignItems: 'center',
    gap: '0.5rem',
    fontSize: '0.8125rem',
    fontWeight: 500,
    color: 'var(--color-text-secondary)',
  },
  glyph: { width: '1rem', height: '1rem', color: 'var(--brand-ink)' },
  figure: {
    position: 'relative',
    marginTop: '1.5rem',
    display: 'flex',
    flexDirection: 'column',
    gap: '0.75rem',
    alignItems: 'flex-start',
  },
  money: {
    fontSize: '2rem',
    fontWeight: 800,
    lineHeight: 1,
    letterSpacing: '-0.025em',
    fontVariantNumeric: 'tabular-nums',
    color: 'var(--color-text-primary)',
  },
  leadMoney: { fontSize: '2.75rem' },
  heroMuted: { color: 'var(--dashboard-lead-muted)' },
  foot: { fontSize: '0.6875rem', color: 'var(--color-text-disabled)' },
  delta: {
    alignSelf: 'flex-start',
    display: 'inline-flex',
    alignItems: 'center',
    gap: '0.25rem',
    borderRadius: 'var(--radius-full)',
    paddingInline: '0.4375rem',
    paddingBlock: '0.125rem',
    fontFamily: 'var(--font-family-code)',
    fontSize: '0.6875rem',
    fontWeight: 600,
    fontVariantNumeric: 'tabular-nums',
  },
  deltaUp: { color: 'var(--brand-ink)', backgroundColor: 'var(--brand-tint)' },
  deltaDown: { color: 'var(--alert-ink)', backgroundColor: 'var(--alert-tint)' },
  heroDelta: {
    color: 'var(--dashboard-lead-ink)',
    backgroundColor: 'color-mix(in srgb, var(--dashboard-lead-ink) 14%, transparent)',
  },
});

export function RevenueTiles({ data }: { data: DashboardOverviewResponse }) {
  const t = useTranslations('admin.dashboard');
  const locale = useLocale();
  const money = useMemo(
    () =>
      createNumberFormat(locale, {
        style: 'currency',
        currency: data.currency,
        maximumFractionDigits: 0,
      }),
    [locale, data.currency],
  );
  return (
    <div {...stylex.props(styles.tiles)}>
      {[
        { key: 'kpi.revenue', kpi: data.kpis.todaysRevenue, hero: true },
        {
          key: 'secondaryKpi.revenueThisMonth',
          kpi: data.secondaryKpis.revenueThisMonth,
          hero: false,
        },
      ].map(({ key, kpi, hero }) => (
        <section key={key} {...stylex.props(styles.tile, hero && styles.hero)}>
          <DashboardArt
            name={hero ? 'c-coins' : 'c-wallet'}
            style={{
              position: 'absolute',
              right: hero ? -8 : 12,
              bottom: hero ? -8 : -4,
              width: hero ? 168 : 124,
              height: hero ? 168 : 124,
            }}
          />
          <span {...stylex.props(styles.head, hero && styles.heroMuted)}>
            <Icon name={hero ? 'card' : 'chart'} {...stylex.props(styles.glyph)} />
            {t(key)}
          </span>
          <div {...stylex.props(styles.figure)}>
            <span {...stylex.props(styles.money, hero && styles.leadMoney)}>
              {money.format(kpi.value / 100)}
            </span>
            <DeltaChip kpi={kpi} hero={hero} />
          </div>
        </section>
      ))}
    </div>
  );
}

export function MetricStrip({ data }: { data: DashboardOverviewResponse }) {
  const t = useTranslations('admin.dashboard');
  const locale = useLocale();
  const count = useMemo(() => createNumberFormat(locale), [locale]);
  return (
    <div role="group" aria-label={t('metrics.aria')} {...stylex.props(styles.strip)}>
      <div {...stylex.props(styles.cell)}>
        <span {...stylex.props(styles.label)}>{t('kpi.newMembers')}</span>
        <span {...stylex.props(styles.value)}>{count.format(data.kpis.newMembers7d.value)}</span>
        <DeltaChip kpi={data.kpis.newMembers7d} />
      </div>
      {[
        { key: 'activeMembers', value: data.secondaryKpis.activeMembers },
        {
          key: 'overduePayments',
          value: data.secondaryKpis.overduePayments,
          tone: 'valueAlert' as const,
        },
        { key: 'classes', value: data.secondaryKpis.classesToday, hint: true },
        {
          key: 'expiringSoon',
          value: data.secondaryKpis.expiringSoon,
          hint: true,
          tone: 'valueWarn' as const,
        },
        {
          key: 'renewalsDue',
          value: data.secondaryKpis.renewalsDue,
          hint: true,
          tone: 'valueWarn' as const,
        },
      ].map((tile) => (
        <div key={tile.key} {...stylex.props(styles.cell)}>
          <span {...stylex.props(styles.label)}>{t(`secondaryKpi.${tile.key}`)}</span>
          <span {...stylex.props(styles.value, tile.value > 0 && tile.tone && styles[tile.tone])}>
            {count.format(tile.value)}
          </span>
          {tile.hint && (
            <span {...stylex.props(styles.foot)}>
              {t(
                tile.key === 'classes'
                  ? 'secondaryKpi.classesTodayHint'
                  : `secondaryKpi.${tile.key}Hint`,
              )}
            </span>
          )}
        </div>
      ))}
    </div>
  );
}

export function DeltaChip({ kpi, hero }: { kpi: DashboardKpi; hero?: boolean }) {
  const t = useTranslations('admin.dashboard');
  if (kpi.deltaPct === null) {
    return (
      <span {...stylex.props(styles.foot, hero && styles.heroMuted)}>{t('kpi.noPriorData')}</span>
    );
  }
  const good = kpi.deltaPct >= 0;
  return (
    <span
      {...stylex.props(
        styles.delta,
        good ? styles.deltaUp : styles.deltaDown,
        hero && styles.heroDelta,
      )}
    >
      <span aria-hidden="true">{good ? '▲' : '▼'}</span>
      {Math.abs(kpi.deltaPct)}%
    </span>
  );
}
