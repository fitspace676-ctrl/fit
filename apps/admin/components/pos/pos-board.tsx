'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Card } from '@fit/ui-kit';
import * as stylex from '@stylexjs/stylex';
import type { GymPaymentMethod, GymReceiptSettings } from '@fit/types';
import { usePosCart } from '@/stores/pos-cart-store';
import { useActiveLocation } from '@/components/active-location';
import type { MemberIntakeConfig } from '@/lib/member-intake';
import {
  fetchPosLocationsAction,
  type PosLocationRow,
  type PosMemberRow,
  type PosMembershipRow,
  type PosProductRow,
  type PosPackRow,
  type PosServiceRow,
} from '@/app/(dashboard)/pos/actions';
import { MemberLookup } from './member-lookup';
import { PosCart } from './pos-cart';
import { PosPayment } from './pos-payment';
import { ProductGrid } from './product-grid';

const styles = stylex.create({
  grid: {
    display: 'grid',
    minHeight: 0,
    flexGrow: 1,
    flexShrink: 1,
    flexBasis: '0%',
    gap: '1rem',
    gridTemplateColumns: {
      default: '1fr',
      '@media (min-width: 1024px)': 'minmax(0, 3fr) minmax(0, 2fr)',
    },
  },
  productPane: {
    minHeight: 0,
    padding: '1rem',
  },
  cartPane: {
    display: 'flex',
    minHeight: 0,
    flexDirection: 'column',
    gap: '0.75rem',
    padding: '1rem',
  },
  branchLabel: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: '0.5rem',
    fontSize: '0.75rem',
    fontWeight: 600,
    color: 'var(--color-text-secondary)',
  },
  branchSelect: {
    height: '2.25rem',
    minWidth: '10rem',
    borderRadius: 'var(--radius-element)',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: { default: 'var(--color-border)', ':focus': 'var(--color-accent)' },
    backgroundColor: 'var(--color-background-surface)',
    paddingInline: '0.5rem',
    fontFamily: 'inherit',
    fontSize: '0.875rem',
    fontWeight: 500,
    color: 'var(--color-text-primary)',
    outlineStyle: 'none',
  },
  cartArea: {
    minHeight: 0,
    flexGrow: 1,
    flexShrink: 1,
    flexBasis: '0%',
  },
});

/**
 * The POS board — the tablet-optimised two-column workspace wiring the grid, the
 * member lookup, and the cart to the shared in-memory store. Left column: product
 * search + grid. Right column: member lookup above the live cart.
 *
 * The attached member is held here as a full row (for display) and mirrored into
 * the store as just its `memberId` (the sale's source of truth). Keyboard shortcuts
 * are owned here so the focus targets (the two search boxes) and the clear action
 * stay in one place: `F1` focuses product search, `F2` the member lookup, `Esc`
 * clears the whole sale.
 *
 * `intakeConfig` is threaded straight through to the lookup's add-member drawer — the
 * gym's Settings → Membership config (which fields to ask for, and the window a start
 * date may fall in), so registering at the till asks for exactly what registering from
 * the roster asks for. `null` for staff who cannot create members.
 *
 * `paymentMethods` is the gym's active payment methods in till order (Settings →
 * Payment methods), threaded to the payment modal as its tiles; `receipt` is its Settings →
 * Receipts config, deciding which hand-overs the confirmation screen then offers.
 */
