// @fit/types - a text message staff write to one member from their page.

import { z } from 'zod';

/** Six Georgian parts; past that it is a letter, and each part is charged. */
export const MAX_SMS_LENGTH = 400;

/** Body for `POST /members/:id/sms`. Merge tokens are filled in by the server. */
export const sendMemberSmsSchema = z.object({
  body: z.string().trim().min(1, 'Message is required').max(MAX_SMS_LENGTH),
});
export type SendMemberSmsInput = z.infer<typeof sendMemberSmsSchema>;

/** Successful `POST /members/:id/sms` - the provider accepted it. */
export interface SendMemberSmsResponse {
  sent: true;
}

/**
 * How many SMS a text goes out as, which is what the gym pays for. Plain Latin text
 * fits 160 characters; one Georgian letter switches the whole text to 70. A longer
 * text is split, and each part gives a few characters to joining them back.
 */
export function smsPartCount(text: string): number {
  if (text.length === 0) return 0;
  const latin = /^[\n\r\x20-\x5f\x61-\x7e]*$/.test(text);
  // These Latin symbols take two places each.
  const size = latin ? text.length + (text.match(/[\^{}\\[~\]|]/g)?.length ?? 0) : text.length;
  const [single, joined] = latin ? [160, 153] : [70, 67];
  return size <= single ? 1 : Math.ceil(size / joined);
}
