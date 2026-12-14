'use client';

import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import * as stylex from '@stylexjs/stylex';
import { useLocale } from 'next-intl';
import { createDateTimeFormat } from '@fit/i18n';

const styles = stylex.create({
  popover: {
    position: 'absolute',
    right: 0,
    top: '100%',
    zIndex: 20,
    marginTop: '0.5rem',
    width: '19rem',
    maxWidth: 'calc(100vw - 2.5rem)',
    padding: '1rem',
    border: '1px solid var(--color-border-emphasized)',
    borderRadius: 'var(--dashboard-radius-card)',
    backgroundColor: 'var(--color-background-popover)',
    boxShadow: 'var(--dashboard-shadow-pop)',
  },
  header: { display: 'flex', alignItems: 'center', justifyContent: 'space-between' },
  nav: {
    display: 'grid',
    placeItems: 'center',
    minWidth: '2rem',
    height: '2rem',
    paddingInline: '0.5rem',
    borderWidth: 0,
    borderRadius: 'var(--dashboard-radius-field)',
    backgroundColor: 'transparent',
    fontFamily: 'inherit',
    fontSize: '0.875rem',
    fontWeight: 600,
    color: 'var(--color-text-primary)',
    cursor: 'pointer',
    ':hover': { backgroundColor: 'var(--color-background-muted)' },
    ':focus-visible': { outline: '2px solid var(--brand-ink)' },
  },
  days: { display: 'grid', gridTemplateColumns: 'repeat(7, minmax(0, 1fr))', marginTop: '0.75rem' },
  choices: {
    display: 'grid',
    gridTemplateColumns: 'repeat(3, minmax(0, 1fr))',
    gap: '0.375rem',
    marginTop: '0.75rem',
  },
  weekday: {
    paddingBottom: '0.5rem',
    textAlign: 'center',
    fontSize: '0.6875rem',
    color: 'var(--color-text-secondary)',
  },
  day: {
    display: 'grid',
    placeItems: 'center',
    height: '2.25rem',
    padding: 0,
    borderWidth: 0,
    backgroundColor: 'transparent',
    color: 'var(--color-text-primary)',
    cursor: 'pointer',
    ':focus-visible': { outline: '2px solid var(--brand-ink)', outlineOffset: '-2px' },
  },
  number: {
    display: 'grid',
    placeItems: 'center',
    width: '2.25rem',
    height: '2.25rem',
    borderRadius: 'var(--radius-full)',
    fontFamily: 'var(--font-family-code)',
    fontSize: '0.75rem',
    fontVariantNumeric: 'tabular-nums',
    ':hover': { backgroundColor: 'var(--color-background-muted)' },
  },
  inside: { backgroundColor: 'var(--dashboard-range-fill)' },
  start: {
    borderStartStartRadius: 'var(--radius-full)',
    borderEndStartRadius: 'var(--radius-full)',
  },
  end: { borderStartEndRadius: 'var(--radius-full)', borderEndEndRadius: 'var(--radius-full)' },
  edge: {
    backgroundColor: 'var(--dashboard-range-edge)',
    color: 'var(--dashboard-range-ink)',
    fontWeight: 600,
    ':hover': { backgroundColor: 'var(--dashboard-range-edge)' },
  },
  choice: {
    height: '2.75rem',
    borderRadius: 'var(--dashboard-radius-field)',
    fontFamily: 'inherit',
    fontSize: '0.8125rem',
  },
  footer: {
    margin: 0,
    marginTop: '0.75rem',
    paddingTop: '0.75rem',
    borderTop: '1px solid var(--color-border)',
    fontSize: '0.75rem',
    color: 'var(--color-text-secondary)',
  },
});
type Mode = 'days' | 'months' | 'years';
const dateOf = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
const isoOf = (date: Date) => date.toISOString().slice(0, 10);

export interface DashboardRangeCalendarProps {
  from: string;
  to: string;
  label: string;
  formatRange: (from: string, to: string) => string;
  onChange: (range: { start: string; end: string }) => void;
  onClose: () => void;
}

