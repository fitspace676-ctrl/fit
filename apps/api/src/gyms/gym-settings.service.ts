import {
  BadRequestException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Prisma } from '@fit/db';
import {
  enabledPaymentMethods,
  isNoShowBlockRuleActive,
  gymSettingsStoredSchema,
  type ClassRules,
  type GetGymSettingsResponse,
  type GymSettings,
  type GymSettingsStored,
  type MemberIntakeSettingsResponse,
  type UpdateClassRulesInput,
  type UpdateGymSettingsInput,
  type UpdateGymSettingsResponse,
  type UploadGymLogoInput,
  type UploadGymLogoResponse,
  type UploadGymPortalImageInput,
  type UploadGymPortalImageResponse,
  type UploadGymPortalFaviconInput,
  type UploadGymPortalFaviconResponse,
  type UploadGymPortalLogoInput,
  type UploadGymPortalLogoResponse,
} from '@fit/types';
import { invalidateGymAccess } from '../common/rbac/request-access';
import { TenantContext } from '../common/tenant/tenant.context';
import { TenantPrismaService } from '../common/prisma/tenant-prisma.service';
import { MediaCleanupService } from '../storage/media-cleanup.service';
import { assertOwnedMedia } from '../storage/media-ownership';
import { StorageService } from '../storage/storage.service';

/** The columns the settings read/write needs off the gym row. */
const GYM_SELECT = { name: true, settings: true } satisfies Prisma.GymSelect;

/**
 * The staff console's gym-configuration service (T4.8): brand, locale, default
 * business hours, and the gym's operating policies.
 *
 * Settings live in the `Gym.settings` JSON column. `Gym` is the tenant *root*
 * (keyed by `id`, not a `gymId` scalar), so it is intentionally outside the
 * Prisma tenant extension's scoped-models set — every query here therefore pins
 * the row explicitly to the caller's own gym via `tenant.gymId`, which is taken
 * from the verified session, never the request. The gym's display `name` is the
 * one settings field NOT kept in the JSON: it stays on `Gym.name` (the canonical
 * name rosters and the public lookup already read) and is surfaced as
 * `brand.name`, written through whenever `brand.name` is patched — so there is
 * exactly one source of truth for the name.
 */
@Injectable()
export class GymSettingsService {
  constructor(
    private readonly prisma: TenantPrismaService,
    private readonly tenant: TenantContext,
    private readonly storage: StorageService,
    private readonly media: MediaCleanupService,
  ) {}

  /** `GET /gyms/settings` — the gym's complete, defaulted settings. */
  async getSettings(): Promise<GetGymSettingsResponse> {
    const gym = await this.loadGym();
    return this.toResponse(gym.name, gym.settings);
  }

