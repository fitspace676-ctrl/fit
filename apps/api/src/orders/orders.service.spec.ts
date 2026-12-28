import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  BadRequestException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import type { RecordPosSaleInput, SendReceiptInput } from '@fit/types';
import type { EmailService } from '../auth/email.service';
import type { TenantContext } from '../common/tenant/tenant.context';
import type { TenantPrismaService } from '../common/prisma/tenant-prisma.service';
import type { LoyaltyPointsService } from '../loyalty/loyalty-points.service';
import type { SubscriptionEnrollmentService } from '../subscriptions/subscription-enrollment.service';
import type { PromoRedemptionService } from '../marketing/promo-redemption.service';
import type { AutomationExecutorService } from '../automation/automation-executor.service';
import { membershipCharge, OrdersService, utcDayRange } from './orders.service';

/** The automation executor — dispatch is fire-and-forget, so tests read its calls. */
function automationStub() {
  const dispatchForGym = vi.fn((..._args: unknown[]) => Promise.resolve(0));
  return { dispatchForGym, automation: { dispatchForGym } as unknown as AutomationExecutorService };
}

/** Let the un-awaited dispatch chains settle before asserting on them. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

/** A no-op loyalty earn-hook stub — the sale flow calls it fire-and-forget. */
/**
 * A promo service that never finds a code — the default for sales rung up with
 * no discount, which is every existing case here.
 */
function promoStub(): PromoRedemptionService {
  return {
    resolve: vi.fn(() => Promise.resolve(null)),
    consume: vi.fn(() => Promise.resolve()),
  } as unknown as PromoRedemptionService;
}

function loyaltyStub(): LoyaltyPointsService {
  return {
    awardForPurchase: vi.fn<() => Promise<void>>().mockResolvedValue(),
  } as unknown as LoyaltyPointsService;
}

/**
 * The per-branch stock an order's units move on and off. Since Stage 4 they leave
 * a `ProductStock` row rather than the product column, so the mock transaction has
 * to carry one row per product — seeded from the product fixtures, which is how a
 * single-branch gym looks once the Stage 4 migration has put everything on the
 * default branch.
 *
 * `updateMany` honours its own `stock: { gte: … }` bound, so an oversold position
 * clamps here exactly as Postgres would rather than the mock waving the claim
 * through and hiding the behaviour under test.
 */
function branchStockStore(products: unknown[]) {
  const rows = new Map<string, { stock: number | null; variants: number[] }>(
    (products as Array<{ id: string; stock?: number | null; variants?: unknown }>).map((p) => [
      p.id,
      {
        stock: p.stock ?? null,
        variants: Array.isArray(p.variants)
          ? (p.variants as Array<{ stock?: number }>).map((v) => v.stock ?? 0)
          : [],
      },
    ]),
  );
  return {
    rows,
    findFirst: vi.fn((args: { where: { productId: string; locationId: string } }) =>
      Promise.resolve(rows.get(args.where.productId) ?? null),
    ),
    updateMany: vi.fn(
      (args: {
        where: { productId: string; locationId: string; stock: { gte: number } };
        data: { stock: { decrement: number } };
      }) => {
        const row = rows.get(args.where.productId);
        if (!row || row.stock === null || row.stock < args.where.stock.gte) {
          return Promise.resolve({ count: 0 });
        }
        row.stock -= args.data.stock.decrement;
        return Promise.resolve({ count: 1 });
      },
    ),
    upsert: vi.fn(
      (args: {
        where: { productId_locationId: { productId: string } };
        create: { stock?: number | null; variants?: unknown };
        update: { stock?: { increment: number }; variants?: unknown };
      }) => {
        const id = args.where.productId_locationId.productId;
        const row = rows.get(id);
        if (!row) {
          rows.set(id, {
            stock: args.create.stock ?? null,
            variants: (args.create.variants as number[]) ?? [],
          });
          return Promise.resolve({});
        }
        if (args.update.variants !== undefined) {
          row.variants = args.update.variants as number[];
        }
        if (args.update.stock !== undefined) {
          row.stock = (row.stock ?? 0) + args.update.stock.increment;
        }
        return Promise.resolve({});
      },
    ),
  };
}

/** Enrolment stub — the membership-sale tests assert against its calls. */
const SOLD = { subscription: { id: 'sub-1' }, invoice: { id: 'inv-1' } };

function enrollmentStub(
  sellToMember = vi.fn().mockResolvedValue(SOLD),
): SubscriptionEnrollmentService {
  return { sellToMember } as unknown as SubscriptionEnrollmentService;
}

const input: SendReceiptInput = {
  email: 'buyer@example.com',
  receipt: {
    currency: 'USD',
    items: [{ name: 'Protein bar', quantity: 2, unitPrice: 250, amount: 500 }],
    subtotal: 500,
    discountTotal: 0,
    total: 500,
    paymentMethod: 'cash',
    cashTendered: 1000,
    changeDue: 500,
  },
};

function setup(over?: {
  gymName?: string | null;
  delivered?: boolean;
  settings?: unknown;
  grouped?: Array<{ method: string; _sum: { amount: number | null }; _count: { _all: number } }>;
  enrollMember?: ReturnType<typeof vi.fn>;
  /** JWT `sub` on the request; omitted for an unauthenticated (subdomain) caller. */
  userId?: string;
  /** The caller's role (an OWNER unless a test says otherwise). */
  role?: string;
  /** The caller's staff row at this gym, or null when they hold no membership here. */
  staff?: { id: string } | null;
  /** The product rows the sale's stock draw-down reads back. */
  productFindMany?: unknown[];
  /** The branch the order names; `null` exercises the default-branch fallback. */
  orderLocationId?: string | null;
  /** The catalogue service rows a service line on the receipt resolves against. */
  services?: Array<{ id: string; status: string }>;
  /** The pack of sessions on sale the till rang up; `null` when it is off sale. */
  pack?: Record<string, unknown> | null;
  /** The SALE ledger rows the low-stock check reads back after commit. */
  saleMoves?: Array<{
    productId: string;
    locationId: string | null;
    delta: number;
    resultingStock: number;
  }>;
  /** `Product.lowStockThreshold` per product for the low-stock check. */
  productThresholds?: Array<{ id: string; lowStockThreshold: number | null }>;
  /** The gym's stored payment methods (Settings → Payment methods); none = the built-ins. */
  methods?: Array<{ id: string; gymId?: string; name: string; kind: string; active: boolean }>;
  /** `ProductStock.lowStockThreshold` per (product, branch). */
  branchThresholds?: Array<{
    productId: string;
    locationId: string;
    lowStockThreshold: number | null;
  }>;
}) {
  const sendReceiptEmail = vi.fn<() => Promise<boolean>>(() =>
    Promise.resolve(over?.delivered ?? true),
  );
  const findUnique = vi.fn(() =>
    Promise.resolve(
      over?.settings !== undefined
        ? { name: over.gymName ?? 'Downtown', settings: over.settings }
        : over?.gymName === undefined
          ? { name: 'Downtown' }
          : { name: over.gymName },
    ),
  );
  // `recordSale` reads the gym's accepted payment methods; `findFirst`, not
  // `findUnique`, because `Gym` is the tenant root and the read pins its own id.
  // Undefined settings mean "never configured", which defaults to accepting everything.
  const gymFindFirst = vi.fn((_args: unknown) => Promise.resolve({ settings: over?.settings }));
  const orderCreate = vi.fn((_args: unknown) => Promise.resolve({ id: 'order-1' }));
  const paymentCreate = vi.fn((_args: unknown) => Promise.resolve({ id: 'pay-1' }));
  const groupBy = vi.fn((_args: unknown) => Promise.resolve(over?.grouped ?? []));
  // The sale draws its sold units down in the same transaction, so the mock
  // transaction has to carry the product + ledger writes as well as the money.
  const productFindMany = vi.fn((_args: unknown) => Promise.resolve(over?.productFindMany ?? []));
  const productUpdate = vi.fn((_args: unknown) => Promise.resolve({ id: 'p1' }));
  const movementCreateMany = vi.fn((_args: unknown) => Promise.resolve({ count: 1 }));
  // The branch the till rang the sale on — `applyOrderStockMovements` reads it back
  // off the order it was just handed, so the units come off THIS branch's shelf.
  const saleOrderFindFirst = vi.fn((_args: unknown) =>
    Promise.resolve({
      locationId: over?.orderLocationId === undefined ? 'loc-1' : over.orderLocationId,
    }),
  );
  const defaultLocationFindFirst = vi.fn((_args: unknown) =>
    Promise.resolve({ id: 'loc-default' }),
  );
  const branchStock = branchStockStore(over?.productFindMany ?? []);
  const packCreate = vi.fn((_args: unknown) => Promise.resolve({ id: 'cp-1' }));
  const invoiceUpdateMany = vi.fn((_args: unknown) => Promise.resolve({ count: 1 }));
  const tx = {
    invoice: { updateMany: invoiceUpdateMany },
    creditPack: { create: packCreate },
    order: { create: orderCreate, findFirst: saleOrderFindFirst },
    location: { findFirst: defaultLocationFindFirst },
    payment: { create: paymentCreate },
    product: { findMany: productFindMany, update: productUpdate },
    productStock: branchStock,
    stockMovement: { createMany: movementCreateMany },
  };
  const $transaction = vi.fn((cb: (client: typeof tx) => unknown) => cb(tx));
  const email = { sendReceiptEmail } as unknown as EmailService;
  const tenant = {
    gymId: 'gym-1',
    userId: over?.userId,
    role: over?.role ?? 'OWNER',
  } as unknown as TenantContext;
  // `findFirst`, not `findUnique` — the tenant extension scopes reads by injecting
  // `gymId` into the `where`, and `findUnique` is not one of the operations it
  // scopes, so a compound-unique lookup here would run across every gym.
  const gymMemberFindFirst = vi.fn((_args: unknown) => Promise.resolve(over?.staff ?? null));
  const serviceFindMany = vi.fn((_args: unknown) => Promise.resolve(over?.services ?? []));
  const methods = (over?.methods ?? []).map((method) => ({ gymId: 'gym-1', ...method }));
  const gymPaymentMethod = {
    findMany: vi.fn(({ where }: { where: { gymId: string } }) =>
      Promise.resolve(methods.filter((method) => method.gymId === where.gymId)),
    ),
    findFirst: vi.fn(({ where }: { where: { id: string; gymId: string } }) =>
      Promise.resolve(
        methods.find((method) => method.id === where.id && method.gymId === where.gymId) ?? null,
      ),
    ),
  };
  const prisma = {
    client: {
      gym: { findUnique, findFirst: gymFindFirst },
      gymPaymentMethod,
      gymMember: { findFirst: gymMemberFindFirst },
      service: { findMany: serviceFindMany },
      packagePlan: { findFirst: vi.fn(() => Promise.resolve(over?.pack ?? null)) },
      payment: { groupBy },
      stockMovement: { findMany: vi.fn(() => Promise.resolve(over?.saleMoves ?? [])) },
      productStock: { findMany: vi.fn(() => Promise.resolve(over?.branchThresholds ?? [])) },
      product: { findMany: vi.fn(() => Promise.resolve(over?.productThresholds ?? [])) },
      $transaction,
    },
  } as unknown as TenantPrismaService;
  const enrollMember = over?.enrollMember ?? vi.fn().mockResolvedValue(SOLD);
  const enrollment = enrollmentStub(enrollMember);
  const { automation, dispatchForGym } = automationStub();
  return {
    branchStock,
    defaultLocationFindFirst,
    packCreate,
    dispatchForGym,
    service: new OrdersService(
      email,
      tenant,
      prisma,
      loyaltyStub(),
      enrollment,
      promoStub(),
      automation,
    ),
    enrollMember,
    invoiceUpdateMany,
    sendReceiptEmail,
    findUnique,
    gymFindFirst,
    gymMemberFindFirst,
    serviceFindMany,
    orderCreate,
    paymentCreate,
    groupBy,
    productFindMany,
    productUpdate,
    movementCreateMany,
  };
}

