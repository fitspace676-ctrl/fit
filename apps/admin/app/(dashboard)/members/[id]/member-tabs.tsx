'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import * as stylex from '@stylexjs/stylex';
import {
  staffFreezeSubscriptionSchema,
  extendSubscriptionSchema,
  invoiceDiscount,
  MAX_START_DAYS_AHEAD,
  type CreditPackSummary,
  type MemberActivity,
  type MemberActivityKind,
  type MemberCurrentPlan,
  type MemberDetail,
  type MemberNoteEntry,
} from '@fit/types';
import { Badge, Button, Card, Dialog, Field, Meter, TextareaField } from '@fit/ui-kit';
import { Icon, useToast, type IconName } from '@/components/ui';
import { MarkPaidButton } from '../../payments/invoices/mark-paid-button';
import { adminPath } from '@/lib/base-path';
import { useHeldText } from '@/lib/held-memberships';
import { useTheme } from '@/components/theme/theme-provider';
import {
  addMemberNoteAction,
  extendMemberCreditPackAction,
  changeMemberSubscriptionStartAction,
  freezeMemberSubscriptionAction,
  extendMemberSubscriptionAction,
  unfreezeMemberSubscriptionAction,
} from '../actions';
import { CancelMembership, isCancellable } from './cancel-membership';
import { MessagesPanel } from './messages-panel';
import { addDays, zonedDayStart, zonedIsoDate, zonedToday } from '../../classes/schedule/week';
import { useGymTimeZone } from '@/components/gym-timezone';
import { createDateTimeFormat, createNumberFormat, defaultLocale } from '@fit/i18n';

/** Translator for the `admin.members` namespace (from `useTranslations`). */
type T = ReturnType<typeof useTranslations>;

/**
 * The detail page's tab keys — the reference's member experience, ported onto our
 * data, plus the message history. Labels come from `memberTabs.<key>`.
 */
const TABS = [
  'overview',
  'profile',
  'membership',
  'payments',
  'invoices',
  'purchases',
  'access',
  'messages',
] as const;
type Tab = (typeof TABS)[number];

/** Icon per activity kind. */
const ACTIVITY_ICON: Record<MemberActivityKind, IconName> = {
  checkin: 'check',
  booking: 'calendar',
  payment: 'card',
  milestone: 'star',
};

const DAY_MS = 86_400_000;

