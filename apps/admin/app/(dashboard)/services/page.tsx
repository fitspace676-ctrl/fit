import type { Metadata } from 'next';
import { Card } from '@fit/ui-kit';
import * as stylex from '@stylexjs/stylex';
import {
  Permission,
  listAdminServicesQuerySchema,
  roleHasPermission,
  serviceLabel,
  type ListAdminServicesQuery,
} from '@fit/types';
import { getTranslations } from 'next-intl/server';
import { getServerSession } from '@/lib/session';
import { getActiveLocationId } from '@/lib/active-location-server';
import { ApiError, fetchAdminServices, fetchPackagePlans, fetchServiceCategories } from '@/lib/api';
import { Icon } from '@/components/ui';
import { ServicesSummary } from './services-summary';
import { ServicesStatusTabs } from './services-status-tabs';
import { ServicesFilters } from './services-filters';
import { ServicesList } from './services-list';
import { ServicesPager } from './services-pager';
import { ServiceDrawer } from './service-drawer';
import { ServicePacks } from './service-packs';

export const metadata: Metadata = {
  title: 'Services',
  description:
    'The gym’s services: personal sessions filed under its own categories, who delivers them and what they cost.',
};

export const dynamic = 'force-dynamic';

const styles = stylex.create({
  page: {
    display: 'flex',
    flexDirection: 'column',
    gap: '1.5rem',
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
    maxWidth: '42rem',
    fontSize: '0.875rem',
    color: 'var(--color-text-secondary)',
  },
  headActions: {
    display: 'flex',
    alignItems: 'center',
    gap: '0.75rem',
  },
  errorCard: {
    display: 'flex',
    alignItems: 'center',
    gap: '0.75rem',
    padding: '1rem',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'var(--color-error)',
    backgroundColor: 'var(--color-error-muted)',
    fontSize: '0.875rem',
    color: 'var(--color-error)',
  },
  errorIcon: {
    width: '1.25rem',
    height: '1.25rem',
    flexShrink: 0,
  },
});

type SearchParams = Record<string, string | string[] | undefined>;

/**
 * The Services catalogue (stage 1 of the Services design): one server-paginated
 * page of `GET /admin/services` from the URL search params — summary tiles, the
 * Active / Archived tabs, search + type filter, and the rows with Edit / Archive.
 */
export default async function ServicesPage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  const raw = await searchParams;
  const parsed = listAdminServicesQuerySchema.safeParse(raw);
  const query: ListAdminServicesQuery = parsed.success
    ? parsed.data
    : listAdminServicesQuerySchema.parse({});

  const t = await getTranslations('admin.services');
  const session = await getServerSession();
  const canWrite = session !== null && roleHasPermission(session.role, Permission.ProductWrite);

  // Server-side, because this catalogue is server-paginated — filtering the page
  // that happened to arrive would leave the pager counting a different set.
  //
  // The parse above deliberately does NOT read `params.locationId`, even though
  // `listAdminServicesQuerySchema` accepts it: only the resolver checks an id
  // against the gym's live branches, so a deactivated or cross-tenant id degrades to
  // "all locations" rather than narrowing the catalogue to nothing.
  //
  // WHAT A FILTERED CATALOGUE MEANS: availability, not exclusivity. A `Service` has
  // no branch column on purpose — it is a catalogue entry ("60-minute PT with
  // Nino"), and a coach who works at both sites offers it at both — so the branch
  // is derived from the service's staff member's `LocationStaff` roster. That
  // OVERLAPS: per-branch counts sum to more than the gym-wide one, and a service
  // whose staff member has no assignments is bookable at no branch and appears only
  // unfiltered. "Only sold at the flagship" is a different field with a different
  // meaning, and it is Stage 7's.
  const locationId = await getActiveLocationId(raw);

  // Packs of sessions, with the services one can be made for. Secondary to the
  // catalogue, so a failure leaves the section out rather than failing the page.
  const canReadPacks = session !== null && roleHasPermission(session.role, Permission.PackageRead);
  const canWritePacks =
    session !== null && roleHasPermission(session.role, Permission.PackageWrite);
  const packs = canReadPacks
    ? await Promise.all([
        fetchPackagePlans({ serviceLinked: 'true', limit: 100, sort: 'status' }),
        fetchAdminServices({ status: 'ACTIVE', limit: 100 }),
      ])
        .then(([plans, services]) => ({
          rows: plans.data,
          services: services.data.map((service) => ({
            id: service.id,
            label:
              service.type === 'PERSONAL_TRAINING'
                ? t('list.ptTitle', { staff: service.staff.name })
                : serviceLabel(service.name, service.staff.name),
            priceMinor: service.priceMinor,
            currency: service.currency,
          })),
        }))
        .catch(() => null)
    : null;

  let summary = null;
  let content;
  // The filter bar's category options; a failed fetch leaves the bar with search only.
  const categories = await fetchServiceCategories()
    .then((res) => res.data)
    .catch(() => []);
  try {
    const result = await fetchAdminServices({ ...query, locationId });
    summary = <ServicesSummary summary={result.summary} />;
    content = (
      <>
        <ServicesList services={result.data} canWrite={canWrite} />
        {result.total > result.limit ? (
          <ServicesPager total={result.total} page={result.page} limit={result.limit} />
        ) : null}
      </>
    );
  } catch (error) {
    const message =
      error instanceof ApiError
        ? t('errors.load', { status: error.status, message: error.message })
        : t('errors.unreachable');
    content = (
      <Card role="alert" padding="none" xstyle={styles.errorCard}>
        <Icon name="info" {...stylex.props(styles.errorIcon)} />
        <span>{message}</span>
      </Card>
    );
  }

  return (
    <div {...stylex.props(styles.page)}>
      <header {...stylex.props(styles.header)}>
        <div {...stylex.props(styles.headTitles)}>
          <h1 {...stylex.props(styles.title)}>{t('title')}</h1>
          <p {...stylex.props(styles.subtitle)}>{t('subtitle')}</p>
        </div>
        <div {...stylex.props(styles.headActions)}>
          {canWrite ? <ServiceDrawer mode="create" /> : null}
        </div>
      </header>

      {summary}
      <ServicesStatusTabs status={query.status} />
      <ServicesFilters
        search={query.search ?? ''}
        categoryId={query.categoryId ?? ''}
        categories={categories}
      />
      {content}
      {packs ? (
        <ServicePacks packs={packs.rows} services={packs.services} canWrite={canWritePacks} />
      ) : null}
    </div>
  );
}