describe('OrdersService.sendReceipt', () => {
  afterEach(() => vi.clearAllMocks());

  it('resolves the tenant gym name and forwards it to the email service', async () => {
    const { service, sendReceiptEmail, findUnique } = setup();

    const result = await service.sendReceipt(input);

    expect(result).toEqual({ delivered: true });
    expect(findUnique).toHaveBeenCalledWith({
      where: { id: 'gym-1' },
      select: { name: true, settings: true },
    });
    expect(sendReceiptEmail).toHaveBeenCalledWith(
      'buyer@example.com',
      input.receipt,
      'Downtown',
      {
        address: null,
        phone: null,
        email: null,
        website: null,
      },
      'en',
      undefined,
    );
  });

  it('passes undefined for the gym name when the tenant lookup misses', async () => {
    const { service, sendReceiptEmail } = setup({ gymName: null });

    await service.sendReceipt(input);

    expect(sendReceiptEmail).toHaveBeenCalledWith(
      'buyer@example.com',
      input.receipt,
      undefined,
      {
        address: null,
        phone: null,
        email: null,
        website: null,
      },
      'en',
      undefined,
    );
  });

  it('forwards the gym’s business contact details so they print on the receipt', async () => {
    const { service, sendReceiptEmail } = setup({
      settings: {
        business: {
          address: '12 Rustaveli Ave',
          phone: '+995 322 00 00 00',
          email: 'hello@downtown.example',
          website: 'downtown.example',
        },
      },
    });

    await service.sendReceipt(input);

    expect(sendReceiptEmail).toHaveBeenCalledWith(
      'buyer@example.com',
      input.receipt,
      'Downtown',
      {
        address: '12 Rustaveli Ave',
        phone: '+995 322 00 00 00',
        email: 'hello@downtown.example',
        website: 'downtown.example',
      },
      'en',
      undefined,
    );
  });

  it("files the receipt in the member's history when the address is theirs", async () => {
    const { service, sendReceiptEmail } = setup({ staff: { userId: 'user-7' } as never });
    await service.sendReceipt(input);
    expect(sendReceiptEmail.mock.calls[0]?.[5 as never]).toEqual({
      gymId: 'gym-1',
      userId: 'user-7',
    });
  });

  it('reports delivered:false when email delivery is unconfigured', async () => {
    const { service } = setup({ delivered: false });

    expect(await service.sendReceipt(input)).toEqual({ delivered: false });
  });

  it('refuses to email a receipt when the gym has switched emailed receipts off', async () => {
    // The till hides the control, but a stale tab or a direct call still reaches here
    // — and "we do not email customers" is not a decision either may overrule.
    const { service, sendReceiptEmail } = setup({ settings: { receipt: { emailEnabled: false } } });

    await expect(service.sendReceipt(input)).rejects.toBeInstanceOf(BadRequestException);
    expect(sendReceiptEmail).not.toHaveBeenCalled();
  });

  it('still emails when only printed receipts are switched off', async () => {
    const { service, sendReceiptEmail } = setup({ settings: { receipt: { printEnabled: false } } });

    expect(await service.sendReceipt(input)).toEqual({ delivered: true });
    expect(sendReceiptEmail).toHaveBeenCalled();
  });
});

const saleInput: RecordPosSaleInput = {
  memberId: 'mem-1',
  receipt: {
    currency: 'USD',
    items: [
      { name: 'Protein bar', quantity: 2, unitPrice: 250, amount: 500 },
      { name: 'Towel', quantity: 1, unitPrice: 300, amount: 300 },
    ],
    subtotal: 800,
    discountTotal: 0,
    total: 800,
    paymentMethod: 'card',
    cashTendered: 0,
    changeDue: 0,
    memberName: 'Dana',
  },
};

