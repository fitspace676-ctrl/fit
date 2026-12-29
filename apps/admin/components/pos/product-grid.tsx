'use client';

import { useEffect, useMemo, useRef, useState, useTransition, type RefObject } from 'react';
import { usePosCart, cartItemKey } from '@/stores/pos-cart-store';
import { useTranslations } from 'next-intl';
import * as stylex from '@stylexjs/stylex';
import { formatPrice } from '@/app/(dashboard)/shop/format-price';
import { UNCATEGORISED_FILTER, type MemberStanding } from '@fit/types';
import {
  fetchPosCategoriesAction,
  fetchPosMembersAction,
  fetchPosMembershipsAction,
  fetchPosPacksAction,
  fetchPosServicesAction,
  searchPosProductsAction,
  type PosCategoryRow,
  type PosMemberRow,
  type PosMembershipRow,
  type PosProductRow,
  type PosPackRow,
  type PosServiceRow,
} from '@/app/(dashboard)/pos/actions';
import { Badge, Card, type BadgeTone } from '@fit/ui-kit';
import { Icon } from '@/components/ui';
import { ListPager } from '@/components/list-pager';
import { useHeldText } from '@/lib/held-memberships';

/** Debounce (ms) before a keystroke fires a new product search. */
const SEARCH_DEBOUNCE_MS = 200;

