'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import * as stylex from '@stylexjs/stylex';
import {
  MAX_START_DAYS_AHEAD,
  membershipStartChoices,
  type GymPaymentMethod,
  type MembershipStartChoice,
  type GymReceiptSettings,
  type PaymentMethod,
  type PosReceipt,
  type SubscriptionRenewalPreview,
} from '@fit/types';
import { formatPrice, inputToMinor, minorToInput } from '@/app/(dashboard)/shop/format-price';
import {
  emailReceiptAction,
  fetchPosRenewalAction,
  recordPosSaleAction,
  type PosMemberRow,
} from '@/app/(dashboard)/pos/actions';
import { Button, Card } from '@fit/ui-kit';
import { Icon } from '@/components/ui';
import { useGymCurrency } from '@/components/gym-currency';
import {
  lineTotal,
  selectChangeDue,
  selectDiscountTotal,
  selectItemCount,
  selectSubtotal,
  selectTotal,
  usePosCart,
} from '@/stores/pos-cart-store';
import { useGymTimeZone } from '@/components/gym-timezone';
import { useHeldText } from '@/lib/held-memberships';
import { usePaymentMethodText } from '@/lib/use-payment-method-text';
import { createDateTimeFormat, defaultLocale } from '@fit/i18n';

/** A finished sale, snapshotted at completion so the success screen survives the cart reset. */
interface CompletedSale {
  method: PaymentMethod;
  /** The name of the method it was settled with, as the gym calls it. */
  methodLabel: string;
  total: number;
  tendered: number;
  change: number;
  currency: string;
  itemCount: number;
  memberName: string | null;
  /** The member's address, pre-filled into the receipt field (`null` for a walk-in). */
  memberEmail: string | null;
  /** The validated sale snapshot the receipt email is rendered from. */
  receipt: PosReceipt;
}

/** A walk-in, or a sale without a membership: nothing to continue. */
const NOTHING_HELD: SubscriptionRenewalPreview = { renewal: null, heldUntil: null };

/** Round-up suggestions offered as quick-tender chips, in minor units (5 / 10 / 20 / 50). */
const QUICK_TENDER_STEPS = [500, 1000, 2000, 5000];

