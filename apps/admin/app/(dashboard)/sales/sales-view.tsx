'use client';

// The Sales tab.
//
// Laid out on the Overview's own work-area grid — a main column carrying the two
// trends and a rail carrying the snapshots — so the
// two tabs read as one dashboard rather than two designs.
//
// Both controls are owned HERE, not by the card that displays them: they scope
// the whole tab, and one round trip recomputes everything. A per-card fetch could
// leave the KPI strip describing one window while the chart beneath it described
// another, and the numbers would not reconcile.
//
// Fetch/cache/retry follows `segments/segment-panel.tsx`: responses are cached by
// the composite of both controls for as long as this component stays MOUNTED, so
// flipping back to a visited combination is instant; a failure is an alert scoped
// to the tab, and Retry drops only its own cache entry.
//
// Note the mount, not the page: the shell renders this tab conditionally, so
// leaving Sales for another tab unmounts it and the cache goes with it. One
// response per combination is cheap enough that refetching on return costs a
// single request.
//
// Motion is limited to the shared segmented-control indicator.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as stylex from '@stylexjs/stylex';
import { useLocale, useTranslations } from 'next-intl';
import { createNumberFormat } from '@fit/i18n';
import { Button } from '@astryxdesign/core/Button';
import {
  DEFAULT_CURRENCY,
  DEFAULT_SALES_GRANULARITY,
  DEFAULT_SALES_PRODUCT_TYPE,
  type DashboardSalesResponse,
  type SalesGranularity,
  type SalesProductType,
  type DashboardResolvedPeriod,
} from '@fit/types';
import { useActiveLocation } from '@/components/active-location';
import { loadSalesAction } from './actions';
import { WorkArea } from '../work-area';
import { SalesKpiStrip } from './sales-kpi-strip';
import { SalesTrendCard } from './sales-trend-card';
import { SalesVsRefundsCard } from './sales-vs-refunds-card';
import { PaymentMethodCard } from './payment-method-card';
import { TopSellersCard } from './top-sellers-card';
import { periodKey, periodQuery, usePeriodWindowLabel } from '../segments/period-window';

const styles = stylex.create({
  page: { display: 'flex', flexDirection: 'column', gap: '1.5rem' },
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

export function SalesView({ period }: { period?: DashboardResolvedPeriod } = {}) {
  const t = useTranslations('admin.dashboard.sales');
  const locale = useLocale();

  // THE BRANCH IS PASSED IN, NOT READ INSIDE THE ACTION. `loadSalesAction` runs
  // on the server with a cookie jar, so it could call `getActiveLocationId()`
  // itself and save this line — but two things break if it does, and they are
  // the reasons every one of the five tabs threads it through instead:
  //
  //  • A `?locationId=` deep link would be honoured by the page and ignored by
  //    the tab. An action never sees `searchParams`, so it can only read the
  //    cookie — and the URL is what outranks the cookie. Half the dashboard
  //    would follow the link and half would not. `useActiveLocation()` applies
  //    the same precedence the page does, on the client side of the boundary.
  //  • It is part of the cache key below. Switching branch fires
  //    `router.refresh()`, which re-renders the server tree but leaves this
  //    Client Component MOUNTED with its response cache intact. If the branch
  //    were invisible here, `granularity:productType` would keep hitting the old
  //    branch's entry and the tab would show the previous branch's takings for
  //    as long as the user stayed on it.
  const { locationId } = useActiveLocation();

  const [granularity, setGranularity] = useState<SalesGranularity>(DEFAULT_SALES_GRANULARITY);
  const [productType, setProductType] = useState<SalesProductType>(DEFAULT_SALES_PRODUCT_TYPE);

  // Cached responses survive re-renders and control changes for the page's life.
  const cache = useRef(new Map<string, DashboardSalesResponse>());
  const [data, setData] = useState<DashboardSalesResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [attempt, setAttempt] = useState(0);

  const key = `${granularity}:${productType}:${locationId ?? ''}:${periodKey(period)}`;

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
    void loadSalesAction({ granularity, productType, locationId, ...periodQuery(period) })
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
      // `loadSalesAction` resolves its OWN failures into `{ ok: false }`, so this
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
    // `attempt` is in the deps purely to force a re-run on retry; the cache
    // bypass itself comes from `retry` deleting this key first.
  }, [key, granularity, productType, locationId, period, attempt, t]);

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
  // granularity and product-type controls live inside `SalesTrendCard`, so
  // replacing the whole tab would take away the only affordance that could get
  // the user back to a combination that works, stranding them on the one that
  // just failed with nothing but a Retry for it.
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

  const netTotal = data.revenueOverTime.reduce((sum, point) => sum + point.value, 0);

  return (
    <div {...stylex.props(styles.page, pending && styles.pending)}>
      {error !== null ? (
        <div role="alert" {...stylex.props(styles.banner)}>
          <span>{error}</span>
          <Button variant="secondary" size="sm" label={t('retry')} onClick={retry} />
        </div>
      ) : null}

      <SalesKpiStrip
        kpis={data.kpis}
        granularity={data.granularity}
        windowLabel={windowLabel}
        productType={data.productType}
        money={money}
      />
      <WorkArea
        main={
          <>
            <SalesTrendCard
              points={data.revenueOverTime}
              granularity={granularity}
              windowLabel={windowLabel}
              productType={productType}
              total={netTotal}
              money={money}
              onSelectGranularity={setGranularity}
              onSelectProductType={setProductType}
              disabled={pending}
            />
            <SalesVsRefundsCard points={data.salesVsRefunds} money={money} />
          </>
        }
        rail={
          <>
            <PaymentMethodCard slices={data.byPaymentMethod} money={money} />
            <TopSellersCard rows={data.topSellers} money={money} />
          </>
        }
      />
    </div>
  );
}
