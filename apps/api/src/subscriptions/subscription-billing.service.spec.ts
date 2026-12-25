import { afterEach, describe, expect, it, vi } from 'vitest';

const { mockEnv } = vi.hoisted(() => {
  const mockEnv: Record<string, unknown> = {};
  return { mockEnv };
});
vi.mock('../config/env', () => ({ env: mockEnv }));

import { SubscriptionInterval, SubscriptionStatus } from '@fit/db';
import { SubscriptionBillingService } from './subscription-billing.service';
import type { BillingNotificationsService } from './billing-notifications.service';
import type { PaymentProvider, RenewalChargeResult } from './payment-provider';
import type { AutomationExecutorService } from '../automation/automation-executor.service';
import type { InvoiceService } from '../billing/invoice.service';
import type { PrismaService } from '../prisma/prisma.service';
import type { RedisService } from '../redis/redis.service';

/** A billable subscription row as the sweep's `select` projects it. */
interface BillableRow {
  id: string;
  gymId: string;
  memberId: string;
  status: SubscriptionStatus;
  priceAmount: number;
  currency: string;
  interval: SubscriptionInterval;
  currentPeriodEnd: Date;
  cancelAtPeriodEnd: boolean;
  paymentRetries: number;
  provider: string;
  providerRef: string | null;
  member: { userId: string };
}

const row = (over?: Partial<BillableRow>): BillableRow => ({
  id: 'sub-1',
  gymId: 'gym-1',
  memberId: 'member-1',
  status: SubscriptionStatus.ACTIVE,
  priceAmount: 5000,
  currency: 'USD',
  interval: SubscriptionInterval.MONTH,
  currentPeriodEnd: new Date('2026-06-01T00:00:00.000Z'),
  cancelAtPeriodEnd: false,
  paymentRetries: 0,
  provider: 'stub',
  providerRef: null,
  member: { userId: 'user-1' },
  ...over,
});

type UpdateManyArgs = { where: Record<string, unknown>; data: Record<string, unknown> };

