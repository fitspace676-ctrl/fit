'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import * as stylex from '@stylexjs/stylex';
import type { AdminPackagePlanRow } from '@fit/types';
import { Badge, Button, Card } from '@fit/ui-kit';
import { formatPrice } from '../shop/format-price';
import { setServicePackActiveAction } from './actions';
import { ServicePackDrawer, type PackServiceOption } from './service-pack-drawer';

const styles = stylex.create({
  section: { display: 'flex', flexDirection: 'column', gap: '0.75rem' },
  head: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'flex-end',
    justifyContent: 'space-between',
    gap: '1rem',
  },
  headText: { display: 'flex', flexDirection: 'column', gap: '0.25rem' },
  heading: {
    margin: 0,
    fontFamily: 'var(--font-family-heading)',
    fontSize: '1.25rem',
    fontWeight: 800,
    color: 'var(--color-text-primary)',
  },
  hint: {
    margin: 0,
    maxWidth: '42rem',
    fontSize: '0.875rem',
    color: 'var(--color-text-secondary)',
  },
  list: {
    display: 'flex',
    flexDirection: 'column',
    gap: '0.75rem',
    margin: 0,
    padding: 0,
    listStyle: 'none',
  },
  row: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: '1rem',
    padding: '1rem 1.25rem',
  },
  text: { display: 'flex', flexDirection: 'column', gap: '0.25rem', minWidth: 0 },
  title: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: '0.5rem',
    fontWeight: 700,
    color: 'var(--color-text-primary)',
  },
  sub: { fontSize: '0.8125rem', color: 'var(--color-text-secondary)' },
  meta: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '0.5rem' },
  price: {
    marginInlineEnd: '0.5rem',
    fontFamily: 'var(--font-family-code)',
    fontWeight: 700,
    color: 'var(--color-text-primary)',
  },
  empty: {
    margin: 0,
    paddingBlock: '2rem',
    textAlign: 'center',
    fontSize: '0.875rem',
    color: 'var(--color-text-secondary)',
  },
  error: { margin: 0, fontSize: '0.8125rem', color: 'var(--color-error)' },
});

/** The Services page's "Packs" section: several sessions with one service, sold at once. */
export function ServicePacks({
  packs,
  services,
  canWrite,
}: {
  packs: AdminPackagePlanRow[];
  services: PackServiceOption[];
  canWrite: boolean;
}) {
  const t = useTranslations('admin.services.packs');
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  function toggle(pack: AdminPackagePlanRow): void {
    setError(null);
    startTransition(async () => {
      const result = await setServicePackActiveAction(pack.id, pack.status !== 'ACTIVE');
      if (result.ok) router.refresh();
      else setError(result.error);
    });
  }

  return (
    <section aria-labelledby="service-packs-title" {...stylex.props(styles.section)}>
      <div {...stylex.props(styles.head)}>
        <div {...stylex.props(styles.headText)}>
          <h2 id="service-packs-title" {...stylex.props(styles.heading)}>
            {t('title')}
          </h2>
          <p {...stylex.props(styles.hint)}>{t('subtitle')}</p>
        </div>
        {canWrite ? <ServicePackDrawer services={services} /> : null}
      </div>

      {error ? (
        <p role="alert" {...stylex.props(styles.error)}>
          {error}
        </p>
      ) : null}

      {packs.length === 0 ? (
        <Card padding="none">
          <p {...stylex.props(styles.empty)}>{t('empty')}</p>
        </Card>
      ) : (
        <ul {...stylex.props(styles.list)}>
          {packs.map((pack) => (
            <li key={pack.id}>
              <Card padding="none" xstyle={styles.row}>
                <div {...stylex.props(styles.text)}>
                  <span {...stylex.props(styles.title)}>
                    {pack.name}
                    {pack.status === 'INACTIVE' ? (
                      <Badge tone="neutral" label={t('inactive')} />
                    ) : null}
                  </span>
                  <span {...stylex.props(styles.sub)}>
                    {[
                      services.find((service) => service.id === pack.serviceId)?.label ??
                        pack.serviceName,
                      t('sessions', { count: pack.sessionCount ?? 0 }),
                      pack.creditValidityDays === null
                        ? t('noExpiry')
                        : t('days', { count: pack.creditValidityDays }),
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </span>
                </div>
                <div {...stylex.props(styles.meta)}>
                  <span {...stylex.props(styles.price)}>
                    {formatPrice(pack.priceAmount, pack.currency)}
                  </span>
                  {canWrite ? (
                    <>
                      <ServicePackDrawer pack={pack} services={services} />
                      <Button
                        variant="secondary"
                        size="inline"
                        disabled={pending}
                        label={pack.status === 'ACTIVE' ? t('deactivate') : t('reactivate')}
                        onClick={() => toggle(pack)}
                      />
                    </>
                  ) : null}
                </div>
              </Card>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
