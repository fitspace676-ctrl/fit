'use client';

import type { ReactNode } from 'react';
import * as stylex from '@stylexjs/stylex';
import { Icon, type IconName } from '@/components/ui';
import { DashboardArt, type DashboardArtName } from './dashboard-art';

const styles = stylex.create({
  cell: {
    position: 'relative',
    display: 'flex',
    flexDirection: 'column',
    minWidth: 0,
    minHeight: '8.25rem',
    overflow: 'hidden',
    padding: '1.25rem',
    border: '1px solid var(--color-border)',
    borderRadius: 'var(--dashboard-radius-card)',
    backgroundColor: 'var(--color-background-surface)',
  },
  hero: {
    borderColor: 'var(--dashboard-lead-border)',
    backgroundColor: 'var(--dashboard-lead-fill)',
    backgroundImage: 'var(--dashboard-lead-image)',
  },
  head: { position: 'relative', display: 'flex', alignItems: 'center', gap: '0.5rem' },
  glyph: { width: '1rem', height: '1rem', flexShrink: 0, color: 'var(--brand-ink)' },
  label: {
    fontSize: '0.8125rem',
    fontWeight: 500,
    lineHeight: 1.35,
    color: 'var(--color-text-secondary)',
  },
  figure: {
    position: 'relative',
    marginTop: 'auto',
    paddingTop: '1rem',
    display: 'flex',
    alignItems: 'flex-end',
    justifyContent: 'space-between',
    gap: '0.75rem',
  },
  value: {
    fontFamily: 'var(--font-family-heading)',
    fontSize: '1.75rem',
    lineHeight: 1,
    fontWeight: 800,
    letterSpacing: '-0.02em',
    fontVariantNumeric: 'tabular-nums',
    whiteSpace: 'nowrap',
    color: 'var(--color-text-primary)',
  },
  hint: {
    position: 'relative',
    marginTop: '0.5rem',
    fontSize: '0.75rem',
    lineHeight: 1.375,
    color: 'var(--color-text-secondary)',
  },
  heroInk: { color: 'var(--dashboard-lead-ink)' },
  heroMuted: { color: 'var(--dashboard-lead-muted)' },
  strip: {
    display: 'grid',
    gridTemplateColumns: {
      default: 'repeat(2, minmax(0, 1fr))',
      '@media (min-width: 1024px)': 'repeat(var(--dashboard-kpi-columns), minmax(0, 1fr))',
    },
    gap: '0.75rem',
  },
  caption: {
    margin: 0,
    marginTop: '0.75rem',
    fontSize: '0.75rem',
    lineHeight: 1.625,
    color: 'var(--color-text-tertiary, var(--color-text-secondary))',
  },
});
export interface KpiTileProps {
  icon: IconName;
  hero?: boolean;
  label: ReactNode;
  value: ReactNode;
  hint?: ReactNode;
  /** Compact Sparkline, or null when the API supplies no honest series. */
  sparkline?: ReactNode;
  art?: DashboardArtName;
}
export function KpiTile({ icon, hero, label, value, hint, sparkline, art }: KpiTileProps) {
  return (
    <div data-dashboard-kpi {...stylex.props(styles.cell, hero && styles.hero)}>
      {art && (
        <DashboardArt
          name={art}
          fade
          style={{
            position: 'absolute',
            right: -12,
            bottom: -12,
            width: 124,
            height: 124,
            opacity: hint || sparkline ? 0.5 : 1,
          }}
        />
      )}
      <span {...stylex.props(styles.head)}>
        <Icon name={icon} {...stylex.props(styles.glyph, hero && styles.heroInk)} />
        <span {...stylex.props(styles.label, hero && styles.heroInk)}>{label}</span>
      </span>
      <span {...stylex.props(styles.figure)}>
        <span {...stylex.props(styles.value)}>{value}</span>
        {sparkline}
      </span>
      {hint && <span {...stylex.props(styles.hint, hero && styles.heroMuted)}>{hint}</span>}
    </div>
  );
}

/** Independent cards, first tile leads; caption explains the API's reporting window. */
export function KpiStrip({ tiles, caption }: { tiles: KpiTileProps[]; caption?: ReactNode }) {
  return (
    <div>
      <div
        data-dashboard-kpi-strip
        data-odd={tiles.length % 2 === 1 || undefined}
        {...stylex.props(styles.strip)}
        style={{ '--dashboard-kpi-columns': tiles.length } as React.CSSProperties}
      >
        {tiles.map((tile, index) => (
          <KpiTile key={index} {...tile} hero={tile.hero ?? index === 0} />
        ))}
      </div>
      {caption && <p {...stylex.props(styles.caption)}>{caption}</p>}
    </div>
  );
}
