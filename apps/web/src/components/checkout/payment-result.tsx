'use client';

import * as stylex from '@stylexjs/stylex';
import { useEffect, useState } from 'react';
import { notFound } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { createNumberFormat } from '@fit/i18n';
import { useRouter, Link } from '@/src/i18n/navigation';
import {
  isHostedPaymentProvider,
  orderSummarySchema,
  type OrderSummary,
  type PaymentAction,
} from '@fit/types';
import { Banner, Button } from '@/src/components/ui/kit';
import { PaymentProviderChoice, paymentErrorKey, useOnlinePayment } from './online-payments';

const spin = stylex.keyframes({ to: { transform: 'rotate(360deg)' } });

// The confirmation page's layout (`checkout/success/page.tsx`), so a payment that is
// confirmed while the buyer waits turns into it without the page jumping.
const styles = stylex.create({
  page: {
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    gap: '2rem',
    marginInline: 'auto',
    width: '100%',
    maxWidth: '32rem',
    paddingInline: '1.25rem',
    paddingBlock: '4rem',
  },
  head: {
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    gap: '1rem',
    textAlign: 'center',
  },
  mark: {
    display: 'grid',
    height: '3.5rem',
    width: '3.5rem',
    placeItems: 'center',
    borderRadius: 'var(--radius-full)',
    backgroundColor: 'var(--color-accent-muted)',
    color: 'var(--color-text-accent)',
  },
  markFailed: {
    backgroundColor: 'color-mix(in srgb, var(--color-error) 16%, transparent)',
    color: 'var(--color-error)',
  },
  glyph: { height: '1.75rem', width: '1.75rem' },
  spinning: {
    animationName: spin,
    animationDuration: { default: '0.9s', '@media (prefers-reduced-motion: reduce)': '4s' },
    animationTimingFunction: 'linear',
    animationIterationCount: 'infinite',
  },
  title: {
    margin: 0,
    fontFamily: 'var(--font-family-heading)',
    fontSize: '1.5rem',
    fontWeight: 800,
    letterSpacing: '-0.02em',
    color: 'var(--color-text-primary)',
  },
  summary: {
    display: 'flex',
    width: '100%',
    flexDirection: 'column',
    gap: '0.75rem',
    margin: 0,
    borderRadius: 'var(--radius-container)',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'var(--color-border)',
    padding: '1.25rem',
    fontSize: '0.875rem',
  },
  row: { display: 'flex', justifyContent: 'space-between', gap: '0.75rem' },
  totalRow: {
    borderTopWidth: '1px',
    borderTopStyle: 'solid',
    borderTopColor: 'var(--color-border)',
    paddingTop: '0.75rem',
    fontWeight: 700,
  },
  label: { margin: 0, color: 'var(--color-text-secondary)' },
  value: { margin: 0, textAlign: 'right', color: 'var(--color-text-primary)' },
  actions: {
    display: 'flex',
    width: '100%',
    flexDirection: 'column',
    alignItems: 'center',
    gap: '1rem',
  },
  buttons: { display: 'flex', flexWrap: 'wrap', justifyContent: 'center', gap: '0.75rem' },
  home: {
    fontSize: '0.875rem',
    color: 'var(--color-text-secondary)',
    textDecoration: 'underline',
    textUnderlineOffset: '0.25rem',
  },
});

/** The round mark over the title: a spinner while waiting, then the outcome. */
function ResultMark({ kind }: { kind: 'waiting' | 'done' | 'failed' }) {
  return (
    <span {...stylex.props(styles.mark, kind === 'failed' && styles.markFailed)}>
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth={2.5}
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
        {...stylex.props(styles.glyph, kind === 'waiting' && styles.spinning)}
      >
        {kind === 'waiting' ? (
          <>
            <circle cx="12" cy="12" r="9" opacity={0.25} />
            <path d="M21 12a9 9 0 0 0-9-9" />
          </>
        ) : (
          <path d={kind === 'done' ? 'm5 12.5 4.5 4.5L19 7.5' : 'M7 7l10 10M17 7 7 17'} />
        )}
      </svg>
    </span>
  );
}

