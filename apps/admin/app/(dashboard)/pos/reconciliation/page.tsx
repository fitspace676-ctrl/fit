import { getGymTimeZone } from '@/lib/gym-locale';
import type { Metadata } from 'next';
import { Card } from '@fit/ui-kit';
import * as stylex from '@stylexjs/stylex';
import {
  businessDateSchema,
  Permission,
  roleHasPermission,
  type CashReconciliationReport,
  type PaymentMethod,
} from '@fit/types';
import { getLocale, getTranslations } from 'next-intl/server';
import { getServerSession } from '@/lib/session';
import { fetchActiveLocations, getActiveLocationId } from '@/lib/active-location-server';
import { ApiError, fetchCashReconciliation } from '@/lib/api';
import { formatPrice } from '@/app/(dashboard)/shop/format-price';
import { Icon } from '@/components/ui';
import { ReconciliationDateForm } from './reconciliation-date-form';
import { CashCountForm } from './cash-count-form';
import { createDateTimeFormat } from '@fit/i18n';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('admin.posReconciliation.meta');
  return {
    title: t('title'),
    description: t('description'),
  };
}

// The report reflects the live day's takings and the staff session token, so it
// must never be statically rendered or cached.
export const dynamic = 'force-dynamic';

/** Next 15 hands `searchParams` as a promise of raw (string | string[]) values. */
type SearchParams = Record<string, string | string[] | undefined>;

/** Translation keys for each settlement method, in the report's order. */
const METHOD_LABEL_KEYS: Record<
  PaymentMethod,
  'methods.cash' | 'methods.card' | 'methods.bank_transfer' | 'methods.member_account'
> = {
  cash: 'methods.cash',
  card: 'methods.card',
  bank_transfer: 'methods.bank_transfer',
  member_account: 'methods.member_account',
};

/** Today as a `YYYY-MM-DD` string — the default day the report opens on. */
function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

const styles = stylex.create({
  forbiddenPage: {
    display: 'flex',
    flexDirection: 'column',
    gap: '0.75rem',
    padding: '1.5rem',
  },
  page: {
    display: 'flex',
    flexDirection: 'column',
    gap: '1.5rem',
    padding: '1.5rem',
  },
  header: {
    display: 'flex',
    flexDirection: 'column',
    gap: '0.25rem',
  },
  title: {
    margin: 0,
    fontFamily: 'var(--font-family-heading)',
    fontSize: {
      default: '1.5rem',
      '@media (min-width: 640px)': '1.875rem',
    },
    fontWeight: 800,
    letterSpacing: '-0.02em',
    color: 'var(--color-text-primary)',
  },
  subtitle: {
    margin: 0,
    maxWidth: '42rem',
    fontSize: '0.875rem',
    color: 'var(--color-text-secondary)',
  },
  scope: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: '0.5rem',
    marginTop: '0.25rem',
    fontSize: '0.8125rem',
    color: 'var(--color-text-secondary)',
  },
  scopeLabel: {
    fontSize: '0.6875rem',
    fontWeight: 700,
    letterSpacing: '0.06em',
    textTransform: 'uppercase',
  },
  scopeValue: {
    fontWeight: 600,
    color: 'var(--color-text-primary)',
  },
  scopeCaveat: {
    paddingInline: '0.5rem',
    paddingBlock: '0.125rem',
    borderRadius: 'var(--radius-element)',
    backgroundColor: 'var(--color-background-muted)',
  },
  errorCard: {
    display: 'flex',
    alignItems: 'center',
    gap: '0.75rem',
    padding: '1rem',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'var(--color-error)',
    backgroundColor: 'var(--color-error-muted)',
  },
  errorIcon: {
    width: '1.25rem',
    height: '1.25rem',
    flexShrink: 0,
    color: 'var(--color-error)',
  },
  errorText: {
    fontSize: '0.875rem',
    color: 'var(--color-error)',
  },
  report: {
    display: 'flex',
    flexDirection: 'column',
    gap: '1.5rem',
  },
  tableCard: {
    overflowX: 'auto',
  },
  table: {
    width: '100%',
    borderCollapse: 'collapse',
    fontSize: '0.875rem',
  },
  headRow: {
    borderBottomWidth: '1px',
    borderBottomStyle: 'solid',
    borderBottomColor: 'var(--color-border)',
  },
  th: {
    paddingInline: '1rem',
    paddingBlock: '0.75rem',
    fontFamily: 'var(--font-family-code)',
    fontSize: '0.6875rem',
    fontWeight: 600,
    textTransform: 'uppercase',
    letterSpacing: '0.15em',
    color: 'var(--color-text-secondary)',
  },
  right: {
    textAlign: 'right',
  },
  bodyRow: {
    borderBottomWidth: '1px',
    borderBottomStyle: 'solid',
    borderBottomColor: 'var(--color-border)',
  },
  cashRow: {
    backgroundColor: 'var(--color-accent-muted)',
  },
  methodCell: {
    paddingInline: '1rem',
    paddingBlock: '0.75rem',
    fontWeight: 500,
    color: 'var(--color-text-primary)',
  },
  countCell: {
    paddingInline: '1rem',
    paddingBlock: '0.75rem',
    textAlign: 'right',
    fontFamily: 'var(--font-family-code)',
    fontVariantNumeric: 'tabular-nums',
    color: 'var(--color-text-secondary)',
  },
  totalCell: {
    paddingInline: '1rem',
    paddingBlock: '0.75rem',
    textAlign: 'right',
    fontFamily: 'var(--font-family-code)',
    fontVariantNumeric: 'tabular-nums',
    color: 'var(--color-text-primary)',
  },
  tfoot: {
    borderTopWidth: '1px',
    borderTopStyle: 'solid',
    borderTopColor: 'var(--color-border)',
    backgroundColor: 'var(--color-background-muted)',
  },
  footLabelCell: {
    paddingInline: '1rem',
    paddingBlock: '0.75rem',
    fontWeight: 600,
    color: 'var(--color-text-primary)',
  },
  footValueCell: {
    paddingInline: '1rem',
    paddingBlock: '0.75rem',
    textAlign: 'right',
    fontFamily: 'var(--font-family-code)',
    fontWeight: 600,
    fontVariantNumeric: 'tabular-nums',
    color: 'var(--color-text-primary)',
  },
  generatedAt: {
    margin: 0,
    fontSize: '0.75rem',
    color: 'var(--color-text-secondary)',
  },
});

