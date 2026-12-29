'use client';

import { useState, useTransition, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import * as stylex from '@stylexjs/stylex';
import { Dialog } from '@astryxdesign/core/Dialog';
import { Layout, LayoutContent } from '@astryxdesign/core/Layout';
import { Button } from '@fit/ui-kit';
import { Input, Label, useToast } from '@/components/ui';
import { DialogHeader } from '@/components/ui/dialog-header';
import { formatPrice } from '../../../shop/format-price';
import { refundOrderAction, type RefundError } from './actions';

const styles = stylex.create({
  content: { padding: '1.5rem', display: 'flex', flexDirection: 'column', gap: '1.25rem' },
  form: { display: 'flex', flexDirection: 'column', gap: '1.25rem' },
  left: { margin: 0, fontSize: '1rem', fontWeight: 600, color: 'var(--color-text-primary)' },
  field: { display: 'flex', flexDirection: 'column', gap: '0.5rem' },
  check: {
    display: 'flex',
    alignItems: 'center',
    gap: '0.75rem',
    minHeight: '2.75rem',
    cursor: 'pointer',
    fontSize: '0.9375rem',
    color: 'var(--color-text-primary)',
  },
  hint: {
    margin: 0,
    fontSize: '0.8125rem',
    lineHeight: 1.5,
    color: 'var(--color-text-secondary)',
  },
  error: { margin: 0, fontSize: '0.875rem', color: 'var(--color-error)' },
  actions: { display: 'flex', flexWrap: 'wrap', justifyContent: 'flex-end', gap: '0.75rem' },
});

/** "12.50" or "12,50" in minor units; `null` when it is not a plain money amount. */
export function parseAmount(text: string): number | null {
  const match = /^(\d{1,7})(?:[.,](\d{1,2}))?$/.exec(text.trim());
  if (!match) return null;
  return Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0'));
}

/**
 * Refund all or part of a sale. Asks first: an online refund leaves the gym's bank
 * account at once. Shown to `PaymentRefund`; the action and the API both re-check.
 */
export function RefundButton({
  orderId,
  refundable,
  currency,
  toCard,
  hasProducts,
  forMember,
}: {
  orderId: string;
  /** What is left to refund, in minor units. */
  refundable: number;
  currency: string;
  /** Paid online: the provider returns the money itself. */
  toCard: boolean;
  hasProducts: boolean;
  forMember: boolean;
}) {
  const t = useTranslations('admin.posOrders.detail.refundForm');
  const locale = useLocale();
  const router = useRouter();
  const { toast } = useToast();
  const [open, setOpen] = useState(false);
  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState('');
  const [restock, setRestock] = useState(hasProducts);
  const [fields, setFields] = useState<{ amount?: boolean; reason?: boolean }>({});
  const [error, setError] = useState<RefundError | null>(null);
  const [pending, startTransition] = useTransition();

  const minor = parseAmount(amount);
  const valid = minor !== null && minor > 0 && minor <= refundable;
  const money = (value: number) => formatPrice(value, currency, locale);
  // Sending again could pay twice: the page has to be read afresh first.
  const closed = error === 'unexpected';

  function show(): void {
    setAmount((refundable / 100).toFixed(2));
    setReason('');
    setRestock(hasProducts);
    setFields({});
    setError(null);
    setOpen(true);
  }

  function submit(event: FormEvent): void {
    event.preventDefault();
    if (pending || closed) return;
    const missing = reason.trim() === '';
    setFields({ amount: !valid, reason: missing });
    if (!valid || missing) return;
    setError(null);
    startTransition(async () => {
      const result = await refundOrderAction(orderId, {
        amount: minor,
        reason: reason.trim(),
        restockItems: hasProducts && restock,
      }).catch(() => ({ ok: false as const, error: 'unexpected' as const }));
      if (result.ok) {
        setOpen(false);
        toast(t('done', { amount: money(minor) }), { tone: 'success', icon: 'check' });
      } else if (result.error === 'pending') {
        // On its way: the page shows it as unconfirmed from here on.
        setOpen(false);
        toast(t('errors.pending'), { tone: 'info', icon: 'info' });
      } else {
        setError(result.error);
      }
      router.refresh();
    });
  }

  return (
    <>
      <Button variant="secondary" onClick={show} label={t('button')} />
      <Dialog
        isOpen={open}
        onOpenChange={(next) => {
          if (!pending) setOpen(next);
        }}
        purpose="form"
        aria-label={t('title')}
        width="28rem"
        padding={6}
      >
        <Layout
          header={<DialogHeader title={t('title')} hasDivider={false} onOpenChange={setOpen} />}
          content={
            <LayoutContent padding={0} isScrollable xstyle={styles.content}>
              <form onSubmit={submit} noValidate {...stylex.props(styles.form)}>
                <p {...stylex.props(styles.left)}>{t('left', { amount: money(refundable) })}</p>
                <div {...stylex.props(styles.field)}>
                  <Label htmlFor="refund-amount">{t('amount')}</Label>
                  <Input
                    id="refund-amount"
                    inputMode="decimal"
                    autoComplete="off"
                    value={amount}
                    disabled={pending || closed}
                    onChange={(event) => setAmount(event.target.value)}
                    invalid={fields.amount}
                    aria-describedby="refund-amount-note"
                  />
                  <p
                    id="refund-amount-note"
                    role={fields.amount ? 'alert' : undefined}
                    {...stylex.props(fields.amount ? styles.error : styles.hint)}
                  >
                    {fields.amount
                      ? t('amountInvalid', { amount: money(refundable) })
                      : t('amountHint')}
                  </p>
                </div>
                <div {...stylex.props(styles.field)}>
                  <Label htmlFor="refund-reason">{t('reason')}</Label>
                  <Input
                    id="refund-reason"
                    autoComplete="off"
                    maxLength={500}
                    placeholder={t('reasonPlaceholder')}
                    value={reason}
                    disabled={pending || closed}
                    onChange={(event) => setReason(event.target.value)}
                    invalid={fields.reason}
                    aria-describedby={fields.reason ? 'refund-reason-error' : undefined}
                  />
                  {fields.reason ? (
                    <p id="refund-reason-error" role="alert" {...stylex.props(styles.error)}>
                      {t('reasonRequired')}
                    </p>
                  ) : null}
                </div>
                {hasProducts ? (
                  <label {...stylex.props(styles.check)}>
                    <input
                      type="checkbox"
                      checked={restock}
                      disabled={pending || closed}
                      onChange={(event) => setRestock(event.target.checked)}
                    />
                    {t('restock')}
                  </label>
                ) : null}
                <p {...stylex.props(styles.hint)}>{t(toCard ? 'toCard' : 'byHand')}</p>
                {forMember ? <p {...stylex.props(styles.hint)}>{t('keepsMembership')}</p> : null}
                {error ? (
                  <p role="alert" {...stylex.props(styles.error)}>
                    {t(`errors.${error}`)}
                  </p>
                ) : null}
                <div {...stylex.props(styles.actions)}>
                  <Button
                    type="button"
                    variant="secondary"
                    size="card"
                    onClick={() => setOpen(false)}
                    disabled={pending}
                    label={t('cancel')}
                  />
                  <Button
                    type="submit"
                    variant="primary"
                    size="card"
                    disabled={pending || closed}
                    label={
                      pending
                        ? t('sending')
                        : t('confirm', { amount: money(valid ? minor : refundable) })
                    }
                  />
                </div>
              </form>
            </LayoutContent>
          }
        />
      </Dialog>
    </>
  );
}
