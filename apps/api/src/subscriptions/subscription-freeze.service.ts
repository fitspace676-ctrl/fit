import {
  ConflictException,
  ForbiddenException,
  type HttpException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  AutomationTriggerType,
  DEFAULT_FREEZE_DAYS_PER_PERIOD,
  InvalidSubscriptionTransitionError,
  SubscriptionStatus,
  addDays,
  applyEvent,
  evaluateFreezeAllowance,
  freezeUntil,
  isLiveStatus,
} from '@fit/db';
import {
  CANCEL_DATE_INVALID_CODE,
  SUBSCRIPTION_NOT_CANCELABLE_CODE,
  gymSettingsStoredSchema,
  type CancelSubscriptionData,
  type CancelSubscriptionResponse,
  type ExtendSubscriptionData,
  type ExtendSubscriptionResponse,
  type FreezeSubscriptionData,
  type FreezeSubscriptionResponse,
  type UnfreezeSubscriptionResponse,
} from '@fit/types';
import { Prisma } from '@fit/db';
import { AutomationExecutorService } from '../automation/automation-executor.service';
import { TenantPrismaService } from '../common/prisma/tenant-prisma.service';
import { TenantContext } from '../common/tenant/tenant.context';
import { addZonedDays, zonedDayStart, zonedIsoDate } from '../reports/zoned-time.util';
import { isUpcoming, pushUpcoming, runningSubscriptionWhere } from './subscription-periods';
import { resumeFrozenSubscription } from './subscription-resume';

/** The interactive-transaction client the extended tenant client hands to a
 * `$transaction` callback — the full model surface minus the session-management
 * methods Prisma forbids inside a transaction, so a helper can run on the same tx.
 * Mirrors the alias in `reviews.service.ts`. */
type ScopedTransactionClient = Omit<
  TenantPrismaService['client'],
  '$connect' | '$disconnect' | '$on' | '$transaction' | '$use' | '$extends'
>;

/**
 * Member-facing subscription freeze / pause flow (T8.4).
 *
 * Runs on the **tenant-scoped** {@link TenantPrismaService}: every `subscription` /
 * `gymMember` query is auto-constrained to the caller's gym by the Prisma tenant
 * extension, and the caller may only act on *their own* subscription — the
 * subscription's `memberId` must equal the caller's resolved gym membership, never a
 * value off the wire (mirroring how {@link BookingsService} books a member for
 * themselves).
 *
 * The flow composes the two halves of the T8.3 / T8.4 subscription domain logic in
 * `@fit/db`, both pure and shared with the recurring-billing job:
 *
 * - **Legality** — every status change funnels through {@link applyEvent}, so an
 *   illegal pause (freezing a `PAST_DUE` / `CANCELED` / `EXPIRED` subscription) is
 *   rejected by the state machine, not re-derived here.
 * - **Policy** — {@link evaluateFreezeAllowance} enforces the plan's
 *   `freezeDaysPerPeriod` cap against the days already committed this period, and
 *   {@link resumeExtensionDays} compensates a resume by pushing `currentPeriodEnd`
 *   out by the days *actually* spent frozen (the full booked duration on an
 *   auto-resume, fewer when the member unfreezes early).
 *
 * Each mutation is a single interactive transaction, which keeps the status change
 * and everything written alongside it all-or-nothing. It does **not** by itself make
 * the read of `freezeDaysUsed` safe against a concurrent freeze — READ COMMITTED
 * takes no lock on a row merely read — so the allowance is claimed inside the
 * `UPDATE` that spends it (see {@link freezeWhere} and
 * `docs/adr/atomic-counters.md`).
 */
@Injectable()
export class SubscriptionFreezeService {
  constructor(
    private readonly prisma: TenantPrismaService,
    private readonly tenant: TenantContext,
    private readonly automation: AutomationExecutorService,
  ) {}

  /**
   * Freeze (pause) the calling member's subscription from `startDate` for
   * `durationDays`. Sets `status = FROZEN`, stamps `frozenAt` / `frozenUntil`, and
   * commits the requested days against the period's `freezeDaysUsed`. Failure modes:
   * `404 SUBSCRIPTION_NOT_FOUND` (unknown / not the caller's), `409 ALREADY_FROZEN`
   * (already paused), `409 SUBSCRIPTION_NOT_FREEZABLE` (a non-active state the state
   * machine refuses to freeze), and `422 EXCEEDS_FREEZE_ALLOWANCE` carrying
   * `remainingDays` when the request would overrun the plan's allowance. Losing a
   * race to a concurrent freeze produces one of those same four, never a new one —
   * see {@link freezeClaimLost}.
   */
  async freeze(id: string, input: FreezeSubscriptionData): Promise<FreezeSubscriptionResponse> {
    const memberId = await this.requireCallerMembership();
    return this.freezeWhere({ id, memberId }, input);
  }

