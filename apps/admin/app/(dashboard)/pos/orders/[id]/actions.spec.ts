import { beforeEach, expect, it, vi } from 'vitest';
import { Permission } from '@fit/types';
import { ApiError, refundOrder } from '@/lib/api';
import { getConsolePermissions } from '@/lib/permissions-server';
import { refundOrderAction } from './actions';

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/permissions-server', () => ({ getConsolePermissions: vi.fn() }));
vi.mock('@/lib/api', () => ({
  ApiError: class extends Error {
    constructor(
      public status: number,
      message: string,
    ) {
      super(message);
    }
  },
  refundOrder: vi.fn(),
}));
const body = { amount: 100, reason: 'Mistake', restockItems: false };
const hold = (grants: Permission[]) =>
  vi.mocked(getConsolePermissions).mockResolvedValue({
    role: 'MANAGER',
    grants,
    branchScope: 'all',
    assignedLocationIds: [],
  });
beforeEach(() => {
  vi.resetAllMocks();
  hold([Permission.PaymentRefund]);
});

it('follows the gym’s own grants, not the role', async () => {
  hold([Permission.TransactionRead]);
  expect(await refundOrderAction('o1', body)).toEqual({ ok: false, error: 'forbidden' });
  expect(refundOrder).not.toHaveBeenCalled();
});

it.each([
  [422, 'EXCEEDS_PAID_AMOUNT', 'exceeds'],
  [502, 'PROVIDER_REFUND_FAILED', 'refused'],
  [502, 'PROVIDER_REFUND_PENDING', 'pending'],
  [500, 'boom', 'unexpected'],
] as const)('maps %s %s to %s', async (status, code, error) => {
  vi.mocked(refundOrder).mockRejectedValue(new ApiError(status, code));
  expect(await refundOrderAction('o1', body)).toEqual({ ok: false, error });
});