function setup(
  options: {
    due?: BillableRow[];
    enabled?: boolean;
    lock?: 'OK' | null;
    charge?: (input: unknown) => RenewalChargeResult | Promise<RenewalChargeResult>;
    updateCount?: number;
    providerKey?: string;
    /** Make the renewal transaction fail (the invoice mint throws, rolling it back). */
    issueError?: Error;
    followedBy?: { id: string };
  } = {},
) {
  const {
    due = [],
    enabled = true,
    lock = 'OK',
    charge = () => ({ outcome: 'succeeded', providerRef: null }),
    updateCount = 1,
    providerKey = 'stub',
    issueError,
  } = options;

  for (const key of Object.keys(mockEnv)) delete mockEnv[key];
  Object.assign(mockEnv, {
    SUBSCRIPTION_BILLING_ENABLED: enabled,
    SUBSCRIPTION_BILLING_RETRY_OFFSET_DAYS: [2, 5, 7],
    SUBSCRIPTION_TRIAL_ENDING_LEAD_DAYS: 3,
  });

  const findMany = vi.fn<(args: unknown) => Promise<BillableRow[]>>().mockResolvedValue(due);
  const updateMany = vi
    .fn<(args: UpdateManyArgs) => Promise<{ count: number }>>()
    .mockResolvedValue({ count: updateCount });
  /** The same plan bought again to follow the one being billed. */
  const findFirst = vi.fn().mockResolvedValue(options.followedBy ?? null);
  // `$transaction` runs the callback against the same client, so `tx.subscription`
  // resolves to the mocked delegate — the renewal path advances the period and mints
  // its invoice inside this one transaction.
  const client: Record<string, unknown> = { subscription: { findMany, updateMany, findFirst } };
  client.$transaction = (cb: (tx: unknown) => unknown) => cb(client);
  const prisma = { client } as unknown as PrismaService;

  const set = vi.fn<(...args: unknown[]) => Promise<'OK' | null>>().mockResolvedValue(lock);
  const redis = { client: { set } } as unknown as RedisService;

  // A stubbed invoice mint: the numbering is proven in the InvoiceService suite, so
  // here we only assert the renewal *raises* one (and only when it won the advance).
  const invoiceIssue = vi.fn<
    (
      tx: unknown,
      input: unknown,
    ) => Promise<{ id: string; number: string; seq: number; year: number }>
  >(() =>
    issueError
      ? Promise.reject(issueError)
      : Promise.resolve({ id: 'inv-1', number: '2026-0001', seq: 1, year: 2026 }),
  );
  const announcePaid = vi.fn<(input: unknown, issued: unknown) => void>();
  const invoices = { issue: invoiceIssue, announcePaid } as unknown as InvoiceService;

  // The automation seam (T12.5): the executor is proven in its own suite; here we
  // assert which trigger each committed transition fires.
  const dispatchForGym = vi
    .fn<(gymId: string, trigger: string, ctx: unknown) => Promise<number>>()
    .mockResolvedValue(1);
  const automation = { dispatchForGym } as unknown as AutomationExecutorService;

  const chargeRenewal = vi.fn(async (input: unknown) => charge(input));
  const provider = { key: providerKey, chargeRenewal } as unknown as PaymentProvider;

  // The billing notifications seam (T8.7) is proven in its own suite; here we assert
  // the sweep *calls* it at the right transition and never lets a send affect billing.
  const renewalSucceeded = vi.fn<(...args: unknown[]) => Promise<void>>().mockResolvedValue();
  const chargeFailed = vi.fn<(...args: unknown[]) => Promise<void>>().mockResolvedValue();
  const notifyTrialsEndingSoon = vi
    .fn<
      (
        ...args: unknown[]
      ) => Promise<{ matched: number; notified: number; deduped: number; errors: number }>
    >()
    .mockResolvedValue({ matched: 0, notified: 0, deduped: 0, errors: 0 });
  const notifyManualRenewalsDue = vi
    .fn<
      (
        ...args: unknown[]
      ) => Promise<{ matched: number; notified: number; deduped: number; errors: number }>
    >()
    .mockResolvedValue({ matched: 0, notified: 0, deduped: 0, errors: 0 });
  const notifications = {
    renewalSucceeded,
    chargeFailed,
    notifyTrialsEndingSoon,
    notifyManualRenewalsDue,
  } as unknown as BillingNotificationsService;

  return {
    service: new SubscriptionBillingService(
      prisma,
      redis,
      invoices,
      notifications,
      provider,
      automation,
    ),
    announcePaid,
    dispatchForGym,
    findMany,
    updateMany,
    set,
    chargeRenewal,
    invoiceIssue,
    renewalSucceeded,
    chargeFailed,
    notifyTrialsEndingSoon,
    notifyManualRenewalsDue,
  };
}

const NOW = new Date('2026-06-10T00:00:00.000Z');

afterEach(() => vi.restoreAllMocks());

