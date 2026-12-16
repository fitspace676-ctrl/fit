'use client';

import { useEffect, useState, type ReactNode } from 'react';
import * as stylex from '@stylexjs/stylex';
import { useLocale, useTranslations } from 'next-intl';
import type {
  CreditPackCatalogueEntry,
  CreditPackSummary,
  ServiceCard as ServiceCardModel,
  ServiceType,
} from '@fit/types';
import { Button } from '@/src/components/ui/kit';
import { fetchServices } from '@/lib/services';
import { ServiceCard } from './ServiceCard';
import { ServicePacks } from './ServicePacks';

const styles = stylex.create({
  root: { display: 'flex', flexDirection: 'column', gap: '2rem' },
  section: { display: 'flex', flexDirection: 'column', gap: '0.75rem' },
  sectionTitle: {
    margin: 0,
    fontFamily: 'var(--font-family-heading)',
    fontSize: '1.25rem',
    fontWeight: 800,
    letterSpacing: '-0.02em',
    color: 'var(--color-text-primary)',
  },
  filters: {
    display: 'flex',
    flexWrap: 'wrap',
    gap: '0.5rem',
    margin: 0,
    padding: 0,
    listStyle: 'none',
  },
  chip: {
    height: '2.25rem',
    paddingInline: '0.875rem',
    borderRadius: 'var(--radius-full)',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'var(--color-border)',
    backgroundColor: 'var(--color-background-card)',
    color: 'var(--color-text-primary)',
    fontSize: '0.8125rem',
    fontWeight: 600,
    cursor: 'pointer',
  },
  chipActive: {
    backgroundColor: 'var(--color-accent)',
    borderColor: 'var(--color-accent)',
    color: 'var(--color-on-accent)',
  },
  grid: {
    listStyle: 'none',
    margin: 0,
    padding: 0,
    display: 'grid',
    gap: '1rem',
    gridTemplateColumns: {
      default: '1fr',
      '@media (min-width: 768px)': 'repeat(2, minmax(0, 1fr))',
    },
    alignItems: 'start',
  },
  status: {
    paddingBlock: '4rem',
    textAlign: 'center',
    fontSize: '0.875rem',
    color: 'var(--color-text-disabled)',
  },
  stateBlock: {
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    gap: '0.75rem',
    paddingBlock: '4rem',
    textAlign: 'center',
  },
  stateTitle: {
    margin: 0,
    fontSize: '0.875rem',
    fontWeight: 700,
    color: 'var(--color-text-primary)',
  },
  stateText: { margin: 0, fontSize: '0.875rem', color: 'var(--color-text-secondary)' },
});

/** The filter: everything, the packs, or one service type. */
type TypeFilter = 'ALL' | 'PACKS' | ServiceType;
const TYPE_FILTERS: readonly TypeFilter[] = ['ALL', 'PACKS', 'PERSONAL_TRAINING', 'CUSTOM'];

export interface ServicesBrowserProps {
  /** Active gym id, or `null` when no tenant is in scope (apex / preview). */
  gymId: string | null;
  timeZone: string;
  /** The signed-in member's packs of sessions with a trainer. */
  packs: CreditPackSummary[];
  /** The gym's packs of sessions on sale. */
  packsOnSale: CreditPackCatalogueEntry[];
}

interface LoadState {
  services: ServiceCardModel[];
  status: 'loading' | 'ready' | 'error';
}

/**
 * Client orchestrator for the portal's Services page: fetches the gym's
 * catalogue once, owns the filter, and renders one section per kind of thing: the
 * packs held, the packs on sale, single personal sessions, and other services.
 */