const styles = stylex.create({
  /** Icon size inside a kit `Button`. */
  kitGlyph: { height: '1rem', width: '1rem' },
  wrap: {
    display: 'flex',
    flexDirection: 'column',
    gap: '1.5rem',
  },
  tablist: {
    display: 'flex',
    gap: '0.25rem',
    overflowX: 'auto',
    borderBottomWidth: '1px',
    borderBottomStyle: 'solid',
    // No rule under the bar in light mode — the active pill alone carries the
    // state; dark keeps the hairline under its underline tabs.
    borderBottomColor: 'light-dark(transparent, var(--color-border))',
  },
  tab: {
    flexShrink: 0,
    marginBottom: '-1px',
    borderWidth: 0,
    borderBottomWidth: '2px',
    borderBottomStyle: 'solid',
    borderBottomColor: 'transparent',
    background: 'none',
    cursor: 'pointer',
    paddingInline: '0.75rem',
    paddingBlock: '0.5rem',
    fontSize: '0.875rem',
    fontWeight: 500,
    whiteSpace: 'nowrap',
    color: 'var(--color-text-secondary)',
  },
  tabActive: {
    borderBottomColor: 'var(--color-text-accent)',
    color: 'var(--color-text-accent)',
  },
  // The active tab, light mode: a brand pill — the raw lime with the theme's
  // on-accent ink, the member portal's pairing (mirrors the dashboard's
  // segment tabs). A separate per-theme style, not `light-dark()`: the pill's
  // radius is a length, which `light-dark()` cannot carry — and dark must keep
  // its straight underline.
  tabActiveLight: {
    backgroundColor: 'var(--color-accent)',
    color: 'var(--color-on-accent)',
    borderBottomColor: 'transparent',
    borderRadius: '9999px',
  },
  list: {
    listStyle: 'none',
    margin: 0,
    padding: 0,
    display: 'flex',
    flexDirection: 'column',
    gap: '0.5rem',
  },
  row: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: '0.75rem',
    borderRadius: 'var(--radius-element)',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'var(--color-border)',
    backgroundColor: 'var(--color-background-surface)',
    paddingInline: '1rem',
    paddingBlock: '0.75rem',
    fontSize: '0.875rem',
  },
  rowMin: {
    minWidth: 0,
  },
  // The card sits in a narrow column: the name takes a line of its own.
  packRow: { flexWrap: 'wrap' },
  rowEnd: { display: 'flex', alignItems: 'center', gap: '0.75rem', marginInlineStart: 'auto' },
  packText: { flexBasis: '100%', minWidth: 0 },
  rowTitle: {
    margin: 0,
    fontWeight: 500,
    color: 'var(--color-text-primary)',
  },
  rowTitleMono: {
    margin: 0,
    fontFamily: 'var(--font-family-code)',
    fontWeight: 500,
    fontVariantNumeric: 'tabular-nums',
    color: 'var(--color-text-primary)',
  },
  rowTitleTrunc: {
    margin: 0,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    fontWeight: 500,
    color: 'var(--color-text-primary)',
  },
  rowSub: {
    margin: 0,
    fontSize: '0.75rem',
    color: 'var(--color-text-secondary)',
  },
  rowStatus: {
    flexShrink: 0,
    fontSize: '0.75rem',
    fontWeight: 500,
    color: 'var(--color-text-secondary)',
  },
  rowStatusMono: {
    flexShrink: 0,
    fontFamily: 'var(--font-family-code)',
    fontSize: '0.75rem',
    fontVariantNumeric: 'tabular-nums',
    color: 'var(--color-text-secondary)',
  },
  downloadLink: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: '0.375rem',
    height: '2.25rem',
    paddingInline: '0.875rem',
    borderRadius: 'var(--radius-element)',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'var(--color-border)',
    backgroundColor: 'var(--color-background-surface)',
    fontSize: '0.875rem',
    fontWeight: 600,
    textDecoration: 'none',
    color: 'var(--color-text-primary)',
  },
  smIcon: {
    width: '1rem',
    height: '1rem',
  },
  emptyCard: {
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    gap: '0.75rem',
    paddingInline: '1rem',
    paddingBlock: '2.5rem',
    textAlign: 'center',
  },
  emptyIcon: {
    width: '1.75rem',
    height: '1.75rem',
    color: 'var(--color-text-disabled)',
  },
  emptyText: {
    margin: 0,
    fontSize: '0.875rem',
    color: 'var(--color-text-secondary)',
  },
  // Overview stat cards.
  statGrid: {
    display: 'grid',
    gap: '1rem',
    gridTemplateColumns: {
      default: 'repeat(2, minmax(0, 1fr))',
      '@media (min-width: 640px)': 'repeat(3, minmax(0, 1fr))',
    },
  },
  statCard: {
    display: 'flex',
    flexDirection: 'column',
    gap: '0.5rem',
    padding: '1rem',
  },
  statIcon: {
    display: 'grid',
    height: '2rem',
    width: '2rem',
    placeItems: 'center',
    borderRadius: 'var(--radius-element)',
    backgroundColor: 'var(--color-accent-muted)',
    color: 'var(--color-text-accent)',
  },
  statValue: {
    margin: 0,
    fontFamily: 'var(--font-family-heading)',
    fontSize: '1.375rem',
    fontWeight: 800,
    fontVariantNumeric: 'tabular-nums',
    letterSpacing: '-0.02em',
    color: 'var(--color-text-primary)',
  },
  statValueSm: {
    margin: 0,
    fontFamily: 'var(--font-family-heading)',
    fontSize: '1rem',
    fontWeight: 700,
    color: 'var(--color-text-primary)',
  },
  statLabel: {
    margin: 0,
    fontSize: '0.6875rem',
    fontWeight: 600,
    textTransform: 'uppercase',
    letterSpacing: '0.08em',
    color: 'var(--color-text-secondary)',
  },
  overviewGrid: {
    display: 'grid',
    gap: '1rem',
    gridTemplateColumns: {
      default: '1fr',
      '@media (min-width: 1024px)': 'repeat(3, minmax(0, 1fr))',
    },
  },
  overviewMain: {
    display: 'flex',
    flexDirection: 'column',
    gap: '1rem',
    gridColumn: {
      default: 'auto',
      '@media (min-width: 1024px)': 'span 2',
    },
  },
  overviewSide: {
    display: 'flex',
    flexDirection: 'column',
    gap: '1rem',
  },
  card: {
    display: 'flex',
    flexDirection: 'column',
    gap: '1rem',
    padding: '1.25rem',
  },
  // The slot that owns the Staff Notes card in the Overview side column. On desktop
  // it is `position: relative` and `flex: 1`, but because its child card is absolutely
  // positioned it contributes no intrinsic height — so the grid row height is driven by
  // the (taller) Recent Activity column, and this slot just stretches to match it. On
  // mobile (stacked) it's a normal block so the card flows at its natural/capped height.
  // It keeps a floor: beside a long membership summary there may be no height left over.
  notesSlot: {
    minHeight: {
      default: 0,
      '@media (min-width: 1024px)': '26rem',
    },
    position: {
      default: 'static',
      '@media (min-width: 1024px)': 'relative',
    },
    flexGrow: {
      default: 0,
      '@media (min-width: 1024px)': 1,
    },
  },
  // The Staff Notes card. On desktop it absolutely fills its slot (see `notesSlot`) so
  // it equals the Recent Activity column's height and its list scrolls inside; on mobile
  // it flows normally with a capped height so a long list still scrolls, never overflows.
  notesFill: {
    maxHeight: {
      default: '32rem',
      '@media (min-width: 1024px)': 'none',
    },
    position: {
      default: 'static',
      '@media (min-width: 1024px)': 'absolute',
    },
    top: { default: 'auto', '@media (min-width: 1024px)': 0 },
    right: { default: 'auto', '@media (min-width: 1024px)': 0 },
    bottom: { default: 'auto', '@media (min-width: 1024px)': 0 },
    left: { default: 'auto', '@media (min-width: 1024px)': 0 },
  },
  // The scrollable notes list inside the Staff Notes card: takes the remaining card
  // height and scrolls when the notes overflow, keeping the newest note pinned at top.
  notesScroll: {
    display: 'flex',
    flexDirection: 'column',
    gap: '0.75rem',
    flex: 1,
    minHeight: 0,
    overflowY: 'auto',
  },
  cardTight: {
    display: 'flex',
    flexDirection: 'column',
    gap: '0.75rem',
    padding: '1.25rem',
  },
  cardHead: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  sectionLabel: {
    margin: 0,
    fontSize: '0.6875rem',
    fontWeight: 600,
    textTransform: 'uppercase',
    letterSpacing: '0.15em',
    color: 'var(--color-text-secondary)',
  },
  metaMono: {
    fontFamily: 'var(--font-family-code)',
    fontSize: '0.75rem',
    fontVariantNumeric: 'tabular-nums',
    color: 'var(--color-text-secondary)',
  },
  mutedText: {
    margin: 0,
    fontSize: '0.875rem',
    color: 'var(--color-text-secondary)',
  },
  // Profile field grid.
  fieldGrid: {
    display: 'grid',
    gap: '1rem',
    gridTemplateColumns: {
      default: '1fr',
      '@media (min-width: 640px)': 'repeat(2, minmax(0, 1fr))',
      '@media (min-width: 1024px)': 'repeat(3, minmax(0, 1fr))',
    },
  },
  field: {
    display: 'flex',
    flexDirection: 'column',
    gap: '0.25rem',
    minWidth: 0,
  },
  fieldLabel: {
    margin: 0,
    fontSize: '0.6875rem',
    fontWeight: 600,
    textTransform: 'uppercase',
    letterSpacing: '0.08em',
    color: 'var(--color-text-secondary)',
  },
  fieldValue: {
    margin: 0,
    fontSize: '0.875rem',
    color: 'var(--color-text-primary)',
    overflowWrap: 'anywhere',
  },
  panelStack: {
    display: 'flex',
    flexDirection: 'column',
    gap: '1rem',
  },
  activityList: {
    listStyle: 'none',
    margin: 0,
    padding: 0,
    display: 'flex',
    flexDirection: 'column',
    gap: '1rem',
  },
  activityRow: {
    display: 'flex',
    alignItems: 'flex-start',
    gap: '0.75rem',
  },
  activityIcon: {
    marginTop: '0.125rem',
    display: 'grid',
    height: '2rem',
    width: '2rem',
    flexShrink: 0,
    placeItems: 'center',
    borderRadius: 'var(--radius-element)',
    backgroundColor: 'var(--color-accent-muted)',
    color: 'var(--color-text-accent)',
  },
  activityMain: {
    minWidth: 0,
    flex: 1,
  },
  activityHead: {
    display: 'flex',
    alignItems: 'baseline',
    justifyContent: 'space-between',
    gap: '0.5rem',
  },
  activityTitle: {
    margin: 0,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    fontSize: '0.875rem',
    fontWeight: 500,
    color: 'var(--color-text-primary)',
  },
  activityTime: {
    flexShrink: 0,
    fontFamily: 'var(--font-family-code)',
    fontSize: '0.75rem',
    fontVariantNumeric: 'tabular-nums',
    color: 'var(--color-text-secondary)',
  },
  activityDetail: {
    margin: 0,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    fontSize: '0.75rem',
    color: 'var(--color-text-secondary)',
  },
  chart: {
    display: 'flex',
    height: '8rem',
    alignItems: 'flex-end',
    justifyContent: 'space-between',
    gap: '0.5rem',
  },
  chartCol: {
    display: 'flex',
    flex: 1,
    flexDirection: 'column',
    alignItems: 'center',
    gap: '0.5rem',
  },
  chartBarBox: {
    display: 'flex',
    width: '100%',
    flex: 1,
    alignItems: 'flex-end',
  },
  chartBar: {
    width: '100%',
    borderTopLeftRadius: 'var(--radius-inner)',
    borderTopRightRadius: 'var(--radius-inner)',
    backgroundColor: 'var(--color-accent)',
    backgroundImage: 'var(--brand-fill-image, none)',
    transitionProperty: 'height',
    transitionDuration: '700ms',
    transitionTimingFunction: 'ease-out',
  },
  chartLabel: {
    fontFamily: 'var(--font-family-code)',
    fontSize: '0.625rem',
    fontVariantNumeric: 'tabular-nums',
    color: 'var(--color-text-secondary)',
  },
  planNameRow: {
    display: 'flex',
    alignItems: 'center',
    gap: '0.5rem',
  },
  planDot: {
    display: 'inline-block',
    height: '0.625rem',
    width: '0.625rem',
    borderRadius: 'var(--radius-full)',
  },
  planName: {
    fontFamily: 'var(--font-family-heading)',
    fontSize: '1.125rem',
    fontWeight: 800,
    color: 'var(--color-text-primary)',
  },
  priceRow: {
    display: 'flex',
    alignItems: 'baseline',
    gap: '0.25rem',
  },
  priceValue: {
    fontFamily: 'var(--font-family-code)',
    fontSize: '1.5rem',
    fontWeight: 700,
    fontVariantNumeric: 'tabular-nums',
    color: 'var(--color-text-primary)',
  },
  priceInterval: {
    fontSize: '0.875rem',
    color: 'var(--color-text-secondary)',
  },
  periodBlock: {
    display: 'flex',
    flexDirection: 'column',
    gap: '0.375rem',
  },
  periodHead: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    fontSize: '0.75rem',
    color: 'var(--color-text-secondary)',
  },
  periodDays: {
    fontFamily: 'var(--font-family-code)',
    fontVariantNumeric: 'tabular-nums',
  },
  frozenPill: {
    margin: 0,
    borderRadius: 'var(--radius-element)',
    backgroundColor: 'var(--color-accent-muted)',
    paddingInline: '0.75rem',
    paddingBlock: '0.5rem',
    fontSize: '0.75rem',
    fontWeight: 500,
    color: 'var(--color-text-accent)',
  },
  freezeNote: {
    margin: 0,
    fontSize: '0.75rem',
    color: 'var(--color-text-secondary)',
  },
  // One plan inside the overview's membership card; several stack with a gap.
  planStack: {
    display: 'flex',
    flexDirection: 'column',
    gap: '0.5rem',
  },
  planDivider: {
    paddingTop: '0.75rem',
    borderTopWidth: '1px',
    borderTopStyle: 'solid',
    borderTopColor: 'var(--color-border)',
  },
  btnRow: {
    display: 'flex',
    flexWrap: 'wrap',
    gap: '0.5rem',
  },
  balance: {
    fontFamily: 'var(--font-family-code)',
    fontSize: '1.125rem',
    fontWeight: 700,
    fontVariantNumeric: 'tabular-nums',
    color: 'var(--color-text-primary)',
  },
  medicalPanel: {
    margin: 0,
    borderRadius: 'var(--radius-element)',
    backgroundColor: 'var(--color-background-muted)',
    padding: '0.875rem',
    fontSize: '0.875rem',
    lineHeight: 1.5,
    color: 'var(--color-text-primary)',
    whiteSpace: 'pre-wrap',
  },
  // Notes & tasks.
  addForm: {
    display: 'flex',
    flexDirection: 'column',
    gap: '0.625rem',
  },
  addFormRow: {
    display: 'grid',
    gap: '0.625rem',
    gridTemplateColumns: {
      default: '1fr',
      '@media (min-width: 640px)': 'repeat(2, minmax(0, 1fr))',
    },
  },
  addFormActions: {
    display: 'flex',
    justifyContent: 'flex-end',
    gap: '0.5rem',
  },
  noteTile: {
    display: 'flex',
    flexDirection: 'column',
    gap: '0.375rem',
    borderRadius: 'var(--radius-element)',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'var(--color-border)',
    backgroundColor: 'var(--color-background-surface)',
    padding: '0.875rem',
  },
  noteHead: {
    display: 'flex',
    alignItems: 'baseline',
    justifyContent: 'space-between',
    gap: '0.5rem',
  },
  noteByline: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: '0.5rem',
    minWidth: 0,
  },
  noteAuthor: {
    margin: 0,
    fontSize: '0.8125rem',
    fontWeight: 600,
    color: 'var(--color-text-primary)',
  },
  noteBody: {
    margin: 0,
    fontSize: '0.875rem',
    lineHeight: 1.5,
    color: 'var(--color-text-primary)',
    whiteSpace: 'pre-wrap',
    overflowWrap: 'anywhere',
  },
  taskRow: {
    display: 'flex',
    alignItems: 'flex-start',
    gap: '0.75rem',
    borderRadius: 'var(--radius-element)',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'var(--color-border)',
    backgroundColor: 'var(--color-background-surface)',
    paddingInline: '0.875rem',
    paddingBlock: '0.75rem',
  },
  taskCheck: {
    marginTop: '0.125rem',
    display: 'grid',
    height: '1.25rem',
    width: '1.25rem',
    flexShrink: 0,
    placeItems: 'center',
    borderRadius: 'var(--radius-inner)',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'var(--color-border)',
    background: 'none',
    cursor: 'pointer',
    color: 'var(--color-on-accent)',
  },
  taskCheckDone: {
    borderColor: 'var(--color-accent)',
    backgroundColor: 'var(--color-accent)',
    backgroundImage: 'var(--brand-fill-image, none)',
  },
  taskMain: {
    minWidth: 0,
    flex: 1,
  },
  taskTitle: {
    margin: 0,
    fontSize: '0.875rem',
    fontWeight: 500,
    color: 'var(--color-text-primary)',
  },
  taskTitleDone: {
    textDecorationLine: 'line-through',
    color: 'var(--color-text-secondary)',
  },
});

