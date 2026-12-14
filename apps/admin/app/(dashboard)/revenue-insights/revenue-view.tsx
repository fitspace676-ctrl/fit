'use client';

// The Revenue tab.
//
// Laid out on the Overview's own work-area grid — a main column carrying the
// trends and a rail carrying the standing figures —
// so the tabs read as one dashboard rather than several designs. Follows
// `member-retention/members-view.tsx`, the reference implementation for a
// hand-built tab: same layout, same cache/retry treatment, same
// error-as-banner split.
//
// Both controls are owned HERE, not by the cards that display them: granularity
// scopes every trend on the tab and the projection window scopes the forecast, and
// one round trip recomputes both. A per-card fetch could leave the KPI strip
// describing one window while the chart beneath it described another.
//
// Fetch/cache/retry follows `segments/segment-panel.tsx`: responses are cached by
// the composite of both query parts for as long as this component stays MOUNTED,
// so flipping back to a visited combination is instant; a failure is an alert
// scoped to the tab, and Retry drops only its own cache entry.
//
// Note the mount, not the page: the shell renders this tab conditionally, so
// leaving Revenue for another tab unmounts it and the cache goes with it.
//
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as stylex from '@stylexjs/stylex';
import { useLocale, useTranslations } from 'next-intl';
import { createNumberFormat } from '@fit/i18n';
import { Button } from '@astryxdesign/core/Button';
import {
  DEFAULT_CURRENCY,
  DEFAULT_PROJECTION_WINDOW,
  DEFAULT_REVENUE_GRANULARITY,
  type DashboardRevenueResponse,
  type ProjectionWindow,
  type RevenueGranularity,
  type DashboardResolvedPeriod,
} from '@fit/types';
import { useActiveLocation } from '@/components/active-location';
import { loadRevenueAction } from './actions';
import { WorkArea } from '../work-area';
import { RevenueKpiStrip } from './revenue-kpi-strip';
import { RevenueTrendCard } from './revenue-trend-card';
import { RecurringRevenueCard } from './recurring-revenue-card';
import { ProjectedRevenueCard } from './projected-revenue-card';
import { OutstandingInvoicesCard } from './outstanding-invoices-card';
import { RevenueByLocationCard } from './revenue-by-location-card';
import { periodKey, periodQuery, usePeriodWindowLabel } from '../segments/period-window';

const styles = stylex.create({
  page: { display: 'flex', flexDirection: 'column', gap: '1rem' },
  status: {
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    gap: '0.75rem',
    paddingBlock: '3rem',
    fontSize: '0.875rem',
    color: 'var(--color-text-secondary)',
  },
  skeleton: {
    height: '24rem',
    borderRadius: 'var(--radius-inner)',
    backgroundColor: 'var(--color-background-muted)',
  },
  // The same message as `status`, but as a strip above content that is still on
  // screen — the previous combination's figures, which stay usable.
  banner: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: '0.75rem',
    borderRadius: 'var(--radius-inner)',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'var(--color-error)',
    backgroundColor: 'var(--color-error-muted)',
    paddingInline: '1rem',
    paddingBlock: '0.75rem',
    fontSize: '0.875rem',
    color: 'var(--color-error)',
  },
  pending: {
    opacity: 0.7,
  },
});

