import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { portalThemeVars } from './portal-theme';
import { BRAND_SKINS, brandSkinVars, brandedPortalThemeVars, getBrandSkin } from './brand-skins';

describe('brand skins', () => {
  it('keeps the guide colours on their intended tokens in both modes', () => {
    const skin = getBrandSkin('synergy')!;
    expect(skin.light['--color-background-body']).toBe('#F3EDE3');
    expect(skin.dark['--color-background-body']).toBe('#1C1C1E');
    expect(skin.light['--color-text-primary']).toBe('#1C1C1E');
    expect(skin.dark['--color-text-primary']).toBe('#F3EDE3');
    for (const mode of [skin.light, skin.dark]) {
      expect(mode['--fc-membership']).toBe('#765B49');
      expect(mode['--color-accent']).toBe('#526EAA');
      expect(mode['--color-on-accent']).toBe('#F3EDE3');
    }
    expect(brandSkinVars('synergy')['--color-background-body']).toBe(
      'light-dark(#F3EDE3, #1C1C1E)',
    );
    expect(brandSkinVars('synergy')['--color-accent']).toBe('#526EAA');
  });

  it('maps Platform to a complete monochrome palette in both modes', () => {
    const skin = getBrandSkin('platformfit')!;
    expect(skin.name).toBe('Platform Fit');
    for (const mode of ['light', 'dark'] as const) {
      expect(Object.keys(skin[mode]).sort()).toEqual(
        Object.keys(BRAND_SKINS.synergy![mode]).sort(),
      );
    }
    expect(skin.light).toMatchObject({
      '--color-background-body': '#F6F6F7',
      '--color-background-card': '#FFFFFF',
      '--color-accent': '#0B0B0F',
      '--color-on-accent': '#FFFFFF',
      '--fc-membership': '#0B0B0F',
      '--color-text-primary': '#0B0B0F',
      '--color-text-secondary': '#5C5C66',
    });
    expect(skin.dark).toMatchObject({
      '--color-background-body': '#0B0B0F',
      '--color-background-card': '#16161B',
      '--color-accent': '#FFFFFF',
      '--color-on-accent': '#0B0B0F',
      '--fc-membership': '#FFFFFF',
      '--color-text-primary': '#F5F5F7',
      '--color-text-secondary': '#A3A3AE',
    });
    expect(brandSkinVars('platformfit')['--color-accent']).toBe('light-dark(#0B0B0F, #FFFFFF)');
    expect(brandSkinVars('platformfit')['--color-on-accent']).toBe('light-dark(#FFFFFF, #0B0B0F)');
    expect(brandedPortalThemeVars('platformfit', null)).toEqual(brandSkinVars('platformfit'));
  });

  it('keeps Platform text and paired fills at a minimum 4.5:1 contrast', () => {
    const luminance = (hex: string) => {
      const channels = hex
        .slice(1)
        .match(/.{2}/g)!
        .map((channel) => {
          const value = parseInt(channel, 16) / 255;
          return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
        });
      return channels[0]! * 0.2126 + channels[1]! * 0.7152 + channels[2]! * 0.0722;
    };
    const skin = getBrandSkin('platformfit')!;
    for (const mode of [skin.light, skin.dark]) {
      const pairs = [
        ['--color-on-accent', '--color-accent'],
        ['--color-on-accent', '--fc-accent-hover'],
        ['--color-on-accent', '--fc-membership'],
        ['--color-on-success', '--color-success'],
        ['--color-success', '--color-success-muted'],
        ['--color-warning', '--color-warning-muted'],
        ['--fc-on-quiet', '--fc-quiet'],
        ['--fc-on-ghost', '--fc-ghost'],
        ['--fc-on-booked', '--fc-booked'],
        ['--color-on-dark', '--color-on-light'],
      ];
      for (const foreground of [
        '--color-text-primary',
        '--color-text-secondary',
        '--color-text-disabled',
        '--color-text-accent',
        '--color-icon-primary',
        '--color-icon-secondary',
        '--color-icon-disabled',
        '--color-icon-accent',
      ]) {
        for (const background of [
          '--color-background-body',
          '--color-background-surface',
          '--color-background-card',
          '--color-background-popover',
          '--color-background-muted',
          '--color-neutral',
          '--color-accent-muted',
          '--fc-tile',
          '--fc-tile-hover',
          '--fc-control',
        ]) {
          pairs.push([foreground, background]);
        }
      }
      for (const [foreground, background] of pairs) {
        const a = luminance(mode[foreground as keyof typeof mode]!);
        const b = luminance(mode[background as keyof typeof mode]!);
        expect(
          (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05),
          `${foreground} on ${background}`,
        ).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it('emits only compiled theme tokens, plus the new membership token', () => {
    const css = readFileSync(
      new URL('../../astryx-theme/dist/formacore.css', import.meta.url),
      'utf8',
    );
    for (const skin of Object.values(BRAND_SKINS)) {
      expect(Object.keys(skin.light).sort()).toEqual(Object.keys(skin.dark).sort());
      for (const token of Object.keys(skin.light)) {
        if (token !== '--fc-membership') expect(css).toContain(`${token}:`);
      }
    }
  });

  it('leaves unknown slugs and their chosen colours exactly as before', () => {
    for (const slug of [null, undefined, 'unknown', 'toString', '__proto__']) {
      expect(getBrandSkin(slug)).toBeNull();
      expect(brandSkinVars(slug)).toEqual({});
      expect(brandedPortalThemeVars(slug, null)).toEqual({});
      const chosen = { primaryColor: '#cc3311' };
      expect(brandedPortalThemeVars(slug, chosen)).toEqual(portalThemeVars(chosen));
    }
  });

  it('lets a console choice override the accent ramp without repainting the card or canvas', () => {
    const chosen = { primaryColor: '#cc3311' };
    const vars = brandedPortalThemeVars('synergy', chosen);
    expect(vars).toMatchObject(portalThemeVars(chosen));
    expect(vars['--fc-membership']).toBe('#765B49');
    expect(vars['--color-background-body']).toBe('light-dark(#F3EDE3, #1C1C1E)');
    expect(brandedPortalThemeVars('synergy', { primaryColor: null })).toEqual(
      brandSkinVars('synergy'),
    );
  });
});