/** Format minor currency units as a Georgian Lari amount. */
function formatAmount(minorUnits: number, currency: string): string {
  const symbol = currency === 'GEL' ? '₾' : currency === 'USD' ? '$' : `${currency} `;
  return `${symbol}${createNumberFormat(defaultLocale, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(minorUnits / 100)}`;
}

/** Gym date for instants; UTC preserves the recorded birth/start calendar day. */
function formatDate(iso: string, locale: string, timeZone = 'UTC'): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime())
    ? iso
    : createDateTimeFormat(locale, {
        timeZone,
        year: 'numeric',
        month: 'short',
        day: 'numeric',
      }).format(date);
}

/** Format an ISO instant as a short local date-time. */
function formatDateTime(iso: string, locale: string, timeZone: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime())
    ? iso
    : createDateTimeFormat(locale, {
        timeZone,
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      }).format(date);
}

/** A profile display value, falling back to an em dash when unset. */
function dash(value: string | null | undefined): string {
  return value && value.trim().length > 0 ? value : '-';
}

/** A centered empty-state line shown when a tab/section has no records yet. */
function EmptyState({ children }: { children: string }) {
  return (
    <Card padding="none" xstyle={styles.emptyCard}>
      <Icon name="info" {...stylex.props(styles.emptyIcon)} />
      <p {...stylex.props(styles.emptyText)}>{children}</p>
    </Card>
  );
}

/** A read-only label/value pair in the Profile tab. */
function FieldRow({ label, value }: { label: string; value: string }) {
  return (
    <div {...stylex.props(styles.field)}>
      <p {...stylex.props(styles.fieldLabel)}>{label}</p>
      <p {...stylex.props(styles.fieldValue)}>{value}</p>
    </div>
  );
}

/**
 * The member detail page's tabbed experience: Overview, Profile, Membership,
 * Payments, Invoices, Purchases and Access Log. Data is fetched server-side and passed in;
 * this component owns the active-tab selection. The Overview surfaces the full
 * staff Notes section (add + list). Every populated surface is a real,
 * tenant-scoped fact; empty collections render honest empty states.
 */