describe('OrdersService.recordSale', () => {
  afterEach(() => vi.clearAllMocks());

  it('persists a PAID order with its lines and a CAPTURED payment in one transaction', async () => {
    const { service, orderCreate, paymentCreate } = setup();

    const result = await service.recordSale(saleInput);

    expect(result).toEqual({ orderId: 'order-1', paymentId: 'pay-1' });

    const orderArgs = orderCreate.mock.calls[0]![0] as {
      data: Record<string, unknown> & {
        items: { create: Array<{ label: string; amount: number; qty: number }> };
        statusEvents: { create: { status: string } };
      };
    };
    expect(orderArgs.data).toMatchObject({
      gymId: 'gym-1',
      total: 800,
      currency: 'USD',
      status: 'PAID',
      memberId: 'mem-1',
    });
    // Quantity is folded into the line label only when more than one was sold, but
    // the raw `qty` is recorded on each line (for refund restock) regardless.
    expect(orderArgs.data.items.create).toEqual([
      { label: 'Protein bar ×2', amount: 500, qty: 2, productVariantId: null, serviceId: null },
      { label: 'Towel', amount: 300, qty: 1, productVariantId: null, serviceId: null },
    ]);
    // The opening PAID transition is logged for the status timeline (T7.9). This
    // `setup()` has no authenticated caller, so the transition has no actor.
    expect(orderArgs.data.statusEvents.create).toEqual({ status: 'PAID', actor: null });

    const paymentArgs = paymentCreate.mock.calls[0]![0] as { data: Record<string, unknown> };
    expect(paymentArgs.data).toMatchObject({
      gymId: 'gym-1',
      orderId: 'order-1',
      amount: 800,
      status: 'CAPTURED',
      method: 'CARD',
      provider: 'pos',
    });
  });

  it('refuses a promo code from a caller without discount:apply (403)', async () => {
    const { service, orderCreate } = setup({ role: 'TRAINER' });

    await expect(service.recordSale({ ...saleInput, promoCode: 'SUMMER20' })).rejects.toMatchObject(
      { response: { code: 'INSUFFICIENT_PERMISSION' } },
    );
    expect(orderCreate).not.toHaveBeenCalled();
  });

  it('attributes the sale to the staff member who rang it', async () => {
    const { service, orderCreate, gymMemberFindFirst } = setup({
      userId: 'user-7',
      staff: { id: 'staff-7' },
    });

    await service.recordSale(saleInput);

    // Looked up by user id alone: the tenant extension injects the gym, so this
    // can never resolve a staff row belonging to another gym.
    expect(gymMemberFindFirst).toHaveBeenCalledWith({
      where: { userId: 'user-7' },
      select: { id: true },
    });
    const orderArgs = orderCreate.mock.calls[0]![0] as {
      data: Record<string, unknown> & { statusEvents: { create: Record<string, unknown> } };
    };
    // The staff row, not the user id: "sales by staff member" is a question about
    // this gym's roster.
    expect(orderArgs.data.soldById).toBe('staff-7');
    // The opening transition names the same operator, which it never used to.
    expect(orderArgs.data.statusEvents.create).toEqual({ status: 'PAID', actor: 'user-7' });
  });

  it('leaves the sale unattributed when the request carries no authenticated user', async () => {
    const { service, orderCreate, gymMemberFindFirst } = setup();

    await service.recordSale(saleInput);

    // No user to resolve, so the lookup is skipped entirely rather than run with
    // an undefined id.
    expect(gymMemberFindFirst).not.toHaveBeenCalled();
    const orderArgs = orderCreate.mock.calls[0]![0] as { data: Record<string, unknown> };
    expect(orderArgs.data.soldById).toBeNull();
  });

  it('leaves the sale unattributed when the caller holds no membership at this gym', async () => {
    const { service, orderCreate } = setup({ userId: 'user-7', staff: null });

    await service.recordSale(saleInput);

    // A null seller is the honest answer. Falling back to the user id would put a
    // value in the column that is not a staff row and would break the report's join.
    const orderArgs = orderCreate.mock.calls[0]![0] as { data: Record<string, unknown> };
    expect(orderArgs.data.soldById).toBeNull();
  });

  it('rejects a member-account sale with no member attached', async () => {
    const { service, orderCreate } = setup();

    await expect(
      service.recordSale({
        receipt: { ...saleInput.receipt, paymentMethod: 'member_account' },
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(orderCreate).not.toHaveBeenCalled();
  });

  it('refuses a sale settled by a method the gym has switched off', async () => {
    // Settings → Payments with Card off; the till would not offer the button, but a
    // stale tab or a direct API call still can — and must not get a sale through.
    const { service, orderCreate, paymentCreate } = setup({
      settings: { payments: { acceptCard: false } },
    });

    await expect(service.recordSale(saleInput)).rejects.toBeInstanceOf(BadRequestException);
    expect(orderCreate).not.toHaveBeenCalled();
    expect(paymentCreate).not.toHaveBeenCalled();
  });

  it('refuses before enrolling, so a blocked method never leaves a subscription behind', async () => {
    const { service, enrollMember } = setup({ settings: { payments: { acceptCard: false } } });

    await expect(service.recordSale({ ...saleInput, planId: 'plan-1' })).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(enrollMember).not.toHaveBeenCalled();
  });

  it('accepts a method the gym still has switched on', async () => {
    const { service, orderCreate, gymFindFirst } = setup({
      settings: { payments: { acceptCash: false, acceptCard: true } },
    });

    await service.recordSale(saleInput);

    expect(gymFindFirst).toHaveBeenCalledWith({
      where: { id: 'gym-1' },
      select: { settings: true },
    });
    expect(orderCreate).toHaveBeenCalled();
  });

  describe("with the gym's own payment methods", () => {
    const methods = [
      { id: 'pm_cash', name: 'Cash', kind: 'CASH', active: true },
      { id: 'pm_terminal', name: 'Front terminal', kind: 'CARD', active: true },
      { id: 'pm_balance', name: 'Gift balance', kind: 'MEMBER_ACCOUNT', active: true },
      { id: 'pm_old', name: 'Old terminal', kind: 'CARD', active: false },
      { id: 'pm_foreign', gymId: 'gym-2', name: 'Elsewhere', kind: 'CASH', active: true },
    ];

    it('records the chosen method and derives the payment kind from it', async () => {
      const { service, paymentCreate } = setup({ methods });

      await service.recordSale({
        ...saleInput,
        // The client's claim is ignored: the method's own kind decides.
        receipt: { ...saleInput.receipt, paymentMethod: 'cash' },
        gymPaymentMethodId: 'pm_terminal',
      });

      const paymentArgs = paymentCreate.mock.calls[0]![0] as { data: Record<string, unknown> };
      expect(paymentArgs.data).toMatchObject({ method: 'CARD', gymPaymentMethodId: 'pm_terminal' });
    });

    it("refuses another gym's method and a switched-off one", async () => {
      const { service, orderCreate } = setup({ methods });

      await expect(
        service.recordSale({ ...saleInput, gymPaymentMethodId: 'pm_foreign' }),
      ).rejects.toBeInstanceOf(BadRequestException);
      await expect(
        service.recordSale({ ...saleInput, gymPaymentMethodId: 'pm_old' }),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(orderCreate).not.toHaveBeenCalled();
    });

    it('keeps the member-account rules for a member-account method', async () => {
      const { service, orderCreate } = setup({ methods });

      await expect(
        service.recordSale({ ...saleInput, memberId: null, gymPaymentMethodId: 'pm_balance' }),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(orderCreate).not.toHaveBeenCalled();
    });

    it('still takes an older till that names only the kind, while that kind is on', async () => {
      const { service, paymentCreate } = setup({ methods });

      await service.recordSale(saleInput);

      const paymentArgs = paymentCreate.mock.calls[0]![0] as { data: Record<string, unknown> };
      expect(paymentArgs.data).toMatchObject({ method: 'CARD', gymPaymentMethodId: null });
    });
  });

  it('does not enrol anyone on an ordinary product sale', async () => {
    const { service, enrollMember } = setup();

    await service.recordSale(saleInput);

    expect(enrollMember).not.toHaveBeenCalled();
  });

  it('gives the member the pack the sale carries, tied to the same order', async () => {
    const { service, packCreate, orderCreate } = setup({
      pack: {
        id: 'pack-1',
        name: '10 with Sandro',
        sessionCount: 10,
        creditValidityDays: 60,
        serviceId: 'svc-1',
      },
    });

    await service.recordSale({ ...saleInput, packId: 'pack-1' });

    expect(orderCreate.mock.calls[0]![0]).toMatchObject({ data: { packageId: 'pack-1' } });
    expect(packCreate).toHaveBeenCalledTimes(1);
    expect(packCreate.mock.calls[0]![0]).toMatchObject({
      data: { orderId: 'order-1', serviceId: 'svc-1', totalCredits: 10, remainingCredits: 10 },
    });
  });

  it('takes no money for a pack that went off sale', async () => {
    const { service, orderCreate } = setup({ pack: null });
    await expect(service.recordSale({ ...saleInput, packId: 'pack-1' })).rejects.toThrow(
      'no longer on sale',
    );
    expect(orderCreate).not.toHaveBeenCalled();
  });

  it('enrols the member on the plan when the sale carries one', async () => {
    const { service, enrollMember, orderCreate } = setup();
    const plan = { name: 'Gold', quantity: 1, unitPrice: 800, amount: 800 };

    await service.recordSale({
      ...saleInput,
      receipt: { ...saleInput.receipt, items: [plan], discountTotal: 200, total: 600 },
      planId: 'plan-1',
    });

    expect(enrollMember).toHaveBeenCalledWith('mem-1', 'plan-1', {
      renewFrom: undefined,
      startDate: undefined,
      charged: 600,
    });
    expect(orderCreate).toHaveBeenCalled();
  });

  it('ties the membership invoice to the order, then announces the payment', async () => {
    const { service, invoiceUpdateMany, dispatchForGym } = setup();

    await service.recordSale({ ...saleInput, planId: 'plan-1' });

    expect(invoiceUpdateMany).toHaveBeenCalledWith({
      where: { id: 'inv-1' },
      data: { orderId: 'order-1' },
    });
    expect(dispatchForGym).toHaveBeenCalledWith('gym-1', 'payment_received', {
      entityId: 'inv-1',
      entityType: 'invoice',
    });
  });

  it('sells a free trial, which has no invoice to tie', async () => {
    const enrollMember = vi.fn().mockResolvedValue({ ...SOLD, invoice: null });
    const { service, invoiceUpdateMany, orderCreate } = setup({ enrollMember });

    await service.recordSale({ ...saleInput, planId: 'plan-1' });

    expect(orderCreate).toHaveBeenCalled();
    expect(invoiceUpdateMany).not.toHaveBeenCalled();
  });

  it('refuses an archived service before the member is enrolled', async () => {
    const { service, enrollMember } = setup({ services: [{ id: 'svc-1', status: 'ARCHIVED' }] });
    const line = { ...saleInput.receipt.items[0]!, productId: null, serviceId: 'svc-1' };

    await expect(
      service.recordSale({
        ...saleInput,
        receipt: { ...saleInput.receipt, items: [...saleInput.receipt.items, line] },
        planId: 'plan-1',
      }),
    ).rejects.toThrow('archived');
    expect(enrollMember).not.toHaveBeenCalled();
  });

  it('enrols before taking the money, so a refused enrolment leaves no payment', async () => {
    const enrollMember = vi.fn().mockRejectedValue(new Error('ALREADY_SUBSCRIBED'));
    const { service, orderCreate, paymentCreate } = setup({ enrollMember });

    await expect(service.recordSale({ ...saleInput, planId: 'plan-1' })).rejects.toThrow(
      'ALREADY_SUBSCRIBED',
    );
    // The drawer never opened for a membership that could not be created.
    expect(orderCreate).not.toHaveBeenCalled();
    expect(paymentCreate).not.toHaveBeenCalled();
  });

  it('refuses a membership sale with no member to enrol', async () => {
    const { service, enrollMember, orderCreate } = setup();

    await expect(
      service.recordSale({ receipt: saleInput.receipt, planId: 'plan-1' }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(enrollMember).not.toHaveBeenCalled();
    expect(orderCreate).not.toHaveBeenCalled();
  });
});

describe('membershipCharge', () => {
  const line = (name: string, amount: number, ids = {}) => ({
    name,
    quantity: 1,
    unitPrice: amount,
    amount,
    ...ids,
  });

  it('takes the cart discount off the membership', () => {
    expect(membershipCharge([line('Gold', 50000)], 45000)).toBe(45000);
  });

  it('leaves out what was sold with it and shares the discount between them', () => {
    const lines = [line('Card', 2000, { productId: 'p1' }), line('Gold', 18000)];
    expect(membershipCharge(lines, 20000)).toBe(18000);
    expect(membershipCharge(lines, 10000)).toBe(9000);
  });

  it('does not take a pack of sessions for the membership', () => {
    const lines = [line('10 sessions', 30000), line('Gold', 18000)];
    expect(membershipCharge(lines, 48000, '10 sessions')).toBe(18000);
  });

  it('is nothing for a sale given away, and unknown without a membership line', () => {
    expect(membershipCharge([line('Gold', 0)], 0)).toBe(0);
    expect(membershipCharge([line('Card', 2000, { productId: 'p1' })], 2000)).toBeUndefined();
  });
});

describe('OrdersService.recordSale — service lines', () => {
  afterEach(() => vi.clearAllMocks());

  const serviceLine = {
    name: 'Massage',
    quantity: 2,
    unitPrice: 8000,
    amount: 16000,
    productId: null,
    variantIndex: null,
    serviceId: 'svc-1',
  };

  it('records the service on the order item and skips stock', async () => {
    const { service, orderCreate } = setup({ services: [{ id: 'svc-1', status: 'ACTIVE' }] });

    await service.recordSale({
      ...saleInput,
      memberId: null,
      receipt: {
        ...saleInput.receipt,
        items: [serviceLine],
        subtotal: 16000,
        discountTotal: 0,
        total: 16000,
      },
    });

    const orderArgs = orderCreate.mock.calls[0]![0] as {
      data: { items: { create: Array<Record<string, unknown>> } };
    };
    const items = orderArgs.data.items.create;
    expect(items).toContainEqual(
      expect.objectContaining({
        label: 'Massage ×2',
        amount: 16000,
        qty: 2,
        serviceId: 'svc-1',
        productVariantId: null,
      }),
    );
  });

  it('refuses an archived service', async () => {
    const { service } = setup({ services: [{ id: 'svc-1', status: 'ARCHIVED' }] });

    await expect(
      service.recordSale({
        ...saleInput,
        memberId: null,
        receipt: {
          ...saleInput.receipt,
          items: [serviceLine],
          subtotal: 16000,
          discountTotal: 0,
          total: 16000,
        },
      }),
    ).rejects.toMatchObject({ response: { code: 'SERVICE_ARCHIVED' } });
  });

  it('refuses a service from another gym or that does not exist', async () => {
    const { service } = setup({ services: [] });

    await expect(
      service.recordSale({
        ...saleInput,
        memberId: null,
        receipt: {
          ...saleInput.receipt,
          items: [serviceLine],
          subtotal: 16000,
          discountTotal: 0,
          total: 16000,
        },
      }),
    ).rejects.toMatchObject({ response: { code: 'SERVICE_NOT_FOUND' } });
  });
});

// ── The till's stock draw-down ────────────────────────────────────────────────
//
// A sale across the counter moves inventory exactly like one through the online
// shop. Before this, the till recorded only money: the day's takings reconciled
// while the shelves silently disagreed with the catalogue.

/** A till sale of two units of one catalogue product, sold at its base position. */
const stockSaleInput: RecordPosSaleInput = {
  memberId: null,
  receipt: {
    currency: 'USD',
    items: [
      {
        name: 'Protein bar',
        quantity: 2,
        unitPrice: 250,
        amount: 500,
        productId: 'p1',
        variantIndex: null,
      },
    ],
    subtotal: 500,
    discountTotal: 0,
    total: 500,
    paymentMethod: 'cash',
    cashTendered: 500,
    changeDue: 0,
  },
};

describe('OrdersService.recordSale — stock', () => {
  afterEach(() => vi.clearAllMocks());

  it('draws the sold units off the SELLING branch, and the roll-up by the same delta', async () => {
    const { service, productUpdate, branchStock } = setup({
      productFindMany: [{ id: 'p1', variants: [], stock: 10 }],
    });

    await service.recordSale(stockSaleInput);

    // The branch's own shelf is where the units actually leave from…
    expect(branchStock.rows.get('p1')!.stock).toBe(8);
    const claim = branchStock.updateMany.mock.calls[0]![0];
    expect(claim.where).toMatchObject({ locationId: 'loc-1', stock: { gte: 2 } });
    expect(claim.data).toEqual({ stock: { decrement: 2 } });
    // …and the gym-wide roll-up follows it by exactly the delta that landed.
    const updateArgs = productUpdate.mock.calls[0]![0] as { data: { stock: unknown } };
    expect(updateArgs.data.stock).toEqual({ increment: -2 });
  });

  it('falls back to the default branch when the order names none', async () => {
    // An online DELIVERY records an address, not a branch — but something still
    // physically left a shelf, so the units come off the gym's default branch and
    // the ledger says so out loud rather than silently skipping the draw-down.
    const { service, defaultLocationFindFirst, branchStock } = setup({
      productFindMany: [{ id: 'p1', variants: [], stock: 10 }],
      orderLocationId: null,
    });

    await service.recordSale(stockSaleInput);

    expect(defaultLocationFindFirst).toHaveBeenCalled();
    expect(branchStock.updateMany.mock.calls[0]![0].where.locationId).toBe('loc-default');
  });

  it('sells through a branch that has no stock row, moving and recording nothing', async () => {
    // The Stage 4 migration leaves every non-default branch empty until an operator
    // has walked it. Refusing the sale would break that till on deploy morning; a
    // negative count is foreign to every reader downstream. So the sale completes,
    // the shelf stays unrecorded, and the roll-up is untouched — which is what keeps
    // it equal to the sum of the branch rows.
    const { service, productUpdate, movementCreateMany, paymentCreate, branchStock } = setup({
      productFindMany: [{ id: 'p1', variants: [], stock: 10 }],
    });
    branchStock.rows.delete('p1');

    await service.recordSale(stockSaleInput);

    expect(paymentCreate).toHaveBeenCalled();
    expect(productUpdate).not.toHaveBeenCalled();
    expect(movementCreateMany).not.toHaveBeenCalled();
    expect(branchStock.rows.has('p1')).toBe(false);
  });

  it('draws down only the sold size at the selling branch and the roll-up', async () => {
    const variants = ['S', 'M', 'L', 'XL'].map((name, index) => ({
      name,
      sku: `SHRT-${name}`,
      priceAmount: null,
      stock: [15, 25, 30, 10][index]!,
    }));
    const ctx = setup({ productFindMany: [{ id: 'p1', variants, stock: null }] });
    ctx.branchStock.rows.set('p1', { stock: null, variants: [4, 7, 9, 2] });
    await ctx.service.recordSale({
      ...stockSaleInput,
      receipt: {
        ...stockSaleInput.receipt,
        items: [{ ...stockSaleInput.receipt.items[0]!, variantIndex: 1 }],
      },
    });
    expect(ctx.branchStock.rows.get('p1')!.variants).toEqual([4, 5, 9, 2]);
    expect(ctx.branchStock.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { gymId: 'gym-1', productId: 'p1', locationId: 'loc-1' },
      }),
    );
    expect(ctx.productFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { gymId: 'gym-1', id: { in: ['p1'] } },
      }),
    );
    expect(ctx.productUpdate).toHaveBeenCalledWith({
      where: { id: 'p1' },
      data: {
        variants: variants.map((variant, index) =>
          index === 1 ? { ...variant, stock: 23 } : variant,
        ),
      },
    });
    expect(ctx.movementCreateMany).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({
          gymId: 'gym-1',
          locationId: 'loc-1',
          variantIndex: 1,
          delta: -2,
          resultingStock: 5,
        }),
      ],
    });
  });

  it('records a SALE movement tied to the order, so the count is explained', async () => {
    const { service, movementCreateMany } = setup({
      productFindMany: [{ id: 'p1', variants: [], stock: 10 }],
    });

    await service.recordSale(stockSaleInput);

    const args = movementCreateMany.mock.calls[0]![0] as { data: unknown[] };
    expect(args.data).toEqual([
      {
        gymId: 'gym-1',
        productId: 'p1',
        locationId: 'loc-1',
        variantIndex: null,
        variantLabel: '',
        delta: -2,
        resultingStock: 8,
        reason: 'SALE',
        orderId: 'order-1',
      },
    ]);
  });

  it('stamps the sold position on the order line, so a refund can restock it', async () => {
    const { service, orderCreate } = setup({
      productFindMany: [{ id: 'p1', variants: [], stock: 10 }],
    });

    await service.recordSale(stockSaleInput);

    const orderArgs = orderCreate.mock.calls[0]![0] as {
      data: { items: { create: Array<{ productVariantId: string | null }> } };
    };
    expect(orderArgs.data.items.create[0]!.productVariantId).toBe('p1:base');
  });

  it('leaves stock alone for a membership line — a plan owns no shelf', async () => {
    const { service, productFindMany, productUpdate } = setup();

    await service.recordSale(saleInput);

    expect(productFindMany).not.toHaveBeenCalled();
    expect(productUpdate).not.toHaveBeenCalled();
  });

  it('leaves an untracked product alone rather than starting it at zero', async () => {
    const { service, productUpdate, movementCreateMany } = setup({
      productFindMany: [{ id: 'p1', variants: [], stock: null }],
    });

    await service.recordSale(stockSaleInput);

    expect(productUpdate).not.toHaveBeenCalled();
    expect(movementCreateMany).not.toHaveBeenCalled();
  });

  it('completes an oversold sale, landing the position at zero', async () => {
    // The goods are already in the customer's hands — the till must not refuse a
    // sale because the count was wrong. The ledger records the units that existed.
    const { service, productUpdate, movementCreateMany, paymentCreate } = setup({
      productFindMany: [{ id: 'p1', variants: [], stock: 1 }],
    });

    await service.recordSale(stockSaleInput);

    const updateArgs = productUpdate.mock.calls[0]![0] as { data: { stock: unknown } };
    expect(updateArgs.data.stock).toEqual({ increment: -1 });
    const movements = movementCreateMany.mock.calls[0]![0] as { data: Array<{ delta: number }> };
    expect(movements.data[0]!.delta).toBe(-1);
    expect(paymentCreate).toHaveBeenCalled();
  });
});