  /**
   * `PATCH /gyms/settings` — apply a partial update over the stored settings. Each
   * supplied section is merged field-by-field onto the current value (so omitted
   * fields are untouched); `hours`, when present, replaces the whole week. A
   * supplied `brand.name` writes through to the canonical `Gym.name`. Returns the
   * full, updated settings.
   */
  async updateSettings(input: UpdateGymSettingsInput): Promise<UpdateGymSettingsResponse> {
    const gym = await this.loadGym();
    const current = gymSettingsStoredSchema.parse(gym.settings ?? {});

    // `name` is not stored in the JSON — split it out and route it to Gym.name.
    const { name: brandName, ...brandPatch } = input.brand ?? {};
    const next: GymSettingsStored = {
      shop: { ...current.shop, ...input.shop },
      brand: { ...current.brand, ...brandPatch },
      business: { ...current.business, ...input.business },
      locale: { ...current.locale, ...input.locale },
      hours: input.hours ?? current.hours,
      booking: { ...current.booking, ...input.booking },
      noShow: { ...current.noShow, ...input.noShow },
      freeze: { ...current.freeze, ...input.freeze },
      guestPass: { ...current.guestPass, ...input.guestPass },
      trial: { ...current.trial, ...input.trial },
      freeAccount: { ...current.freeAccount, ...input.freeAccount },
      memberLogin: { ...current.memberLogin, ...input.memberLogin },
      reception: { ...current.reception, ...input.reception },
      memberTerms: { ...current.memberTerms, ...input.memberTerms },
      memberIntake: { ...current.memberIntake, ...input.memberIntake },
      startDatePolicy: { ...current.startDatePolicy, ...input.startDatePolicy },
      memberPortal: { ...current.memberPortal, ...input.memberPortal },
      console: { ...current.console, ...input.console },
      staffDirectory: { ...current.staffDirectory, ...input.staffDirectory },
      reports: { ...current.reports, ...input.reports },
      payments: { ...current.payments, ...input.payments },
      permissions: {
        // Merged per ROLE rather than per field: `grants` is a set, so a partial
        // merge of it would silently union the old grants with the new ones and
        // make un-ticking a box impossible. A supplied role replaces its own row;
        // an omitted one is untouched. OWNER is normalised to full access by
        // `updateGymRolePermissionsSchema` on the way in, so the padlock holds
        // even against a client echoing the whole matrix back.
        OWNER: input.permissions?.OWNER ?? current.permissions.OWNER,
        MANAGER: { ...current.permissions.MANAGER, ...input.permissions?.MANAGER },
        RECEPTIONIST: {
          ...current.permissions.RECEPTIONIST,
          ...input.permissions?.RECEPTIONIST,
        },
        TRAINER: { ...current.permissions.TRAINER, ...input.permissions?.TRAINER },
      },
      invoice: { ...current.invoice, ...input.invoice },
      receipt: { ...current.receipt, ...input.receipt },
    };
    if (!isNoShowBlockRuleActive(current.noShow) && isNoShowBlockRuleActive(next.noShow)) {
      next.noShow.strikesSince = new Date().toISOString();
    }
    const nextName = brandName ?? gym.name;

    // A till that accepts nothing cannot ring up a sale, so the last enabled
    // settlement method may not be switched off. Checked on the merged result,
    // not the patch: a body turning off the one method still standing is refused
    // even though, read alone, it only ever says "false".
    // The image fields take only this gym's own uploads, by the same rule the
    // product, trainer, location and banner forms apply (`assertOwnedMedia`):
    // otherwise the portal could show another gym's image, and the old value of
    // these fields is what media cleanup is later asked to free. A value equal to
    // the stored one passes, so an older URL saved before this rule never blocks
    // the form; `null` is the way back to the inherited image.
    assertOwnedMedia(
      this.tenant.gymId,
      [
        input.brand?.logoUrl,
        input.memberPortal?.logoUrl,
        input.memberPortal?.loginImageUrl,
        input.memberPortal?.faviconUrl,
      ],
      [
        current.brand.logoUrl,
        current.memberPortal.logoUrl,
        current.memberPortal.loginImageUrl,
        current.memberPortal.faviconUrl,
      ],
    );

    if (enabledPaymentMethods(next.payments).length === 0) {
      throw new BadRequestException('At least one payment method must stay enabled');
    }

    // `PREFIX-0000` is the one invoice shape that prints no year, so a prefix that
    // *looks* like a year would render `2026-1000` — the exact reference the
    // year-numbered shape produces. Since invoice numbers are unique per gym, a gym
    // that had used both would eventually collide and fail to raise an invoice. The
    // shapes that carry the year are unaffected, so only this pairing is refused.
    if (next.invoice.format === 'prefix-number' && /^\d{4}$/.test(next.invoice.prefix.trim())) {
      throw new BadRequestException(
        'A four-digit prefix reads as a year — pick another prefix, or a format that includes the year',
      );
    }

    await this.prisma.client.gym.update({
      where: { id: this.tenant.gymId },
      data: { name: nextName, settings: next as unknown as Prisma.InputJsonValue },
    });

    // The `permissions` section is what `PermissionsGuard` gates every request on,
    // and it is cached per gym. Bust it here, immediately after the row is
    // committed, so an operator who unticks a box sees the revocation on their very
    // next request rather than at the end of the cache's TTL. Called for EVERY
    // settings patch, not only one that touched `permissions`: the cache holds the
    // section, this method rewrites the whole blob, and a bust costs one indexed
    // read to rebuild — cheaper than a rule about which patches matter.
    invalidateGymAccess(this.tenant.gymId);

    // Same cast the write above makes: `grants` is typed as the `Permission`
    // enum, which Prisma's structural `JsonValue` does not accept even though the
    // runtime value is a plain string array. `toResponse` re-parses it anyway.
    return this.toResponse(nextName, next as unknown as Prisma.JsonValue);
  }