export function PosBoard({
  intakeConfig,
  paymentMethods,
  receipt,
  initialMember,
  initialMembership = null,
  initialStart = null,
}: {
  intakeConfig: MemberIntakeConfig | null;
  paymentMethods: GymPaymentMethod[];
  receipt: GymReceiptSettings;
  /** Attached on arrival when the till was opened from this member's page. */
  initialMember: PosMemberRow | null;
  /** The plan to put in the cart for that member, when they were just added with one. */
  initialMembership?: PosMembershipRow | null;
  /** The start day chosen with that plan (`YYYY-MM-DD`). */
  initialStart?: string | null;
}) {
  const addItem = usePosCart((state) => state.addItem);
  const setMember = usePosCart((state) => state.setMember);
  const clear = usePosCart((state) => state.clear);

  const setLocation = usePosCart((state) => state.setLocation);
  const locationId = usePosCart((state) => state.locationId);
  const tPos = useTranslations('admin.pos');
  const [locations, setLocations] = useState<PosLocationRow[]>([]);
  // The console's active branch — a *filter*, and this control is a write target,
  // so it only ever seeds the default below. See the effect for why that matters.
  const { locationId: activeLocationId } = useActiveLocation();

  const [selectedMember, setSelectedMember] = useState<PosMemberRow | null>(null);
  const [isPaying, setIsPaying] = useState(false);
  /** The start day the add-member form asked for; it belongs to that one sale. */
  const [plannedStart, setPlannedStart] = useState<string | null>(null);
  /** Goes up with every completed sale, so what was typed for the last one is dropped. */
  const [saleNo, setSaleNo] = useState(0);
  const productSearchRef = useRef<HTMLInputElement>(null);
  const memberSearchRef = useRef<HTMLInputElement>(null);

  // Load the gym's branches once and pick a sensible default, so a single-site gym
  // never has to touch the selector and a multi-site one always attributes the sale.
  //
  // "Sensible" is the branch the console is scoped to when there is one: someone
  // who has switched the whole console to Riverside is standing at Riverside, and
  // defaulting the till to whichever branch happens to sort first is how a sale
  // ends up booked against the wrong one. In "All locations" mode there is no such
  // hint, so the first branch remains the default.
  //
  // SEED, NOT SYNC — this is the whole reason the POS control survived the
  // switcher rewrite. The branch is a property of the till, not of the view: a
  // cashier may legitimately be looking at every branch's numbers while ringing up
  // at one. So the default is written exactly once, only while the cart still has
  // no branch, and changing the top-bar switcher afterwards must never move a
  // choice the cashier has already made. Reading the store imperatively (rather
  // than depending on `locationId`) keeps this effect from re-running and
  // re-seeding when the cashier picks a different branch by hand.
  useEffect(() => {
    let cancelled = false;
    void fetchPosLocationsAction().then((result) => {
      if (cancelled || !result.ok) return;
      setLocations(result.data);
      if (result.data.length === 0 || usePosCart.getState().locationId !== undefined) return;
      const active = activeLocationId
        ? result.data.find((location) => location.id === activeLocationId)
        : undefined;
      setLocation((active ?? result.data[0]!).id);
    });
    return () => {
      cancelled = true;
    };
  }, [setLocation, activeLocationId]);

  const onAdd = useCallback(
    (product: PosProductRow) => {
      addItem({
        productId: product.id,
        variantIndex: product.variantIndex,
        sku: product.sku,
        name: product.name,
        unitPrice: product.priceAmount,
        currency: product.currency,
      });
    },
    [addItem],
  );

  /**
   * A membership line is keyed by its plan id and carries `planId`, which is what
   * tells the sale to enrol the attached member on that plan.
   */
  const onAddMembership = useCallback(
    (membership: PosMembershipRow) => {
      addItem({
        productId: membership.id,
        planId: membership.id,
        name: membership.name,
        unitPrice: membership.priceAmount,
        currency: membership.currency,
      });
    },
    [addItem],
  );

  /** A service line is keyed by the service id and carries `serviceId` for the order item. */
  const onAddService = useCallback(
    (service: PosServiceRow) => {
      addItem({
        productId: service.id,
        serviceId: service.id,
        name: service.name,
        unitPrice: service.priceAmount,
        currency: service.currency,
      });
    },
    [addItem],
  );

  /** A pack line is keyed by its plan id; the sale gives the pack to the attached member. */
  const onAddPack = useCallback(
    (pack: PosPackRow) => {
      addItem({
        productId: pack.id,
        packId: pack.id,
        name: pack.name,
        unitPrice: pack.priceAmount,
        currency: pack.currency,
      });
    },
    [addItem],
  );

  const onSelectMember = useCallback(
    (member: PosMemberRow | null) => {
      setSelectedMember(member);
      setMember(member?.id);
      setPlannedStart(null);
    },
    [setMember],
  );

  useEffect(() => {
    if (!initialMember) return;
    if (initialMembership) {
      // An unfinished cart must not be charged to the member just added.
      clear();
      onAddMembership(initialMembership);
    }
    onSelectMember(initialMember);
    if (initialMembership) setPlannedStart(initialStart);
    // Consumed: the next sale on this till must not start with the same member.
    window.history.replaceState(null, '', window.location.pathname);
  }, [initialMember, initialMembership, initialStart, clear, onAddMembership, onSelectMember]);

  const resetSale = useCallback(() => {
    clear();
    setSelectedMember(null);
    setPlannedStart(null);
  }, [clear]);

  /** A sale was recorded: empty the till, leaving the confirmation on screen. */
  const onSaleCompleted = useCallback(() => {
    resetSale();
    setSaleNo((count) => count + 1);
  }, [resetSale]);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent): void {
      if (event.key === 'F1') {
        event.preventDefault();
        productSearchRef.current?.focus();
      } else if (event.key === 'F2') {
        event.preventDefault();
        memberSearchRef.current?.focus();
      } else if (event.key === 'Escape') {
        // While the payment modal is open, Esc dismisses it; otherwise it clears
        // the whole sale (so an operator never wipes a cart they meant to charge).
        if (isPaying) {
          setIsPaying(false);
        } else {
          resetSale();
        }
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [resetSale, isPaying]);

  return (
    <div {...stylex.props(styles.grid)}>
      <Card padding="none" xstyle={styles.productPane}>
        <ProductGrid
          searchRef={productSearchRef}
          saleNo={saleNo}
          initialCatalogue={initialMember && !initialMembership ? 'services' : 'memberships'}
          onAdd={onAdd}
          onAddMembership={onAddMembership}
          onAddService={onAddService}
          onAddPack={onAddPack}
          onSelectMember={onSelectMember}
          selectedMemberId={selectedMember?.id ?? null}
        />
      </Card>
      <Card padding="none" xstyle={styles.cartPane}>
        {locations.length > 0 ? (
          <label {...stylex.props(styles.branchLabel)}>
            <span>{tPos('sellingAt')}</span>
            <select
              value={locationId ?? ''}
              onChange={(event) => setLocation(event.target.value || undefined)}
              {...stylex.props(styles.branchSelect)}
            >
              {locations.map((location) => (
                <option key={location.id} value={location.id}>
                  {location.name}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        <MemberLookup
          key={saleNo}
          searchRef={memberSearchRef}
          selectedMember={selectedMember}
          config={intakeConfig}
          onSelect={onSelectMember}
        />
        <div {...stylex.props(styles.cartArea)}>
          <PosCart onCharge={() => setIsPaying(true)} />
        </div>
      </Card>

      {isPaying ? (
        <PosPayment
          member={selectedMember}
          plannedStart={plannedStart}
          methods={paymentMethods}
          receipt={receipt}
          onClose={() => setIsPaying(false)}
          onCompleted={onSaleCompleted}
        />
      ) : null}
    </div>
  );
}
