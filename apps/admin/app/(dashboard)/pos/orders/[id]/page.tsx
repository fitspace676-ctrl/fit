import { getGymTimeZone } from '@/lib/gym-locale';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import * as stylex from '@stylexjs/stylex';
import {
  Permission,
  isHostedPaymentProvider,
  roleHasPermission,
  type AdminOrderDetail,
  type AdminOrderStatus,
  type AdminPaymentStatus,
  type OrderChannel,
  type PaymentMethod,
} from '@fit/types';
import { getLocale, getTranslations } from 'next-intl/server';
import { consoleCan } from '@/lib/console-permissions';
import { getConsolePermissions } from '@/lib/permissions-server';
import { getServerSession } from '@/lib/session';
import { ApiError, fetchOrder } from '@/lib/api';
import { Badge, Card, type BadgeTone } from '@fit/ui-kit';
import { Icon } from '@/components/ui';
import { formatPrice } from '../../../shop/format-price';
import { RefundButton } from './refund-button';
import { createDateTimeFormat } from '@fit/i18n';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('admin.posOrders.detail.meta');
  return {
    title: t('title'),
    description: t('description'),
  };
}

export const dynamic = 'force-dynamic';

const STATUS_TONES: Record<AdminOrderStatus, BadgeTone> = {
  PAID: 'positive',
  PENDING: 'pending',
  REFUNDED: 'danger',
  CANCELLED: 'neutral',
};

const STATUS_LABEL_KEYS: Record<
  AdminOrderStatus,
  'statuses.PAID' | 'statuses.PENDING' | 'statuses.REFUNDED' | 'statuses.CANCELLED'
> = {
  PAID: 'statuses.PAID',
  PENDING: 'statuses.PENDING',
  REFUNDED: 'statuses.REFUNDED',
  CANCELLED: 'statuses.CANCELLED',
};

const CHANNEL_LABEL_KEYS: Record<OrderChannel, 'channels.POS' | 'channels.ONLINE'> = {
  POS: 'channels.POS',
  ONLINE: 'channels.ONLINE',
};

const PAYMENT_STATUS_LABEL_KEYS: Record<
  AdminPaymentStatus,
  | 'paymentStatuses.PENDING'
  | 'paymentStatuses.CAPTURED'
  | 'paymentStatuses.FAILED'
  | 'paymentStatuses.REFUNDED'
> = {
  PENDING: 'paymentStatuses.PENDING',
  CAPTURED: 'paymentStatuses.CAPTURED',
  FAILED: 'paymentStatuses.FAILED',
  REFUNDED: 'paymentStatuses.REFUNDED',
};

const METHOD_LABEL_KEYS: Record<
  PaymentMethod,
  'methods.cash' | 'methods.card' | 'methods.bank_transfer' | 'methods.member_account'
> = {
  cash: 'methods.cash',
  card: 'methods.card',
  bank_transfer: 'methods.bank_transfer',
  member_account: 'methods.member_account',
};

