'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import * as stylex from '@stylexjs/stylex';
import { Dialog } from '@astryxdesign/core/Dialog';
import { Layout, LayoutContent } from '@astryxdesign/core/Layout';
import type { InvoicePaymentMethod } from '@fit/types';
import { Button } from '@fit/ui-kit';
import { useToast } from '@/components/ui';
import { DialogHeader } from '@/components/ui/dialog-header';
import { formatPrice } from '../format';
import { payInvoiceAction } from './actions';

/** A transfer first: it is the one nobody sees at the desk, and why this exists. */
const METHODS: readonly InvoicePaymentMethod[] = ['bank_transfer', 'cash', 'card'];

const styles = stylex.create({
  content: { padding: '1.5rem', display: 'flex', flexDirection: 'column', gap: '1.25rem' },
  invoice: { margin: 0, fontSize: '1rem', fontWeight: 600, color: 'var(--color-text-primary)' },
  methods: {
    margin: 0,
    padding: 0,
    borderWidth: 0,
    display: 'flex',
    flexDirection: 'column',
    gap: '0.5rem',
  },
  legend: {
    padding: 0,
    marginBottom: '0.5rem',
    fontSize: '0.8125rem',
    fontWeight: 600,
    color: 'var(--color-text-primary)',
  },
  method: {
    display: 'flex',
    alignItems: 'center',
    gap: '0.75rem',
    minHeight: '2.75rem',
    paddingInline: '0.875rem',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'var(--color-border)',
    borderRadius: 'var(--radius-element)',
    cursor: 'pointer',
    fontSize: '0.9375rem',
    color: 'var(--color-text-primary)',
  },
  chosen: { borderColor: 'var(--color-accent)' },
  hint: {
    margin: 0,
    fontSize: '0.8125rem',
    lineHeight: 1.5,
    color: 'var(--color-text-secondary)',
  },
  error: { margin: 0, fontSize: '0.875rem', color: 'var(--color-error)' },
  actions: { display: 'flex', flexWrap: 'wrap', justifyContent: 'flex-end', gap: '0.75rem' },
});

/**
 * "Mark as paid" on an unpaid invoice: staff say how the money came and confirm.
 * Asks first, because it adds the sum to the day's takings and is undone only by a
 * refund. Shown to `BillingManage`; the action and the API both re-check.
 */
export function MarkPaidButton({
  invoice,
}: {
  invoice: { id: string; number: string; amount: number; currency: string };
}) {
  const t = useTranslations('admin.invoicesHub.markPaid');
  const locale = useLocale();
  const router = useRouter();
  const { toast } = useToast();
  const [open, setOpen] = useState(false);
  const [method, setMethod] = useState<InvoicePaymentMethod>('bank_transfer');
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function confirm(): void {
    setError(null);
    startTransition(async () => {
      const result = await payInvoiceAction(invoice.id, method);
      if (result.ok) {
        setOpen(false);
        toast(t('done', { number: result.data.number }), { tone: 'success', icon: 'check' });
      } else {
        setError(result.error);
      }
      // Also after a refusal: somebody else may have marked it first.
      router.refresh();
    });
  }

  return (
    <>
      <Button
        variant="secondary"
        size="inline"
        onClick={() => {
          setError(null);
          setMethod('bank_transfer');
          setOpen(true);
        }}
        aria-label={t('buttonAria', { number: invoice.number })}
        label={t('button')}
      />
      <Dialog
        isOpen={open}
        onOpenChange={setOpen}
        purpose="form"
        aria-label={t('title')}
        width="28rem"
        padding={6}
      >
        <Layout
          header={<DialogHeader title={t('title')} hasDivider={false} onOpenChange={setOpen} />}
          content={
            <LayoutContent padding={0} isScrollable xstyle={styles.content}>
              <p {...stylex.props(styles.invoice)}>
                {invoice.number} · {formatPrice(invoice.amount, invoice.currency, locale)}
              </p>
              <fieldset {...stylex.props(styles.methods)} disabled={pending}>
                <legend {...stylex.props(styles.legend)}>{t('how')}</legend>
                {METHODS.map((value) => (
                  <label
                    key={value}
                    {...stylex.props(styles.method, method === value && styles.chosen)}
                  >
                    <input
                      type="radio"
                      name={`paid-${invoice.id}`}
                      checked={method === value}
                      onChange={() => setMethod(value)}
                    />
                    {t(`methods.${value}`)}
                  </label>
                ))}
              </fieldset>
              <p {...stylex.props(styles.hint)}>{t('hint')}</p>
              {error ? (
                <p role="alert" {...stylex.props(styles.error)}>
                  {error}
                </p>
              ) : null}
              <div {...stylex.props(styles.actions)}>
                <Button
                  variant="secondary"
                  size="card"
                  onClick={() => setOpen(false)}
                  disabled={pending}
                  label={t('cancel')}
                />
                <Button
                  variant="primary"
                  size="card"
                  onClick={confirm}
                  disabled={pending}
                  label={pending ? t('saving') : t('confirm')}
                />
              </div>
            </LayoutContent>
          }
        />
      </Dialog>
    </>
  );
}
