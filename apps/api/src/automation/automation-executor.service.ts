import { SmsService } from '../sms/sms.service';
import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import {
  AutomationActionType,
  AutomationRunStatus,
  AutomationTriggerType,
  BookingStatus,
  GymStatus,
  InstanceStatus,
  MemberTaskStatus,
  NotificationCategory,
  NotificationChannel,
  Prisma,
  ServiceSessionStatus,
  SubscriptionStatus,
} from '@fit/db';
import {
  automationActionConfigSchema,
  interpolateMergeFields,
  automationConditionsSchema,
  evaluateAutomationConditions,
  parseTimingOffset,
  timingOffsetDays,
  AUTOMATION_TRIGGER_CATALOG,
  GYM_RECIPIENT_ACTION_MESSAGE,
  GYM_RECIPIENT_TRIGGERS,
  type AutomationEntityType,
  type AutomationOffer,
  type AutomationRecipient,
} from '@fit/types';
import { automationTriggerConfigSchema } from '@fit/types';
import { nothingBoughtNextWhere } from '../common/live-membership.util';
import { PrismaService } from '../prisma/prisma.service';
import { RedisService } from '../redis/redis.service';
import { emailFrom, MailerService } from '../mail/mailer.service';
import { renderBrandedEmail, escapeHtml, renderEmailParagraphs } from '../mail/branded-email';
import { resolveEmailLocale } from '../mail/email-locale';
import { emailStrings } from '../mail/email-strings';
import {
  AutomationMergeService,
  type AutomationBrand,
  type AutomationMergeTarget,
} from './automation-merge.service';
import { AutomationFactsService } from './automation-facts.service';
import { NotificationService } from '../notifications/notification.service';
import { LoyaltyPointsService } from '../loyalty/loyalty-points.service';
import { env } from '../config/env';

/**
 * What caused a dispatch — the entity the run is logged against and any extra
 * context the (currently stubbed) action would personalise with. `entityId` /
 * `entityType` are snapshotted onto the {@link AutomationRun}; `dedupeSince`
 * lets the time-based scanner skip a rule/entity pair it already fired today.
 */
export interface AutomationDispatchContext {
  entityId?: string;
  entityType?: AutomationEntityType;
  /**
   * The trigger being fired. Set by the executor before personalising, so the
   * merge service can address a gym-recipient trigger (`product_stock_low`) to
   * the gym instead of the member.
   */
  triggerType?: AutomationTriggerType;
  /** Scans already apply offsets to their date window; due runs must not queue again. */
  immediate?: boolean;
  /** Injectable event instant for scheduling and condition facts. */
  now?: Date;
  /** Scanner accounting without changing the public boolean result. */
  onConditionsSkipped?: () => void;
  /**
   * When set, a matching run for the same `(ruleId, entityId)` at or after this
   * instant makes the dispatch a no-op — the idempotency guard the daily scanner
   * uses so a re-run (or a second replica) never double-logs the same window.
   */
  dedupeSince?: Date;
  /**
   * The check-in count a `checkin_milestone` dispatch reached. When set, only rules
   * whose `triggerConfig.days` equals it fire — "10th visit" is not "50th visit".
   */
  milestone?: number;
  /** Who the rule addresses (the rule's `recipient`); the executor sets it. */
  recipient?: AutomationRecipient;
  /**
   * Extra merge values from the dispatcher or the rule (`cancelled_by`, the
   * offer tokens), layered over the resolved member / entity values.
   */
  extraValues?: Record<string, string>;
}

/** What a performed action leaves on its run row. */
interface ActionOutcome {
  status: AutomationRunStatus;
  detail: string;
}

/** The active-rule slice the executor loads to fire a trigger. */
const RULE_SELECT = {
  id: true,
  name: true,
  conditions: true,
  timingOffset: true,
  triggerConfig: true,
  triggerType: true,
  actionType: true,
  actionConfig: true,
  recipient: true,
} satisfies Prisma.AutomationRuleSelect;

type RuleRecord = Prisma.AutomationRuleGetPayload<{ select: typeof RULE_SELECT }>;

/** The outcome of one time-based scan pass, returned for logging and assertion. */
export interface AutomationScanSummary {
  /** ISO instant the scan ran for. */
  now: string;
  /** ACTIVE gyms enumerated. */
  gymsProcessed: number;
  /** Active `membership_expiring` rules considered across all gyms. */
  rulesMatched: number;
  /** Runs recorded this pass (one per newly-matched subscription/rule pair). */
  runsRecorded: number;
  /** Matches skipped because a run for the same window already existed. */
  runsSkipped: number;
  conditionsSkipped: number;
}

/** Cron: the time-based scanner — daily 07:00 (server time), a morning sweep. */
const SCAN_CRON = '0 7 * * *';

