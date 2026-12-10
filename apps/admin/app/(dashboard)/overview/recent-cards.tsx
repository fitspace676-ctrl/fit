'use client';

import { useGymTimeZone } from '@/components/gym-timezone';
import { useLocale, useTranslations } from 'next-intl';
import Link from 'next/link';
import * as stylex from '@stylexjs/stylex';
import { Badge } from '@astryxdesign/core/Badge';
import type { DashboardOverviewResponse } from '@fit/types';
import { EmptyState, formatDate, initials, memberStatusVariant, timeAgo } from './format';

// The live pill's pulsing dot is shared with `InGymNow` (`overview/in-gym-now.tsx`),
// which owns its own copy of this keyframe — StyleX keyframes are file-local.
const pulse = stylex.keyframes({
  '0%': { opacity: 1 },
  '50%': { opacity: 0.35 },
  '100%': { opacity: 1 },
});

const styles = stylex.create({
  // Just the pulsing dot: the tab row it sits in is too narrow for the word,
  // which stays for screen readers and as the hover title.
  livePill: {
    flexShrink: 0,
    display: 'inline-grid',
    placeItems: 'center',
    width: '1.375rem',
    height: '1.375rem',
    marginBottom: '0.625rem',
    borderRadius: 'var(--radius-full)',
    backgroundColor: 'var(--color-accent-muted)',
    color: 'var(--color-text-accent)',
  },
  srOnly: {
    position: 'absolute',
    width: '1px',
    height: '1px',
    overflow: 'hidden',
    clip: 'rect(0 0 0 0)',
    whiteSpace: 'nowrap',
  },
  liveDot: {
    display: 'inline-block',
    height: '0.375rem',
    width: '0.375rem',
    borderRadius: 'var(--radius-full)',
    backgroundColor: 'currentColor',
    animationName: pulse,
    animationDuration: '1.6s',
    animationIterationCount: 'infinite',
  },
  checkInGrid: {
    listStyle: 'none',
    margin: 0,
    padding: 0,
    display: 'grid',
    gap: '0.5rem',
    // One row per line, the full width of the rail. Two columns in a
    // `minmax(280px, 1fr)` rail clipped every name and plan to a few letters,
    // and a hover tooltip was the only way to read them back.
    gridTemplateColumns: '1fr',
  },
  checkInRow: {
    display: 'flex',
    alignItems: 'center',
    gap: '0.75rem',
    borderRadius: 'var(--radius-inner)',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: {
      default: 'var(--color-border)',
      ':hover': 'var(--color-accent)',
    },
    paddingInline: '0.75rem',
    paddingBlock: '0.5rem',
    textDecoration: 'none',
    color: 'inherit',
  },
  avatar: {
    display: 'grid',
    height: '2.25rem',
    width: '2.25rem',
    flexShrink: 0,
    placeItems: 'center',
    borderRadius: 'var(--radius-full)',
    backgroundColor: 'var(--color-accent)',
    // The brand gradient in light mode, flat accent in dark (see globals.css).
    backgroundImage: 'var(--brand-fill-image, none)',
    color: 'var(--color-on-accent)',
    fontFamily: 'var(--font-family-heading)',
    fontSize: '0.75rem',
    fontWeight: 700,
  },
  alertMain: {
    minWidth: 0,
    flex: 1,
  },
  // The row has the rail's full width now, so the text wraps rather than clips.
  // It breaks between words (`break-word` does not shrink the min-content
  // width the way `anywhere` does, which wrapped names a letter per line), and
  // nothing else sits beside the text, so the lines keep the row's width.
  alertTitle: {
    display: 'block',
    overflowWrap: 'break-word',
    fontSize: '0.875rem',
    fontWeight: 600,
    color: 'var(--color-text-primary)',
  },
  alertDetail: {
    display: 'block',
    overflowWrap: 'break-word',
    fontSize: '0.75rem',
    color: 'var(--color-text-secondary)',
  },
  // The member's status, under the text rather than beside it.
  status: {
    display: 'flex',
    marginTop: '0.375rem',
  },
});

/* -------------------------------------------------------------------------- */
/*  Recent check-ins                                                          */
/* -------------------------------------------------------------------------- */

/**
 * The "live" pill that used to sit in the check-ins card's head. Exported so
 * `RecentActivityCard` can put it in the tab row beside that feed's tab, instead
 * of the head this feed no longer has.
 */
export function LiveNowPill() {
  const t = useTranslations('admin.dashboard');
  return (
    <span title={t('inGymNow.live')} {...stylex.props(styles.livePill)}>
      <span aria-hidden {...stylex.props(styles.liveDot)} />
      <span {...stylex.props(styles.srOnly)}>{t('inGymNow.live')}</span>
    </span>
  );
}

export function RecentCheckInsBody({ data }: { data: DashboardOverviewResponse }) {
  const t = useTranslations('admin.dashboard');
  const rows = data.recentCheckIns;
  return rows.length === 0 ? (
    <EmptyState>{t('recentCheckIns.empty')}</EmptyState>
  ) : (
    <ul {...stylex.props(styles.checkInGrid)}>
      {rows.map((row, i) => {
        const detail = `${row.planName ?? t('recentCheckIns.noPlan')} · ${timeAgo(t, row.checkedInAt)}`;
        return (
          <li key={`${row.checkedInAt}-${i}`}>
            <Link
              href={`/members/${row.memberId}`}
              {...stylex.props(styles.checkInRow)}
              title={`${row.name}: ${detail}`}
            >
              <span {...stylex.props(styles.avatar)} aria-hidden="true">
                {initials(row.name)}
              </span>
              <span {...stylex.props(styles.alertMain)}>
                <span {...stylex.props(styles.alertTitle)}>{row.name}</span>
                <span {...stylex.props(styles.alertDetail)}>{detail}</span>
              </span>
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

/**
 * The "recent members" body (gym-admin parity) — the latest joiners with their plan,
 * status badge, and membership expiry. Mirrors the recent-check-ins row layout. The
 * payload carries each member's `id` for a future row link into the member's profile
 * route; wiring that link is deferred to a later part of the migration.
 */
export function RecentMembersBody({ data }: { data: DashboardOverviewResponse }) {
  const t = useTranslations('admin.dashboard');
  const locale = useLocale();
  const timeZone = useGymTimeZone();
  const rows = data.recentMembers;
  return rows.length === 0 ? (
    <EmptyState>{t('recentMembers.empty')}</EmptyState>
  ) : (
    <ul {...stylex.props(styles.checkInGrid)}>
      {rows.map((row) => {
        const detail = `${row.planName ?? t('recentMembers.noPlan')}${
          row.expiresAt
            ? ` · ${t('recentMembers.expires', { date: formatDate(locale, row.expiresAt, timeZone) })}`
            : ''
        }`;
        return (
          <li key={row.id}>
            <Link
              href={`/members/${row.id}`}
              {...stylex.props(styles.checkInRow)}
              title={`${row.name}: ${detail}`}
            >
              <span {...stylex.props(styles.avatar)} aria-hidden="true">
                {initials(row.name)}
              </span>
              <span {...stylex.props(styles.alertMain)}>
                <span {...stylex.props(styles.alertTitle)}>{row.name}</span>
                <span {...stylex.props(styles.alertDetail)}>{detail}</span>
                <span {...stylex.props(styles.status)}>
                  <Badge
                    variant={memberStatusVariant(row.status)}
                    label={t(`recentMembers.status.${row.status.toLowerCase()}`)}
                  />
                </span>
              </span>
            </Link>
          </li>
        );
      })}
    </ul>
  );
}