const styles = stylex.create({
  refundHead: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
    gap: '0.75rem',
  },
  page: { display: 'flex', flexDirection: 'column', gap: '1.5rem' },
  backLink: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: '0.5rem',
    fontSize: '0.875rem',
    fontWeight: 600,
    textDecoration: 'none',
    color: 'var(--color-text-secondary)',
  },
  backIcon: { width: '1rem', height: '1rem' },
  header: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: '1rem',
  },
  headTitles: { display: 'flex', flexDirection: 'column', gap: '0.375rem' },
  title: {
    margin: 0,
    fontFamily: 'var(--font-family-heading)',
    fontSize: 'clamp(1.375rem, 3.5vw, 1.75rem)',
    fontWeight: 800,
    color: 'var(--color-text-primary)',
  },
  meta: { display: 'flex', flexWrap: 'wrap', gap: '0.75rem', alignItems: 'center' },
  metaItem: { fontSize: '0.8125rem', color: 'var(--color-text-secondary)' },
  mono: { fontFamily: 'var(--font-family-code)', fontSize: '0.8125rem' },
  section: { display: 'flex', flexDirection: 'column', gap: '0.75rem' },
  heading: {
    margin: 0,
    fontFamily: 'var(--font-family-heading)',
    fontSize: '1.0625rem',
    fontWeight: 700,
    color: 'var(--color-text-primary)',
  },
  card: { overflowX: 'auto' },
  table: { width: '100%', borderCollapse: 'collapse', fontSize: '0.875rem' },
  th: {
    paddingInline: '1rem',
    paddingBlock: '0.625rem',
    textAlign: 'start',
    fontSize: '0.6875rem',
    fontWeight: 700,
    letterSpacing: '0.06em',
    textTransform: 'uppercase',
    color: 'var(--color-text-secondary)',
    borderBlockEndWidth: '1px',
    borderBlockEndStyle: 'solid',
    borderBlockEndColor: 'var(--color-border)',
    whiteSpace: 'nowrap',
  },
  td: {
    paddingInline: '1rem',
    paddingBlock: '0.625rem',
    borderBlockEndWidth: '1px',
    borderBlockEndStyle: 'solid',
    borderBlockEndColor: 'var(--color-border)',
    color: 'var(--color-text-primary)',
    verticalAlign: 'middle',
  },
  num: { textAlign: 'end', fontVariantNumeric: 'tabular-nums' },
  muted: { color: 'var(--color-text-secondary)' },
  credit: {
    color: 'var(--color-text-accent)',
    fontVariantNumeric: 'tabular-nums',
    textAlign: 'end',
  },
  debit: { color: 'var(--color-error)', fontVariantNumeric: 'tabular-nums', textAlign: 'end' },
  totalsRow: { fontWeight: 700 },
  empty: {
    margin: 0,
    padding: '1rem',
    fontSize: '0.875rem',
    color: 'var(--color-text-secondary)',
  },
  timeline: { display: 'flex', flexDirection: 'column', gap: '0.5rem', padding: '1rem' },
  timelineRow: { display: 'flex', alignItems: 'center', gap: '0.75rem', fontSize: '0.875rem' },
  timelineWhen: {
    minWidth: '11rem',
    color: 'var(--color-text-secondary)',
    fontVariantNumeric: 'tabular-nums',
  },
  errorCard: {
    display: 'flex',
    alignItems: 'center',
    gap: '0.75rem',
    padding: '1rem',
    color: 'var(--color-error)',
  },
  errorIcon: { width: '1.25rem', height: '1.25rem', flexShrink: 0 },
});

/**
 * One sale, in full.
 *
 * Four records make up the history and they are shown separately rather than
 * merged into a single figure: the **lines** (what was rung up, including the
 * promo line when a code was used), the **payments** (how it settled), the
 * **refunds** (what went back, and whether the goods were restocked with it), and
 * the **status timeline** the API generates from an append-only log rather than
 * inferring from the current row.
 *
 * Keeping them apart is the point. A single net total would hide that a sale
 * happened at all, which is exactly the question someone reading this page after
 * a disputed charge is trying to answer.
 */
