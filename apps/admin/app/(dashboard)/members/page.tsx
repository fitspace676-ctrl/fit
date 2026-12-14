import type { Metadata } from 'next';
import { Card } from '@fit/ui-kit';
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import * as stylex from '@stylexjs/stylex';
import {
  Permission,
  listMembersQuerySchema,
  roleHasPermission,
  type ListMembersQuery,
} from '@fit/types';
import { getServerSession } from '@/lib/session';
import { consoleCanAll } from '@/lib/console-permissions';
import { getConsolePermissions } from '@/lib/permissions-server';
import { getActiveGymBrand } from '@/lib/active-gym';
import { memberIntakeConfig } from '@/lib/member-intake';
import { getActiveLocationId } from '@/lib/active-location-server';
import { ApiError, fetchMemberIntake, fetchMembers, fetchPaymentMethods } from '@/lib/api';
import { Breadcrumbs, BreadcrumbItem } from '@astryxdesign/core/Breadcrumbs';
import { Heading } from '@astryxdesign/core/Heading';
import { HStack } from '@astryxdesign/core/HStack';
import { Stack } from '@astryxdesign/core/Stack';
import { Text } from '@astryxdesign/core/Text';
import { Icon } from '@/components/ui';
import { MembersTable } from './members-table';
import { AddMemberDrawer } from './add-member-drawer';

export const metadata: Metadata = {
  title: 'Members',
  description: 'The gym member roster: plan mix, search, filter, sort, open a profile, and export.',
};

// The roster reflects live tenant state and the staff session token, so it must
// never be statically rendered or cached.
export const dynamic = 'force-dynamic';

const styles = stylex.create({
  page: {
    display: 'flex',
    flexDirection: 'column',
    gap: '1.5rem',
  },
  breadcrumb: {
    display: 'flex',
    alignItems: 'center',
    gap: '0.375rem',
    fontSize: '0.75rem',
    fontWeight: 500,
    color: 'var(--color-text-secondary)',
  },
  crumbIcon: {
    width: '0.875rem',
    height: '0.875rem',
  },
  crumbCurrent: {
    color: 'var(--color-text-primary)',
  },
  header: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: '1rem',
  },
  headTitles: {
    display: 'flex',
    flexDirection: 'column',
    gap: '0.25rem',
  },
  title: {
    margin: 0,
    fontFamily: 'var(--font-family-heading)',
    fontSize: 'clamp(1.5rem, 4vw, 1.875rem)',
    fontWeight: 800,
    letterSpacing: '-0.02em',
    color: 'var(--color-text-primary)',
  },
  subtitle: {
    margin: 0,
    fontSize: '0.875rem',
    color: 'var(--color-text-secondary)',
  },
  focusNotice: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: '0.5rem',
    paddingInline: '0.875rem',
    paddingBlock: '0.625rem',
    borderRadius: 'var(--radius-inner)',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'var(--color-border)',
    backgroundColor: 'var(--color-background-muted)',
    fontSize: '0.875rem',
    color: 'var(--color-text-primary)',
  },
  focusClear: {
    marginInlineStart: 'auto',
    fontWeight: 600,
    color: 'var(--brand-ink)',
    textDecorationLine: { default: 'none', ':hover': 'underline' },
  },
  errorCard: {
    display: 'flex',
    alignItems: 'flex-start',
    gap: '0.75rem',
    padding: '1rem',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'var(--color-error)',
    backgroundColor: 'var(--color-error-muted)',
  },
  errorIcon: {
    marginTop: '0.125rem',
    width: '1.25rem',
    height: '1.25rem',
    flexShrink: 0,
    color: 'var(--color-error)',
  },
  errorText: {
    margin: 0,
    fontSize: '0.875rem',
    color: 'var(--color-error)',
  },
});

/** Next 15 hands `searchParams` as a promise of raw (string | string[]) values. */
type SearchParams = Record<string, string | string[] | undefined>;

/**
 * The members roster (T4.2), rebuilt on Astryx + brand-tokened StyleX (T11.19):
 * a breadcrumb + "Add member" accent button, an "N total · N active" subtitle,
 * a gym-wide plan-mix bar, segmented tabs-with-counts, search + filter, and the
 * enriched table (plan / status / last visit / next billing per row). Server-
 * renders one filtered, server-paginated page of `GET /members` (now carrying
 * `planMix` + tab `counts`) and hands it to the client table. The whole `/members`
 * route already requires `MemberRead` staff (middleware + the API guards), so the
 * only failure handled here is the API call itself.
 */
