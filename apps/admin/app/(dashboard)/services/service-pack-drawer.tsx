'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import * as stylex from '@stylexjs/stylex';
import { Dialog, DialogHeader } from '@astryxdesign/core/Dialog';
import { Layout, LayoutContent } from '@astryxdesign/core/Layout';
import type { AdminPackagePlanRow } from '@fit/types';
import { Button } from '@fit/ui-kit';
import { Icon } from '@/components/ui';
import { useSlideDrawer } from '@/hooks/use-slide-drawer';
import { formatPrice } from '../shop/format-price';
import { saveServicePackAction } from './actions';

const styles = stylex.create({
  drawer: {
    height: 'calc(100dvh - 1.5rem)',
    borderRadius: 'var(--radius-container)',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'var(--color-border-emphasized)',
    backgroundColor: 'var(--color-background-body)',
    boxShadow: 'var(--shadow-high)',
  },
  header: { paddingBlock: '0.5rem' },
  content: { padding: '1.5rem' },
  icon: { width: '1rem', height: '1rem' },
  form: { display: 'flex', flexDirection: 'column', gap: '1.25rem' },
  field: { display: 'flex', flexDirection: 'column', gap: '0.375rem' },
  label: { fontSize: '0.8125rem', fontWeight: 600, color: 'var(--color-text-primary)' },
  hint: { margin: 0, fontSize: '0.75rem', color: 'var(--color-text-secondary)' },
  input: {
    height: '2.75rem',
    paddingInline: '0.875rem',
    borderRadius: 'var(--radius-element)',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'var(--color-border)',
    backgroundColor: 'var(--color-background-surface)',
    color: 'var(--color-text-primary)',
    fontSize: '0.9375rem',
  },
  row: { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.75rem' },
  error: { margin: 0, fontSize: '0.8125rem', color: 'var(--color-error)' },
  actions: { display: 'flex', justifyContent: 'flex-end', gap: '0.75rem', paddingTop: '0.5rem' },
});

/** A service a pack can pay for, as the form's picker needs it. */
export interface PackServiceOption {
  id: string;
  label: string;
  priceMinor: number;
  currency: string;
}

/** `"300"` or `"300,50"` to minor units; blank or malformed is null. */
function toMinor(value: string): number | null {
  const trimmed = value.trim().replace(',', '.');
  if (trimmed === '') return null;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) && parsed >= 0 ? Math.round(parsed * 100) : null;
}

/** The usual pack lengths; anything else is typed in as a number of days. */
const VALIDITY_PRESETS = [30, 60, 90, 180, 365];
const CUSTOM_VALIDITY = 'custom';

/** The New / Edit drawer for a pack of sessions with one service. */
export function ServicePackDrawer({
  pack,
  services,
}: {
  /** The pack being edited, or absent to make a new one. */
  pack?: AdminPackagePlanRow;
  services: PackServiceOption[];
}) {
  const t = useTranslations('admin.services.packs');
  const drawer = useSlideDrawer();
  const title = pack ? t('edit') : t('new');

  return (
    <>
      <Button
        variant="secondary"
        size={pack ? 'inline' : 'page'}
        label={pack ? t('editShort') : t('new')}
        icon={pack ? undefined : <Icon name="plus" sw={2} {...stylex.props(styles.icon)} />}
        onClick={drawer.open}
      />
      <Dialog
        isOpen={drawer.isOpen}
        onOpenChange={drawer.handleOpenChange}
        purpose="info"
        aria-label={title}
        width="36rem"
        maxHeight="100dvh"
        position={{ top: '0.75rem', right: '0.75rem', bottom: '0.75rem' }}
        padding={6}
        xstyle={[styles.drawer, drawer.motion]}
      >
        <Layout
          height="fill"
          header={
            <DialogHeader
              title={title}
              hasDivider={false}
              onOpenChange={drawer.handleOpenChange}
              xstyle={styles.header}
            />
          }
          content={
            <LayoutContent padding={0} isScrollable xstyle={styles.content}>
              <ServicePackForm
                key={drawer.contentKey}
                pack={pack}
                services={services}
                onDone={drawer.requestClose}
              />
            </LayoutContent>
          }
        />
      </Dialog>
    </>
  );
}

