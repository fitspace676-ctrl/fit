// @fit/types - the communication history on a member's page: every SMS, email, push
// and in-app message the gym sent them. Shared by the API route that reads it and
// the console tab that shows it.

import { z } from 'zod';

/** How a message reached the member. */
export const messageChannelSchema = z.enum(['SMS', 'EMAIL', 'PUSH', 'IN_APP']);
export type MessageChannel = z.infer<typeof messageChannelSchema>;

/** What a message was about; `ACCOUNT` is sign-in mail and codes, `DIRECT` staff-written. */
export type MessageKind =
  | 'ACCOUNT'
  | 'BOOKING'
  | 'BILLING'
  | 'SYSTEM'
  | 'AUTOMATION'
  | 'CAMPAIGN'
  | 'DIRECT';

/** `GET /members/:id/messages` - newest first, one page at a time. */
export const listMemberMessagesQuerySchema = z.object({
  channel: messageChannelSchema.optional(),
  /** Only the last this-many days; every message when absent. */
  days: z.coerce.number().int().min(1).max(3650).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});
export type ListMemberMessagesQuery = z.infer<typeof listMemberMessagesQuerySchema>;

export interface MemberMessageRow {
  id: string;
  channel: MessageChannel;
  kind: MessageKind;
  /** `SENT` is "the provider accepted it", not "the member read it". */
  status: 'SENT' | 'FAILED';
  /** The address or number it went to; null for push and in-app. */
  recipient: string | null;
  subject: string | null;
  /** Null when it carried a code or a sign-in link, which is never stored. */
  body: string | null;
  createdAt: string;
}

export interface ListMemberMessagesResponse {
  data: MemberMessageRow[];
  total: number;
  page: number;
  limit: number;
}
