import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  BadRequestException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { gymJoinCardSettingsSchema, gymSettingsStoredSchema, weeklyHoursSchema } from '@fit/types';
import { GymSettingsService } from './gym-settings.service';
import type { TenantPrismaService } from '../common/prisma/tenant-prisma.service';
import type { TenantContext } from '../common/tenant/tenant.context';
import type { StorageService } from '../storage/storage.service';
import type { MediaCleanupService } from '../storage/media-cleanup.service';

interface GymRow {
  name: string;
  settings: unknown;
}

interface UpdateArgs {
  where?: { id?: unknown };
  data?: Record<string, unknown>;
}

function setup(overrides?: {
  gym?: GymRow | null;
  publicUrl?: string | null;
  /** A real `publicUrl`: `${publicBase}/${key}`. */
  publicBase?: string;
}) {
  const findFirst = vi.fn<(args: unknown) => Promise<GymRow | null>>(() =>
    Promise.resolve(
      overrides?.gym === undefined ? { name: 'Iron Gym', settings: null } : overrides.gym,
    ),
  );
  const update = vi.fn<(args: UpdateArgs) => Promise<GymRow>>((args) =>
    Promise.resolve({
      name: (args.data?.name as string) ?? 'Iron Gym',
      settings: args.data?.settings ?? null,
    }),
  );
  const publicUrl = vi.fn<(key: string) => string | null>((key) =>
    overrides?.publicBase ? `${overrides.publicBase}/${key}` : (overrides?.publicUrl ?? null),
  );

  const prisma = { client: { gym: { findFirst, update } } } as unknown as TenantPrismaService;
  const tenant = { gymId: 'gym-1' } as unknown as TenantContext;
  const storage = { publicUrl } as unknown as StorageService;

  // Media cleanup is a best-effort side effect; stub it so these tests stay about
  // the service's own writes.
  const discardUnreferenced = vi.fn(() => Promise.resolve());
  const media = { discardUnreferenced } as unknown as MediaCleanupService;
  return {
    service: new GymSettingsService(prisma, tenant, storage, media),
    findFirst,
    update,
    publicUrl,
    discardUnreferenced,
  };
}

