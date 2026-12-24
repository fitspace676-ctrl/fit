import { unmarkedSlots } from '@fit/types';
import { useCallback, useState } from 'react';
import { View } from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';
import {
  Button,
  EmptyState,
  PersonRow,
  StatTile,
  Surface,
  Text,
  TileGrid,
  spacing,
} from '@fit/ui-mobile';
import { AgendaCard, CoachRow, CoachScreen, CoachSection } from '../../components/coach/ui';
import {
  buildAgenda,
  agendaOn,
  agendaMetrics,
  sortClients,
  type AgendaItem,
} from '../../components/coach/agenda';
import {
  formatDayLong,
  formatMediumDate,
  formatTime,
  localDayKey,
  groupByDay,
} from '../../components/services/date-format';
import { coachServiceTitle } from '../../components/coach/schedule/model';
import { trainerInitials } from '../../components/trainers/trainer-filters';
import {
  useCoachIdentity,
  useCoachClasses,
  useCoachSlots,
  useCoachClients,
} from '../../hooks/queries/useCoach';
import { useMyProfile } from '../../hooks/queries/useAccount';
import { useI18n } from '../../providers/I18nProvider';

/** How many clients Today previews before "All clients". */
const CLIENT_PREVIEW = 3;
/** How many unmarked sessions Today shows before "Show all". */
const UNMARKED_PREVIEW = 3;
/** How far back Today looks for them. The API lists at most 62 days at once. */
const UNMARKED_DAYS = 60;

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
  const back = new Date(from);
  back.setDate(back.getDate() - UNMARKED_DAYS);
  const tomorrow = new Date(from);
  tomorrow.setDate(tomorrow.getDate() + 1);
  const past = useCoachSlots(
    { from: back.toISOString(), to: tomorrow.toISOString(), staffId: staffId ?? undefined },
    linked,
  );
  const [allUnmarked, setAllUnmarked] = useState(false);
  const clients = useCoachClients(trainerId);
  const queries = [identity, profile, ...(linked ? [classes, slots, past, clients] : [])];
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
  const openSlot = (id: string, startsAt: string) =>
    router.push({ pathname: '/coach/schedule/slot/[id]', params: { id, startsAt } });
  const open = (item: AgendaItem) => {
    if (item.kind === 'slot') openSlot(item.id, item.startsAt);
    else router.push({ pathname: '/coach/schedule/class/[id]', params: { id: item.id } });
  };
  const unmarked = unmarkedSlots(past.data?.sessions ?? [], now);
  const cards = (items: readonly AgendaItem[]) => (
    <View style={{ gap: spacing[3] }}>
      {items.map((item) => (
        <AgendaCard
          key={`${item.kind}-${item.id}`}
          item={item}
          onPress={() => open(item)}
          testID={`coach-agenda-${item.kind}-${item.id}`}
        />
      ))}
    </View>
  );
  const people = sortClients(clients.data?.clients ?? []);
  const ahead = people.filter(
    (person) => person.nextSessionAt && Date.parse(person.nextSessionAt) > now.getTime(),
  ).length;
  const hours = Math.round(metrics.weekMinutes / 6) / 10;
  const name = profile.data?.profile.name?.trim().split(/\s+/)[0] ?? '';
  return (
    <CoachScreen
      title={t('coach.today.title')}
      {...(name ? { subtitle: t('coach.today.greeting', { name }) } : {})}
      testID="coach-today"
      loading={queries.some((query) => query.isPending)}
      error={queries.find((query) => query.error)?.error}
      refreshing={queries.some((query) => query.isRefetching)}
      onRefresh={refresh}
    >
      {!linked ? (
        <EmptyState
          icon="user"
          title={t('coach.common.notLinkedTitle')}
          body={t('coach.common.notLinkedBody')}
        />
      ) : (
        <>
          <TileGrid columns={2} gap={3} testID="coach-today-metrics">
            <StatTile
              testID="coach-today-classes"
              label={t('coach.today.metrics.classes')}
              value={String(metrics.todayClasses)}
              accessibilityLabel={`${t('coach.today.metrics.classes')}: ${String(metrics.todayClasses)}, ${t(
                'coach.today.metrics.seats',
                { booked: metrics.todayBooked, capacity: metrics.todayCapacity },
              )}`}
            />
            <StatTile
              testID="coach-today-sessions"
              label={t('coach.today.metrics.sessions')}
              value={String(metrics.todaySessionsBooked)}
              {...(metrics.todaySessions > 0
                ? { suffix: `/${String(metrics.todaySessions)}` }
                : {})}
              accessibilityLabel={`${t('coach.today.metrics.sessions')}: ${String(metrics.todaySessions)}, ${t(
                'coach.today.metrics.sessionsBooked',
                { booked: metrics.todaySessionsBooked },
              )}`}
            />
            <StatTile
              testID="coach-today-week"
              label={t('coach.today.metrics.week')}
              value={String(metrics.weekItems)}
              accessibilityLabel={`${t('coach.today.metrics.week')}: ${String(metrics.weekItems)}, ${t(
                'coach.today.metrics.weekHours',
                { hours },
              )}`}
            />
            <StatTile
              testID="coach-today-clients"
              label={t('coach.today.metrics.clients')}
              value={String(people.length)}
              accessibilityLabel={`${t('coach.today.metrics.clients')}: ${String(people.length)}, ${t(
                'coach.today.metrics.clientsUpcoming',
                { count: ahead },
              )}`}
            />
          </TileGrid>

          {unmarked.length ? (
            <View style={{ gap: spacing[3] }} testID="coach-today-unmarked">
              <CoachSection title={t('coach.today.unmarked.title', { count: unmarked.length })} />
              <Text variant="bodySmall" color="textSecondary">
                {t('coach.today.unmarked.hint')}
              </Text>
              <Surface tone="card" radius="container">
                {unmarked.slice(0, allUnmarked ? undefined : UNMARKED_PREVIEW).map((slot) => (
                  <CoachRow
                    key={slot.id}
                    icon="clock"
                    testID={`coach-unmarked-${slot.id}`}
                    title={
                      slot.memberName ??
                      coachServiceTitle(
                        {
                          type: slot.serviceType,
                          name: slot.serviceName,
                          staffName: slot.staffName,
                        },
                        t,
                      )
                    }
                    hint={`${formatDayLong(locale, slot.startsAt)} · ${formatTime(locale, slot.startsAt)}`}
                    onPress={() => openSlot(slot.id, slot.startsAt)}
                  />
                ))}
              </Surface>
              {unmarked.length > UNMARKED_PREVIEW && !allUnmarked ? (
                <Button
                  label={t('coach.today.unmarked.all')}
                  variant="secondary"
                  fullWidth
                  testID="coach-unmarked-all"
                  onPress={() => setAllUnmarked(true)}
                />
              ) : null}
            </View>
          ) : null}

          <CoachSection title={t('coach.today.agenda.title')} />
          {today.length ? (
            cards(today)
          ) : (
            <EmptyState icon="calendar" title={t('coach.today.agenda.empty')} />
          )}

          <CoachSection title={t('coach.today.upcoming.title')} />
          {upcoming.length ? (
            groupByDay(upcoming, (item) => item.startsAt).map((group) => (
              <View key={group.key} style={{ gap: spacing[2] }}>
                <CoachSection title={formatDayLong(locale, group.date)} />
                {cards(group.items)}
              </View>
            ))
          ) : (
            <EmptyState icon="calendar" title={t('coach.today.upcoming.empty')} />
          )}
          <Button
            label={t('coach.today.upcoming.seeAll')}
            icon="calendar"
            variant="secondary"
            fullWidth
            testID="coach-today-schedule"
            onPress={() => router.navigate('/coach/schedule')}
          />

          <CoachSection title={t('coach.today.clients.title')} />
          {people.length === 0 ? (
            <EmptyState icon="users" title={t('coach.today.clients.empty')} />
          ) : (
            <Surface tone="card" radius="container" padding={2}>
              {people.slice(0, CLIENT_PREVIEW).map((client) => (
                <PersonRow
                  key={client.memberId}
                  name={client.name}
                  initials={trainerInitials(client.name)}
                  meta={
                    client.nextSessionAt
                      ? t('coach.clients.next', {
                          date: `${formatMediumDate(locale, client.nextSessionAt)} · ${formatTime(locale, client.nextSessionAt)}`,
                        })
                      : t('coach.clients.noNext')
                  }
                  accessibilityLabel={t('coach.clients.open', { name: client.name })}
                  onPress={() =>
                    router.push({
                      pathname: '/coach/clients/[id]',
                      params: { id: client.memberId },
                    })
                  }
                />
              ))}
            </Surface>
          )}
          {people.length > CLIENT_PREVIEW ? (
            <Button
              label={t('coach.today.clients.seeAll')}
              icon="users"
              variant="secondary"
              fullWidth
              testID="coach-today-clients-all"
              onPress={() => router.navigate('/coach/clients')}
            />
          ) : null}
        </>
      )}
    </CoachScreen>
  );
}