const styles = stylex.create({
  /** Icon size inside a kit `Button`. */
  kitGlyph: { height: '1rem', width: '1rem' },
  overlay: {
    position: 'fixed',
    inset: 0,
    zIndex: 50,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    padding: '1rem',
    backgroundColor: 'rgba(9, 9, 11, 0.5)',
    backdropFilter: 'blur(4px)',
  },
  dialog: {
    display: 'flex',
    width: '100%',
    maxWidth: '32rem',
    // Never taller than the screen: the middle scrolls, the total and the buttons stay.
    maxHeight: 'calc(100dvh - 2rem)',
    boxSizing: 'border-box',
    flexDirection: 'column',
    gap: '1rem',
    overflow: 'hidden',
    borderRadius: 'var(--radius-container)',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'var(--color-border)',
    backgroundColor: 'var(--color-background-surface)',
    padding: '1.25rem',
    boxShadow: '0 24px 60px -20px var(--color-shadow)',
    outline: 'none',
  },
  /** One size whatever is picked or however many methods the gym has: the rest scrolls. */
  dialogPaying: { height: '36rem' },
  /** The scrolling part; its padding keeps the selection rings from being cut. */
  body: {
    display: 'flex',
    flexGrow: 1,
    minHeight: 0,
    flexDirection: 'column',
    gap: '1rem',
    overflowY: 'auto',
    scrollbarWidth: 'thin',
    scrollbarColor: 'var(--color-border-emphasized) transparent',
    overscrollBehavior: 'contain',
    marginInline: '-0.25rem',
    padding: '0.25rem',
  },
  titleRow: {
    flexShrink: 0,
    display: 'flex',
    alignItems: 'baseline',
    justifyContent: 'space-between',
  },
  title: {
    margin: 0,
    fontFamily: 'var(--font-family-heading)',
    fontSize: '1.125rem',
    fontWeight: 800,
    letterSpacing: '-0.02em',
    color: 'var(--color-text-primary)',
  },
  titleTotal: {
    fontFamily: 'var(--font-family-code)',
    fontSize: '1.5rem',
    fontWeight: 700,
    fontVariantNumeric: 'tabular-nums',
    color: 'var(--color-text-primary)',
  },
  // Flex, not a fixed grid: a gym that offers a single method gets one full-width
  // button. Two to a row, so a Georgian label fits on its line.
  methodGrid: {
    display: 'flex',
    flexWrap: 'wrap',
    gap: '0.5rem',
  },
  methodBtn: {
    display: 'flex',
    flexGrow: 1,
    flexShrink: 1,
    flexBasis: 'calc((100% - 0.5rem) / 2)',
    minWidth: '5.5rem',
    flexDirection: 'column',
    alignItems: 'center',
    justifyContent: 'center',
    gap: '0.125rem',
    borderRadius: 'var(--radius-container)',
    borderWidth: '1px',
    borderStyle: 'solid',
    padding: '0.625rem',
    textAlign: 'center',
    transitionProperty: 'color, background-color, border-color, box-shadow',
    transitionDuration: '150ms',
    cursor: {
      default: 'pointer',
      ':disabled': 'not-allowed',
    },
    opacity: {
      default: 1,
      ':disabled': 0.4,
    },
  },
  // The ring rides `--color-text-accent` (olive in light, lime in dark) — the
  // raw accent ring was a lime hairline on the light modal, too faint to read
  // as "selected".
  methodBtnSelected: {
    borderColor: 'var(--color-text-accent)',
    backgroundColor: 'var(--color-accent-muted)',
    boxShadow: '0 0 0 1px var(--color-text-accent)',
  },
  methodBtnIdle: {
    borderColor: {
      default: 'var(--color-border)',
      ':hover': 'var(--color-border-emphasized)',
    },
    backgroundColor: {
      default: 'transparent',
      ':hover': 'var(--color-background-muted)',
    },
  },
  methodLabel: {
    fontSize: '0.875rem',
    fontWeight: 600,
    color: 'var(--color-text-primary)',
    overflowWrap: 'anywhere',
  },
  methodHint: {
    fontSize: '0.6875rem',
    lineHeight: 1.25,
    color: 'var(--color-text-secondary)',
    overflowWrap: 'anywhere',
  },
  chargedTo: {
    margin: 0,
    borderRadius: 'var(--radius-container)',
    backgroundColor: 'var(--color-accent-muted)',
    paddingInline: '0.75rem',
    paddingBlock: '0.5rem',
    fontSize: '0.875rem',
    color: 'var(--color-text-accent)',
  },
  cashSection: {
    display: 'flex',
    flexDirection: 'column',
    gap: '0.75rem',
    borderTopWidth: '1px',
    borderTopStyle: 'solid',
    borderTopColor: 'var(--color-border)',
    paddingTop: '0.75rem',
  },
  cashLabel: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: '0.5rem',
    fontSize: '0.875rem',
    fontWeight: 500,
    color: 'var(--color-text-primary)',
  },
  cashInput: {
    width: '8rem',
    borderRadius: 'var(--radius-element)',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: {
      default: 'var(--color-border)',
      ':focus': 'var(--color-accent)',
    },
    backgroundColor: 'var(--color-background-surface)',
    paddingInline: '0.5rem',
    paddingBlock: '0.25rem',
    textAlign: 'right',
    fontSize: '1rem',
    color: 'var(--color-text-primary)',
    outline: 'none',
    boxShadow: {
      default: 'none',
      ':focus': '0 0 0 4px color-mix(in srgb, var(--color-accent) 20%, transparent)',
    },
    '::placeholder': {
      color: 'var(--color-text-secondary)',
    },
  },
  quickRow: {
    display: 'flex',
    flexWrap: 'wrap',
    gap: '0.5rem',
  },
  quickBtn: {
    borderRadius: 'var(--radius-element)',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: {
      default: 'var(--color-border)',
      ':hover': 'var(--color-accent)',
    },
    backgroundColor: {
      default: 'transparent',
      ':hover': 'var(--color-accent-muted)',
    },
    paddingInline: '0.75rem',
    paddingBlock: '0.25rem',
    fontSize: '0.875rem',
    color: 'var(--color-text-primary)',
    cursor: 'pointer',
  },
  changeRow: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    fontSize: '1rem',
  },
  changeLabel: {
    fontWeight: 500,
    color: 'var(--color-text-secondary)',
  },
  changeValue: {
    fontFamily: 'var(--font-family-code)',
    fontWeight: 700,
    fontVariantNumeric: 'tabular-nums',
    color: 'var(--color-text-primary)',
  },
  changeValueShort: {
    color: 'var(--color-error)',
  },
  promoRow: {
    display: 'flex',
    flexDirection: 'column',
    gap: '0.375rem',
  },
  startRow: { display: 'flex', flexDirection: 'column', gap: '0.375rem' },
  heldNote: {
    margin: 0,
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: '0.5rem',
    fontSize: '0.8125rem',
    color: 'var(--color-text-secondary)',
  },
  startChoices: { display: 'flex', flexWrap: 'wrap', gap: '0.5rem' },
  startChoice: {
    flexGrow: 1,
    flexBasis: '8rem',
    minHeight: '2.75rem',
    borderRadius: 'var(--radius-element)',
    borderWidth: '1px',
    borderStyle: 'solid',
    paddingInline: '0.625rem',
    paddingBlock: '0.5rem',
    fontFamily: 'inherit',
    fontSize: '0.8125rem',
    fontWeight: 600,
    color: 'var(--color-text-primary)',
    cursor: 'pointer',
  },
  promoLabel: {
    fontSize: '0.75rem',
    fontWeight: 600,
    color: 'var(--color-text-secondary)',
  },
  promoInput: {
    height: '2.75rem',
    width: '100%',
    boxSizing: 'border-box',
    borderRadius: 'var(--radius-element)',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: {
      default: 'var(--color-border)',
      ':focus': 'var(--color-accent)',
    },
    backgroundColor: 'var(--color-background-surface)',
    paddingInline: '0.875rem',
    color: 'var(--color-text-primary)',
    fontFamily: 'var(--font-family-code)',
    fontSize: '0.9375rem',
    textTransform: 'uppercase',
  },
  errorCard: {
    flexShrink: 0,
    display: 'flex',
    alignItems: 'center',
    gap: '0.5rem',
    padding: '0.75rem',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'var(--color-error)',
    backgroundColor: 'var(--color-error-muted)',
  },
  errorIcon: {
    width: '1rem',
    height: '1rem',
    flexShrink: 0,
    color: 'var(--color-error)',
  },
  errorText: {
    fontSize: '0.875rem',
    color: 'var(--color-error)',
  },
  footer: {
    flexShrink: 0,
    display: 'flex',
    gap: '0.5rem',
    borderTopWidth: '1px',
    borderTopStyle: 'solid',
    borderTopColor: 'var(--color-border)',
    paddingTop: '1rem',
  },
  flex1: {
    flexGrow: 1,
    flexShrink: 1,
    flexBasis: '0%',
  },
  flex2: {
    flexGrow: 2,
    flexShrink: 1,
    flexBasis: '0%',
  },

  // PaymentSuccess.
  successRoot: {
    minHeight: 0,
    overflowY: 'auto',
    display: 'flex',
    flexDirection: 'column',
    gap: '1rem',
    textAlign: 'center',
  },
  successHead: {
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    gap: '0.25rem',
  },
  successDisc: {
    display: 'flex',
    height: '3rem',
    width: '3rem',
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 'var(--radius-full)',
    backgroundColor: 'var(--color-success-muted)',
    color: 'var(--color-text-accent)',
  },
  successDiscIcon: {
    width: '1.5rem',
    height: '1.5rem',
  },
  successTitle: {
    margin: 0,
    fontFamily: 'var(--font-family-heading)',
    fontSize: '1.125rem',
    fontWeight: 800,
    letterSpacing: '-0.02em',
    color: 'var(--color-text-primary)',
  },
  successSummary: {
    margin: 0,
    fontSize: '0.875rem',
    color: 'var(--color-text-secondary)',
  },
  successDl: {
    display: 'flex',
    flexDirection: 'column',
    gap: '0.5rem',
    margin: 0,
    borderRadius: 'var(--radius-container)',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'var(--color-border)',
    padding: '0.75rem',
    fontSize: '0.875rem',
  },
  successRow: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  successRowLg: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    fontSize: '1rem',
  },
  successDt: {
    margin: 0,
    color: 'var(--color-text-secondary)',
  },
  successDtStrong: {
    margin: 0,
    fontWeight: 500,
    color: 'var(--color-text-secondary)',
  },
  successDd: {
    margin: 0,
    fontFamily: 'var(--font-family-code)',
    fontVariantNumeric: 'tabular-nums',
    color: 'var(--color-text-primary)',
  },
  successDdSemibold: {
    margin: 0,
    fontFamily: 'var(--font-family-code)',
    fontWeight: 600,
    fontVariantNumeric: 'tabular-nums',
    color: 'var(--color-text-primary)',
  },
  successDdBold: {
    margin: 0,
    fontFamily: 'var(--font-family-code)',
    fontWeight: 700,
    fontVariantNumeric: 'tabular-nums',
    color: 'var(--color-text-primary)',
  },

  // ReceiptSender.
  receiptActions: { display: 'flex', gap: '0.5rem' },
  receipt: {
    display: 'flex',
    flexDirection: 'column',
    gap: '0.5rem',
    borderTopWidth: '1px',
    borderTopStyle: 'solid',
    borderTopColor: 'var(--color-border)',
    paddingTop: '0.75rem',
    textAlign: 'left',
  },
  receiptHeading: {
    fontSize: '0.875rem',
    fontWeight: 500,
    color: 'var(--color-text-primary)',
  },
  receiptRow: {
    display: 'flex',
    gap: '0.5rem',
  },
  receiptInput: {
    height: '2.75rem',
    flexGrow: 1,
    flexShrink: 1,
    flexBasis: '0%',
    borderRadius: 'var(--radius-element)',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: {
      default: 'var(--color-border)',
      ':focus': 'var(--color-accent)',
    },
    backgroundColor: 'var(--color-background-surface)',
    paddingInline: '0.875rem',
    paddingBlock: 0,
    fontSize: '0.875rem',
    color: 'var(--color-text-primary)',
    outline: 'none',
    boxShadow: {
      default: 'none',
      ':focus': '0 0 0 4px color-mix(in srgb, var(--color-accent) 20%, transparent)',
    },
    '::placeholder': {
      color: 'var(--color-text-secondary)',
    },
  },
  receiptSent: {
    margin: 0,
    fontSize: '0.75rem',
    color: 'var(--color-text-accent)',
  },
  receiptNote: {
    margin: 0,
    fontSize: '0.75rem',
    color: 'var(--color-text-secondary)',
  },
  receiptError: {
    margin: 0,
    fontSize: '0.75rem',
    color: 'var(--color-error)',
  },
});

