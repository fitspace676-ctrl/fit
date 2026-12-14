'use client';

import { useGymTimeZone } from '@/components/gym-timezone';
import { useLocale, useTranslations } from 'next-intl';
import Link from 'next/link';
import * as stylex from '@stylexjs/stylex';
import { Badge } from '@astryxdesign/core/Badge';
import type { DashboardOverviewResponse } from '@fit/types';
import { EmptyState, formatDate, initials, memberStatusVariant, timeAgo } from './format';

const styles = stylex.create({
  livePill: {
    flexShrink: 0,
    display: 'inline-flex',
    alignItems: 'center',
    gap: '0.375rem',
    padding: '0.25rem 0.625rem',
    fontSize: '0.6875rem',
    fontWeight: 700,
    borderRadius: 'var(--radius-full)',
    backgroundColor: 'var(--color-accent-muted)',
    color: 'var(--color-text-accent)',
  },
  liveDot: {
    display: 'inline-block',
    height: '0.375rem',
    width: '0.375rem',
    borderRadius: 'var(--radius-full)',
    backgroundColor: 'currentColor',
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
      default: 'transparent',
      ':hover': 'var(--color-accent)',
    },
    paddingInline: '0.75rem',
    paddingBlock: '0.5rem',
    textDecoration: 'none',
    color: 'inherit',
  },
  newest: {
    backgroundColor: 'var(--brand-tint)',
    borderColor: 'var(--dashboard-lead-border)',
    paddingBlock: '0.875rem',
  },
  newestAvatar: {
    width: '3rem',
    height: '3rem',
    backgroundColor: 'var(--color-accent)',
    color: 'var(--color-on-accent)',
  },
  memberAvatar: { backgroundColor: 'var(--brand-tint)', color: 'var(--brand-ink)' },
  memberRow: {
    borderRadius: 0,
    paddingInline: 0,
    paddingBlock: '0.625rem',
    borderBottomColor: 'var(--color-border)',
  },
  newestAgo: {
    backgroundColor: 'var(--chart-series-2)',
    color: 'var(--color-on-accent)',
    borderRadius: 'var(--radius-full)',
    padding: '0.125rem 0.5rem',
    fontSize: '0.6875rem',
    fontWeight: 700,
  },
  ago: { flexShrink: 0, fontSize: '0.75rem', color: 'var(--color-text-secondary)' },
  avatar: {
    display: 'grid',
    height: '2.25rem',
    width: '2.25rem',
    flexShrink: 0,
    placeItems: 'center',
    borderRadius: 'var(--radius-full)',
    backgroundColor: 'var(--color-background-muted)',
    color: 'var(--color-text-primary)',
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

export function LiveNowPill() {
  const t = useTranslations('admin.dashboard');
  return (
    <span title={t('inGymNow.live')} {...stylex.props(styles.livePill)}>
      <span aria-hidden {...stylex.props(styles.liveDot)} />
      <span>{t('inGymNow.live')}</span>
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
              {...stylex.props(styles.checkInRow, i === 0 && styles.newest)}
              title={`${row.name}: ${detail}`}
            >
              <span
                {...stylex.props(styles.avatar, i === 0 && styles.newestAvatar)}
                aria-hidden="true"
              >
                {initials(row.name)}
              </span>
              <span {...stylex.props(styles.alertMain)}>
                <span {...stylex.props(styles.alertTitle)}>{row.name}</span>
                <span {...stylex.props(styles.alertDetail)}>
                  {row.planName ?? t('recentCheckIns.noPlan')}
                </span>
              </span>
              <span {...stylex.props(styles.ago, i === 0 && styles.newestAgo)}>
                {timeAgo(t, row.checkedInAt)}
              </span>
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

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
              {...stylex.props(styles.checkInRow, styles.memberRow)}
              title={`${row.name}: ${detail}`}
            >
              <span {...stylex.props(styles.avatar, styles.memberAvatar)} aria-hidden="true">
                {initials(row.name)}
              </span>
              <span {...stylex.props(styles.alertMain)}>
                <span {...stylex.props(styles.alertTitle)}>{row.name}</span>
                <span {...stylex.props(styles.alertDetail)}>{detail}</span>
                {/* A new member is active unless something is wrong; only the
                    exception is worth a badge. */}
                {row.status !== 'ACTIVE' && (
                  <span {...stylex.props(styles.status)}>
                    <Badge
                      variant={memberStatusVariant(row.status)}
                      label={t(`recentMembers.status.${row.status.toLowerCase()}`)}
                    />
                  </span>
                )}
              </span>
            </Link>
          </li>
        );
      })}
    </ul>
  );
}
