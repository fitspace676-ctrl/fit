'use client';

import { useState, useTransition } from 'react';
import * as stylex from '@stylexjs/stylex';
import { useLocale, useTranslations } from 'next-intl';
import { PACK_UNAVAILABLE_CODE, type CreditPackCatalogueEntry } from '@fit/types';
import {
  PaymentProviderChoice,
  useOnlinePayment,
  paymentErrorKey,
} from '@/src/components/checkout/online-payments';
import { Banner, Button, Dialog } from '@/src/components/ui/kit';
import { Icon } from '@/src/components/ui';
import { useRouter } from '@/src/i18n/navigation';
import { formatMoney } from '@/lib/shop';
import { purchaseCreditPackAction } from '@/app/actions/credit-packs';

const styles = stylex.create({
  packs: {
    display: 'flex',
    flexDirection: 'column',
    gap: '0.5rem',
    margin: 0,
    padding: 0,
    listStyle: 'none',
  },
  // The artboards' inset tile, so a pack reads as a row seated in the panel
  // rather than as a card floating on another card.
  pack: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: '0.75rem',
    borderRadius: 'var(--radius-element)',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'var(--fc-tile-border)',
    backgroundColor: 'var(--fc-tile)',
    paddingInline: '1rem',
    paddingBlock: '0.75rem',
  },
  packText: {
    minWidth: 0,
  },
  packName: {
    margin: 0,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    fontFamily: 'var(--font-family-heading)',
    fontSize: '0.9375rem',
    fontWeight: 700,
    color: 'var(--color-text-primary)',
  },
  packMeta: {
    margin: 0,
    marginTop: '0.125rem',
    fontFamily: 'var(--font-family-code)',
    fontSize: '0.75rem',
    color: 'var(--color-text-secondary)',
  },
  body: {
    display: 'flex',
    flexDirection: 'column',
    gap: '1rem',
  },
  // The same lime disc the booking and pause flows use to say "this happened".
  outcome: {
    display: 'flex',
    alignItems: 'center',
    gap: '0.75rem',
  },
  outcomeDisc: {
    display: 'grid',
    placeItems: 'center',
    height: '2.75rem',
    width: '2.75rem',
    flexShrink: 0,
    borderRadius: 'var(--radius-full)',
    backgroundColor: 'var(--color-accent)',
    color: 'var(--color-on-accent)',
  },
  outcomeIcon: {
    height: '1.375rem',
    width: '1.375rem',
  },
  outcomeText: {
    margin: 0,
    fontSize: '0.875rem',
    lineHeight: 1.5,
    color: 'var(--color-text-secondary)',
  },
});

/** How far the purchase has got. `error` rides alongside the picker, inline. */
type Flow =
  | { kind: 'picking'; error: string | null }
  | { kind: 'done'; message: string; service: boolean };

/**
 * Pick a pack and buy it: class credits, or sessions with one trainer. States the
 * outcome in the panel and refreshes the page behind it, so the new balance shows.
 */
export function BuyPackDialog({
  catalogue,
  onClose,
}: {
  catalogue: CreditPackCatalogueEntry[];
  onClose: () => void;
}) {
  const t = useTranslations('member.membership.credits');
  const online = useOnlinePayment();
  const locale = useLocale();
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [flow, setFlow] = useState<Flow>({ kind: 'picking', error: null });
  const [buyingId, setBuyingId] = useState<string | null>(null);

  function buy(pack: CreditPackCatalogueEntry): void {
    if (!online.enabled || online.redirecting) return;
    setBuyingId(pack.id);
    startTransition(async () => {
      const result = await purchaseCreditPackAction(pack.id, online.choice);
      setBuyingId(null);
      if (result.ok) {
        if (online.redirect(result.data.payment)) return;
        setFlow({
          kind: 'done',
          message: t(pack.serviceId ? 'packBoughtToast' : 'boughtToast', {
            count: pack.sessionCount,
          }),
          service: pack.serviceId !== null,
        });
        router.refresh();
      } else if (result.code === PACK_UNAVAILABLE_CODE) {
        setFlow({ kind: 'picking', error: t('errUnavailable') });
      } else {
        setFlow({ kind: 'picking', error: online.t(paymentErrorKey(result.code)) });
      }
    });
  }

  return (
    <Dialog
      open
      onClose={onClose}
      dismissible={!pending}
      title={flow.kind === 'done' ? flow.message : t('modalTitle')}
      description={flow.kind === 'done' ? undefined : t('modalBody')}
      actions={
        <Button
          variant={flow.kind === 'done' ? 'primary' : 'ghost'}
          size="block"
          label={t('close')}
          onClick={onClose}
          disabled={pending || online.redirecting}
        />
      }
    >
      <div {...stylex.props(styles.body)}>
        {flow.kind === 'done' ? (
          <div {...stylex.props(styles.outcome)}>
            <span aria-hidden {...stylex.props(styles.outcomeDisc)}>
              <Icon name="check" {...stylex.props(styles.outcomeIcon)} sw={2.6} />
            </span>
            <p {...stylex.props(styles.outcomeText)}>
              {t(flow.service ? 'packBoughtBody' : 'boughtBody')}
            </p>
          </div>
        ) : (
          <>
            <p role="status">{online.redirecting ? online.t('redirecting') : online.secureNote}</p>
            <PaymentProviderChoice disabled={pending} />
            <ul {...stylex.props(styles.packs)}>
              {catalogue.map((pack) => (
                <li key={pack.id} {...stylex.props(styles.pack)}>
                  <div {...stylex.props(styles.packText)}>
                    <p {...stylex.props(styles.packName)}>{pack.name}</p>
                    <p {...stylex.props(styles.packMeta)}>
                      {[
                        t(pack.serviceId ? 'sessionsMeta' : 'packMeta', {
                          count: pack.sessionCount,
                          price: formatMoney(pack.priceAmount, pack.currency, locale),
                        }),
                        pack.validityDays ? t('validDays', { count: pack.validityDays }) : null,
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </p>
                  </div>
                  <Button
                    variant="primary"
                    size="card"
                    loading={buyingId === pack.id}
                    label={buyingId === pack.id ? t('buying') : t('buy')}
                    onClick={() => buy(pack)}
                    disabled={pending || online.redirecting}
                  />
                </li>
              ))}
            </ul>

            {flow.error ? <Banner tone="error">{flow.error}</Banner> : null}
          </>
        )}
      </div>
    </Dialog>
  );
}
