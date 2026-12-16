import type { Metadata } from 'next';
import { Fragment } from 'react';
import { Badge, Banner, ButtonLink, Card, Meter, type BadgeTone } from '@/src/components/ui/kit';
import * as stylex from '@stylexjs/stylex';
import { getLocale, getTranslations, setRequestLocale } from 'next-intl/server';
import type { MemberBookingHistoryEntry } from '@fit/types';
import { fetchMembership } from '@/lib/membership';
import { getActiveGymId, getActiveGymTimezone } from '@/lib/active-gym';
import {
  fetchCreditPackCatalogue,
  fetchMyCreditPacks,
  totalRemainingCredits,
} from '@/lib/credit-packs';
import { fetchMemberBookings } from '@/lib/member-bookings';
import { formatMoney } from '@/lib/shop';
import { Icon } from '@/src/components/ui';
import { Link } from '@/src/i18n/navigation';
import { RenewalPayment } from './renewal-payment';
import { FreezeCard } from './freeze-card';
import { ChangePlanButton } from './change-plan-modal';
import { ServicePacks } from '@/src/components/services/ServicePacks';
import { BuyCreditsCard } from './buy-credits-card';
import { createDateTimeFormat } from '@fit/i18n';

// Astryx migration (T11), now on the portal kit: the member membership screen is rebuilt on the
// Astryx design system over the FormaCore theme. The status badge, the gradient
// plan card, the manage-plan / metrics / invoices sections use Astryx
// Card / Badge / Button / ProgressBar; all layout is compiled StyleX
// (`var(--color-*)`), no Tailwind utilities. Live membership (GET
// /me/subscription) remains the single source of truth and the invoice download
// proxy (`/api/invoices/:id`) is unchanged.

export const metadata: Metadata = { title: 'Membership' };
export const dynamic = 'force-dynamic';

async function safe<T>(p: Promise<T>, fallback: T): Promise<T> {
  try {
    return await p;
  } catch {
    return fallback;
  }
}

/**
 * The chip tone for each subscription status.
 *
 * The direction reduces sentiment to three signals, so five statuses collapse
 * onto three tones rather than onto five hues: a live plan is `positive` (the
 * lime), anything waiting or wound down is `pending` (ink), and a failed payment
 * is the one red. TRIAL used to be purple and FROZEN blue — both rendered as
 * grey anyway, because the theme flattens every categorical hue onto ink.
 */
const STATUS_TONE: Record<string, BadgeTone> = {
  TRIAL: 'positive',
  ACTIVE: 'positive',
  FROZEN: 'pending',
  CANCELED: 'pending',
  PAST_DUE: 'danger',
  EXPIRED: 'pending',
};