/**
 * The end-of-day cash reconciliation report (T7.5). Server-renders the day's
 * captured takings grouped by settlement method from `GET /orders/reconciliation`,
 * keyed by the `?date=` search param (defaulting to today). The whole `/pos` area
 * already requires staff (middleware); selling reads on `ProductRead` but the
 * money report is a billing concern, so this page gates on `BillingRead` and shows
 * a forbidden notice rather than a broken report for anyone without it.
 *
 * The date picker and the counted-cash variance are the only interactive bits, so
 * they are thin client islands; the table itself is server-rendered.
 */
export default async function ReconciliationPage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  const [timeZone, session, locale, t] = await Promise.all([
    getGymTimeZone(),
    getServerSession(),
    getLocale(),
    getTranslations('admin.posReconciliation'),
  ]);
  const canView = session !== null && roleHasPermission(session.role, Permission.SalesHistoryRead);

  if (!canView) {
    return (
      <div {...stylex.props(styles.forbiddenPage)}>
        <h1 {...stylex.props(styles.title)}>{t('title')}</h1>
        <Card padding="none" role="alert" xstyle={styles.errorCard}>
          <Icon name="info" {...stylex.props(styles.errorIcon)} />
          <span {...stylex.props(styles.errorText)}>{t('forbidden')}</span>
        </Card>
      </div>
    );
  }

  const raw = await searchParams;
  const rawDate = typeof raw.date === 'string' ? raw.date : undefined;
  // Validate against the same schema the API uses; a malformed/hand-edited date
  // falls back to today rather than erroring.
  const date = businessDateSchema.safeParse(rawDate).success ? (rawDate as string) : todayIso();

  // WHICH TILL IS BEING COUNTED. A drawer belongs to a branch: two branches each
  // count their own float, and a variance is only actionable against the one
  // drawer it came out of. Pooling every branch's takings into a single expected
  // cash figure produces a number no one can balance, so the branch is resolved
  // here (top-bar cookie, or an explicit `?locationId=`), passed to the report,
  // and — crucially — stated on the screen. In "All locations" mode the figure is
  // still shown, but labelled as the un-split total it is rather than left to read
  // as one till's.
  const [locationId, locations, tCommon] = await Promise.all([
    getActiveLocationId(raw),
    fetchActiveLocations(),
    getTranslations('admin.common'),
  ]);
  // The id is already validated against this same (request-memoised) roster, so
  // the lookup cannot realistically miss; falling back to the id rather than to
  // "All locations" keeps a miss from reading as the opposite of what it is.
  const branchName = locationId
    ? (locations.find((location) => location.id === locationId)?.name ?? locationId)
    : null;

  let report: CashReconciliationReport | null = null;
  let error: string | null = null;
  try {
    report = await fetchCashReconciliation(date, locationId);
  } catch (caught) {
    error =
      caught instanceof ApiError
        ? t('loadError', { status: caught.status, message: caught.message })
        : t('apiUnreachable');
  }

  const generatedTimestamp =
    report !== null
      ? createDateTimeFormat(locale, {
          timeZone,
          day: '2-digit',
          month: '2-digit',
          year: 'numeric',
          hour: '2-digit',
          minute: '2-digit',
        }).format(new Date(report.generatedAt))
      : null;

  return (
    <div {...stylex.props(styles.page)}>
      <header {...stylex.props(styles.header)}>
        <h1 {...stylex.props(styles.title)}>{t('title')}</h1>
        <p {...stylex.props(styles.subtitle)}>{t('subtitle')}</p>
        <p {...stylex.props(styles.scope)}>
          <span {...stylex.props(styles.scopeLabel)}>{tCommon('locationLabel')}</span>
          <span {...stylex.props(styles.scopeValue)}>{branchName ?? tCommon('allLocations')}</span>
          {locationId === undefined ? (
            <span {...stylex.props(styles.scopeCaveat)}>{tCommon('notSplitByBranch')}</span>
          ) : null}
        </p>
      </header>

      <ReconciliationDateForm date={date} />

      {error !== null ? (
        <Card padding="none" role="alert" xstyle={styles.errorCard}>
          <Icon name="info" {...stylex.props(styles.errorIcon)} />
          <span {...stylex.props(styles.errorText)}>{error}</span>
        </Card>
      ) : report !== null ? (
        <div {...stylex.props(styles.report)}>
          <Card padding="none" xstyle={styles.tableCard}>
            <table {...stylex.props(styles.table)}>
              <thead>
                <tr {...stylex.props(styles.headRow)}>
                  <th {...stylex.props(styles.th)}>{t('table.method')}</th>
                  <th {...stylex.props(styles.th, styles.right)}>{t('table.sales')}</th>
                  <th {...stylex.props(styles.th, styles.right)}>{t('table.total')}</th>
                </tr>
              </thead>
              <tbody>
                {report.methods.map((row) => (
                  <tr
                    key={row.method}
                    {...stylex.props(styles.bodyRow, row.method === 'cash' && styles.cashRow)}
                  >
                    <td {...stylex.props(styles.methodCell)}>{t(METHOD_LABEL_KEYS[row.method])}</td>
                    <td {...stylex.props(styles.countCell)}>{row.count}</td>
                    <td {...stylex.props(styles.totalCell)}>
                      {formatPrice(row.total, report.currency, locale)}
                    </td>
                  </tr>
                ))}
              </tbody>
              <tfoot {...stylex.props(styles.tfoot)}>
                <tr>
                  <td {...stylex.props(styles.footLabelCell)}>{t('table.totalRow')}</td>
                  <td {...stylex.props(styles.footValueCell)}>{report.salesCount}</td>
                  <td {...stylex.props(styles.footValueCell)}>
                    {formatPrice(report.grossTotal, report.currency, locale)}
                  </td>
                </tr>
              </tfoot>
            </table>
          </Card>

          <CashCountForm expectedCash={report.expectedCash} currency={report.currency} />

          <p {...stylex.props(styles.generatedAt)}>
            {t('generatedAt', { timestamp: generatedTimestamp ?? '' })}
          </p>
        </div>
      ) : null}
    </div>
  );
}
