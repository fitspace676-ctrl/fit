import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import { z } from 'zod';
import {
  createGymPaymentMethodSchema,
  listGymPaymentMethodsQuerySchema,
  Permission,
  reorderGymPaymentMethodsSchema,
  updateGymPaymentMethodSchema,
  type GymPaymentMethodList,
} from '@fit/types';
import {
  RequireAnyPermissions,
  RequirePermissions,
} from '../common/decorators/require-permissions.decorator';
import { PermissionsGuard } from '../common/rbac/permissions.guard';
import { TenantGuard } from '../common/tenant/tenant.guard';
import { PaymentMethodsService } from './payment-methods.service';

/**
 * A gym's own payment methods (`/payment-methods`) — Settings → Payment methods,
 * and the list every till picker renders.
 *
 * Tenant-scoped like its neighbours: the gym is the session's, never a path
 * param. Reading the active list is a till capability (`PosAccess`, or the
 * settings permission itself); `?all=true` and every write are owner
 * configuration, guarded by `GymManage` — the permission gym settings use.
 * Every write answers with the fresh full list, so the settings page never has
 * to re-fetch.
 */
@Controller('payment-methods')
@UseGuards(TenantGuard, PermissionsGuard)
export class PaymentMethodsController {
  constructor(private readonly methods: PaymentMethodsService) {}

  /** `GET /payment-methods[?all=true]` — the methods in till order. */
  @Get()
  @RequireAnyPermissions(Permission.PosAccess, Permission.GymManage)
  async list(@Query() query: unknown): Promise<GymPaymentMethodList> {
    const { all } = parse(listGymPaymentMethodsQuerySchema, query);
    return this.methods.list(all);
  }

  /** `POST /payment-methods` — add a method. */
  @Post()
  @HttpCode(HttpStatus.CREATED)
  @RequirePermissions(Permission.GymManage)
  async create(@Body() body: unknown): Promise<GymPaymentMethodList> {
    return this.methods.create(parse(createGymPaymentMethodSchema, body));
  }

  /** `PUT /payment-methods/order` — the whole list's new order. Declared before `:id`. */
  @Put('order')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(Permission.GymManage)
  async reorder(@Body() body: unknown): Promise<GymPaymentMethodList> {
    return this.methods.reorder(parse(reorderGymPaymentMethodsSchema, body));
  }

  /** `PATCH /payment-methods/:id` — rename, re-describe, switch on/off, move. */
  @Patch(':id')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(Permission.GymManage)
  async update(@Param('id') id: string, @Body() body: unknown): Promise<GymPaymentMethodList> {
    return this.methods.update(id, parse(updateGymPaymentMethodSchema, body));
  }

  /** `POST /payment-methods/:id/deactivate` — hide it from the tills. */
  @Post(':id/deactivate')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(Permission.GymManage)
  async deactivate(@Param('id') id: string): Promise<GymPaymentMethodList> {
    return this.methods.deactivate(id);
  }

  /** `DELETE /payment-methods/:id` — remove an unused method added by mistake. */
  @Delete(':id')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(Permission.GymManage)
  async remove(@Param('id') id: string): Promise<GymPaymentMethodList> {
    return this.methods.remove(id);
  }
}

/** Validate `data` against `schema`, mapping a failure to a `400` with per-field detail. */
function parse<TSchema extends z.ZodTypeAny>(schema: TSchema, data: unknown): z.infer<TSchema> {
  const result = schema.safeParse(data);
  if (!result.success) {
    throw new BadRequestException(
      result.error.issues.map((issue) => {
        const path = issue.path.join('.');
        return path ? `${path}: ${issue.message}` : issue.message;
      }),
    );
  }
  return result.data as z.infer<TSchema>;
}