const styles = stylex.create({
  termsLink: {
    display: 'inline-flex',
    alignItems: 'center',
    alignSelf: 'flex-start',
    gap: '0.375rem',
    fontSize: '0.875rem',
    fontWeight: 600,
    color: 'var(--color-text-secondary)',
    textDecoration: 'underline',
    textUnderlineOffset: '0.2em',
  },
  termsLinkIcon: { height: '0.875rem', width: '0.875rem' },
  root: {
    display: 'flex',
    flexDirection: 'column',
    gap: '1.5rem',
  },
  head: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'flex-end',
    justifyContent: 'space-between',
    gap: '0.75rem',
  },
  eyebrow: {
    margin: 0,
    fontFamily: 'var(--font-family-code)',
    fontSize: '0.6875rem',
    textTransform: 'uppercase',
    letterSpacing: '0.2em',
    color: 'var(--color-text-secondary)',
  },
  title: {
    margin: 0,
    marginTop: '0.25rem',
    fontFamily: 'var(--font-family-heading)',
    fontSize: 'clamp(1.5rem, 4vw, 1.875rem)',
    fontWeight: 800,
    letterSpacing: '-0.02em',
    color: 'var(--color-text-primary)',
  },
  twoCol: {
    display: 'grid',
    gap: '1.25rem',
    gridTemplateColumns: {
      default: '1fr',
      '@media (min-width: 1024px)': '1.5fr 1fr',
    },
    alignItems: 'start',
  },
  // With no plan there is no freeze card either, so the pair is a single block
  // — and a 1.5fr/1fr grid holding one child leaves a column-shaped hole.
  oneCol: {
    gridTemplateColumns: '1fr',
  },
  // The lime block again — the same surface as the dashboard's `MembershipHero`,
  // at the scale this screen gives it. Flat fill, ink type, hero radius; the
  // gradient, the blurred "aura" and the coloured drop shadow are gone with the
  // Aurora-glass skin. Type on lime is ALWAYS ink — see the note in
  // `membership-hero.tsx` for why these are literals rather than theme tokens.
  planCard: {
    position: 'relative',
    overflow: 'hidden',
    borderRadius: 'var(--radius-page)',
    backgroundColor: 'var(--color-accent)',
    padding: '1.75rem',
    color: 'var(--color-on-accent)',
  },
  planTop: {
    position: 'relative',
    display: 'flex',
    alignItems: 'center',
    gap: '0.625rem',
  },
  planTile: {
    display: 'grid',
    placeItems: 'center',
    height: '2.25rem',
    width: '2.25rem',
    borderRadius: 'var(--radius-inner)',
    backgroundColor: 'color-mix(in srgb, var(--color-on-accent) 12%, transparent)',
  },
  planTileIcon: {
    height: '1.25rem',
    width: '1.25rem',
  },
  // The status badge is the block's one inverted element. Left at its theme
  // variant it would render lime-on-lime (`ACTIVE` maps to `success`, which the
  // direction defines AS the lime) and disappear; solid ink is how the artboards
  // draw it.
  planBadge: {
    marginLeft: 'auto',
    backgroundColor: 'var(--color-on-accent)',
    color: 'var(--color-accent)',
    borderColor: 'transparent',
  },
  // NOTE — every `<p>` / heading on a lime block must state its colour.
  // The theme's reset carries `:where(p) { color: var(--color-text-primary) }`,
  // which in dark mode is white. It has zero specificity but it still beats
  // plain inheritance, so a paragraph inside the block does NOT pick up the
  // block's ink: it goes white on lime (~1.5:1) unless told otherwise.
  planName: {
    position: 'relative',
    margin: 0,
    marginTop: '1.5rem',
    color: 'var(--color-on-accent)',
    fontFamily: 'var(--font-family-heading)',
    fontSize: 'clamp(2.25rem, 5vw, 3rem)',
    fontWeight: 900,
    lineHeight: 0.95,
    letterSpacing: '-0.03em',
    textTransform: 'uppercase',
  },
  planPerks: {
    position: 'relative',
    margin: 0,
    marginTop: '0.625rem',
    fontSize: '0.875rem',
    color: 'color-mix(in srgb, var(--color-on-accent) 76%, transparent)',
  },
  planMetaRow: {
    position: 'relative',
    marginTop: '1.75rem',
    display: 'flex',
    flexWrap: 'wrap',
    gap: '0.75rem 2rem',
    fontSize: '0.875rem',
  },
  metaLabel: {
    margin: 0,
    fontSize: '0.6875rem',
    fontWeight: 700,
    textTransform: 'uppercase',
    letterSpacing: '0.14em',
    color: 'color-mix(in srgb, var(--color-on-accent) 62%, transparent)',
  },
  metaValue: {
    margin: 0,
    marginTop: '0.25rem',
    color: 'var(--color-on-accent)',
    fontFamily: 'var(--font-family-code)',
    fontSize: '0.9375rem',
    fontWeight: 600,
  },
  metaNote: {
    margin: 0,
    marginTop: '0.125rem',
    fontSize: '0.75rem',
    color: 'color-mix(in srgb, var(--color-on-accent) 62%, transparent)',
  },
  metrics: {
    display: 'grid',
    gap: '1rem',
    gridTemplateColumns: {
      default: '1fr',
      '@media (min-width: 640px)': 'repeat(3, 1fr)',
    },
    alignItems: 'start',
  },
  metricCard: {
    padding: '1.25rem',
  },
  metricHead: {
    display: 'flex',
    alignItems: 'center',
    gap: '0.5rem',
    color: 'var(--color-text-secondary)',
  },
  metricIcon: {
    height: '1.25rem',
    width: '1.25rem',
  },
  metricLabel: {
    margin: 0,
    fontSize: '0.75rem',
    fontWeight: 600,
    textTransform: 'uppercase',
    letterSpacing: '0.04em',
  },
  metricValue: {
    margin: 0,
    marginTop: '0.75rem',
    fontFamily: 'var(--font-family-heading)',
    fontSize: '1.125rem',
    fontWeight: 700,
    color: 'var(--color-text-primary)',
  },
  // Mono, at the same step as the bookings board's counter strip. It was the
  // heading face, which left three metric cards on one screen setting their
  // numbers in two different families.
  metricBig: {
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
  metricUnit: {
    fontSize: '0.875rem',
    fontWeight: 500,
    color: 'var(--color-text-secondary)',
  },
  progressWrap: {
    marginTop: '0.75rem',
  },
  invoicesHead: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: '0.75rem',
  },
  invoicesTitle: {
    margin: 0,
    fontFamily: 'var(--font-family-heading)',
    fontSize: '1.125rem',
    fontWeight: 700,
    color: 'var(--color-text-primary)',
  },
  tableWrap: {
    overflowX: 'auto',
    padding: 0,
  },
  table: {
    width: '100%',
    borderCollapse: 'collapse',
    fontSize: '0.875rem',
  },
  th: {
    borderBottomWidth: '1px',
    borderBottomStyle: 'solid',
    borderBottomColor: 'var(--color-border)',
    paddingInline: '1.25rem',
    paddingBlock: '0.75rem',
    textAlign: 'left',
    fontFamily: 'var(--font-family-code)',
    fontSize: '0.6875rem',
    fontWeight: 600,
    textTransform: 'uppercase',
    letterSpacing: '0.15em',
    color: 'var(--color-text-secondary)',
  },
  td: {
    borderBottomWidth: '1px',
    borderBottomStyle: 'solid',
    borderBottomColor: 'var(--color-border)',
    paddingInline: '1.25rem',
    paddingBlock: '0.75rem',
    color: 'var(--color-text-secondary)',
  },
  tdMono: {
    fontFamily: 'var(--font-family-code)',
    // An invoice reference reads as one token; never break it at its hyphens.
    whiteSpace: 'nowrap',
    color: 'var(--color-text-primary)',
  },
  tdAmount: {
    fontFamily: 'var(--font-family-code)',
    fontVariantNumeric: 'tabular-nums',
    color: 'var(--color-text-primary)',
  },
  emptyInvoices: {
    display: 'grid',
    placeItems: 'center',
    gap: '0.5rem',
    paddingBlock: '2.5rem',
    textAlign: 'center',
  },
  emptyIcon: {
    height: '1.75rem',
    width: '1.75rem',
    color: 'var(--color-text-disabled)',
  },
  emptyText: {
    margin: 0,
    fontSize: '0.875rem',
    color: 'var(--color-text-secondary)',
  },
  glyph: {
    height: '1rem',
    width: '1rem',
  },
});