/**
 * The POS payment modal (T7.3). Opens from the cart's "Charge" button and walks
 * the operator through settling the sale: pick cash / card / member account, and
 * for cash enter the amount handed over to see the change due live. "Member
 * account" is only selectable when a member is attached (a walk-in has no account
 * to charge). Completing the sale snapshots a {@link CompletedSale} for the
 * confirmation screen, and `onCompleted` lets the board reset the cart behind it.
 *
 * The tiles are the gym's own active payment methods, in its order (Settings →
 * Payment methods), each showing its name and second line. A method's KIND decides
 * how the modal behaves — a cash-kind method asks for the amount handed over, a
 * member-account-kind one needs an attached member — and the sale names the method
 * so the API records it and derives the payment's kind from it. A method switched
 * off while the modal sits open is dropped from the selection rather than left
 * selected and refused at the drawer.
 *
 * `receipt` is Settings → Receipts: which hand-overs the confirmation screen offers
 * once the sale is settled — the printed slip, the emailed copy, both, or neither.
 *
 * The confirmation screen offers to email the customer a receipt (T7.4) — the
 * snapshot is sent to `POST /orders/receipt`, which renders + delivers it. The
 * settlement itself is still recorded client-side; persisting an Order + Payment
 * row and the end-of-day reconciliation (T7.5) build on the same snapshot.
 */