export function RevenueView({ period }: { period?: DashboardResolvedPeriod } = {}) {
  const t = useTranslations('admin.dashboard.revenue');
  const locale = useLocale();

  // Passed in rather than read inside the action — see `sales/sales-view.tsx`
  // for the two reasons (a `?locationId=` deep link an action cannot see, and
  // the cache key below, which has to move when the branch does).
  const { locationId } = useActiveLocation();

  const [granularity, setGranularity] = useState<RevenueGranularity>(DEFAULT_REVENUE_GRANULARITY);
  const [projectionWindow, setProjectionWindow] =
    useState<ProjectionWindow>(DEFAULT_PROJECTION_WINDOW);

  const cache = useRef(new Map<string, DashboardRevenueResponse>());
  const [data, setData] = useState<DashboardRevenueResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [attempt, setAttempt] = useState(0);

  const key = `${granularity}:${projectionWindow}:${locationId ?? ''}:${periodKey(period)}`;

  useEffect(() => {
    const cached = cache.current.get(key);
    if (cached) {
      setData(cached);
      setError(null);
      setPending(false);
      return;
    }

    let cancelled = false;
    setError(null);
    setPending(true);
    void loadRevenueAction({ granularity, projectionWindow, locationId, ...periodQuery(period) })
      .then((result) => {
        if (cancelled) return;
        if (result.ok) {
          cache.current.set(key, result.data);
          setData(result.data);
        } else {
          setError(result.error);
        }
        setPending(false);
      })
      // `loadRevenueAction` resolves its OWN failures into `{ ok: false }`, so this
      // only catches the call itself failing — a dropped connection to the Server
      // Action endpoint. Without it that rejection goes unhandled AND leaves
      // `pending` stuck true with `data` null: a permanent skeleton with no retry.
      .catch(() => {
        if (cancelled) return;
        setError(t('loadError'));
        setPending(false);
      });
    return () => {
      cancelled = true;
    };
    // `attempt` is in the deps purely to force a re-run on retry; the cache bypass
    // itself comes from `retry` deleting this key first.
  }, [key, granularity, projectionWindow, locationId, period, attempt, t]);

  // The window ON SCREEN, named for the captions (the overview's own days).
  const windowLabel = usePeriodWindowLabel(data?.period);

  const money = useMemo(
    () =>
      createNumberFormat(locale, {
        style: 'currency',
        currency: data?.currency ?? DEFAULT_CURRENCY,
        maximumFractionDigits: 0,
      }),
    [data?.currency, locale],
  );

  /**
   * Retry the combination currently on screen. Deleting its own cache entry
   * scopes the bypass to THIS combination — every other cached response stays.
   */
  const retry = useCallback(() => {
    cache.current.delete(key);
    setAttempt((n) => n + 1);
  }, [key]);

  // A first load that fails has nothing to show around the alert, so the alert IS
  // the tab. Once there is data on screen the alert becomes a banner instead: the
  // granularity and projection-window controls live inside the cards, so replacing
  // the whole tab would take away the only affordance that could get the user back
  // to a combination that works, stranding them on the one that just failed with
  // nothing but a Retry for it.
  if (error !== null && data === null) {
    return (
      <div role="alert" {...stylex.props(styles.status)}>
        <span>{error}</span>
        <Button variant="secondary" size="sm" label={t('retry')} onClick={retry} />
      </div>
    );
  }

  if (data === null) {
    return <div {...stylex.props(styles.skeleton)} aria-hidden="true" />;
  }

  return (
    <div {...stylex.props(styles.page, pending && styles.pending)}>
      {error !== null ? (
        <div role="alert" {...stylex.props(styles.banner)}>
          <span>{error}</span>
          <Button variant="secondary" size="sm" label={t('retry')} onClick={retry} />
        </div>
      ) : null}

      <RevenueKpiStrip
        data={data}
        granularity={data.granularity}
        windowLabel={windowLabel}
        money={money}
      />
      <WorkArea
        main={
          <>
            <RevenueTrendCard
              points={data.revenueOverTime}
              money={money}
              granularity={granularity}
              onSelectGranularity={setGranularity}
              disabled={pending}
            />
            <RecurringRevenueCard points={data.mrrOverTime} current={data.kpis.mrr} money={money} />
            <ProjectedRevenueCard
              projected={data.projected}
              window={projectionWindow}
              money={money}
              onSelectWindow={setProjectionWindow}
              disabled={pending}
            />
          </>
        }
        rail={
          <>
            <OutstandingInvoicesCard outstanding={data.outstanding} money={money} />
            {/* A cross-branch breakdown only applies in all-locations mode. */}
            {data.byLocation !== null && locationId === undefined ? (
              <RevenueByLocationCard slices={data.byLocation} money={money} />
            ) : null}
          </>
        }
      />
    </div>
  );
}