/** One month, then month/year grids. UTC day keys never depend on the browser's zone. */
export function DashboardRangeCalendar({
  from,
  to,
  label,
  formatRange,
  onChange,
  onClose,
}: DashboardRangeCalendarProps) {
  const locale = useLocale();
  const [mode, setMode] = useState<Mode>('days');
  const [view, setView] = useState(() => dateOf(from));
  const [start, setStart] = useState(from);
  const [end, setEnd] = useState<string | null>(to);
  const [picking, setPicking] = useState(false);
  const [focus, setFocus] = useState(from);
  const dialog = useRef<HTMLDivElement>(null);
  const grid = useRef<HTMLDivElement>(null);
  const firstRender = useRef(true);
  const y = view.getUTCFullYear();
  const m = view.getUTCMonth();
  const firstYear = y - (((y % 12) + 12) % 12);
  const fmt = (date: Date, options: Parameters<typeof createDateTimeFormat>[1]) =>
    createDateTimeFormat(locale, { ...options, timeZone: 'UTC' }).format(date);
  const title =
    mode === 'days'
      ? `${fmt(view, { month: 'long' })} ${y}`
      : mode === 'months'
        ? String(y)
        : `${firstYear} – ${firstYear + 11}`;
  const move = (step: number) => {
    const next = new Date(
      Date.UTC(
        y + (mode === 'months' ? step : mode === 'years' ? step * 12 : 0),
        m + (mode === 'days' ? step : 0),
        1,
      ),
    );
    setView(next);
    setFocus(isoOf(next));
  };
  useEffect(() => {
    if (firstRender.current) {
      grid.current?.querySelector<HTMLButtonElement>('[tabindex="0"]')?.focus();
      firstRender.current = false;
    }
  }, []);
  // Focus the active grid cell after keyboard navigation or changing grid levels.
  const focusGrid = useRef(false);
  useEffect(() => {
    if (focusGrid.current) {
      grid.current?.querySelector<HTMLButtonElement>('[tabindex="0"]')?.focus();
      focusGrid.current = false;
    }
  }, [focus, mode, y, m]);
  function pick(day: string) {
    if (!picking) {
      setStart(day);
      setEnd(null);
      setPicking(true);
      setFocus(day);
      return;
    }
    const a = day < start ? day : start;
    const b = day < start ? start : day;
    onChange({ start: a, end: b });
  }
  function keyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      onClose();
      return;
    }
    if (!(event.target instanceof HTMLButtonElement) || !grid.current?.contains(event.target))
      return;
    const cols = mode === 'days' ? 7 : 3;
    const steps: Record<string, number> = {
      ArrowLeft: -1,
      ArrowRight: 1,
      ArrowUp: -cols,
      ArrowDown: cols,
    };
    const step = steps[event.key];
    if (mode === 'days') {
      const current = dateOf(focus);
      if (step !== undefined) current.setUTCDate(current.getUTCDate() + step);
      else if (event.key === 'Home')
        current.setUTCDate(current.getUTCDate() - ((current.getUTCDay() + 6) % 7));
      else if (event.key === 'End')
        current.setUTCDate(current.getUTCDate() + 6 - ((current.getUTCDay() + 6) % 7));
      else if (event.key === 'PageUp' || event.key === 'PageDown')
        current.setUTCMonth(current.getUTCMonth() + (event.key === 'PageUp' ? -1 : 1), 1);
      else return;
      event.preventDefault();
      focusGrid.current = true;
      setView(current);
      setFocus(isoOf(current));
    } else {
      const buttons = Array.from(grid.current.querySelectorAll<HTMLButtonElement>('button'));
      const index = buttons.indexOf(event.target);
      const next =
        event.key === 'Home'
          ? 0
          : event.key === 'End'
            ? 11
            : step !== undefined
              ? (index + step + 12) % 12
              : null;
      if (next === null) return;
      event.preventDefault();
      buttons[next]?.focus();
    }
  }
  const count = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  const offset = (new Date(Date.UTC(y, m, 1)).getUTCDay() + 6) % 7;
  const adjacentTitle = (step: number) =>
    mode === 'days'
      ? fmt(new Date(Date.UTC(y, m + step, 1)), { month: 'long', year: 'numeric' })
      : mode === 'months'
        ? String(y + step)
        : `${firstYear + step * 12} – ${firstYear + step * 12 + 11}`;
  return (
    <div
      ref={dialog}
      role="dialog"
      aria-label={label}
      onKeyDown={keyDown}
      {...stylex.props(styles.popover)}
    >
      <div {...stylex.props(styles.header)}>
        <button
          type="button"
          aria-label={adjacentTitle(-1)}
          onClick={() => move(-1)}
          {...stylex.props(styles.nav)}
        >
          ←
        </button>
        <button
          type="button"
          disabled={mode === 'years'}
          onClick={() => {
            focusGrid.current = true;
            setMode(mode === 'days' ? 'months' : 'years');
          }}
          {...stylex.props(styles.nav)}
        >
          {title}
          {mode !== 'years' ? ' ↓' : ''}
        </button>
        <button
          type="button"
          aria-label={adjacentTitle(1)}
          onClick={() => move(1)}
          {...stylex.props(styles.nav)}
        >
          →
        </button>
      </div>
      <div ref={grid} {...stylex.props(mode === 'days' ? styles.days : styles.choices)}>
        {mode === 'days' ? (
          <>
            {Array.from({ length: 7 }, (_, i) => (
              <span key={`weekday-${i}`} {...stylex.props(styles.weekday)}>
                {fmt(new Date(Date.UTC(2026, 5, 1 + i)), { weekday: 'short' })}
              </span>
            ))}
            {Array.from({ length: offset }, (_, i) => (
              <span key={`gap-${i}`} />
            ))}
            {Array.from({ length: count }, (_, i) => {
              const date = new Date(Date.UTC(y, m, i + 1));
              const iso = isoOf(date);
              const edge = iso === start || iso === end;
              const inRange = end !== null && iso >= start && iso <= end;
              return (
                <button
                  key={iso}
                  type="button"
                  aria-label={fmt(date, { month: 'long', day: 'numeric', year: 'numeric' })}
                  aria-pressed={edge}
                  tabIndex={iso === focus ? 0 : -1}
                  onFocus={() => setFocus(iso)}
                  onClick={() => pick(iso)}
                  {...stylex.props(
                    styles.day,
                    inRange && styles.inside,
                    iso === start && styles.start,
                    iso === end && styles.end,
                  )}
                >
                  <span {...stylex.props(styles.number, edge && styles.edge)}>{i + 1}</span>
                </button>
              );
            })}
          </>
        ) : (
          Array.from({ length: 12 }, (_, i) => {
            const year = mode === 'years' ? firstYear + i : y;
            const month = mode === 'months' ? i : m;
            const selected =
              mode === 'months'
                ? dateOf(start).getUTCFullYear() === y && dateOf(start).getUTCMonth() === i
                : dateOf(start).getUTCFullYear() === year;
            const active = mode === 'months' ? i === m : year === y;
            return (
              <button
                key={i}
                type="button"
                aria-pressed={selected}
                aria-label={
                  mode === 'months'
                    ? fmt(new Date(Date.UTC(year, month, 1)), { month: 'long', year: 'numeric' })
                    : String(year)
                }
                tabIndex={active ? 0 : -1}
                onClick={() => {
                  const next = new Date(Date.UTC(year, month, 1));
                  focusGrid.current = true;
                  setView(next);
                  setFocus(isoOf(next));
                  setMode(mode === 'years' ? 'months' : 'days');
                }}
                {...stylex.props(styles.day, styles.choice, selected && styles.edge)}
              >
                {mode === 'months'
                  ? fmt(new Date(Date.UTC(year, month, 1)), { month: 'short' })
                  : year}
              </button>
            );
          })
        )}
      </div>
      <p aria-live="polite" {...stylex.props(styles.footer)}>
        {end
          ? formatRange(start, end)
          : `${fmt(dateOf(start), { day: '2-digit', month: '2-digit', year: 'numeric' }).replace(/[./]\d{4}$/, '')} – …`}
      </p>
    </div>
  );
}
