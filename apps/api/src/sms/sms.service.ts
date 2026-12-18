import { Injectable, Optional } from '@nestjs/common';
import { IntegrationsService } from '../integrations/integrations.service';
import { SenderClient } from '../integrations/sender/sender-client';
import { MessageLogService, type MessageLogContext } from '../mail/message-log.service';
import { normalizeGeorgianMobile } from './normalize-phone';

export type SmsResult =
  | { status: 'sent'; messageId: string }
  | { status: 'skipped'; reason: 'not_configured' | 'invalid_phone' | 'empty' }
  | { status: 'failed'; reason: 'rejected' | 'unreachable' };

@Injectable()
export class SmsService {
  constructor(
    private readonly integrations: IntegrationsService,
    private readonly sender: SenderClient,
    // Optional so the hand-built specs need no log; `MailModule` provides it.
    @Optional() private readonly messages?: MessageLogService,
  ) {}

  async isEnabled(gymId: string): Promise<boolean> {
    return (await this.integrations.getActiveSenderKey(gymId)) !== null;
  }

  async send(
    gymId: string,
    input: {
      to: string | null | undefined;
      content: string;
      kind: 'informational' | 'advertising';
      /** The account the number belongs to, so the message shows in their history. */
      log?: Omit<MessageLogContext, 'gymId'>;
    },
  ): Promise<SmsResult> {
    const key = await this.integrations.getActiveSenderKey(gymId);
    if (!key) return { status: 'skipped', reason: 'not_configured' };
    const destination = normalizeGeorgianMobile(input.to);
    if (!destination) return { status: 'skipped', reason: 'invalid_phone' };
    const content = input.content.trim();
    if (!content) return { status: 'skipped', reason: 'empty' };
    const result = await this.sender.send(key, {
      destination,
      content,
      smsno: input.kind === 'advertising' ? 1 : 2,
    });
    if (input.log) {
      await this.messages?.record({
        ...input.log,
        gymId,
        channel: 'SMS',
        status: result.ok ? 'SENT' : 'FAILED',
        recipient: destination,
        body: content,
      });
    }
    return result.ok
      ? { status: 'sent', messageId: result.messageId }
      : { status: 'failed', reason: result.reason };
  }
}
