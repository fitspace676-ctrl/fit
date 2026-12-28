import type { Metadata } from 'next';
import { Card } from '@fit/ui-kit';
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import * as stylex from '@stylexjs/stylex';
import {
  Permission,
  defaultGymPaymentMethods,
  gymPaymentMethodsSchema,
  gymReceiptSettingsSchema,
  roleHasPermission,
} from '@fit/types';
import { getServerSession } from '@/lib/session';
import { memberIntakeConfig } from '@/lib/member-intake';
import { fetchGymSettings, fetchMemberIntake, fetchPaymentMethods } from '@/lib/api';
import { Icon } from '@/components/ui';
import { fetchPosMemberAction, fetchPosMembershipAction } from './actions';
import { PosBoard } from '@/components/pos/pos-board';

export const metadata: Metadata = {
  title: 'Point of sale',
  description:
    'The gym’s in-person point of sale: search products, build a cart with quantity and discounts, and attach the sale to a member by name, phone, or QR scan.',
};

// The POS reflects the live catalogue and the staff session token, so it must
// never be statically rendered or cached.
export const dynamic = 'force-dynamic';

const styles = stylex.create({
  forbiddenPage: {
    display: 'flex',
    flexDirection: 'column',
    gap: '0.75rem',
    padding: '1.5rem',
  },
  forbiddenTitle: {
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
  // Beside each other, the catalogue and the cart fill exactly what the shell leaves
  // (its 4rem top bar and 1.5rem page padding), so the list's pager and the cart's
  // pay button are on screen without scrolling the page.
  page: {
    display: 'flex',
    height: { default: '100vh', '@media (min-width: 1024px)': 'calc(100dvh - 7.25rem)' },
    minHeight: { default: 0, '@media (min-width: 1024px)': '36rem' },
    flexDirection: 'column',
    gap: '1rem',
    padding: '1rem',
  },
  header: {
    display: 'flex',
    alignItems: 'baseline',
    justifyContent: 'space-between',
    gap: '1rem',
  },
  title: {
    margin: 0,
    fontFamily: 'var(--font-family-heading)',
    fontSize: {
      default: '1.25rem',
      '@media (min-width: 640px)': '1.5rem',
    },
    fontWeight: 800,
    letterSpacing: '-0.02em',
    color: 'var(--color-text-primary)',
  },
  headerMeta: {
    display: 'flex',
    alignItems: 'baseline',
    gap: '1rem',
  },
  shortcuts: {
    margin: 0,
    display: {
      default: 'none',
      '@media (min-width: 640px)': 'block',
    },
    fontSize: '0.75rem',
    color: 'var(--color-text-secondary)',
  },
  // Outlined pill buttons, not bare links — a till's chrome actions have to
  // read as pressable at a glance. Hover fills with the accent wash; the ink
  // stays the readable accent pair (its raw-accent hover used to vanish into
  // the light canvas).
  endOfDayLink: {
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    textAlign: 'center',
    borderRadius: 'var(--radius-pill, 999px)',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: {
      default: 'var(--color-border)',
      ':hover': 'var(--color-text-accent)',
    },
    backgroundColor: {
      default: 'var(--color-background-surface)',
      ':hover': 'var(--color-accent-muted)',
    },
    paddingInline: '0.875rem',
    paddingBlock: '0.4375rem',
    fontSize: '0.875rem',
    fontWeight: 600,
    color: 'var(--color-text-accent)',
    textDecoration: 'none',
    transitionProperty: 'background-color, border-color',
    transitionDuration: '150ms',
  },
});

/**
 * The point-of-sale workspace (T7.2). The `/pos` route already requires staff
 * (middleware), and the POS reuses the tenant-scoped product/member endpoints
 * which enforce `ProductRead` / `MemberRead` API-side; selling is a product-read
 * capability every front-desk role (RECEPTIONIST and up) holds, so the page gates
 * on `PosAccess` and renders a forbidden notice rather than a broken board for
 * anyone without it.
 *
 * The cart itself is in-memory (a client Zustand store), so the page is a thin
 * server shell: it checks the capability, then hands off to the client board.
 */
export default async function PosPage({
  searchParams,
}: {
  searchParams: Promise<{ member?: string; plan?: string; start?: string }>;
}) {
  const { member: memberId, plan: planId, start } = await searchParams;
  const t = await getTranslations('admin.pos');
  const session = await getServerSession();
  const canSell = session !== null && roleHasPermission(session.role, Permission.PosAccess);
  const canReconcile =
    session !== null && roleHasPermission(session.role, Permission.SalesHistoryRead);
  const canAddMember = session !== null && roleHasPermission(session.role, Permission.MemberWrite);

  if (!canSell) {
    return (
      <div {...stylex.props(styles.forbiddenPage)}>
        <h1 {...stylex.props(styles.forbiddenTitle)}>{t('title')}</h1>
        <Card padding="none" role="alert" xstyle={styles.errorCard}>
          <Icon name="info" {...stylex.props(styles.errorIcon)} />
          <span {...stylex.props(styles.errorText)}>{t('forbidden')}</span>
        </Card>
      </div>
    );
  }

  // One settings round trip serves the whole till. Falling back to schema defaults
  // keeps the POS usable if it fails: every payment method accepted, the add-member
  // drawer asking for the built-in fields. A dead settings call must not close the desk.
  const [settings, methodList, intake, initialMember, initialMembership] = await Promise.all([
    fetchGymSettings().catch(() => null),
    fetchPaymentMethods().catch(() => null),
    // Read from its own route: `/gyms/settings` is owner-only, so the front desk
    // would otherwise always get the default form, whatever the owner configured.
    canAddMember ? fetchMemberIntake().catch(() => null) : null,
    // Opened from a member's page to sell them a pack, or from the add-member form
    // to take the payment for the plan chosen there.
    memberId ? fetchPosMemberAction(memberId) : null,
    memberId && planId ? fetchPosMembershipAction(planId) : null,
  ]);

  // The till's add-member drawer hosts the roster's own form, so it needs the same
  // config-driven field visibility and start-date window (Settings → Membership) — that
  // shared config is what keeps a member registered here identical to one registered
  // from the Members screen. `null` for staff who cannot create members: they never see
  // the drawer.
  const intakeConfig = canAddMember ? memberIntakeConfig(intake) : null;

  // Settings → Payment methods: the gym's active methods, in its order, are the
  // payment modal's tiles. The API enforces the same list when the sale is
  // recorded, so a stale tab cannot outlive the setting. If the list cannot be
  // read, the built-ins the gym's toggles allow keep the desk open — the same
  // set the API itself serves a gym that never edited its list.
  const paymentMethods =
    methodList?.methods ??
    defaultGymPaymentMethods(settings?.payments ?? gymPaymentMethodsSchema.parse({})).filter(
      (method) => method.active,
    );

  // Settings → Receipts: which of the two hand-overs the confirmation screen offers
  // once the sale is settled — the printed slip and the emailed copy.
  const receipt = settings?.receipt ?? gymReceiptSettingsSchema.parse({});

  return (
    <div {...stylex.props(styles.page)}>
      <header {...stylex.props(styles.header)}>
        <h1 {...stylex.props(styles.title)}>{t('title')}</h1>
        <div {...stylex.props(styles.headerMeta)}>
          <p {...stylex.props(styles.shortcuts)}>{t('shortcuts')}</p>
          {canReconcile ? (
            <>
              {/* Same capability as the end-of-day report: both read the day's
                  takings, one as a total and one sale by sale. */}
              <Link href="/pos/orders" {...stylex.props(styles.endOfDayLink)}>
                {t('salesLog')}
              </Link>
              <Link href="/pos/reconciliation" {...stylex.props(styles.endOfDayLink)}>
                {t('endOfDay')}
              </Link>
            </>
          ) : null}
        </div>
      </header>
      <PosBoard
        intakeConfig={intakeConfig}
        paymentMethods={paymentMethods}
        receipt={receipt}
        initialMember={initialMember}
        initialMembership={initialMembership}
        initialStart={start ?? null}
      />
    </div>
  );
}
