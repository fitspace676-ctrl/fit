import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ListCreditPackCatalogueResponse, ListCreditPacksResponse } from '@fit/types';
import { AdminCreditPacksController } from './admin-credit-packs.controller';
import type { CreditPacksService } from './credit-packs.service';

function setup() {
  const listMemberCreditPacks = vi.fn<() => Promise<ListCreditPacksResponse>>(() =>
    Promise.resolve({ packs: [] }),
  );
  const listCatalogue = vi.fn<() => Promise<ListCreditPackCatalogueResponse>>(() =>
    Promise.resolve({ packs: [] }),
  );
  const service = {
    listMemberCreditPacks,
    listCatalogue,
  } as unknown as CreditPacksService;
  return {
    controller: new AdminCreditPacksController(service),
    listMemberCreditPacks,
    listCatalogue,
  };
}

describe('AdminCreditPacksController', () => {
  let ctx: ReturnType<typeof setup>;

  beforeEach(() => {
    ctx = setup();
  });

  afterEach(() => vi.clearAllMocks());

  describe('GET /admin/members/:id/credit-packs', () => {
    it('delegates the member id to the service', async () => {
      const result = await ctx.controller.listForMember('gm-1');

      expect(ctx.listMemberCreditPacks).toHaveBeenCalledWith('gm-1');
      expect(result).toEqual({ packs: [] });
    });
  });

  describe('GET /admin/credit-packs/catalogue', () => {
    it('delegates to the service and returns the catalogue', async () => {
      const result = await ctx.controller.catalogue();

      expect(ctx.listCatalogue).toHaveBeenCalledTimes(1);
      expect(result).toEqual({ packs: [] });
    });
  });
});
