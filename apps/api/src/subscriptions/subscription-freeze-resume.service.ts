import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import * as Sentry from '@sentry/nestjs';
import { SubscriptionStatus, applyEvent } from '@fit/db';

import { PrismaService } from '../prisma/prisma.service';
import { RedisService } from '../redis/redis.service';
import { resumeFrozenSubscription } from './subscription-resume';

/** Every hour, on the 5th minute. A freeze ends within the hour its date passes. */
const RESUME_CRON = '5 * * * *';
/** Long enough to cover one sweep; short enough that the next hour's run is never blocked. */
const LOCK_TTL_SECONDS = 50 * 60;
/** A bounded batch per run; anything left over is picked up the next hour. */
const BATCH = 500;

export interface FreezeResumeSummary {
  due: number;
  resumed: number;
  errors: number;
}

/**
 * Ends freezes whose booked end (`frozenUntil`) has passed. A member freezes "until
 * 12 January" and the app says so; on that date the membership is live again
 * without anyone tapping Resume — the period extended by the full booked length,
 * exactly as a manual resume on that day would have done. An open-ended pause
 * (`frozenUntil` null, as imported) has no date and is left to staff.
 *
 * Cross-tenant on the base {@link PrismaService}, like the renewal job; each
 * subscription resumes in its own transaction through
 * {@link resumeFrozenSubscription}, so one bad row never stops the rest, and a
 * resume that races a member's own tap lands once. A Redis `SET NX` lock per hour
 * keeps a multi-replica deployment to one sweep.
 */
@Injectable()
export class SubscriptionFreezeResumeService {
  private readonly logger = new Logger(SubscriptionFreezeResumeService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
  ) {}

  @Cron(RESUME_CRON, { name: 'subscription-freeze-resume' })
  async runScheduled(): Promise<void> {
    if (!(await this.acquireLock())) return;
    try {
      const summary = await this.resumeDue();
      if (summary.due > 0) {
        this.logger.log(
          `Freeze resume: ${summary.resumed} resumed, ${summary.errors} errors of ${summary.due} due`,
        );
      }
      if (summary.errors > 0) {
        Sentry.captureMessage(
          `Freeze resume completed with ${summary.errors}/${summary.due} errored subscriptions`,
          'warning',
        );
      }
    } catch (error) {
      Sentry.captureException(error, { tags: { job: 'subscription-freeze-resume' } });
      this.logger.error(
        `Freeze resume failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  /** Resume every freeze due at `now`. Kept free of scheduling so tests drive it directly. */
  async resumeDue(options?: { now?: Date }): Promise<FreezeResumeSummary> {
    const now = options?.now ?? new Date();
    const due = await this.prisma.client.subscription.findMany({
      where: {
        status: SubscriptionStatus.FROZEN,
        frozenAt: { not: null },
        frozenUntil: { not: null, lte: now },
      },
      orderBy: { frozenUntil: 'asc' },
      take: BATCH,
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

    const summary: FreezeResumeSummary = { due: due.length, resumed: 0, errors: 0 };
    for (const row of due) {
      try {
        const resumed = await this.prisma.client.$transaction((tx) =>
          resumeFrozenSubscription(
            tx,
            { ...row, frozenAt: row.frozenAt! },
            applyEvent(row.status, 'UNFREEZE'),
            now,
          ),
        );
        if (resumed) summary.resumed++;
      } catch (error) {
        summary.errors++;
        this.logger.warn(
          `Could not resume subscription ${row.id}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
    return summary;
  }

  private async acquireLock(): Promise<boolean> {
    const key = `subscription-freeze-resume:lock:${new Date().toISOString().slice(0, 13)}`;
    try {
      return (await this.redis.client.set(key, '1', 'EX', LOCK_TTL_SECONDS, 'NX')) === 'OK';
    } catch (error) {
      this.logger.warn(
        `Could not acquire freeze-resume lock (Redis error) — skipping: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      return false;
    }
  }
}
