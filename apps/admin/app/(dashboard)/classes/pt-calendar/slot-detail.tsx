'use client';

import { useState, useTransition } from 'react';
import { useTranslations } from 'next-intl';
import * as stylex from '@stylexjs/stylex';
import { Dialog } from '@astryxdesign/core/Dialog';
import { DialogHeader } from '@/components/ui/dialog-header';
import { Layout, LayoutContent } from '@astryxdesign/core/Layout';
import { serviceLabel, type AdminServiceSession, type ServiceSessionStatus } from '@fit/types';
import { Badge, Button, Card, type BadgeTone } from '@fit/ui-kit';
import { createDateTimeFormat, createNumberFormat } from '@fit/i18n';
import { Icon } from '@/components/ui';
import type { useSlideDrawer } from '@/hooks/use-slide-drawer';
import { zonedClock, zonedIsoDate } from '../schedule/week';
import {
  bookServiceSessionForMemberAction,
  setServiceSessionStatusAction,
} from './pt-session-actions';
import { SlotBookMember } from './slot-book-member';
import { MarkPaidButton } from '../../payments/invoices/mark-paid-button';

const STATUS_TONE: Record<ServiceSessionStatus, BadgeTone> = {
  OPEN: 'neutral',
  BOOKED: 'positive',
  COMPLETED: 'positive',
  NO_SHOW: 'pending',
  CANCELLED: 'danger',
};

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
  drawerHead: { paddingBlock: '0.5rem' },
  drawerContent: { padding: '1.5rem', display: 'flex', flexDirection: 'column', gap: '1.25rem' },
  cover: {
    width: '100%',
    aspectRatio: '16 / 9',
    objectFit: 'cover',
    borderRadius: 'var(--radius-element)',
  },
  row: { display: 'flex', flexDirection: 'column', gap: '0.25rem' },
  label: {
    fontSize: '0.6875rem',
    fontWeight: 600,
    textTransform: 'uppercase',
    letterSpacing: '0.08em',
    color: 'var(--color-text-secondary)',
  },
  hint: { margin: 0, fontSize: '0.8125rem', color: 'var(--color-text-secondary)' },
  value: { fontSize: '0.9375rem', color: 'var(--color-text-primary)' },
  actions: { display: 'flex', flexWrap: 'wrap', gap: '0.75rem', marginTop: '0.5rem' },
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
  errorIcon: { width: '1.25rem', height: '1.25rem', flexShrink: 0, color: 'var(--color-error)' },
  errorText: { margin: 0, fontSize: '0.875rem', color: 'var(--color-error)' },
});

/** Fixed 24-hour clock matching the calendar grid's gym-local row labels. */
const clock = (iso: string, timeZone: string) => zonedClock(new Date(iso), timeZone);