describe('SubscriptionBillingService.runBillingCycle', () => {
  it('renews a due ACTIVE subscription: charges, advances the period, resets freeze usage', async () => {
    const { service, updateMany, chargeRenewal, invoiceIssue } = setup({ due: [row()] });

    const summary = await service.runBillingCycle({ now: NOW });

    expect(summary).toMatchObject({
      subscriptionsDue: 1,
      renewed: 1,
      pastDue: 0,
      expired: 0,
      canceled: 0,
      errors: 0,
    });
    // The successful renewal mints an invoice for the new period, billed for the
    // snapshotted price against the renewed subscription.
    expect(invoiceIssue).toHaveBeenCalledTimes(1);
    expect(invoiceIssue.mock.calls[0]?.[1]).toMatchObject({
      gymId: 'gym-1',
      memberId: 'member-1',
      subscriptionId: 'sub-1',
      amount: 5000,
      currency: 'USD',
      issuedAt: new Date('2026-06-01T00:00:00.000Z'),
    });
    // Idempotent per period+rung: charge keyed by subscription, elapsed period end,
    // and retry rung (r0 for the first charge of a period).
    expect(chargeRenewal).toHaveBeenCalledWith(
      expect.objectContaining({
        subscriptionId: 'sub-1',
        amount: 5000,
        idempotencyKey: 'sub-1:2026-06-01T00:00:00.000Z:r0',
      }),
    );
    expect(updateMany).toHaveBeenCalledTimes(1);
    const args = updateMany.mock.calls[0]![0];
    // Conditional on the observed period + status — the idempotency backstop.
    expect(args.where).toMatchObject({
      id: 'sub-1',
      currentPeriodEnd: new Date('2026-06-01T00:00:00.000Z'),
      status: SubscriptionStatus.ACTIVE,
    });
    expect(args.data).toMatchObject({
      status: SubscriptionStatus.ACTIVE,
      currentPeriodStart: new Date('2026-06-01T00:00:00.000Z'),
      currentPeriodEnd: new Date('2026-07-01T00:00:00.000Z'),
      freezeDaysUsed: 0,
      paymentRetries: 0,
      provider: 'stub',
    });
  });

  it('recovers a past-due subscription to ACTIVE when the retry charge succeeds', async () => {
    const { service, updateMany } = setup({
      due: [
        row({
          status: SubscriptionStatus.PAST_DUE,
          currentPeriodEnd: new Date('2026-06-05T00:00:00.000Z'),
        }),
      ],
    });

    const summary = await service.runBillingCycle({ now: NOW });

    expect(summary).toMatchObject({ renewed: 1, pastDue: 0 });
    expect(updateMany.mock.calls[0]![0].data).toMatchObject({ status: SubscriptionStatus.ACTIVE });
  });

  it('flags a failed charge PAST_DUE and does not advance the period', async () => {
    const { service, updateMany } = setup({
      due: [row()],
      charge: () => ({ outcome: 'failed', reason: 'card_declined' }),
    });

    const summary = await service.runBillingCycle({ now: NOW });

    expect(summary).toMatchObject({ renewed: 0, pastDue: 1, errors: 0 });
    const args = updateMany.mock.calls[0]![0];
    expect(args.data).toEqual({ status: SubscriptionStatus.PAST_DUE });
    // No period fields written on a failed charge.
    expect(args.data).not.toHaveProperty('currentPeriodEnd');
  });

  it('advances the retry ladder when an already-PAST_DUE retry fails again', async () => {
    const { service, updateMany } = setup({
      due: [
        row({
          status: SubscriptionStatus.PAST_DUE,
          currentPeriodEnd: new Date('2026-06-05T00:00:00.000Z'),
          paymentRetries: 1,
        }),
      ],
      charge: () => ({ outcome: 'failed', reason: 'card_declined' }),
    });

    const summary = await service.runBillingCycle({ now: NOW });

    expect(summary).toMatchObject({ pastDue: 1, renewed: 0 });
    // Failed retry: no status change, but the ladder rung advances. The database
    // does the arithmetic and the `WHERE` pins the observed count, so a re-run
    // matches nothing rather than double-counting the rung.
    const args = updateMany.mock.calls[0]![0];
    expect(args.where).toMatchObject({
      status: SubscriptionStatus.PAST_DUE,
      paymentRetries: 1,
    });
    expect(args.data).toEqual({ paymentRetries: { increment: 1 } });
  });

  it('does not advance a past-due subscription still waiting between retry rungs', async () => {
    const { service, updateMany, chargeRenewal } = setup({
      // 1 retry done → next rung is +5 days (2026-06-10); at 2026-06-08 still waiting.
      due: [
        row({
          status: SubscriptionStatus.PAST_DUE,
          currentPeriodEnd: new Date('2026-06-05T00:00:00.000Z'),
          paymentRetries: 1,
        }),
      ],
    });

    const summary = await service.runBillingCycle({ now: new Date('2026-06-08T00:00:00.000Z') });

    expect(summary).toMatchObject({ subscriptionsDue: 1, renewed: 0, pastDue: 0, expired: 0 });
    expect(chargeRenewal).not.toHaveBeenCalled();
    expect(updateMany).not.toHaveBeenCalled();
  });

  it('expires a past-due subscription once its retry ladder is exhausted', async () => {
    const { service, updateMany, chargeRenewal } = setup({
      // 3 failed retries == the default 3-rung ladder → exhausted, expire.
      due: [row({ status: SubscriptionStatus.PAST_DUE, paymentRetries: 3 })],
    });

    const summary = await service.runBillingCycle({ now: NOW });

    expect(summary).toMatchObject({ expired: 1, renewed: 0 });
    expect(chargeRenewal).not.toHaveBeenCalled();
    expect(updateMany.mock.calls[0]![0].data).toEqual({ status: SubscriptionStatus.EXPIRED });
  });

  it('recovers a mid-ladder past-due subscription and clears the retry counter on success', async () => {
    const { service, updateMany } = setup({
      // 1 retry done → next rung +5 days (2026-06-10); NOW is 2026-06-10 → retry due.
      due: [
        row({
          status: SubscriptionStatus.PAST_DUE,
          currentPeriodEnd: new Date('2026-06-05T00:00:00.000Z'),
          paymentRetries: 1,
        }),
      ],
    });

    const summary = await service.runBillingCycle({ now: NOW });

    expect(summary).toMatchObject({ renewed: 1, pastDue: 0 });
    expect(updateMany.mock.calls[0]![0].data).toMatchObject({
      status: SubscriptionStatus.ACTIVE,
      paymentRetries: 0,
    });
  });

  it('scopes the idempotency key to the retry rung so each rung is a fresh attempt', async () => {
    const { service, chargeRenewal } = setup({
      due: [
        row({
          status: SubscriptionStatus.PAST_DUE,
          currentPeriodEnd: new Date('2026-06-01T00:00:00.000Z'),
          paymentRetries: 2,
        }),
      ],
    });

    await service.runBillingCycle({ now: NOW });

    expect(chargeRenewal).toHaveBeenCalledWith(
      expect.objectContaining({ idempotencyKey: 'sub-1:2026-06-01T00:00:00.000Z:r2' }),
    );
  });

  it('honours a scheduled cancellation at period end instead of charging', async () => {
    const { service, updateMany, chargeRenewal } = setup({
      due: [row({ cancelAtPeriodEnd: true })],
    });

    const summary = await service.runBillingCycle({ now: NOW });

    expect(summary).toMatchObject({ canceled: 1, renewed: 0 });
    expect(chargeRenewal).not.toHaveBeenCalled();
    const args = updateMany.mock.calls[0]![0];
    expect(args.data).toMatchObject({ status: SubscriptionStatus.CANCELED, canceledAt: NOW });
  });

  it('treats a thrown provider error as an infrastructure fault: no write, retry next pass', async () => {
    const { service, updateMany } = setup({
      due: [row()],
      charge: () => {
        throw new Error('provider unreachable');
      },
    });

    const summary = await service.runBillingCycle({ now: NOW });

    expect(summary).toMatchObject({ errors: 1, renewed: 0, pastDue: 0 });
    expect(updateMany).not.toHaveBeenCalled();
  });

  it('does not count a renewal the conditional update did not apply (idempotency)', async () => {
    const { service, invoiceIssue } = setup({ due: [row()], updateCount: 0 });

    const summary = await service.runBillingCycle({ now: NOW });

    // Another runner already advanced this period — charge attempted, but no renewal
    // counted and, crucially, no second invoice minted for the same period.
    expect(summary).toMatchObject({ renewed: 0 });
    expect(invoiceIssue).not.toHaveBeenCalled();
  });

  it('processes each due subscription independently; one failure does not abort the rest', async () => {
    let call = 0;
    const { service } = setup({
      due: [row({ id: 'a' }), row({ id: 'b' }), row({ id: 'c' })],
      charge: () => {
        call += 1;
        if (call === 2) throw new Error('boom');
        return { outcome: 'succeeded', providerRef: null };
      },
    });

    const summary = await service.runBillingCycle({ now: NOW });

    expect(summary).toMatchObject({ subscriptionsDue: 3, renewed: 2, errors: 1 });
  });

  describe('trial conversion (T5.6)', () => {
    /** A due TRIAL row whose trial ended 2026-06-01. */
    const trialRow = (over?: Partial<BillableRow>): BillableRow =>
      row({ status: SubscriptionStatus.TRIAL, ...over });

    it('sweeps TRIAL subscriptions too (status filter includes TRIAL)', async () => {
      const { service, findMany } = setup({ due: [] });
      await service.runBillingCycle({ now: NOW });
      const where = (findMany.mock.calls[0]![0] as { where: { status: { in: unknown[] } } }).where;
      expect(where.status.in).toContain(SubscriptionStatus.TRIAL);
    });

    it('converts a TRIAL to ACTIVE on the first successful charge, starting the paid period', async () => {
      const { service, updateMany, chargeRenewal } = setup({ due: [trialRow()] });

      const summary = await service.runBillingCycle({ now: NOW });

      expect(summary).toMatchObject({ renewed: 1, pastDue: 0, canceled: 0, errors: 0 });
      expect(chargeRenewal).toHaveBeenCalledWith(expect.objectContaining({ amount: 5000 }));
      const args = updateMany.mock.calls[0]![0];
      // Conditional on the observed TRIAL status; converts to ACTIVE and rolls the
      // first paid period forward from the trial end.
      expect(args.where).toMatchObject({ status: SubscriptionStatus.TRIAL });
      expect(args.data).toMatchObject({
        status: SubscriptionStatus.ACTIVE,
        currentPeriodStart: new Date('2026-06-01T00:00:00.000Z'),
        currentPeriodEnd: new Date('2026-07-01T00:00:00.000Z'),
        paymentRetries: 0,
      });
    });

    it('flags a TRIAL PAST_DUE when its first charge fails', async () => {
      const { service, updateMany } = setup({
        due: [trialRow()],
        charge: () => ({ outcome: 'failed', reason: 'card_declined' }),
      });

      const summary = await service.runBillingCycle({ now: NOW });

      expect(summary).toMatchObject({ pastDue: 1, renewed: 0 });
      expect(updateMany.mock.calls[0]![0].data).toEqual({ status: SubscriptionStatus.PAST_DUE });
    });

    it('charges nothing when a member cancelled during the trial', async () => {
      const { service, updateMany, chargeRenewal } = setup({
        due: [trialRow({ cancelAtPeriodEnd: true })],
      });

      const summary = await service.runBillingCycle({ now: NOW });

      expect(summary).toMatchObject({ canceled: 1, renewed: 0 });
      expect(chargeRenewal).not.toHaveBeenCalled();
      expect(updateMany.mock.calls[0]![0].data).toMatchObject({
        status: SubscriptionStatus.CANCELED,
        canceledAt: NOW,
      });
    });
  });

  it('persists a providerRef the provider returns, but not when it returns none', async () => {
    const withRef = setup({
      due: [row()],
      charge: () => ({ outcome: 'succeeded', providerRef: 'ext_123' }),
    });
    await withRef.service.runBillingCycle({ now: NOW });
    expect(withRef.updateMany.mock.calls[0]![0].data).toMatchObject({ providerRef: 'ext_123' });

    const noRef = setup({ due: [row()], charge: () => ({ outcome: 'succeeded' }) });
    await noRef.service.runBillingCycle({ now: NOW });
    expect(noRef.updateMany.mock.calls[0]![0].data).not.toHaveProperty('providerRef');
  });

  describe('billing notifications (T8.7)', () => {
    it('notifies the member on a settled renewal, keyed to the new period end', async () => {
      const { service, renewalSucceeded, chargeFailed } = setup({ due: [row()] });

      await service.runBillingCycle({ now: NOW });

      expect(renewalSucceeded).toHaveBeenCalledTimes(1);
      expect(renewalSucceeded).toHaveBeenCalledWith(
        expect.objectContaining({
          id: 'sub-1',
          gymId: 'gym-1',
          userId: 'user-1',
          priceAmount: 5000,
          currency: 'USD',
        }),
        { nextPeriodEnd: new Date('2026-07-01T00:00:00.000Z'), wasTrial: false },
      );
      expect(chargeFailed).not.toHaveBeenCalled();
    });

    it('flags the renewal a trial conversion when the subscription was on TRIAL', async () => {
      const { service, renewalSucceeded } = setup({
        due: [row({ status: SubscriptionStatus.TRIAL })],
      });

      await service.runBillingCycle({ now: NOW });

      expect(renewalSucceeded).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'sub-1' }),
        expect.objectContaining({ wasTrial: true }),
      );
    });

    it('does not notify a renewal the conditional update did not apply (idempotency)', async () => {
      const { service, renewalSucceeded } = setup({ due: [row()], updateCount: 0 });

      await service.runBillingCycle({ now: NOW });

      expect(renewalSucceeded).not.toHaveBeenCalled();
    });

    it('warns the member on a fresh failed charge, keyed to rung 0', async () => {
      const { service, chargeFailed, renewalSucceeded } = setup({
        due: [row()],
        charge: () => ({ outcome: 'failed', reason: 'card_declined' }),
      });

      await service.runBillingCycle({ now: NOW });

      expect(chargeFailed).toHaveBeenCalledTimes(1);
      expect(chargeFailed).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'sub-1', userId: 'user-1' }),
        { rung: 0, periodEnd: new Date('2026-06-01T00:00:00.000Z') },
      );
      expect(renewalSucceeded).not.toHaveBeenCalled();
    });

    it('warns on each dunning rung, keyed to the observed retry count', async () => {
      const { service, chargeFailed } = setup({
        due: [
          row({
            status: SubscriptionStatus.PAST_DUE,
            currentPeriodEnd: new Date('2026-06-05T00:00:00.000Z'),
            paymentRetries: 1,
          }),
        ],
        charge: () => ({ outcome: 'failed', reason: 'card_declined' }),
      });

      await service.runBillingCycle({ now: NOW });

      expect(chargeFailed).toHaveBeenCalledWith(expect.objectContaining({ id: 'sub-1' }), {
        rung: 1,
        periodEnd: new Date('2026-06-05T00:00:00.000Z'),
      });
    });

    it('runs the trial-ending sweep once per cycle and surfaces its count', async () => {
      const { service, notifyTrialsEndingSoon } = setup({ due: [] });
      notifyTrialsEndingSoon.mockResolvedValueOnce({
        matched: 4,
        notified: 3,
        deduped: 1,
        errors: 0,
      });

      const summary = await service.runBillingCycle({ now: NOW });

      expect(notifyTrialsEndingSoon).toHaveBeenCalledTimes(1);
      expect(notifyTrialsEndingSoon).toHaveBeenCalledWith(NOW, 3);
      expect(summary.trialEndingWarned).toBe(3);
    });
  });
});