const styles = stylex.create({
  root: {
    display: 'flex',
    height: '100%',
    flexDirection: 'column',
    gap: '1rem',
  },
  searchWrap: {
    position: 'relative',
  },
  srOnly: {
    position: 'absolute',
    width: '1px',
    height: '1px',
    padding: 0,
    margin: '-1px',
    overflow: 'hidden',
    clip: 'rect(0, 0, 0, 0)',
    whiteSpace: 'nowrap',
    borderWidth: 0,
  },
  searchInput: {
    height: '3rem',
    width: '100%',
    borderRadius: 'var(--radius-element)',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: {
      default: 'var(--color-border)',
      ':focus': 'var(--color-accent)',
    },
    backgroundColor: 'var(--color-background-surface)',
    paddingInline: '1rem',
    paddingBlock: 0,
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
  errorCard: {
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
  scrollArea: {
    minHeight: 0,
    flexGrow: 1,
    flexShrink: 1,
    flexBasis: '0%',
    overflowY: 'auto',
  },
  // The delay keeps a quick load (every cart change reloads the stock) from flickering.
  loading: {
    opacity: 0.5,
    transitionProperty: 'opacity',
    transitionDuration: '150ms',
    transitionDelay: '200ms',
  },
  empty: {
    margin: 0,
    paddingInline: '0.25rem',
    paddingBlock: '2rem',
    textAlign: 'center',
    fontSize: '0.875rem',
    color: 'var(--color-text-secondary)',
  },
  grid: {
    display: 'grid',
    listStyle: 'none',
    margin: 0,
    padding: 0,
    gap: '0.75rem',
    gridTemplateColumns: {
      default: 'repeat(2, minmax(0, 1fr))',
      '@media (min-width: 640px)': 'repeat(3, minmax(0, 1fr))',
      '@media (min-width: 1024px)': 'repeat(4, minmax(0, 1fr))',
    },
  },
  tile: {
    display: 'flex',
    height: '100%',
    width: '100%',
    flexDirection: 'column',
    gap: '0.5rem',
    borderRadius: 'var(--radius-container)',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: {
      default: 'var(--color-border)',
      ':hover': 'var(--color-accent)',
      ':focus': 'var(--color-accent)',
    },
    backgroundColor: 'var(--color-background-surface)',
    padding: '0.75rem',
    textAlign: 'left',
    cursor: 'pointer',
    transitionProperty: 'color, background-color, border-color, box-shadow',
    transitionDuration: '150ms',
    outline: 'none',
    boxShadow: {
      default: 'none',
      ':focus': '0 0 0 4px color-mix(in srgb, var(--color-accent) 20%, transparent)',
    },
  },
  tileMedia: {
    aspectRatio: '1 / 1',
    width: '100%',
    overflow: 'hidden',
    borderRadius: 'var(--radius-element)',
    backgroundColor: 'var(--color-background-muted)',
  },
  tileImg: {
    height: '100%',
    width: '100%',
    objectFit: 'cover',
  },
  tileInitial: {
    display: 'flex',
    height: '100%',
    width: '100%',
    alignItems: 'center',
    justifyContent: 'center',
    fontSize: '1.5rem',
    color: 'var(--color-text-disabled)',
  },
  tileName: {
    display: '-webkit-box',
    WebkitLineClamp: 2,
    WebkitBoxOrient: 'vertical',
    overflow: 'hidden',
    fontSize: '0.875rem',
    fontWeight: 500,
    color: 'var(--color-text-primary)',
  },
  tilePrice: {
    marginTop: 'auto',
    fontFamily: 'var(--font-family-code)',
    fontSize: '0.875rem',
    fontWeight: 600,
    color: 'var(--color-text-accent)',
  },
  tabs: { display: 'flex', gap: '0.5rem' },
  // The shelves scroll sideways rather than wrapping: a gym with a dozen of them
  // would otherwise push the tiles themselves off a tablet screen.
  shelves: {
    display: 'flex',
    gap: '0.5rem',
    overflowX: 'auto',
    paddingBottom: '0.125rem',
    scrollbarWidth: 'thin',
  },
  shelf: {
    flexShrink: 0,
    height: '2rem',
    paddingInline: '0.75rem',
    borderRadius: 'var(--radius-pill, 999px)',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: {
      default: 'var(--color-border)',
      ':hover': 'var(--color-accent)',
    },
    backgroundColor: 'transparent',
    fontFamily: 'inherit',
    fontSize: '0.8125rem',
    fontWeight: 600,
    whiteSpace: 'nowrap',
    color: 'var(--color-text-secondary)',
    cursor: 'pointer',
  },
  // The active chip: in light mode the pale accent wash reads as "barely a
  // button", so it wears the solid brand lime with its on-accent ink — the
  // pill every active tab in the console now wears; dark keeps its wash.
  shelfActive: {
    borderColor: 'light-dark(transparent, var(--color-accent))',
    backgroundColor:
      'light-dark(var(--color-accent), color-mix(in srgb, var(--color-accent) 14%, transparent))',
    color: 'light-dark(var(--color-on-accent), var(--color-text-primary))',
  },
  tab: {
    height: '2.25rem',
    paddingInline: '0.875rem',
    borderRadius: 'var(--radius-pill, 999px)',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'var(--color-border)',
    backgroundColor: 'transparent',
    fontFamily: 'inherit',
    fontSize: '0.875rem',
    fontWeight: 600,
    color: 'var(--color-text-secondary)',
    cursor: 'pointer',
  },
  tabActive: {
    borderColor: 'light-dark(transparent, var(--color-accent))',
    backgroundColor:
      'light-dark(var(--color-accent), color-mix(in srgb, var(--color-accent) 14%, transparent))',
    color: 'light-dark(var(--color-on-accent), var(--color-text-primary))',
  },
  // Membership tiles are the till's headline goods, so they wear the brand:
  // the pale accent wash as the card, a stronger name, and the price as the
  // biggest thing on the tile. Products keep the plain tile — their image is
  // what sells them.
  membershipTile: {
    gap: '0.75rem',
    backgroundColor: 'var(--color-accent-muted)',
    borderColor: {
      default: 'color-mix(in srgb, var(--color-accent) 45%, var(--color-border))',
      ':hover': 'var(--color-text-accent)',
      ':focus': 'var(--color-text-accent)',
    },
  },
  membershipName: {
    fontSize: '1rem',
    fontWeight: 700,
  },
  membershipPrice: {
    fontSize: '1.25rem',
    fontWeight: 700,
    color: 'var(--color-text-primary)',
  },
  groupTitle: {
    margin: 0,
    marginBottom: '0.5rem',
    fontSize: '0.8125rem',
    fontWeight: 600,
    color: 'var(--color-text-secondary)',
  },
  group: { marginTop: { default: '1.25rem', ':first-child': 0 } },
  // Price and size share the tile's last line, so the name keeps the full width.
  tileFoot: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: '0.375rem',
    width: '100%',
    marginTop: 'auto',
  },
  nameFull: { WebkitLineClamp: 4, overflowWrap: 'break-word' },
  // A name is all these tiles have to go by, so they are wider than a photo tile.
  wideGrid: { gridTemplateColumns: 'repeat(auto-fill, minmax(min(12rem, 100%), 1fr))' },
  tileSub: { fontSize: '0.75rem', color: 'var(--color-text-secondary)' },
  // ── The members table ──────────────────────────────────────────────────────
  table: {
    width: '100%',
    borderCollapse: 'collapse',
    fontSize: '0.8125rem',
  },
  th: {
    position: 'sticky',
    top: 0,
    zIndex: 1,
    backgroundColor: 'var(--color-background-surface)',
    borderBottomWidth: '1px',
    borderBottomStyle: 'solid',
    borderBottomColor: 'var(--color-border)',
    paddingInline: '0.625rem',
    paddingBlock: '0.5rem',
    textAlign: 'left',
    fontSize: '0.6875rem',
    fontWeight: 600,
    textTransform: 'uppercase',
    letterSpacing: '0.08em',
    color: 'var(--color-text-secondary)',
  },
  // The whole row is the target — at a counter, a tap has to land somewhere large.
  memberRow: {
    cursor: 'pointer',
    backgroundColor: {
      default: 'transparent',
      ':hover': 'var(--color-background-muted)',
    },
  },
  memberRowActive: {
    backgroundColor: 'color-mix(in srgb, var(--color-accent) 14%, transparent)',
  },
  td: {
    borderBottomWidth: '1px',
    borderBottomStyle: 'solid',
    borderBottomColor: 'var(--color-border)',
    paddingInline: '0.625rem',
    paddingBlock: '0.5rem',
    // The member cell is two lines tall and the rest are one, so every cell is
    // centred against the row rather than sitting on its top edge.
    verticalAlign: 'middle',
    color: 'var(--color-text-primary)',
  },
  memberName: {
    fontWeight: 600,
  },
  memberEmail: {
    display: 'block',
    fontSize: '0.6875rem',
    fontWeight: 400,
    color: 'var(--color-text-secondary)',
  },
  memberMuted: {
    color: 'var(--color-text-secondary)',
  },
  // The badges live in a span inside the cell, never on the cell itself: a `td`
  // told to be a flex container stops being a table cell, which is what pulled the
  // status column off the row's baseline and drew its divider at its own height.
  statusWrap: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: '0.375rem',
    whiteSpace: 'nowrap',
  },
  // Solid brand pills, not the pale wash — the wash was near-invisible on the
  // light canvas. The same lime + near-black pairing the status badges wear.
  attachedTag: {
    display: 'inline-block',
    borderRadius: 'var(--radius-pill, 999px)',
    backgroundColor: 'var(--color-accent)',
    paddingInline: '0.5rem',
    paddingBlock: '0.1875rem',
    fontSize: '0.6875rem',
    fontWeight: 700,
    color: 'var(--color-on-accent)',
  },
  // On the membership tile's lime wash a lime pill disappears, so in light the
  // badge flips to the dark accent ink with white text; dark keeps the lime
  // pill, where the tile wash is a deep olive it stands off from.
  durationBadge: {
    flexShrink: 0,
    paddingInline: '0.5rem',
    paddingBlock: '0.1875rem',
    borderRadius: 'var(--radius-pill, 999px)',
    backgroundColor: 'light-dark(var(--color-text-accent), var(--color-accent))',
    fontSize: '0.6875rem',
    fontWeight: 700,
    color: 'light-dark(#ffffff, var(--color-on-accent))',
  },
});