  /**
   * `GET /gyms/member-intake` — the Add-Member form's slice of the settings: the
   * intake toggles, the start-date policy and the gym's time zone. Read straight
   * from the stored blob (fully defaulted) rather than through `getSettings`, which
   * also resolves logos and every unrelated section.
   */
  async getMemberIntake(): Promise<MemberIntakeSettingsResponse> {
    const gym = await this.loadGym();
    const stored = gymSettingsStoredSchema.parse(gym.settings ?? {});
    return {
      memberIntake: stored.memberIntake,
      startDatePolicy: stored.startDatePolicy,
      timezone: stored.locale.timezone,
      personalIdPassword: stored.memberLogin.personalIdPassword,
      cardDesk: stored.reception.cardDesk,
    };
  }

  /** `GET /gyms/class-rules` — the cancellation cutoff and no-show block rule. */
  async getClassRules(): Promise<ClassRules> {
    return toClassRules(await this.getSettings());
  }

  /**
   * `PATCH /gyms/class-rules` — update only the class-booking rules. Goes through
   * {@link updateSettings} so the merge and the `strikesSince` stamp (set when the
   * block rule switches on) behave exactly as they do from the settings route.
   */
  async updateClassRules(input: UpdateClassRulesInput): Promise<ClassRules> {
    return toClassRules(await this.updateSettings(input));
  }

  /**
   * `POST /gyms/settings/logo` — finalise a logo upload. The client has already
   * `PUT` the image to R2 via a presigned URL; here we turn its object `photoKey`
   * into a public URL, persist it as the brand's `logoUrl`, and echo it back.
   *
   * The key must live under this gym's own prefix (`{gymId}/…`, the namespace the
   * signed-upload service mints) — a key naming another tenant's object is a
   * `400`, so a logo can never be pointed at a foreign upload. A `503` surfaces
   * when no public base URL is configured (R2 disabled), mirroring the uploader.
   */
  async setLogo(input: UploadGymLogoInput): Promise<UploadGymLogoResponse> {
    const gymId = this.tenant.gymId;
    if (!input.photoKey.startsWith(`${gymId}/`)) {
      throw new BadRequestException('photoKey does not belong to this gym');
    }

    const logoUrl = this.storage.publicUrl(input.photoKey);
    if (!logoUrl) {
      throw new ServiceUnavailableException('Object storage (R2) public URL is not configured');
    }

    const gym = await this.loadGym();
    const current = gymSettingsStoredSchema.parse(gym.settings ?? {});
    const next: GymSettingsStored = { ...current, brand: { ...current.brand, logoUrl } };

    await this.prisma.client.gym.update({
      where: { id: gymId },
      data: { settings: next as unknown as Prisma.InputJsonValue },
    });

    // The logo this one replaces is now referenced by nobody; free it. Best-effort
    // by design — the nightly sweep is the backstop.
    await this.media.discardUnreferenced(this.tenant.gymId, [current.brand?.logoUrl], [logoUrl]);

    return { logoUrl };
  }

