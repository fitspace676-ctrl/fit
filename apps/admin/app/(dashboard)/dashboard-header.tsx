'use client';

// The dashboard's page header: title, subtitle, and the one date filter that
// governs whatever tab is on screen.
//
// It sits ABOVE the tab bar in the shell rather than inside a tab's content,
// because it used to live inside `OverviewView` — and so vanished on every other
// tab, leaving those tabs untitled and their `?range=` unreachable even though it
// was still deciding what their widgets fetched.
//
// It shows the period filter on EVERY tab. The period decides the window of the
// whole dashboard: the overview is server-rendered from `?period=`, and each
// segment tab (Sales, Members, Revenue, Classes, Staff) is asked for the same
// resolved window, so "this month" is the same days — and the same takings — on
// every tab. A tab's own `granularity` control now picks only its chart bucket.
//
// This file used to carry a `?range=` control for the configurable widget tabs.
// Those tabs are gone. `?range=` itself is NOT: the Overview's `RevenueCard` still
// writes it and the server still reads it for that card's series — it simply has
// no control in the header any more.

import { useEffect, useRef, useState, useTransition } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { createDateTimeFormat } from '@fit/i18n';
import * as stylex from '@stylexjs/stylex';
import { Icon } from '@/components/ui';
import { DashboardSegmented } from './dashboard-controls';
import { DashboardRangeCalendar } from './dashboard-range-calendar';
import type { DashboardPeriod, DashboardResolvedPeriod, DashboardSegment } from '@fit/types';

/** The period values offered by the header date filter, in ascending span order. */
const PERIOD_VALUES = [
  'today',
  'week',
  'month',
  'custom',
] as const satisfies readonly DashboardPeriod[];

const styles = stylex.create({
  header: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'flex-end',
    justifyContent: 'space-between',
    gap: '1rem',
  },
  headerText: {
    display: 'flex',
    flexDirection: 'column',
    gap: 0,
  },
  title: {
    margin: 0,
    fontFamily: 'var(--font-family-heading)',
    fontSize: '1.75rem',
    lineHeight: 1.25,
    fontWeight: 800,
    letterSpacing: '-0.02em',
    color: 'var(--color-text-primary)',
  },
  subtitle: {
    margin: 0,
    marginTop: '0.25rem',
    maxWidth: '42rem',
    fontSize: '0.875rem',
    color: 'var(--color-text-secondary)',
  },
  // Which days every figure below covers — the one fact the numbers depend on.
  periodCaption: {
    margin: 0,
    marginTop: '0.375rem',
    fontSize: '0.8125rem',
    fontWeight: 600,
    fontVariantNumeric: 'tabular-nums',
    color: 'var(--color-text-primary)',
  },
  rangeButton: {
    display: 'flex',
    alignItems: 'center',
    gap: '0.5rem',
    minHeight: '2.5rem',
    paddingInline: '0.875rem',
    border: '1px solid var(--color-border)',
    borderRadius: 'var(--radius-full)',
    backgroundColor: 'var(--color-background-surface)',
    color: 'var(--color-text-primary)',
    fontFamily: 'var(--font-family-code)',
    fontSize: '0.8125rem',
    whiteSpace: 'nowrap',
    cursor: 'pointer',
    ':focus-visible': { outline: '2px solid var(--brand-ink)' },
  },
  rangeOpen: { borderColor: 'var(--chart-series-1)' },
  icon: { width: '1rem', height: '1rem', color: 'var(--brand-ink)' },
  controls: {
    position: 'relative',
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: '0.75rem',
    minWidth: 0,
    maxWidth: '100%',
  },
});

