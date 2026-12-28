'use client';

import type { HeldMemberships } from '@fit/types';
import { useTranslations } from 'next-intl';

/**
 * "1 active, 1 upcoming": what a member's memberships are right now, so one bought for
 * later is never read as running. A kind they hold none of is left out.
 */
export function useHeldText(): (held: HeldMemberships) => string {
  const t = useTranslations('admin.members.held');
  return ({ heldCount = 0, heldFrozen = 0, heldUpcoming = 0 }) =>
    (
      [
        ['active', heldCount - heldFrozen - heldUpcoming],
        ['frozen', heldFrozen],
        ['upcoming', heldUpcoming],
      ] as const
    )
      .filter(([, count]) => count > 0)
      .map(([kind, count]) => t(kind, { count }))
      .join(', ');
}