  /**
   * `POST /gyms/settings/portal-image` — finalise the member portal's sign-in
   * photograph. The same finalise-by-`photoKey` flow as {@link setLogo}, on the
   * same `{gymId}/logos/…` upload prefix: the client has already `PUT` the image
   * to R2 via a presigned `POST /uploads`, and here its key becomes a public URL
   * stored as `memberPortal.loginImageUrl`.
   *
   * Sharing the logo's prefix is deliberate — it is already an entity the orphan
   * sweep owns, so a replaced portal image is collected by the machinery that
   * already exists rather than by a second copy of it. (`MediaCleanupService` and
   * `MediaSweepService` both read this setting, so the two references under one
   * prefix cannot delete each other's object.)
   *
   * A key outside this gym's own prefix is a `400`, so the portal can never be
   * pointed at another tenant's upload; a `503` surfaces when no public base URL
   * is configured (R2 disabled), mirroring the uploader.
   */
  async setPortalImage(input: UploadGymPortalImageInput): Promise<UploadGymPortalImageResponse> {
    const gymId = this.tenant.gymId;
    if (!input.photoKey.startsWith(`${gymId}/`)) {
      throw new BadRequestException('photoKey does not belong to this gym');
    }

    const loginImageUrl = this.storage.publicUrl(input.photoKey);
    if (!loginImageUrl) {
      throw new ServiceUnavailableException('Object storage (R2) public URL is not configured');
    }

    const gym = await this.loadGym();
    const current = gymSettingsStoredSchema.parse(gym.settings ?? {});
    const next: GymSettingsStored = {
      ...current,
      memberPortal: { ...current.memberPortal, loginImageUrl },
    };

    await this.prisma.client.gym.update({
      where: { id: gymId },
      data: { settings: next as unknown as Prisma.InputJsonValue },
    });

    // The photograph this one replaces is now referenced by nobody; free it.
    // Best-effort by design — the nightly sweep is the backstop.
    await this.media.discardUnreferenced(
      this.tenant.gymId,
      [current.memberPortal?.loginImageUrl],
      [loginImageUrl],
    );

    return { loginImageUrl };
  }

  /**
   * `POST /gyms/settings/portal-logo` — finalise the member portal's wordmark. The
   * third finalise route on the same flow as {@link setLogo} and
   * {@link setPortalImage}, and on the same `{gymId}/logos/…` upload prefix.
   *
   * WHY A SEPARATE FIELD FROM `brand.logoUrl`, which is a perfectly good gym logo:
   * that one is drawn into invoice PDFs by `pdfkit`, so it is gated to JPEG/PNG.
   * The portal's chrome is only ever rendered by a browser and can take WebP,
   * which is what this field buys. It defaults to `null` — "inherit" — and
   * `gymPortalTheme` resolves `memberPortal.logoUrl ?? brand.logoUrl`, so a gym
   * that only ever uploaded one logo still wears it on its portal.
   *
   * The replaced object is freed only when it is REPLACED here. Nothing is freed
   * when the field is cleared back to `null` through `PATCH /gyms/settings`,
   * because the URL left behind may be `brand.logoUrl` — the very file the portal
   * then inherits — and `MediaCleanupService` is the wrong place to reason about
   * that. The nightly sweep collects it if nothing references it, which is the
   * correct answer either way.
   *
   * A key outside this gym's own prefix is a `400`; a `503` surfaces when no
   * public base URL is configured (R2 disabled), mirroring the uploader.
   */
  async setPortalLogo(input: UploadGymPortalLogoInput): Promise<UploadGymPortalLogoResponse> {
    const gymId = this.tenant.gymId;
    if (!input.photoKey.startsWith(`${gymId}/`)) {
      throw new BadRequestException('photoKey does not belong to this gym');
    }

    const logoUrl = this.storage.publicUrl(input.photoKey);
    if (!logoUrl) {
      throw new ServiceUnavailableException('Object storage (R2) public URL is not configured');
    }

    const gym = await this.loadGym();
    const current = gymSettingsStoredSchema.parse(gym.settings ?? {});
    const next: GymSettingsStored = {
      ...current,
      memberPortal: { ...current.memberPortal, logoUrl },
    };

    await this.prisma.client.gym.update({
      where: { id: gymId },
      data: { settings: next as unknown as Prisma.InputJsonValue },
    });

    // The wordmark this one replaces may still be the BRAND's logo, which the
    // portal was inheriting a moment ago and invoices still print — so the
    // discard is a request, not a deletion: `MediaCleanupService` re-checks every
    // reference before it removes anything, and finds that one.
    await this.media.discardUnreferenced(
      this.tenant.gymId,
      [current.memberPortal?.logoUrl],
      [logoUrl],
    );

    return { logoUrl };
  }

