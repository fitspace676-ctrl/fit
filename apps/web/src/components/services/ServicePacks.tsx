'use client';

import { useState } from 'react';
import * as stylex from '@stylexjs/stylex';
import { useLocale, useTranslations } from 'next-intl';
import type { CreditPackCatalogueEntry, CreditPackSummary } from '@fit/types';
import { useOnlinePayment } from '@/src/components/checkout/online-payments';
import { Button, ButtonLink, Card } from '@/src/components/ui/kit';
import { Icon } from '@/src/components/ui';
import { formatMoney } from '@/lib/shop';
import { formatZoned } from '../classes/date-utils';
import { BuyPackDialog } from './BuyPackDialog';

const styles = stylex.create({
  grid: {
    display: 'grid',
    gap: '0.75rem',
    gridTemplateColumns: {
      default: '1fr',
      '@media (min-width: 640px)': 'repeat(2, minmax(0, 1fr))',
    },
  },
  card: { display: 'flex', flexDirection: 'column', gap: '0.75rem', padding: '1.25rem' },
  held: { borderColor: 'var(--color-accent)' },
  head: {
    display: 'flex',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: '0.75rem',
  },
  title: {
    margin: 0,
    display: 'flex',
    alignItems: 'center',
    gap: '0.5rem',
    fontWeight: 700,
    color: 'var(--color-text-primary)',
  },
  icon: { width: '1.125rem', height: '1.125rem', flexShrink: 0 },
  count: {
    flexShrink: 0,
    fontFamily: 'var(--font-family-code)',
    fontSize: '1.25rem',
    fontWeight: 700,
    lineHeight: 1.2,
    fontVariantNumeric: 'tabular-nums',
    color: 'var(--color-text-primary)',
  },
  sub: { margin: 0, fontSize: '0.8125rem', color: 'var(--color-text-secondary)' },
});

/**
 * Packs of sessions with a trainer: the ones the member holds, each with what is
 * left and until when, then (where `catalogue` is given) the ones on sale.
 */
export function ServicePacks({
  packs,
  catalogue = [],
  timeZone,
  linkToService = false,
}: {
  packs: CreditPackSummary[];
  catalogue?: CreditPackCatalogueEntry[];
  timeZone: string;
  /** Away from the service's own page: name the trainer, and offer "Book" on a held pack. */
  linkToService?: boolean;
}) {
  const t = useTranslations('services.packs');
  const tCard = useTranslations('services.card');
  const trainer = (pack: { staffName: string | null }) =>
    linkToService && pack.staffName ? tCard('with', { staff: pack.staffName }) : null;
  const locale = useLocale();
  const online = useOnlinePayment();
  const [buying, setBuying] = useState<CreditPackCatalogueEntry | null>(null);
  if (packs.length === 0 && catalogue.length === 0) return null;

  return (
    <div {...stylex.props(styles.grid)}>
      {packs.map((pack) => (
        <Card key={pack.id} padding="none" xstyle={[styles.card, styles.held]}>
          <div {...stylex.props(styles.head)}>
            <p {...stylex.props(styles.title)}>
              <Icon name="ticket" sw={2} {...stylex.props(styles.icon)} />
              {pack.planTitle ?? pack.serviceName}
            </p>
            <span {...stylex.props(styles.count)}>
              {t('left', { remaining: pack.remainingCredits, total: pack.totalCredits })}
            </span>
          </div>
          <p {...stylex.props(styles.sub)}>
            {[
              trainer(pack),
              pack.reservedCredits > 0 ? t('reserved', { count: pack.reservedCredits }) : null,
              pack.expiresAt
                ? t('validThrough', {
                    date: formatZoned(pack.expiresAt, timeZone, locale, {
                      day: 'numeric',
                      month: 'long',
                      year: 'numeric',
                    }),
                  })
                : t('noExpiry'),
            ]
              .filter(Boolean)
              .join(' · ')}
          </p>
          {linkToService && pack.serviceId ? (
            <ButtonLink
              href={`/member/services/${pack.serviceId}?pack=1`}
              variant="primary"
              size="card"
              label={t('book')}
              fullWidth
            />
          ) : null}
        </Card>
      ))}
      {catalogue.map((pack) => (
        <Card key={pack.id} padding="none" xstyle={styles.card}>
          <div {...stylex.props(styles.head)}>
            <p {...stylex.props(styles.title)}>{pack.name}</p>
            <span {...stylex.props(styles.count)}>
              {formatMoney(pack.priceAmount, pack.currency, locale)}
            </span>
          </div>
          <p {...stylex.props(styles.sub)}>
            {[
              trainer(pack),
              t('sessions', { count: pack.sessionCount }),
              pack.validityDays ? t('days', { count: pack.validityDays }) : t('noExpiry'),
              t('perSession', {
                price: formatMoney(
                  Math.round(pack.priceAmount / pack.sessionCount),
                  pack.currency,
                  locale,
                ),
              }),
            ]
              .filter(Boolean)
              .join(' · ')}
          </p>
          {online.enabled ? (
            <Button
              variant="secondary"
              size="card"
              label={t('buy')}
              onClick={() => setBuying(pack)}
              fullWidth
            />
          ) : (
            <p {...stylex.props(styles.sub)}>{t('buyAtDesk')}</p>
          )}
        </Card>
      ))}
      {buying ? <BuyPackDialog catalogue={[buying]} onClose={() => setBuying(null)} /> : null}
    </div>
  );
}