describe('OrdersService.reconcile', () => {
  afterEach(() => vi.clearAllMocks());

  it('aggregates the day’s captured payments by method into the report', async () => {
    const { service, groupBy } = setup({
      settings: { locale: { currency: 'GEL', timezone: 'Asia/Tbilisi' } },
      grouped: [
        { method: 'CASH', _sum: { amount: 1500 }, _count: { _all: 3 } },
        { method: 'CARD', _sum: { amount: 4000 }, _count: { _all: 2 } },
      ],
    });

    const report = await service.reconcile({ date: '2026-06-07' });

    expect(report.currency).toBe('GEL');
    expect(report.date).toBe('2026-06-07');
    expect(report.expectedCash).toBe(1500);
    expect(report.grossTotal).toBe(5500);
    expect(report.salesCount).toBe(5);
    expect(report.methods.map((m) => m.method)).toEqual([
      'cash',
      'card',
      'bank_transfer',
      'member_account',
    ]);

    // The groupBy is constrained to captured payments inside the day window.
    const args = groupBy.mock.calls[0]![0] as {
      where: { status: string; createdAt: { gte: Date; lt: Date } };
    };
    expect(args.where.status).toBe('CAPTURED');
    expect(args.where.createdAt.lt.getTime() - args.where.createdAt.gte.getTime()).toBe(
      24 * 60 * 60 * 1000,
    );
  });

  // A till belongs to a branch: each site counts its own drawer, so a pooled
  // gym-wide `expectedCash` is a figure nobody can check against real notes. The
  // branch reaches the payment through its order — `Payment` carries no
  // `locationId` of its own yet.
  // Stage 5 turned this from a relation hop into an equality on the payment's own
  // column. Inverted rather than deleted — the property is still "one branch's
  // drawer, and the day window and capture filter survive alongside it".
  it('scopes the count to one branch on the payment’s own column', async () => {
    const { service, groupBy } = setup({
      settings: { locale: { currency: 'GEL', timezone: 'Asia/Tbilisi' } },
      grouped: [{ method: 'CASH', _sum: { amount: 900 }, _count: { _all: 2 } }],
    });

    const report = await service.reconcile({ date: '2026-06-07', locationId: 'loc-2' });

    expect(report.expectedCash).toBe(900);
    const args = groupBy.mock.calls[0]![0] as {
      where: {
        status: string;
        createdAt: { gte: Date; lt: Date };
        order?: unknown;
        locationId?: string;
      };
    };
    expect(args.where.locationId).toBe('loc-2');
    // No join: `(gymId, locationId, createdAt)` is exactly this grouping's shape.
    expect(args.where).not.toHaveProperty('order');
    // The day window and the capture filter still apply — the branch narrows, it
    // does not replace.
    expect(args.where.status).toBe('CAPTURED');
    expect(args.where.createdAt.lt.getTime() - args.where.createdAt.gte.getTime()).toBe(
      24 * 60 * 60 * 1000,
    );
  });

  it('pools every branch when no location is given', async () => {
    const { service, groupBy } = setup({ settings: null, grouped: [] });

    await service.reconcile({ date: '2026-06-07' });

    const args = groupBy.mock.calls[0]![0] as { where: Record<string, unknown> };
    expect(args.where).not.toHaveProperty('order');
  });

  it('falls back to default locale when the gym has no settings', async () => {
    const { service } = setup({ settings: null, grouped: [] });

    const report = await service.reconcile({ date: '2026-06-07' });

    expect(report.grossTotal).toBe(0);
    expect(report.methods).toHaveLength(4);
    expect(report.currency).toHaveLength(3);
  });
});

