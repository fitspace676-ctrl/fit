import { describe, expect, it } from 'vitest';
import { MAX_SMS_LENGTH, sendMemberSmsSchema, smsPartCount } from './member-sms';

describe('smsPartCount', () => {
  it.each([
    ['', 0],
    ['a'.repeat(160), 1],
    ['a'.repeat(161), 2],
    ['ა'.repeat(70), 1],
    ['ა'.repeat(71), 2],
    ['ა'.repeat(135), 3],
    // One Georgian letter makes the whole text Georgian-sized.
    ['a'.repeat(70) + 'ა', 2],
    ['a'.repeat(158) + '{}', 2],
  ])('counts what the gym pays for (case %#)', (text, parts) => {
    expect(smsPartCount(text)).toBe(parts);
  });
});

describe('sendMemberSmsSchema', () => {
  it('refuses an empty or an over-long text', () => {
    expect(sendMemberSmsSchema.safeParse({ body: '  ' }).success).toBe(false);
    expect(sendMemberSmsSchema.safeParse({ body: 'a'.repeat(MAX_SMS_LENGTH + 1) }).success).toBe(
      false,
    );
  });
});