/** How long the scanner's Redis lock is held — long enough to dedupe replicas
 *  firing the same minute, short enough to expire before the next daily window. */
const LOCK_TTL_SECONDS = 3_600;

/** Milliseconds in a day, for the scanner's look-ahead window arithmetic. */
const DAY_MS = 24 * 60 * 60 * 1_000;

/**
 * Automation executor (T12.5).
 *
 * The engine behind the {@link AutomationRule}s the console configures — it fires
 * a rule's action and records an {@link AutomationRun}. It reaches rules two ways:
 *
 *   • **Event-driven** — {@link dispatchForGym} is called inline from a domain
 *     action (today `member_joined`, when a member is created) and fires every
 *     active rule on that trigger immediately. Callers `void` it so automation
 *     never blocks (or fails) the action that triggered it.
 *   • **Time-based** — a daily {@link runScan} cron finds active
 *     `membership_expiring` rules and records a run per subscription whose paid
 *     period ends within the rule's look-ahead window (`triggerConfig.days`).
 *
 * Email, push (through {@link NotificationService}) and member tasks are really
 * delivered; SMS uses the gym's connected and enabled Sender integration.
 *
 * Like the other crons ({@link OpsNotificationsService}, the billing sweep) the
 * scanner is deliberately **cross-tenant**: it reads every gym and its rules /
 * subscriptions through the unscoped {@link PrismaService} with an explicit
 * `gymId`, gated by a feature flag and a per-day Redis lock so a multi-replica
 * deploy scans exactly once.
 */
@Injectable()
export class AutomationExecutorService {
  private readonly logger = new Logger(AutomationExecutorService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly merge: AutomationMergeService,
    private readonly mailer: MailerService,
    private readonly facts: AutomationFactsService,
    private readonly notifications: NotificationService,
    private readonly loyalty: LoyaltyPointsService,
    private readonly sms: SmsService,
  ) {}

  /**
   * Fire every active, non-template rule on `triggerType` for one gym, recording
   * a run each. Runs on the unscoped client with an explicit `gymId`, so it works
   * both inline in a request and from the tenant-less cron. Returns the number of
   * runs recorded. Never throws: a per-rule failure is logged and recorded as a
   * `FAILED` run so one broken rule can't sink the trigger (or its caller).
   */
  async dispatchForGym(
    gymId: string,
    triggerType: AutomationTriggerType,
    context: AutomationDispatchContext = {},
  ): Promise<number> {
    let rules: RuleRecord[];
    try {
      rules = await this.prisma.client.automationRule.findMany({
        where: { gymId, triggerType, active: true, isTemplate: false },
        select: RULE_SELECT,
      });
    } catch (error) {
      this.logger.warn(
        `Automation dispatch for ${triggerType} (gym ${gymId}) could not load rules: ${errMsg(error)}`,
      );
      return 0;
    }

    if (
      triggerType === AutomationTriggerType.checkin_milestone &&
      context.milestone !== undefined
    ) {
      rules = rules.filter(
        (rule) =>
          automationTriggerConfigSchema.safeParse(rule.triggerConfig).data?.days ===
          context.milestone,
      );
    }

    let recorded = 0;
    for (const rule of rules) {
      if (await this.fireRule(gymId, rule, context)) {
        recorded += 1;
      }
    }
    return recorded;
  }

  /**
   * Fire one specific rule, honouring the optional dedupe guard. The seam both
   * paths share: {@link dispatchForGym} loops it over every rule on a trigger,
   * the scanner calls it once per matched (rule, subscription). Returns whether a
   * run was recorded (false when the dedupe guard skipped it). Never throws.
   */
  async fireRule(
    gymId: string,
    rule: RuleRecord,
    context: AutomationDispatchContext = {},
  ): Promise<boolean> {
    try {
      if (
        context.dedupeSince &&
        (await this.alreadyRan(gymId, rule.id, context.entityId, context.dedupeSince))
      )
        return false;
      if (!(await this.conditionsMet(gymId, rule, context))) {
        this.logger.debug(`Automation rule ${rule.id}: conditions not met`);
        context.onConditionsSkipped?.();
        return false;
      }
      const now = context.now ?? new Date();
      const offset = parseTimingOffset(rule.timingOffset).ms;
      const trigger = AUTOMATION_TRIGGER_CATALOG.find((entry) => entry.value === rule.triggerType);
      // "1 day before the class": a negative offset on an anchored trigger counts
      // back from the class / session start, not from the moment it was booked.
      if (offset < 0 && context.immediate !== true && trigger?.anchor === 'entity_start') {
        const startsAt = await this.entityStartsAt(gymId, context);
        if (!startsAt) {
          await this.writeRun(gymId, rule, context, {
            status: AutomationRunStatus.SKIPPED,
            detail: 'Entity not found',
          });
          return true;
        }
        const scheduledFor = new Date(startsAt.getTime() + offset);
        // Already inside the window (booked late): send now rather than never.
        if (scheduledFor.getTime() <= now.getTime())
          return await this.recordRun(gymId, rule, context);
        await this.queueRun(gymId, rule, context, scheduledFor, now);
        return true;
      }
      if (offset > 0 && context.immediate !== true && trigger?.kind !== 'scan') {
        await this.queueRun(gymId, rule, context, new Date(now.getTime() + offset), now);
        return true;
      }
      return await this.recordRun(gymId, rule, context);
    } catch (error) {
      this.logger.warn(`Automation rule ${rule.id} failed: ${errMsg(error)}`);
      return false;
    }
  }