export function PosPayment({
  member,
  plannedStart = null,
  methods,
  receipt,
  onClose,
  onCompleted,
}: {
  member: PosMemberRow | null;
  /** The start day already chosen for the membership (`YYYY-MM-DD`), offered first. */
  plannedStart?: string | null;
  /** The gym's active payment methods, in till order. */
  methods: GymPaymentMethod[];
  receipt: GymReceiptSettings;
  onClose: () => void;
  onCompleted: () => void;
}) {
  const t = useTranslations('admin.pos.payment');
  const heldText = useHeldText();
  const items = usePosCart((state) => state.items);
  const total = usePosCart(selectTotal);
  const subtotal = usePosCart(selectSubtotal);
  const discountTotal = usePosCart(selectDiscountTotal);
  const changeDue = usePosCart(selectChangeDue);
  const itemCount = usePosCart(selectItemCount);
  const gymCurrency = useGymCurrency();
  // Empty till → the gym's own configured currency, never a hardcoded one.
  const currency = usePosCart((state) => state.items[0]?.currency ?? gymCurrency);
  const method = usePosCart((state) => state.paymentMethod);
  const methodId = usePosCart((state) => state.paymentMethodId);
  const cashTendered = usePosCart((state) => state.cashTendered);
  const setPaymentMethod = usePosCart((state) => state.setPaymentMethod);
  const setCashTendered = usePosCart((state) => state.setCashTendered);
  const locationId = usePosCart((state) => state.locationId);
  /**
   * What the cash box literally shows. Kept separate from the store's parsed amount
   * so a half-typed value ("5", "53.", "53.5") survives the keystroke that produced
   * it; the store is updated in step and remains the source of truth for the totals.
   */
  const [cashText, setCashText] = useState('');

  const [completed, setCompleted] = useState<CompletedSale | null>(null);
  // Persisting the sale (T7.5) is the source of truth for the end-of-day
  // reconciliation, so completion blocks on it: `saving` while it is in flight,
  // an error string to surface (and let the operator retry) on failure.
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  /**
   * A discount code typed at the till. Only sent — the server re-resolves it and
   * recomputes the discount from catalogue prices, so the figure on this screen
   * is never what the customer is charged against.
   */
  const [promoCode, setPromoCode] = useState('');
  const locale = useLocale();
  const timeZone = useGymTimeZone();
  const planId = items.find((item) => item.planId)?.planId;
  const memberId = member?.id;
  /** What the member already holds: `undefined` while it is being looked up. */
  const [held, setHeld] = useState<SubscriptionRenewalPreview | undefined>(
    planId && memberId ? undefined : NOTHING_HELD,
  );
  const gymDay = (at: Date | string) =>
    new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date(at));
  const today = gymDay(new Date());
  const heldUntilDay = held?.heldUntil ? gymDay(held.heldUntil) : null;
  const startChoices = membershipStartChoices({
    samePlan: Boolean(held?.renewal),
    any: heldUntilDay !== null && heldUntilDay >= today,
  });
  /** The start the operator chose; the usual one until they do. */
  const startsLater = plannedStart !== null && plannedStart > today;
  const [pickedChoice, setPickedChoice] = useState<MembershipStartChoice | null>(
    startsLater ? 'DATE' : null,
  );
  const startChoice = pickedChoice ?? startChoices[0]!;
  /** The day picked by the operator; empty while the earliest possible one stands. */
  const [pickedStart, setPickedStart] = useState(startsLater ? plannedStart : '');
  const renewFromDay = held?.renewal ? gymDay(held.renewal.from) : null;
  // A plan still held cannot start before it ends, so its end is the earliest day.
  const earliestStart = renewFromDay && renewFromDay > today ? renewFromDay : today;
  const afterDay = heldUntilDay && heldUntilDay > today ? heldUntilDay : today;
  const startDate =
    startChoice === 'NOW'
      ? today
      : startChoice === 'AFTER'
        ? afterDay
        : pickedStart || earliestStart;
  // On the earliest day a held plan simply runs on; later it is a separate membership.
  const renewal = held?.renewal && startDate === earliestStart ? held.renewal : null;
  const latestStart = new Date(Date.parse(today) + MAX_START_DAYS_AHEAD * 86_400_000)
    .toISOString()
    .slice(0, 10);
  const startDateValid =
    startChoice !== 'DATE' || (startDate >= earliestStart && startDate <= latestStart);
  useEffect(() => {
    if (!planId || !memberId) return;
    let cancelled = false;
    void fetchPosRenewalAction(memberId, planId).then((result) => {
      if (cancelled) return;
      // Unknown is not "nothing": the API refuses a held plan sold without `renewFrom`.
      setHeld(result.ok ? result.data : NOTHING_HELD);
      if (!result.ok) setSaveError(result.error);
    });
    return () => {
      cancelled = true;
    };
  }, [memberId, planId]);
  const day = (iso: string) =>
    createDateTimeFormat(locale, { dateStyle: 'medium', timeZone }).format(new Date(iso));
  /** A calendar day, shown as itself whatever zone the till is in. */
  const dayLabel = (isoDay: string) =>
    createDateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'UTC' }).format(
      new Date(`${isoDay}T12:00:00Z`),
    );
  const dialogRef = useRef<HTMLDivElement>(null);

  // Move focus into the dialog on open so keyboard operators land inside it.
  useEffect(() => {
    dialogRef.current?.focus();
  }, []);

  /** A method's label and second line in this console's language. */
  const textOf = usePaymentMethodText();
  /** The method picked, while the gym still offers it. */
  const picked = methods.find((entry) => entry.id === methodId) ?? null;
  const methodOffered = method !== null && picked !== null;

  // A method the gym has since switched off must not stay selected — the sale would
  // only be refused by the API at the drawer. Dropping it puts the operator back on
  // the (unavoidable) choice between the methods that are still accepted.
  useEffect(() => {
    if (method !== null && picked === null) {
      setPaymentMethod(null);
    }
  }, [method, picked, setPaymentMethod]);

  // The cash box opens below the methods, so it is brought into view with its change line.
  const cashRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (method === 'cash') cashRef.current?.scrollIntoView?.({ block: 'nearest' });
  }, [method]);

  const cashShort = method === 'cash' && cashTendered < total;
  // A sale needs lines, not money: a cart that comes to 0.00 (a free item, a full
  // discount) is still recorded, with the method the operator picks.
  const canComplete =
    items.length > 0 &&
    held !== undefined &&
    (!planId || startDateValid) &&
    methodOffered &&
    !cashShort &&
    !(method === 'member_account' && member === null) &&
    !saving;

  const quickTenders = useMemo(() => {
    const suggestions = new Set<number>([total]);
    for (const step of QUICK_TENDER_STEPS) {
      suggestions.add(Math.ceil(total / step) * step);
    }
    // Nothing to hand over on a 0.00 sale, so no "0.00" shortcut either.
    return [...suggestions].filter((amount) => amount >= total && amount > 0).sort((a, b) => a - b);
  }, [total]);

  async function complete(): Promise<void> {
    if (method === null || !canComplete) {
      return;
    }
    const tendered = method === 'cash' ? cashTendered : total;
    const change = method === 'cash' ? changeDue : 0;
    const receipt: PosReceipt = {
      currency,
      items: items.map((item) => ({
        name: item.name,
        quantity: item.qty,
        unitPrice: item.unitPrice,
        amount: lineTotal(item),
        // Preserve the selected stock position through to the order ledger.
        productId: item.planId || item.serviceId || item.packId ? null : item.productId,
        variantIndex: item.variantIndex ?? null,
        serviceId: item.serviceId ?? null,
      })),
      subtotal,
      discountTotal,
      total,
      paymentMethod: method,
      // A name the gym gave the method goes on the emailed receipt as written. An
      // unrenamed built-in sends none, so the receipt labels it in its own
      // language (the gym's), like every receipt before named methods.
      ...(picked?.name ? { paymentMethodLabel: picked.name } : {}),
      cashTendered: tendered,
      changeDue: change,
      memberName: member?.name ?? null,
    };

    // At most one membership can be in the cart (the store enforces it), so the sale
    // carries at most one plan for the API to enrol the member on.
    if (planId && !member) {
      setSaveError('A membership must be sold to a member. Attach one before completing.');
      return;
    }

    const packId = items.find((item) => item.packId)?.packId;
    if (packId && !member) {
      setSaveError(t('packNeedsMember'));
      return;
    }

    setSaving(true);
    setSaveError(null);
    const result = await recordPosSaleAction({
      memberId: member?.id ?? null,
      receipt,
      ...(planId ? { planId } : {}),
      ...(renewal
        ? { renewFrom: renewal.from }
        : planId && startChoice !== 'NOW'
          ? { startDate }
          : {}),
      ...(packId ? { packId } : {}),
      ...(locationId ? { locationId } : {}),
      ...(promoCode.trim() ? { promoCode: promoCode.trim() } : {}),
      // A stored method is named so the API records it (and derives the kind from
      // it); a virtual built-in has no row yet, so the kind alone is sent, as before.
      ...(picked && !picked.virtual ? { gymPaymentMethodId: picked.id } : {}),
    });
    setSaving(false);
    if (!result.ok) {
      setSaveError(result.error);
      return;
    }

    setCompleted({
      method,
      methodLabel: picked ? textOf(picked).label : method,
      total,
      tendered,
      change,
      currency,
      itemCount,
      memberName: member?.name ?? null,
      memberEmail: member?.email ?? null,
      receipt,
    });
    // The sale is on the books, so the till empties now rather than on "New sale":
    // closing the confirmation any other way must not leave a paid cart to charge again.
    onCompleted();
  }

  return (
    <div {...stylex.props(styles.overlay)} onClick={onClose}>
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label={t('title')}
        tabIndex={-1}
        onClick={(event) => event.stopPropagation()}
        {...stylex.props(styles.dialog, completed === null && styles.dialogPaying)}
      >
        {completed ? (
          <PaymentSuccess sale={completed} receipt={receipt} onFinish={onClose} />
        ) : (
          <>
            <div {...stylex.props(styles.titleRow)}>
              <h2 {...stylex.props(styles.title)}>{t('title')}</h2>
              <span {...stylex.props(styles.titleTotal)}>{formatPrice(total, currency)}</span>
            </div>

            <div {...stylex.props(styles.body)}>
              {planId && member && held ? (
                <div {...stylex.props(styles.startRow)}>
                  <span id="pos-start-label" {...stylex.props(styles.promoLabel)}>
                    {t('startWhen')}
                  </span>
                  <div
                    role="radiogroup"
                    aria-labelledby="pos-start-label"
                    {...stylex.props(styles.startChoices)}
                  >
                    {startChoices.map((choice) => (
                      <button
                        key={choice}
                        type="button"
                        role="radio"
                        aria-checked={choice === startChoice}
                        onClick={() => setPickedChoice(choice)}
                        {...stylex.props(
                          styles.startChoice,
                          choice === startChoice ? styles.methodBtnSelected : styles.methodBtnIdle,
                        )}
                      >
                        {t(`startChoice.${choice}`)}
                      </button>
                    ))}
                  </div>
                  {startChoice === 'DATE' ? (
                    <input
                      id="pos-start-date"
                      type="date"
                      aria-label={t('startDate')}
                      min={earliestStart}
                      max={latestStart}
                      value={startDate}
                      onChange={(event) => setPickedStart(event.target.value)}
                      {...stylex.props(styles.promoInput)}
                    />
                  ) : null}
                  {!held.renewal && heldUntilDay && heldUntilDay > today ? (
                    <p {...stylex.props(styles.heldNote)}>
                      {t('heldUntil', {
                        count: held.heldCount ?? 1,
                        held: heldText(held),
                        date: day(held.heldUntil!),
                      })}
                    </p>
                  ) : null}
                  {!startDateValid ? (
                    <p role="alert" {...stylex.props(styles.heldNote)}>
                      {t('startDateInvalid')}
                    </p>
                  ) : renewal || startDate !== today ? (
                    <p role="status" {...stylex.props(styles.chargedTo)}>
                      {renewal
                        ? t('renewal', {
                            count: held.heldCount ?? 1,
                            held: heldText(held),
                            from: day(renewal.from),
                            until: day(renewal.until),
                          })
                        : t('startsOn', { date: dayLabel(startDate) })}
                    </p>
                  ) : null}
                </div>
              ) : null}

              <div {...stylex.props(styles.methodGrid)}>
                {methods.map((entry) => {
                  // A member-account method needs an account to charge, whatever the
                  // gym named it.
                  const disabled = entry.kind === 'member_account' && member === null;
                  const selected = methodId === entry.id;
                  const text = textOf(entry);
                  return (
                    <button
                      key={entry.id}
                      type="button"
                      disabled={disabled}
                      aria-pressed={selected}
                      onClick={() => setPaymentMethod(entry.kind, entry.id)}
                      {...stylex.props(
                        styles.methodBtn,
                        selected ? styles.methodBtnSelected : styles.methodBtnIdle,
                      )}
                    >
                      <span {...stylex.props(styles.methodLabel)}>{text.label}</span>
                      {text.hint ? (
                        <span {...stylex.props(styles.methodHint)}>{text.hint}</span>
                      ) : null}
                    </button>
                  );
                })}
              </div>

              {method === 'member_account' && member !== null ? (
                <p {...stylex.props(styles.chargedTo)}>{t('chargedTo', { name: member.name })}</p>
              ) : null}

              {method === 'cash' ? (
                <div ref={cashRef} {...stylex.props(styles.cashSection)}>
                  <label {...stylex.props(styles.cashLabel)}>
                    <span>{t('cashReceived')}</span>
                    <input
                      type="number"
                      min={0}
                      step="0.01"
                      autoFocus
                      // Bound to the raw text, not to a re-formatted store value: rendering
                      // `toFixed(2)` back into the box on every keystroke rewrote what the
                      // operator was typing (and made a backspace impossible, since "50.0"
                      // re-parsed straight back to "50.00"). The store still holds the
                      // parsed minor-unit amount that the totals derive from.
                      value={cashText}
                      onChange={(event) => {
                        setCashText(event.target.value);
                        setCashTendered(inputToMinor(event.target.value) ?? 0);
                      }}
                      placeholder="0.00"
                      aria-label={t('cashReceived')}
                      {...stylex.props(styles.cashInput)}
                    />
                  </label>

                  <div {...stylex.props(styles.quickRow)}>
                    {quickTenders.map((amount) => (
                      <button
                        key={amount}
                        type="button"
                        onClick={() => {
                          // A quick tender sets both, so the box shows what it charged.
                          setCashTendered(amount);
                          setCashText(minorToInput(amount));
                        }}
                        {...stylex.props(styles.quickBtn)}
                      >
                        {amount === total ? t('exact') : formatPrice(amount, currency)}
                      </button>
                    ))}
                  </div>

                  <div {...stylex.props(styles.changeRow)}>
                    <span {...stylex.props(styles.changeLabel)}>
                      {cashShort ? t('stillOwed') : t('changeDue')}
                    </span>
                    <span
                      {...stylex.props(styles.changeValue, cashShort && styles.changeValueShort)}
                    >
                      {formatPrice(cashShort ? total - cashTendered : changeDue, currency)}
                    </span>
                  </div>
                </div>
              ) : null}

              <div {...stylex.props(styles.promoRow)}>
                <label htmlFor="pos-promo" {...stylex.props(styles.promoLabel)}>
                  {t('promoLabel')}
                </label>
                <input
                  id="pos-promo"
                  type="text"
                  autoComplete="off"
                  spellCheck={false}
                  maxLength={64}
                  value={promoCode}
                  disabled={saving}
                  placeholder={t('promoPlaceholder')}
                  onChange={(event) => setPromoCode(event.target.value)}
                  {...stylex.props(styles.promoInput)}
                />
              </div>
            </div>

            {saveError !== null ? (
              <Card padding="none" role="alert" xstyle={styles.errorCard}>
                <Icon name="info" {...stylex.props(styles.errorIcon)} />
                <span {...stylex.props(styles.errorText)}>
                  {t('recordError', { error: saveError })}
                </span>
              </Card>
            ) : null}

            <div {...stylex.props(styles.footer)}>
              <Button
                variant="secondary"
                size="card"
                onClick={onClose}
                xstyle={styles.flex1}
                label={t('cancel')}
              />
              <Button
                variant="primary"
                size="card"
                onClick={() => void complete()}
                disabled={!canComplete}
                loading={saving}
                xstyle={styles.flex2}
                label={saving ? t('recording') : t('complete')}
              />
            </div>
          </>
        )}
      </div>
    </div>
  );
}

