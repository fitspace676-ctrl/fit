import { Injectable } from '@nestjs/common';
import { CreditPackStatus, Prisma, ServiceStatus } from '@fit/db';
import type { ListServicesQuery, ListServicesResponse, ServiceCard } from '@fit/types';
import { staffAtLocation } from '../common/location-filter.util';
import { PrismaService } from '../prisma/prisma.service';

/** The columns a portal card needs. */
const CARD_SELECT = {
  id: true,
  type: true,
  name: true,
  description: true,
  priceMinor: true,
  currency: true,
  durationMinutes: true,
  coverUrl: true,
  category: { select: { name: true } },
  staff: {
    select: {
      id: true,
      firstName: true,
      lastName: true,
      user: { select: { name: true } },
      trainerProfile: { select: { photoUrl: true } },
    },
  },
} satisfies Prisma.ServiceSelect;

type CardRecord = Prisma.ServiceGetPayload<{ select: typeof CARD_SELECT }>;

/**
 * The public services catalogue behind `GET /services?gymId=<id>` — what a
 * member (or a signed-out visitor) sees on the portal's Services page. Reads the
 * base (untenanted) Prisma client constrained to the explicit `gymId`, exactly
 * like the public products and trainers listings; only ACTIVE services are
 * listed, archived ones are gone from the portal the moment staff archive them.
 */
@Injectable()
export class ServicesService {
  constructor(private readonly prisma: PrismaService) {}

  async listServices(
    query: ListServicesQuery,
    packHolderUserId: string | null = null,
  ): Promise<ListServicesResponse> {
    const atBranch = staffAtLocation(query.locationId);
    const rows = await this.prisma.client.service.findMany({
      // A branch offers the services of the staff rostered there — the same
      // roster hop as the admin twin, so a coach at two branches shows at both.
      where: {
        gymId: query.gymId,
        status: ServiceStatus.ACTIVE,
        ...(packHolderUserId
          ? {
              OR: [
                atBranch,
                {
                  creditPacks: {
                    some: {
                      member: { userId: packHolderUserId },
                      status: CreditPackStatus.ACTIVE,
                      remainingCredits: { gt: 0 },
                    },
                  },
                },
              ],
            }
          : atBranch),
      },
      select: CARD_SELECT,
      orderBy: [{ type: 'asc' }, { name: 'asc' }],
    });
    return { services: rows.map(toCard) };
  }
}

function toCard(row: CardRecord): ServiceCard {
  const scoped = [row.staff.firstName, row.staff.lastName].filter(Boolean).join(' ').trim();
  return {
    id: row.id,
    type: row.type,
    name: row.name,
    description: row.description,
    priceMinor: row.priceMinor,
    currency: row.currency,
    durationMinutes: row.durationMinutes,
    coverUrl: row.coverUrl,
    category: row.category?.name ?? null,
    staff: {
      id: row.staff.id,
      name: scoped || row.staff.user.name || 'Staff member',
      photoUrl: row.staff.trainerProfile?.photoUrl ?? null,
    },
  };
}