  /**
   * Freeze a **specific member's** subscription from the staff console
   * (`POST /admin/subscriptions/:id/freeze`). Unlike {@link freeze} it does not pin
   * the subscription to the caller's own membership — a staff operator acts on the
   * member — but the tenant-scoped Prisma client still constrains `id` to the
   * caller's gym, so a cross-tenant id is a `404`. Shares freeze legality with
   * {@link freeze}, but bypasses and does not spend the member's freeze allowance.
   */
  async freezeForStaff(
    id: string,
    input: FreezeSubscriptionData,
  ): Promise<FreezeSubscriptionResponse> {
    return this.freezeWhere({ id }, input, { staff: true });
  }

  /**
   * Resume a **specific member's** frozen subscription from the staff console
   * (`POST /admin/subscriptions/:id/unfreeze`). The staff counterpart to
   * {@link unfreeze}; scoping is by the tenant-constrained `id` alone (see
   * {@link freezeForStaff}).
   */
  async unfreezeForStaff(id: string): Promise<UnfreezeSubscriptionResponse> {
    return this.unfreezeWhere({ id });
  }

  /** Grant extra usable days from the staff console, atomically with its audit entry. */
  async extendForStaff(
    id: string,
    input: ExtendSubscriptionData,
  ): Promise<ExtendSubscriptionResponse> {
    const gymId = this.tenant.gymId;
    return this.prisma.client.$transaction(async (tx) => {
      const subscription = await tx.subscription.findFirst({
        where: { id },
        select: {
          id: true,
          gymId: true,
          memberId: true,
          planId: true,
          status: true,
          currentPeriodEnd: true,
          canceledAt: true,
          member: { select: { userId: true } },
        },
      });
      if (!subscription) throw this.subscriptionNotFound();
      // Cancelled already, or from a coming day: a cancellation is not taken back.
      if (subscription.status === SubscriptionStatus.CANCELED || subscription.canceledAt) {
        throw new ConflictException({ code: 'SUBSCRIPTION_NOT_EXTENDABLE' });
      }
      const now = new Date();
      if (subscription.status === SubscriptionStatus.EXPIRED && subscription.planId !== null) {
        const held = await tx.subscription.findFirst({
          where: {
            id: { not: id },
            memberId: subscription.memberId,
            planId: subscription.planId,
            ...runningSubscriptionWhere(now),
          },
          select: { id: true },
        });
        if (held) {
          throw new ConflictException({
            message: 'This member already has an active subscription to this plan',
            code: 'ALREADY_SUBSCRIBED',
          });
        }
      }
      let newPeriodEnd: Date;
      if (subscription.currentPeriodEnd > now) {
        newPeriodEnd = addDays(subscription.currentPeriodEnd, input.days);
      } else {
        const gym = await tx.gym.findFirst({ where: { id: gymId }, select: { settings: true } });
        const zone = gymSettingsStoredSchema.parse(gym?.settings ?? {}).locale.timezone;
        // Give the member the whole final local day, including across daylight-saving changes.
        const nextDay = addZonedDays(zonedIsoDate(now, zone), input.days + 1, zone);
        newPeriodEnd = new Date(zonedDayStart(nextDay, zone).getTime() - 1);
      }
      // The state machine has no EXPIRED -> ACTIVE event; staff explicitly grant usable days.
      const status =
        subscription.status === SubscriptionStatus.EXPIRED
          ? SubscriptionStatus.ACTIVE
          : subscription.status;
      const claimed = await tx.subscription.updateMany({
        where: { id, status: subscription.status, currentPeriodEnd: subscription.currentPeriodEnd },
        data: { currentPeriodEnd: newPeriodEnd, status },
      });
      if (claimed.count === 0) {
        throw new ConflictException({ code: 'SUBSCRIPTION_CHANGED' });
      }
      // A membership bought to follow this one starts where this one ended; move it
      // with the new end, as a resume and a renewal do, so the two do not overlap
      // and the member keeps the days they were given.
      await pushUpcoming(
        tx,
        {
          id,
          gymId: subscription.gymId,
          memberId: subscription.memberId,
          planId: subscription.planId,
          from: subscription.currentPeriodEnd,
          end: newPeriodEnd,
        },
        now,
      );
      await tx.auditLog.create({
        data: {
          gymId,
          actorId: this.tenant.userId!,
          action: 'subscription.extended',
          targetId: subscription.member.userId,
          metadata: {
            subscriptionId: id,
            days: input.days,
            reason: input.reason?.trim() || null,
            from: subscription.currentPeriodEnd.toISOString(),
            to: newPeriodEnd.toISOString(),
            statusFrom: subscription.status,
            statusTo: status,
          },
        },
      });
      return { newPeriodEnd: newPeriodEnd.toISOString(), status };
    });
  }

