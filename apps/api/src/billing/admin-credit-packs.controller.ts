import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  UseGuards,
} from '@nestjs/common';
import { z } from 'zod';
import {
  Permission,
  updateMemberCreditPackSchema,
  type ListCreditPackCatalogueResponse,
  type ListCreditPacksResponse,
} from '@fit/types';
import { RequirePermissions } from '../common/decorators/require-permissions.decorator';
import { PermissionsGuard } from '../common/rbac/permissions.guard';
import { TenantGuard } from '../common/tenant/tenant.guard';
import { CreditPacksService } from './credit-packs.service';

/**
 * Staff-console credit-pack surface (T5.8) — the desk-side counterpart to the
 * member self-service {@link CreditPacksController}.
 *
 * Lets staff read a member's remaining credit balance on the member-detail screen.
 * Selling one is the till's job (`POST /orders/pos-sale` with a `packId`): that is
 * the only desk path, so every pack sold carries its payment method, branch and seller.
 *
 * - `GET  /admin/members/:id/credit-packs` — the member's usable packs (balance).
 * - `PATCH /admin/members/:id/credit-packs/:packId` — move the day a pack lapses.
 * - `GET  /admin/credit-packs/catalogue`   — the gym's buyable packs, for the till.
 *
 * Reads require {@link Permission.PtPackageRead} (held by OWNER / MANAGER /
 * RECEPTIONIST — the roles that can view billing). The service runs on the tenant-scoped
 * Prisma client, so no handler passes a `gymId`; an unknown / cross-tenant member id is a
 * `404 MEMBER_NOT_FOUND`.
 */
@Controller('admin')
@UseGuards(TenantGuard, PermissionsGuard)
export class AdminCreditPacksController {
  constructor(private readonly creditPacks: CreditPacksService) {}

  /**
   * `GET /admin/members/:id/credit-packs` — the named member's usable credit packs
   * (`ACTIVE`, credits remaining), for the member-detail balance. An empty list is
   * a normal `200`; an unknown member is a `404 MEMBER_NOT_FOUND`.
   */
  @Get('members/:id/credit-packs')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(Permission.PtPackageRead)
  async listForMember(@Param('id') id: string): Promise<ListCreditPacksResponse> {
    return this.creditPacks.listMemberCreditPacks(id);
  }

  /**
   * `PATCH /admin/members/:id/credit-packs/:packId` - move the day the member's
   * pack lapses. Gated like editing the packs themselves, not like selling them,
   * so a gym can let a role sell packs without letting it extend them for free.
   */
  @Patch('members/:id/credit-packs/:packId')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(Permission.PackageWrite)
  async updateForMember(
    @Param('id') id: string,
    @Param('packId') packId: string,
    @Body() body: unknown,
  ): Promise<ListCreditPacksResponse> {
    return this.creditPacks.updateMemberPack(id, packId, parse(updateMemberCreditPackSchema, body));
  }

  /**
   * `GET /admin/credit-packs/catalogue` — the gym's purchasable credit packs
   * (finite, `ACTIVE` session plans), cheapest first, for the till's
   * Services tab. An empty list is a normal `200`.
   */
  @Get('credit-packs/catalogue')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(Permission.PtPackageRead)
  async catalogue(): Promise<ListCreditPackCatalogueResponse> {
    return this.creditPacks.listCatalogue();
  }
}

/**
 * Parse `data` with `schema`, raising a `400` whose body lists each failing field
 * as `path: message` — mirroring the other controllers so validation errors read
 * identically across the API.
 */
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
