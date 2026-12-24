import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import {
  GymMemberStatus,
  GymStatus,
  PackageBillingInterval,
  Role,
  ServiceSessionStatus,
  ServiceType,
} from '@fit/db';
import { Permission } from '@fit/types';
import type { AutomationExecutorService } from '../automation/automation-executor.service';
import { CreditPacksService } from '../billing/credit-packs.service';
import { mintCreditPack } from '../payments/order-fulfilment';
import { AdminInvoicesService } from '../billing/admin-invoices.service';
import { InvoiceService } from '../billing/invoice.service';
import type { TenantPrismaService } from '../common/prisma/tenant-prisma.service';
import type { RequestAccessResolver } from '../common/rbac/request-access';
import { TenantContext } from '../common/tenant/tenant.context';
import { PromoRedemptionService } from '../marketing/promo-redemption.service';
import { PrismaService } from '../prisma/prisma.service';
import { asTenant, disconnect, prisma, resetDb, tenantPrisma } from '../test/integration-db';
import { ServiceSessionsService } from './service-sessions.service';

/**
 * A pack of service sessions ("10 sessions with Dato") against a real Postgres:
 * booking holds a session, a confirmed visit spends it, a no-show costs nothing,
 * and no amount of racing can book or spend more than was bought.
 */
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

const base = new PrismaService();
const scoped = { client: tenantPrisma } as unknown as TenantPrismaService;
const tenant = new TenantContext();
const automation = {
  dispatchForGym: () => Promise.resolve(0),
} as unknown as AutomationExecutorService;
const access = {
  resolve: () =>
    Promise.resolve({
      role: 'OWNER',
      grants: [Permission.PtSessionManage],
      branchScope: 'all',
      allowedLocationIds: null,
      defaultLocationId: null,
    }),
  invalidateGym: () => undefined,
} as unknown as RequestAccessResolver;

const sessions = new ServiceSessionsService(
  scoped,
  base,
  tenant,
  new InvoiceService(),
  automation,
  access,
);
const invoices = new AdminInvoicesService(
  scoped,
  tenant,
  new InvoiceService(),
  {} as ConstructorParameters<typeof AdminInvoicesService>[3],
  {} as ConstructorParameters<typeof AdminInvoicesService>[4],
);
const packs = new CreditPacksService(scoped, tenant, new PromoRedemptionService(base));

const codeOf = (promise: Promise<unknown>): Promise<unknown> =>
  promise.then(
    () => 'OK',
    (error: { response?: { code?: string } }) => error.response?.code ?? error,
  );

