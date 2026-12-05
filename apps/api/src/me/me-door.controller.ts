import { Body, Controller, Get, HttpCode, Post, UseGuards } from '@nestjs/common';
import { Permission } from '@fit/types';
import { RequirePermissions } from '../common/decorators/require-permissions.decorator';
import { PermissionsGuard } from '../common/rbac/permissions.guard';
import { TenantGuard } from '../common/tenant/tenant.guard';
import { MeDoorService } from './me-door.service';

@Controller('me/door')
@UseGuards(TenantGuard, PermissionsGuard)
export class MeDoorController {
  constructor(private readonly door: MeDoorService) {}

  @Get()
  @RequirePermissions(Permission.ProfileManage)
  get() {
    return this.door.get();
  }

  @Post('open')
  @HttpCode(200)
  @RequirePermissions(Permission.ProfileManage)
  open(@Body() body: unknown) {
    // Validation lives in the service so malformed attempts are audited too.
    return this.door.open(body);
  }
}