  /**
   * `POST /gyms/settings/portal-favicon`: finalise the member site's tab icon.
   * The same finalise flow and `{gymId}/logos/...` prefix as {@link setPortalLogo},
   * writing `memberPortal.faviconUrl`. A wordmark shrunk to 16px is unreadable,
   * which is why the tab has a field of its own; `null` keeps the logo there.
   *
   * The icon this one replaces is handed to `MediaCleanupService`, which deletes
   * it only if no other setting still points at the same file.
   *
   * A key outside this gym's own prefix is a `400`; a `503` surfaces when no
   * public base URL is configured (R2 disabled), mirroring the uploader.
   */
  async setPortalFavicon(
    input: UploadGymPortalFaviconInput,
  ): Promise<UploadGymPortalFaviconResponse> {
    const gymId = this.tenant.gymId;
    if (!input.photoKey.startsWith(`${gymId}/`)) {
      throw new BadRequestException('photoKey does not belong to this gym');
    }

    const faviconUrl = this.storage.publicUrl(input.photoKey);
    if (!faviconUrl) {
      throw new ServiceUnavailableException('Object storage (R2) public URL is not configured');
    }

    const gym = await this.loadGym();
    const current = gymSettingsStoredSchema.parse(gym.settings ?? {});
    const next: GymSettingsStored = {
      ...current,
      memberPortal: { ...current.memberPortal, faviconUrl },
    };

    await this.prisma.client.gym.update({
      where: { id: gymId },
      data: { settings: next as unknown as Prisma.InputJsonValue },
    });

    await this.media.discardUnreferenced(
      this.tenant.gymId,
      [current.memberPortal?.faviconUrl],
      [faviconUrl],
    );

    return { faviconUrl };
  }

  /** Load the caller's gym row, or `404 GYM_NOT_FOUND` (a deleted/odd session). */
  private async loadGym(): Promise<{ name: string; settings: Prisma.JsonValue | null }> {
    const gym = await this.prisma.client.gym.findFirst({
      where: { id: this.tenant.gymId },
      select: GYM_SELECT,
    });
    if (!gym) {
      throw new NotFoundException({ message: 'Gym not found', code: 'GYM_NOT_FOUND' });
    }
    return gym;
  }

  /**
   * Project a gym's `name` + raw stored settings to the full {@link GymSettings}
   * response. The safe parse fills every default, so a `null` / legacy /
   * hand-edited value still yields a complete object; `brand.name` is folded in
   * from the canonical gym name.
   */
  private toResponse(name: string, raw: Prisma.JsonValue | null): GymSettings {
    const stored = gymSettingsStoredSchema.parse(raw ?? {});
    return {
      shop: stored.shop,
      brand: { name, ...stored.brand },
      business: stored.business,
      locale: stored.locale,
      hours: stored.hours,
      booking: stored.booking,
      noShow: stored.noShow,
      freeze: stored.freeze,
      guestPass: stored.guestPass,
      trial: stored.trial,
      freeAccount: stored.freeAccount,
      memberLogin: stored.memberLogin,
      reception: stored.reception,
      memberTerms: stored.memberTerms,
      memberIntake: stored.memberIntake,
      startDatePolicy: stored.startDatePolicy,
      memberPortal: stored.memberPortal,
      console: stored.console,
      staffDirectory: stored.staffDirectory,
      reports: stored.reports,
      payments: stored.payments,
      permissions: stored.permissions,
      invoice: stored.invoice,
      receipt: stored.receipt,
    };
  }
}

/** The class-booking rules slice of a full settings response. */
function toClassRules(settings: GymSettings): ClassRules {
  const { strikeLimit, strikeWindowDays, blockDays } = settings.noShow;
  return {
    booking: { cancellationCutoffHours: settings.booking.cancellationCutoffHours },
    noShow: { strikeLimit, strikeWindowDays, blockDays },
  };
}
