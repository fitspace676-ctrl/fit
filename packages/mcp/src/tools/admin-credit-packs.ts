import { z } from 'zod';
import { defineTools } from './shared';

const id = { id: z.string().min(1) };

/** Tenant-scoped endpoints in apps/api/src/billing/admin-credit-packs.controller.ts. */
export const adminCreditPacksTools = defineTools('sales', [
  {
    name: 'list_member_credit_packs',
    title: 'List member credit packs',
    titleKa: 'წევრის კრედიტ-პაკეტები',
    description:
      "List a member's usable session credit packs with credits remaining. Use for how many sessions a member has left; the packs on sale are list_credit_pack_catalogue, sell one with record_pos_sale.",
    method: 'get',
    path: '/admin/members/:id/credit-packs',
    params: id,
  },
  {
    name: 'list_credit_pack_catalogue',
    title: 'List credit pack catalogue',
    titleKa: 'კრედიტ-პაკეტების კატალოგი',
    description:
      'List the session credit packs the gym sells (finite session bundles), cheapest first, with price and sessions; picks packId for record_pos_sale. For what packages we sell use list_package_plans.',
    method: 'get',
    path: '/admin/credit-packs/catalogue',
  },
]);