describe('SubscriptionBillingService automation triggers (T12.5)', () => {
  const subscriptionCtx = { entityId: 'sub-1', entityType: 'subscription' };

  it('fires membership_renewed and announces the PAID renewal invoice once the advance commits', async () => {
    const { service, dispatchForGym, announcePaid } = setup({ due: [row()] });

    await service.runBillingCycle({ now: NOW });

    expect(dispatchForGym).toHaveBeenCalledTimes(1);
    expect(dispatchForGym).toHaveBeenCalledWith('gym-1', 'membership_renewed', subscriptionCtx);
    expect(announcePaid).toHaveBeenCalledTimes(1);
    expect(announcePaid).toHaveBeenCalledWith(
      { gymId: 'gym-1' },
      expect.objectContaining({ id: 'inv-1' }),
    );
  });

  it('fires nothing when the renewal transaction rolls back', async () => {
    const { service, dispatchForGym, announcePaid } = setup({
      due: [row()],
      issueError: new Error('invoice insert failed'),
    });

    const summary = await service.runBillingCycle({ now: NOW });

    expect(summary.errors).toBe(1);
    expect(announcePaid).not.toHaveBeenCalled();
    expect(dispatchForGym).not.toHaveBeenCalled();
  });

  it('fires nothing for a renewal another runner already advanced', async () => {
    const { service, dispatchForGym, announcePaid } = setup({ due: [row()], updateCount: 0 });

    await service.runBillingCycle({ now: NOW });

    expect(announcePaid).not.toHaveBeenCalled();
    expect(dispatchForGym).not.toHaveBeenCalled();
  });

  it('fires payment_failed on the subscription when a renewal charge is declined', async () => {
    const { service, dispatchForGym } = setup({
      due: [row()],
      charge: () => ({ outcome: 'failed', reason: 'card_declined' }),
    });

    await service.runBillingCycle({ now: NOW });

    expect(dispatchForGym).toHaveBeenCalledTimes(1);
    expect(dispatchForGym).toHaveBeenCalledWith('gym-1', 'payment_failed', subscriptionCtx);
  });

  it('fires payment_failed on a failed dunning retry too', async () => {
    const { service, dispatchForGym } = setup({
      due: [
        row({
          status: SubscriptionStatus.PAST_DUE,
          currentPeriodEnd: new Date('2026-06-05T00:00:00.000Z'),
        }),
      ],
      charge: () => ({ outcome: 'failed', reason: 'card_declined' }),
    });

    await service.runBillingCycle({ now: NOW });

    expect(dispatchForGym).toHaveBeenCalledWith('gym-1', 'payment_failed', subscriptionCtx);
  });

  it('does not fire payment_failed when the failure write lost the race', async () => {
    const { service, dispatchForGym } = setup({
      due: [row()],
      charge: () => ({ outcome: 'failed', reason: 'card_declined' }),
      updateCount: 0,
    });

    await service.runBillingCycle({ now: NOW });

    expect(dispatchForGym).not.toHaveBeenCalled();
  });

  it('fires membership_cancelled when a scheduled cancellation takes effect', async () => {
    const { service, dispatchForGym, announcePaid } = setup({
      due: [row({ cancelAtPeriodEnd: true })],
    });

    await service.runBillingCycle({ now: NOW });

    expect(dispatchForGym).toHaveBeenCalledTimes(1);
    expect(dispatchForGym).toHaveBeenCalledWith('gym-1', 'membership_cancelled', subscriptionCtx);
    expect(announcePaid).not.toHaveBeenCalled();
  });

  it('just ends a period the same plan already follows: nothing charged, nobody told it was cancelled', async () => {
    const { service, updateMany, chargeRenewal, dispatchForGym } = setup({
      due: [row({ cancelAtPeriodEnd: true })],
      followedBy: { id: 'sub-next' },
    });

    const summary = await service.runBillingCycle({ now: NOW });

    expect(summary).toMatchObject({ canceled: 0, expired: 1, renewed: 0 });
    expect(updateMany.mock.calls[0]![0].data).toEqual({ status: SubscriptionStatus.EXPIRED });
    expect(chargeRenewal).not.toHaveBeenCalled();
    expect(dispatchForGym).not.toHaveBeenCalled();
  });

  it('fires membership_expired when the dunning ladder expires the subscription', async () => {
    const { service, dispatchForGym } = setup({
      due: [row({ status: SubscriptionStatus.PAST_DUE, paymentRetries: 3 })],
    });

    const summary = await service.runBillingCycle({ now: NOW });

    expect(summary.expired).toBe(1);
    expect(dispatchForGym).toHaveBeenCalledTimes(1);
    expect(dispatchForGym).toHaveBeenCalledWith('gym-1', 'membership_expired', subscriptionCtx);
  });

  it('does not fire membership_expired when the expiry write lost the race', async () => {
    const { service, dispatchForGym } = setup({
      due: [row({ status: SubscriptionStatus.PAST_DUE, paymentRetries: 3 })],
      updateCount: 0,
    });

    const summary = await service.runBillingCycle({ now: NOW });

    expect(summary.expired).toBe(0);
    expect(dispatchForGym).not.toHaveBeenCalled();
  });
});