describe('utcDayRange', () => {
  it('spans local midnight to local midnight for a positive-offset zone', () => {
    const { gte, lt } = utcDayRange('2026-06-07', 'Asia/Tbilisi');
    // Tbilisi is UTC+4 year-round, so local midnight is 20:00 UTC the day before.
    expect(gte.toISOString()).toBe('2026-06-06T20:00:00.000Z');
    expect(lt.toISOString()).toBe('2026-06-07T20:00:00.000Z');
  });

  it('treats UTC as a midnight-to-midnight window', () => {
    const { gte, lt } = utcDayRange('2026-06-07', 'UTC');
    expect(gte.toISOString()).toBe('2026-06-07T00:00:00.000Z');
    expect(lt.toISOString()).toBe('2026-06-08T00:00:00.000Z');
  });
});

// ── Admin order management (T7.9) ──────────────────────────────────────────

/**
 * A mock tenant-scoped Prisma client for the admin order management methods.
 * Each model method is a spy seeded from `over`, and `$transaction` runs its
 * callback against the same mock so the refund flow can be exercised end-to-end.
 */
function adminSetup(over?: {
  orderFindMany?: unknown[];
  orderCount?: number;
  orderFindFirst?: unknown;
  orderAggregate?: { _sum: { total: number | null } };
  paymentAggregate?: { _sum: { refundedAmount: number | null } };
  productFindMany?: unknown[];
  /** The caller's staff row at this gym; pass `null` for a caller with none. */
  staff?: { id: string } | null;
  /** The invoice raised for the order, if any (`refund_issued` logs against it). */
  invoice?: { id: string } | null;
}) {
  const orderFindMany = vi.fn((_args: unknown) => Promise.resolve(over?.orderFindMany ?? []));
  const orderCount = vi.fn((_args: unknown) => Promise.resolve(over?.orderCount ?? 0));
  const orderFindFirst = vi.fn((_args: unknown) => Promise.resolve(over?.orderFindFirst ?? null));
  const orderAggregate = vi.fn((_args: unknown) =>
    Promise.resolve(over?.orderAggregate ?? { _sum: { total: null } }),
  );
  const paymentAggregate = vi.fn((_args: unknown) =>
    Promise.resolve(over?.paymentAggregate ?? { _sum: { refundedAmount: null } }),
  );
  const orderUpdate = vi.fn((_args: unknown) => Promise.resolve({ id: 'order-1' }));
  const refundCreate = vi.fn((_args: unknown) => Promise.resolve({ id: 'refund-1' }));
  const paymentUpdate = vi.fn((_args: unknown) => Promise.resolve({ id: 'pay-1' }));
  // The refund claim, modelled the way the database performs it: the conditional
  // `updateMany` admits the refund only while the capture still has room, and the
  // read that follows reports what the column actually holds afterwards. Modelling
  // it — rather than answering a flat `{ count: 1 }` — keeps this spec honest about
  // which branch the service takes. Only the integration spec can prove the claim
  // is *atomic*; this one proves the service asks for it correctly.
  const capture = (over?.orderFindFirst as { payment?: { refundedAmount?: number } } | undefined)
    ?.payment;
  let refunded = capture?.refundedAmount ?? 0;
  const paymentUpdateMany = vi.fn(
    (args: {
      where: { refundedAmount?: { lte: number } };
      data: { refundedAmount: { increment: number } };
    }) => {
      const ceiling = args.where.refundedAmount?.lte;
      if (ceiling !== undefined && refunded > ceiling) {
        return Promise.resolve({ count: 0 });
      }
      refunded += args.data.refundedAmount.increment;
      return Promise.resolve({ count: 1 });
    },
  );
  const paymentFindFirst = vi.fn((_args: unknown) => Promise.resolve({ refundedAmount: refunded }));
  const statusEventCreate = vi.fn((_args: unknown) => Promise.resolve({ id: 'evt-1' }));
  const productFindMany = vi.fn((_args: unknown) => Promise.resolve(over?.productFindMany ?? []));
  const productUpdate = vi.fn((_args: unknown) => Promise.resolve({ id: 'p1' }));
  const movementCreateMany = vi.fn((_args: unknown) => Promise.resolve({ count: 1 }));

  const tx = {
    order: { findFirst: orderFindFirst, update: orderUpdate },
    refund: { create: refundCreate },
    payment: {
      update: paymentUpdate,
      updateMany: paymentUpdateMany,
      findFirst: paymentFindFirst,
    },
    orderStatusEvent: { create: statusEventCreate },
    location: { findFirst: vi.fn((_args: unknown) => Promise.resolve({ id: 'loc-default' })) },
    product: { findMany: productFindMany, update: productUpdate },
    productStock: branchStockStore(over?.productFindMany ?? []),
    stockMovement: { createMany: movementCreateMany },
  };
  const $transaction = vi.fn((cb: (client: typeof tx) => unknown) => cb(tx));

  const email = {} as unknown as EmailService;
  const tenant = { gymId: 'gym-1', userId: 'user-1', role: 'OWNER' } as unknown as TenantContext;
  const gymMemberFindFirst = vi.fn((_args: unknown) =>
    Promise.resolve(over?.staff === undefined ? { id: 'staff-1' } : over.staff),
  );
  const prisma = {
    client: {
      order: {
        findMany: orderFindMany,
        count: orderCount,
        findFirst: orderFindFirst,
        aggregate: orderAggregate,
      },
      gymMember: { findFirst: gymMemberFindFirst },
      payment: { aggregate: paymentAggregate },
      invoice: { findFirst: vi.fn(() => Promise.resolve(over?.invoice ?? null)) },
      $transaction,
    },
  } as unknown as TenantPrismaService;

  const enrollment = enrollmentStub();
  const { automation, dispatchForGym } = automationStub();
  return {
    dispatchForGym,
    service: new OrdersService(
      email,
      tenant,
      prisma,
      loyaltyStub(),
      enrollment,
      promoStub(),
      automation,
    ),
    gymMemberFindFirst,
    orderFindMany,
    orderCount,
    orderFindFirst,
    orderAggregate,
    paymentAggregate,
    orderUpdate,
    refundCreate,
    paymentUpdate,
    paymentUpdateMany,
    statusEventCreate,
    productFindMany,
    productUpdate,
    movementCreateMany,
  };
}

