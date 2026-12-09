'use client';

import { useCallback } from 'react';
import { useTranslations } from 'next-intl';
import { paymentMethodText, type GymPaymentMethod, type PaymentMethod } from '@fit/types';

/** The `admin.pos.payment.methods` keys for each built-in kind's label and second line. */
const BUILTIN_KEYS: Record<PaymentMethod, { label: string; hint: string }> = {
  cash: { label: 'cash', hint: 'cashHint' },
  card: { label: 'card', hint: 'cardHint' },
  bank_transfer: { label: 'bankTransfer', hint: 'bankTransferHint' },
  member_account: { label: 'memberAccount', hint: 'memberAccountHint' },
};

/** The fields a method's display text is worked out from. */
export type PaymentMethodTextSource = Pick<
  GymPaymentMethod,
  'name' | 'kind' | 'description' | 'isSystem'
>;

/**
 * A method's label and second line in the console reader's language.
 *
 * A built-in method the gym has not renamed stores no text; its label and second
 * line come from this catalogue (`admin.pos.payment.methods`), so a Georgian
 * console reads Georgian and an English one English, whatever language the gym
 * itself is set to. A gym's own name and second line show exactly as stored.
 */
export function usePaymentMethodText(): (method: PaymentMethodTextSource) => {
  label: string;
  hint: string | null;
} {
  const t = useTranslations('admin.pos.payment.methods');
  return useCallback(
    (method: PaymentMethodTextSource) =>
      paymentMethodText(method, (kind) => ({
        label: t(BUILTIN_KEYS[kind].label),
        hint: t(BUILTIN_KEYS[kind].hint),
      })),
    [t],
  );
}
