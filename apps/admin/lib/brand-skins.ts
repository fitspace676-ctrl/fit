import { getBrandSkin } from '@fit/types';
import { adminPath } from './base-path';

/** The console owns its base-path-prefixed assets, never the shared registry. */
export function consoleBrandAssets(slug: string | null | undefined) {
  const skin = getBrandSkin(slug);
  return skin
    ? {
        name: skin.name,
        onLight: adminPath(`/brands/${slug}/logo-light.png`),
        onDark: adminPath(`/brands/${slug}/logo-dark.png`),
        icon: adminPath(`/brands/${slug}/icon.png`),
      }
    : null;
}