/**
 * The panels the till's left column switches between: the two catalogues it sells
 * from, and the member roster it attaches a sale to.
 */
type Catalogue = 'memberships' | 'products' | 'services' | 'members';

/**
 * Visual treatment per standing, matching the members roster's own pill so the
 * two screens never disagree about what green means: green for a paying member,
 * slate for a guest, amber for someone lapsed.
 */
const KIND_TONES: Record<MemberStanding, BadgeTone> = {
  MEMBER: 'positive',
  FROZEN: 'neutral',
  GUEST: 'neutral',
  INACTIVE: 'pending',
};

/** The tab strip, in the order the counter uses them. Labels are `admin.pos.products.tabs.*`. */
const TABS: ReadonlyArray<Catalogue> = ['memberships', 'products', 'services', 'members'];

/**
 * The POS catalogue (left column): what a gym sells across the counter —
 * **Memberships** (its active subscription plans) and **Products** (the shop's
 * stock) — plus **Members**, who it is selling to. Tapping a tile adds that line to
 * the cart; tapping a member attaches the sale to them.
 *
 * The member table earns its place next to the cart's own lookup rather than
 * duplicating it: the lookup answers "find this person I am being told about" and
 * stays empty until something is typed, while the table opens on the roster, which
 * is what an operator needs when the customer's name is not what they can spell.
 * Both write to the same attachment, so a sale never has two ideas of its member.
 *
 * Products are searched server-side, debounced, and reload as the operator types,
 * narrowed to whichever shelf is selected. The shelf row is what makes a large
 * catalogue usable at the counter: an operator who cannot spell what the customer
 * is holding has nothing to type. Products and members come a page at a time, with
 * a pager under the list; a new search, shelf or tab starts again from page one.
 * Memberships are a handful of rows, so they load once and filter in memory — a
 * round-trip per keystroke would be wasted on a list that fits on screen.
 *
 * Selling a membership enrols the attached member on that plan, which is why the
 * cart refuses to complete one without a member; the tile itself stays tappable so
 * the operator can build the sale and attach the member in either order.
 *
 * The `searchRef` is owned by the board so the `F1` hotkey can focus the box
 * without this component knowing about the keymap.
 */
