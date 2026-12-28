'use client';

import { useState, useTransition } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import {
  georgianInvoiceDescription,
  invoiceDiscount,
  type AdminInvoiceRow,
  type InvoiceStatus,
} from '@fit/types';
import { Badge, Card, type BadgeTone } from '@fit/ui-kit';
import { Icon, useToast } from '@/components/ui';
import { adminPath } from '@/lib/base-path';
import { formatPrice } from '../format';
import { formatInvoiceDate, invoiceTypeLabel, isOverdue } from './format';
import { emailInvoiceAction } from './actions';
import { MarkPaidButton } from './mark-paid-button';

/** Header cell styling, shared by every column. */
const TH_CLASS =
  'whitespace-nowrap px-4 py-3 text-left text-[11px] font-semibold uppercase tracking-[0.12em] text-ink-500 dark:text-ink-400';

/** Body cell styling. */
const TD_CLASS = 'px-4 py-3 text-sm text-ink-700 dark:text-ink-200';

const STATUS_TONE: Record<InvoiceStatus, BadgeTone> = {
  PAID: 'positive',
  PENDING: 'pending',
  FAILED: 'danger',
  REFUNDED: 'neutral',
  CANCELLED: 'neutral',
};

/**
 * Shared styling for the row's three actions, so they read as one control group.
 * Icon-only squares: with text labels the group took a third of the row and
 * squeezed the invoice number onto three lines. The name is in `title` (tooltip)
 * and the accessible label.
 */
const ACTION_CLASS =
  'inline-flex h-8 w-8 items-center justify-center rounded-btn text-xs font-semibold text-ink-600 ring-1 ring-inset ring-ink-200 hover:text-ink-900 disabled:cursor-not-allowed disabled:opacity-40 dark:text-ink-300 dark:ring-white/10 dark:hover:text-white';

/**
 * The gym's invoices as a table, with the two per-row actions staff need: download the
 * PDF and email it to the member.
 *
 * The download is a plain `<a>` to the admin's own proxy route rather than a fetch —
 * the staff session is an httpOnly cookie the browser cannot forward as a bearer
 * token, so the server route re-attaches it and streams the PDF back as an attachment.
 *
 * Emailing is a server action. Its two expected failures — outbound mail not
 * configured, and a member with no address — come back as sentences and are shown as
 * a toast, because neither is something the staffer can fix from this screen.
 */