export function PaymentResult({ initialOrder }: { initialOrder: OrderSummary }) {
  const online = useOnlinePayment();
  const t = useTranslations('checkout');
  const locale = useLocale();
  const { choose } = online;
  const usedProvider = initialOrder.payment?.provider;
  // Coming back from the bank reloads the site: start from the provider last used.
  useEffect(() => {
    if (isHostedPaymentProvider(usedProvider)) choose(usedProvider);
  }, [choose, usedProvider]);
  const router = useRouter();
  const [order, setOrder] = useState(initialOrder);
  const [checking, setChecking] = useState(true);
  const [busy, setBusy] = useState(false);
  const [cancelled, setCancelled] = useState(initialOrder.status === 'cancelled');
  const [missing, setMissing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [cycle, setCycle] = useState(0);
  const status = order.payment?.status;
  const successPath = `/member/checkout/success?orderId=${encodeURIComponent(order.id)}`;

  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    setChecking(true);
    // A fixed deadline also stops a slow/stalled request; requests never overlap.
    const deadline = setTimeout(() => {
      active = false;
      controller.abort();
      clearTimeout(timer);
      setChecking(false);
    }, 30000);
    async function sync() {
      try {
        const response = await fetch(
          `/api/checkout/${encodeURIComponent(initialOrder.id)}/payment/sync`,
          {
            method: 'POST',
            signal: controller.signal,
          },
        );
        if (!active) return;
        if (response.status === 404 || response.status === 403) {
          clearTimeout(deadline);
          setChecking(false);
          setMissing(true);
          return;
        }
        if (response.status === 401) {
          clearTimeout(deadline);
          window.location.assign(
            `/member/login?from=${encodeURIComponent(`/member/checkout/result?orderId=${encodeURIComponent(initialOrder.id)}`)}`,
          );
          return;
        }
        const body = (await response.json()) as {
          code?: string;
          order?: unknown;
          payment?: unknown;
        };
        if (!active) return;
        if (!response.ok) {
          clearTimeout(deadline);
          setChecking(false);
          setError(paymentErrorKey(body.code));
          return;
        }
        const next = orderSummarySchema.parse(body.order);
        setOrder(next);
        if (next.status === 'cancelled') setCancelled(true);
        if (
          next.status !== 'cancelled' &&
          (next.payment?.status === 'pending' || next.payment?.status === 'requires_action')
        ) {
          timer = setTimeout(() => void sync(), 2000);
          return;
        }
      } catch {
        if (active) setError('error');
      }
      if (active) {
        clearTimeout(deadline);
        setChecking(false);
      }
    }
    void sync();
    return () => {
      active = false;
      controller.abort();
      clearTimeout(timer);
      clearTimeout(deadline);
    };
  }, [initialOrder.id, cycle]);

  useEffect(() => {
    if (!checking && status === 'paid') router.replace(successPath);
  }, [checking, status, router, successPath]);

  async function act(action: 'retry' | 'cancel') {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch(
        `/api/checkout/${encodeURIComponent(order.id)}/payment/${action}`,
        {
          method: 'POST',
          ...(action === 'retry' && online.choice
            ? {
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ paymentProvider: online.choice }),
              }
            : {}),
        },
      );
      const body = (await response.json()) as { code?: string; order?: unknown; payment?: unknown };
      if (!response.ok) {
        setError(paymentErrorKey(body.code));
        return;
      }
      if (action === 'cancel') setCancelled(true);
      else if (!online.redirect(body.payment as PaymentAction)) setCycle((value) => value + 1);
    } catch {
      setError('error');
    } finally {
      setBusy(false);
    }
  }

  if (missing) notFound();
  // A refunded order is closed as cancelled too; the refund is the news.
  const refunded = status === 'refunded';
  const title =
    cancelled && !refunded
      ? 'cancelled'
      : online.redirecting
        ? 'redirecting'
        : checking
          ? 'checking'
          : status === 'paid'
            ? 'paid'
            : status === 'refunded'
              ? 'refunded'
              : 'incomplete';
  const waiting = title === 'checking' || title === 'redirecting';
  const done = title === 'paid' || title === 'refunded';
  const money = (amount: number) =>
    createNumberFormat(locale, {
      style: 'currency',
      currency: order.currency,
      maximumFractionDigits: 2,
    }).format(amount / 100);
  return (
    <div {...stylex.props(styles.page)}>
      <div {...stylex.props(styles.head)}>
        <ResultMark kind={waiting ? 'waiting' : done ? 'done' : 'failed'} />
        <h1 role="status" {...stylex.props(styles.title)}>
          {online.t(title)}
        </h1>
      </div>
      <dl {...stylex.props(styles.summary)}>
        {order.items.map((item, i) => (
          <div key={i} {...stylex.props(styles.row)}>
            <dt {...stylex.props(styles.label)}>{item.label}</dt>
            <dd {...stylex.props(styles.value)}>{money(item.amount)}</dd>
          </div>
        ))}
        <div {...stylex.props(styles.row, styles.totalRow)}>
          <dt {...stylex.props(styles.value)}>{t('summary.total')}</dt>
          <dd {...stylex.props(styles.value)}>{money(order.total)}</dd>
        </div>
      </dl>
      {error ? <Banner tone="error">{online.t(error)}</Banner> : null}
      <div {...stylex.props(styles.actions)}>
        {!checking && !cancelled && status !== 'paid' && status !== 'refunded' ? (
          <>
            {/* A checkout still open is resumed as it is; only a new one has a choice. */}
            {order.payment?.retry && status !== 'requires_action' ? (
              <PaymentProviderChoice disabled={busy} />
            ) : null}
            <div {...stylex.props(styles.buttons)}>
              {order.payment?.retry ? (
                <Button
                  variant="primary"
                  label={online.t('retry')}
                  disabled={busy || online.redirecting}
                  onClick={() => void act('retry')}
                />
              ) : null}
              <Button
                variant="ghost"
                label={online.t('cancel')}
                disabled={busy || online.redirecting}
                onClick={() => void act('cancel')}
              />
            </div>
          </>
        ) : null}
        <Link href="/member/home" {...stylex.props(styles.home)}>
          {online.t('home')}
        </Link>
      </div>
    </div>
  );
}