/**
 * The post-completion confirmation: what was settled, plus change owed for cash, and
 * whichever receipt hand-overs the gym offers.
 *
 * Both are opt-in per gym (Settings → Receipts) — a desk that hands over nothing shows
 * neither, which is why "Print receipt" is not simply always there: printed slips are
 * off by default, and the button contradicted that setting for as long as it ignored it.
 */
function PaymentSuccess({
  sale,
  receipt,
  onFinish,
}: {
  sale: CompletedSale;
  receipt: GymReceiptSettings;
  onFinish: () => void;
}) {
  const t = useTranslations('admin.pos.payment');
  const timeZone = useGymTimeZone();
  const methodLabel = sale.methodLabel;
  const summary = sale.memberName
    ? t('success.summaryMember', {
        count: sale.itemCount,
        method: methodLabel,
        member: sale.memberName,
      })
    : t('success.summary', { count: sale.itemCount, method: methodLabel });

  return (
    <div {...stylex.props(styles.successRoot)}>
      <div {...stylex.props(styles.successHead)}>
        <div {...stylex.props(styles.successDisc)}>
          <Icon name="check" {...stylex.props(styles.successDiscIcon)} sw={2.5} />
        </div>
        <h2 {...stylex.props(styles.successTitle)}>{t('success.title')}</h2>
        <p {...stylex.props(styles.successSummary)}>{summary}</p>
      </div>

      <dl {...stylex.props(styles.successDl)}>
        <div {...stylex.props(styles.successRow)}>
          <dt {...stylex.props(styles.successDt)}>{t('success.totalPaid')}</dt>
          <dd {...stylex.props(styles.successDdSemibold)}>
            {formatPrice(sale.total, sale.currency)}
          </dd>
        </div>
        {sale.method === 'cash' ? (
          <>
            <div {...stylex.props(styles.successRow)}>
              <dt {...stylex.props(styles.successDt)}>{t('success.cashReceived')}</dt>
              <dd {...stylex.props(styles.successDd)}>
                {formatPrice(sale.tendered, sale.currency)}
              </dd>
            </div>
            <div {...stylex.props(styles.successRowLg)}>
              <dt {...stylex.props(styles.successDtStrong)}>{t('success.changeDue')}</dt>
              <dd {...stylex.props(styles.successDdBold)}>
                {formatPrice(sale.change, sale.currency)}
              </dd>
            </div>
          </>
        ) : null}
      </dl>

      {receipt.printEnabled ? (
        <div {...stylex.props(styles.receiptActions)}>
          <Button
            variant="secondary"
            size="inline"
            onClick={() => printReceipt(sale, 'Receipt', timeZone)}
            icon={<Icon name="download" {...stylex.props(styles.kitGlyph)} />}
            label={t('success.print')}
          />
        </div>
      ) : null}

      {receipt.emailEnabled ? <ReceiptSender sale={sale} /> : null}

      <Button variant="primary" size="card" onClick={onFinish} label={t('success.newSale')} />
    </div>
  );
}

