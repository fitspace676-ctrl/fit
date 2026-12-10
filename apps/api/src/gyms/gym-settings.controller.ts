import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import { z } from 'zod';
import {
  Permission,
  updateClassRulesSchema,
  updateGymSettingsSchema,
  uploadGymLogoSchema,
  uploadGymPortalImageSchema,
  uploadGymPortalFaviconSchema,
  uploadGymPortalLogoSchema,
  type ClassRules,
  type GetGymSettingsResponse,
  type MemberIntakeSettingsResponse,
  type UpdateGymSettingsResponse,
  type UploadGymLogoResponse,
  type UploadGymPortalImageResponse,
  type UploadGymPortalFaviconResponse,
  type UploadGymPortalLogoResponse,
} from '@fit/types';
import { RequirePermissions } from '../common/decorators/require-permissions.decorator';
import { PermissionsGuard } from '../common/rbac/permissions.guard';
import { TenantGuard } from '../common/tenant/tenant.guard';
import { GymSettingsService } from './gym-settings.service';

/**
 * Staff-console gym-settings API (`/gyms/settings`, T4.8).
 *
 * Every route is tenant-scoped owner configuration: {@link TenantGuard} pins the
 * request to one gym and {@link PermissionsGuard} enforces {@link
 * Permission.GymManage} — the OWNER-only capability the admin nav already gates
 * the Settings link on. The owning gym is taken from the session
 * ({@link GymSettingsService} reads `tenant.gymId`), never a path param: the
 * plan's `/gyms/:gymId/settings` shape is realised here as `/gyms/settings` with
 * the gym derived from the verified session, consistent with every other
 * tenant-scoped controller and free of the cross-tenant footgun a path `gymId`
 * would introduce.
 *
 * A separate controller from {@link GymsController} (the public + SUPER_ADMIN
 * roster surface) so the two very different authorization models don't entangle,
 * while both stay under the `gyms` resource.
 */
@Controller('gyms')
@UseGuards(TenantGuard, PermissionsGuard)
export class GymSettingsController {
  constructor(private readonly settings: GymSettingsService) {}

  /** `GET /gyms/settings` — the gym's full brand / locale / hours / policies. */
  @Get('settings')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(Permission.GymManage)
  async get(): Promise<GetGymSettingsResponse> {
    return this.settings.getSettings();
  }

  /**
   * `PATCH /gyms/settings` — partial update of any settings section. The body is
   * validated up front (unknown keys and malformed colours/timezone/email are a
   * `400` with per-field detail); an under-privileged caller is a `403` from the
   * guard. Returns the full, updated settings.
   */
  @Patch('settings')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(Permission.GymManage)
  async update(@Body() body: unknown): Promise<UpdateGymSettingsResponse> {
    return this.settings.updateSettings(parse(updateGymSettingsSchema, body));
  }

  /**
   * `GET /gyms/member-intake` — which fields the Add-Member form asks for and its
   * start-date window. Guarded by {@link Permission.MemberWrite}, not `GymManage`:
   * the receptionists and managers who register members must see the form the
   * owner configured, and `POST /members` already enforces the same toggles.
   */
  @Get('member-intake')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(Permission.MemberWrite)
  async getMemberIntake(): Promise<MemberIntakeSettingsResponse> {
    return this.settings.getMemberIntake();
  }

  /**
   * `GET /gyms/class-rules` — the class-booking rules (cancellation cutoff and
   * no-show block). Guarded by {@link Permission.ClassWrite}, not `GymManage`, so
   * whoever runs the classes (a MANAGER by default) can see and tune them.
   */
  @Get('class-rules')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(Permission.ClassWrite)
  async getClassRules(): Promise<ClassRules> {
    return this.settings.getClassRules();
  }

  /** `PATCH /gyms/class-rules` — partial update of the class-booking rules only. */
  @Patch('class-rules')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(Permission.ClassWrite)
  async updateClassRules(@Body() body: unknown): Promise<ClassRules> {
    return this.settings.updateClassRules(parse(updateClassRulesSchema, body));
  }

  /**
   * `POST /gyms/settings/logo` — finalise a logo upload by its R2 `photoKey`,
   * storing the resulting public URL as the brand logo and returning it.
   */
  @Post('settings/logo')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(Permission.GymManage)
  async setLogo(@Body() body: unknown): Promise<UploadGymLogoResponse> {
    return this.settings.setLogo(parse(uploadGymLogoSchema, body));
  }

  /**
   * `POST /gyms/settings/portal-image` — finalise the member portal's sign-in
   * photograph by its R2 `photoKey`, storing the resulting public URL under
   * `memberPortal.loginImageUrl` and returning it. Same shape, guard and upload
   * flow as {@link setLogo}; a separate route because the two images are separate
   * settings — a gym may skin its portal without touching what prints on invoices.
   */
  @Post('settings/portal-image')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(Permission.GymManage)
  async setPortalImage(@Body() body: unknown): Promise<UploadGymPortalImageResponse> {
    return this.settings.setPortalImage(parse(uploadGymPortalImageSchema, body));
  }

  /**
   * `POST /gyms/settings/portal-logo` — finalise the member portal's wordmark by
   * its R2 `photoKey`, storing the resulting public URL under
   * `memberPortal.logoUrl` and returning it.
   *
   * A third route beside {@link setLogo} and {@link setPortalImage} rather than a
   * `target` parameter on one of them: each writes a different settings field, and
   * a route that read the destination out of the body would let a client aim an
   * upload at a setting nobody meant it for. The guard, the ownership check and
   * the upload flow are identical — only the field written differs.
   */
  @Post('settings/portal-logo')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(Permission.GymManage)
  async setPortalLogo(@Body() body: unknown): Promise<UploadGymPortalLogoResponse> {
    return this.settings.setPortalLogo(parse(uploadGymPortalLogoSchema, body));
  }

  /**
   * `POST /gyms/settings/portal-favicon`: finalise the member site's tab icon by
   * its R2 `photoKey`, storing the public URL under `memberPortal.faviconUrl` and
   * returning it. Same guard and upload flow as {@link setPortalLogo}.
   */
  @Post('settings/portal-favicon')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(Permission.GymManage)
  async setPortalFavicon(@Body() body: unknown): Promise<UploadGymPortalFaviconResponse> {
    return this.settings.setPortalFavicon(parse(uploadGymPortalFaviconSchema, body));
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
