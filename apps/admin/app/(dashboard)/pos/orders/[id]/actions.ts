'use server';

import { revalidatePath } from 'next/cache';
import {
  PROVIDER_REFUND_FAILED_CODE,
  PROVIDER_REFUND_PENDING_CODE,
  Permission,
  REFUND_EXCEEDS_PAID_CODE,
  refundOrderSchema,
  type RefundOrderInput,
} from '@fit/types';
import { consoleCan } from '@/lib/console-permissions';
import { getConsolePermissions } from '@/lib/permissions-server';
import { ApiError, refundOrder } from '@/lib/api';

export type RefundError =
  | 'forbidden'
  | 'exceeds'
  | 'refused'
  | 'pending'
  | 'notFound'
  | 'unexpected';
export type RefundResult = { ok: true } | { ok: false; error: RefundError };

/**
 * Refund a sale. Only known codes cross back; anything else is `unexpected`, whose
 * wording asks to look before retrying — the money may have moved.
 */
export async function refundOrderAction(
  orderId: string,
  input: RefundOrderInput,
): Promise<RefundResult> {
  if (!consoleCan(await getConsolePermissions(), Permission.PaymentRefund)) {
    return { ok: false, error: 'forbidden' };
  }
  const parsed = refundOrderSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: 'unexpected' };
  try {
    await refundOrder(orderId, parsed.data);
    return { ok: true };
  } catch (error) {
    if (!(error instanceof ApiError)) return { ok: false, error: 'unexpected' };
    if (error.status === 403) return { ok: false, error: 'forbidden' };
    if (error.status === 404) return { ok: false, error: 'notFound' };
    if (error.message === REFUND_EXCEEDS_PAID_CODE) return { ok: false, error: 'exceeds' };
    if (error.message === PROVIDER_REFUND_FAILED_CODE) return { ok: false, error: 'refused' };
    if (error.message === PROVIDER_REFUND_PENDING_CODE) return { ok: false, error: 'pending' };
    return { ok: false, error: 'unexpected' };
  } finally {
    revalidatePath(`/pos/orders/${orderId}`);
  }
}