describe('Packs of service sessions (integration)', () => {
  let gymId: string;
  let memberId: string;
  let memberUserId: string;
  let staffId: string;
  let trainerUserId: string;
  let serviceId: string;
  let otherServiceId: string;

  const asMember = <T>(run: () => Promise<T>): Promise<T> =>
    asTenant({ userId: memberUserId, gymId, role: Role.MEMBER, allowCrossTenant: false }, run);
  const asTrainer = <T>(run: () => Promise<T>): Promise<T> =>
    asTenant({ userId: trainerUserId, gymId, role: Role.TRAINER, allowCrossTenant: false }, run);
  const asOwner = <T>(run: () => Promise<T>): Promise<T> =>
    asTenant({ userId: 'owner', gymId, role: Role.OWNER, allowCrossTenant: false }, run);

  /** Open for pack holders unless `individual`. */
  async function slot(
    startsInMs: number,
    { service = serviceId, individual = false } = {},
  ): Promise<string> {
    const startsAt = new Date(Date.now() + startsInMs);
    const row = await prisma.serviceSession.create({
      data: {
        gymId,
        serviceId: service,
        staffId,
        startsAt,
        endsAt: new Date(startsAt.getTime() + HOUR),
        packOnly: !individual,
      },
    });
    return row.id;
  }

  /** Move a booked session into the past, where a visit can be marked. */
  const begin = (id: string) =>
    prisma.serviceSession.update({
      where: { id },
      data: { startsAt: new Date(Date.now() - HOUR) },
    });

  /** Sell the member a pack the way the desk does, through its plan. */
  async function sellPack(count: number, validityDays: number | null = 60): Promise<string> {
    const plan = await prisma.packagePlan.create({
      data: {
        gymId,
        name: `${count} sessions with Dato`,
        priceAmount: 30000,
        currency: 'GEL',
        billingInterval: PackageBillingInterval.ONE_TIME,
        sessionCount: count,
        creditValidityDays: validityDays,
        serviceId,
      },
    });
    const order = await prisma.order.create({
      data: { gymId, memberId, packageId: plan.id, total: 30000, currency: 'GEL' },
    });
    return mintCreditPack(prisma, {
      gymId,
      memberId,
      orderId: order.id,
      planId: plan.id,
      name: plan.name,
      credits: count,
      validityDays,
      serviceId,
    });
  }

  const left = async (packId: string): Promise<number> =>
    (await prisma.creditPack.findUniqueOrThrow({ where: { id: packId } })).remainingCredits;

  beforeEach(async () => {
    await resetDb();
    const gym = await prisma.gym.create({
      data: { name: 'Pack Gym', slug: 'pack-gym', status: GymStatus.ACTIVE },
    });
    gymId = gym.id;
    const person = async (email: string, role: Role) => {
      const user = await prisma.user.create({ data: { email, name: email } });
      const member = await prisma.gymMember.create({
        data: { userId: user.id, gymId, role, status: GymMemberStatus.ACTIVE },
      });
      return { userId: user.id, memberId: member.id };
    };
    const member = await person('giorgi@example.com', Role.MEMBER);
    memberId = member.memberId;
    memberUserId = member.userId;
    const trainer = await person('dato@example.com', Role.TRAINER);
    staffId = trainer.memberId;
    trainerUserId = trainer.userId;
    const service = (name: string) =>
      prisma.service.create({
        data: {
          gymId,
          type: ServiceType.PERSONAL_TRAINING,
          name,
          staffId,
          priceMinor: 5000,
          currency: 'GEL',
        },
      });
    serviceId = (await service('PT - Dato')).id;
    otherServiceId = (await service('PT - Nino')).id;
  });

  afterAll(async () => {
    await disconnect();
  });

  it('books on the pack with no invoice, and spends one only when the visit is confirmed', async () => {
    const packId = await sellPack(10);
    const id = await slot(DAY);

    const booked = await asMember(() => sessions.book(id));
    expect(booked.session.invoice).toBeNull();
    expect(booked.session.pack).toMatchObject({ id: packId, remainingCredits: 10 });
    const [summary] = (await asMember(() => packs.listMyCreditPacks())).packs;
    expect(summary).toMatchObject({ serviceId, remainingCredits: 10, reservedCredits: 1 });

    await begin(id);
    const done = await asOwner(() => sessions.complete(id));
    expect(done.pack).toMatchObject({ remainingCredits: 9, totalCredits: 10 });
    expect(await prisma.invoice.count()).toBe(0);
  });

  it('keeps the session when the member does not come, and lets it be booked again', async () => {
    const packId = await sellPack(1);
    const id = await slot(DAY);
    await asMember(() => sessions.book(id));
    expect(await codeOf(asOwner(() => sessions.noShow(id)))).toBe('SESSION_NOT_STARTED');

    expect(await codeOf(asOwner(() => sessions.complete(id)))).toBe('SESSION_NOT_STARTED');
    await begin(id);
    expect((await asOwner(() => sessions.noShow(id))).status).toBe('NO_SHOW');
    expect(await left(packId)).toBe(1);

    const again = await asMember(async () => sessions.book(await slot(2 * DAY)));
    expect(again.session.pack?.id).toBe(packId);
    // The session now belongs to the new booking, so the no-show cannot be undone.
    expect(await codeOf(asOwner(() => sessions.reopen(id)))).toBe('PACK_EMPTY');
  });

  it('invoices an individual session, leaving a pack in hand alone', async () => {
    const packId = await sellPack(10);
    const id = await slot(DAY, { individual: true });
    const single = await asMember(() => sessions.book(id));
    expect(single.session.pack).toBeNull();
    expect(single.session.invoice).toMatchObject({ amount: 5000, status: 'PENDING' });
    await begin(id);
    await asOwner(() => sessions.complete(id));
    expect(await left(packId)).toBe(10);
  });

  it('shows a pack slot only to a member whose pack covers it', async () => {
    const window = {
      serviceId,
      from: new Date().toISOString(),
      to: new Date(Date.now() + 70 * DAY).toISOString(),
    };
    const individual = await slot(DAY, { individual: true });
    const onPack = await slot(2 * DAY);
    await slot(3 * DAY, { service: otherServiceId });
    await slot(61 * DAY);

    const open = await sessions.listOpenSlots({ gymId, ...window });
    expect(open.slots.map((s) => s.id)).toEqual([individual]);
    const mine = async () =>
      (await asMember(() => sessions.listPackSlots(window))).slots.map((s) => s.id);
    expect(await mine()).toEqual([]);
    expect(await codeOf(asMember(() => sessions.book(onPack)))).toBe('PACK_REQUIRED');

    // The slot of another trainer, and the one after the pack lapses, stay hidden.
    await sellPack(1, 60);
    expect(await mine()).toEqual([onPack]);

    // Its one session is now held, so there is nothing left to book.
    await asMember(() => sessions.book(onPack));
    await slot(4 * DAY);
    expect(await mine()).toEqual([]);
  });

  it('does not pay for a session that starts after the pack lapses', async () => {
    const packId = await sellPack(10, 60);
    const late = await slot(61 * DAY);
    expect(await codeOf(asMember(() => sessions.book(late)))).toBe('PACK_REQUIRED');

    // Extended by the gym, the same pack covers it.
    await asOwner(() =>
      packs.updateMemberPack(memberId, packId, {
        expiresAt: new Date(Date.now() + 90 * DAY).toISOString(),
      }),
    );
    const extended = await asMember(async () => sessions.book(await slot(62 * DAY)));
    expect(extended.session.pack?.id).toBe(packId);
  });

  it('drops a lapsed pack from the member, keeps it for staff, and revives it when extended', async () => {
    const packId = await sellPack(10);
    await prisma.creditPack.update({
      where: { id: packId },
      data: { expiresAt: new Date(Date.now() - DAY) },
    });
    expect((await asMember(() => packs.listMyCreditPacks())).packs).toEqual([]);
    expect((await asOwner(() => packs.listMemberCreditPacks(memberId))).packs).toHaveLength(1);
    await asOwner(() => packs.updateMemberPack(memberId, packId, { expiresAt: null }));
    expect((await asMember(() => packs.listMyCreditPacks())).packs).toHaveLength(1);
  });

  it('never holds more sessions than the pack has, however many bookings race', async () => {
    const packId = await sellPack(3);
    const ids = await Promise.all([1, 2, 3, 4, 5, 6].map((n) => slot(n * DAY)));
    const results = await Promise.all(ids.map((id) => codeOf(asMember(() => sessions.book(id)))));
    expect(results.filter((r) => r === 'PACK_REQUIRED')).toHaveLength(3);
    const onPack = await prisma.serviceSession.count({
      where: { creditPackId: packId, status: ServiceSessionStatus.BOOKED },
    });
    expect(onPack).toBe(3);
    expect(await prisma.invoice.count()).toBe(0);
  });

  it('spends one session when the trainer and the desk confirm together', async () => {
    const packId = await sellPack(10);
    const id = await slot(DAY);
    await asMember(() => sessions.book(id));
    await begin(id);
    const results = await Promise.all(
      [1, 2, 3].map(() => codeOf(asOwner(() => sessions.complete(id)))),
    );
    expect(results.filter((r) => r === 'OK')).toHaveLength(1);
    expect(await left(packId)).toBe(9);
  });

  it('gives the session back when a confirmed visit is undone', async () => {
    const packId = await sellPack(10);
    const id = await slot(DAY);
    await asMember(() => sessions.book(id));
    await begin(id);
    const done = await asTrainer(() => sessions.complete(id));
    expect(done.confirmedByName).toBe('dato@example.com');
    expect(done.confirmedAt).not.toBeNull();
    expect((await asOwner(() => sessions.reopen(id))).status).toBe('BOOKED');
    expect(await left(packId)).toBe(10);
    await asOwner(() => sessions.complete(id));
    expect(await left(packId)).toBe(9);
  });

  it('lets a member give back a pack session and opens the time again', async () => {
    const packId = await sellPack(1);
    const id = await slot(DAY);
    await asMember(() => sessions.book(id));
    expect((await asMember(() => sessions.cancelMine(id))).session.status).toBe('CANCELLED');
    const open = await prisma.serviceSession.findMany({ where: { status: 'OPEN' } });
    expect(open).toHaveLength(1);
    expect(open[0]).toMatchObject({ packOnly: true });
    const again = await asMember(() => sessions.book(open[0]!.id));
    expect(again.session.pack?.id).toBe(packId);
  });

  it('sends an invoiced session to the desk instead of cancelling it', async () => {
    const id = await slot(DAY, { individual: true });
    await asMember(() => sessions.book(id));
    expect(await codeOf(asMember(() => sessions.cancelMine(id)))).toBe('SESSION_CANCEL_AT_DESK');
  });

  it('closes the unpaid invoice of a session staff cancel, and leaves a paid one', async () => {
    const statusOf = async (id: string) =>
      (await prisma.serviceSession.findUniqueOrThrow({ where: { id }, include: { invoice: true } }))
        .invoice?.status;

    const unpaid = await slot(DAY, { individual: true });
    await asMember(() => sessions.book(unpaid));
    const kept = await slot(2 * DAY, { individual: true });
    await asMember(() => sessions.book(kept));
    const cancelled = await asOwner(() => sessions.cancel(unpaid));
    expect(cancelled.invoice?.status).toBe('CANCELLED');
    expect(await statusOf(kept)).toBe('PENDING');
    // The member is shown no invoice to pay.
    const mine = (await asMember(() => sessions.listMine())).sessions;
    expect(mine.find((row) => row.id === unpaid)?.invoice).toBeNull();

    await prisma.invoice.updateMany({
      where: { serviceSessions: { some: { id: kept } } },
      data: { status: 'PAID' },
    });
    await asOwner(() => sessions.cancel(kept));
    expect(await statusOf(kept)).toBe('PAID');
  });

  it('records one payment when staff mark the invoice of a session paid', async () => {
    const id = await slot(DAY, { individual: true });
    const booked = await asMember(() => sessions.book(id));
    const invoiceId = booked.session.invoice!.id;
    const pay = () => asOwner(() => invoices.payInvoice(invoiceId, { method: 'bank_transfer' }));

    const results = await Promise.all([codeOf(pay()), codeOf(pay())]);
    expect(results.sort()).toEqual(['INVOICE_NOT_PAYABLE', 'OK']);

    const orders = await prisma.order.findMany({
      include: { payment: true, items: true, invoices: true },
    });
    expect(orders).toHaveLength(1);
    expect(orders[0]).toMatchObject({
      memberId,
      status: 'PAID',
      total: 5000,
      payment: { amount: 5000, status: 'CAPTURED', method: 'BANK_TRANSFER' },
      items: [{ amount: 5000, serviceId }],
      invoices: [{ id: invoiceId, status: 'PAID' }],
    });
    const mine = (await asMember(() => sessions.listMine())).sessions;
    expect(mine[0]?.invoice?.status).toBe('PAID');
  });

  it('marks neither a cancelled invoice nor a membership one paid', async () => {
    const id = await slot(DAY, { individual: true });
    const booked = await asMember(() => sessions.book(id));
    await asOwner(() => sessions.cancel(id));
    const pay = (invoiceId: string) =>
      codeOf(asOwner(() => invoices.payInvoice(invoiceId, { method: 'cash' })));
    expect(await pay(booked.session.invoice!.id)).toBe('INVOICE_NOT_PAYABLE');

    const subscription = await prisma.subscription.create({
      data: {
        gymId,
        memberId,
        priceAmount: 5000,
        currency: 'GEL',
        interval: 'MONTH',
        currentPeriodEnd: new Date(Date.now() + 30 * DAY),
      },
    });
    const renewal = await prisma.invoice.create({
      data: {
        gymId,
        memberId,
        subscriptionId: subscription.id,
        number: 'INV-9001',
        year: 2026,
        seq: 9001,
        amount: 5000,
        currency: 'GEL',
        status: 'FAILED',
      },
    });
    expect(await pay(renewal.id)).toBe('INVOICE_NOT_PAYABLE');
    expect(await pay('missing')).toBe('INVOICE_NOT_FOUND');
    expect(await prisma.payment.count()).toBe(0);
  });

  it("lists the trainer's own clients from any branch, with what is free on each pack", async () => {
    expect((await asTrainer(() => sessions.listOwnClients())).clients).toEqual([]);

    // Registered at a branch the trainer does not work at, and no session yet.
    const far = await prisma.location.create({ data: { gymId, name: 'Far', address: 'Far 1' } });
    await prisma.gymMember.update({ where: { id: memberId }, data: { locationId: far.id } });
    const packId = await sellPack(10);
    const id = await slot(DAY);
    await asTrainer(() => sessions.bookFor(id, memberId));

    const [client, ...rest] = (await asTrainer(() => sessions.listOwnClients())).clients;
    expect(rest).toEqual([]);
    expect(client).toMatchObject({
      memberId,
      packs: [{ id: packId, serviceId, totalCredits: 10, remainingCredits: 10, freeCredits: 9 }],
    });

    const mine = await asTrainer(() => sessions.listOwnClientSessions(memberId));
    expect(mine.packs.map((pack) => pack.id)).toEqual([packId]);
    expect(mine.sessions.map((row) => row.id)).toEqual([id]);

    // Nobody else's trainer sees them, and a cancelled session makes no client.
    expect((await asOwner(() => sessions.listOwnClients())).clients).toEqual([]);
    expect(await asOwner(() => sessions.listOwnClientSessions(memberId))).toEqual({
      packs: [],
      sessions: [],
    });
    await asTrainer(() => sessions.cancel(id));
    await prisma.creditPack.update({
      where: { id: packId },
      data: { expiresAt: new Date(Date.now() - HOUR) },
    });
    expect((await asTrainer(() => sessions.listOwnClients())).clients).toEqual([]);
  });

  it('never lets a service pack pay for a class', async () => {
    await sellPack(10);
    const code = await codeOf(
      asMember(() => tenantPrisma.$transaction((tx) => packs.chargeSeatCredit(tx, memberId))),
    );
    expect(code).toBe('INSUFFICIENT_CREDITS');
  });
});