export function ProductGrid({
  searchRef,
  saleNo = 0,
  initialCatalogue,
  onAdd,
  onAddMembership,
  onAddService,
  onAddPack,
  onSelectMember,
  selectedMemberId,
}: {
  searchRef: RefObject<HTMLInputElement | null>;
  /** Changes when a sale completes: the search typed for it is cleared, the tab stays. */
  saleNo?: number;
  /** The tab the till opens on. */
  initialCatalogue: Catalogue;
  onAdd: (product: PosProductRow) => void;
  onAddMembership: (membership: PosMembershipRow) => void;
  onAddService: (service: PosServiceRow) => void;
  onAddPack: (pack: PosPackRow) => void;
  /** Attach the sale to this member — the same handler the cart's lookup calls. */
  onSelectMember: (member: PosMemberRow) => void;
  /** Who the sale is attached to, so the table can mark them. */
  selectedMemberId: string | null;
}) {
  const t = useTranslations('admin.pos.products');
  const heldText = useHeldText();
  const locationId = usePosCart((state) => state.locationId);
  const itemCount = usePosCart((state) => state.items.length);
  const [catalogue, setCatalogue] = useState<Catalogue>(initialCatalogue);
  const [query, setQuery] = useState('');
  const [products, setProducts] = useState<PosProductRow[]>([]);
  const [memberships, setMemberships] = useState<PosMembershipRow[]>([]);
  const [services, setServices] = useState<PosServiceRow[]>([]);
  const [packs, setPacks] = useState<PosPackRow[]>([]);
  const [categories, setCategories] = useState<PosCategoryRow[]>([]);
  const [members, setMembers] = useState<PosMemberRow[]>([]);
  /** The selected shelf — a category id, {@link UNCATEGORISED_FILTER}, or `''` for all. */
  const [categoryId, setCategoryId] = useState('');
  const [page, setPage] = useState(1);
  const [productPages, setProductPages] = useState(1);
  const [memberPages, setMemberPages] = useState(1);
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // The gym's plans change rarely and are few, so they are fetched once.
  useEffect(() => {
    let cancelled = false;
    void fetchPosMembershipsAction().then((result) => {
      if (cancelled) return;
      if (result.ok) setMemberships(result.data);
      else setError(result.error);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  // Services are as few and as stable as memberships, so they load once too.
  useEffect(() => {
    let cancelled = false;
    void fetchPosServicesAction().then((result) => {
      if (cancelled) return;
      if (result.ok) setServices(result.data);
      else setError(result.error);
    });
    void fetchPosPacksAction().then((result) => {
      if (cancelled) return;
      if (result.ok) setPacks(result.data);
      else setError(result.error);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  // Shelves change about as often as the plans do — fetched once, alongside them.
  // A failure here is left silent: the filter row simply does not appear, and the
  // till still sells. Losing the whole catalogue over a missing chip row would be
  // the worse trade at a counter with a customer waiting.
  useEffect(() => {
    let cancelled = false;
    void fetchPosCategoriesAction().then((result) => {
      if (!cancelled && result.ok) setCategories(result.data);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const shownMemberships = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return memberships;
    return memberships.filter((plan) => plan.name.toLowerCase().includes(needle));
  }, [memberships, query]);

  const shownServices = useMemo(
    () =>
      services.filter(
        (s) =>
          s.name.toLowerCase().includes(query.toLowerCase()) ||
          s.staffName.toLowerCase().includes(query.toLowerCase()),
      ),
    [services, query],
  );

  const shownPacks = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return packs.filter((pack) =>
      `${pack.name} ${pack.staffName ?? ''}`.toLowerCase().includes(needle),
    );
  }, [packs, query]);

  // Run the search whenever the (debounced) query, the selected shelf or the page
  // changes, including the initial empty query that populates the grid on mount.
  // `page` belongs to whichever list is showing, so the members' page is not ours.
  const productPage = catalogue === 'products' ? page : 1;
  useEffect(() => {
    let cancelled = false;
    startTransition(async () => {
      const result = await searchPosProductsAction(query, categoryId, locationId, productPage);
      if (cancelled) {
        return;
      }
      if (result.ok) {
        setProducts(result.data.rows);
        setProductPages(result.data.pageCount);
        setError(null);
        // The list got shorter than the page being read (another branch, a product
        // taken off sale): step back to its last page instead of showing nothing.
        if (productPage > Math.max(result.data.pageCount, 1)) setPage(result.data.pageCount || 1);
      } else {
        setProducts([]);
        setProductPages(1);
        setError(result.error);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [query, categoryId, locationId, itemCount, productPage]);

  // The roster is only fetched while its tab is open — a till that spends the day
  // on Products has no reason to carry a member list it is not showing. It then
  // re-runs per (debounced) keystroke, like the product search.
  useEffect(() => {
    if (catalogue !== 'members') {
      return;
    }
    let cancelled = false;
    startTransition(async () => {
      const result = await fetchPosMembersAction(query, page);
      if (cancelled) {
        return;
      }
      if (result.ok) {
        setMembers(result.data.rows);
        setMemberPages(result.data.pageCount);
        setError(null);
      } else {
        setMembers([]);
        setMemberPages(1);
        setError(result.error);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [catalogue, query, page]);

  useEffect(() => {
    if (saleNo === 0) return;
    if (debounceRef.current) clearTimeout(debounceRef.current);
    if (searchRef.current) searchRef.current.value = '';
    setQuery('');
    setPage(1);
  }, [saleNo, searchRef]);

  function onSearchChange(value: string): void {
    if (debounceRef.current) {
      clearTimeout(debounceRef.current);
    }
    debounceRef.current = setTimeout(() => {
      setQuery(value);
      setPage(1);
    }, SEARCH_DEBOUNCE_MS);
  }

  return (
    <div {...stylex.props(styles.root)}>
      <div {...stylex.props(styles.searchWrap)}>
        <label htmlFor="pos-product-search" {...stylex.props(styles.srOnly)}>
          {catalogue === 'members' ? t('searchMembersLabel') : t('searchLabel')}
        </label>
        <input
          ref={searchRef}
          id="pos-product-search"
          type="search"
          onChange={(event) => onSearchChange(event.target.value)}
          // One box serves whichever panel is showing, so it has to say which — a
          // box promising products while a member list is under it reads as broken.
          placeholder={
            catalogue === 'members' ? t('searchMembersPlaceholder') : t('searchPlaceholder')
          }
          {...stylex.props(styles.searchInput)}
        />
      </div>

      <div {...stylex.props(styles.tabs)} role="tablist" aria-label="Catalogue">
        {TABS.map((tab) => (
          <button
            key={tab}
            type="button"
            role="tab"
            aria-selected={catalogue === tab}
            onClick={() => {
              setCatalogue(tab);
              setPage(1);
            }}
            {...stylex.props(styles.tab, catalogue === tab && styles.tabActive)}
          >
            {t(`tabs.${tab}`)}
          </button>
        ))}
      </div>

      {/* Shelves belong to the product catalogue, so they only show with it — and
          only once the gym has any, since a lone "All" chip filters nothing. */}
      {catalogue === 'products' && categories.length > 0 ? (
        <div {...stylex.props(styles.shelves)} role="group" aria-label={t('categoryLabel')}>
          {[
            { id: '', name: t('allCategories') },
            ...categories,
            { id: UNCATEGORISED_FILTER, name: t('uncategorised') },
          ].map((shelf) => (
            <button
              key={shelf.id || 'all'}
              type="button"
              aria-pressed={categoryId === shelf.id}
              onClick={() => {
                setCategoryId(shelf.id);
                setPage(1);
              }}
              {...stylex.props(styles.shelf, categoryId === shelf.id && styles.shelfActive)}
            >
              {shelf.name}
            </button>
          ))}
        </div>
      ) : null}

      {error ? (
        <Card padding="none" role="alert" xstyle={styles.errorCard}>
          <Icon name="info" {...stylex.props(styles.errorIcon)} />
          <span {...stylex.props(styles.errorText)}>{error}</span>
        </Card>
      ) : null}

      {catalogue === 'memberships' ? (
        <div {...stylex.props(styles.scrollArea)}>
          {shownMemberships.length === 0 ? (
            <p {...stylex.props(styles.empty)}>
              {memberships.length === 0
                ? 'No active membership plans to sell yet.'
                : 'No memberships match that.'}
            </p>
          ) : (
            <ul {...stylex.props(styles.grid, styles.wideGrid)}>
              {shownMemberships.map((plan) => (
                <li key={plan.id}>
                  <button
                    type="button"
                    onClick={() => onAddMembership(plan)}
                    {...stylex.props(styles.tile, styles.membershipTile)}
                  >
                    <span
                      {...stylex.props(styles.tileName, styles.membershipName, styles.nameFull)}
                    >
                      {plan.name}
                    </span>
                    <span {...stylex.props(styles.tileFoot)}>
                      <span {...stylex.props(styles.tilePrice, styles.membershipPrice)}>
                        {formatPrice(plan.priceAmount, plan.currency)}
                      </span>
                      <span {...stylex.props(styles.durationBadge)}>
                        {t('days', { count: plan.durationDays })}
                      </span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : catalogue === 'services' ? (
        <div {...stylex.props(styles.scrollArea)}>
          {shownServices.length === 0 && shownPacks.length === 0 ? (
            <p {...stylex.props(styles.empty)}>
              {services.length === 0 && packs.length === 0
                ? t('servicesEmpty')
                : t('servicesNoMatch')}
            </p>
          ) : null}
          {shownPacks.length > 0 ? (
            <section {...stylex.props(styles.group)}>
              <h3 {...stylex.props(styles.groupTitle)}>{t('packsTitle')}</h3>
              <ul {...stylex.props(styles.grid, styles.wideGrid)}>
                {shownPacks.map((pack) => (
                  <li key={pack.id}>
                    <button
                      type="button"
                      onClick={() => onAddPack(pack)}
                      {...stylex.props(styles.tile, styles.membershipTile)}
                    >
                      <span
                        {...stylex.props(styles.tileName, styles.membershipName, styles.nameFull)}
                      >
                        {pack.name}
                      </span>
                      <span {...stylex.props(styles.tileSub)}>
                        {[
                          pack.staffName,
                          pack.validityDays ? t('packDays', { count: pack.validityDays }) : null,
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      </span>
                      <span {...stylex.props(styles.tileFoot)}>
                        <span {...stylex.props(styles.tilePrice, styles.membershipPrice)}>
                          {formatPrice(pack.priceAmount, pack.currency)}
                        </span>
                        <span {...stylex.props(styles.durationBadge)}>
                          {t('packSessions', { count: pack.sessionCount })}
                        </span>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
          {shownServices.length > 0 ? (
            <section {...stylex.props(styles.group)}>
              <h3 {...stylex.props(styles.groupTitle)}>{t('singleTitle')}</h3>
              <ul {...stylex.props(styles.grid, styles.wideGrid)}>
                {shownServices.map((service) => {
                  const personal = service.type === 'PERSONAL_TRAINING';
                  return (
                    <li key={service.id}>
                      <button
                        type="button"
                        onClick={() =>
                          onAddService(
                            personal
                              ? { ...service, name: t('ptTitle', { staff: service.staffName }) }
                              : service,
                          )
                        }
                        {...stylex.props(styles.tile, styles.membershipTile)}
                      >
                        <span
                          {...stylex.props(styles.tileName, styles.membershipName, styles.nameFull)}
                        >
                          {personal ? service.staffName : service.name}
                        </span>
                        <span {...stylex.props(styles.tileSub)}>
                          {personal ? t('personalSession') : service.staffName}
                        </span>
                        <span {...stylex.props(styles.tileFoot)}>
                          <span {...stylex.props(styles.tilePrice, styles.membershipPrice)}>
                            {formatPrice(service.priceAmount, service.currency)}
                          </span>
                          <span {...stylex.props(styles.durationBadge)}>
                            {t('minutes', { count: service.durationMinutes })}
                          </span>
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </section>
          ) : null}
        </div>
      ) : catalogue === 'products' ? (
        // Keyed by page so each one opens at its top, not where the last was left.
        <div
          key={`products-${page}`}
          aria-busy={isPending}
          {...stylex.props(styles.scrollArea, isPending && styles.loading)}
        >
          {products.length === 0 && !isPending && !error ? (
            // "Nothing matches what you typed" would be a lie when nothing was
            // typed and the shelf is simply empty of active products.
            <p {...stylex.props(styles.empty)}>
              {categoryId && !query.trim() ? t('emptyShelf') : t('empty')}
            </p>
          ) : (
            <ul {...stylex.props(styles.grid)}>
              {products.map((product) => (
                <li
                  key={cartItemKey({ productId: product.id, variantIndex: product.variantIndex })}
                >
                  <button
                    type="button"
                    onClick={() => onAdd(product)}
                    {...stylex.props(styles.tile)}
                  >
                    <div {...stylex.props(styles.tileMedia)}>
                      {product.imageUrl ? (
                        <img src={product.imageUrl} alt="" {...stylex.props(styles.tileImg)} />
                      ) : (
                        <div {...stylex.props(styles.tileInitial)}>
                          {product.name.slice(0, 1).toUpperCase()}
                        </div>
                      )}
                    </div>
                    <span {...stylex.props(styles.tileName)}>{product.name}</span>
                    {product.sku ? <span>{product.sku}</span> : null}
                    {product.stock !== null ? (
                      <span>{t('branchStock', { count: product.stock })}</span>
                    ) : null}
                    <span {...stylex.props(styles.tilePrice)}>
                      {formatPrice(product.priceAmount, product.currency)}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : (
        <div
          key={`members-${page}`}
          aria-busy={isPending}
          {...stylex.props(styles.scrollArea, isPending && styles.loading)}
        >
          {members.length === 0 && !isPending && !error ? (
            <p {...stylex.props(styles.empty)}>{t('membersEmpty')}</p>
          ) : (
            <table {...stylex.props(styles.table)}>
              <caption {...stylex.props(styles.srOnly)}>{t('membersTableCaption')}</caption>
              <thead>
                <tr>
                  <th scope="col" {...stylex.props(styles.th)}>
                    {t('membersColumnName')}
                  </th>
                  <th scope="col" {...stylex.props(styles.th)}>
                    {t('membersColumnPhone')}
                  </th>
                  <th scope="col" {...stylex.props(styles.th)}>
                    {t('membersColumnPlan')}
                  </th>
                  <th scope="col" {...stylex.props(styles.th)}>
                    {t('membersColumnStatus')}
                  </th>
                </tr>
              </thead>
              <tbody>
                {members.map((member) => {
                  const attached = member.id === selectedMemberId;
                  return (
                    <tr
                      key={member.id}
                      // A row, not a button in a cell: the operator is aiming at a
                      // person, and the whole line is what they see as that person.
                      role="button"
                      tabIndex={0}
                      aria-pressed={attached}
                      onClick={() => onSelectMember(member)}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter' || event.key === ' ') {
                          event.preventDefault();
                          onSelectMember(member);
                        }
                      }}
                      {...stylex.props(styles.memberRow, attached && styles.memberRowActive)}
                    >
                      <td {...stylex.props(styles.td)}>
                        <span {...stylex.props(styles.memberName)}>{member.name}</span>
                        <span {...stylex.props(styles.memberEmail)}>{member.email}</span>
                      </td>
                      <td {...stylex.props(styles.td, !member.phone && styles.memberMuted)}>
                        {member.phone ?? '-'}
                      </td>
                      <td {...stylex.props(styles.td, !member.planName && styles.memberMuted)}>
                        {member.planName ?? '-'}
                        {(member.heldCount ?? 0) > 1 ? ` · ${heldText(member)}` : null}
                      </td>
                      <td {...stylex.props(styles.td)}>
                        <span {...stylex.props(styles.statusWrap)}>
                          <MemberStanding member={member} />
                          {member.outstanding ? (
                            <Badge
                              tone="danger"
                              label={t('membersOwing', {
                                amount: formatPrice(
                                  member.outstanding.amount,
                                  member.outstanding.currency,
                                ),
                              })}
                            />
                          ) : null}
                          {attached ? (
                            <span {...stylex.props(styles.attachedTag)}>
                              {t('membersAttached')}
                            </span>
                          ) : null}
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      )}

      {catalogue === 'products' ? (
        <ListPager page={page} pageCount={productPages} onPage={setPage} />
      ) : catalogue === 'members' ? (
        <ListPager page={page} pageCount={memberPages} onPage={setPage} />
      ) : null}
    </div>
  );
}

/**
 * A member's standing at a glance.
 *
 * A suspended account wins over the derived standing, because the two can point
 * opposite ways: suspending someone does not cancel their subscription, so the
 * standing alone would show a plain green "Member" for a person the gym has
 * deliberately locked out — the one row where the badge has to be right.
 */
function MemberStanding({ member }: { member: PosMemberRow }) {
  const t = useTranslations('admin.pos.products');
  const kinds = useTranslations('admin.members.kind');

  if (member.status === 'SUSPENDED') {
    return <Badge tone="danger" label={t('membersSuspended')} />;
  }
  return <Badge tone={KIND_TONES[member.kind]} label={kinds(member.kind)} />;
}