function invoiceTone(status: string): BadgeTone {
  if (status === 'PAID') return 'positive';
  if (status === 'FAILED') return 'danger';
  return 'pending';
}

export default async function MembershipPage({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  setRequestLocale(locale);

  const [
    t,
    activeLocale,
    gymId,
    timeZone,
    { subscription, subscriptions, invoices },
    creditPacks,
    catalogue,
    bookings,
  ] = await Promise.all([
    getTranslations('member.membership'),
    getLocale(),
    getActiveGymId(),
    getActiveGymTimezone(),
    safe(fetchMembership(), { subscription: null, subscriptions: [], invoices: [] }),
    safe(fetchMyCreditPacks(), []),
    safe(fetchCreditPackCatalogue(), []),
    safe(fetchMemberBookings({ scope: 'all' }), [] as MemberBookingHistoryEntry[]),
  ]);

  const credits = totalRemainingCredits(creditPacks);
  const servicePacks = creditPacks.filter((pack) => pack.serviceId);
  const servicePacksOnSale = catalogue.filter((pack) => pack.serviceId);
  const attended = bookings.filter((b) => b.status === 'ATTENDED').length;
  // Live membership (GET /me/subscription) is the single source of truth: plan,
  // status, billing dates and freeze allowance all come straight off the wire.
  const hasMembership = subscription !== null;
  // A member may hold several plans at once: each running one gets its own block,
  // latest-ending first. With none running, the single block shows the last one.
  const shown = subscriptions.length > 0 ? subscriptions : [subscription];
  const anyPastDue = shown.some((sub) => sub?.status === 'PAST_DUE');

  const fmtDate = (iso: string | null) =>
    iso
      ? createDateTimeFormat(activeLocale, {
          timeZone,
          day: 'numeric',
          month: 'short',
          year: 'numeric',
        }).format(new Date(iso))
      : '-';

  return (
    <div {...stylex.props(styles.root)}>
      <div {...stylex.props(styles.head)}>
        <div>
          <p {...stylex.props(styles.eyebrow)}>{t('eyebrow')}</p>
          <h1 {...stylex.props(styles.title)}>{t('title')}</h1>
        </div>
        {/* Changing a plan happens HERE, in a modal — see the note in
            `change-plan-modal.tsx`. This used to leave for `/member/checkout`,
            the public four-step signup wizard, which asks a signed-in member to
            re-declare who they are on the way to answering the one question they
            came with. */}
        <ChangePlanButton
          gymId={gymId}
          timeZone={timeZone}
          held={subscriptions.flatMap((sub) =>
            sub.currentPeriodEnd ? [{ planId: sub.planId, until: sub.currentPeriodEnd }] : [],
          )}
          hasMembership={hasMembership}
        />
      </div>

      {/* A failed payment is the one place the direction spends its red. The
          panel used to be hand-tinted on `--color-border-orange` /
          `--color-text-orange` — a hue FormaCore retired and flattens onto plain
          ink, so the single hard-stop on this screen rendered as a grey box no
          louder than the card beside it. `Banner` carries the red, and the
          `role="alert"` with it. */}
      {anyPastDue ? (
        <Banner tone="error">
          {t('pastDue.title')} - {t('pastDue.body')}
        </Banner>
      ) : null}

      {shown.map((sub, index) => {
        const subStatus = sub?.status ?? 'EXPIRED';
        // Only a live subscription that isn't flagged to cancel actually bills again;
        // a pending-cancel or terminal (canceled/expired) one rides out — or is past —
        // its paid period, so it shows an "access until" date, never a future charge.
        const terminal = subStatus === 'CANCELED' || subStatus === 'EXPIRED';
        const pendingCancel = sub?.cancelAtPeriodEnd ?? false;
        const renewing = sub !== null && !pendingCancel && !terminal;
        const upcoming = Boolean(
          sub?.currentPeriodStart && new Date(sub.currentPeriodStart) > new Date(),
        );
        // The same plan bought again to follow this one.
        const followed = subscriptions.some(
          (other) =>
            sub?.planId != null &&
            other.id !== sub.id &&
            other.planId === sub.planId &&
            (other.currentPeriodEnd ?? '') > (sub.currentPeriodEnd ?? ''),
        );
        return (
          <Fragment key={sub?.id ?? index}>
            <RenewalPayment
              timeZone={timeZone}
              payment={sub?.payment}
              overdue={sub?.status === 'PAST_DUE'}
              subscriptionId={sub?.id}
            />

            <section {...stylex.props(styles.twoCol, (!sub || upcoming) && styles.oneCol)}>
              {/* Current plan */}
              <div {...stylex.props(styles.planCard)}>
                <div {...stylex.props(styles.planTop)}>
                  <span {...stylex.props(styles.planTile)}>
                    <Icon name="ticket" {...stylex.props(styles.planTileIcon)} sw={2.3} />
                  </span>
                  {sub ? (
                    <Badge
                      tone={upcoming ? 'neutral' : (STATUS_TONE[sub.status] ?? 'neutral')}
                      label={
                        upcoming
                          ? t('startsOn', { date: fmtDate(sub.currentPeriodStart) })
                          : t(`status.${sub.status}`)
                      }
                      xstyle={styles.planBadge}
                    />
                  ) : null}
                </div>
                <p {...stylex.props(styles.planName)}>{sub?.planName ?? t('noPlan')}</p>
                {sub ? (
                  <>
                    <p {...stylex.props(styles.planPerks)}>{t('perks')}</p>
                    <div {...stylex.props(styles.planMetaRow)}>
                      <div>
                        <p {...stylex.props(styles.metaLabel)}>
                          {renewing ? t('nextBilling') : t('endsOn')}
                        </p>
                        <p {...stylex.props(styles.metaValue)}>
                          {fmtDate(sub.currentPeriodEnd)}
                          {renewing
                            ? ` · ${formatMoney(sub.payment?.amount ?? sub.priceAmount, sub.currency, activeLocale)}`
                            : ''}
                        </p>
                        {pendingCancel ? (
                          <p {...stylex.props(styles.metaNote)}>
                            {followed ? t('nextBought') : t('cancelNotice')}
                          </p>
                        ) : null}
                      </div>
                      <div>
                        <p {...stylex.props(styles.metaLabel)}>{t('memberSince')}</p>
                        <p {...stylex.props(styles.metaValue)}>{fmtDate(sub.memberSince)}</p>
                      </div>
                    </div>
                  </>
                ) : (
                  <p {...stylex.props(styles.planPerks)}>{t('noPlanHint')}</p>
                )}
              </div>

              {/* The plan block is paired with the freeze card, which is the only
            other thing on this screen that is ABOUT the plan.
            A "Manage plan" rail used to sit here holding three links. All three
            are gone for different reasons: "Change plan" is now the header
            button and opens the modal; "My bookings" and "Member shop" are
            permanent destinations in the bottom nav, so the card was a second
            copy of navigation that never leaves the screen — and being the only
            card in the right column, it existed mostly to stop the grid
            looking empty. */}
              {sub && !upcoming ? (
                <FreezeCard
                  timeZone={timeZone}
                  id={sub.id}
                  status={sub.status}
                  frozenUntil={sub.frozenUntil}
                  freezeDaysPerPeriod={sub.freezeDaysPerPeriod}
                  freezeDaysUsed={sub.freezeDaysUsed}
                  freezeDaysRemaining={sub.freezeDaysRemaining}
                />
              ) : null}
            </section>
          </Fragment>
        );
      })}

      {/* Metrics */}
      <section {...stylex.props(styles.metrics)}>
        <Card padding="none" xstyle={styles.metricCard}>
          <div {...stylex.props(styles.metricHead)}>
            <Icon name="card" {...stylex.props(styles.metricIcon)} />
            <p {...stylex.props(styles.metricLabel)}>{t('paymentMethod')}</p>
          </div>
          <p {...stylex.props(styles.metricValue)}>
            {subscription?.payment?.mode === 'manual' ? t('payOnline') : t('payAtDesk')}
          </p>
        </Card>
        <Card padding="none" xstyle={styles.metricCard}>
          <div {...stylex.props(styles.metricHead)}>
            <Icon name="spark" {...stylex.props(styles.metricIcon)} />
            <p {...stylex.props(styles.metricLabel)}>{t('thisPeriod')}</p>
          </div>
          <p {...stylex.props(styles.metricBig)}>
            {attended} <span {...stylex.props(styles.metricUnit)}>{t('classes')}</span>
          </p>
          <div {...stylex.props(styles.progressWrap)}>
            <Meter
              value={Math.min(100, attended * 8)}
              max={100}
              label={t('thisPeriod')}
              showHeader={false}
            />
          </div>
        </Card>
        <BuyCreditsCard credits={credits} catalogue={catalogue.filter((p) => !p.serviceId)} />
      </section>

      {servicePacks.length > 0 || servicePacksOnSale.length > 0 ? (
        <section>
          <div {...stylex.props(styles.invoicesHead)}>
            <h2 {...stylex.props(styles.invoicesTitle)}>{t('sessionPacks')}</h2>
          </div>
          <ServicePacks
            packs={servicePacks}
            catalogue={servicePacksOnSale}
            timeZone={timeZone}
            linkToService
          />
        </section>
      ) : null}

      {/* Invoices */}
      <section>
        <div {...stylex.props(styles.invoicesHead)}>
          <h2 {...stylex.props(styles.invoicesTitle)}>{t('invoices')}</h2>
        </div>
        {invoices.length > 0 ? (
          <Card padding="none" xstyle={styles.tableWrap}>
            <table {...stylex.props(styles.table)}>
              <thead>
                <tr>
                  {['invoice', 'date', 'amount', 'statusCol', 'downloadCol'].map((h) => (
                    <th key={h} {...stylex.props(styles.th)}>
                      {t(h)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {invoices.map((inv) => (
                  <tr key={inv.id}>
                    <td {...stylex.props(styles.td, styles.tdMono)}>{inv.number}</td>
                    <td {...stylex.props(styles.td)}>
                      {createDateTimeFormat(activeLocale, {
                        // Invoice issue dates mix manual calendar days and instants.
                        // Preserve the billing roster's UTC calendar contract.
                        timeZone: 'UTC',
                        day: 'numeric',
                        month: 'short',
                        year: 'numeric',
                      }).format(new Date(inv.date))}
                    </td>
                    <td {...stylex.props(styles.td, styles.tdAmount)}>
                      {formatMoney(inv.amount, inv.currency, activeLocale)}
                    </td>
                    <td {...stylex.props(styles.td)}>
                      <Badge
                        tone={invoiceTone(inv.status)}
                        label={t(`invoiceStatus.${inv.status}`)}
                      />
                    </td>
                    <td {...stylex.props(styles.td)}>
                      {/* Not a localized <Link>: the download proxy lives at the
                          locale-less `/api/invoices/:id` route handler. */}
                      <ButtonLink
                        href={`/api/invoices/${inv.id}`}
                        variant="ghost"
                        size="inline"
                        icon={<Icon name="download" {...stylex.props(styles.glyph)} />}
                        label={t('download')}
                        aria-label={t('downloadPdf')}
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>
        ) : (
          <Card padding="none">
            <div {...stylex.props(styles.emptyInvoices)}>
              <Icon name="download" {...stylex.props(styles.emptyIcon)} />
              <p {...stylex.props(styles.emptyText)}>{t('noInvoices')}</p>
            </div>
          </Card>
        )}
      </section>

      {/* What the member agreed to when joining: the gym's own terms. */}
      <Link href="/member/terms" target="_blank" rel="noopener" {...stylex.props(styles.termsLink)}>
        {t('termsLink')}
        <Icon name="external" sw={2} {...stylex.props(styles.termsLinkIcon)} />
      </Link>
    </div>
  );
}
