import { useLocalSearchParams } from 'expo-router';
import { Button, Text, useToast } from '@fit/ui-mobile';
import { useI18n } from '../../../../providers/I18nProvider';
import { useCoachClass, useCoachIdentity } from '../../../../hooks/queries/useCoach';
import { useMarkAttendance } from '../../../../hooks/mutations/useCoachMutations';
import { useIsOnline } from '../../../../components/auth/use-online';
import { useBookingClock } from '../../../../hooks/useBookingClock';
import { Block, SchedulePage } from '../../../../components/coach/schedule/ui';
import { canMarkAttendance, scheduleErrorKey } from '../../../../components/coach/schedule/model';
import { formatDayHeading, formatTimeRange } from '../../../../components/services/date-format';

export default function CoachClass() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { t, locale } = useI18n();
  const identity = useCoachIdentity();
  const query = useCoachClass(id ?? null);
  const mutation = useMarkAttendance();
  const toast = useToast();
  const now = useBookingClock();
  const online = useIsOnline();
  const instance = query.data;
  const own = !!identity.data?.trainerId && instance?.trainerId === identity.data.trainerId;
  const allowed = instance
    ? canMarkAttendance(instance, identity.data?.trainerId ?? null, now)
    : false;
  const mark = (bookingId: string, status: 'ATTENDED' | 'NO_SHOW') => {
    if (!allowed || mutation.isPending || !online) return;
    mutation.mutate(
      { id, entries: [{ bookingId, status }] },
      {
        onSuccess: () => {
          toast.success(t('coach.class.attendance.saved'));
          void query.refetch();
        },
        onError: (error) => {
          toast.error(t(scheduleErrorKey(error)));
          void query.refetch();
        },
      },
    );
  };
  return (
    <SchedulePage title={instance?.title ?? t('coach.class.title')} queries={[identity, query]}>
      {instance ? (
        <>
          <Text>
            {formatDayHeading(locale, instance.startsAt)} ·{' '}
            {formatTimeRange(locale, instance.startsAt, instance.endsAt)}
          </Text>
          <Text>
            {t('coach.class.facts.coach')}: {instance.trainerName ?? t('coach.class.facts.noCoach')}
          </Text>
          <Text>{[instance.locationName, instance.room].filter(Boolean).join(' · ')}</Text>
          <Text>
            {t('coach.class.facts.seats')}:{' '}
            {t('coach.schedule.seats', {
              booked: instance.bookedCount,
              capacity: instance.capacity,
            })}
          </Text>
          {instance.status === 'CANCELED' ? (
            <Text>{t('coach.class.cancelled')}</Text>
          ) : !own ? (
            <Text>{t('coach.class.attendance.notYours')}</Text>
          ) : !allowed ? (
            <Text>{t('coach.class.attendance.afterStart')}</Text>
          ) : null}
          {mutation.isPending ? (
            <Text accessibilityRole="progressbar">{t('coach.schedule.saving')}</Text>
          ) : null}
          <Text accessibilityRole="header">{t('coach.class.roster.title')}</Text>
          {instance.roster.length === 0 ? <Text>{t('coach.class.roster.empty')}</Text> : null}
          {instance.roster.map((entry) => (
            <Block key={entry.bookingId}>
              <Text>{entry.memberName ?? entry.memberEmail}</Text>
              <Text>{t(`coach.class.roster.status.${entry.status}`)}</Text>
              {entry.status === 'WAITLIST' ? (
                <Text>
                  {t('coach.class.roster.position', { position: entry.waitlistPosition ?? 0 })}
                </Text>
              ) : (
                <>
                  <Button
                    label={t('coach.class.roster.markAttended', {
                      name: entry.memberName ?? entry.memberEmail,
                    })}
                    disabled={!allowed || mutation.isPending || !online}
                    onPress={() => mark(entry.bookingId, 'ATTENDED')}
                  />
                  <Button
                    label={t('coach.class.roster.markNoShow', {
                      name: entry.memberName ?? entry.memberEmail,
                    })}
                    disabled={!allowed || mutation.isPending || !online}
                    onPress={() => mark(entry.bookingId, 'NO_SHOW')}
                  />
                </>
              )}
            </Block>
          ))}
        </>
      ) : (
        <Text>{t('coach.class.missingBody')}</Text>
      )}
    </SchedulePage>
  );
}
