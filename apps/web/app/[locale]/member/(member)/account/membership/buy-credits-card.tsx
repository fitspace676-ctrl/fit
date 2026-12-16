'use client';

import { useOnlinePayment } from '@/src/components/checkout/online-payments';

import { useState } from 'react';
import { Button, Card } from '@/src/components/ui/kit';
import * as stylex from '@stylexjs/stylex';
import { useTranslations } from 'next-intl';
import { type CreditPackCatalogueEntry } from '@fit/types';
import { Icon } from '@/src/components/ui';
import { BuyPackDialog } from '@/src/components/services/BuyPackDialog';

// Astryx migration (T11), now on the portal kit: the "PT credits" metric card + self-service pack
// purchase flow is rebuilt on the portal kit over the FormaCore theme, all
// layout in compiled StyleX (`var(--color-*)`), no Tailwind utilities. The
// purchase server action is unchanged.
//
// THE MODAL IS THE KIT'S NOW. The pack picker was a private overlay — and a
// second, independent copy of the one in `freeze-card.tsx`: the same fixed
// scrim, the same blur, the same panel rules, restated. Neither trapped focus,
// locked the scroll behind it, or answered Escape. `Dialog` does, once, for
// both.
//
// BUYING NOW HAS AN OUTCOME, like booking and pausing. It closed the modal and
// flashed a toast; the panel now says what was bought and where it went, in the
// place the member was already looking.
//
// "Buy more" was a bare underlined text link — the only control on this screen
// that was not a Button. At metric-card scale it read as body copy with a hover
// state, so the one way to spend money here was the least button-like thing on
// the page.

/** Props for the PT-credits card: the live balance and the gym's buyable packs. */
export interface BuyCreditsCardProps {
  credits: number;
  catalogue: CreditPackCatalogueEntry[];
}

const styles = stylex.create({
  card: {
    padding: '1.25rem',
  },
  head: {
    display: 'flex',
    alignItems: 'center',
    gap: '0.5rem',
    color: 'var(--color-text-secondary)',
  },
  headIcon: {
    height: '1.25rem',
    width: '1.25rem',
  },
  label: {
    margin: 0,
    fontSize: '0.75rem',
    fontWeight: 600,
    textTransform: 'uppercase',
    letterSpacing: '0.04em',
  },
  // Mono, like every other counter in the portal — the dashboard's stat strip,
  // the bookings board's. It was the heading face here alone.
  value: {
    margin: 0,
    marginTop: '0.75rem',
    fontFamily: 'var(--font-family-code)',
    fontSize: '1.75rem',
    fontWeight: 700,
    lineHeight: 1,
    letterSpacing: '-0.03em',
    fontVariantNumeric: 'tabular-nums',
    color: 'var(--color-text-primary)',
  },
  buyMore: {
    marginTop: '0.875rem',
  },
  none: {
    margin: 0,
    marginTop: '0.75rem',
    fontSize: '0.75rem',
    color: 'var(--color-text-disabled)',
  },
});

/**
 * The "PT credits" metric card with a self-service purchase flow (T5.8), on the
 * portal kit: shows the member's remaining class credits and — when the gym
 * sells finite-session packs — a "Buy more" button that opens the picker.
 * Choosing a pack posts to `POST /credit-packs/purchase` via the server action,
 * states the outcome in the panel, and refreshes the page so the new balance
 * shows. A gym with no packs on sale renders the balance read-only (no button),
 * matching the honest-empty-state convention.
 */
export function BuyCreditsCard({ credits, catalogue }: BuyCreditsCardProps) {
  const t = useTranslations('member.membership.credits');
  const online = useOnlinePayment();
  const [open, setOpen] = useState(false);

  return (
    <Card padding="none" xstyle={styles.card}>
      <div {...stylex.props(styles.head)}>
        <Icon name="dumbbell" {...stylex.props(styles.headIcon)} />
        <p {...stylex.props(styles.label)}>{t('title')}</p>
      </div>
      <p {...stylex.props(styles.value)}>{credits}</p>
      {!online.enabled ? (
        <p>{online.t('unavailable')}</p>
      ) : catalogue.length > 0 ? (
        <Button
          variant="secondary"
          size="inline"
          label={t('buyMore')}
          onClick={() => setOpen(true)}
          xstyle={styles.buyMore}
        />
      ) : (
        <p {...stylex.props(styles.none)}>{t('noneOnSale')}</p>
      )}

      {open ? <BuyPackDialog catalogue={catalogue} onClose={() => setOpen(false)} /> : null}
    </Card>
  );
}
