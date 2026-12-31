'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import * as stylex from '@stylexjs/stylex';
import { Banner, Button, Dialog, Field } from '@fit/ui-kit';
import { createDateTimeFormat } from '@fit/i18n';
import { useToast } from '@/components/ui';
import { useGymTimeZone } from '@/components/gym-timezone';
import { zonedIsoDate } from '../../classes/schedule/week';
import { cancelMemberSubscriptionAction } from '../actions';

const DAY_MS = 86_400_000;
const LIVE = ['TRIAL', 'ACTIVE', 'PAST_DUE', 'FROZEN'];

const styles = stylex.create({
  body: { display: 'flex', flexDirection: 'column', gap: '1rem' },
  list: {
    display: 'flex',
    flexDirection: 'column',
    gap: '0.375rem',
    margin: 0,
    paddingInlineStart: '1.125rem',
    listStyleType: 'disc',
    fontSize: '0.875rem',
    color: 'var(--color-text-secondary)',
  },
  strong: { margin: 0, fontWeight: 600, color: 'var(--color-text-primary)' },
});

/** What cancelling needs to know of a membership, from the list row or the plan card. */
export interface CancellableMembership {
  id: string;
  name: string;
  status: string;
  /** ISO instant it ends. */
  end: string;
  upcoming: boolean;
  periodEnded: boolean;
}

/** Whether there is anything left to cancel: it is running, paused, or still to begin. */
export function isCancellable(sub: CancellableMembership): boolean {
  return LIVE.includes(sub.status) && !sub.periodEnded;
}

/**
 * Cancels one membership for good. Two steps in one dialog: the day it stops working,
 * then what is about to happen in full, since a cancellation cannot be taken back.
 */
export function CancelMembership({
  memberId,
  membership,
  next,
}: {
  memberId: string;
  membership: CancellableMembership;
  /** The membership already bought to come after this one, which keeps its own start. */
  next?: { name: string; start: string } | null;
}) {
  const t = useTranslations('admin.members');
  const locale = useLocale();
  const timeZone = useGymTimeZone();
  const { toast } = useToast();
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [open, setOpen] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [day, setDay] = useState('');
  const [reason, setReason] = useState('');

  const now = new Date();
  const today = zonedIsoDate(now, timeZone);
  const end = new Date(membership.end);
  // The last day on which there is still something to cut short.
  const lastDay = zonedIsoDate(new Date(end.getTime() - 1), timeZone);
  // Paused, or not begun yet: there is no running time to end on a later day.
  const todayOnly = membership.upcoming || membership.status === 'FROZEN' || lastDay <= today;
  const valid = day === today || (!todayOnly && day > today && day <= lastDay);
  const immediate = day === today;

  const show = (date: Date, zone: string) =>
    createDateTimeFormat(locale, {
      timeZone: zone,
      year: 'numeric',
      month: 'long',
      day: 'numeric',
    }).format(date);
  const showDay = (value: string) => show(new Date(`${value}T00:00:00.000Z`), 'UTC');
  const dayBefore = (value: string) =>
    new Date(new Date(`${value}T00:00:00.000Z`).getTime() - DAY_MS).toISOString().slice(0, 10);

  function close(): void {
    if (!pending) setOpen(false);
  }

  function submit(): void {
    startTransition(async () => {
      const result = await cancelMemberSubscriptionAction(memberId, membership.id, {
        date: day,
        reason,
      });
      if (result.ok) {
        setOpen(false);
        toast(immediate ? t('cancel.done') : t('cancel.scheduled', { date: showDay(day) }), {
          tone: 'success',
          icon: 'check',
        });
        router.refresh();
      } else {
        setConfirming(false);
        toast(result.error, { tone: 'danger', icon: 'info' });
      }
    });
  }

  const effect = membership.upcoming
    ? t('cancel.effectUpcoming')
    : immediate
      ? t('cancel.effectToday')
      : valid
        ? t('cancel.effectLater', { last: showDay(dayBefore(day)), date: showDay(day) })
        : null;

  return (
    <>
      <Button
        variant="destructive"
        size="inline"
        onClick={() => {
          setDay(today);
          setReason('');
          setConfirming(false);
          setOpen(true);
        }}
        label={t('cancel.open')}
      />
      <Dialog
        open={open}
        onClose={close}
        title={t(confirming ? 'cancel.confirmTitle' : 'cancel.title')}
        description={t('cancel.which', { name: membership.name, date: show(end, timeZone) })}
        actions={
          confirming ? (
            <>
              <Button
                variant="ghost"
                size="block"
                onClick={() => setConfirming(false)}
                disabled={pending}
                label={t('cancel.back')}
              />
              <Button
                variant="destructive"
                size="block"
                onClick={submit}
                loading={pending}
                label={t('cancel.confirm')}
              />
            </>
          ) : (
            <>
              <Button variant="ghost" size="block" onClick={close} label={t('cancel.keep')} />
              <Button
                variant="primary"
                size="block"
                onClick={() => setConfirming(true)}
                disabled={!valid}
                label={t('cancel.continue')}
              />
            </>
          )
        }
      >
        {confirming ? (
          <div {...stylex.props(styles.body)}>
            <Banner tone="error">{t('cancel.irreversible')}</Banner>
            <p {...stylex.props(styles.strong)}>{effect}</p>
            <ul {...stylex.props(styles.list)}>
              <li>{t('cancel.keepsRecords')}</li>
              <li>{t('cancel.noRefund')}</li>
              <li>{t('cancel.bookings')}</li>
              {next ? (
                <li>
                  {t('cancel.next', {
                    name: next.name,
                    date: show(new Date(next.start), timeZone),
                  })}
                </li>
              ) : null}
            </ul>
          </div>
        ) : (
          <div {...stylex.props(styles.body)}>
            {todayOnly ? null : (
              <Field
                label={t('cancel.date')}
                hint={t('cancel.dateHint')}
                type="date"
                required
                min={today}
                max={lastDay}
                value={day}
                onChange={(event) => setDay(event.target.value)}
              />
            )}
            <Field
              label={t('detail.extendReason')}
              maxLength={300}
              value={reason}
              onChange={(event) => setReason(event.target.value)}
            />
            {effect ? <p {...stylex.props(styles.strong)}>{effect}</p> : null}
          </div>
        )}
      </Dialog>
    </>
  );
}
