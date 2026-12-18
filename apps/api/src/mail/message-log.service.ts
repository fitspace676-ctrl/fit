import { Injectable, Logger } from '@nestjs/common';
import type { MessageChannel, MessageKind, MessageStatus } from '@fit/db';
import { PrismaService } from '../prisma/prisma.service';

/** Who a message is for and what it is about - what a sender adds so it gets logged. */
export interface MessageLogContext {
  gymId: string;
  userId: string;
  kind: MessageKind;
  /** The text carries a code or a sign-in link: log that it went, never what it said. */
  secret?: boolean;
}

/** One message, as the transport that sent it reports it. */
export interface MessageLogEntry extends MessageLogContext {
  channel: MessageChannel;
  status: MessageStatus;
  recipient?: string | null;
  subject?: string | null;
  body: string;
}

/** Longest text kept; a campaign body is far below it. */
const MAX_BODY = 5_000;

/**
 * Writes the communication history shown on a member's page. Called by the
 * transports after each attempt, on the unscoped client because the cron jobs
 * send outside any request. Never throws: a message that went out must not be
 * reported as failed, or sent twice, because its log line could not be written.
 */
@Injectable()
export class MessageLogService {
  private readonly logger = new Logger(MessageLogService.name);

  constructor(private readonly prisma: PrismaService) {}

  async record(entry: MessageLogEntry): Promise<void> {
    try {
      await this.prisma.client.messageLog.create({
        data: {
          gymId: entry.gymId,
          userId: entry.userId,
          channel: entry.channel,
          kind: entry.kind,
          status: entry.status,
          recipient: entry.recipient ?? null,
          subject: entry.subject ?? null,
          body: entry.secret ? null : entry.body.slice(0, MAX_BODY),
        },
      });
    } catch (error) {
      this.logger.error(
        `Could not log a ${entry.channel} message: ${error instanceof Error ? error.name : 'unknown error'}`,
      );
    }
  }
}