export function MemberTabs({
  member,
  canManageMembership,
  canSellCredits,
  canExtendPacks,
  canMarkPaid = false,
  canReadMessages = false,
  creditPacks,
}: {
  member: MemberDetail;
  /** `MembershipManage` — freeze / resume the current plan. */
  canManageMembership: boolean;
  /** `PtPackageSell` — the "Add credit" purchase. */
  canSellCredits: boolean;
  /** `PackageWrite` - move the day a pack lapses. */
  canExtendPacks: boolean;
  /** `BillingManage` - mark an unpaid invoice paid. */
  canMarkPaid?: boolean;
  /** `MemberPaymentRead` - the messages quote debts and prices. */
  canReadMessages?: boolean;
  creditPacks: CreditPackSummary[];
}) {
  const t = useTranslations('admin.members');
  const { theme } = useTheme();
  const locale = useLocale();
  const [active, setActive] = useState<Tab>('overview');

  return (
    <div {...stylex.props(styles.wrap)}>
      <div role="tablist" {...stylex.props(styles.tablist)}>
        {TABS.filter((tab) => tab !== 'messages' || canReadMessages).map((tab) => {
          const isActive = tab === active;
          return (
            <button
              key={tab}
              type="button"
              role="tab"
              aria-selected={isActive}
              onClick={() => setActive(tab)}
              {...stylex.props(
                styles.tab,
                isActive && styles.tabActive,
                isActive && theme === 'light' && styles.tabActiveLight,
              )}
            >
              {t(`memberTabs.${tab}`)}
            </button>
          );
        })}
      </div>

      <div role="tabpanel">
        {active === 'overview' && <OverviewPanel member={member} t={t} locale={locale} />}
        {active === 'profile' && <ProfilePanel member={member} t={t} locale={locale} />}
        {active === 'membership' && (
          <MembershipPanel
            member={member}
            canManageMembership={canManageMembership}
            canSellCredits={canSellCredits}
            canExtendPacks={canExtendPacks}
            creditPacks={creditPacks}
            t={t}
            locale={locale}
          />
        )}
        {active === 'payments' && <PaymentsPanel member={member} t={t} locale={locale} />}
        {active === 'invoices' && (
          <InvoicesPanel member={member} canMarkPaid={canMarkPaid} t={t} locale={locale} />
        )}
        {active === 'purchases' && <PurchasesPanel member={member} t={t} locale={locale} />}
        {active === 'access' && <AccessLogPanel member={member} t={t} locale={locale} />}
        {active === 'messages' && <MessagesPanel memberId={member.id} />}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/*  Overview                                                           */
/* ------------------------------------------------------------------ */

/**
 * Overview — a row of key stats, then the "Recent activity" timeline and the full
 * staff Notes section, with a side column carrying a read-only current-membership
 * summary.
 */
function OverviewPanel({ member, t, locale }: { member: MemberDetail; t: T; locale: string }) {
  return (
    <div {...stylex.props(styles.panelStack)}>
      <StatCards member={member} t={t} locale={locale} />
      <div {...stylex.props(styles.overviewGrid)}>
        <div {...stylex.props(styles.overviewMain)}>
          <ActivityCard activity={member.recentActivity} t={t} locale={locale} />
        </div>
        <div {...stylex.props(styles.overviewSide)}>
          <MembershipSummaryCard member={member} t={t} locale={locale} />
          <div {...stylex.props(styles.notesSlot)}>
            <NotesCard memberId={member.id} notes={member.notes} t={t} locale={locale} />
          </div>
        </div>
      </div>
    </div>
  );
}

/** One compact stat card — icon tile, headline value, label. */
function StatCard({
  icon,
  value,
  label,
  small,
}: {
  icon: IconName;
  value: string;
  label: string;
  small?: boolean;
}) {
  return (
    <Card padding="none" xstyle={styles.statCard}>
      <span {...stylex.props(styles.statIcon)}>
        <Icon name={icon} {...stylex.props(styles.smIcon)} />
      </span>
      <p {...stylex.props(small ? styles.statValueSm : styles.statValue)}>{value}</p>
      <p {...stylex.props(styles.statLabel)}>{label}</p>
    </Card>
  );
}

/** The six overview stats — every figure a real, tenant-scoped count. */
function StatCards({ member, t, locale }: { member: MemberDetail; t: T; locale: string }) {
  const timeZone = useGymTimeZone();
  const now = new Date();
  const visitsThisMonth = member.accessLog.filter((entry) => {
    const at = new Date(entry.at);
    return at.getFullYear() === now.getFullYear() && at.getMonth() === now.getMonth();
  }).length;
  const lastVisit = member.lastVisitAt ? formatDate(member.lastVisitAt, locale, timeZone) : '-';

  return (
    <div {...stylex.props(styles.statGrid)}>
      <StatCard icon="spark" value={String(visitsThisMonth)} label={t('stats.visitsThisMonth')} />
      <StatCard icon="check" value={String(member.totalVisits)} label={t('stats.totalVisits')} />
      <StatCard icon="calendar" value={lastVisit} label={t('stats.lastVisit')} small />
    </div>
  );
}

/** The "Recent activity" timeline — merged real check-ins / bookings / payments. */
function ActivityCard({
  activity,
  t,
  locale,
}: {
  activity: MemberActivity[];
  t: T;
  locale: string;
}) {
  const timeZone = useGymTimeZone();
  return (
    <Card padding="none" xstyle={styles.card}>
      <h3 {...stylex.props(styles.sectionLabel)}>{t('detail.recentActivity')}</h3>
      {activity.length === 0 ? (
        <p {...stylex.props(styles.mutedText)}>{t('detail.noRecentActivity')}</p>
      ) : (
        <ul {...stylex.props(styles.activityList)}>
          {activity.map((entry, i) => (
            <li key={`${entry.kind}-${entry.at}-${i}`} {...stylex.props(styles.activityRow)}>
              <span {...stylex.props(styles.activityIcon)}>
                <Icon name={ACTIVITY_ICON[entry.kind]} {...stylex.props(styles.smIcon)} />
              </span>
              <div {...stylex.props(styles.activityMain)}>
                <div {...stylex.props(styles.activityHead)}>
                  <p {...stylex.props(styles.activityTitle)}>{entry.title}</p>
                  <span {...stylex.props(styles.activityTime)}>
                    {formatDateTime(entry.at, locale, timeZone)}
                  </span>
                </div>
                <p {...stylex.props(styles.activityDetail)}>{entry.detail}</p>
              </div>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

/** A read-only current-membership summary for the Overview side column. */
function MembershipSummaryCard({
  member,
  t,
  locale,
}: {
  member: MemberDetail;
  t: T;
  locale: string;
}) {
  const timeZone = useGymTimeZone();
  const plans = shownPlans(member);
  const first = plans[0] ?? null;
  return (
    <Card padding="none" xstyle={styles.cardTight}>
      <h3 {...stylex.props(styles.sectionLabel)}>
        {first?.upcoming
          ? t('detail.upcomingMembership')
          : first?.periodEnded
            ? t('detail.lastMembership')
            : t('detail.currentMembership')}
      </h3>
      <HeldNote member={member} t={t} locale={locale} />
      {first ? (
        plans.map(
          (plan, index) =>
            plan && (
              <div
                key={plan.subscriptionId ?? index}
                {...stylex.props(styles.planStack, index > 0 && styles.planDivider)}
              >
                <div {...stylex.props(styles.planNameRow)}>
                  <span
                    aria-hidden
                    {...stylex.props(styles.planDot)}
                    style={{ backgroundColor: plan.color ?? '#6257E3' }}
                  />
                  <span {...stylex.props(styles.planName)}>{plan.name}</span>
                </div>
                <FieldRow
                  label={t('detail.price')}
                  value={`${formatAmount(plan.priceAmount, plan.currency)}`}
                />
                <FieldRow
                  label={plan.upcoming ? t('detail.startsOn') : t('detail.startDate')}
                  value={formatDate(plan.currentPeriodStart, locale, timeZone)}
                />
                {/* An ended period is the day it ran out, not a term still running. */}
                <FieldRow
                  label={plan.periodEnded ? t('detail.endedOn') : t('detail.currentTerm')}
                  value={formatDate(plan.currentPeriodEnd, locale, timeZone)}
                />
              </div>
            ),
        )
      ) : (
        <p {...stylex.props(styles.mutedText)}>{t('detail.noLiveSubscription')}</p>
      )}
    </Card>
  );
}

/**
 * The plans the member page shows: every running membership when there is one
 * (`currentPlans`, latest-ending first), otherwise the single `currentPlan` —
 * the one that just ended, or `null` for someone who never had one.
 */
function shownPlans(member: MemberDetail): (MemberCurrentPlan | null)[] {
  const running = member.currentPlans ?? [];
  return running.length > 0 ? running : [member.currentPlan];
}

/** Says outright that the member holds more than one membership, and until when. */
function HeldNote({ member, t, locale }: { member: MemberDetail; t: T; locale: string }) {
  const timeZone = useGymTimeZone();
  const heldText = useHeldText();
  const held = (member.currentPlans ?? []).filter((plan) => !plan.periodEnded);
  if (held.length < 2) return null;
  const until = held.reduce(
    (last, plan) => (plan.currentPeriodEnd > last ? plan.currentPeriodEnd : last),
    '',
  );
  return (
    <p {...stylex.props(styles.frozenPill)}>
      {t('detail.heldCount', {
        held: heldText({
          heldCount: held.length,
          heldFrozen: held.filter((plan) => !plan.upcoming && plan.status === 'FROZEN').length,
          heldUpcoming: held.filter((plan) => plan.upcoming).length,
        }),
        date: formatDate(until, locale, timeZone),
      })}
    </p>
  );
}

/** Whether the same plan is already bought to begin when `plan` ends. */
function isFollowed(plan: MemberCurrentPlan | null, member: MemberDetail): boolean {
  return (member.currentPlans ?? []).some(
    (other) =>
      plan !== null &&
      plan.planId !== null &&
      other.subscriptionId !== plan.subscriptionId &&
      other.planId === plan.planId &&
      other.currentPeriodEnd > plan.currentPeriodEnd,
  );
}

/* ------------------------------------------------------------------ */
/*  Profile                                                            */
/* ------------------------------------------------------------------ */

/** Profile — read-only personal details, emergency contact and medical notes. */
function ProfilePanel({ member, t, locale }: { member: MemberDetail; t: T; locale: string }) {
  const genderLabel = member.gender ? t(`gender.${member.gender}`) : '-';
  return (
    <div {...stylex.props(styles.panelStack)}>
      <Card padding="none" xstyle={styles.card}>
        <h3 {...stylex.props(styles.sectionLabel)}>{t('detail.basicInformation')}</h3>
        <div {...stylex.props(styles.fieldGrid)}>
          <FieldRow label={t('detail.fullName')} value={dash(member.name)} />
          <FieldRow label={t('detail.email')} value={dash(member.email)} />
          <FieldRow label={t('detail.phone')} value={dash(member.phone)} />
          <FieldRow
            label={t('detail.dateOfBirth')}
            value={member.dateOfBirth ? formatDate(member.dateOfBirth, locale) : '-'}
          />
          {/*
            The day the membership was recorded as beginning — a fact on the
            profile, corrected through the edit form like any other.

            `detail.membershipStart`, NOT `detail.startDate`: that key belongs to
            the plan card's current-period start, which is a billing anchor and a
            different number. Two rows a tab apart both reading "Start date" would
            be read as the same thing, and they are not.

            A dash is the honest answer for the many memberships that predate the
            field, and needs no apology beside it.
          */}
          <FieldRow
            label={t('detail.membershipStart')}
            value={member.startDate ? formatDate(member.startDate, locale) : '-'}
          />
          <FieldRow label={t('detail.personalId')} value={dash(member.personalId)} />
          <FieldRow label={t('detail.gender')} value={genderLabel} />
          <FieldRow label={t('detail.address')} value={dash(member.address)} />
        </div>
      </Card>

      <Card padding="none" xstyle={styles.card}>
        <h3 {...stylex.props(styles.sectionLabel)}>{t('detail.emergencyContact')}</h3>
        <div {...stylex.props(styles.fieldGrid)}>
          <FieldRow label={t('detail.contactName')} value={dash(member.emergencyContactName)} />
          <FieldRow label={t('detail.contactPhone')} value={dash(member.emergencyContactPhone)} />
        </div>
      </Card>

      <Card padding="none" xstyle={styles.cardTight}>
        <h3 {...stylex.props(styles.sectionLabel)}>{t('detail.medicalNotes')}</h3>
        {member.medicalNotes ? (
          <p {...stylex.props(styles.medicalPanel)}>{member.medicalNotes}</p>
        ) : (
          <p {...stylex.props(styles.mutedText)}>{t('detail.noMedicalNotes')}</p>
        )}
      </Card>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/*  Membership                                                         */
/* ------------------------------------------------------------------ */

/** Membership — the current plan (with freeze), credits, previous memberships and bookings. */
function MembershipPanel({
  member,
  canManageMembership,
  canSellCredits,
  canExtendPacks,
  creditPacks,
  t,
  locale,
}: {
  member: MemberDetail;
  canManageMembership: boolean;
  canSellCredits: boolean;
  /** `PackageWrite` - move the day a pack lapses. */
  canExtendPacks: boolean;
  creditPacks: CreditPackSummary[];
  t: T;
  locale: string;
}) {
  return (
    <div {...stylex.props(styles.overviewGrid)}>
      <div {...stylex.props(styles.overviewMain)}>
        <MembershipsCard
          member={member}
          canManageMembership={canManageMembership}
          t={t}
          locale={locale}
        />
        <BookingsCard member={member} t={t} locale={locale} />
      </div>
      <div {...stylex.props(styles.overviewSide)}>
        {/* A member may hold several plans at once: one card each, latest-ending
            first. With none running, the single card says what they last had. */}
        <HeldNote member={member} t={t} locale={locale} />
        {shownPlans(member).map((plan, index) => (
          <CurrentPlanCard
            key={plan?.subscriptionId ?? index}
            plan={plan}
            followed={isFollowed(plan, member)}
            next={plan && !plan.upcoming ? boughtNext(member, plan.subscriptionId) : null}
            memberId={member.id}
            currency={member.currency}
            canManageMembership={canManageMembership}
            t={t}
            locale={locale}
          />
        ))}
        <CreditsCard
          memberId={member.id}
          packs={creditPacks}
          canSellCredits={canSellCredits}
          canExtendPacks={canExtendPacks}
          t={t}
          locale={locale}
        />
      </div>
    </div>
  );
}

/** What is already bought to begin after `subscriptionId`, for the cancel dialog to say. */
function boughtNext(member: MemberDetail, subscriptionId: string) {
  const next = (member.currentPlans ?? [])
    .filter((plan) => plan.upcoming && plan.subscriptionId !== subscriptionId)
    .sort((a, b) => a.currentPeriodStart.localeCompare(b.currentPeriodStart))[0];
  return next ? { name: next.name, start: next.currentPeriodStart } : null;
}

/** Every membership the member has or had (subscriptions), newest first. */
function MembershipsCard({
  member,
  canManageMembership,
  t,
  locale,
}: {
  member: MemberDetail;
  canManageMembership: boolean;
  t: T;
  locale: string;
}) {
  const timeZone = useGymTimeZone();
  return (
    <Card padding="none" xstyle={styles.card}>
      <h3 {...stylex.props(styles.sectionLabel)}>{t('detail.memberships')}</h3>
      {member.subscriptions.length === 0 ? (
        <p {...stylex.props(styles.mutedText)}>{t('detail.noSubscriptions')}</p>
      ) : (
        <ul {...stylex.props(styles.list)}>
          {member.subscriptions.map((sub) => {
            const membership = {
              id: sub.id,
              name: sub.planName,
              status: sub.status,
              end: sub.renewsAt ?? sub.startedAt,
              upcoming: sub.upcoming,
              periodEnded: sub.periodEnded,
            };
            const canceled = Boolean(sub.canceledAt) || sub.status === 'CANCELED';
            const live = isCancellable(membership);
            return (
              <li key={sub.id} {...stylex.props(styles.row, styles.packRow)}>
                <div {...stylex.props(styles.rowMin)}>
                  <p {...stylex.props(styles.rowTitle)}>{sub.planName}</p>
                  <p {...stylex.props(styles.rowSub)}>
                    {t(sub.upcoming ? 'detail.subStarts' : 'detail.subStarted', {
                      date: formatDate(sub.startedAt, locale, timeZone),
                    })}{' '}
                    {sub.canceledAt
                      ? t(live ? 'cancel.willEndShort' : 'cancel.endedShort', {
                          date: formatDate(sub.canceledAt, locale, timeZone),
                        })
                      : sub.renewsAt
                        ? t(live ? 'detail.subUntil' : 'detail.subEnded', {
                            date: formatDate(sub.renewsAt, locale, timeZone),
                          })
                        : ''}
                  </p>
                </div>
                <div {...stylex.props(styles.rowEnd)}>
                  {/* A stale ACTIVE whose period is over reads as what it is. */}
                  <span {...stylex.props(styles.rowStatus)}>
                    {canceled && !live
                      ? t('detail.subStatus.CANCELED')
                      : sub.upcoming
                        ? t('detail.subStatusUpcoming')
                        : sub.periodEnded
                          ? t('detail.subStatusEnded')
                          : t.has(`detail.subStatus.${sub.status}`)
                            ? t(`detail.subStatus.${sub.status}`)
                            : sub.status}
                  </span>
                  {canManageMembership && live ? (
                    <CancelMembership
                      memberId={member.id}
                      membership={membership}
                      next={sub.upcoming ? null : boughtNext(member, sub.id)}
                    />
                  ) : null}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}

/** The member's recent class bookings, newest first. */
function BookingsCard({ member, t, locale }: { member: MemberDetail; t: T; locale: string }) {
  const timeZone = useGymTimeZone();
  return (
    <Card padding="none" xstyle={styles.card}>
      <h3 {...stylex.props(styles.sectionLabel)}>{t('detail.classBookings')}</h3>
      {member.bookings.length === 0 ? (
        <p {...stylex.props(styles.mutedText)}>{t('detail.noBookings')}</p>
      ) : (
        <ul {...stylex.props(styles.list)}>
          {member.bookings.map((booking) => (
            <li key={booking.id} {...stylex.props(styles.row)}>
              <div {...stylex.props(styles.rowMin)}>
                <p {...stylex.props(styles.rowTitle)}>{booking.title}</p>
                <p {...stylex.props(styles.rowSub)}>
                  {formatDateTime(booking.startsAt, locale, timeZone)}
                </p>
              </div>
              <span {...stylex.props(styles.rowStatus)}>{booking.status}</span>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

/** The "Current plan" panel — name / interval / price / renews + days-remaining + freeze. */
function CurrentPlanCard({
  plan,
  followed,
  next,
  memberId,
  currency,
  canManageMembership,
  t,
  locale,
}: {
  plan: MemberCurrentPlan | null;
  /** The same plan is already bought to begin when this one ends. */
  followed: boolean;
  /** What is already bought to begin after this one. */
  next: { name: string; start: string } | null;
  memberId: string;
  currency: string;
  canManageMembership: boolean;
  t: T;
  locale: string;
}) {
  const timeZone = useGymTimeZone();
  const tPeriod = useTranslations('common.planPeriod');
  if (!plan) {
    return (
      <Card padding="none" xstyle={styles.cardTight}>
        <h3 {...stylex.props(styles.sectionLabel)}>{t('detail.currentPlan')}</h3>
        <p {...stylex.props(styles.mutedText)}>{t('detail.noLiveSubscription')}</p>
      </Card>
    );
  }

  const periodDays = Math.max(
    1,
    Math.round(
      (new Date(plan.currentPeriodEnd).getTime() - new Date(plan.currentPeriodStart).getTime()) /
        DAY_MS,
    ),
  );
  const pct = Math.max(0, Math.min(100, (plan.daysRemaining / periodDays) * 100));
  const perPeriod = plan.interval
    ? tPeriod(`per.${plan.interval}`, { count: plan.intervalCount })
    : t('detail.perInterval', { interval: t('detail.intervalPeriod') });

  return (
    <Card padding="none" xstyle={styles.card}>
      <h3 {...stylex.props(styles.sectionLabel)}>
        {plan.upcoming
          ? t('detail.upcomingMembership')
          : plan.periodEnded
            ? t('detail.lastMembership')
            : t('detail.currentPlan')}
      </h3>

      <div {...stylex.props(styles.planNameRow)}>
        <span
          aria-hidden
          {...stylex.props(styles.planDot)}
          style={{ backgroundColor: plan.color ?? '#6257E3' }}
        />
        <span {...stylex.props(styles.planName)}>{plan.name}</span>
      </div>

      <div {...stylex.props(styles.priceRow)}>
        <span {...stylex.props(styles.priceValue)}>
          {currency === 'GEL' ? '₾' : currency === 'USD' ? '$' : `${currency} `}
          {createNumberFormat(defaultLocale, { maximumFractionDigits: 0 }).format(
            plan.priceAmount / 100,
          )}
        </span>
        <span {...stylex.props(styles.priceInterval)}>{perPeriod}</span>
      </div>

      {/* A period that is over has nothing left to count down and nothing to
          freeze: it says when it ended, the same fact the roster and the door act on. */}
      {plan.upcoming ? (
        <>
          <p {...stylex.props(styles.mutedText)}>
            {t('detail.startsOnDate', {
              date: formatDate(plan.currentPeriodStart, locale, timeZone),
              until: formatDate(plan.currentPeriodEnd, locale, timeZone),
            })}
          </p>
          {canManageMembership ? (
            <ChangeStartControl plan={plan} memberId={memberId} timeZone={timeZone} t={t} />
          ) : null}
        </>
      ) : plan.periodEnded ? (
        <p {...stylex.props(styles.mutedText)}>
          {plan.canceledAt
            ? t('cancel.endedOn', { date: formatDate(plan.canceledAt, locale, timeZone) })
            : t('detail.endedOnDate', {
                date: formatDate(plan.currentPeriodEnd, locale, timeZone),
              })}
        </p>
      ) : (
        <>
          <div {...stylex.props(styles.periodBlock)}>
            <div {...stylex.props(styles.periodHead)}>
              <span>
                {plan.canceledAt
                  ? t('cancel.willEnd', { date: formatDate(plan.canceledAt, locale, timeZone) })
                  : t(followed ? 'detail.followedOn' : 'detail.renews', {
                      date: formatDate(plan.currentPeriodEnd, locale, timeZone),
                    })}
              </span>
              <span {...stylex.props(styles.periodDays)}>
                {t('detail.daysLeft', { count: plan.daysRemaining })}
              </span>
            </div>
            {/* Header off: the line above already states the renewal date and the
                days left, which is more than a bare `n/m` could carry. */}
            <Meter value={pct} max={100} label={t('detail.periodProgress')} showHeader={false} />
          </div>
        </>
      )}
      <PlanControls
        plan={plan}
        next={next}
        memberId={memberId}
        canManageMembership={canManageMembership}
        t={t}
        locale={locale}
      />
    </Card>
  );
}

/** Moves the start of a membership bought for later; today puts it in force at once. */
function ChangeStartControl({
  plan,
  memberId,
  timeZone,
  t,
}: {
  plan: MemberCurrentPlan;
  memberId: string;
  timeZone: string;
  t: T;
}) {
  const { toast } = useToast();
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [open, setOpen] = useState(false);
  const [day, setDay] = useState('');
  const gymDay = (at: Date) =>
    new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(at);
  const today = gymDay(new Date());

  function submit(): void {
    startTransition(async () => {
      const result = await changeMemberSubscriptionStartAction(memberId, plan.subscriptionId, day);
      if (result.ok) {
        setOpen(false);
        toast(t('detail.startChanged'), { tone: 'success', icon: 'check' });
        router.refresh();
      } else {
        toast(result.error, { tone: 'danger', icon: 'info' });
      }
    });
  }

  return (
    <>
      <div {...stylex.props(styles.btnRow)}>
        <Button
          variant="secondary"
          size="inline"
          icon={<Icon name="clock" {...stylex.props(styles.kitGlyph)} />}
          onClick={() => {
            setDay(gymDay(new Date(plan.currentPeriodStart)));
            setOpen(true);
          }}
          label={t('detail.changeStartShort')}
        />
      </div>
      <Dialog
        open={open}
        onClose={() => setOpen(false)}
        title={t('detail.changeStart')}
        description={t('detail.changeStartBody')}
        actions={
          <>
            <Button
              variant="ghost"
              size="block"
              onClick={() => setOpen(false)}
              disabled={pending}
              label={t('actions.cancel')}
            />
            <Button
              variant="primary"
              size="block"
              onClick={submit}
              disabled={day === ''}
              loading={pending}
              label={pending ? t('form.saving') : t('detail.changeStartSave')}
            />
          </>
        }
      >
        <Field
          label={t('detail.startDate')}
          type="date"
          min={today}
          max={gymDay(new Date(Date.now() + MAX_START_DAYS_AHEAD * DAY_MS))}
          value={day}
          onChange={(event) => setDay(event.target.value)}
        />
      </Dialog>
    </>
  );
}

/**
 * MembershipManage staff can freeze/resume running plans or extend any displayed
 * membership. Ended plans keep Extend reachable without offering a freeze. A
 * cancelled one offers neither: a cancellation is not taken back.
 */
function PlanControls({
  plan,
  next,
  memberId,
  canManageMembership,
  t,
  locale,
}: {
  plan: MemberCurrentPlan;
  next: { name: string; start: string } | null;
  memberId: string;
  canManageMembership: boolean;
  t: T;
  locale: string;
}) {
  const timeZone = useGymTimeZone();
  const { toast } = useToast();
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [open, setOpen] = useState(false);
  const [days, setDays] = useState('7');
  const [extendOpen, setExtendOpen] = useState(false);
  const [extendDays, setExtendDays] = useState('7');
  const [reason, setReason] = useState('');
  const extension = extendSubscriptionSchema.safeParse({ days: Number(extendDays), reason });
  const now = new Date();
  const periodEnd = new Date(plan.currentPeriodEnd);
  const previewEnd = extension.success
    ? periodEnd > now
      ? addDays(periodEnd, extension.data.days)
      : new Date(
          zonedDayStart(
            addDays(zonedToday(now, timeZone), extension.data.days + 1),
            timeZone,
          ).getTime() - 1,
        )
    : null;
  const canceled = Boolean(plan.canceledAt) || plan.status === 'CANCELED';
  const showFreeze =
    !canceled &&
    !plan.periodEnded &&
    !plan.upcoming &&
    ['ACTIVE', 'TRIAL', 'PAST_DUE', 'FROZEN'].includes(plan.status);

  function submitExtend(): void {
    if (!extension.success || !canManageMembership) return;
    startTransition(async () => {
      const result = await extendMemberSubscriptionAction(
        memberId,
        plan.subscriptionId,
        extension.data,
      );
      if (result.ok) {
        setExtendOpen(false);
        toast(
          t('detail.extendSuccess', {
            date: formatDate(result.data.newPeriodEnd, locale, timeZone),
          }),
          { tone: 'success', icon: 'check' },
        );
        router.refresh();
      } else {
        toast(result.error, { tone: 'danger', icon: 'info' });
      }
    });
  }

  const membership = {
    id: plan.subscriptionId,
    name: plan.name,
    status: plan.status,
    end: plan.currentPeriodEnd,
    upcoming: plan.upcoming,
    periodEnded: plan.periodEnded,
  };
  const isFrozen = plan.status === 'FROZEN';
  const canFreeze = canManageMembership && plan.status === 'ACTIVE';

  function submitFreeze(): void {
    const durationDays = Number(days);
    if (
      !staffFreezeSubscriptionSchema.safeParse({
        startDate: new Date().toISOString(),
        durationDays,
      }).success
    ) {
      toast(t('detail.freezeInvalidDuration'), { tone: 'danger', icon: 'info' });
      return;
    }
    startTransition(async () => {
      const result = await freezeMemberSubscriptionAction(memberId, plan.subscriptionId, {
        startDate: new Date().toISOString(),
        durationDays,
      });
      if (result.ok) {
        setOpen(false);
        toast(t('detail.freezeDone'), { tone: 'success', icon: 'check' });
        router.refresh();
      } else {
        toast(result.error, { tone: 'danger', icon: 'info' });
      }
    });
  }

  function resume(): void {
    startTransition(async () => {
      const result = await unfreezeMemberSubscriptionAction(memberId, plan.subscriptionId);
      if (result.ok) {
        toast(t('detail.resumeDone'), { tone: 'success', icon: 'check' });
        router.refresh();
      } else {
        toast(result.error, { tone: 'danger', icon: 'info' });
      }
    });
  }

  return (
    <>
      {showFreeze ? (
        isFrozen ? (
          <p {...stylex.props(styles.frozenPill)}>
            {t('detail.frozenUntil', {
              date: formatDate(plan.frozenUntil ?? '', locale, timeZone),
            })}
          </p>
        ) : (
          <p {...stylex.props(styles.freezeNote)}>
            {t('detail.freezeAllowance', {
              used: plan.freezeDaysUsed,
              total: plan.freezeDaysPerPeriod,
            })}
          </p>
        )
      ) : null}

      <div {...stylex.props(styles.btnRow)}>
        {showFreeze ? (
          isFrozen ? (
            <Button
              variant="secondary"
              size="inline"
              icon={<Icon name="spark" {...stylex.props(styles.kitGlyph)} />}
              onClick={resume}
              disabled={!canManageMembership}
              loading={pending}
              label={pending ? t('form.saving') : t('detail.resume')}
            />
          ) : (
            <Button
              variant="secondary"
              size="inline"
              icon={<Icon name="clock" {...stylex.props(styles.kitGlyph)} />}
              onClick={() => setOpen(true)}
              disabled={!canFreeze || pending}
              title={canFreeze ? undefined : t('detail.staffFreezeUnavailable')}
              label={t('detail.freeze')}
            />
          )
        ) : null}
        {canceled ? null : (
          <Button
            variant="secondary"
            size="inline"
            onClick={() => {
              setExtendDays('7');
              setReason('');
              setExtendOpen(true);
            }}
            disabled={!canManageMembership || pending}
            label={t('detail.extend')}
          />
        )}
        {canManageMembership && isCancellable(membership) ? (
          <CancelMembership memberId={memberId} membership={membership} next={next} />
        ) : null}
      </div>

      <Dialog
        open={extendOpen}
        onClose={() => {
          if (!pending) setExtendOpen(false);
        }}
        title={t('detail.extendTitle')}
        actions={
          <>
            <Button
              variant="ghost"
              size="block"
              onClick={() => setExtendOpen(false)}
              disabled={pending}
              label={t('actions.cancel')}
            />
            <Button
              variant="primary"
              size="block"
              onClick={submitExtend}
              disabled={!extension.success || !canManageMembership}
              loading={pending}
              label={t('detail.extendConfirm')}
            />
          </>
        }
      >
        <Field
          label={t('detail.extendDays')}
          type="number"
          inputMode="numeric"
          required
          min={1}
          max={3650}
          step={1}
          value={extendDays}
          onChange={(event) => setExtendDays(event.target.value)}
        />
        <Field
          label={t('detail.extendReason')}
          maxLength={300}
          value={reason}
          onChange={(event) => setReason(event.target.value)}
        />
        {previewEnd ? (
          <p {...stylex.props(styles.mutedText)}>
            {t('detail.extendNewEnd', {
              date: formatDate(previewEnd.toISOString(), locale, timeZone),
            })}
          </p>
        ) : null}
      </Dialog>

      <Dialog
        open={open}
        onClose={() => setOpen(false)}
        title={t('detail.freezeModalTitle')}
        description={t('detail.staffFreezeModalBody')}
        actions={
          <>
            <Button
              variant="ghost"
              size="block"
              onClick={() => setOpen(false)}
              disabled={pending}
              label={t('actions.cancel')}
            />
            <Button
              variant="primary"
              size="block"
              onClick={submitFreeze}
              loading={pending}
              label={pending ? t('form.saving') : t('detail.freezeConfirm')}
            />
          </>
        }
      >
        <Field
          label={t('detail.freezeDurationLabel')}
          hint={t('detail.freezeDurationHint')}
          type="number"
          inputMode="numeric"
          min={1}
          max={3650}
          step={1}
          value={days}
          onChange={(event) => setDays(event.target.value)}
        />
      </Dialog>
    </>
  );
}

/**
 * The "Credits" panel (T5.8) — the member's remaining class-credit balance and,
 * for staff who sell, a button that opens the till with the member attached. Balance is the sum of `remainingCredits` across the member's
 * usable packs (each shown as a row with its remaining / total and expiry).
 */
function CreditsCard({
  memberId,
  packs,
  canSellCredits,
  canExtendPacks,
  t,
  locale,
}: {
  memberId: string;
  packs: CreditPackSummary[];
  canSellCredits: boolean;
  /** `PackageWrite` - move the day a pack lapses. */
  canExtendPacks: boolean;
  t: T;
  locale: string;
}) {
  const timeZone = useGymTimeZone();
  const { toast } = useToast();
  const router = useRouter();
  const [pending, startTransition] = useTransition();

  // Class credits are one pot; sessions with a trainer are counted pack by pack.
  const classPacks = packs.filter((pack) => !pack.serviceId);
  const totalRemaining = classPacks.reduce((sum, pack) => sum + pack.remainingCredits, 0);
  const [extending, setExtending] = useState<CreditPackSummary | null>(null);
  const [extendDate, setExtendDate] = useState('');

  function openExtend(pack: CreditPackSummary): void {
    setExtendDate(zonedIsoDate(pack.expiresAt ? new Date(pack.expiresAt) : new Date(), timeZone));
    setExtending(pack);
  }

  function extend(): void {
    if (!extending || extendDate === '') return;
    // Usable through the whole chosen day, on the gym's clock.
    const next = addDays(new Date(`${extendDate}T00:00:00.000Z`), 1);
    const expiresAt = new Date(zonedDayStart(next, timeZone).getTime() - 1000).toISOString();
    startTransition(async () => {
      const result = await extendMemberCreditPackAction(memberId, extending.id, expiresAt);
      if (result.ok) {
        setExtending(null);
        toast(t('detail.packExtended'), { tone: 'success', icon: 'check' });
        router.refresh();
      } else {
        toast(result.error, { tone: 'danger', icon: 'info' });
      }
    });
  }

  return (
    <Card padding="none" xstyle={styles.card}>
      <div {...stylex.props(styles.cardHead)}>
        <h3 {...stylex.props(styles.sectionLabel)}>{t('detail.credits')}</h3>
        {classPacks.length > 0 || packs.length === 0 ? (
          <span {...stylex.props(styles.balance)}>{totalRemaining}</span>
        ) : null}
      </div>

      {packs.length === 0 ? (
        <p {...stylex.props(styles.mutedText)}>{t('detail.noCredits')}</p>
      ) : (
        <ul {...stylex.props(styles.list)}>
          {packs.map((pack) => (
            <li key={pack.id} {...stylex.props(styles.row, styles.packRow)}>
              <div {...stylex.props(styles.packText)}>
                <p {...stylex.props(styles.rowTitle)}>{pack.planTitle ?? t('detail.creditPack')}</p>
                <p {...stylex.props(styles.rowSub)}>
                  {[
                    pack.staffName,
                    pack.reservedCredits > 0
                      ? t('detail.packReserved', { count: pack.reservedCredits })
                      : null,
                    !pack.expiresAt
                      ? t('detail.creditNoExpiry')
                      : t(
                          new Date(pack.expiresAt).getTime() <= Date.now()
                            ? 'detail.packLapsed'
                            : 'detail.creditExpires',
                          { date: formatDate(pack.expiresAt, locale, timeZone) },
                        ),
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </p>
              </div>
              <span {...stylex.props(styles.rowStatusMono)}>
                {t('detail.creditRemaining', {
                  remaining: pack.remainingCredits,
                  total: pack.totalCredits,
                })}
              </span>
              {canExtendPacks && pack.serviceId ? (
                <Button
                  variant="ghost"
                  size="inline"
                  onClick={() => openExtend(pack)}
                  disabled={pending}
                  label={t('detail.packChangeExpiry')}
                />
              ) : null}
            </li>
          ))}
        </ul>
      )}

      {canSellCredits ? (
        // Sold at the till, so the payment method, branch and seller are recorded.
        <Button
          variant="secondary"
          size="inline"
          icon={<Icon name="plus" {...stylex.props(styles.kitGlyph)} />}
          onClick={() => router.push(`/pos?member=${encodeURIComponent(memberId)}`)}
          label={t('detail.addCredit')}
        />
      ) : null}

      <Dialog
        open={extending !== null}
        onClose={() => (pending ? undefined : setExtending(null))}
        title={t('detail.packExpiryTitle')}
        description={t('detail.packExpiryBody', { name: extending?.planTitle ?? '' })}
        actions={
          <>
            <Button
              variant="ghost"
              size="block"
              onClick={() => setExtending(null)}
              disabled={pending}
              label={t('actions.cancel')}
            />
            <Button
              variant="primary"
              size="block"
              onClick={extend}
              loading={pending}
              disabled={extendDate === ''}
              label={pending ? t('form.saving') : t('detail.packExpirySave')}
            />
          </>
        }
      >
        <Field
          label={t('detail.packExpiryDate')}
          type="date"
          value={extendDate}
          onChange={(event) => setExtendDate(event.target.value)}
        />
      </Dialog>
    </Card>
  );
}

/* ------------------------------------------------------------------ */
/*  Payments / Invoices / Purchases / Access Log                      */
/* ------------------------------------------------------------------ */

/** Payments — the member's captured / declined charges, newest first. */
function PaymentsPanel({ member, t, locale }: { member: MemberDetail; t: T; locale: string }) {
  const timeZone = useGymTimeZone();
  return (
    <div {...stylex.props(styles.panelStack)}>
      <Card padding="none" xstyle={styles.card}>
        <h3 {...stylex.props(styles.sectionLabel)}>{t('detail.paymentHistory')}</h3>
        {member.payments.length === 0 ? (
          <p {...stylex.props(styles.mutedText)}>{t('detail.noPayments')}</p>
        ) : (
          <ul {...stylex.props(styles.list)}>
            {member.payments.map((payment) => (
              <li key={payment.id} {...stylex.props(styles.row)}>
                <div {...stylex.props(styles.rowMin)}>
                  <p {...stylex.props(styles.rowTitleMono)}>
                    {formatAmount(payment.amount, member.currency)}
                  </p>
                  <p {...stylex.props(styles.rowSub)}>
                    {formatDate(payment.paidAt, locale, timeZone)}
                  </p>
                </div>
                <span {...stylex.props(styles.rowStatus)}>{payment.status}</span>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}

/** The price before the discount, for an invoice that was sold with one. */
function InvoiceDiscount({ invoice, t }: { invoice: MemberDetail['invoices'][number]; t: T }) {
  const discount = invoiceDiscount(invoice);
  if (!discount) return null;
  return (
    <p {...stylex.props(styles.rowSub)}>
      {t('detail.invoiceDiscount', {
        price: formatAmount(discount.price, invoice.currency),
        percent: discount.percent,
      })}
    </p>
  );
}

/** Invoices — the member's numbered invoices (status + PDF download), newest first. */
function InvoicesPanel({
  member,
  canMarkPaid,
  t,
  locale,
}: {
  member: MemberDetail;
  canMarkPaid: boolean;
  t: T;
  locale: string;
}) {
  return (
    <div {...stylex.props(styles.panelStack)}>
      <Card padding="none" xstyle={styles.card}>
        <h3 {...stylex.props(styles.sectionLabel)}>{t('detail.invoices')}</h3>
        {member.invoices.length === 0 ? (
          <p {...stylex.props(styles.mutedText)}>{t('detail.noInvoices')}</p>
        ) : (
          <ul {...stylex.props(styles.list)}>
            {member.invoices.map((invoice) => (
              <li key={invoice.id} {...stylex.props(styles.row)}>
                <div {...stylex.props(styles.rowMin)}>
                  <p {...stylex.props(styles.rowTitleMono)}>
                    {invoice.number} · {formatAmount(invoice.amount, invoice.currency)}
                  </p>
                  <p {...stylex.props(styles.rowSub)}>
                    {formatDate(invoice.issuedAt, locale)} ·{' '}
                    {t(`detail.invoiceStatus.${invoice.status}`)}
                  </p>
                  <InvoiceDiscount invoice={invoice} t={t} />
                </div>
                {canMarkPaid && invoice.payable ? <MarkPaidButton invoice={invoice} /> : null}
                {/* Download proxy is a root-relative admin route handler, not a data
                    action — a plain <a> so the browser handles the file download,
                    which is also why the basePath has to be added by hand. */}
                <a
                  href={adminPath(`/payments/invoices/${invoice.id}/pdf`)}
                  aria-label={t('detail.downloadInvoice')}
                  {...stylex.props(styles.downloadLink)}
                >
                  <Icon name="download" {...stylex.props(styles.smIcon)} /> {t('detail.download')}
                </a>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}

/** Purchases — the member's POS orders (items, total, method), newest first. */
function PurchasesPanel({ member, t, locale }: { member: MemberDetail; t: T; locale: string }) {
  const timeZone = useGymTimeZone();
  if (member.purchases.length === 0) {
    return <EmptyState>{t('detail.noPurchases')}</EmptyState>;
  }
  return (
    <Card padding="none" xstyle={styles.card}>
      <h3 {...stylex.props(styles.sectionLabel)}>{t('detail.purchaseHistory')}</h3>
      <ul {...stylex.props(styles.list)}>
        {member.purchases.map((purchase) => {
          const items = purchase.items
            .map((item) => (item.qty > 1 ? `${item.label} ×${item.qty}` : item.label))
            .join(', ');
          return (
            <li key={purchase.id} {...stylex.props(styles.row)}>
              <div {...stylex.props(styles.rowMin)}>
                <p {...stylex.props(styles.rowTitleTrunc)}>{items || '-'}</p>
                <p {...stylex.props(styles.rowSub)}>
                  {formatDateTime(purchase.at, locale, timeZone)}
                  {purchase.method ? ` · ${purchase.method}` : ''}
                </p>
              </div>
              <span {...stylex.props(styles.rowStatusMono)}>
                {formatAmount(purchase.total, purchase.currency)}
              </span>
            </li>
          );
        })}
      </ul>
    </Card>
  );
}

/** Access Log — the member's check-ins (arrivals), newest first. */
function AccessLogPanel({ member, t, locale }: { member: MemberDetail; t: T; locale: string }) {
  const timeZone = useGymTimeZone();
  if (member.accessLog.length === 0) {
    return <EmptyState>{t('detail.noAccessLog')}</EmptyState>;
  }
  return (
    <Card padding="none" xstyle={styles.card}>
      <h3 {...stylex.props(styles.sectionLabel)}>{t('detail.accessLog')}</h3>
      <ul {...stylex.props(styles.list)}>
        {member.accessLog.map((entry) => (
          <li key={entry.id} {...stylex.props(styles.row)}>
            <div {...stylex.props(styles.rowMin)}>
              <p {...stylex.props(styles.rowTitle)}>{t('detail.checkIn')}</p>
              <p {...stylex.props(styles.rowSub)}>{formatDateTime(entry.at, locale, timeZone)}</p>
            </div>
            <span {...stylex.props(styles.rowStatus)}>
              {['QR', 'MANUAL', 'TURNSTILE', 'APP_DOOR'].includes(entry.method)
                ? t(`detail.checkInMethods.${entry.method}`)
                : entry.method}
            </span>
          </li>
        ))}
      </ul>
    </Card>
  );
}

/* ------------------------------------------------------------------ */
/*  Notes                                                              */
/* ------------------------------------------------------------------ */

/** Staff notes — an add-note form + the notes list, newest first. */
function NotesCard({
  memberId,
  notes,
  t,
  locale,
}: {
  memberId: string;
  notes: MemberNoteEntry[];
  t: T;
  locale: string;
}) {
  const timeZone = useGymTimeZone();
  const { toast } = useToast();
  const router = useRouter();
  const tRoles = useTranslations('admin.staff.roles');
  const [pending, startTransition] = useTransition();
  const [body, setBody] = useState('');

  function submit(): void {
    const trimmed = body.trim();
    if (!trimmed) return;
    startTransition(async () => {
      const result = await addMemberNoteAction(memberId, { body: trimmed });
      if (result.ok) {
        setBody('');
        toast(t('detail.noteAdded'), { tone: 'success', icon: 'check' });
        router.refresh();
      } else {
        toast(result.error, { tone: 'danger', icon: 'info' });
      }
    });
  }

  return (
    <Card padding="none" xstyle={[styles.card, styles.notesFill]}>
      <h3 {...stylex.props(styles.sectionLabel)}>{t('detail.staffNotes')}</h3>

      <div {...stylex.props(styles.addForm)}>
        <TextareaField
          label={t('detail.addNote')}
          labelHidden
          rows={3}
          placeholder={t('detail.addNotePlaceholder')}
          value={body}
          onChange={(event) => setBody(event.target.value)}
        />
        <div {...stylex.props(styles.addFormActions)}>
          <Button
            variant="primary"
            size="inline"
            icon={<Icon name="plus" {...stylex.props(styles.kitGlyph)} />}
            onClick={submit}
            disabled={!body.trim()}
            loading={pending}
            label={pending ? t('form.saving') : t('detail.addNote')}
          />
        </div>
      </div>

      {notes.length === 0 ? (
        <p {...stylex.props(styles.mutedText)}>{t('detail.noNotes')}</p>
      ) : (
        <div {...stylex.props(styles.notesScroll)}>
          {notes.map((note) => (
            <div key={note.id} {...stylex.props(styles.noteTile)}>
              <div {...stylex.props(styles.noteHead)}>
                <div {...stylex.props(styles.noteByline)}>
                  <p {...stylex.props(styles.noteAuthor)}>{note.author}</p>
                  {note.authorRole ? (
                    <Badge tone="neutral" label={tRoles(note.authorRole)} />
                  ) : null}
                </div>
                <span {...stylex.props(styles.metaMono)}>
                  {formatDateTime(note.createdAt, locale, timeZone)}
                </span>
              </div>
              <p {...stylex.props(styles.noteBody)}>{note.body}</p>
            </div>
          ))}
        </div>
      )}
    </Card>
  );
}
