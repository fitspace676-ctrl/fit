import { InvoiceStatus } from '@fit/db';

/** The states in which an invoice is still owed. */
export const UNPAID: InvoiceStatus[] = [InvoiceStatus.PENDING, InvoiceStatus.FAILED];

/**
 * Whether staff may mark an invoice paid: it is still owed, and neither a sale nor a
 * membership raised it. Those are settled by their own payment - marking a renewal's
 * invoice would show it paid without renewing anything.
 */
export function isPayableByHand(invoice: {
  status: InvoiceStatus;
  orderId: string | null;
  subscriptionId: string | null;
}): boolean {
  return UNPAID.includes(invoice.status) && !invoice.orderId && !invoice.subscriptionId;
}