  /**
   * Cancel a member's membership from the staff console, for good. `date` is the first
   * day it no longer works: today ends it at once and frees its plan, a later day only
   * brings its end forward to the start of that day, so the member trains until then.
   * A paused membership, or one that has not begun, can only be cancelled today.
   *
   * Nothing is deleted: the row, its invoices and payments stay, no money is returned,
   * and the end it had is kept in the audit entry written in the same transaction. A
   * membership bought to follow this one keeps its own dates.
   */
  async cancelForStaff(
    id: string,
    input: CancelSubscriptionData,
  ): Promise<CancelSubscriptionResponse> {
    const gymId = this.tenant.gymId;
    const { immediate, response } = await this.prisma.client.$transaction(async (tx) => {
      const sub = await tx.subscription.findFirst({
        where: { id },
        select: {
          status: true,
          currentPeriodStart: true,
          currentPeriodEnd: true,
          canceledAt: true,
          member: { select: { userId: true } },
        },
      });
      if (!sub) throw this.subscriptionNotFound();
      const now = new Date();
      const frozen = sub.status === SubscriptionStatus.FROZEN;
      if (!isLiveStatus(sub.status) || (!frozen && sub.currentPeriodEnd <= now)) {
        throw new ConflictException({
          message: 'This subscription is already over',
          code: SUBSCRIPTION_NOT_CANCELABLE_CODE,
        });
      }

      const gym = await tx.gym.findFirst({ where: { id: gymId }, select: { settings: true } });
      const zone = gymSettingsStoredSchema.parse(gym?.settings ?? {}).locale.timezone;
      const today = zonedIsoDate(now, zone);
      const upcoming = isUpcoming(sub, now);
      const immediate = input.date === today;
      const canceledAt = immediate ? now : zonedDayStart(input.date, zone);
      if (
        input.date < today ||
        (!immediate && (frozen || upcoming || canceledAt >= sub.currentPeriodEnd))
      ) {
        throw new UnprocessableEntityException({
          message: 'Pick today or a day before the membership ends',
          code: CANCEL_DATE_INVALID_CODE,
        });
      }

      // One that never began keeps the period it was sold with; a running one ends here.
      const periodEnd =
        upcoming || sub.currentPeriodEnd < canceledAt ? sub.currentPeriodEnd : canceledAt;
      const status = immediate ? applyEvent(sub.status, 'CANCEL') : sub.status;
      // Claims the row as it was read: an extension, a pause or a sale made meanwhile
      // refuses this rather than being overwritten.
      const { count } = await tx.subscription.updateMany({
        where: {
          id,
          status: sub.status,
          currentPeriodStart: sub.currentPeriodStart,
          currentPeriodEnd: sub.currentPeriodEnd,
        },
        data: {
          status,
          canceledAt,
          cancelAtPeriodEnd: true,
          currentPeriodEnd: periodEnd,
          ...(frozen ? { frozenAt: null, frozenUntil: null, freezeDaysCharged: 0 } : {}),
        },
      });
      if (count === 0) throw new ConflictException({ code: 'SUBSCRIPTION_CHANGED' });

      await tx.auditLog.create({
        data: {
          gymId,
          actorId: this.tenant.userId!,
          action: 'subscription.canceled_by_staff',
          targetId: sub.member.userId,
          metadata: {
            subscriptionId: id,
            canceledAt: canceledAt.toISOString(),
            reason: input.reason ?? null,
            periodStart: sub.currentPeriodStart.toISOString(),
            from: sub.currentPeriodEnd.toISOString(),
            to: periodEnd.toISOString(),
            statusFrom: sub.status,
            statusTo: status,
          },
        },
      });
      return { immediate, response: { status, canceledAt: canceledAt.toISOString() } };
    });

    // A later day is announced by the billing sweep, when that day comes.
    if (immediate) {
      void this.automation.dispatchForGym(gymId, AutomationTriggerType.membership_cancelled, {
        entityId: id,
        entityType: 'subscription',
      });
    }
    return response;
  }