export function DashboardHeader({
  period,
}: {
  /** The tab on screen. The filter is the same on every tab; kept for callers. */
  active: DashboardSegment;
  period: DashboardResolvedPeriod;
}) {
  const t = useTranslations('admin.dashboard');
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const [isPending, startTransition] = useTransition();
  const [calendarOpen, setCalendarOpen] = useState(false);
  const controls = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  function closeCalendar() {
    setCalendarOpen(false);
    trigger.current?.focus();
  }
  useEffect(() => {
    if (!calendarOpen) return;
    function outside(event: PointerEvent | FocusEvent) {
      if (event.target instanceof Node && !controls.current?.contains(event.target))
        setCalendarOpen(false);
    }
    document.addEventListener('pointerdown', outside);
    document.addEventListener('focusin', outside);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('focusin', outside);
    };
  }, [calendarOpen]);

  /** Navigate to the same path with `params` as the new query. */
  function apply(params: URLSearchParams): void {
    const query = params.toString();
    startTransition(() => router.replace(query ? `${pathname}?${query}` : pathname));
  }

  function selectPeriod(next: DashboardPeriod): void {
    setCalendarOpen(next === 'custom');
    const params = new URLSearchParams(searchParams.toString());
    params.set('period', next);
    // Presets carry no explicit dates — drop any stale custom window.
    if (next !== 'custom') {
      params.delete('from');
      params.delete('to');
    } else {
      // Keep the displayed window stable while the operator chooses two dates.
      params.set('from', period.from);
      params.set('to', period.to);
    }
    apply(params);
  }

  function selectCustomRange(next: { start: string; end: string } | null): void {
    if (!next) {
      return;
    }
    const params = new URLSearchParams(searchParams.toString());
    params.set('period', 'custom');
    params.set('from', next.start);
    params.set('to', next.end);
    closeCalendar();
    apply(params);
  }

  const locale = useLocale();
  // The console's formatter reads `YYYY-MM-DD` as a UTC-midnight day.
  const day = (iso: string, options: Parameters<typeof createDateTimeFormat>[1]) =>
    createDateTimeFormat(locale, { ...options, timeZone: 'UTC' }).format(
      new Date(`${iso}T00:00:00.000Z`),
    );
  const shortDay = (iso: string) =>
    day(iso, { day: '2-digit', month: '2-digit', year: 'numeric' }).replace(/[./]\d{4}$/, '');
  const periodCaption =
    period.from === period.to
      ? day(period.from, { day: 'numeric', month: 'long' })
      : t('period.rangeText', {
          from: shortDay(period.from),
          to: shortDay(period.to),
        });

  const formatRange = (from: string, to: string) =>
    t('period.rangeText', {
      from: shortDay(from),
      to: shortDay(to),
    });

  return (
    <header {...stylex.props(styles.header)}>
      <div data-reveal {...stylex.props(styles.headerText)}>
        <h1 {...stylex.props(styles.title)}>{t('title')}</h1>
        <p {...stylex.props(styles.subtitle)}>{t('subtitle')}</p>
        <p {...stylex.props(styles.periodCaption)}>{periodCaption}</p>
      </div>
      <div ref={controls} {...stylex.props(styles.controls)}>
        <DashboardSegmented
          value={calendarOpen ? 'custom' : period.period}
          onChange={selectPeriod}
          label={t('period.aria')}
          options={PERIOD_VALUES.map((value) => ({ value, label: t(`period.${value}`) }))}
          disabled={isPending}
        />
        {period.period === 'custom' || calendarOpen ? (
          <button
            ref={trigger}
            type="button"
            aria-label={t('period.rangeLabel')}
            aria-haspopup="dialog"
            aria-expanded={calendarOpen}
            onClick={() => setCalendarOpen(!calendarOpen)}
            {...stylex.props(styles.rangeButton, calendarOpen && styles.rangeOpen)}
          >
            <Icon name="calendar" {...stylex.props(styles.icon)} />
            {day(period.from, { day: '2-digit', month: '2-digit', year: 'numeric' })} –{' '}
            {day(period.to, { day: '2-digit', month: '2-digit', year: 'numeric' })}
          </button>
        ) : null}
        {calendarOpen && (
          <DashboardRangeCalendar
            from={period.from}
            to={period.to}
            label={t('period.rangeLabel')}
            formatRange={formatRange}
            onChange={selectCustomRange}
            onClose={closeCalendar}
          />
        )}
      </div>
    </header>
  );
}