export function ServicePackForm({
  pack,
  services,
  onDone,
}: {
  pack?: AdminPackagePlanRow;
  services: PackServiceOption[];
  onDone: () => void;
}) {
  const t = useTranslations('admin.services.packs');
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [name, setName] = useState(pack?.name ?? '');
  const [serviceId, setServiceId] = useState(pack?.serviceId ?? '');
  const [count, setCount] = useState(String(pack?.sessionCount ?? 10));
  const [price, setPrice] = useState(pack ? String(pack.priceAmount / 100) : '');
  // Nothing is chosen for a new pack, or for an old one sold without an end date:
  // staff must say how long it lasts, so no pack stays usable forever by accident.
  const savedDays = pack?.creditValidityDays ?? null;
  const [validity, setValidity] = useState(
    savedDays === null
      ? ''
      : VALIDITY_PRESETS.includes(savedDays)
        ? String(savedDays)
        : CUSTOM_VALIDITY,
  );
  const [customDays, setCustomDays] = useState(savedDays === null ? '' : String(savedDays));
  const days = Number(validity === CUSTOM_VALIDITY ? customDays : validity);
  const [error, setError] = useState<string | null>(null);

  // An archived service drops out of the options; the pack still names it.
  const options =
    pack?.serviceId && !services.some((service) => service.id === pack.serviceId)
      ? [{ id: pack.serviceId, label: pack.serviceName ?? pack.serviceId }, ...services]
      : services;
  const service = services.find((option) => option.id === serviceId);
  const priceMinor = toMinor(price);
  const sessions = Number(count);
  const perSession =
    service && priceMinor !== null && Number.isInteger(sessions) && sessions > 0
      ? t('perSession', {
          pack: formatPrice(Math.round(priceMinor / sessions), service.currency),
          single: formatPrice(service.priceMinor, service.currency),
        })
      : null;

  function onSubmit(event: React.FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    setError(null);
    if (priceMinor === null) {
      setError(t('priceRequired'));
      return;
    }
    if (!Number.isInteger(days) || days < 1) {
      setError(t('validityRequired'));
      return;
    }
    startTransition(async () => {
      const result = await saveServicePackAction(pack?.id ?? null, {
        name,
        serviceId,
        sessionCount: sessions,
        priceAmount: priceMinor,
        creditValidityDays: days,
      });
      if (result.ok) {
        onDone();
        router.refresh();
      } else {
        setError(result.error);
      }
    });
  }

  return (
    <form onSubmit={onSubmit} {...stylex.props(styles.form)}>
      <p {...stylex.props(styles.hint)}>{t('formHint')}</p>

      <div {...stylex.props(styles.field)}>
        <label htmlFor="pack-service" {...stylex.props(styles.label)}>
          {t('service')}
        </label>
        <select
          id="pack-service"
          value={serviceId}
          onChange={(event) => setServiceId(event.target.value)}
          required
          {...stylex.props(styles.input)}
        >
          <option value="">{t('choose')}</option>
          {options.map((option) => (
            <option key={option.id} value={option.id}>
              {option.label}
            </option>
          ))}
        </select>
        {options.length === 0 ? <p {...stylex.props(styles.hint)}>{t('noServices')}</p> : null}
      </div>

      <div {...stylex.props(styles.field)}>
        <label htmlFor="pack-name" {...stylex.props(styles.label)}>
          {t('name')}
        </label>
        <input
          id="pack-name"
          value={name}
          onChange={(event) => setName(event.target.value)}
          placeholder={t('namePlaceholder')}
          required
          maxLength={160}
          {...stylex.props(styles.input)}
        />
      </div>

      <div {...stylex.props(styles.row)}>
        <div {...stylex.props(styles.field)}>
          <label htmlFor="pack-count" {...stylex.props(styles.label)}>
            {t('count')}
          </label>
          <input
            id="pack-count"
            type="number"
            min={1}
            max={500}
            step={1}
            value={count}
            onChange={(event) => setCount(event.target.value)}
            required
            {...stylex.props(styles.input)}
          />
        </div>
        <div {...stylex.props(styles.field)}>
          <label htmlFor="pack-price" {...stylex.props(styles.label)}>
            {t('price')}
          </label>
          <input
            id="pack-price"
            inputMode="decimal"
            value={price}
            onChange={(event) => setPrice(event.target.value)}
            required
            {...stylex.props(styles.input)}
          />
        </div>
      </div>
      {perSession ? <p {...stylex.props(styles.hint)}>{perSession}</p> : null}

      <div {...stylex.props(styles.field)}>
        <label htmlFor="pack-days" {...stylex.props(styles.label)}>
          {t('validity')}
        </label>
        <select
          id="pack-days"
          value={validity}
          onChange={(event) => setValidity(event.target.value)}
          required
          {...stylex.props(styles.input)}
        >
          <option value="">{t('choose')}</option>
          {VALIDITY_PRESETS.map((preset) => (
            <option key={preset} value={preset}>
              {t('days', { count: preset })}
            </option>
          ))}
          <option value={CUSTOM_VALIDITY}>{t('validityCustom')}</option>
        </select>
        {validity === CUSTOM_VALIDITY ? (
          <input
            type="number"
            min={1}
            max={3650}
            step={1}
            value={customDays}
            onChange={(event) => setCustomDays(event.target.value)}
            aria-label={t('validityCustomDays')}
            placeholder={t('validityCustomDays')}
            required
            {...stylex.props(styles.input)}
          />
        ) : null}
        <p {...stylex.props(styles.hint)}>{t('validityHint')}</p>
        {pack ? <p {...stylex.props(styles.hint)}>{t('editHint')}</p> : null}
      </div>

      {error ? (
        <p role="alert" {...stylex.props(styles.error)}>
          {error}
        </p>
      ) : null}

      <div {...stylex.props(styles.actions)}>
        <Button
          type="button"
          variant="secondary"
          size="page"
          label={t('cancel')}
          onClick={onDone}
          disabled={pending}
        />
        <Button
          type="submit"
          variant="primary"
          size="page"
          label={pack ? t('save') : t('create')}
          disabled={pending}
        />
      </div>
    </form>
  );
}
