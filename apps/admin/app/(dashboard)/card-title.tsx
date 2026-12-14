'use client';

import type { ReactNode } from 'react';
import * as stylex from '@stylexjs/stylex';
import { Icon, type IconName } from '@/components/ui';
import { DashboardArt, type DashboardArtName } from './dashboard-art';

const styles = stylex.create({
  reserved: { minHeight: '3.25rem', paddingRight: '5rem' },
  caption: {
    margin: 0,
    marginTop: '0.5rem',
    fontSize: '0.75rem',
    lineHeight: 1.625,
    color: 'var(--color-text-secondary)',
  },
  controls: {
    marginTop: '1rem',
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: '0.5rem',
  },
  title: {
    display: 'flex',
    alignItems: 'center',
    gap: '0.625rem',
    margin: 0,
    fontFamily: 'var(--font-family-heading)',
    fontSize: '0.9375rem',
    fontWeight: 600,
    lineHeight: 1.375,
    letterSpacing: '-0.005em',
    color: 'var(--color-text-primary)',
  },
  spaced: {
    marginBottom: '1rem',
  },
  chip: {
    flexShrink: 0,
    display: 'grid',
    placeItems: 'center',
    width: '2rem',
    height: '2rem',
    borderRadius: 'var(--dashboard-radius-field)',
    color: 'var(--brand-ink)',
    backgroundColor: 'var(--brand-tint)',
  },
  glyph: {
    width: '1rem',
    height: '1rem',
  },
});

/** A dashboard card's heading: a brand-tinted glyph tile, then the title. */
export function CardTitle({
  icon,
  spaced,
  children,
}: {
  icon: IconName;
  /** Adds the gap below when the title stands alone rather than in a header row. */
  spaced?: boolean;
  children: ReactNode;
}) {
  return (
    <h2 {...stylex.props(styles.title, spaced && styles.spaced)}>
      <span aria-hidden {...stylex.props(styles.chip)}>
        <Icon name={icon} {...stylex.props(styles.glyph)} />
      </span>
      {children}
    </h2>
  );
}

export interface CardHeadProps {
  icon: IconName;
  title: ReactNode;
  caption?: ReactNode;
  art?: DashboardArtName;
  /** Controls get their own row below the caption. Parent card must be relative. */
  children?: ReactNode;
}
export function CardHead({ icon, title, caption, art, children }: CardHeadProps) {
  return (
    <div>
      {art && (
        <DashboardArt
          name={art}
          style={{ position: 'absolute', right: 16, top: 12, width: 76, height: 76 }}
        />
      )}
      <div {...stylex.props(art && styles.reserved)}>
        <CardTitle icon={icon}>{title}</CardTitle>
        {caption && <p {...stylex.props(styles.caption)}>{caption}</p>}
      </div>
      {children && <div {...stylex.props(styles.controls)}>{children}</div>}
    </div>
  );
}
