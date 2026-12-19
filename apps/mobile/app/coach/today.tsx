import { useCallback, useState } from 'react';
import { useFocusEffect, useRouter } from 'expo-router';
import { EmptyState, Surface } from '@fit/ui-mobile';
import { CoachScreen, CoachRow, CoachSection } from '../../components/coach/ui';
import {
  buildAgenda,
  agendaOn,
  agendaMetrics,
  type AgendaItem,
} from '../../components/coach/agenda';
import {
  formatTime,
  formatDayLong,
  localDayKey,
  groupByDay,
} from '../../components/services/date-format';
import {
  useCoachIdentity,
  useCoachClasses,
  useCoachSlots,
  useCoachClients,
} from '../../hooks/queries/useCoach';
import { useMyProfile } from '../../hooks/queries/useAccount';
import { useI18n } from '../../providers/I18nProvider';

export default function CoachToday() {
  const { t, locale } = useI18n();
  const router = useRouter();
  const [now, setNow] = useState(() => new Date());
  useFocusEffect(
    useCallback(() => {
      setNow(new Date());
    }, []),
  );
  const from = new Date(now);
  from.setHours(0, 0, 0, 0);
  const to = new Date(from);
  to.setDate(to.getDate() + 7);
  const identity = useCoachIdentity();
  const profile = useMyProfile();
  const trainerId = identity.data?.trainerId ?? null;
  const staffId = identity.data?.staffId ?? null;
  const linked = trainerId !== null && staffId !== null;
  const window = { from: from.toISOString(), to: to.toISOString() };
  const classes = useCoachClasses({ ...window, trainerId: trainerId ?? undefined }, linked);
  const slots = useCoachSlots({ ...window, staffId: staffId ?? undefined }, linked);
  const clients = useCoachClients(trainerId);
  const queries = [identity, profile, ...(linked ? [classes, slots, clients] : [])];
  const refresh = () => {
    setNow(new Date());
    queries.forEach((query) => {
      void query.refetch();
    });
  };
  const agenda = buildAgenda({
    classes: classes.data?.instances ?? [],
    slots: slots.data?.sessions ?? [],
    now,
  });
  const todayKey = localDayKey(now);
  const today = agendaOn(agenda, todayKey);
  const upcoming = agenda.filter((item) => localDayKey(item.startsAt) > todayKey);
  const metrics = agendaMetrics(agenda, todayKey);
  const rows = (items: readonly AgendaItem[]) => (
    <Surface tone="card">
      {items.map((item) => (
        <CoachRow
          key={`${item.kind}-${item.id}`}
          title={`${formatTime(locale, item.startsAt)} · ${item.title}`}
          hint={
            item.kind === 'class'
              ? t('coach.schedule.seats', { booked: item.booked, capacity: item.capacity })
              : (item.memberName ?? t('coach.schedule.openStatus'))
          }
          onPress={() =>
            router.push(
              item.kind === 'slot'
                ? `/coach/schedule/slot/${encodeURIComponent(item.id)}?startsAt=${encodeURIComponent(item.startsAt)}`
                : `/coach/schedule/class/${encodeURIComponent(item.id)}`,
            )
          }
          testID={`coach-agenda-${item.kind}-${item.id}`}
        />
      ))}
    </Surface>
  );
  const people = clients.data?.clients ?? [];
  return (
    <CoachScreen
      title={t('coach.today.title')}
      subtitle={t('coach.today.greeting', { name: profile.data?.profile.name ?? '' })}
      testID="coach-today"
      loading={queries.some((query) => query.isPending)}
      error={queries.find((query) => query.error)?.error}
      refreshing={queries.some((query) => query.isRefetching)}
      onRefresh={refresh}
    >
      {!linked ? (
        <EmptyState
          title={t('coach.common.notLinkedTitle')}
          body={t('coach.common.notLinkedBody')}
        />
      ) : (
        <>
          <Surface tone="card">
            <CoachRow
              title={t('coach.today.metrics.classes')}
              value={String(metrics.todayClasses)}
              hint={t('coach.today.metrics.seats', {
                booked: metrics.todayBooked,
                capacity: metrics.todayCapacity,
              })}
            />
            <CoachRow
              title={t('coach.today.metrics.sessions')}
              value={String(metrics.todaySessions)}
              hint={t('coach.today.metrics.sessionsBooked', {
                booked: metrics.todaySessionsBooked,
              })}
            />
            <CoachRow
              title={t('coach.today.metrics.week')}
              value={String(metrics.weekItems)}
              hint={t('coach.today.metrics.weekHours', {
                hours: Math.round(metrics.weekMinutes / 6) / 10,
              })}
            />
            <CoachRow
              title={t('coach.today.metrics.clients')}
              value={String(people.length)}
              hint={t('coach.today.metrics.clientsUpcoming', {
                count: people.filter(
                  (person) =>
                    person.nextSessionAt && Date.parse(person.nextSessionAt) > now.getTime(),
                ).length,
              })}
            />
          </Surface>
          <CoachSection title={t('coach.today.agenda.title')} />
          {today.length ? rows(today) : <EmptyState title={t('coach.today.agenda.empty')} />}
          <CoachSection title={t('coach.today.upcoming.title')} />
          {upcoming.length ? (
            groupByDay(upcoming, (item) => item.startsAt).map((group) => (
              <Surface key={group.key}>
                <CoachSection title={formatDayLong(locale, group.date)} />
                {rows(group.items)}
              </Surface>
            ))
          ) : (
            <EmptyState title={t('coach.today.upcoming.empty')} />
          )}
        </>
      )}
    </CoachScreen>
  );
}