/** The slot's detail drawer: service, staff, when, member, invoice; cancel / complete. */
export function SlotDetail({
  drawer,
  slot,
  locale,
  timeZone,
  canWrite,
  own = false,
  canMarkPaid,
  onChanged,
}: {
  drawer: ReturnType<typeof useSlideDrawer>;
  slot: AdminServiceSession | null;
  locale: string;
  timeZone: string;
  canWrite: boolean;
  /** The slot is the signed-in coach's own: their clients are offered first. */
  own?: boolean;
  /** `BillingManage` - say the session's invoice was paid. */
  canMarkPaid: boolean;
  onChanged: () => void;
}) {
  const t = useTranslations('admin.services.sessions');
  const tCommon = useTranslations('admin.common');
  const tServices = useTranslations('admin.services.list');
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [bookingMemberId, setBookingMemberId] = useState<string | null>(null);
  // The slot whose "Add member" search is open; keyed by id so it closes on another slot.
  const [addingFor, setAddingFor] = useState<string | null>(null);
  if (!slot) return null;
  // Staff may book a member onto a slot that is still open and has not started.
  const started = new Date(slot.startsAt).getTime() <= Date.now();
  const canBook = canWrite && slot.status === 'OPEN' && !started;

  // The calendar day on the gym's clock, formatted as a UTC-midnight token (the
  // formatter reads UTC fields).
  const when = createDateTimeFormat(locale, {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
  }).format(new Date(`${zonedIsoDate(new Date(slot.startsAt), timeZone)}T00:00:00.000Z`));
  const money = (minor: number, currency: string) =>
    createNumberFormat(locale, { style: 'currency', currency }).format(minor / 100);

  function run(action: Parameters<typeof setServiceSessionStatusAction>[1]): void {
    if (!slot) return;
    setError(null);
    const id = slot.id;
    startTransition(async () => {
      const result = await setServiceSessionStatusAction(id, action);
      if (result.ok) {
        onChanged();
        drawer.requestClose();
      } else {
        setError(result.error ?? t('unexpected'));
        // Someone else may have marked or booked it first: show what it is now.
        onChanged();
      }
    });
  }

  function book(memberId: string): void {
    if (!slot) return;
    setError(null);
    setBookingMemberId(memberId);
    const id = slot.id;
    startTransition(async () => {
      const result = await bookServiceSessionForMemberAction(id, memberId);
      setBookingMemberId(null);
      if (result.ok) {
        onChanged();
        drawer.requestClose();
      } else {
        setError(result.error ?? t('unexpected'));
        // Someone else may have marked or booked it first: show what it is now.
        onChanged();
      }
    });
  }

  return (
    <Dialog
      isOpen={drawer.isOpen}
      onOpenChange={drawer.handleOpenChange}
      purpose="info"
      aria-label={t('slot')}
      width="30rem"
      maxHeight="100dvh"
      position={{ top: '0.75rem', right: '0.75rem', bottom: '0.75rem' }}
      padding={6}
      xstyle={[styles.drawer, drawer.motion]}
    >
      <Layout
        height="fill"
        header={
          <DialogHeader
            title={t('slot')}
            hasDivider={false}
            onOpenChange={drawer.handleOpenChange}
            xstyle={styles.drawerHead}
          />
        }
        content={
          <LayoutContent padding={0} isScrollable xstyle={styles.drawerContent}>
            {slot.serviceCoverUrl ? (
              <img src={slot.serviceCoverUrl} alt="" {...stylex.props(styles.cover)} />
            ) : null}
            <div {...stylex.props(styles.row)}>
              <span {...stylex.props(styles.label)}>{t('service')}</span>
              <span {...stylex.props(styles.value)}>
                {slot.serviceType === 'PERSONAL_TRAINING'
                  ? tServices('ptTitle', { staff: slot.staffName })
                  : serviceLabel(slot.serviceName, slot.staffName)}
              </span>
            </div>
            <div {...stylex.props(styles.row)}>
              <span {...stylex.props(styles.label)}>{t('kind')}</span>
              <span {...stylex.props(styles.value)}>
                {t(slot.packOnly ? 'kindPack' : 'kindSingle')}
              </span>
              {slot.status === 'OPEN' ? (
                <span {...stylex.props(styles.hint)}>
                  {t(slot.packOnly ? 'kindPackHint' : 'kindSingleHint')}
                </span>
              ) : null}
            </div>
            <div {...stylex.props(styles.row)}>
              <span {...stylex.props(styles.label)}>{t('when')}</span>
              <span {...stylex.props(styles.value)}>
                {when} · {clock(slot.startsAt, timeZone)}-{clock(slot.endsAt, timeZone)} ·{' '}
                {t('durationHint', { count: slot.durationMinutes })}
              </span>
            </div>
            <div {...stylex.props(styles.row)}>
              <span {...stylex.props(styles.label)}>{tCommon('locationLabel')}</span>
              {/*
                Where this slot runs, frozen at creation like its staff member — so
                reassigning the service later never moves a slot a member has
                already booked. A dash, not a blank, for an unattributed one: the
                staff member was rostered at several branches (or none) when the
                slot was opened, and nothing may pick one for them after the fact.
              */}
              <span {...stylex.props(styles.value)}>{slot.locationName ?? '-'}</span>
            </div>
            <div {...stylex.props(styles.row)}>
              <span {...stylex.props(styles.label)}>{t('status')}</span>
              <span>
                <Badge tone={STATUS_TONE[slot.status]} label={t(`statusLabel.${slot.status}`)} />
              </span>
            </div>
            <div {...stylex.props(styles.row)}>
              <span {...stylex.props(styles.label)}>{t('member')}</span>
              <span {...stylex.props(styles.value)}>{slot.memberName ?? t('nobodyYet')}</span>
            </div>
            {slot.pack ? (
              <div {...stylex.props(styles.row)}>
                <span {...stylex.props(styles.label)}>{t('paidWith')}</span>
                <span {...stylex.props(styles.value)}>
                  {slot.pack.name ?? t('pack')} ·{' '}
                  {t('packLeft', {
                    remaining: slot.pack.remainingCredits,
                    total: slot.pack.totalCredits,
                  })}
                </span>
                <span {...stylex.props(styles.hint)}>
                  {slot.pack.expiresAt
                    ? t('packExpires', {
                        date: createDateTimeFormat(locale, {
                          day: 'numeric',
                          month: 'long',
                          year: 'numeric',
                          timeZone,
                        }).format(new Date(slot.pack.expiresAt)),
                      })
                    : t('packNoExpiry')}
                </span>
              </div>
            ) : null}
            {slot.invoice ? (
              <div {...stylex.props(styles.row)}>
                <span {...stylex.props(styles.label)}>{t('invoice')}</span>
                <span {...stylex.props(styles.value)}>
                  {slot.invoice.number} · {money(slot.invoice.amount, slot.invoice.currency)} ·{' '}
                  {t(`invoiceStatus.${slot.invoice.status}`)}
                </span>
                {canMarkPaid &&
                (slot.invoice.status === 'PENDING' || slot.invoice.status === 'FAILED') ? (
                  <div>
                    <MarkPaidButton invoice={slot.invoice} />
                  </div>
                ) : null}
              </div>
            ) : null}
            {slot.confirmedAt ? (
              <div {...stylex.props(styles.row)}>
                <span {...stylex.props(styles.label)}>{t('confirmedBy')}</span>
                <span {...stylex.props(styles.value)}>
                  {slot.confirmedByName ? `${slot.confirmedByName} · ` : ''}
                  {createDateTimeFormat(locale, {
                    day: 'numeric',
                    month: 'short',
                    timeZone,
                  }).format(new Date(slot.confirmedAt))}
                  , {clock(slot.confirmedAt, timeZone)}
                </span>
              </div>
            ) : null}
            {slot.notes ? (
              <div {...stylex.props(styles.row)}>
                <span {...stylex.props(styles.label)}>{t('notes')}</span>
                <span {...stylex.props(styles.value)}>{slot.notes}</span>
              </div>
            ) : null}

            {canBook && addingFor === slot.id ? (
              <SlotBookMember
                slot={slot}
                own={own}
                onBook={book}
                bookingMemberId={bookingMemberId}
                busy={pending}
              />
            ) : null}

            {canWrite && slot.status === 'BOOKED' ? (
              <p {...stylex.props(styles.hint)}>
                {slot.pack ? t('confirmHintPack') : t('confirmHint')}
                {started ? null : ` ${t('confirmLater')}`}
              </p>
            ) : null}

            {error ? (
              <Card padding="none" xstyle={styles.errorCard}>
                <Icon name="info" {...stylex.props(styles.errorIcon)} />
                <p role="alert" {...stylex.props(styles.errorText)}>
                  {error}
                </p>
              </Card>
            ) : null}

            {canWrite && (slot.status === 'OPEN' || slot.status === 'BOOKED') ? (
              <div {...stylex.props(styles.actions)}>
                {slot.status === 'BOOKED' && started ? (
                  <Button
                    variant="primary"
                    size="card"
                    onClick={() => run('complete')}
                    disabled={pending}
                    label={t('markComplete')}
                  />
                ) : null}
                {slot.status === 'BOOKED' && started ? (
                  <Button
                    variant="secondary"
                    size="card"
                    onClick={() => run('no-show')}
                    disabled={pending}
                    label={t('markNoShow')}
                  />
                ) : null}
                {canBook && addingFor !== slot.id ? (
                  <Button
                    variant="primary"
                    size="card"
                    onClick={() => setAddingFor(slot.id)}
                    disabled={pending}
                    label={t('book.add')}
                  />
                ) : null}
                <Button
                  variant="secondary"
                  size="card"
                  onClick={() => run('cancel')}
                  disabled={pending}
                  label={t('cancelSlot')}
                />
              </div>
            ) : null}
            {canWrite && (slot.status === 'COMPLETED' || slot.status === 'NO_SHOW') ? (
              <div {...stylex.props(styles.actions)}>
                <Button
                  variant="secondary"
                  size="card"
                  onClick={() => run('reopen')}
                  disabled={pending}
                  label={t('undoVisit')}
                />
              </div>
            ) : null}
          </LayoutContent>
        }
      />
    </Dialog>
  );
}