  /** Write a QUEUED row the due sweep delivers at `scheduledFor`. */
  private async queueRun(
    gymId: string,
    rule: RuleRecord,
    context: AutomationDispatchContext,
    scheduledFor: Date,
    now: Date,
  ): Promise<void> {
    await this.prisma.client.automationRun.create({
      data: {
        gymId,
        ruleId: rule.id,
        triggerType: rule.triggerType,
        status: 'QUEUED',
        entityId: context.entityId ?? null,
        entityType: context.entityType ?? null,
        scheduledFor,
        ranAt: now,
        detail: `Scheduled for ${scheduledFor.toISOString()}`,
      },
    });
  }

  /** Write a finished run row with `outcome`. Throws on a write error. */
  private async writeRun(
    gymId: string,
    rule: RuleRecord,
    context: AutomationDispatchContext,
    outcome: ActionOutcome,
  ): Promise<void> {
    await this.prisma.client.automationRun.create({
      data: {
        gymId,
        ruleId: rule.id,
        triggerType: rule.triggerType,
        status: outcome.status,
        entityId: context.entityId ?? null,
        entityType: context.entityType ?? null,
        detail: outcome.detail.slice(0, 500),
      },
    });
  }

  /** When the booked class / PT session starts, within `gymId`; null if unknown. */
  private async entityStartsAt(
    gymId: string,
    context: AutomationDispatchContext,
  ): Promise<Date | null> {
    const id = context.entityId;
    if (!id) return null;
    if (context.entityType === 'booking') {
      const booking = await this.prisma.client.booking.findFirst({
        where: { id, gymId },
        select: { classInstanceId: true },
      });
      if (!booking) return null;
      const instance = await this.prisma.client.classInstance.findFirst({
        where: { id: booking.classInstanceId, gymId },
        select: { startsAt: true },
      });
      return instance?.startsAt ?? null;
    }
    if (context.entityType === 'service_session') {
      const session = await this.prisma.client.serviceSession.findFirst({
        where: { id, gymId },
        select: { startsAt: true },
      });
      return session?.startsAt ?? null;
    }
    return null;
  }

  /**
   * Why a queued reminder for an anchored trigger (`class_booked`,
   * `pt_session_booked`) must not go out any more: the booking was cancelled
   * (or the class was), or the PT session was cancelled or released. Null when
   * it still stands. Other triggers are not checked: a follow-up to a
   * cancellation or a no-show is about exactly such a booking.
   */
  private async anchorCancelled(
    gymId: string,
    rule: RuleRecord,
    context: AutomationDispatchContext,
  ): Promise<string | null> {
    const trigger = AUTOMATION_TRIGGER_CATALOG.find((entry) => entry.value === rule.triggerType);
    const id = context.entityId;
    if (trigger?.anchor !== 'entity_start' || !id) return null;
    if (context.entityType === 'booking') {
      const booking = await this.prisma.client.booking.findFirst({
        where: { id, gymId },
        select: { status: true, classInstanceId: true },
      });
      const live =
        booking?.status === BookingStatus.BOOKED || booking?.status === BookingStatus.ATTENDED;
      const instance = live
        ? await this.prisma.client.classInstance.findFirst({
            where: { id: booking.classInstanceId, gymId },
            select: { status: true },
          })
        : null;
      return instance && instance.status !== InstanceStatus.CANCELED ? null : 'Booking cancelled';
    }
    if (context.entityType === 'service_session') {
      const session = await this.prisma.client.serviceSession.findFirst({
        where: { id, gymId },
        select: { status: true, memberId: true },
      });
      return session && session.status !== ServiceSessionStatus.CANCELLED && session.memberId
        ? null
        : 'Session cancelled';
    }
    return null;
  }

