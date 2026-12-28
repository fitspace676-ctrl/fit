import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { GymStatus, Role, SubscriptionPlanStatus } from '@fit/db';
import type { EmailService } from '../auth/email.service';
import type { AutomationExecutorService } from '../automation/automation-executor.service';
import { InvoiceService } from '../billing/invoice.service';
import type { PrismaService } from '../prisma/prisma.service';
import { TenantContext } from '../common/tenant/tenant.context';
import type { LoyaltyPointsService } from '../loyalty/loyalty-points.service';
import { PromoRedemptionService } from '../marketing/promo-redemption.service';
import { SubscriptionEnrollmentService } from '../subscriptions/subscription-enrollment.service';
import { asTenant, disconnect, prisma, resetDb, tenantPrisma } from '../test/integration-db';
import { OrdersService } from './orders.service';

/** A membership sold at the till, against a real database: one sale, one sum of money. */
const tenant = new TenantContext();
const automation = {
  dispatchForGym: vi.fn(() => Promise.resolve(0)),
} as unknown as AutomationExecutorService;
const orders = new OrdersService(
  {} as EmailService,
  tenant,
  { client: tenantPrisma },
  { awardForPurchase: () => Promise.resolve() } as unknown as LoyaltyPointsService,
  new SubscriptionEnrollmentService({ client: tenantPrisma }, tenant, new InvoiceService()),
  new PromoRedemptionService(prisma as unknown as PrismaService),
  automation,
);

describe('a membership sold at the till (integration)', () => {
  let gymId: string;
  let userId: string;
  let memberId: string;
  let planId: string;

  beforeEach(async () => {
    await resetDb();
    const gym = await prisma.gym.create({
      data: { name: 'Alpha Gym', slug: 'alpha-gym', status: GymStatus.ACTIVE },
    });
    gymId = gym.id;
    userId = (await prisma.user.create({ data: { email: 'member@example.com' } })).id;
    memberId = (await prisma.gymMember.create({ data: { userId, gymId, role: Role.MEMBER } })).id;
    planId = (
      await prisma.subscriptionPlan.create({
        data: {
          gymId,
          name: 'Premium',
          priceAmount: 20000,
          currency: 'GEL',
          interval: 'MONTH',
          status: SubscriptionPlanStatus.ACTIVE,
        },
      })
    ).id;
  });

  afterAll(disconnect);

  it('bills what was paid and belongs to the order, so no money is counted twice', async () => {
    const sale = await asTenant({ userId, gymId, role: Role.OWNER, allowCrossTenant: false }, () =>
      orders.recordSale({
        memberId,
        planId,
        receipt: {
          currency: 'GEL',
          items: [{ name: 'Premium', quantity: 1, unitPrice: 20000, amount: 20000 }],
          subtotal: 20000,
          discountTotal: 5000,
          total: 15000,
          paymentMethod: 'cash',
          cashTendered: 15000,
          changeDue: 0,
        },
      }),
    );

    const invoices = await prisma.invoice.findMany({ where: { gymId } });
    expect(invoices).toHaveLength(1);
    expect(invoices[0]).toMatchObject({
      amount: 15000,
      discountAmount: 5000,
      orderId: sale.orderId,
      status: 'PAID',
    });
    expect(await prisma.payment.findFirstOrThrow({ where: { gymId } })).toMatchObject({
      amount: 15000,
    });
    // The plan's own price stays on the membership: the discount was for this sale.
    expect(await prisma.subscription.findFirstOrThrow({ where: { gymId } })).toMatchObject({
      priceAmount: 20000,
    });
  });
});