/** A roster row record as the scoped select returns it (Date `createdAt`). */
function orderRecord(over?: Partial<Record<string, unknown>>) {
  return {
    id: 'order-1',
    status: 'PAID',
    total: 1000,
    currency: 'USD',
    memberId: 'mem-1',
    customerName: null,
    fulfillment: 'PICKUP',
    deliveryAddress: null,
    createdAt: new Date('2026-06-07T10:00:00.000Z'),
    location: { name: 'Vake' },
    payment: { provider: 'pos', method: 'CARD', refundedAmount: 0 },
    _count: { items: 2 },
    ...over,
  };
}

describe('OrdersService.listOrders', () => {
  afterEach(() => vi.clearAllMocks());

  it('maps rows to admin order rows and derives the channel from the payment provider', async () => {
    const { service } = adminSetup({
      orderFindMany: [
        orderRecord({ payment: { provider: 'pos', method: 'CASH', refundedAmount: 0 } }),
        orderRecord({
          id: 'order-2',
          payment: { provider: 'stub', method: 'CARD', refundedAmount: 200 },
        }),
        orderRecord({ id: 'order-3', payment: null }),
      ],
      orderCount: 3,
    });

    const result = await service.listOrders({ page: 1, limit: 20 });

    expect(result.total).toBe(3);
    expect(result.data.map((row) => row.channel)).toEqual(['POS', 'ONLINE', 'ONLINE']);
    expect(result.data[0]!.paymentMethod).toBe('cash');
    expect(result.data[1]!.refundedAmount).toBe(200);
    expect(result.data[2]!.paymentMethod).toBeNull();
    expect(result.data[0]!.itemCount).toBe(2);
  });

  it('filters POS by a pos provider and applies the date range + pagination', async () => {
    const { service, orderFindMany } = adminSetup();

    await service.listOrders({
      page: 2,
      limit: 10,
      channel: 'POS',
      status: 'PAID',
      memberId: 'mem-9',
      from: new Date('2026-06-01T00:00:00.000Z'),
      to: new Date('2026-06-30T23:59:59.999Z'),
    });

    const args = orderFindMany.mock.calls[0]![0] as {
      where: Record<string, unknown> & { createdAt?: { gte?: Date; lte?: Date } };
      skip: number;
      take: number;
    };
    expect(args.where.payment).toEqual({ is: { provider: 'pos' } });
    expect(args.where.status).toBe('PAID');
    expect(args.where.memberId).toBe('mem-9');
    expect(args.where.createdAt?.gte?.toISOString()).toBe('2026-06-01T00:00:00.000Z');
    expect(args.skip).toBe(10);
    expect(args.take).toBe(10);
  });

  it('filters ONLINE as the negation of a pos payment', async () => {
    const { service, orderFindMany } = adminSetup();

    await service.listOrders({ page: 1, limit: 20, channel: 'ONLINE' });

    const args = orderFindMany.mock.calls[0]![0] as { where: { NOT?: unknown } };
    expect(args.where.NOT).toEqual({ payment: { is: { provider: 'pos' } } });
  });

  // The sale is attributed at the till, so the order's own `locationId` is the
  // authoritative branch — plain equality, no relation hop and no NULL bucket.
  it('narrows the roster to one branch by the order’s own locationId', async () => {
    const { service, orderFindMany, orderCount, orderAggregate, paymentAggregate } = adminSetup();

    await service.listOrders({ page: 1, limit: 20, locationId: 'loc-2' });

    const args = orderFindMany.mock.calls[0]![0] as { where: { locationId?: string } };
    expect(args.where.locationId).toBe('loc-2');
    // The summary tiles span the filter, so the count and both aggregates have to
    // carry the branch too — otherwise the totals contradict the rows shown.
    expect(orderCount).toHaveBeenCalledWith({ where: { locationId: 'loc-2' } });
    expect(orderAggregate).toHaveBeenCalledWith({
      where: { locationId: 'loc-2' },
      _sum: { total: true },
    });
    expect(paymentAggregate).toHaveBeenCalledWith({
      where: { order: { locationId: 'loc-2' } },
      _sum: { refundedAmount: true },
    });
  });

  it('leaves the roster gym-wide when no branch is selected', async () => {
    const { service, orderFindMany } = adminSetup();

    await service.listOrders({ page: 1, limit: 20 });

    const args = orderFindMany.mock.calls[0]![0] as { where: Record<string, unknown> };
    expect(args.where).not.toHaveProperty('locationId');
  });

  // The roster names the branch each sale was rung up at. It is projected by a
  // one-hop relation select on the *same* findMany — not a follow-up read per row
  // — so pinning the select shape here is what keeps it from regressing into an
  // N+1. Only `name` is pulled: the rest of a Location is dead weight in a table.
  it('projects the branch name through a one-hop select on the roster query', async () => {
    const { service, orderFindMany } = adminSetup({
      orderFindMany: [orderRecord({ location: { name: 'Vake' } })],
      orderCount: 1,
    });

    const result = await service.listOrders({ page: 1, limit: 20 });

    const args = orderFindMany.mock.calls[0]![0] as {
      select: { location?: unknown };
      include?: unknown;
    };
    expect(args.select.location).toEqual({ select: { name: true } });
    // One query, not one per row: the branch rides along on the list read.
    expect(orderFindMany).toHaveBeenCalledTimes(1);
    expect(result.data[0]!.locationName).toBe('Vake');
  });

  it('reports a sale with no branch as a null locationName, not an empty string', async () => {
    const { service } = adminSetup({
      orderFindMany: [orderRecord({ location: null })],
      orderCount: 1,
    });

    const result = await service.listOrders({ page: 1, limit: 20 });

    expect(result.data[0]!.locationName).toBeNull();
  });

  it('summarises the whole filtered set — gross, refunded, net and currency', async () => {
    const { service, orderAggregate, paymentAggregate } = adminSetup({
      orderCount: 42,
      orderAggregate: { _sum: { total: 128_000 } },
      paymentAggregate: { _sum: { refundedAmount: 5_500 } },
      orderFindFirst: { currency: 'GEL' },
    });

    const result = await service.listOrders({ page: 1, limit: 20, status: 'PAID' });

    expect(result.summary).toEqual({
      orderCount: 42,
      grossTotal: 128_000,
      refundedTotal: 5_500,
      netTotal: 122_500,
      currency: 'GEL',
    });
    // The summary spans the filter, not the page: no skip/take on the aggregates,
    // and the refund sum reaches through the matching orders' payments.
    expect(orderAggregate).toHaveBeenCalledWith({
      where: { status: 'PAID' },
      _sum: { total: true },
    });
    expect(paymentAggregate).toHaveBeenCalledWith({
      where: { order: { status: 'PAID' } },
      _sum: { refundedAmount: true },
    });
  });

  it('zeroes the summary and falls back to GEL when no order matches', async () => {
    const { service } = adminSetup({ orderCount: 0 });

    const result = await service.listOrders({ page: 1, limit: 20 });

    expect(result.summary).toEqual({
      orderCount: 0,
      grossTotal: 0,
      refundedTotal: 0,
      netTotal: 0,
      currency: 'GEL',
    });
  });
});