  private async conditionsMet(
    gymId: string,
    rule: RuleRecord,
    context: AutomationDispatchContext,
  ): Promise<boolean> {
    // A gym-recipient trigger has no member to describe, so its conditions are
    // treated as empty rather than failing every member-fact comparison.
    if (GYM_RECIPIENT_TRIGGERS.has(rule.triggerType)) return true;
    const parsed = automationConditionsSchema.safeParse(rule.conditions);
    if (!parsed.success) return false;
    if (parsed.data.length === 0) return true;
    const memberId = await this.merge.resolveMemberId(gymId, context);
    if (!memberId) return false;
    const facts = await this.facts.loadConditionFacts(gymId, memberId, context.now, {
      entityId: context.entityId,
      entityType: context.entityType,
    });
    return facts !== null && evaluateAutomationConditions(parsed.data, facts);
  }

  /** Only scheduled rows are eligible; historical QUEUED logs with no due date stay untouched. */
  @Cron('*/10 * * * *', { name: 'automation-due-queued' })
  async runDueQueued(now = new Date()): Promise<void> {
    if (!env.AUTOMATION_EXECUTOR_ENABLED) return;
    if (!(await this.acquireLock('automation:queued:lock', 600))) return;
    try {
      const runs = await this.prisma.client.automationRun.findMany({
        where: { status: 'QUEUED', scheduledFor: { lte: now } },
        orderBy: [{ scheduledFor: 'asc' }, { id: 'asc' }],
        take: 200,
      });
      for (const run of runs) {
        try {
          const rule = await this.prisma.client.automationRule.findFirst({
            where: { id: run.ruleId, gymId: run.gymId, active: true, isTemplate: false },
            select: RULE_SELECT,
          });
          const context: AutomationDispatchContext = {
            entityId: run.entityId ?? undefined,
            entityType: run.entityType as AutomationEntityType | undefined,
            immediate: true,
            now,
          };
          const cancelled = rule ? await this.anchorCancelled(run.gymId, rule, context) : null;
          const outcome = !rule
            ? { status: AutomationRunStatus.SKIPPED, detail: 'Rule inactive' }
            : cancelled
              ? { status: AutomationRunStatus.SKIPPED, detail: cancelled }
              : !(await this.conditionsMet(run.gymId, rule, context))
                ? { status: AutomationRunStatus.SKIPPED, detail: 'Conditions no longer met' }
                : await this.performAction(run.gymId, rule, context);
          await this.prisma.client.automationRun.updateMany({
            where: { id: run.id, gymId: run.gymId, status: 'QUEUED' },
            data: { status: outcome.status, detail: outcome.detail.slice(0, 500), ranAt: now },
          });
        } catch (error) {
          this.logger.warn(`Queued automation ${run.id} failed: ${errMsg(error)}`);
        }
      }
    } catch (error) {
      this.logger.error(`Queued automation sweep failed: ${errMsg(error)}`);
    }
  }

  /**
   * Perform one rule's action and record the run. `email`, `push_notification`
   * and `create_task` are delivered; `sms` uses the gym's Sender integration.
   * Returns whether a run row was written.
   *
   * Delivery happens before the row is written so its outcome can be recorded
   * truthfully — a run that says `SUCCESS` now means a message left the building
   * (or that we said plainly why it didn't).
   */
  private async recordRun(
    gymId: string,
    rule: RuleRecord,
    context: AutomationDispatchContext,
  ): Promise<boolean> {
    const outcome = await this.performAction(gymId, rule, context);

    try {
      await this.writeRun(gymId, rule, context, outcome);
      return true;
    } catch (error) {
      this.logger.warn(`Automation run for rule ${rule.id} failed to record: ${errMsg(error)}`);
      // Best-effort: try to leave a FAILED breadcrumb, but never rethrow.
      try {
        await this.prisma.client.automationRun.create({
          data: {
            gymId,
            ruleId: rule.id,
            triggerType: rule.triggerType,
            status: AutomationRunStatus.FAILED,
            entityId: context.entityId ?? null,
            entityType: context.entityType ?? null,
            detail: `Dispatch failed: ${errMsg(error)}`.slice(0, 500),
          },
        });
      } catch {
        // Swallow — the original warning already recorded the problem.
      }
      return false;
    }
  }

