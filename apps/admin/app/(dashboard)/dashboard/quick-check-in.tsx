'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import * as stylex from '@stylexjs/stylex';
import { Banner, Card } from '@fit/ui-kit';
import { createDateTimeFormat } from '@fit/i18n';
import { useGymTimeZone } from '@/components/gym-timezone';
import {
  checkInMemberAction,
  type CheckInCandidate,
  type CheckInOutcome,
} from './reception-actions';
import { MemberSearch } from './member-search';
import { CardTitle } from '../card-title';

const styles = stylex.create({
  card: {
    display: 'flex',
    flexDirection: 'column',
    gap: '1rem',
    padding: '1.25rem',
  },
});

/**
 * The front desk's check-in: find the member as you type (name, email or phone)
 * and check them in at this branch in one press. The result says straight away
 * whether their membership lets them in, and the page's figures refresh.
 */
export function QuickCheckIn({ locationId }: { locationId: string | null }) {
  const t = useTranslations('admin.dashboard.reception');
  const locale = useLocale();
  const timeZone = useGymTimeZone();
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<CheckInOutcome | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  // Counts the members checked in; each one clears the search.
  const [round, setRound] = useState(0);
  const [, startTransition] = useTransition();

  function checkIn(member: CheckInCandidate): void {
    setBusyId(member.id);
    setError(null);
    startTransition(async () => {
      const result = await checkInMemberAction(member.id, locationId);
      setBusyId(null);
      if (result.ok) {
        setOutcome(result.data);
        setRound((n) => n + 1);
        router.refresh();
      } else {
        setError(result.error);
      }
    });
  }

  return (
    <Card padding="none" xstyle={styles.card}>
      <CardTitle icon="qr">{t('checkIn.title')}</CardTitle>
      <MemberSearch
        key={round}
        placeholder={t('checkIn.placeholder')}
        hint={t('checkIn.hint')}
        action={t('checkIn.action')}
        busyId={busyId}
        onPick={checkIn}
        onType={() => setOutcome(null)}
      >
        {outcome ? (
          <Banner tone={outcome.status === 'ACTIVE' ? 'success' : 'error'}>
            {outcome.status === 'ACTIVE'
              ? t('checkIn.done', {
                  name: outcome.name,
                  plan: outcome.planName ?? t('checkIn.noPlan'),
                })
              : t(`checkIn.warn.${outcome.status}`, {
                  name: outcome.name,
                  date: outcome.startsAt
                    ? createDateTimeFormat(locale, { dateStyle: 'medium', timeZone }).format(
                        new Date(outcome.startsAt),
                      )
                    : '',
                })}
          </Banner>
        ) : null}
        {error ? <Banner tone="error">{error}</Banner> : null}
      </MemberSearch>
    </Card>
  );
}