export function InvoicesTable({
  invoices,
  canManage,
  showBranch,
}: {
  invoices: AdminInvoiceRow[];
  canManage: boolean;
  /**
   * Render the BRANCH column. True only in "All locations" mode, resolved by the
   * page from the console's active branch.
   *
   * This roster EXPANDS — one row per document, and in all-branches mode two
   * adjacent rows can belong to different branches with nothing else on the row
   * saying which — so the column is the only place the distinction can appear. The
   * same case `pos/orders` and the members roster make, and it is hidden under the
   * same condition they hide theirs: once the chrome names a branch, every row
   * repeats that one constant and the column is width taken from the money figures
   * the table exists to show. (Contrast `InventorySummary`, which aggregates and so
   * deliberately carries no branch at all.)
   */
  showBranch: boolean;
}) {
  const t = useTranslations('admin.invoicesHub');
  const locale = useLocale();
  const { toast } = useToast();
  const [sendingId, setSendingId] = useState<string | null>(null);
  const [, startTransition] = useTransition();

  function sendEmail(invoice: AdminInvoiceRow): void {
    setSendingId(invoice.id);
    startTransition(async () => {
      const result = await emailInvoiceAction(invoice.id);
      setSendingId(null);
      if (result.ok) {
        toast(t('table.toastSent', { number: invoice.number, to: result.data.to }), {
          tone: 'success',
          icon: 'mail',
        });
      } else {
        toast(result.error, { tone: 'danger', icon: 'info' });
      }
    });
  }

  if (invoices.length === 0) {
    return (
      <Card>
        <Icon name="download" className="mx-auto h-9 w-9 text-ink-300 dark:text-ink-600" sw={1.8} />
        <p className="mt-3 font-display text-lg font-bold text-ink-900 dark:text-white">
          {t('table.emptyTitle')}
        </p>
        <p className="mt-1 text-sm text-ink-500 dark:text-ink-400">{t('table.emptyBody')}</p>
      </Card>
    );
  }

  return (
    <Card>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[56rem] border-collapse">
          <thead>
            <tr className="border-b border-ink-200 dark:border-white/10">
              <th className={TH_CLASS}>{t('table.columns.number')}</th>
              <th className={TH_CLASS}>{t('table.columns.status')}</th>
              <th className={TH_CLASS}>{t('table.columns.member')}</th>
              {showBranch ? <th className={TH_CLASS}>{t('table.columns.branch')}</th> : null}
              <th className={TH_CLASS}>{t('table.columns.type')}</th>
              <th className={TH_CLASS}>{t('table.columns.issued')}</th>
              <th className={TH_CLASS}>{t('table.columns.due')}</th>
              <th className={`${TH_CLASS} text-right`}>{t('table.columns.amount')}</th>
              <th className={`${TH_CLASS} text-right`}>{t('table.columns.actions')}</th>
            </tr>
          </thead>
          <tbody>
            {invoices.map((invoice) => {
              const unpaid = invoice.status === 'PENDING' || invoice.status === 'FAILED';
              const overdue = unpaid && isOverdue(invoice.dueDate);
              const discount = invoiceDiscount(invoice);
              return (
                <tr
                  key={invoice.id}
                  className="border-b border-ink-100 last:border-0 dark:border-white/[0.06]"
                >
                  <td className={`${TD_CLASS} whitespace-nowrap font-mono tabular-nums`}>
                    {invoice.number}
                  </td>
                  <td className={`${TD_CLASS} whitespace-nowrap`}>
                    <div className="flex flex-col items-start gap-1.5">
                      <Badge
                        tone={STATUS_TONE[invoice.status]}
                        label={t(`statuses.${invoice.status}`)}
                      />
                      {canManage && invoice.payable ? <MarkPaidButton invoice={invoice} /> : null}
                    </div>
                  </td>
                  <td className={TD_CLASS}>
                    <div className="font-medium text-ink-900 dark:text-white">
                      {invoice.memberName ?? '-'}
                    </div>
                    {invoice.description ? (
                      <div className="max-w-xs truncate text-xs text-ink-500 dark:text-ink-400">
                        {locale === 'ka'
                          ? georgianInvoiceDescription(invoice.description)
                          : invoice.description}
                      </div>
                    ) : null}
                  </td>
                  {/* A branchless invoice gets the same dash every other optional
                      column uses. It means "not attributable" — the member was
                      purged, or their branch was retired — and it is only ever
                      reachable here, in all-branches mode, because the API matches
                      the branch by equality with no NULL arm. A blank cell would
                      read as a row that failed to load; naming a branch would put
                      the debt on one that never billed it. */}
                  {showBranch ? (
                    <td className={`${TD_CLASS} whitespace-nowrap text-ink-500 dark:text-ink-400`}>
                      {invoice.locationName ?? '-'}
                    </td>
                  ) : null}
                  <td className={`${TD_CLASS} whitespace-nowrap`}>
                    {invoiceTypeLabel(invoice.type, t)}
                  </td>
                  <td className={`${TD_CLASS} whitespace-nowrap`}>
                    {formatInvoiceDate(invoice.issuedAt, locale)}
                  </td>
                  <td className={`${TD_CLASS} whitespace-nowrap`}>
                    <span
                      className={
                        overdue ? 'font-semibold text-danger-600 dark:text-danger-400' : undefined
                      }
                    >
                      {formatInvoiceDate(invoice.dueDate, locale)}
                    </span>
                    {overdue ? (
                      <span className="block text-[11px] font-semibold uppercase tracking-wide text-danger-600 dark:text-danger-400">
                        {t('table.overdue')}
                      </span>
                    ) : null}
                  </td>
                  <td className={`${TD_CLASS} text-right font-mono tabular-nums`}>
                    {formatPrice(invoice.amount, invoice.currency, locale)}
                    {discount ? (
                      <span className="block whitespace-nowrap text-[11px] text-ink-500 dark:text-ink-400">
                        {t('table.discount', {
                          price: formatPrice(discount.price, invoice.currency, locale),
                          percent: discount.percent,
                        })}
                      </span>
                    ) : null}
                  </td>
                  <td className={`${TD_CLASS} text-right`}>
                    <div className="inline-flex items-center gap-1">
                      {/* Both are plain anchors so the browser handles the file
                          itself, which is also why the basePath is ours to add. */}
                      <a
                        href={adminPath(`/payments/invoices/${invoice.id}/pdf?view=1`)}
                        target="_blank"
                        rel="noopener noreferrer"
                        className={ACTION_CLASS}
                        aria-label={t('table.viewAria', { number: invoice.number })}
                        title={t('table.viewAria', { number: invoice.number })}
                      >
                        <Icon name="eye" className="h-4 w-4" sw={2} />
                      </a>
                      <a
                        href={adminPath(`/payments/invoices/${invoice.id}/pdf`)}
                        className={ACTION_CLASS}
                        aria-label={t('table.downloadAria', { number: invoice.number })}
                        title={t('table.downloadAria', { number: invoice.number })}
                      >
                        <Icon name="download" className="h-4 w-4" sw={2} />
                      </a>
                      {canManage ? (
                        <button
                          type="button"
                          onClick={() => sendEmail(invoice)}
                          // Nothing to send to when the member is gone or has no address;
                          // the API would 422, so don't offer the action at all.
                          disabled={sendingId === invoice.id || !invoice.memberEmail}
                          aria-label={
                            sendingId === invoice.id
                              ? t('table.sending')
                              : invoice.memberEmail
                                ? t('table.emailTitle', {
                                    number: invoice.number,
                                    email: invoice.memberEmail,
                                  })
                                : t('table.noMemberEmail')
                          }
                          title={
                            invoice.memberEmail
                              ? t('table.emailTitle', {
                                  number: invoice.number,
                                  email: invoice.memberEmail,
                                })
                              : t('table.noMemberEmail')
                          }
                          className={ACTION_CLASS}
                        >
                          {sendingId === invoice.id ? (
                            <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-current border-t-transparent" />
                          ) : (
                            <Icon name="mail" className="h-4 w-4" sw={2} />
                          )}
                        </button>
                      ) : null}
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </Card>
  );
}
