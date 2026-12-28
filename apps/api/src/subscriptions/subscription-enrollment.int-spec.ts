import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { ConflictException, NotFoundException } from '@nestjs/common';
import { GymStatus, Role, SubscriptionPlanStatus, SubscriptionStatus, addInterval } from '@fit/db';
import { SubscriptionEnrollmentService } from './subscription-enrollment.service';
import { InvoiceService } from '../billing/invoice.service';
import { TenantContext, type TenantState } from '../common/tenant/tenant.context';
import { addZonedDays, zonedDayStart, zonedIsoDate } from '../reports/zoned-time.util';
import { pushUpcoming } from './subscription-periods';
import { SubscriptionFreezeService } from './subscription-freeze.service';
import { asTenant, disconnect, prisma, resetDb, tenantPrisma } from '../test/integration-db';

/**
 * Subscription enrolment proven against a real Postgres (T5.3): the create runs
 * through the actual tenant-scoping extension and the migration's partial unique
 * index, so this exercises what the unit spec can only fake — the row is written
 * scoped to the caller's gym, a cross-tenant plan is invisible, and the
 * one-live-subscription invariant is enforced by the DB index, not just the
 * pre-check.
 */
// `tenantPrisma` is the same `$extends(tenantExtension())` client the production
// `TenantPrismaService` exposes, so the shape satisfies the service's dependency
// directly — the extension applies scoping from the ALS store exactly as in a
// request.
const service = new SubscriptionEnrollmentService(
  { client: tenantPrisma },
  new TenantContext(),
  new InvoiceService(),
);

function member(gymId: string, userId: string): TenantState {
  return { userId, gymId, role: Role.MEMBER, allowCrossTenant: false };
}

