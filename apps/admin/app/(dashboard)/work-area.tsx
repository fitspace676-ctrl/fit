import type { ReactNode } from 'react';
import * as stylex from '@stylexjs/stylex';

const styles = stylex.create({
  area: {
    display: 'grid',
    alignItems: 'start',
    gap: '1rem',
    gridTemplateColumns: {
      default: 'minmax(0, 1fr)',
      '@media (min-width: 1024px)': 'minmax(0, 2.2fr) minmax(280px, 1fr)',
    },
  },
  column: { display: 'flex', flexDirection: 'column', minWidth: 0, gap: '1rem' },
  card: {
    position: 'relative',
    minWidth: 0,
    padding: '1.5rem',
    border: '1px solid var(--color-border)',
    borderRadius: 'var(--dashboard-radius-card)',
    backgroundColor: 'var(--color-background-surface)',
  },
});

/** Main column and rail; collapses in source order below 1024px. */
export function WorkArea({ main, rail }: { main: ReactNode; rail: ReactNode }) {
  return (
    <div {...stylex.props(styles.area)}>
      <div {...stylex.props(styles.column)}>{main}</div>
      <div {...stylex.props(styles.column)}>{rail}</div>
    </div>
  );
}

/** Standard card surface, and positioning context for CardHead art. */
export function DashboardCard({
  children,
  labelledBy,
}: {
  children: ReactNode;
  labelledBy?: string;
}) {
  return (
    <section aria-labelledby={labelledBy} {...stylex.props(styles.card)}>
      {children}
    </section>
  );
}
