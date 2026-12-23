import { useState } from 'react';
import { View } from 'react-native';
import { useRouter } from 'expo-router';
import {
  Button,
  Chip,
  DayCell,
  EmptyState,
  IconButton,
  Segmented,
  Text,
  spacing,
} from '@fit/ui-mobile';
import { useI18n } from '../../../providers/I18nProvider';
import { useCoachClasses, useCoachIdentity, useCoachSlots } from '../../../hooks/queries/useCoach';
import { useBookingClock } from '../../../hooks/useBookingClock';
import { agendaCounts, agendaOn } from '../../../components/coach/agenda';
import { scheduleAgenda } from '../../../components/coach/schedule/model';
import { SchedulePage } from '../../../components/coach/schedule/ui';
import { AgendaCard, CoachSection } from '../../../components/coach/ui';
import {
  addDays,
  formatDayLong,
  formatDayOfMonth,
  formatMediumDate,
  formatWeekdayShort,
  isSameDay,
  localDayKey,
  startOfWeek,
  weekDays,
  weekWindow,
} from '../../../components/services/date-format';

type Scope = 'mine' | 'all';

export default function CoachSchedule() {
  const { t, locale } = useI18n();
  const router = useRouter();
  const now = useBookingClock();
  const [day, setDay] = useState(() => new Date());
  const [scope, setScope] = useState<Scope>('mine');
  const mine = scope === 'mine';
  const identity = useCoachIdentity();
  const weekStart = startOfWeek(day);
  const window = weekWindow(weekStart);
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
  const counts = agendaCounts(agenda);
  const items = agendaOn(agenda, localDayKey(day));
  const today = new Date(now);
  const days = weekDays(weekStart);
  const thisWeek = isSameDay(startOfWeek(today), weekStart);
  const lastDay = days[days.length - 1] ?? weekStart;
  return (
    <SchedulePage
      title={t('coach.schedule.title')}
      queries={[identity, classes, slots]}
      back={false}
      testID="coach-schedule"
    >
      <Segmented<Scope>
        testID="coach-schedule-scope"
        label={t('coach.schedule.scopeLabel')}
        value={scope}
        onChange={setScope}
        options={[
          { value: 'mine', label: t('coach.schedule.scope.mine') },
          { value: 'all', label: t('coach.schedule.scope.all') },
        ]}
      />
      <View style={{ gap: spacing[3] }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing[2] }}>
          <IconButton
            icon="chevronLeft"
            variant="surface"
            accessibilityLabel={t('coach.schedule.previousWeek')}
            testID="coach-schedule-prev-week"
            onPress={() => setDay(addDays(day, -7))}
          />
          <View style={{ flex: 1, alignItems: 'center', gap: spacing[0.5] }}>
            <Text variant="caption" align="center" numberOfLines={1} testID="coach-schedule-range">
              {`${formatMediumDate(locale, weekStart)} – ${formatMediumDate(locale, lastDay)}`}
            </Text>
            {thisWeek ? null : (
              <Chip
                size="sm"
                label={t('coach.schedule.thisWeek')}
                testID="coach-schedule-this-week"
                onPress={() => setDay(today)}
              />
            )}
          </View>
          <IconButton
            icon="chevronRight"
            variant="surface"
            accessibilityLabel={t('coach.schedule.nextWeek')}
            testID="coach-schedule-next-week"
            onPress={() => setDay(addDays(day, 7))}
          />
        </View>
        <View
          style={{ flexDirection: 'row', gap: spacing[1.5] }}
          accessibilityRole="radiogroup"
          testID="coach-schedule-week"
        >
          {days.map((date) => {
            const key = localDayKey(date);
            const count = counts[key] ?? 0;
            return (
              <DayCell
                key={key}
                fill
                weekday={formatWeekdayShort(locale, date)}
                date={formatDayOfMonth(date)}
                hasClasses={count > 0}
                selected={isSameDay(date, day)}
                accessibilityLabel={[
                  formatDayLong(locale, date),
                  count > 0 ? t('coach.schedule.dayCount', { count }) : t('coach.schedule.dayNone'),
                ].join(', ')}
                onPress={() => setDay(date)}
                testID={`coach-schedule-day-${key}`}
              />
            );
          })}
        </View>
      </View>
      <Button
        label={t('coach.schedule.openSlot')}
        icon="calendarPlus"
        variant="primary"
        fullWidth
        testID="coach-schedule-open-slot"
        onPress={() => router.push('/coach/schedule/new-slot')}
      />
      <CoachSection title={formatDayLong(locale, day)} />
      {items.length === 0 ? (
        <EmptyState
          icon="calendar"
          title={t(mine ? 'coach.schedule.dayEmptyMine' : 'coach.schedule.dayEmpty')}
        />
      ) : (
        <View style={{ gap: spacing[3] }}>
          {items.map((item) => (
            <AgendaCard
              key={`${item.kind}-${item.id}`}
              item={item}
              showOwner={!mine}
              testID={`coach-schedule-${item.kind}-${item.id}`}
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
          ))}
        </View>
      )}
      <Text variant="caption" color="textSecondary" align="center">
        {t('coach.schedule.deviceTime')}
      </Text>
    </SchedulePage>
  );
}
