import { useState } from 'react';
import { View, ScrollView } from 'react-native';
import { useRouter } from 'expo-router';
import { Button, Text, spacing } from '@fit/ui-mobile';
import { useI18n } from '../../../providers/I18nProvider';
import { useCoachClasses, useCoachIdentity, useCoachSlots } from '../../../hooks/queries/useCoach';
import { useBookingClock } from '../../../hooks/useBookingClock';
import { agendaOn } from '../../../components/coach/agenda';
import { scheduleAgenda } from '../../../components/coach/schedule/model';
import { Block, SchedulePage } from '../../../components/coach/schedule/ui';
import {
  addDays,
  formatDayHeading,
  formatTimeRange,
  localDayKey,
  startOfWeek,
  weekDays,
  weekWindow,
} from '../../../components/services/date-format';

export default function CoachSchedule() {
  const { t, locale } = useI18n();
  const router = useRouter();
  const now = useBookingClock();
  const [day, setDay] = useState(() => new Date());
  const [mine, setMine] = useState(true);
  const identity = useCoachIdentity();
  const window = weekWindow(startOfWeek(day));
  // Fetch once per week. Mine/All is immediate and never displays stale other-coach rows.
  const classes = useCoachClasses(window);
  const slots = useCoachSlots(window);
  const agenda = scheduleAgenda(
    classes.data?.instances ?? [],
    slots.data?.sessions ?? [],
    mine,
    identity.data ?? { trainerId: null, staffId: null },
    new Date(now),
  );
  const items = agendaOn(agenda, localDayKey(day));
  return (
    <SchedulePage
      title={t('coach.schedule.title')}
      queries={[identity, classes, slots]}
      back={false}
    >
      <View style={{ flexDirection: 'row', gap: spacing[2] }}>
        <Button
          label={t('coach.schedule.scope.mine')}
          variant={mine ? 'primary' : 'secondary'}
          onPress={() => setMine(true)}
        />
        <Button
          label={t('coach.schedule.scope.all')}
          variant={!mine ? 'primary' : 'secondary'}
          onPress={() => setMine(false)}
        />
      </View>
      <Button
        label={t('coach.schedule.openSlot')}
        variant="primary"
        onPress={() => router.push('/coach/schedule/new-slot')}
      />
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing[2] }}>
        <Button label={t('coach.schedule.previousWeek')} onPress={() => setDay(addDays(day, -7))} />
        <Button label={t('coach.schedule.thisWeek')} onPress={() => setDay(new Date(now))} />
        <Button label={t('coach.schedule.nextWeek')} onPress={() => setDay(addDays(day, 7))} />
      </View>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={{ gap: spacing[2] }}
      >
        {weekDays(startOfWeek(day)).map((date) => (
          <Button
            key={localDayKey(date)}
            label={formatDayHeading(locale, date)}
            variant={localDayKey(date) === localDayKey(day) ? 'primary' : 'secondary'}
            onPress={() => setDay(date)}
          />
        ))}
      </ScrollView>
      <Text variant="section" accessibilityRole="header">
        {formatDayHeading(locale, day)}
      </Text>
      {items.length === 0 ? (
        <Text>{t(mine ? 'coach.schedule.dayEmptyMine' : 'coach.schedule.dayEmpty')}</Text>
      ) : null}
      {items.map((item) => (
        <Block key={`${item.kind}-${item.id}`}>
          <Text>
            {formatTimeRange(locale, item.startsAt, item.endsAt)} ·{' '}
            {t(item.kind === 'class' ? 'coach.schedule.class' : 'coach.schedule.session')}
          </Text>
          <Button
            label={item.title}
            onPress={() =>
              router.push(
                item.kind === 'class'
                  ? { pathname: '/coach/schedule/class/[id]', params: { id: item.id } }
                  : {
                      pathname: '/coach/schedule/slot/[id]',
                      params: { id: item.id, startsAt: item.startsAt },
                    },
              )
            }
          />
          {item.place ? <Text>{item.place}</Text> : null}
          {item.kind === 'class' ? (
            <Text>
              {t('coach.schedule.seats', { booked: item.booked, capacity: item.capacity })} ·{' '}
              {item.trainerName}
            </Text>
          ) : (
            <Text>
              {t(`coach.schedule.slotStatus.${item.status}`)} · {item.memberName ?? item.staffName}
            </Text>
          )}
        </Block>
      ))}
      <Text variant="caption" color="textSecondary">
        {t('coach.schedule.deviceTime')}
      </Text>
    </SchedulePage>
  );
}