  /**
   * Core freeze transaction, parameterised by the `where` that identifies the
   * subscription: `{ id, memberId }` for a member acting on their own membership,
   * `{ id }` for a staff operator (both tenant-scoped by the Prisma extension).
   */
  private async freezeWhere(
    where: Prisma.SubscriptionWhereInput,
    input: FreezeSubscriptionData,
    options: { staff?: boolean } = {},
  ): Promise<FreezeSubscriptionResponse> {
    const { subscriptionId, response } = await this.prisma.client.$transaction(async (tx) => {
      const subscription = await tx.subscription.findFirst({
        where,
        select: {
          id: true,
          status: true,
          freezeDaysUsed: true,
          member: { select: { userId: true } },
          currentPeriodStart: true,
          canceledAt: true,
          plan: { select: { freezeDaysPerPeriod: true } },
        },
      });
      if (!subscription) {
        throw this.subscriptionNotFound();
      }
      if (subscription.status === SubscriptionStatus.FROZEN) {
        throw new ConflictException({
          message: 'This subscription is already frozen',
          code: 'ALREADY_FROZEN',
        });
      }

      // Bought for a later day: there is nothing to pause yet.
      if (isUpcoming(subscription, new Date())) {
        throw new ConflictException({
          message: 'This subscription has not started yet',
          code: 'SUBSCRIPTION_NOT_FREEZABLE',
        });
      }

      // Cancelled from a coming day: resuming a pause would push that day out.
      if (subscription.canceledAt) {
        throw new ConflictException({
          message: 'This subscription is being cancelled',
          code: 'SUBSCRIPTION_NOT_FREEZABLE',
        });
      }

      // Legality first: the state machine owns which states may be paused. A
      // PAST_DUE / CANCELED / EXPIRED subscription cannot freeze, so reject before
      // touching any policy.
      const nextStatus = this.transition(subscription.status, 'FREEZE');

      const freezeDaysPerPeriod =
        subscription.plan?.freezeDaysPerPeriod ?? DEFAULT_FREEZE_DAYS_PER_PERIOD;
      if (!options.staff) {
        // Gym-level freeze policy (T12.16): a single freeze must fall within the
        // gym's configured min/max length. Both bounds are opt-in — `0` means "no
        // limit at that end" — so an unconfigured gym imposes nothing here and the
        // plan's own allowance (below) remains the only cap. The gym is pinned to the
        // caller's tenant, so the policy read is always the caller's own.
        const gym = await tx.gym.findFirst({
          where: { id: this.tenant.gymId },
          select: { settings: true },
        });
        const { minFreezeDays, maxFreezeDays } = gymSettingsStoredSchema.parse(
          gym?.settings ?? {},
        ).freeze;
        if (minFreezeDays > 0 && input.durationDays < minFreezeDays) {
          throw new UnprocessableEntityException({
            message: `A freeze must be at least ${minFreezeDays} day(s)`,
            code: 'BELOW_MIN_FREEZE_DAYS',
            minFreezeDays,
          });
        }
        if (maxFreezeDays > 0 && input.durationDays > maxFreezeDays) {
          throw new UnprocessableEntityException({
            message: `A freeze may be at most ${maxFreezeDays} day(s)`,
            code: 'EXCEEDS_MAX_FREEZE_DAYS',
            maxFreezeDays,
          });
        }

        const allowance = evaluateFreezeAllowance({
          freezeDaysPerPeriod,
          freezeDaysUsed: subscription.freezeDaysUsed,
          durationDays: input.durationDays,
        });
        if (!allowance.allowed) {
          throw new UnprocessableEntityException({
            message: `This freeze exceeds the plan's allowance; ${allowance.remainingDays} day(s) remain this period`,
            code: 'EXCEEDS_FREEZE_ALLOWANCE',
            remainingDays: allowance.remainingDays,
          });
        }
      }

      const startDate = new Date(input.startDate);
      const frozenUntilDate = freezeUntil(startDate, input.durationDays);

      // Staff grants only claim the observed status, without spending member days.
      // Member freezes claim the days rather than write back `used + durationDays`
      // (docs/adr/atomic-counters.md). The allowance check above cannot be the
      // guard: under READ COMMITTED two freeze requests both read the same
      // `freezeDaysUsed`, both find room, and the second write overwrites the
      // first — a member freezes past the plan's cap and both requests are told
      // they succeeded. So the cap is restated *inside* the statement, as "there
      // is still room for `durationDays`", and the database evaluates it against
      // the live row. `status` is pinned to the one the state machine just judged
      // freezable, so a request that lost the race to a concurrent freeze cannot
      // freeze an already-frozen subscription a second time.
      //
      // The pre-check is kept: it produces the friendly `remainingDays` for the
      // ordinary (uncontended) rejection, and it is what refuses a non-positive
      // duration — a bound the `lte` predicate alone would happily admit.
      const claimed = await tx.subscription.updateMany({
        where: {
          id: subscription.id,
          status: subscription.status,
          ...(!options.staff
            ? { freezeDaysUsed: { lte: freezeDaysPerPeriod - input.durationDays } }
            : {}),
        },
        data: {
          status: nextStatus,
          frozenAt: startDate,
          frozenUntil: frozenUntilDate,
          ...(!options.staff ? { freezeDaysUsed: { increment: input.durationDays } } : {}),
          // What this freeze took, so an early resume can give the rest back.
          freezeDaysCharged: options.staff ? 0 : input.durationDays,
        },
      });
      if (claimed.count === 0) {
        throw await this.freezeClaimLost(tx, subscription.id, freezeDaysPerPeriod, options.staff);
      }

      if (options.staff) {
        await tx.auditLog.create({
          data: {
            gymId: this.tenant.gymId,
            actorId: this.tenant.userId!,
            action: 'subscription.frozen_by_staff',
            targetId: subscription.member.userId,
            metadata: {
              subscriptionId: subscription.id,
              durationDays: input.durationDays,
              frozenAt: startDate.toISOString(),
              frozenUntil: frozenUntilDate.toISOString(),
            },
          },
        });
      }

      return {
        subscriptionId: subscription.id,
        response: { frozenUntil: frozenUntilDate.toISOString() },
      };
    });

    // Fire `membership_frozen` (T12.5) once the freeze has committed — best-effort
    // and not awaited, so automation can never block or fail the freeze itself.
    void this.automation.dispatchForGym(
      this.tenant.gymId,
      AutomationTriggerType.membership_frozen,
      { entityId: subscriptionId, entityType: 'subscription' },
    );
    return response;
  }