  /**
   * Carry out a rule's action, returning what the run row should say about it.
   *
   * Never throws. `member_joined` dispatches this fire-and-forget from member
   * creation, so a mail outage must become a `FAILED` row, not an exception
   * escaping into a request that was only trying to add someone to the roster.
   */
  private async performAction(
    gymId: string,
    rule: RuleRecord,
    context: AutomationDispatchContext,
  ): Promise<ActionOutcome> {
    try {
      const action = automationActionConfigSchema.safeParse(rule.actionConfig);
      if (!action.success) {
        return {
          status: AutomationRunStatus.FAILED,
          detail: 'Action not sent — this rule has no usable message',
        };
      }

      const toGym = GYM_RECIPIENT_TRIGGERS.has(rule.triggerType);
      if (toGym && rule.actionType !== AutomationActionType.email) {
        return { status: AutomationRunStatus.SKIPPED, detail: GYM_RECIPIENT_ACTION_MESSAGE };
      }

      const recipient: AutomationRecipient = rule.recipient === 'trainer' ? 'trainer' : 'member';
      const brand = await this.merge.brand(gymId);
      const target = await this.merge.resolve(
        gymId,
        {
          ...context,
          triggerType: rule.triggerType,
          recipient,
          extraValues: { ...context.extraValues, ...offerValues(action.data.offer) },
        },
        brand,
      );
      const outcome = await this.deliver(gymId, rule, context, target, brand, {
        subject: action.data.subject ?? '',
        body: action.data.body,
        toGym,
      });
      const bonus = recipient === 'member' ? (action.data.offer?.bonusPoints ?? 0) : 0;
      return await this.applyBonus(gymId, rule, context, target, bonus, outcome);
    } catch (error) {
      if (rule.actionType === AutomationActionType.sms) {
        this.logger.warn(`Automation SMS for rule ${rule.id} failed`);
        return { status: AutomationRunStatus.FAILED, detail: 'SMS failed: unreachable' };
      }
      const label = actionLabel(rule.actionType);
      this.logger.warn(
        `Automation ${label.toLowerCase()} for rule ${rule.id} failed: ${errMsg(error)}`,
      );
      return { status: AutomationRunStatus.FAILED, detail: `${label} failed: ${errMsg(error)}` };
    }
  }

  /**
   * Credit a rule's offer bonus to the member it is about, once per rule and
   * entity, when the action went out and the gym runs a loyalty programme. A
   * credit that fails is logged; the message has already been sent either way.
   */
  private async applyBonus(
    gymId: string,
    rule: RuleRecord,
    context: AutomationDispatchContext,
    target: AutomationMergeTarget | null,
    points: number,
    outcome: ActionOutcome,
  ): Promise<ActionOutcome> {
    if (points <= 0 || !target?.memberId || outcome.status !== AutomationRunStatus.SUCCESS) {
      return outcome;
    }
    let awarded = false;
    try {
      awarded = await this.loyalty.awardAutomationBonus(
        gymId,
        target.memberId,
        points,
        `automation:${rule.id}:${context.entityId ?? target.memberId}`,
        rule.name,
      );
    } catch (error) {
      this.logger.warn(`Automation bonus for rule ${rule.id} failed: ${errMsg(error)}`);
    }
    return awarded ? { ...outcome, detail: `${outcome.detail} (+${points} points)` } : outcome;
  }

  /** Send the personalised message through the rule's action. Throws on transport errors. */
  private async deliver(
    gymId: string,
    rule: RuleRecord,
    context: AutomationDispatchContext,
    target: AutomationMergeTarget | null,
    brand: AutomationBrand,
    message: { subject: string; body: string; toGym: boolean },
  ): Promise<ActionOutcome> {
    const { toGym } = message;
    const subject = interpolateMergeFields(message.subject, target?.values ?? {});
    const body = interpolateMergeFields(message.body, target?.values ?? {});
    if (rule.actionType === AutomationActionType.push_notification) {
      return await this.sendPush(gymId, rule, context, target, subject || rule.name, body);
    }
    if (rule.actionType === AutomationActionType.create_task) {
      return await this.createTask(gymId, context, body);
    }
    if (rule.actionType === AutomationActionType.sms) {
      const result = await this.sms.send(gymId, {
        to: target?.phone,
        content: body,
        kind: 'informational',
        ...(target?.userId ? { log: { userId: target.userId, kind: 'AUTOMATION' } } : {}),
      });
      if (result.status === 'sent')
        return { status: AutomationRunStatus.SUCCESS, detail: 'SMS sent' };
      if (result.status === 'failed')
        return { status: AutomationRunStatus.FAILED, detail: `SMS failed: ${result.reason}` };
      const details = {
        not_configured: 'SMS not sent: no SMS provider connected',
        invalid_phone: 'SMS not sent: no usable recipient phone',
        empty: 'SMS not sent: empty message',
      };
      return { status: AutomationRunStatus.SKIPPED, detail: details[result.reason] };
    }
    if (rule.actionType !== AutomationActionType.email) {
      return {
        status: AutomationRunStatus.SUCCESS,
        detail: `Action not delivered yet; message: ${body.slice(0, 300)}`,
      };
    }
    if (toGym && target && !target.recipient) {
      return {
        status: AutomationRunStatus.SUCCESS,
        detail: 'No gym email configured — nothing sent',
      };
    }
    if (!target?.recipient) {
      return {
        status: AutomationRunStatus.SUCCESS,
        detail: 'No recipient for this trigger — nothing sent',
      };
    }

    // The same expansion the one-off staff email uses: a known token with no
    // value is blanked, so a raw `{{…}}` can never reach a member.

    const locale = resolveEmailLocale(brand.language);
    const html = renderBrandedEmail({
      locale,
      senderName: escapeHtml(brand.name),
      heading: escapeHtml(subject),
      contentHtml: renderEmailParagraphs(body),
      footerNote: escapeHtml(emailStrings(locale).shell.sentBy(brand.name)),
    });

    const { sent } = await this.mailer.send({
      from: emailFrom(brand.name),
      to: target.recipient,
      subject,
      html,
      text: body,
      ...(target.userId ? { log: { gymId, userId: target.userId, kind: 'AUTOMATION' } } : {}),
    });

    // An unconfigured transport is a skip, not a failure — a dev machine with no
    // RESEND_API_KEY should read honestly rather than fill the log with FAILED.
    return sent
      ? {
          status: AutomationRunStatus.SUCCESS,
          detail: toGym ? `Emailed gym ${target.recipient}` : `Emailed ${target.recipient}`,
        }
      : {
          status: AutomationRunStatus.SUCCESS,
          detail: 'Email not sent — mail transport is not configured',
        };
  }