describe('SubscriptionEnrollmentService (integration)', () => {
  let gymAId: string;
  let gymBId: string;
  let userId: string;
  let memberId: string;
  let planAId: string;
  let planBId: string;

  beforeEach(async () => {
    await resetDb();

    const gymA = await prisma.gym.create({
      data: { name: 'Alpha Gym', slug: 'alpha-gym', status: GymStatus.ACTIVE },
    });
    gymAId = gymA.id;
    const gymB = await prisma.gym.create({
      data: { name: 'Beta Gym', slug: 'beta-gym', status: GymStatus.ACTIVE },
    });
    gymBId = gymB.id;

    const user = await prisma.user.create({ data: { email: 'member@example.com' } });
    userId = user.id;
    const membership = await prisma.gymMember.create({
      data: { userId, gymId: gymAId, role: Role.MEMBER },
    });
    memberId = membership.id;

    const planA = await prisma.subscriptionPlan.create({
      data: {
        gymId: gymAId,
        name: 'Premium',
        priceAmount: 12000,
        currency: 'GEL',
        interval: 'MONTH',
        status: SubscriptionPlanStatus.ACTIVE,
      },
    });
    planAId = planA.id;
    const planB = await prisma.subscriptionPlan.create({
      data: { gymId: gymBId, name: 'Other Gym Plan', priceAmount: 9000, currency: 'GEL' },
    });
    planBId = planB.id;
  });

  afterAll(disconnect);

  it('enrols the member, persisting a live subscription scoped to their gym', async () => {
    const result = await asTenant(member(gymAId, userId), () => service.enrollSelf(planAId));

    expect(result.subscription).toMatchObject({
      status: SubscriptionStatus.ACTIVE,
      planId: planAId,
      planName: 'Premium',
      priceAmount: 12000,
      currency: 'GEL',
      interval: 'MONTH',
    });

    // The period is one month long and the terms are snapshotted onto the row.
    const start = new Date(result.subscription!.currentPeriodStart);
    const end = new Date(result.subscription!.currentPeriodEnd);
    expect(end.getTime()).toBeGreaterThan(start.getTime());

    const stored = await prisma.subscription.findUniqueOrThrow({
      where: { id: result.subscription!.id },
    });
    expect(stored).toMatchObject({
      gymId: gymAId,
      memberId,
      status: SubscriptionStatus.ACTIVE,
      priceAmount: 12000,
      provider: 'stub',
    });

    // A paid enrolment mints a numbered invoice for the first period (T5.9), scoped to
    // the member's gym and linked to the new subscription, so the billing history is
    // populated from day one.
    const invoice = await prisma.invoice.findFirstOrThrow({
      where: { subscriptionId: result.subscription!.id },
    });
    expect(invoice).toMatchObject({
      gymId: gymAId,
      memberId,
      amount: 12000,
      currency: 'GEL',
      status: 'PAID',
    });
    // Composed from Settings → Invoicing; a gym with no settings gets the defaults.
    expect(invoice.number).toBe('INV-01');
  });

  it('rejects a second enrolment while a live subscription exists (DB uniqueness backstop)', async () => {
    await asTenant(member(gymAId, userId), () => service.enrollSelf(planAId));

    const error = await asTenant(member(gymAId, userId), () =>
      service.enrollSelf(planAId).catch((e: unknown) => e),
    );
    expect(error).toBeInstanceOf(ConflictException);
    expect((error as ConflictException).getResponse()).toMatchObject({
      code: 'ALREADY_SUBSCRIBED',
    });

    // Exactly one subscription row exists for the member.
    const count = await prisma.subscription.count({ where: { memberId } });
    expect(count).toBe(1);
  });

  it('sells a held plan again as a second membership from its end, at today’s price, once per sale', async () => {
    const desk = <T>(run: () => Promise<T>) => asTenant(member(gymAId, userId), run);
    expect(await desk(() => service.previewRenewal(memberId, planAId))).toEqual({
      renewal: null,
      heldUntil: null,
      heldCount: 0,
      heldFrozen: 0,
      heldUpcoming: 0,
    });

    const first = await desk(() => service.enrollMember(memberId, planAId));
    const end = first.subscription.currentPeriodEnd;
    await prisma.subscriptionPlan.update({ where: { id: planAId }, data: { priceAmount: 15000 } });

    const { renewal } = await desk(() => service.previewRenewal(memberId, planAId));
    expect(renewal?.from).toBe(end);
    const second = await desk(() =>
      service.enrollMember(memberId, planAId, { renewFrom: renewal!.from }),
    );
    expect(second.subscription.id).not.toBe(first.subscription.id);
    expect(second.subscription).toMatchObject({
      priceAmount: 15000,
      currentPeriodStart: end,
      currentPeriodEnd: renewal!.until,
    });
    const held = await prisma.subscription.findUniqueOrThrow({
      where: { id: first.subscription.id },
    });
    expect(held).toMatchObject({ priceAmount: 12000, currentPeriodEnd: new Date(end) });

    // The same sale sent again finds a moved end and extends nothing.
    const again = await desk(() =>
      service
        .enrollMember(memberId, planAId, { renewFrom: renewal!.from })
        .catch((e: unknown) => e),
    );
    expect((again as ConflictException).getResponse()).toMatchObject({
      code: 'ALREADY_SUBSCRIBED',
    });

    // Bought a third time it waits behind the second, and the till says how many there are.
    const preview = await desk(() => service.previewRenewal(memberId, planAId));
    expect(preview).toMatchObject({
      heldCount: 2,
      heldFrozen: 0,
      heldUpcoming: 1,
      heldUntil: second.subscription.currentPeriodEnd,
      renewal: { from: second.subscription.currentPeriodEnd },
    });
    const third = await desk(() =>
      service.enrollMember(memberId, planAId, { renewFrom: preview.renewal!.from }),
    );
    expect(third.subscription.currentPeriodStart).toBe(second.subscription.currentPeriodEnd);
    const invoices = await prisma.invoice.findMany({
      where: { memberId },
      orderBy: { createdAt: 'asc' },
    });
    expect(invoices.map((invoice) => invoice.amount)).toEqual([12000, 15000, 15000]);
  });

  it('bills a discounted sale for what was paid and keeps the plan price for the renewal', async () => {
    const desk = <T>(run: () => Promise<T>) => asTenant(member(gymAId, userId), run);
    const first = await desk(() => service.sellToMember(memberId, planAId, { charged: 9000 }));
    const next = await desk(() =>
      service.sellToMember(memberId, planAId, {
        renewFrom: first.subscription.currentPeriodEnd,
        charged: 0,
      }),
    );
    expect([first.subscription.priceAmount, next.subscription.priceAmount]).toEqual([12000, 12000]);
    const billed = await Promise.all(
      [first, next].map((sale) =>
        prisma.invoice.findUniqueOrThrow({ where: { id: sale.invoice!.id } }),
      ),
    );
    expect(billed.map((invoice) => invoice.amount)).toEqual([9000, 0]);
    expect(billed.map((invoice) => invoice.discountAmount)).toEqual([3000, 12000]);
  });

  describe('a start date', () => {
    const ZONE = 'Asia/Tbilisi';
    const day = (at: Date | string) => zonedIsoDate(new Date(at), ZONE);
    const inDays = (n: number) => addZonedDays(day(new Date()), n, ZONE);
    const desk = <T>(run: () => Promise<T>) => asTenant(member(gymAId, userId), run);
    const codeOf = async (run: () => Promise<unknown>) => {
      const error = await desk(() => run().catch((e: unknown) => e));
      return ((error as ConflictException).getResponse() as { code: string }).code;
    };

    it('sells the same plan today to begin on a later day, after the running one', async () => {
      const first = await desk(() => service.enrollMember(memberId, planAId));
      const startDate = addZonedDays(day(first.subscription.currentPeriodEnd), 7, ZONE);
      const next = await desk(() => service.enrollMember(memberId, planAId, { startDate }));

      expect(next.subscription.id).not.toBe(first.subscription.id);
      expect(next.subscription.currentPeriodStart).toBe(
        zonedDayStart(startDate, ZONE).toISOString(),
      );
      // The running one keeps its days and stops renewing: its successor is bought.
      const running = await prisma.subscription.findUniqueOrThrow({
        where: { id: first.subscription.id },
      });
      expect(running.currentPeriodEnd.toISOString()).toBe(first.subscription.currentPeriodEnd);
      expect(running.cancelAtPeriodEnd).toBe(true);
      // The money was taken today, whatever the start.
      const invoice = await prisma.invoice.findFirstOrThrow({
        where: { subscriptionId: next.subscription.id },
      });
      expect(day(invoice.issuedAt)).toBe(day(new Date()));

      // The same sale sent twice sells once, and a further one follows the last.
      expect(await codeOf(() => service.enrollMember(memberId, planAId, { startDate }))).toBe(
        'ALREADY_SUBSCRIBED',
      );
      const { renewal } = await desk(() => service.previewRenewal(memberId, planAId));
      expect(renewal?.from).toBe(next.subscription.currentPeriodEnd);
    });

    it('begins the moment the running one ends when that very day is chosen', async () => {
      const first = await desk(() => service.enrollMember(memberId, planAId));
      const next = await desk(() =>
        service.enrollMember(memberId, planAId, {
          startDate: day(first.subscription.currentPeriodEnd),
        }),
      );
      expect(next.subscription.currentPeriodStart).toBe(first.subscription.currentPeriodEnd);
    });

    it('refuses a day the plan is still held, a past day and a far-off one', async () => {
      expect(
        await codeOf(() => service.enrollMember(memberId, planAId, { startDate: inDays(-1) })),
      ).toBe('START_DATE_INVALID');
      expect(
        await codeOf(() => service.enrollMember(memberId, planAId, { startDate: inDays(400) })),
      ).toBe('START_DATE_INVALID');
      await desk(() => service.enrollMember(memberId, planAId));
      expect(
        await codeOf(() => service.enrollMember(memberId, planAId, { startDate: inDays(3) })),
      ).toBe('ALREADY_SUBSCRIBED');
      expect(await prisma.subscription.count({ where: { memberId } })).toBe(1);
    });

    it('starts now when today is chosen', async () => {
      const { subscription } = await desk(() =>
        service.enrollMember(memberId, planAId, { startDate: inDays(0) }),
      );
      expect(Date.now() - new Date(subscription.currentPeriodStart).getTime()).toBeLessThan(10_000);
    });

    it('moves the bought one on when a pause makes the running one end later', async () => {
      const freeze = new SubscriptionFreezeService({ client: tenantPrisma }, new TenantContext(), {
        dispatchForGym: () => Promise.resolve(),
      } as never);
      const first = await desk(() => service.enrollMember(memberId, planAId));
      const next = await desk(() =>
        service.enrollMember(memberId, planAId, {
          startDate: day(first.subscription.currentPeriodEnd),
        }),
      );
      expect(
        await codeOf(() =>
          freeze.freezeForStaff(next.subscription.id, {
            startDate: new Date().toISOString(),
            durationDays: 1,
          }),
        ),
      ).toBe('SUBSCRIPTION_NOT_FREEZABLE');

      const DAY = 86_400_000;
      await prisma.subscription.update({
        where: { id: first.subscription.id },
        data: {
          status: SubscriptionStatus.FROZEN,
          frozenAt: new Date(Date.now() - 5 * DAY),
          frozenUntil: new Date(Date.now() + 5 * DAY),
        },
      });
      const { newPeriodEnd } = await desk(() => freeze.unfreezeForStaff(first.subscription.id));
      const moved = await prisma.subscription.findUniqueOrThrow({
        where: { id: next.subscription.id },
      });
      const length =
        new Date(next.subscription.currentPeriodEnd).getTime() -
        new Date(next.subscription.currentPeriodStart).getTime();
      expect(newPeriodEnd > first.subscription.currentPeriodEnd).toBe(true);
      expect(moved.currentPeriodStart.toISOString()).toBe(newPeriodEnd);
      expect(moved.currentPeriodEnd.getTime() - moved.currentPeriodStart.getTime()).toBe(length);
    });
  });

  describe('around another plan, and moving the start', () => {
    const ZONE = 'Asia/Tbilisi';
    const day = (at: Date | string) => zonedIsoDate(new Date(at), ZONE);
    const desk = <T>(run: () => Promise<T>) => asTenant(member(gymAId, userId), run);
    const codeOf = async (run: () => Promise<unknown>) => {
      const error = await desk(() => run().catch((e: unknown) => e));
      return ((error as ConflictException).getResponse() as { code: string }).code;
    };
    let otherPlanId: string;

    beforeEach(async () => {
      const plan = await prisma.subscriptionPlan.create({
        data: {
          gymId: gymAId,
          name: 'Standard',
          priceAmount: 7500,
          currency: 'GEL',
          interval: 'MONTH',
        },
      });
      otherPlanId = plan.id;
    });

    it('follows a membership of another plan to the minute, and moves on with it', async () => {
      const first = await desk(() => service.enrollMember(memberId, planAId));
      const { heldUntil } = await desk(() => service.previewRenewal(memberId, otherPlanId));
      expect(heldUntil).toBe(first.subscription.currentPeriodEnd);
      const next = await desk(() =>
        service.enrollMember(memberId, otherPlanId, { startDate: day(heldUntil!) }),
      );
      expect(next.subscription.currentPeriodStart).toBe(heldUntil);

      const from = new Date(heldUntil!);
      const end = new Date(from.getTime() + 9 * 86_400_000);
      await pushUpcoming(
        prisma,
        { id: first.subscription.id, gymId: gymAId, memberId, planId: planAId, from, end },
        new Date(),
      );
      const moved = await prisma.subscription.findUniqueOrThrow({
        where: { id: next.subscription.id },
      });
      expect(moved.currentPeriodStart).toEqual(end);
    });

    it('moves a bought-for-later start, keeping a whole period, and today starts it', async () => {
      const bought = await desk(() =>
        service.enrollMember(memberId, planAId, {
          startDate: addZonedDays(day(new Date()), 60, ZONE),
        }),
      );
      const id = bought.subscription.id;
      const startDate = addZonedDays(day(new Date()), 10, ZONE);
      const start = zonedDayStart(startDate, ZONE);
      const moved = await desk(() => service.changeStart(id, startDate));
      expect(moved.subscription).toMatchObject({
        id,
        currentPeriodStart: start.toISOString(),
        currentPeriodEnd: addInterval(start, 'MONTH').toISOString(),
      });
      expect(await prisma.invoice.count({ where: { memberId } })).toBe(1);

      expect(
        await codeOf(() => service.changeStart(id, addZonedDays(day(new Date()), -1, ZONE))),
      ).toBe('START_DATE_INVALID');
      await desk(() => service.changeStart(id, day(new Date())));
      const now = await prisma.subscription.findUniqueOrThrow({ where: { id } });
      expect(now.currentPeriodStart.getTime()).toBeLessThanOrEqual(Date.now());
      expect(await codeOf(() => service.changeStart(id, startDate))).toBe(
        'SUBSCRIPTION_ALREADY_STARTED',
      );
    });

    it('does not move a start onto days the same plan is still held', async () => {
      const first = await desk(() => service.enrollMember(memberId, planAId));
      const end = first.subscription.currentPeriodEnd;
      const next = await desk(() =>
        service.enrollMember(memberId, planAId, { startDate: addZonedDays(day(end), 5, ZONE) }),
      );
      const id = next.subscription.id;
      expect(await codeOf(() => service.changeStart(id, addZonedDays(day(end), -3, ZONE)))).toBe(
        'ALREADY_SUBSCRIBED',
      );
      const back = await desk(() => service.changeStart(id, day(end)));
      expect(back.subscription.currentPeriodStart).toBe(end);
    });
  });

  it('allows a fresh enrolment after the prior subscription is canceled (terminal frees the slot)', async () => {
    const first = await asTenant(member(gymAId, userId), () => service.enrollSelf(planAId));
    await prisma.subscription.update({
      where: { id: first.subscription!.id },
      data: { status: SubscriptionStatus.CANCELED, canceledAt: new Date() },
    });

    const second = await asTenant(member(gymAId, userId), () => service.enrollSelf(planAId));
    expect(second.subscription!.id).not.toBe(first.subscription!.id);
    expect(second.subscription!.status).toBe(SubscriptionStatus.ACTIVE);
  });

  it('cannot enrol on another gym’s plan — it is invisible under tenant scoping (404)', async () => {
    const error = await asTenant(member(gymAId, userId), () =>
      service.enrollSelf(planBId).catch((e: unknown) => e),
    );
    expect(error).toBeInstanceOf(NotFoundException);
    expect((error as NotFoundException).getResponse()).toMatchObject({
      code: 'SUBSCRIPTION_PLAN_NOT_FOUND',
    });
    // Cross-check: nothing was written into gym B either.
    expect(await prisma.subscription.count({ where: { gymId: gymBId } })).toBe(0);
  });
});