describe('OrdersService.getOrder', () => {
  afterEach(() => vi.clearAllMocks());

  it('404s an unknown order', async () => {
    const { service } = adminSetup({ orderFindFirst: null });
    await expect(service.getOrder('missing')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('projects items, payments, refunds and the status timeline from the event log', async () => {
    const { service } = adminSetup({
      orderFindFirst: {
        ...orderRecord({ fulfillment: 'DELIVERY', deliveryAddress: '1 Main St' }),
        items: [{ id: 'i1', label: 'Towel', amount: 300, productVariantId: 'p1:0', qty: 1 }],
        payment: {
          id: 'pay-1',
          amount: 1000,
          currency: 'USD',
          status: 'CAPTURED',
          method: 'CARD',
          provider: 'pos',
          refundedAmount: 0,
          createdAt: new Date('2026-06-07T10:00:00.000Z'),
        },
        refunds: [],
        statusEvents: [
          { status: 'PAID', at: new Date('2026-06-07T10:00:00.000Z') },
          { status: 'REFUNDED', at: new Date('2026-06-08T09:00:00.000Z') },
        ],
      },
    });

    const detail = await service.getOrder('order-1');

    expect(detail.items).toHaveLength(1);
    expect(detail.payments).toHaveLength(1);
    expect(detail.payments[0]!.method).toBe('card');
    expect(detail.statusTimeline.map((e) => e.status)).toEqual(['PAID', 'REFUNDED']);
    expect(detail.fulfillment).toBe('DELIVERY');
    expect(detail.deliveryAddress).toBe('1 Main St');
  });

  it('synthesises a single timeline entry when no events were logged', async () => {
    const { service } = adminSetup({
      orderFindFirst: {
        ...orderRecord({ status: 'PAID' }),
        items: [],
        payment: null,
        refunds: [],
        statusEvents: [],
      },
    });

    const detail = await service.getOrder('order-1');

    expect(detail.statusTimeline).toEqual([{ status: 'PAID', at: '2026-06-07T10:00:00.000Z' }]);
    expect(detail.payments).toEqual([]);
  });
});

describe('OrdersService.refundOrder', () => {
  afterEach(() => vi.clearAllMocks());

  it('rejects an amount over the net paid figure with 422 EXCEEDS_PAID_AMOUNT', async () => {
    const { service, refundCreate } = adminSetup({
      orderFindFirst: {
        id: 'order-1',
        status: 'PAID',
        payment: { id: 'pay-1', amount: 1000, refundedAmount: 200 },
        items: [],
      },
    });

    let caught: unknown;
    await service
      .refundOrder('order-1', { amount: 801, reason: 'x', restockItems: false })
      .catch((error) => {
        caught = error;
      });

    expect(caught).toBeInstanceOf(UnprocessableEntityException);
    expect((caught as UnprocessableEntityException).getResponse()).toMatchObject({
      code: 'EXCEEDS_PAID_AMOUNT',
    });
    expect(refundCreate).not.toHaveBeenCalled();
  });

  it('422s an order with no captured payment to refund', async () => {
    const { service } = adminSetup({
      orderFindFirst: { id: 'order-1', status: 'PENDING', payment: null, items: [] },
    });

    await expect(
      service.refundOrder('order-1', { amount: 100, reason: 'x', restockItems: false }),
    ).rejects.toBeInstanceOf(UnprocessableEntityException);
  });

  it('records a full refund, flips the payment + order to REFUNDED, and logs the transition', async () => {
    const {
      service,
      refundCreate,
      paymentUpdate,
      paymentUpdateMany,
      orderUpdate,
      statusEventCreate,
    } = adminSetup({
      orderFindFirst: {
        id: 'order-1',
        status: 'PAID',
        payment: { id: 'pay-1', amount: 1000, refundedAmount: 0 },
        items: [],
      },
    });

    const result = await service.refundOrder('order-1', {
      amount: 1000,
      reason: 'Returned',
      restockItems: false,
    });

    expect(result).toEqual({ refundId: 'refund-1' });
    expect(refundCreate.mock.calls[0]![0]).toMatchObject({
      data: { gymId: 'gym-1', orderId: 'order-1', paymentId: 'pay-1', amount: 1000 },
    });
    // The money moves by claim, bounded by the room the capture had left …
    expect(paymentUpdateMany.mock.calls[0]![0]).toMatchObject({
      where: { id: 'pay-1', refundedAmount: { lte: 0 } },
      data: { refundedAmount: { increment: 1000 } },
    });
    // … and the status flip is a separate decision, taken on the settled figure.
    expect(paymentUpdate.mock.calls[0]![0]).toMatchObject({ data: { status: 'REFUNDED' } });
    expect(orderUpdate.mock.calls[0]![0]).toMatchObject({ data: { status: 'REFUNDED' } });
    expect(statusEventCreate.mock.calls[0]![0]).toMatchObject({
      data: { status: 'REFUNDED', actor: 'user-1' },
    });
  });

  it('records the operator on the refund row itself', async () => {
    const { service, refundCreate, gymMemberFindFirst } = adminSetup({
      orderFindFirst: {
        id: 'order-1',
        status: 'PAID',
        payment: { id: 'pay-1', amount: 1000, refundedAmount: 0 },
        items: [],
      },
    });

    await service.refundOrder('order-1', { amount: 1000, reason: 'Returned', restockItems: false });

    expect(gymMemberFindFirst).toHaveBeenCalledWith({
      where: { userId: 'user-1' },
      select: { id: true },
    });
    expect(refundCreate.mock.calls[0]![0]).toMatchObject({ data: { processedById: 'staff-1' } });
  });

  it('records the operator on a PARTIAL refund, which logs no status event to carry one', async () => {
    const { service, refundCreate, statusEventCreate } = adminSetup({
      orderFindFirst: {
        id: 'order-1',
        status: 'PAID',
        payment: { id: 'pay-1', amount: 1000, refundedAmount: 0 },
        items: [],
      },
    });

    await service.refundOrder('order-1', { amount: 400, reason: 'Partial', restockItems: false });

    // This is the case the order-level status event could never cover: a partial
    // refund writes no transition, so before this the operator was unrecorded.
    expect(statusEventCreate).not.toHaveBeenCalled();
    expect(refundCreate.mock.calls[0]![0]).toMatchObject({ data: { processedById: 'staff-1' } });
  });

  it('leaves the refund unattributed when the caller holds no membership at this gym', async () => {
    const { service, refundCreate } = adminSetup({
      staff: null,
      orderFindFirst: {
        id: 'order-1',
        status: 'PAID',
        payment: { id: 'pay-1', amount: 1000, refundedAmount: 0 },
        items: [],
      },
    });

    await service.refundOrder('order-1', { amount: 400, reason: 'Partial', restockItems: false });

    expect(refundCreate.mock.calls[0]![0]).toMatchObject({ data: { processedById: null } });
  });

  it('leaves a partial refund PAID without a status event', async () => {
    const { service, paymentUpdate, paymentUpdateMany, orderUpdate, statusEventCreate } =
      adminSetup({
        orderFindFirst: {
          id: 'order-1',
          status: 'PAID',
          payment: { id: 'pay-1', amount: 1000, refundedAmount: 0 },
          items: [],
        },
      });

    await service.refundOrder('order-1', { amount: 400, reason: 'Partial', restockItems: false });

    expect(paymentUpdateMany.mock.calls[0]![0]).toMatchObject({
      where: { id: 'pay-1', refundedAmount: { lte: 600 } },
      data: { refundedAmount: { increment: 400 } },
    });
    // Settling below the capture flips nothing: no status write, no transition.
    expect(paymentUpdate).not.toHaveBeenCalled();
    expect(orderUpdate).not.toHaveBeenCalled();
    expect(statusEventCreate).not.toHaveBeenCalled();
  });

  it('refuses the refund when another took the remaining headroom first', async () => {
    const { service, paymentUpdateMany, refundCreate } = adminSetup({
      orderFindFirst: {
        id: 'order-1',
        status: 'PAID',
        payment: { id: 'pay-1', amount: 1000, refundedAmount: 0 },
        items: [],
      },
    });
    // The pre-check passes on the figure this request read; the claim is then
    // measured against the row as it stands and finds the room already spent.
    paymentUpdateMany.mockResolvedValueOnce({ count: 0 });

    await expect(
      service.refundOrder('order-1', { amount: 1000, reason: 'Returned', restockItems: false }),
    ).rejects.toBeInstanceOf(UnprocessableEntityException);
    // Nothing is written on the losing path — no orphan refund row to reconcile.
    expect(refundCreate).not.toHaveBeenCalled();
  });

  it('restocks the sold variants when restockItems is set', async () => {
    const { service, productFindMany, productUpdate } = adminSetup({
      orderFindFirst: {
        id: 'order-1',
        status: 'PAID',
        payment: { id: 'pay-1', amount: 1000, refundedAmount: 0 },
        items: [
          { productVariantId: 'p1:0', qty: 3 },
          { productVariantId: 'p1:base', qty: 1 },
          { productVariantId: null, qty: 1 },
        ],
      },
      productFindMany: [
        { id: 'p1', variants: [{ name: 'S', sku: 'A', priceAmount: null, stock: 5 }], stock: null },
      ],
    });

    await service.refundOrder('order-1', { amount: 1000, reason: 'Returned', restockItems: true });

    expect(productFindMany).toHaveBeenCalledOnce();
    const updateArgs = productUpdate.mock.calls[0]![0] as {
      where: { id: string };
      data: { variants: Array<{ stock: number }> };
    };
    expect(updateArgs.where.id).toBe('p1');
    expect(updateArgs.data.variants[0]!.stock).toBe(8); // 5 + 3
  });

  it('records the restock in the product ledger, tied to the refunded order', async () => {
    // The counterpart to the SALE rows checkout writes: without this the history
    // would show stock rising with no explanation.
    const { service, movementCreateMany } = adminSetup({
      orderFindFirst: {
        id: 'order-1',
        status: 'PAID',
        payment: { id: 'pay-1', amount: 1000, refundedAmount: 0 },
        items: [{ productVariantId: 'p1:0', qty: 3 }],
      },
      productFindMany: [
        { id: 'p1', variants: [{ name: 'S', sku: 'A', priceAmount: null, stock: 5 }], stock: null },
      ],
    });

    await service.refundOrder('order-1', { amount: 1000, reason: 'Returned', restockItems: true });

    const args = movementCreateMany.mock.calls[0]![0] as {
      data: Array<Record<string, unknown>>;
    };
    expect(args.data).toEqual([
      expect.objectContaining({
        productId: 'p1',
        locationId: 'loc-default',
        variantIndex: 0,
        variantLabel: 'S',
        delta: 3,
        resultingStock: 8,
        reason: 'REFUND_RESTOCK',
        orderId: 'order-1',
      }),
    ]);
  });

  it('does not credit units back to a product that was never counted', async () => {
    // The sale drew nothing down, so returning units would invent stock the gym
    // never said it had — and would silently start it tracking.
    const { service, productUpdate, movementCreateMany } = adminSetup({
      orderFindFirst: {
        id: 'order-1',
        status: 'PAID',
        payment: { id: 'pay-1', amount: 1000, refundedAmount: 0 },
        items: [{ productVariantId: 'p1:base', qty: 2 }],
      },
      productFindMany: [{ id: 'p1', variants: [], stock: null }],
    });

    await service.refundOrder('order-1', { amount: 1000, reason: 'Returned', restockItems: true });

    expect(productUpdate).not.toHaveBeenCalled();
    expect(movementCreateMany).not.toHaveBeenCalled();
  });

  it('does not touch stock when restockItems is false', async () => {
    const { service, productFindMany } = adminSetup({
      orderFindFirst: {
        id: 'order-1',
        status: 'PAID',
        payment: { id: 'pay-1', amount: 1000, refundedAmount: 0 },
        items: [{ productVariantId: 'p1:0', qty: 3 }],
      },
    });

    await service.refundOrder('order-1', { amount: 1000, reason: 'Damaged', restockItems: false });

    expect(productFindMany).not.toHaveBeenCalled();
  });
});

describe('OrdersService.streamOrdersCsv', () => {
  afterEach(() => vi.clearAllMocks());

  it('yields a header line then one line per order, paginating until drained', async () => {
    const { service, orderFindMany } = adminSetup();
    orderFindMany
      .mockResolvedValueOnce([orderRecord({ id: 'order-1', customerName: 'Ann, Lee' })])
      .mockResolvedValueOnce([]);

    const chunks: string[] = [];
    for await (const chunk of service.streamOrdersCsv({ page: 1, limit: 20 })) {
      chunks.push(chunk);
    }

    const csv = chunks.join('');
    const lines = csv.trimEnd().split('\r\n');
    expect(lines[0]).toBe(
      'id,createdAt,channel,status,currency,total,refundedAmount,netTotal,paymentMethod,memberId,customerName,itemCount',
    );
    expect(lines).toHaveLength(2);
    // A value containing a comma is quoted per RFC 4180.
    expect(lines[1]).toContain('"Ann, Lee"');
    // Money is exported as major-unit decimals (1000 minor → 10.00) and the
    // per-row net (total − refunded) reconciles against the gross figures.
    expect(lines[1]).toContain(',USD,10.00,0.00,10.00,');
  });

  // The export shares `buildOrderWhere` with the roster, so a branch-scoped
  // download must contain exactly the rows the branch-scoped table showed.
  it('carries the branch filter into the export scan', async () => {
    const { service, orderFindMany } = adminSetup();
    orderFindMany.mockResolvedValueOnce([orderRecord({ id: 'order-1' })]).mockResolvedValueOnce([]);

    for await (const _chunk of service.streamOrdersCsv({
      page: 1,
      limit: 20,
      locationId: 'loc-2',
    })) {
      // Drain the generator; the assertion is on the queries it issued.
    }

    // One `where`, built once and reused by every page of the scan, so the
    // download can only ever hold the branch the roster was showing.
    for (const [args] of orderFindMany.mock.calls as Array<[{ where: { locationId?: string } }]>) {
      expect(args.where.locationId).toBe('loc-2');
    }
  });
});

/**
 * Stage 5 — the branch stamped onto the money rows at write time.
 *
 * A payment or refund that does not stamp one starts producing NULLs the backfill
 * can never revisit, and silently, because NULL is also the legitimate value for a
 * genuinely unattributable row. These pin the two POS write paths.
 */
describe('OrdersService — the branch stamped on the money', () => {
  afterEach(() => vi.clearAllMocks());

  it('stamps the till’s branch onto the payment, from the same value as the order', async () => {
    const { service, orderCreate, paymentCreate } = setup();

    await service.recordSale({ ...saleInput, locationId: 'loc-2' });

    const orderArgs = orderCreate.mock.calls[0]![0] as { data: Record<string, unknown> };
    const paymentArgs = paymentCreate.mock.calls[0]![0] as { data: Record<string, unknown> };
    // Read from the same resolved value rather than re-derived, so the two can
    // never disagree — a payment attributed to a different branch than its own
    // order would break the netting the sales reports do against it.
    expect(paymentArgs.data.locationId).toBe('loc-2');
    expect(paymentArgs.data.locationId).toBe(orderArgs.data.locationId);
  });

  // Not defaulted to the gym's main branch: the ORDER is unattributed too, so the
  // payment is faithfully just as unattributed. Defaulting would credit a branch
  // with takings its own order does not claim.
  it('leaves the payment unattributed when the till sends no branch', async () => {
    const { service, orderCreate, paymentCreate } = setup();

    await service.recordSale(saleInput);

    const orderArgs = orderCreate.mock.calls[0]![0] as { data: Record<string, unknown> };
    const paymentArgs = paymentCreate.mock.calls[0]![0] as { data: Record<string, unknown> };
    expect(paymentArgs.data.locationId).toBeNull();
    expect(orderArgs.data.locationId).toBeNull();
  });

  // The ORDER's branch, not the desk that keyed the reversal — which nothing
  // records anyway. Netting takings against refunds is the point of the figure, so
  // both halves must land in the same bucket, or the selling branch shows revenue
  // it no longer holds and the refunding branch a negative it never earned.
  it('stamps the refund with the branch of the order it reverses', async () => {
    const { service, refundCreate } = adminSetup({
      orderFindFirst: {
        id: 'order-1',
        status: 'PAID',
        locationId: 'loc-2',
        payment: { id: 'pay-1', amount: 1000, refundedAmount: 0 },
        items: [],
      },
    });

    await service.refundOrder('order-1', { amount: 400, reason: 'x', restockItems: false });

    const args = refundCreate.mock.calls[0]![0] as { data: Record<string, unknown> };
    expect(args.data.locationId).toBe('loc-2');
  });

  it('carries a null branch through to the refund rather than inventing one', async () => {
    const { service, refundCreate } = adminSetup({
      orderFindFirst: {
        id: 'order-1',
        status: 'PAID',
        locationId: null,
        payment: { id: 'pay-1', amount: 1000, refundedAmount: 0 },
        items: [],
      },
    });

    await service.refundOrder('order-1', { amount: 400, reason: 'x', restockItems: false });

    const args = refundCreate.mock.calls[0]![0] as { data: Record<string, unknown> };
    expect(args.data.locationId).toBeNull();
  });
});

describe('OrdersService — automation triggers', () => {
  afterEach(() => vi.clearAllMocks());

  const lowMove = { productId: 'p1', locationId: 'loc-1', delta: -2, resultingStock: 4 };

  it('fires purchase_completed for a member sale, logged against the order', async () => {
    const { service, dispatchForGym } = setup();
    await service.recordSale(saleInput);
    await settle();
    expect(dispatchForGym).toHaveBeenCalledWith('gym-1', 'purchase_completed', {
      entityId: 'order-1',
      entityType: 'order',
    });
  });

  it('does not fire purchase_completed for an anonymous sale', async () => {
    const { service, dispatchForGym } = setup();
    await service.recordSale({ ...saleInput, memberId: undefined });
    await settle();
    expect(dispatchForGym).not.toHaveBeenCalledWith(
      'gym-1',
      'purchase_completed',
      expect.anything(),
    );
  });

  it('fires product_stock_low when a line takes its shelf down to the cushion', async () => {
    // 6 → 4 against the default cushion of 5.
    const { service, dispatchForGym } = setup({ saleMoves: [lowMove] });
    await service.recordSale(saleInput);
    await settle();
    expect(dispatchForGym).toHaveBeenCalledWith('gym-1', 'product_stock_low', {
      entityId: 'order-1',
      entityType: 'order',
    });
  });

  it('does not fire product_stock_low while the stock stays above the cushion', async () => {
    const { service, dispatchForGym } = setup({
      saleMoves: [{ ...lowMove, resultingStock: 8 }],
    });
    await service.recordSale(saleInput);
    await settle();
    expect(dispatchForGym).not.toHaveBeenCalledWith(
      'gym-1',
      'product_stock_low',
      expect.anything(),
    );
  });

  it('judges the branch cushion before the product one', async () => {
    // Product says 5 (would fire on 6 → 4); this branch says 2, so it does not.
    const { service, dispatchForGym } = setup({
      saleMoves: [lowMove],
      productThresholds: [{ id: 'p1', lowStockThreshold: 5 }],
      branchThresholds: [{ productId: 'p1', locationId: 'loc-1', lowStockThreshold: 2 }],
    });
    await service.recordSale(saleInput);
    await settle();
    expect(dispatchForGym).not.toHaveBeenCalledWith(
      'gym-1',
      'product_stock_low',
      expect.anything(),
    );
  });

  it('does not fire again for a position already under its cushion', async () => {
    const { service, dispatchForGym } = setup({
      saleMoves: [{ ...lowMove, delta: -1, resultingStock: 3 }],
    });
    await service.recordSale(saleInput);
    await settle();
    expect(dispatchForGym).not.toHaveBeenCalledWith(
      'gym-1',
      'product_stock_low',
      expect.anything(),
    );
  });

  const refundable = {
    id: 'order-1',
    status: 'PAID',
    memberId: 'mem-1',
    payment: { id: 'pay-1', amount: 1000, refundedAmount: 0 },
    items: [],
  };
  const refundInput = { amount: 400, reason: 'Returned', restockItems: false };

  it('fires refund_issued against the order when it has no invoice', async () => {
    const { service, dispatchForGym } = adminSetup({ orderFindFirst: refundable });
    await service.refundOrder('order-1', refundInput);
    await settle();
    expect(dispatchForGym).toHaveBeenCalledWith('gym-1', 'refund_issued', {
      entityId: 'order-1',
      entityType: 'order',
    });
  });

  it('fires refund_issued against the invoice when the order has one', async () => {
    const { service, dispatchForGym } = adminSetup({
      orderFindFirst: refundable,
      invoice: { id: 'inv-1' },
    });
    await service.refundOrder('order-1', refundInput);
    await settle();
    expect(dispatchForGym).toHaveBeenCalledWith('gym-1', 'refund_issued', {
      entityId: 'inv-1',
      entityType: 'invoice',
    });
  });

  it('does not fire refund_issued for an anonymous order', async () => {
    const { service, dispatchForGym } = adminSetup({
      orderFindFirst: { ...refundable, memberId: null },
    });
    await service.refundOrder('order-1', refundInput);
    await settle();
    expect(dispatchForGym).not.toHaveBeenCalled();
  });
});