  /**
   * Push + in-app notification to the member the trigger is about. Deduped per
   * rule, entity and UTC day, so a re-run never notifies twice. Throws on a
   * transport error; {@link performAction} turns that into a `FAILED` run.
   */
  private async sendPush(
    gymId: string,
    rule: RuleRecord,
    context: AutomationDispatchContext,
    target: AutomationMergeTarget | null,
    title: string,
    body: string,
  ): Promise<ActionOutcome> {
    // The resolved recipient's account: the member's, or the trainer's for a
    // trainer-recipient rule.
    const userId = target?.userId;
    if (!userId) return { status: AutomationRunStatus.SUCCESS, detail: 'No recipient' };

    const day = (context.now ?? new Date()).toISOString().slice(0, 10);
    const result = await this.notifications.send({
      gymId,
      userId,
      category: NotificationCategory.SYSTEM,
      kind: 'AUTOMATION',
      title,
      body,
      channels: [NotificationChannel.PUSH, NotificationChannel.IN_APP],
      dedupeKey: `automation:${rule.id}:${context.entityId ?? target.memberId ?? userId}:${day}`,
    });
    if (result.deduped) {
      return { status: AutomationRunStatus.SKIPPED, detail: 'Already notified today' };
    }
    const pushed = result.delivered.some(
      (entry) => entry.channel === NotificationChannel.PUSH && entry.pending !== true,
    );
    if (pushed) {
      const devices = await this.prisma.client.pushToken.count({
        where: { userId },
      });
      return { status: AutomationRunStatus.SUCCESS, detail: `Pushed to ${devices} device(s)` };
    }
    if (result.delivered.some((entry) => entry.channel === NotificationChannel.IN_APP)) {
      return {
        status: AutomationRunStatus.SUCCESS,
        detail: 'In-app notification delivered (no push device)',
      };
    }
    return {
      status: AutomationRunStatus.SUCCESS,
      detail: 'Notification not delivered — member muted these channels',
    };
  }

  /** A follow-up task on the member's profile, titled with the rule's message. */
  private async createTask(
    gymId: string,
    context: AutomationDispatchContext,
    body: string,
  ): Promise<ActionOutcome> {
    const memberId = await this.merge.resolveMemberId(gymId, context);
    if (!memberId) {
      return { status: AutomationRunStatus.SUCCESS, detail: 'No member for this trigger' };
    }
    const title = body.slice(0, 200);
    await this.prisma.client.memberTask.create({
      data: {
        gymId,
        memberId,
        title,
        dueDate: null,
        assignee: null,
        status: MemberTaskStatus.PENDING,
      },
    });
    return { status: AutomationRunStatus.SUCCESS, detail: `Task created: ${title}` };
  }

  /** Whether a run for this `(ruleId, entityId)` already exists at/after `since`. */
  private async alreadyRan(
    gymId: string,
    ruleId: string,
    entityId: string | undefined,
    since: Date,
  ): Promise<boolean> {
    const existing = await this.prisma.client.automationRun.findFirst({
      where: { gymId, ruleId, entityId: entityId ?? null, ranAt: { gte: since } },
      select: { id: true },
    });
    return existing !== null;
  }

  // -------------------------------------------------------------------------
  // Time-based scanner
  // -------------------------------------------------------------------------

