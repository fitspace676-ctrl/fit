'use client';

// The Members tab.
//
// Laid out on the Overview's own work-area grid — a main column carrying the
// trends and a rail carrying the snapshot — so the
// tabs read as one dashboard rather than several designs. Copied from
// `sales/sales-view.tsx`, the reference implementation for a hand-built tab: same
// layout, same cache/retry/motion treatment, same error-as-banner split. Its
// review findings are already folded into what follows.
//
// Both controls are owned HERE, not by the card that displays them: they scope
// the whole tab, and one round trip recomputes everything. A per-card fetch could
// leave the KPI strip describing one window while the chart beneath it described
// another, and the numbers would not reconcile.
//
// Fetch/cache/retry follows `segments/segment-panel.tsx`: responses are cached by
// the composite of all three query parts for as long as this component stays
// MOUNTED, so flipping back to a visited combination is instant; a failure is an
// alert scoped to the tab, and Retry drops only its own cache entry.
//
// Note the mount, not the page: the shell renders this tab conditionally, so
// leaving Members for another tab unmounts it and the cache goes with it.
//
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as stylex from '@stylexjs/stylex';
import { useLocale, useTranslations } from 'next-intl';
import { createNumberFormat } from '@fit/i18n';
import { Button } from '@astryxdesign/core/Button';
import {
  DEFAULT_CURRENCY,
  DEFAULT_EXPIRING_WINDOW,
  DEFAULT_MEMBERS_GRANULARITY,
  DEFAULT_RETENTION_WINDOW,
  type DashboardMembersResponse,
  type MembersGranularity,
  type RetentionWindow,
  type DashboardResolvedPeriod,
} from '@fit/types';
import { useActiveLocation } from '@/components/active-location';
import { loadMembersAction } from './actions';
import { WorkArea } from '../work-area';
import { MembersKpiStrip } from './members-kpi-strip';
import { ActiveMembersCard } from './active-members-card';
import { SignupsVsChurnCard } from './signups-vs-churn-card';
import { RetentionCard } from './retention-card';
import { StatusBreakdownCard } from './status-breakdown-card';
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

export function MembersView({ period }: { period?: DashboardResolvedPeriod } = {}) {
  const t = useTranslations('admin.dashboard.members');
  const locale = useLocale();

  // Passed in rather than read inside the action — see `sales/sales-view.tsx`
  // for the two reasons (a `?locationId=` deep link an action cannot see, and
  // the cache key below, which has to move when the branch does).
  const { locationId } = useActiveLocation();

  const [granularity, setGranularity] = useState<MembersGranularity>(DEFAULT_MEMBERS_GRANULARITY);
  const [retentionWindow, setRetentionWindow] = useState<RetentionWindow>(DEFAULT_RETENTION_WINDOW);
  // No control changes this in Plan A; it is in the key so the watch-lists' own
  // control needs no cache change when they land.
  const expiringWindow = DEFAULT_EXPIRING_WINDOW;

  const cache = useRef(new Map<string, DashboardMembersResponse>());
  const [data, setData] = useState<DashboardMembersResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [attempt, setAttempt] = useState(0);

  const key = `${granularity}:${retentionWindow}:${expiringWindow}:${locationId ?? ''}:${periodKey(period)}`;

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
    void loadMembersAction({
      granularity,
      retentionWindow,
      expiringWindow,
      locationId,
      ...periodQuery(period),
    })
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
      // `loadMembersAction` resolves its OWN failures into `{ ok: false }`, so this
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
  }, [key, granularity, retentionWindow, expiringWindow, locationId, period, attempt, t]);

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
  // granularity and retention-window controls live inside the cards, so replacing
  // the whole tab would take away the only affordance that could get the user
  // back to a combination that works, stranding them on the one that just failed
  // with nothing but a Retry for it.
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

      <MembersKpiStrip
        data={data}
        granularity={data.granularity}
        windowLabel={windowLabel}
        money={money}
      />
      <WorkArea
        main={
          <>
            <ActiveMembersCard
              points={data.activeOverTime}
              granularity={granularity}
              windowLabel={windowLabel}
              current={data.kpis.activeMembers}
              onSelectGranularity={setGranularity}
              disabled={pending}
            />
            <SignupsVsChurnCard points={data.signupsVsChurn} />
            <RetentionCard
              points={data.retention}
              window={retentionWindow}
              onSelectWindow={setRetentionWindow}
              disabled={pending}
            />
          </>
        }
        rail={<StatusBreakdownCard slices={data.byStatus} />}
      />
    </div>
  );
}
