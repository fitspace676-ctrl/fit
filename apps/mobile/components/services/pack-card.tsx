// The member's pack of sessions with one trainer: who with (the title is one line
// and can cut the name off), what is left, how many of those
// are already booked, and the last day it can be used.

import type { CreditPackCatalogueEntry, CreditPackSummary } from '@fit/types';
import { ListRow, Surface } from '@fit/ui-mobile';

import { formatDayLong } from './date-format';
import { formatMoney } from './money';
import { useI18n } from '../../providers/I18nProvider';

export function PackCard({
  pack,
  onPress,
}: {
  pack: CreditPackSummary;
  /** Open the service the pack is for; absent on the service's own screen. */
  onPress?: () => void;
}) {
  const { t, locale } = useI18n();
  const title = pack.planTitle ?? pack.serviceName ?? t('services.booking.pack');
  const left = t('services.packs.left', {
    remaining: pack.remainingCredits,
    total: pack.totalCredits,
  });
  const hint = [
    pack.staffName,
    left,
    pack.reservedCredits > 0 ? t('services.packs.reserved', { count: pack.reservedCredits }) : null,
    pack.expiresAt
      ? t('services.packs.validThrough', { date: formatDayLong(locale, pack.expiresAt) })
      : t('services.packs.noExpiry'),
  ]
    .filter(Boolean)
    .join(' · ');

  return (
    <Surface tone="card" padVertical={1}>
      <ListRow
        testID={`pack-${pack.id}`}
        icon="ticket"
        title={title}
        hint={hint}
        hintLines={3}
        {...(onPress ? { onPress } : {})}
        accessibilityLabel={`${title}, ${hint}`}
      />
    </Surface>
  );
}

/** A pack of sessions on sale. The app does not sell it: the front desk does. */
export function PackOnSaleCard({ pack }: { pack: CreditPackCatalogueEntry }) {
  const { t, locale } = useI18n();
  const price = formatMoney(pack.priceAmount, pack.currency, locale);
  const hint = [
    pack.staffName,
    price,
    t('services.packs.sessions', { count: pack.sessionCount }),
    pack.validityDays
      ? t('services.packs.days', { count: pack.validityDays })
      : t('services.packs.noExpiry'),
  ]
    .filter(Boolean)
    .join(' · ');

  return (
    <Surface tone="card" padVertical={1}>
      <ListRow testID={`pack-on-sale-${pack.id}`} icon="ticket" title={pack.name} hint={hint} />
    </Surface>
  );
}