  /**
   * Explain a freeze claim that did not land. `count === 0` is a normal outcome,
   * not an error to swallow: the freeze is **refused**, and the caller is told why
   * in the same vocabulary the uncontended path uses, so no client learns a new
   * failure mode from losing a race.
   *
   * The row is re-read to say which of the claim's predicates failed. That read is
   * accurate by construction: the claim can only have matched nothing because the
   * competing writer already committed (had it still been open, our `updateMany`
   * would have blocked on its row lock rather than returning), so this statement's
   * fresh snapshot sees the state that beat us.
   *
   * - gone → `404 SUBSCRIPTION_NOT_FOUND` (the row was deleted mid-flight);
   * - now `FROZEN` → `409 ALREADY_FROZEN`, same as arriving second;
   * - some other state → `409 SUBSCRIPTION_NOT_FREEZABLE`, as if the state machine
   *   had seen that status;
   * - otherwise the allowance was spent → `422 EXCEEDS_FREEZE_ALLOWANCE` carrying
   *   the *recomputed* `remainingDays`, which is the honest figure now.
   */
  private async freezeClaimLost(
    tx: ScopedTransactionClient,
    id: string,
    freezeDaysPerPeriod: number,
    staff = false,
  ): Promise<HttpException> {
    const current = await tx.subscription.findFirst({
      where: { id },
      select: { status: true, freezeDaysUsed: true },
    });
    if (!current) {
      return this.subscriptionNotFound();
    }
    if (current.status === SubscriptionStatus.FROZEN) {
      return new ConflictException({
        message: 'This subscription is already frozen',
        code: 'ALREADY_FROZEN',
      });
    }
    try {
      applyEvent(current.status, 'FREEZE');
    } catch (error) {
      if (error instanceof InvalidSubscriptionTransitionError) {
        return new ConflictException({
          message: `A subscription in "${current.status}" cannot be frozen`,
          code: 'SUBSCRIPTION_NOT_FREEZABLE',
        });
      }
      throw error;
    }
    if (staff) {
      return new ConflictException({
        message: 'This subscription changed while it was being frozen',
        code: 'SUBSCRIPTION_NOT_FREEZABLE',
      });
    }
    const remainingDays = Math.max(0, freezeDaysPerPeriod - current.freezeDaysUsed);
    return new UnprocessableEntityException({
      message: `This freeze exceeds the plan's allowance; ${remainingDays} day(s) remain this period`,
      code: 'EXCEEDS_FREEZE_ALLOWANCE',
      remainingDays,
    });
  }

