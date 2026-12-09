import { describe, expect, it } from 'vitest';
import { getBrandSkin } from './brand-skins';

describe('portal brand assets', () => {
  it.each(['synergy', 'platformfit'])('maps %s to its own portal public URLs', (slug) => {
    expect(getBrandSkin(slug)?.logo).toEqual({
      onLight: `/brands/${slug}/logo-light.png`,
      onDark: `/brands/${slug}/logo-dark.png`,
    });
    expect(getBrandSkin(slug)?.icon).toBe(`/brands/${slug}/icon.png`);
  });

  it.each([null, undefined, 'unknown', 'toString', '__proto__'])('has no assets for %s', (slug) => {
    expect(getBrandSkin(slug)).toBeNull();
  });
});