export default async function MembersPage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  const gymBrand = getActiveGymBrand();
  const t = await getTranslations('admin.members');
  const raw = await searchParams;
  // The same schema the API validates with — coerces page/limit, applies defaults,
  // and drops anything malformed so a hand-edited URL can't break the page.
  const parsed = listMembersQuerySchema.safeParse(raw);
  const query: ListMembersQuery = parsed.success ? parsed.data : listMembersQuerySchema.parse({});

  // The branch this roster is scoped to: the top-bar switcher's cookie, or an
  // explicit `?locationId=` on this URL. `undefined` means every branch.
  //
  // It OVERRIDES `query.locationId` rather than merging with it. The schema above
  // parses the same param, but only the resolver checks it against the gym's live
  // branches — an id for a deactivated or cross-tenant branch degrades to "all
  // locations" there and would otherwise survive in `query` and filter the roster
  // down to nothing. `membersQueryString` drops `undefined`, so the override is a
  // plain spread.
  const locationId = await getActiveLocationId(raw);

  // "Add member" is a `MemberWrite` capability — shown only to staff who hold it.
  const session = await getServerSession();
  const canWrite = session !== null && roleHasPermission(session.role, Permission.MemberWrite);
  // The Excel download is a bulk export of personal data: `ReportExport` on top of read.
  const canExport = consoleCanAll(await getConsolePermissions(), [
    Permission.MemberRead,
    Permission.ReportExport,
  ]);

  // The Add-Member drawer's field visibility is config-driven (Settings → Membership),
  // and so is the window its start-date picker is bounded to (Settings → Membership →
  // start-date window, resolved against today in the gym's own zone). Only the drawer
  // (rendered below when `canWrite`) consumes them, so skip the round-trip for read-only
  // staff; when it does fetch, kick it off here (before `await fetchMembers`) so it
  // overlaps with the members fetch instead of adding a serial hop. Fall back to schema
  // defaults if the settings fetch fails so the drawer still renders.
  // The drawer's payment-method picker lists the gym's own active methods; a failed
  // read leaves it the built-in ones.
  const intakeConfigPromise = canWrite
    ? Promise.all([
        fetchMemberIntake()
          .then(memberIntakeConfig)
          .catch(() => memberIntakeConfig(null)),
        fetchPaymentMethods().then(
          (list) => list.methods,
          () => undefined,
        ),
      ]).then(([config, paymentMethods]) => ({ ...config, paymentMethods }))
    : null;

  let subtitle = t('list.subtitle');
  let filteredTotal: number | null = null;
  let content;
  try {
    const result = await fetchMembers({ ...query, locationId });
    filteredTotal = result.total;
    const { all, active } = result.counts;
    subtitle = all === 0 ? t('list.subtitleEmpty') : t('list.subtitleCounts', { all, active });
    content = (
      <MembersTable
        members={result.data}
        total={result.total}
        page={result.page}
        limit={result.limit}
        planMix={result.planMix}
        counts={result.counts}
        sort={query.sort}
        dir={query.dir}
        search={query.search ?? ''}
        kind={query.kind ?? ''}
        view={query.view}
        frozen={query.frozen}
        planId={query.planId ?? ''}
        canWrite={canWrite}
        canExport={canExport}
      />
    );
  } catch (error) {
    const message =
      error instanceof ApiError
        ? t('errors.loadMembers', { status: error.status, message: error.message })
        : t('errors.apiUnreachable');
    content = (
      <Card padding="none" xstyle={styles.errorCard}>
        <Icon name="info" {...stylex.props(styles.errorIcon)} />
        <p role="alert" {...stylex.props(styles.errorText)}>
          {message}
        </p>
      </Card>
    );
  }

  const intakeConfig = intakeConfigPromise ? await intakeConfigPromise : null;

  // Opened from a dashboard figure: say which people this is, and how to see everyone.
  const joinedRange =
    query.joinedFrom || query.joinedTo
      ? t('focus.joined', {
          from: query.joinedFrom ?? '…',
          to: query.joinedTo ?? '…',
        })
      : null;
  const focusNotice = query.focus ? t(`focus.${query.focus}`) : joinedRange;

  return (
    <Stack gap={6}>
      <Breadcrumbs
        label={t('breadcrumb.label')}
        variant="supporting"
        separator={<Icon name="chevronRight" {...stylex.props(styles.crumbIcon)} />}
      >
        <BreadcrumbItem as={Link} href="/">
          {(await gymBrand)?.name}
        </BreadcrumbItem>
        <BreadcrumbItem isCurrent>{t('breadcrumb.members')}</BreadcrumbItem>
      </Breadcrumbs>

      <HStack as="header" justify="between" align="start" gap={4} wrap="wrap">
        <Stack gap={1}>
          <Heading level={1}>{t('list.title')}</Heading>
          <Text type="supporting" color="secondary">
            {subtitle}
          </Text>
        </Stack>
        {canWrite && intakeConfig ? <AddMemberDrawer config={intakeConfig} /> : null}
      </HStack>

      {focusNotice ? (
        <div role="status" {...stylex.props(styles.focusNotice)}>
          <Icon name="info" {...stylex.props(styles.crumbIcon)} />
          <span>{focusNotice}</span>
          {filteredTotal !== null ? (
            <strong>{t('focus.count', { count: filteredTotal })}</strong>
          ) : null}
          <Link href="/members" {...stylex.props(styles.focusClear)}>
            {t('focus.clear')}
          </Link>
        </div>
      ) : null}

      {content}
    </Stack>
  );
}