/** What the receipt send is currently doing — drives the inline status copy. */
type SendStatus =
  | { kind: 'idle' }
  | { kind: 'sending' }
  | { kind: 'sent' }
  | { kind: 'unconfigured' }
  | { kind: 'error'; message: string };

/**
 * The "Email receipt" control on the success screen: an address field (pre-filled
 * with the attached member's email) and a send button. Delegates to
 * {@link emailReceiptAction}; a `delivered:false` (email unconfigured server-side)
 * is reported as a soft note rather than an error, since the sale still completed.
 */
function ReceiptSender({ sale }: { sale: CompletedSale }) {
  const t = useTranslations('admin.pos.payment.receipt');
  const [email, setEmail] = useState(sale.memberEmail ?? '');
  const [status, setStatus] = useState<SendStatus>({ kind: 'idle' });

  const trimmed = email.trim();
  const canSend = trimmed !== '' && status.kind !== 'sending';

  async function send(): Promise<void> {
    if (!canSend) {
      return;
    }
    setStatus({ kind: 'sending' });
    const result = await emailReceiptAction({ email: trimmed, receipt: sale.receipt });
    if (!result.ok) {
      setStatus({ kind: 'error', message: result.error });
      return;
    }
    setStatus(result.data.delivered ? { kind: 'sent' } : { kind: 'unconfigured' });
  }

  return (
    <div {...stylex.props(styles.receipt)}>
      <span {...stylex.props(styles.receiptHeading)}>{t('heading')}</span>
      <div {...stylex.props(styles.receiptRow)}>
        <input
          type="email"
          value={email}
          onChange={(event) => {
            setEmail(event.target.value);
            if (status.kind !== 'idle' && status.kind !== 'sending') {
              setStatus({ kind: 'idle' });
            }
          }}
          placeholder={t('placeholder')}
          aria-label={t('label')}
          {...stylex.props(styles.receiptInput)}
        />
        <Button
          variant="secondary"
          size="card"
          onClick={() => void send()}
          disabled={!canSend}
          label={status.kind === 'sending' ? t('sending') : t('send')}
        />
      </div>
      {status.kind === 'sent' ? (
        <p {...stylex.props(styles.receiptSent)}>{t('sent', { email: trimmed })}</p>
      ) : null}
      {status.kind === 'unconfigured' ? (
        <p {...stylex.props(styles.receiptNote)}>{t('unconfigured')}</p>
      ) : null}
      {status.kind === 'error' ? (
        <p {...stylex.props(styles.receiptError)}>{status.message}</p>
      ) : null}
    </div>
  );
}