  /** Daily scanner cron entry point (07:00). Gated by the feature flag + a lock. */
  @Cron(SCAN_CRON, { name: 'automation-scan' })
  async runScan(): Promise<void> {
    if (!env.AUTOMATION_EXECUTOR_ENABLED) {
      this.logger.debug('Automation scanner disabled (feature flag unset) — skipping');
      return;
    }
    if (!(await this.acquireLock())) {
      this.logger.debug('Another instance holds the automation scan lock — skipping');
      return;
    }
    this.logger.log('Running automation time-based scan');
    try {
      const summaries = await Promise.all([
        this.scanMembershipExpiring(),
        this.scanBirthdays(),
        this.scanNoCheckin(),
        this.scanInvoiceOverdue(),
      ]);
      const summary = summaries.reduce(
        (total, item) => ({
          ...total,
          rulesMatched: total.rulesMatched + item.rulesMatched,
          runsRecorded: total.runsRecorded + item.runsRecorded,
          runsSkipped: total.runsSkipped + item.runsSkipped,
          conditionsSkipped: total.conditionsSkipped + item.conditionsSkipped,
        }),
        {
          ...summaries[0],
          rulesMatched: 0,
          runsRecorded: 0,
          runsSkipped: 0,
          conditionsSkipped: 0,
        },
      );
      this.logger.log(
        `Automation scan: ${summary.runsRecorded} recorded, ${summary.runsSkipped} skipped across ` +
          `${summary.rulesMatched} rules / ${summary.gymsProcessed} gyms; ${summary.conditionsSkipped} conditions skipped`,
      );
    } catch (error) {
      this.logger.error(`Automation scan failed: ${errMsg(error)}`);
    }
  }

  /**
   * The `membership_expiring` sweep: for every ACTIVE gym, load its active rules
   * on that trigger and record a run for each ACTIVE subscription whose
   * `currentPeriodEnd` lands on the day `triggerConfig.days` from now. Idempotent
   * within a day via {@link AutomationDispatchContext.dedupeSince} keyed to the
   * gym-day, so a re-run or a second replica never double-logs. `now` is
   * injectable for deterministic tests.
   */
  async scanMembershipExpiring(options?: { now?: Date }): Promise<AutomationScanSummary> {
    return this.scanTrigger('membership_expiring', options?.now ?? new Date());
  }

  async scanBirthdays(options?: { now?: Date }): Promise<AutomationScanSummary> {
    return this.scanTrigger('birthday', options?.now ?? new Date());
  }
  async scanNoCheckin(options?: { now?: Date }): Promise<AutomationScanSummary> {
    return this.scanTrigger('no_checkin', options?.now ?? new Date());
  }
  async scanInvoiceOverdue(options?: { now?: Date }): Promise<AutomationScanSummary> {
    return this.scanTrigger('invoice_overdue', options?.now ?? new Date());
  }

  private async scanTrigger(
    triggerType: AutomationTriggerType,
    now: Date,
  ): Promise<AutomationScanSummary> {
    const summary: AutomationScanSummary = {
      now: now.toISOString(),
      gymsProcessed: 0,
      rulesMatched: 0,
      runsRecorded: 0,
      runsSkipped: 0,
      conditionsSkipped: 0,
    };
    const gyms = await this.prisma.client.gym.findMany({
      where: { status: GymStatus.ACTIVE },
      select: { id: true },
      orderBy: { createdAt: 'asc' },
    });
    for (const gym of gyms) {
      summary.gymsProcessed++;
      const rules = await this.prisma.client.automationRule.findMany({
        where: { gymId: gym.id, triggerType, active: true, isTemplate: false },
        select: RULE_SELECT,
      });
      for (const rule of rules) {
        const config = automationTriggerConfigSchema.safeParse(rule.triggerConfig).data;
        if (
          (triggerType === 'membership_expiring' || triggerType === 'no_checkin') &&
          !config?.days
        )
          continue;
        let offset: number;
        try {
          offset = timingOffsetDays(rule.timingOffset);
        } catch {
          continue;
        }
        summary.rulesMatched++;
        const entities = await this.scanEntities(
          gym.id,
          triggerType,
          config?.days ?? 0,
          offset,
          now,
        );
        for (const entity of entities) {
          let conditionsSkipped = false;
          const recorded = await this.fireRule(gym.id, rule, {
            entityId: entity.id,
            entityType: entity.entityType,
            dedupeSince: startOfUtcDay(now),
            immediate: true,
            now,
            onConditionsSkipped: () => {
              conditionsSkipped = true;
            },
          });
          if (recorded) summary.runsRecorded++;
          else if (conditionsSkipped) summary.conditionsSkipped++;
          else summary.runsSkipped++;
        }
      }
    }
    return summary;
  }