export function ServicesBrowser({ gymId, timeZone, packs, packsOnSale }: ServicesBrowserProps) {
  const t = useTranslations('services');
  const locale = useLocale();
  const [load, setLoad] = useState<LoadState>({ services: [], status: 'loading' });
  const [reloadKey, setReloadKey] = useState(0);
  const [filter, setFilter] = useState<TypeFilter>('ALL');

  useEffect(() => {
    if (!gymId) {
      setLoad({ services: [], status: 'ready' });
      return;
    }
    const controller = new AbortController();
    setLoad((prev) => ({ services: prev.services, status: 'loading' }));
    fetchServices({ gymId, signal: controller.signal })
      .then((services) => setLoad({ services, status: 'ready' }))
      .catch((error: unknown) => {
        if (error instanceof DOMException && error.name === 'AbortError') return;
        setLoad({ services: [], status: 'error' });
      });
    return () => controller.abort();
  }, [gymId, reloadKey]);

  if (load.status === 'loading') {
    return <p {...stylex.props(styles.status)}>{t('loading')}</p>;
  }
  if (load.status === 'error') {
    return (
      <div {...stylex.props(styles.stateBlock)}>
        <p {...stylex.props(styles.stateText)}>{t('error')}</p>
        <Button
          variant="secondary"
          size="inline"
          label={t('retry')}
          onClick={() => setReloadKey((key) => key + 1)}
        />
      </div>
    );
  }
  if (load.services.length === 0) {
    return (
      <div {...stylex.props(styles.stateBlock)}>
        <p {...stylex.props(styles.stateTitle)}>{t('empty.title')}</p>
        <p {...stylex.props(styles.stateText)}>{t('empty.subtitle')}</p>
      </div>
    );
  }

  const hasPacks = packs.length > 0 || packsOnSale.length > 0;
  const shows = (value: TypeFilter) => filter === 'ALL' || filter === value;
  const ofType = (type: ServiceType) =>
    shows(type) ? load.services.filter((service) => service.type === type) : [];
  const single = ofType('PERSONAL_TRAINING');
  const other = ofType('CUSTOM');

  return (
    <div {...stylex.props(styles.root)}>
      <ul aria-label={t('filters.label')} {...stylex.props(styles.filters)}>
        {TYPE_FILTERS.filter((value) => value !== 'PACKS' || hasPacks).map((value) => (
          <li key={value}>
            <button
              type="button"
              aria-pressed={filter === value}
              onClick={() => setFilter(value)}
              {...stylex.props(styles.chip, filter === value && styles.chipActive)}
            >
              {t(`filters.${value}`)}
            </button>
          </li>
        ))}
      </ul>

      {shows('PACKS') && packs.length > 0 ? (
        <Section title={t('sections.myPacks')}>
          <ServicePacks packs={packs} timeZone={timeZone} linkToService />
        </Section>
      ) : null}
      {shows('PACKS') && packsOnSale.length > 0 ? (
        <Section title={t('sections.packsOnSale')}>
          <ServicePacks packs={[]} catalogue={packsOnSale} timeZone={timeZone} linkToService />
        </Section>
      ) : null}
      {single.length > 0 ? (
        <Section title={t('sections.single')}>
          <ServiceGrid services={single} locale={locale} />
        </Section>
      ) : null}
      {other.length > 0 ? (
        <Section title={t('filters.CUSTOM')}>
          <ServiceGrid services={other} locale={locale} />
        </Section>
      ) : null}
      {filter !== 'PACKS' && single.length === 0 && other.length === 0 ? (
        <p {...stylex.props(styles.status)}>{t('filters.noMatch')}</p>
      ) : null}
    </div>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section {...stylex.props(styles.section)}>
      <h2 {...stylex.props(styles.sectionTitle)}>{title}</h2>
      {children}
    </section>
  );
}

function ServiceGrid({ services, locale }: { services: ServiceCardModel[]; locale: string }) {
  return (
    <ul {...stylex.props(styles.grid)}>
      {services.map((service) => (
        <li key={service.id}>
          <ServiceCard service={service} locale={locale} />
        </li>
      ))}
    </ul>
  );
}
