import { PaymentMethod as DbPaymentMethod } from '@fit/db';
import type { PaymentMethod } from '@fit/types';

/** The wire settlement method → the persisted Prisma enum. */
export const KIND_TO_DB: Record<PaymentMethod, DbPaymentMethod> = {
  cash: DbPaymentMethod.CASH,
  card: DbPaymentMethod.CARD,
  bank_transfer: DbPaymentMethod.BANK_TRANSFER,
  member_account: DbPaymentMethod.MEMBER_ACCOUNT,
};

/** The persisted Prisma enum → the wire settlement method. */
export const KIND_TO_WIRE: Record<DbPaymentMethod, PaymentMethod> = {
  [DbPaymentMethod.CASH]: 'cash',
  [DbPaymentMethod.CARD]: 'card',
  [DbPaymentMethod.BANK_TRANSFER]: 'bank_transfer',
  [DbPaymentMethod.MEMBER_ACCOUNT]: 'member_account',
};

/**
 * The label a payment is shown under: the gym's own method name when the
 * payment was taken with one, else the built-in label for its kind. Shared by
 * every reader that names a payment's method (reports, the activity feed) so
 * they cannot disagree.
 */
export function paymentMethodName(
  payment: { method: DbPaymentMethod; gymPaymentMethod?: { name: string | null } | null },
  builtinLabel: (method: DbPaymentMethod) => string,
): string {
  return payment.gymPaymentMethod?.name ?? builtinLabel(payment.method);
}