/**
 * Print the receipt for a completed sale.
 *
 * Rendered into a fresh window rather than the current document: the POS is a
 * full-height flex app inside a modal, and hiding all of that behind a print
 * stylesheet is far more fragile than handing the browser a small standalone
 * document. The window is closed once the print dialog is dismissed.
 *
 * Deliberately plain HTML with inline styles — a receipt is 58mm of monospace text,
 * and it must not depend on the app's stylesheet having loaded into the new window.
 */
function printReceipt(sale: CompletedSale, gymLabel: string, timeZone: string): void {
  const money = (minor: number): string => formatPrice(minor, sale.currency);
  const lines = sale.receipt.items
    .map(
      (line) =>
        `<tr><td>${escapeHtml(line.name)}${line.quantity > 1 ? ` ×${line.quantity}` : ''}</td>` +
        `<td class="r">${money(line.amount)}</td></tr>`,
    )
    .join('');

  const rows: string[] = [
    `<tr><td>Subtotal</td><td class="r">${money(sale.receipt.subtotal)}</td></tr>`,
  ];
  if (sale.receipt.discountTotal > 0) {
    rows.push(
      `<tr><td>Discounts</td><td class="r">−${money(sale.receipt.discountTotal)}</td></tr>`,
    );
  }
  rows.push(`<tr class="tot"><td>Total</td><td class="r">${money(sale.total)}</td></tr>`);
  if (sale.method === 'cash') {
    rows.push(`<tr><td>Cash received</td><td class="r">${money(sale.tendered)}</td></tr>`);
    rows.push(`<tr><td>Change</td><td class="r">${money(sale.change)}</td></tr>`);
  }

  const win = window.open('', '_blank', 'width=380,height=640');
  if (!win) {
    // Pop-up blocked — nothing else this function can do; the operator can still
    // email the receipt, so this stays silent rather than throwing.
    return;
  }
  win.document.write(`<!doctype html><html><head><title>Receipt</title><style>
    body { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px;
           color: #000; margin: 0; padding: 16px; }
    h1 { font-size: 14px; margin: 0 0 2px; }
    .muted { color: #555; }
    table { width: 100%; border-collapse: collapse; margin-top: 10px; }
    td { padding: 2px 0; vertical-align: top; }
    .r { text-align: right; white-space: nowrap; }
    .sep td { border-top: 1px dashed #999; padding-top: 6px; }
    .tot td { border-top: 1px solid #000; font-weight: 700; padding-top: 6px; }
  </style></head><body>
    <h1>${escapeHtml(gymLabel)}</h1>
    <div class="muted">${escapeHtml(
      createDateTimeFormat(defaultLocale, {
        timeZone,
        day: '2-digit',
        month: '2-digit',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      }).format(new Date()),
    )}</div>
    ${sale.memberName ? `<div class="muted">Member: ${escapeHtml(sale.memberName)}</div>` : ''}
    <table>${lines}<tr class="sep"><td colspan="2"></td></tr>${rows.join('')}</table>
  </body></html>`);
  win.document.close();
  win.focus();
  win.print();
  win.close();
}

/** Escape text destined for the print document — receipt values are user-supplied. */
function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
