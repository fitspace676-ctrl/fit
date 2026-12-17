import { beforeEach, describe, expect, it, vi } from 'vitest';
import { revalidatePath } from 'next/cache';
import { ApiError, extendMemberSubscription } from '@/lib/api';
import { getServerSession } from '@/lib/session';
import { extendMemberSubscriptionAction } from './actions';

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next-intl/server', () => ({ getTranslations: async () => (key: string) => key }));
vi.mock('@/lib/session', () => ({ getServerSession: vi.fn() }));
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
  extendMemberSubscription: vi.fn(),
}));

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(getServerSession).mockResolvedValue({ role: 'OWNER' } as Awaited<
    ReturnType<typeof getServerSession>
  >);
});

describe('extendMemberSubscriptionAction', () => {
  it('sends validated days and a trimmed reason, returning the end and refreshing both pages', async () => {
    const data = { newPeriodEnd: '2026-07-11T00:00:00.000Z', status: 'ACTIVE' as const };
    vi.mocked(extendMemberSubscription).mockResolvedValue(data);
    expect(
      await extendMemberSubscriptionAction('m-1', 'sub-1', { days: 10, reason: ' Courtesy ' }),
    ).toEqual({ ok: true, data });
    expect(extendMemberSubscription).toHaveBeenCalledWith('sub-1', {
      days: 10,
      reason: 'Courtesy',
    });
    expect(revalidatePath).toHaveBeenCalledWith('/members');
    expect(revalidatePath).toHaveBeenCalledWith('/members/m-1');
  });

  it.each(['TRAINER', 'MEMBER'] as const)(
    'rejects %s without membership permission',
    async (role) => {
      vi.mocked(getServerSession).mockResolvedValue({ role } as Awaited<
        ReturnType<typeof getServerSession>
      >);
      expect(await extendMemberSubscriptionAction('m-1', 'sub-1', { days: 7 })).toEqual({
        ok: false,
        error: 'errors.notAuthorized',
      });
      expect(extendMemberSubscription).not.toHaveBeenCalled();
    },
  );

  it.each([0, -1, 1.5, 3651, NaN])('rejects invalid days %s before the API', async (days) => {
    expect(await extendMemberSubscriptionAction('m-1', 'sub-1', { days })).toEqual({
      ok: false,
      error: 'detail.extendInvalid',
    });
    expect(extendMemberSubscription).not.toHaveBeenCalled();
  });

  it.each([
    ['SUBSCRIPTION_NOT_EXTENDABLE', 'errors.notExtendable'],
    ['SUBSCRIPTION_CHANGED', 'errors.subscriptionChanged'],
    ['ALREADY_SUBSCRIBED', 'errors.startOverlaps'],
    ['SUBSCRIPTION_NOT_FOUND', 'errors.subscriptionNotFound'],
  ])('maps %s to a staff-facing message', async (code, message) => {
    vi.mocked(extendMemberSubscription).mockRejectedValue(new ApiError(409, code));
    expect(await extendMemberSubscriptionAction('m-1', 'sub-1', { days: 7 })).toEqual({
      ok: false,
      error: message,
    });
    expect(revalidatePath).not.toHaveBeenCalled();
  });
});