export default async function OrderDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const [timeZone, { id }, session, locale, t] = await Promise.all([
    getGymTimeZone(),
    params,
    getServerSession(),
    getLocale(),
    getTranslations('admin.posOrders'),
  ]);

  if (session === null || !roleHasPermission(session.role, Permission.TransactionRead)) {
    return (
      <div {...stylex.props(styles.page)}>
        <Card role="alert" padding="none" xstyle={styles.errorCard}>
          <Icon name="info" {...stylex.props(styles.errorIcon)} />
          <span>{t('detail.forbidden')}</span>
        </Card>
      </div>
    );
  }

  let order: AdminOrderDetail;
  try {
    order = await fetchOrder(id);
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) {
      notFound();
    }
    const message =
      error instanceof ApiError
        ? t('detail.loadError', { status: error.status, message: error.message })
        : t('detail.apiUnreachable');
    return (
      <div {...stylex.props(styles.page)}>
        <Link href="/pos/orders" {...stylex.props(styles.backLink)}>
          <Icon name="arrowLeft" sw={2} {...stylex.props(styles.backIcon)} />
          {t('detail.backToLog')}
        </Link>
        <Card role="alert" padding="none" xstyle={styles.errorCard}>
          <Icon name="info" {...stylex.props(styles.errorIcon)} />
          <span>{message}</span>
        </Card>
      </div>
    );
  }

  const netPaid = order.total - order.refundedAmount;
  const captured = order.payments.find((payment) => payment.status === 'CAPTURED');
  const refundable = captured ? captured.amount - captured.refundedAmount : 0;
  const canRefund =
    refundable > 0 && consoleCan(await getConsolePermissions(), Permission.PaymentRefund);
  // Held on the payment but not yet a refund: the bank still has to confirm it.
  const unconfirmed = captured
    ? captured.refundedAmount - order.refunds.reduce((sum, refund) => sum + refund.amount, 0)
    : 0;
  const formatDateTime = (iso: string): string =>
    createDateTimeFormat(locale, {
      timeZone,
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    }).format(new Date(iso));

  return (
    <div {...stylex.props(styles.page)}>
      <Link href="/pos/orders" {...stylex.props(styles.backLink)}>
        <Icon name="arrowLeft" sw={2} {...stylex.props(styles.backIcon)} />
        {t('detail.backToLog')}
      </Link>

      <header {...stylex.props(styles.header)}>
        <div {...stylex.props(styles.headTitles)}>
          <h1 {...stylex.props(styles.title)}>
            {order.customerName ??
              (order.memberId ? t('detail.memberSale') : t('detail.walkInSale'))}
          </h1>
          <div {...stylex.props(styles.meta)}>
            <Badge
              tone={STATUS_TONES[order.status] ?? 'neutral'}
              label={t(STATUS_LABEL_KEYS[order.status])}
            />
            <Badge
              tone={order.channel === 'POS' ? 'accent' : 'neutral'}
              label={t(CHANNEL_LABEL_KEYS[order.channel])}
            />
            <span {...stylex.props(styles.metaItem)}>{formatDateTime(order.createdAt)}</span>
            <span {...stylex.props(styles.metaItem, styles.mono)}>{order.id}</span>
          </div>
        </div>
      </header>

      <section {...stylex.props(styles.section)}>
        <h2 {...stylex.props(styles.heading)}>{t('detail.items.heading')}</h2>
        <Card padding="none" xstyle={styles.card}>
          <table {...stylex.props(styles.table)}>
            <thead>
              <tr>
                <th {...stylex.props(styles.th)}>{t('detail.items.line')}</th>
                <th {...stylex.props(styles.th, styles.num)}>{t('detail.items.qty')}</th>
                <th {...stylex.props(styles.th, styles.num)}>{t('detail.items.amount')}</th>
              </tr>
            </thead>
            <tbody>
              {order.items.map((item) => (
                <tr key={item.id}>
                  <td {...stylex.props(styles.td)}>{item.label}</td>
                  <td {...stylex.props(styles.td, styles.num, styles.muted)}>{item.qty}</td>
                  {/* A negative line is a discount — a promo code, typically — so it
                      reads as a credit rather than an oddly-signed charge. */}
                  <td {...stylex.props(styles.td, item.amount < 0 ? styles.credit : styles.num)}>
                    {formatPrice(item.amount, order.currency, locale)}
                  </td>
                </tr>
              ))}
              <tr {...stylex.props(styles.totalsRow)}>
                <td {...stylex.props(styles.td)}>{t('detail.items.total')}</td>
                <td {...stylex.props(styles.td)} />
                <td {...stylex.props(styles.td, styles.num)}>
                  {formatPrice(order.total, order.currency, locale)}
                </td>
              </tr>
              {order.refundedAmount > 0 ? (
                <tr {...stylex.props(styles.totalsRow)}>
                  <td {...stylex.props(styles.td)}>{t('detail.items.netAfterRefunds')}</td>
                  <td {...stylex.props(styles.td)} />
                  <td {...stylex.props(styles.td, styles.num)}>
                    {formatPrice(netPaid, order.currency, locale)}
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </Card>
      </section>

      <section {...stylex.props(styles.section)}>
        <h2 {...stylex.props(styles.heading)}>{t('detail.payments.heading')}</h2>
        <Card padding="none" xstyle={styles.card}>
          {order.payments.length === 0 ? (
            <p {...stylex.props(styles.empty)}>{t('detail.payments.empty')}</p>
          ) : (
            <table {...stylex.props(styles.table)}>
              <thead>
                <tr>
                  <th {...stylex.props(styles.th)}>{t('detail.payments.method')}</th>
                  <th {...stylex.props(styles.th)}>{t('detail.payments.provider')}</th>
                  <th {...stylex.props(styles.th)}>{t('detail.payments.status')}</th>
                  <th {...stylex.props(styles.th, styles.num)}>{t('detail.payments.amount')}</th>
                  <th {...stylex.props(styles.th, styles.num)}>{t('detail.payments.refunded')}</th>
                </tr>
              </thead>
              <tbody>
                {order.payments.map((payment) => (
                  <tr key={payment.id}>
                    <td {...stylex.props(styles.td)}>
                      {payment.methodLabel ?? t(METHOD_LABEL_KEYS[payment.method])}
                    </td>
                    <td {...stylex.props(styles.td, styles.muted, styles.mono)}>
                      {payment.provider}
                    </td>
                    <td {...stylex.props(styles.td, styles.muted)}>
                      {t(PAYMENT_STATUS_LABEL_KEYS[payment.status])}
                    </td>
                    <td {...stylex.props(styles.td, styles.num)}>
                      {formatPrice(payment.amount, order.currency, locale)}
                    </td>
                    <td {...stylex.props(styles.td, styles.debit)}>
                      {payment.refundedAmount > 0
                        ? `−${formatPrice(payment.refundedAmount, order.currency, locale)}`
                        : '-'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>
      </section>

      <section {...stylex.props(styles.section)}>
        <div {...stylex.props(styles.refundHead)}>
          <h2 {...stylex.props(styles.heading)}>{t('detail.refunds.heading')}</h2>
          {canRefund && captured ? (
            <RefundButton
              orderId={order.id}
              refundable={refundable}
              currency={order.currency}
              toCard={isHostedPaymentProvider(captured.provider)}
              hasProducts={order.items.some((item) => item.productVariantId !== null)}
              forMember={order.memberId !== null}
            />
          ) : null}
        </div>
        {unconfirmed > 0 ? (
          <p role="status" {...stylex.props(styles.muted)}>
            {t('detail.refundForm.pendingTitle', {
              amount: formatPrice(unconfirmed, order.currency, locale),
            })}
          </p>
        ) : null}
        <Card padding="none" xstyle={styles.card}>
          {order.refunds.length === 0 ? (
            <p {...stylex.props(styles.empty)}>{t('detail.refunds.empty')}</p>
          ) : (
            <table {...stylex.props(styles.table)}>
              <thead>
                <tr>
                  <th {...stylex.props(styles.th)}>{t('detail.refunds.when')}</th>
                  <th {...stylex.props(styles.th)}>{t('detail.refunds.reason')}</th>
                  <th {...stylex.props(styles.th)}>{t('detail.refunds.stockReturned')}</th>
                  <th {...stylex.props(styles.th, styles.num)}>{t('detail.refunds.amount')}</th>
                </tr>
              </thead>
              <tbody>
                {order.refunds.map((refund) => (
                  <tr key={refund.id}>
                    <td {...stylex.props(styles.td, styles.muted)}>
                      {formatDateTime(refund.createdAt)}
                    </td>
                    <td {...stylex.props(styles.td)}>{refund.reason}</td>
                    <td {...stylex.props(styles.td, styles.muted)}>
                      {refund.restockItems
                        ? t('detail.refunds.restockedYes')
                        : t('detail.refunds.restockedNo')}
                    </td>
                    <td {...stylex.props(styles.td, styles.debit)}>
                      −{formatPrice(refund.amount, order.currency, locale)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>
      </section>

      <section {...stylex.props(styles.section)}>
        <h2 {...stylex.props(styles.heading)}>{t('detail.history.heading')}</h2>
        <Card padding="none">
          <div {...stylex.props(styles.timeline)}>
            {order.statusTimeline.map((entry, index) => (
              <div key={`${entry.status}-${index}`} {...stylex.props(styles.timelineRow)}>
                <span {...stylex.props(styles.timelineWhen)}>{formatDateTime(entry.at)}</span>
                <Badge
                  tone={STATUS_TONES[entry.status] ?? 'neutral'}
                  label={t(STATUS_LABEL_KEYS[entry.status])}
                />
              </div>
            ))}
          </div>
        </Card>
      </section>
    </div>
  );
}