  /**
   * Resume the calling member's frozen subscription, early or at its scheduled end.
   * Sets `status = ACTIVE`, clears `frozenAt` / `frozenUntil`, and pushes
   * `currentPeriodEnd` out by the days actually spent frozen so the paused-for time
   * is given back. Failure modes: `404 SUBSCRIPTION_NOT_FOUND` and `409 NOT_FROZEN`
   * (the subscription is not currently paused).
   */
  async unfreeze(id: string): Promise<UnfreezeSubscriptionResponse> {
    const memberId = await this.requireCallerMembership();
    return this.unfreezeWhere({ id, memberId });
  }

  /**
   * Core unfreeze transaction, parameterised by the `where` that identifies the
   * subscription (see {@link freezeWhere}).
   */
  private async unfreezeWhere(
    where: Prisma.SubscriptionWhereInput,
  ): Promise<UnfreezeSubscriptionResponse> {
    return this.prisma.client.$transaction(async (tx) => {
      const subscription = await tx.subscription.findFirst({
        where,
        select: {
          id: true,
          gymId: true,
          memberId: true,
          planId: true,
          status: true,
          frozenAt: true,
          frozenUntil: true,
          currentPeriodEnd: true,
          freezeDaysUsed: true,
          freezeDaysCharged: true,
        },
      });
      if (!subscription) {
        throw this.subscriptionNotFound();
      }
      // `frozenUntil` may be null: a pause imported without an end date is still a
      // pause, and resuming it by hand is the only way it ever ends.
      if (subscription.status !== SubscriptionStatus.FROZEN || !subscription.frozenAt) {
        throw new ConflictException({
          message: 'This subscription is not frozen',
          code: 'NOT_FROZEN',
        });
      }

      const nextStatus = this.transition(subscription.status, 'UNFREEZE');
      const resumed = await resumeFrozenSubscription(
        tx,
        { ...subscription, frozenAt: subscription.frozenAt },
        nextStatus,
        new Date(),
      );
      // Lost to a concurrent resume (the hourly auto-resume, or a second tap).
      if (!resumed) {
        throw new ConflictException({
          message: 'This subscription is not frozen',
          code: 'NOT_FROZEN',
        });
      }

      return { newPeriodEnd: resumed.newPeriodEnd.toISOString() };
    });
  }

  /**
   * Apply a freeze/unfreeze event through the state machine, mapping its
   * `InvalidSubscriptionTransitionError` to a `409 SUBSCRIPTION_NOT_FREEZABLE` — a
   * subscription in a state the transition is not legal from (e.g. freezing a
   * `PAST_DUE` one). The `ALREADY_FROZEN` / `NOT_FROZEN` cases are caught earlier
   * with their own, more specific codes.
   */
  private transition(status: SubscriptionStatus, event: 'FREEZE' | 'UNFREEZE'): SubscriptionStatus {
    try {
      return applyEvent(status, event);
    } catch (error) {
      if (error instanceof InvalidSubscriptionTransitionError) {
        throw new ConflictException({
          message: `A subscription in "${status}" cannot be ${event === 'FREEZE' ? 'frozen' : 'resumed'}`,
          code: 'SUBSCRIPTION_NOT_FREEZABLE',
        });
      }
      throw error;
    }
  }

  /**
   * Resolve the calling user's membership in the current gym — the subscription's
   * owner. The session must carry a user and that user must be a member of this gym;
   * a non-member is a `403`. Mirrors {@link BookingsService.requireCallerMembership}.
   */
  private async requireCallerMembership(): Promise<string> {
    const userId = this.tenant.userId;
    if (!userId) {
      throw new ForbiddenException({
        message: 'A member session is required to manage a subscription',
        code: 'MEMBER_SESSION_REQUIRED',
      });
    }
    const member = await this.prisma.client.gymMember.findFirst({
      where: { userId },
      select: { id: true },
    });
    if (!member) {
      throw new ForbiddenException({
        message: 'You are not a member of this gym',
        code: 'NOT_A_MEMBER',
      });
    }
    return member.id;
  }

  /** `404` for an unknown subscription id or one that is not the caller's. */
  private subscriptionNotFound(): NotFoundException {
    return new NotFoundException({
      message: 'Subscription not found',
      code: 'SUBSCRIPTION_NOT_FOUND',
    });
  }
}