describe('GymSettingsService', () => {
  afterEach(() => vi.clearAllMocks());

  describe("updateSettings: image fields only take this gym's own uploads", () => {
    const CDN = 'https://cdn.example.com';
    const own = `${CDN}/gym-1/logos/icon.png`;

    it.each([
      ['brand.logoUrl', { brand: { logoUrl: own } }],
      ['memberPortal.logoUrl', { memberPortal: { logoUrl: own } }],
      ['memberPortal.loginImageUrl', { memberPortal: { loginImageUrl: own } }],
      ['memberPortal.faviconUrl', { memberPortal: { faviconUrl: own } }],
    ])("accepts an upload under the gym's own prefix (%s)", async (_field, patch) => {
      const { service, update } = setup({ publicBase: CDN });
      await service.updateSettings(patch);
      expect(update).toHaveBeenCalled();
    });

    it.each([
      ['another gym', `${CDN}/gym-2/banners/hero.jpg`],
      ['a path that climbs out of its prefix', `${CDN}/gym-1/../gym-2/logos/icon.png`],
      ['a lookalike prefix', `${CDN}/gym-10/logos/icon.png`],
    ])('refuses a URL from %s with a 400, writing nothing', async (_case, url) => {
      const { service, update } = setup({ publicBase: CDN });
      await expect(
        service.updateSettings({ memberPortal: { faviconUrl: url } }),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(update).not.toHaveBeenCalled();
    });

    it('lets an unchanged stored value through, so an old URL does not block the form', async () => {
      const legacy = 'https://old-cdn.example/legacy-logo.png';
      const { service, update } = setup({
        publicBase: CDN,
        gym: { name: 'Iron Gym', settings: { memberPortal: { logoUrl: legacy } } },
      });
      await service.updateSettings({ memberPortal: { logoUrl: legacy, primaryColor: '#123456' } });
      expect(update).toHaveBeenCalled();
    });

    it('accepts null, the way back to the inherited image', async () => {
      const { service, update } = setup({ publicBase: CDN });
      await service.updateSettings({ memberPortal: { faviconUrl: null } });
      expect(update).toHaveBeenCalled();
    });
  });

  describe('getSettings', () => {
    it('returns a complete, defaulted settings object for a gym with no stored settings', async () => {
      const { service, findFirst } = setup({ gym: { name: 'Iron Gym', settings: null } });

      const result = await service.getSettings();

      expect(findFirst.mock.calls[0]?.[0]).toMatchObject({ where: { id: 'gym-1' } });
      // A bare gym parses to the full, defaulted settings blob, with the canonical
      // gym name folded into brand — the schema is the single source of defaults.
      const defaults = gymSettingsStoredSchema.parse({});
      expect(result).toEqual({
        ...defaults,
        brand: { name: 'Iron Gym', ...defaults.brand },
      });
      // Spot-check a few of the deeper policy groups are present + defaulted.
      expect(result.booking).toMatchObject({ cancellationCutoffHours: 0, waitlistMode: 'auto' });
      expect(result.freeze).toMatchObject({ minFreezeDays: 0, maxFreezeDays: 0 });
      expect(result.invoice.prefix).toBe('INV');
    });

    it('folds the canonical gym name into brand.name over any stored value', async () => {
      const { service } = setup({
        gym: { name: 'Canonical Name', settings: { brand: { primaryColor: '#abcdef' } } },
      });

      const result = await service.getSettings();

      expect(result.brand.name).toBe('Canonical Name');
      expect(result.brand.primaryColor).toBe('#abcdef');
    });

    it('throws 404 GYM_NOT_FOUND when the session gym no longer exists', async () => {
      const { service } = setup({ gym: null });

      await expect(service.getSettings()).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('getMemberIntake', () => {
    it("returns the gym's stored intake toggles, start-date policy and time zone", async () => {
      const { service, findFirst } = setup({
        gym: {
          name: 'Iron Gym',
          settings: {
            memberIntake: { email: false, personalId: false },
            locale: { timezone: 'Asia/Tbilisi' },
          },
        },
      });

      const result = await service.getMemberIntake();

      expect(findFirst.mock.calls[0]?.[0]).toMatchObject({ where: { id: 'gym-1' } });
      const defaults = gymSettingsStoredSchema.parse({});
      expect(result).toEqual({
        memberIntake: { ...defaults.memberIntake, email: false, personalId: false },
        startDatePolicy: defaults.startDatePolicy,
        timezone: 'Asia/Tbilisi',
        personalIdPassword: false,
        cardDesk: false,
      });
    });

    it('falls back to the defaults for a gym that never saved settings', async () => {
      const { service } = setup({ gym: { name: 'Iron Gym', settings: null } });
      const defaults = gymSettingsStoredSchema.parse({});
      expect(await service.getMemberIntake()).toEqual({
        memberIntake: defaults.memberIntake,
        startDatePolicy: defaults.startDatePolicy,
        timezone: defaults.locale.timezone,
        personalIdPassword: false,
        cardDesk: false,
      });
    });
  });

  describe('updateSettings', () => {
    it('merges a partial locale patch onto the stored settings', async () => {
      const { service, update } = setup({
        gym: { name: 'Iron Gym', settings: { locale: { currency: 'USD' } } },
      });

      const result = await service.updateSettings({ locale: { timezone: 'Asia/Tbilisi' } });

      const stored = (update.mock.calls[0]?.[0]?.data?.settings ?? {}) as {
        locale: { currency: string; timezone: string };
      };
      // The previously-stored currency survives; only the timezone changes.
      expect(stored.locale).toMatchObject({ currency: 'USD', timezone: 'Asia/Tbilisi' });
      expect(result.locale.currency).toBe('USD');
    });

    it('routes brand.name to Gym.name (not the settings JSON) and keeps it as the single source of truth', async () => {
      const { service, update } = setup({ gym: { name: 'Old Name', settings: null } });

      const result = await service.updateSettings({ brand: { name: 'New Name' } });

      const data = update.mock.calls[0]?.[0]?.data ?? {};
      expect(data.name).toBe('New Name');
      const stored = data.settings as { brand: Record<string, unknown> };
      expect(stored.brand).not.toHaveProperty('name');
      expect(result.brand.name).toBe('New Name');
    });

    it('merges a partial booking-policy patch onto the stored settings', async () => {
      const { service, update } = setup({ gym: { name: 'Iron Gym', settings: null } });

      const result = await service.updateSettings({ booking: { cancellationCutoffHours: 12 } });

      const stored = update.mock.calls[0]?.[0]?.data?.settings as {
        booking: { cancellationCutoffHours: number };
      };
      expect(stored.booking.cancellationCutoffHours).toBe(12);
      expect(result.booking.cancellationCutoffHours).toBe(12);
    });

    it('merges a partial start-date-policy patch and returns it', async () => {
      const { service, update } = setup({
        gym: { name: 'Iron Gym', settings: { startDatePolicy: { allowPast: true } } },
      });

      const result = await service.updateSettings({ startDatePolicy: { maxDaysAhead: 30 } });

      const stored = update.mock.calls[0]?.[0]?.data?.settings as {
        startDatePolicy: { maxDaysAhead: number; allowPast: boolean };
      };
      // Field-by-field, like every other section: the stored `allowPast` survives
      // a patch that only names the window's length.
      expect(stored.startDatePolicy).toEqual({ maxDaysAhead: 30, allowPast: true });
      expect(result.startDatePolicy).toEqual({ maxDaysAhead: 30, allowPast: true });
    });

    it('stores the console colour on its own, leaving the portal colour alone', async () => {
      const { service, update } = setup({
        gym: { name: 'Iron Gym', settings: { memberPortal: { primaryColor: '#e548c8' } } },
      });

      const result = await service.updateSettings({ console: { primaryColor: '#dc2626' } });

      const stored = update.mock.calls[0]?.[0]?.data?.settings as {
        console: Record<string, unknown>;
        memberPortal: Record<string, unknown>;
      };
      expect(stored.console).toEqual({ primaryColor: '#dc2626' });
      expect(stored.memberPortal.primaryColor).toBe('#e548c8');
      expect(result.console.primaryColor).toBe('#dc2626');
    });

    it('merges a partial member-portal patch, leaving the untouched colours alone', async () => {
      const { service, update } = setup({
        gym: {
          name: 'Iron Gym',
          settings: {
            memberPortal: {
              loginImageUrl: 'https://cdn.example.com/gym-1/logos/hero.jpg',
              primaryColor: '#84cc16',
            },
          },
        },
      });

      const result = await service.updateSettings({ memberPortal: { primaryColor: '#84cc16' } });

      const stored = update.mock.calls[0]?.[0]?.data?.settings as {
        memberPortal: Record<string, unknown>;
      };
      expect(stored.memberPortal).toEqual({
        loginImageUrl: 'https://cdn.example.com/gym-1/logos/hero.jpg',
        // Never set, so it stays at its "inherit the brand's mark" default.
        logoUrl: null,
        // Never set: the medium preset every gym gets by default.
        logoSize: 'md',
        faviconUrl: null,
        primaryColor: '#84cc16',
        // Never set either: the built-in sign-in join card.
        joinCard: gymJoinCardSettingsSchema.parse({}),
      });
      expect(result.memberPortal.primaryColor).toBe('#84cc16');
    });

    it('clears a portal colour back to the brand when the patch sends null', async () => {
      const { service, update } = setup({
        gym: { name: 'Iron Gym', settings: { memberPortal: { primaryColor: '#84cc16' } } },
      });

      // `null` is a real value here, not "omitted": it is how a gym says "fall
      // through to the brand" rather than "leave the override where it was".
      const result = await service.updateSettings({ memberPortal: { primaryColor: null } });

      const stored = update.mock.calls[0]?.[0]?.data?.settings as {
        memberPortal: { primaryColor: string | null };
      };
      expect(stored.memberPortal.primaryColor).toBeNull();
      expect(result.memberPortal.primaryColor).toBeNull();
    });

    it('replaces the whole week when hours are supplied', async () => {
      const { service, update } = setup({ gym: { name: 'Iron Gym', settings: null } });
      const hours = weeklyHoursSchema.parse({ sun: { closed: true } });

      await service.updateSettings({ hours });

      const stored = update.mock.calls[0]?.[0]?.data?.settings as { hours: typeof hours };
      expect(stored.hours.sun.closed).toBe(true);
    });

    it('refuses to switch off the last payment method the till has left', async () => {
      const { service, update } = setup({
        gym: {
          name: 'Iron Gym',
          settings: { payments: { acceptCash: false, acceptPrepaidCredits: false } },
        },
      });

      // Read alone the patch is unremarkable; merged onto the stored settings it
      // leaves a till that accepts nothing, which is what makes it a 400.
      await expect(
        service.updateSettings({ payments: { acceptCard: false } }),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(update).not.toHaveBeenCalled();
    });

    it('allows switching one off while another still stands', async () => {
      const { service, update } = setup({ gym: { name: 'Iron Gym', settings: null } });

      const result = await service.updateSettings({ payments: { acceptCard: false } });

      expect(update).toHaveBeenCalled();
      expect(result.payments).toEqual({
        acceptBankTransfer: false,
        acceptCash: true,
        acceptCard: false,
        acceptPrepaidCredits: true,
      });
    });

    // `PREFIX-0000` is the one shape that prints no year, so a year-shaped prefix
    // would render `2026-1000` — exactly what the year-numbered shape produces, and
    // invoice numbers are unique per gym.
    it('refuses a four-digit prefix on the year-less invoice shape', async () => {
      const { service, update } = setup({
        gym: { name: 'Iron Gym', settings: { invoice: { format: 'prefix-number' } } },
      });

      await expect(service.updateSettings({ invoice: { prefix: '2026' } })).rejects.toBeInstanceOf(
        BadRequestException,
      );
      expect(update).not.toHaveBeenCalled();
    });

    it('allows a year-shaped prefix on the shapes that also print the year', async () => {
      const { service, update } = setup({ gym: { name: 'Iron Gym', settings: null } });

      const result = await service.updateSettings({
        invoice: { prefix: '2026', format: 'prefix-year-number' },
      });

      expect(update).toHaveBeenCalled();
      expect(result.invoice).toMatchObject({ prefix: '2026', format: 'prefix-year-number' });
    });

    it('throws 404 when the gym is missing', async () => {
      const { service, update } = setup({ gym: null });

      await expect(service.updateSettings({ locale: { currency: 'EUR' } })).rejects.toBeInstanceOf(
        NotFoundException,
      );
      expect(update).not.toHaveBeenCalled();
    });
  });

  describe('setLogo', () => {
    it('stores the public URL of a key under the gym prefix and echoes it back', async () => {
      const { service, update, publicUrl } = setup({
        gym: { name: 'Iron Gym', settings: null },
        publicUrl: 'https://cdn.example.com/gym-1/logos/abc.png',
      });

      const result = await service.setLogo({ photoKey: 'gym-1/logos/abc.png' });

      expect(publicUrl).toHaveBeenCalledWith('gym-1/logos/abc.png');
      expect(result).toEqual({ logoUrl: 'https://cdn.example.com/gym-1/logos/abc.png' });
      const stored = update.mock.calls[0]?.[0]?.data?.settings as { brand: { logoUrl: string } };
      expect(stored.brand.logoUrl).toBe('https://cdn.example.com/gym-1/logos/abc.png');
    });

    it('rejects a key that belongs to another tenant with a 400, without touching storage or the gym', async () => {
      const { service, update, publicUrl } = setup({ publicUrl: 'https://cdn/x' });

      await expect(service.setLogo({ photoKey: 'other-gym/logos/abc.png' })).rejects.toBeInstanceOf(
        BadRequestException,
      );
      expect(publicUrl).not.toHaveBeenCalled();
      expect(update).not.toHaveBeenCalled();
    });

    it('throws 503 when no public URL is configured (R2 disabled)', async () => {
      const { service, update } = setup({ publicUrl: null });

      await expect(service.setLogo({ photoKey: 'gym-1/logos/abc.png' })).rejects.toBeInstanceOf(
        ServiceUnavailableException,
      );
      expect(update).not.toHaveBeenCalled();
    });
  });

  describe('setPortalImage', () => {
    it('stores the public URL under memberPortal.loginImageUrl and echoes it back', async () => {
      const { service, update, publicUrl } = setup({
        gym: { name: 'Iron Gym', settings: { memberPortal: { primaryColor: '#84cc16' } } },
        publicUrl: 'https://cdn.example.com/gym-1/logos/hero.jpg',
      });

      const result = await service.setPortalImage({ photoKey: 'gym-1/logos/hero.jpg' });

      expect(publicUrl).toHaveBeenCalledWith('gym-1/logos/hero.jpg');
      expect(result).toEqual({ loginImageUrl: 'https://cdn.example.com/gym-1/logos/hero.jpg' });
      const stored = update.mock.calls[0]?.[0]?.data?.settings as {
        memberPortal: { loginImageUrl: string; primaryColor: string };
        brand: { logoUrl: string | null };
      };
      expect(stored.memberPortal.loginImageUrl).toBe(
        'https://cdn.example.com/gym-1/logos/hero.jpg',
      );
      // The portal's own colours survive, and the brand logo is untouched — the
      // two images are separate settings that happen to share an upload prefix.
      expect(stored.memberPortal.primaryColor).toBe('#84cc16');
      expect(stored.brand.logoUrl).toBeNull();
    });

    it('frees the photograph it replaced, keeping the new one', async () => {
      const { service, discardUnreferenced } = setup({
        gym: {
          name: 'Iron Gym',
          settings: { memberPortal: { loginImageUrl: 'https://cdn.example.com/old.jpg' } },
        },
        publicUrl: 'https://cdn.example.com/gym-1/logos/hero.jpg',
      });

      await service.setPortalImage({ photoKey: 'gym-1/logos/hero.jpg' });

      expect(discardUnreferenced).toHaveBeenCalledWith(
        'gym-1',
        ['https://cdn.example.com/old.jpg'],
        ['https://cdn.example.com/gym-1/logos/hero.jpg'],
      );
    });

    it('rejects a key that belongs to another tenant with a 400, without touching storage or the gym', async () => {
      const { service, update, publicUrl } = setup({ publicUrl: 'https://cdn/x' });

      await expect(
        service.setPortalImage({ photoKey: 'other-gym/logos/hero.jpg' }),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(publicUrl).not.toHaveBeenCalled();
      expect(update).not.toHaveBeenCalled();
    });

    it('throws 503 when no public URL is configured (R2 disabled)', async () => {
      const { service, update } = setup({ publicUrl: null });

      await expect(
        service.setPortalImage({ photoKey: 'gym-1/logos/hero.jpg' }),
      ).rejects.toBeInstanceOf(ServiceUnavailableException);
      expect(update).not.toHaveBeenCalled();
    });
  });

  describe('setPortalFavicon', () => {
    it('stores the public URL under memberPortal.faviconUrl, leaving the logos alone', async () => {
      const { service, update, publicUrl } = setup({
        gym: {
          name: 'Iron Gym',
          settings: { memberPortal: { logoUrl: 'https://cdn.example.com/gym-1/logos/mark.webp' } },
        },
        publicUrl: 'https://cdn.example.com/gym-1/logos/icon.png',
      });

      const result = await service.setPortalFavicon({ photoKey: 'gym-1/logos/icon.png' });

      expect(publicUrl).toHaveBeenCalledWith('gym-1/logos/icon.png');
      expect(result).toEqual({ faviconUrl: 'https://cdn.example.com/gym-1/logos/icon.png' });
      const stored = update.mock.calls[0]?.[0]?.data?.settings as {
        memberPortal: { faviconUrl: string; logoUrl: string | null };
      };
      expect(stored.memberPortal.faviconUrl).toBe('https://cdn.example.com/gym-1/logos/icon.png');
      expect(stored.memberPortal.logoUrl).toBe('https://cdn.example.com/gym-1/logos/mark.webp');
    });

    it('asks for the icon it replaced to be freed, keeping the new one', async () => {
      const { service, discardUnreferenced } = setup({
        gym: {
          name: 'Iron Gym',
          settings: { memberPortal: { faviconUrl: 'https://cdn.example.com/old-icon.png' } },
        },
        publicUrl: 'https://cdn.example.com/gym-1/logos/icon.png',
      });

      await service.setPortalFavicon({ photoKey: 'gym-1/logos/icon.png' });

      expect(discardUnreferenced).toHaveBeenCalledWith(
        'gym-1',
        ['https://cdn.example.com/old-icon.png'],
        ['https://cdn.example.com/gym-1/logos/icon.png'],
      );
    });

    it('rejects a key that belongs to another tenant with a 400', async () => {
      const { service, update, publicUrl } = setup({ publicUrl: 'https://cdn/x' });

      await expect(
        service.setPortalFavicon({ photoKey: 'other-gym/logos/icon.png' }),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(publicUrl).not.toHaveBeenCalled();
      expect(update).not.toHaveBeenCalled();
    });

    it('throws 503 when no public URL is configured (R2 disabled)', async () => {
      const { service, update } = setup({ publicUrl: null });

      await expect(
        service.setPortalFavicon({ photoKey: 'gym-1/logos/icon.png' }),
      ).rejects.toBeInstanceOf(ServiceUnavailableException);
      expect(update).not.toHaveBeenCalled();
    });
  });

  describe('setPortalLogo', () => {
    it('stores the public URL under memberPortal.logoUrl, leaving the brand logo alone', async () => {
      const { service, update, publicUrl } = setup({
        gym: {
          name: 'Iron Gym',
          settings: { brand: { logoUrl: 'https://cdn.example.com/gym-1/logos/invoice.png' } },
        },
        publicUrl: 'https://cdn.example.com/gym-1/logos/mark.webp',
      });

      const result = await service.setPortalLogo({ photoKey: 'gym-1/logos/mark.webp' });

      expect(publicUrl).toHaveBeenCalledWith('gym-1/logos/mark.webp');
      expect(result).toEqual({ logoUrl: 'https://cdn.example.com/gym-1/logos/mark.webp' });
      const stored = update.mock.calls[0]?.[0]?.data?.settings as {
        memberPortal: { logoUrl: string; loginImageUrl: string | null };
        brand: { logoUrl: string };
      };
      expect(stored.memberPortal.logoUrl).toBe('https://cdn.example.com/gym-1/logos/mark.webp');
      // The whole point of the separate field: the mark invoices print is
      // untouched, because `pdfkit` has format constraints this one does not.
      expect(stored.brand.logoUrl).toBe('https://cdn.example.com/gym-1/logos/invoice.png');
      expect(stored.memberPortal.loginImageUrl).toBeNull();
    });

    // The discard is a REQUEST — `MediaCleanupService` re-checks every reference
    // before deleting, which is what protects a gym whose portal was inheriting
    // `brand.logoUrl` and is now replacing it with a mark of its own.
    it('asks for the wordmark it replaced to be freed, keeping the new one', async () => {
      const { service, discardUnreferenced } = setup({
        gym: {
          name: 'Iron Gym',
          settings: { memberPortal: { logoUrl: 'https://cdn.example.com/old-mark.png' } },
        },
        publicUrl: 'https://cdn.example.com/gym-1/logos/mark.webp',
      });

      await service.setPortalLogo({ photoKey: 'gym-1/logos/mark.webp' });

      expect(discardUnreferenced).toHaveBeenCalledWith(
        'gym-1',
        ['https://cdn.example.com/old-mark.png'],
        ['https://cdn.example.com/gym-1/logos/mark.webp'],
      );
    });

    it('rejects a key that belongs to another tenant with a 400, without touching storage or the gym', async () => {
      const { service, update, publicUrl } = setup({ publicUrl: 'https://cdn/x' });

      await expect(
        service.setPortalLogo({ photoKey: 'other-gym/logos/mark.webp' }),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(publicUrl).not.toHaveBeenCalled();
      expect(update).not.toHaveBeenCalled();
    });

    it('throws 503 when no public URL is configured (R2 disabled)', async () => {
      const { service, update } = setup({ publicUrl: null });

      await expect(
        service.setPortalLogo({ photoKey: 'gym-1/logos/mark.webp' }),
      ).rejects.toBeInstanceOf(ServiceUnavailableException);
      expect(update).not.toHaveBeenCalled();
    });
  });
});

describe('member shop settings', () => {
  it('defaults the shop benefit off and preserves it during unrelated settings updates', async () => {
    const fresh = setup({ gym: { name: 'Gym', settings: null } });
    expect((await fresh.service.getSettings()).shop).toEqual({ memberDiscountPercent: 0 });
    const configured = setup({
      gym: { name: 'Gym', settings: { shop: { memberDiscountPercent: 15 } } },
    });
    const result = await configured.service.updateSettings({ brand: { name: 'Renamed' } });
    expect(result.shop).toEqual({ memberDiscountPercent: 15 });
  });

  it('accepts a member discount setting through the existing gym settings writer', async () => {
    const { service } = setup({ gym: { name: 'Gym', settings: null } });
    expect((await service.updateSettings({ shop: { memberDiscountPercent: 90 } })).shop).toEqual({
      memberDiscountPercent: 90,
    });
  });
});

describe('no-show rule activation boundary', () => {
  it('sets strikesSince only on inactive to active transition', async () => {
    const { service } = setup();
    const before = Date.now();
    const result = await service.updateSettings({
      noShow: { strikeLimit: 3, strikeWindowDays: 30, blockDays: 7 },
    });
    expect(new Date(result.noShow.strikesSince!).getTime()).toBeGreaterThanOrEqual(before);
    expect(new Date(result.noShow.strikesSince!).getTime()).toBeLessThanOrEqual(Date.now());
  });
  it.each([{ blockDays: 10 }, { strikeLimit: 0 }])(
    'preserves activation while editing or disabling %o',
    async (patch) => {
      const since = '2026-11-01T00:00:00.000Z';
      const { service } = setup({
        gym: {
          name: 'Gym',
          settings: {
            noShow: { strikeLimit: 3, strikeWindowDays: 30, blockDays: 7, strikesSince: since },
          },
        },
      });
      expect((await service.updateSettings({ noShow: patch })).noShow.strikesSince).toBe(since);
    },
  );
  it('keeps the timestamp null when only part of the rule is set', async () => {
    const { service } = setup();
    expect(
      (await service.updateSettings({ noShow: { strikeLimit: 3 } })).noShow.strikesSince,
    ).toBeNull();
  });
});
