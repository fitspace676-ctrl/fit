import 'reflect-metadata';
import { describe, expect, it, vi } from 'vitest';
import { BadRequestException } from '@nestjs/common';
import { Permission } from '@fit/types';
import { PERMISSIONS_KEY } from '../common/decorators/require-permissions.decorator';
import { AdminSubscriptionFreezeController } from './admin-subscription-freeze.controller';
import type { SubscriptionFreezeService } from './subscription-freeze.service';

function setup() {
  const extendForStaff = vi
    .fn()
    .mockResolvedValue({ newPeriodEnd: '2026-07-11T00:00:00.000Z', status: 'ACTIVE' });
  const freezeForStaff = vi.fn().mockResolvedValue({ frozenUntil: '2027-07-15T00:00:00.000Z' });
  const controller = new AdminSubscriptionFreezeController({
    extendForStaff,
    freezeForStaff,
  } as unknown as SubscriptionFreezeService);
  return { controller, extendForStaff, freezeForStaff };
}

describe('AdminSubscriptionFreezeController.extendSubscription', () => {
  it('requires MembershipManage on the POST extension route', () => {
    // eslint-disable-next-line @typescript-eslint/unbound-method -- read for its route metadata, never called
    const handler = AdminSubscriptionFreezeController.prototype.extendSubscription;
    expect(Reflect.getMetadata(PERMISSIONS_KEY, handler)).toEqual([Permission.MembershipManage]);
    expect(Reflect.getMetadata('path', handler)).toBe(':id/extend');
  });
  it('validates and delegates a trimmed staff request', async () => {
    const { controller, extendForStaff } = setup();
    await expect(
      controller.extendSubscription('sub-1', { days: 10, reason: ' Courtesy ' }),
    ).resolves.toEqual({ newPeriodEnd: '2026-07-11T00:00:00.000Z', status: 'ACTIVE' });
    expect(extendForStaff).toHaveBeenCalledWith('sub-1', { days: 10, reason: 'Courtesy' });
  });
  it.each([0, -1, 1.5, 3651, '10'])('rejects invalid days %s before the service', async (days) => {
    const { controller, extendForStaff } = setup();
    await expect(controller.extendSubscription('sub-1', { days })).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(extendForStaff).not.toHaveBeenCalled();
  });
});

describe('AdminSubscriptionFreezeController staff duration schema', () => {
  it('accepts a staff freeze above the member ceiling', async () => {
    const { controller, freezeForStaff } = setup();
    const input = { startDate: '2026-06-10T00:00:00.000Z', durationDays: 400 };
    await controller.freezeSubscription('sub-1', input);
    expect(freezeForStaff).toHaveBeenCalledWith('sub-1', input);
  });
  it('rejects a staff freeze above 3650 days', async () => {
    const { controller, freezeForStaff } = setup();
    await expect(
      controller.freezeSubscription('sub-1', {
        startDate: '2026-06-10T00:00:00.000Z',
        durationDays: 3651,
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(freezeForStaff).not.toHaveBeenCalled();
  });
});
