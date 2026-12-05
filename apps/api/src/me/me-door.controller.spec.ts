import 'reflect-metadata';
import { describe, expect, it, vi } from 'vitest';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { TenantGuard } from '../common/tenant/tenant.guard';
import { PermissionsGuard } from '../common/rbac/permissions.guard';
import { MeDoorController } from './me-door.controller';
import type { MeDoorService } from './me-door.service';

describe('MeDoorController', () => {
  it('keeps both member endpoints behind tenant and permission guards', () => {
    expect(Reflect.getMetadata(GUARDS_METADATA, MeDoorController)).toEqual([
      TenantGuard,
      PermissionsGuard,
    ]);
  });
  it('passes even malformed bodies to the service for audited validation', async () => {
    const service = {
      get: vi.fn().mockResolvedValue({ visible: false }),
      open: vi.fn().mockResolvedValue({ opened: true, checkInId: 'v' }),
    };
    const controller = new MeDoorController(service as unknown as MeDoorService);
    await controller.get();
    await controller.open({ memberId: 'not-trusted' });
    expect(service.get).toHaveBeenCalledOnce();
    expect(service.open).toHaveBeenCalledWith({ memberId: 'not-trusted' });
  });
});
