'use client';

// The Staff tab.
//
// Laid out on the Overview's own work-area grid — a main column carrying the
// trends and a rail carrying the standing figures —
// so the tabs read as one dashboard rather than several designs. Follows
// `member-retention/members-view.tsx`, the reference implementation for a
// hand-built tab: same layout, same cache/retry treatment, same
// error-as-banner split.
//
// The tab has TWO HALVES the schema cannot join: trainers carry the availability
// utilization divides by, staff accounts carry the rota. Nothing here totals
// across them, and the cards say which half they belong to.
//
// The granularity is owned HERE, not by the card that displays it: it scopes every
// trend on the tab, and one round trip recomputes all of them. A per-card fetch
// could leave the KPI strip describing one window while the chart beneath it
// described another.
//
// Fetch/cache/retry follows `segments/segment-panel.tsx`: responses are cached by
// the granularity for as long as this component stays MOUNTED,
// so flipping back to a visited combination is instant; a failure is an alert
// scoped to the tab, and Retry drops only its own cache entry.
//
// Note the mount, not the page: the shell renders this tab conditionally, so
// leaving Staff for another tab unmounts it and the cache goes with it.
//
import { useCallback, useEffect, useRef, useState } from 'react';
import * as stylex from '@stylexjs/stylex';
import { useTranslations } from 'next-intl';
import { Button } from '@astryxdesign/core/Button';
import {
  DEFAULT_STAFF_GRANULARITY,
  type DashboardStaffResponse,
  type StaffGranularity,
  type DashboardResolvedPeriod,
} from '@fit/types';
import { useActiveLocation } from '@/components/active-location';
import { loadStaffAction } from './actions';
import { WorkArea } from '../work-area';
import { StaffKpiStrip } from './staff-kpi-strip';
import { SessionsTrendCard } from './sessions-trend-card';
import { TrainerUtilizationCard } from './trainer-utilization-card';
import { ShiftCoverageCard } from './shift-coverage-card';
import { SessionsPerTrainerCard } from './sessions-per-trainer-card';
import { StaffGapsCard } from './staff-gaps-card';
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

export function StaffView({ period }: { period?: DashboardResolvedPeriod } = {}) {
  const t = useTranslations('admin.dashboard.staff');

  // Passed in rather than read inside the action — see `sales/sales-view.tsx`
  // for the two reasons (a `?locationId=` deep link an action cannot see, and
  // the cache key below, which has to move when the branch does).
  const { locationId } = useActiveLocation();

  const [granularity, setGranularity] = useState<StaffGranularity>(DEFAULT_STAFF_GRANULARITY);

  const cache = useRef(new Map<string, DashboardStaffResponse>());
  const [data, setData] = useState<DashboardStaffResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [attempt, setAttempt] = useState(0);

  const key = `${granularity}:${locationId ?? ''}:${periodKey(period)}`;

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
    void loadStaffAction({ granularity, locationId, ...periodQuery(period) })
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
      // `loadStaffAction` resolves its OWN failures into `{ ok: false }`, so this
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
  }, [key, granularity, locationId, period, attempt, t]);

  const windowLabel = usePeriodWindowLabel(data?.period);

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
  // granularity control lives inside a card, so replacing the whole tab would take
  // away the only affordance that could get the user back to a window that works,
  // stranding them on the one that just failed with nothing but a Retry for it.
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

      <StaffKpiStrip data={data} granularity={data.granularity} windowLabel={windowLabel} />
      <WorkArea
        main={
          <>
            <SessionsTrendCard
              points={data.sessionsOverTime}
              granularity={granularity}
              onSelectGranularity={setGranularity}
              disabled={pending}
            />
            <TrainerUtilizationCard trainers={data.trainers} />
            <ShiftCoverageCard days={data.shiftCoverage} />
          </>
        }
        rail={
          <>
            <SessionsPerTrainerCard trainers={data.trainers} />
            <StaffGapsCard gaps={data.gaps} />
          </>
        }
      />
    </div>
  );
}
