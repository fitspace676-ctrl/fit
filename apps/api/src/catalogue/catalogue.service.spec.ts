import { describe, expect, it, vi } from 'vitest';
import { signupCatalogueQuerySchema } from '@fit/types';
import type { LocationsService } from '../locations/locations.service';
import type { PrismaService } from '../prisma/prisma.service';
import { CatalogueService } from './catalogue.service';

/**
 * Per-channel plan visibility: the mobile app and the member portal each list
 * only the membership plans the gym marked for them.
 */
function setup() {
  const subscriptionPlanFindMany = vi.fn().mockResolvedValue([]);
  const prisma = {
    client: {
      gym: { findUnique: vi.fn().mockResolvedValue({ settings: {} }) },
      packagePlan: { findMany: vi.fn().mockResolvedValue([]) },
      subscriptionPlan: { findMany: subscriptionPlanFindMany },
    },
  } as unknown as PrismaService;
  const locations = {
    listLocations: vi.fn().mockResolvedValue({ locations: [] }),
  } as unknown as LocationsService;
  return { service: new CatalogueService(prisma, locations), subscriptionPlanFindMany };
}

function planWhere(findMany: ReturnType<typeof vi.fn>): Record<string, unknown> {
  const call = findMany.mock.calls[0]?.[0] as { where: Record<string, unknown> };
  return call.where;
}

describe('CatalogueService plan channels', () => {
  it('lists the member portal its own plans', async () => {
    const { service, subscriptionPlanFindMany } = setup();
    await service.read(signupCatalogueQuerySchema.parse({ gymId: 'g1', channel: 'member' }));
    expect(planWhere(subscriptionPlanFindMany)).toMatchObject({ visibleMember: true });
    expect(planWhere(subscriptionPlanFindMany)).not.toHaveProperty('visibleMobile');
  });

  it('lists the mobile app its own plans', async () => {
    const { service, subscriptionPlanFindMany } = setup();
    await service.read(signupCatalogueQuerySchema.parse({ gymId: 'g1', channel: 'mobile' }));
    expect(planWhere(subscriptionPlanFindMany)).toMatchObject({ visibleMobile: true });
  });

  it('treats a request without a channel as the mobile app (store builds predate it)', async () => {
    const { service, subscriptionPlanFindMany } = setup();
    await service.read(signupCatalogueQuerySchema.parse({ gymId: 'g1' }));
    expect(planWhere(subscriptionPlanFindMany)).toMatchObject({ visibleMobile: true });
  });
});