  private async scanEntities(
    gymId: string,
    trigger: AutomationTriggerType,
    days: number,
    offset: number,
    now: Date,
  ): Promise<{ id: string; entityType: AutomationEntityType }[]> {
    if (trigger === 'membership_expiring') {
      const subs = await this.prisma.client.subscription.findMany({
        where: {
          gymId,
          status: { in: [SubscriptionStatus.ACTIVE, SubscriptionStatus.TRIAL] },
          currentPeriodStart: { lte: now },
          currentPeriodEnd: utcDayWindow(now, days + offset),
          ...nothingBoughtNextWhere(now),
        },
        select: { id: true },
      });
      return subs.map((sub) => ({ ...sub, entityType: 'subscription' }));
    }
    if (trigger === 'invoice_overdue') {
      const invoices = await this.prisma.client.invoice.findMany({
        where: { gymId, status: { in: ['PENDING', 'FAILED'] }, dueDate: utcDayWindow(now, offset) },
        select: { id: true },
      });
      return invoices.map((invoice) => ({ ...invoice, entityType: 'invoice' }));
    }
    if (trigger === 'birthday') {
      const target = utcDayWindow(now, offset).gte;
      const members = await this.prisma.client.gymMember.findMany({
        where: { gymId, status: 'ACTIVE', deletedAt: null, dateOfBirth: { not: null } },
        select: { id: true, dateOfBirth: true },
      });
      return members
        .filter(
          (member) =>
            member.dateOfBirth?.getUTCMonth() === target.getUTCMonth() &&
            member.dateOfBirth.getUTCDate() === target.getUTCDate(),
        )
        .map((member) => ({ id: member.id, entityType: 'member' }));
    }
    if (trigger === 'no_checkin') {
      const window = utcDayWindow(now, -(days + offset));
      const members = await this.prisma.client.gymMember.findMany({
        where: {
          gymId,
          status: 'ACTIVE',
          deletedAt: null,
          OR: [
            {
              checkIns: {
                some: { gymId, checkedInAt: window },
                none: { gymId, checkedInAt: { gte: window.lt } },
              },
            },
            { checkIns: { none: { gymId } }, joinedAt: window },
          ],
        },
        select: { id: true },
      });
      return members.map((member) => ({ ...member, entityType: 'member' }));
    }
    return [];
  }

  /**
   * Take the single-scanner lock for today's window via Redis `SET NX EX`, keyed
   * by the calendar day. Returns true when this instance won it. Fails **closed**
   * on any Redis error — a missed scan is preferable to every replica double-logging
   * runs when the lock backend is unavailable.
   */
  private async acquireLock(
    key = `automation:scan:lock:${new Date().toISOString().slice(0, 10)}`,
    ttl = LOCK_TTL_SECONDS,
  ): Promise<boolean> {
    try {
      const result = await this.redis.client.set(key, '1', 'EX', ttl, 'NX');
      return result === 'OK';
    } catch (error) {
      this.logger.warn(
        `Could not acquire automation scan lock (Redis error) — skipping to avoid duplicates: ${errMsg(error)}`,
      );
      return false;
    }
  }
}

/** The `{{discount_percent}}`-style tokens a rule's offer fills; '' when unset. */
function offerValues(offer: AutomationOffer | undefined): Record<string, string> {
  const text = (value: number | string | undefined) => (value === undefined ? '' : String(value));
  return {
    discount_percent: text(offer?.discountPercent),
    bonus_points: text(offer?.bonusPoints),
    offer_code: text(offer?.offerCode),
    offer_expiry: text(offer?.offerExpiry),
  };
}

/** The action's name as a run detail prefixes a failure with. */
function actionLabel(actionType: AutomationActionType): string {
  switch (actionType) {
    case AutomationActionType.push_notification:
      return 'Push';
    case AutomationActionType.create_task:
      return 'Task';
    case AutomationActionType.sms:
      return 'SMS';
    default:
      return 'Email';
  }
}

/** Start of the UTC calendar day `instant` falls in. */
function startOfUtcDay(instant: Date): Date {
  return new Date(Date.UTC(instant.getUTCFullYear(), instant.getUTCMonth(), instant.getUTCDate()));
}

/**
 * The `[gte, lt)` UTC day window that is `days` days ahead of `now` — the day a
 * subscription must expire on to be `days` days from expiring. A whole-day window
 * so the sweep is robust to the time of day the cron happens to fire.
 */
function utcDayWindow(now: Date, days: number): { gte: Date; lt: Date } {
  const gte = new Date(startOfUtcDay(now).getTime() + days * DAY_MS);
  const lt = new Date(gte.getTime() + DAY_MS);
  return { gte, lt };
}

/** A safe message from an unknown thrown value. */
function errMsg(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