describe('SubscriptionBillingService.runScheduled', () => {
  it('skips entirely when the feature flag is off', async () => {
    const { service, findMany, set } = setup({ enabled: false });
    await service.runScheduled();
    expect(set).not.toHaveBeenCalled();
    expect(findMany).not.toHaveBeenCalled();
  });

  it('skips when another instance holds the daily lock', async () => {
    const { service, findMany, set } = setup({ enabled: true, lock: null });
    await service.runScheduled();
    expect(set).toHaveBeenCalledTimes(1);
    expect(findMany).not.toHaveBeenCalled();
  });

  it('runs the sweep when enabled and the lock is won', async () => {
    const { service, findMany } = setup({ enabled: true, lock: 'OK', due: [] });
    await service.runScheduled();
    expect(findMany).toHaveBeenCalledTimes(1);
  });

  it('takes the lock with SET NX EX', async () => {
    const { service, set } = setup({ enabled: true, lock: 'OK' });
    await service.runScheduled();
    const args = set.mock.calls[0]!;
    expect(args[0]).toMatch(/^subscription-billing:lock:/);
    expect(args).toContain('NX');
  });
});

describe('SubscriptionBillingService — subscriptions paid by hand (provider flitt)', () => {
  it('never calls the gateway: an unpaid period end walks the failed-charge path', async () => {
    const { service, chargeRenewal, updateMany, chargeFailed, invoiceIssue, dispatchForGym } =
      setup({ due: [row({ provider: 'flitt' })] });

    const summary = await service.runBillingCycle({ now: NOW });

    expect(chargeRenewal).not.toHaveBeenCalled();
    expect(invoiceIssue).not.toHaveBeenCalled();
    expect(summary).toMatchObject({ pastDue: 1, renewed: 0, errors: 0 });
    expect(updateMany.mock.calls[0]![0].data).toEqual({ status: SubscriptionStatus.PAST_DUE });
    expect(dispatchForGym).toHaveBeenCalledWith('gym-1', 'payment_failed', {
      entityId: 'sub-1',
      entityType: 'subscription',
    });
    expect(chargeFailed).toHaveBeenCalledWith(expect.objectContaining({ id: 'sub-1' }), {
      rung: 0,
      periodEnd: new Date('2026-06-01T00:00:00.000Z'),
      manual: true,
    });
  });

  it('advances the dunning rung of a past-due manual subscription without a charge', async () => {
    const { service, chargeRenewal, updateMany } = setup({
      due: [
        row({
          provider: 'flitt',
          status: SubscriptionStatus.PAST_DUE,
          currentPeriodEnd: new Date('2026-06-05T00:00:00.000Z'),
          paymentRetries: 0,
        }),
      ],
    });

    const summary = await service.runBillingCycle({ now: NOW });

    expect(chargeRenewal).not.toHaveBeenCalled();
    expect(summary.pastDue).toBe(1);
    expect(updateMany.mock.calls[0]![0].data).toEqual({ paymentRetries: { increment: 1 } });
  });

  it('expires a manual subscription whose ladder is exhausted, exactly like a declined one', async () => {
    const { service, chargeRenewal, updateMany } = setup({
      due: [
        row({
          provider: 'flitt',
          status: SubscriptionStatus.PAST_DUE,
          currentPeriodEnd: new Date('2026-06-01T00:00:00.000Z'),
          paymentRetries: 3,
        }),
      ],
    });

    const summary = await service.runBillingCycle({ now: NOW });

    expect(chargeRenewal).not.toHaveBeenCalled();
    expect(summary.expired).toBe(1);
    expect(updateMany.mock.calls[0]![0].data).toEqual({ status: SubscriptionStatus.EXPIRED });
  });

  it('runs the pay-to-continue reminder sweep once per cycle and surfaces its count', async () => {
    const { service, notifyManualRenewalsDue } = setup({ due: [] });
    notifyManualRenewalsDue.mockResolvedValueOnce({
      matched: 2,
      notified: 2,
      deduped: 0,
      errors: 0,
    });

    const summary = await service.runBillingCycle({ now: NOW });

    expect(notifyManualRenewalsDue).toHaveBeenCalledWith(NOW, 3);
    expect(summary.manualRenewalReminded).toBe(2);
  });

  it('keeps charging a stub-provider subscription through the bound provider', async () => {
    const { service, chargeRenewal } = setup({ due: [row({ provider: 'stub' })] });

    const summary = await service.runBillingCycle({ now: NOW });

    expect(chargeRenewal).toHaveBeenCalledTimes(1);
    expect(summary.renewed).toBe(1);
  });
});
