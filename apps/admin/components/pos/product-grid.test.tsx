import { createRef } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import en from '@fit/i18n/locales/en.json';
import { ProductGrid } from './product-grid';

const actions = vi.hoisted(() => ({
  fetchPosCategoriesAction: vi.fn(),
  fetchPosMembersAction: vi.fn(),
  fetchPosMembershipsAction: vi.fn(),
  fetchPosPacksAction: vi.fn(),
  fetchPosServicesAction: vi.fn(),
  searchPosProductsAction: vi.fn(),
}));
vi.mock('@/app/(dashboard)/pos/actions', () => actions);

const product = (page: number) => ({
  id: `p-${page}`,
  variantIndex: null,
  name: `Product on page ${page}`,
  sku: '',
  priceAmount: 500,
  currency: 'GEL',
  imageUrl: null,
  stock: null,
});
const member = (page: number) => ({
  id: `m-${page}`,
  name: `Member on page ${page}`,
  phone: null,
  email: 'member@example.com',
  photoUrl: null,
  planName: null,
  outstanding: null,
  kind: 'GUEST',
  status: 'ACTIVE',
});

function renderGrid(initialCatalogue: 'products' | 'members') {
  render(
    <NextIntlClientProvider locale="en" messages={en}>
      <ProductGrid
        searchRef={createRef<HTMLInputElement>()}
        initialCatalogue={initialCatalogue}
        onAdd={vi.fn()}
        onAddMembership={vi.fn()}
        onAddService={vi.fn()}
        onAddPack={vi.fn()}
        onSelectMember={vi.fn()}
        selectedMemberId={null}
      />
    </NextIntlClientProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  const none = { ok: true, data: [] };
  actions.fetchPosMembershipsAction.mockResolvedValue(none);
  actions.fetchPosPacksAction.mockResolvedValue(none);
  actions.fetchPosServicesAction.mockResolvedValue(none);
  actions.fetchPosCategoriesAction.mockResolvedValue({
    ok: true,
    data: [{ id: 'c-1', name: 'Drinks' }],
  });
  actions.searchPosProductsAction.mockImplementation(
    (_query: string, _category: string, _location: string | undefined, page: number) =>
      Promise.resolve({ ok: true, data: { rows: [product(page)], pageCount: 2 } }),
  );
  actions.fetchPosMembersAction.mockImplementation((_query: string, page: number) =>
    Promise.resolve({ ok: true, data: { rows: [member(page)], pageCount: 3 } }),
  );
});

describe('ProductGrid paging', () => {
  it('walks the products a page at a time and stops at the last one', async () => {
    renderGrid('products');
    await screen.findByText('Product on page 1');
    expect(screen.getByRole('button', { name: 'Previous' })).toBeDisabled();

    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    await screen.findByText('Product on page 2');
    expect(screen.getByText('Page 2 of 2')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Next' })).toBeDisabled();
  });

  it('starts again from page one on another shelf', async () => {
    renderGrid('products');
    fireEvent.click(await screen.findByRole('button', { name: 'Next' }));
    await screen.findByText('Product on page 2');

    fireEvent.click(screen.getByRole('button', { name: 'Drinks' }));
    await screen.findByText('Product on page 1');
    expect(actions.searchPosProductsAction).toHaveBeenLastCalledWith('', 'c-1', undefined, 1);
  });

  it('pages the members, and a search starts from page one', async () => {
    renderGrid('members');
    fireEvent.click(await screen.findByRole('button', { name: 'Next' }));
    await screen.findByText('Member on page 2');

    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'nino' } });
    await waitFor(() => expect(actions.fetchPosMembersAction).toHaveBeenLastCalledWith('nino', 1));
    expect(await screen.findByText('Page 1 of 3')).toBeInTheDocument();
  });

  it('shows no pager when everything fits on one page', async () => {
    actions.searchPosProductsAction.mockResolvedValue({
      ok: true,
      data: { rows: [product(1)], pageCount: 1 },
    });
    renderGrid('products');
    await screen.findByText('Product on page 1');
    expect(screen.queryByRole('button', { name: 'Next' })).toBeNull();
  });
});
