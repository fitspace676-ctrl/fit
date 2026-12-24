import { useState } from 'react';
import { Pressable, View } from 'react-native';
import { useRouter } from 'expo-router';
import {
  Button,
  DayCell,
  EmptyState,
  Icon,
  IconButton,
  Surface,
  SwitchRow,
  Text,
  TextField,
  spacing,
  useToast,
} from '@fit/ui-mobile';
import { useI18n } from '../../../providers/I18nProvider';
import { useOwnServices } from '../../../hooks/queries/useCoach';
import { useOpenSlot } from '../../../hooks/mutations/useCoachMutations';
import { SchedulePage } from '../../../components/coach/schedule/ui';
import { CoachNote, CoachSection } from '../../../components/coach/ui';
import {
  coachServiceTitle,
  scheduleErrorKey,
  validateSlot,
} from '../../../components/coach/schedule/model';
import {
  addDays,
  formatDayLong,
  formatDayOfMonth,
  formatMediumDate,
  formatWeekdayShort,
  localDayKey,
  startOfWeek,
  weekDays,
} from '../../../components/services/date-format';
import { useIsOnline } from '../../../components/auth/use-online';
import type { MessageKey } from '../../../lib/i18n/keys';

export default function NewCoachSlot() {
  const { t, locale } = useI18n();
  const router = useRouter();
  const toast = useToast();
  const online = useIsOnline();
  const query = useOwnServices();
  const mutation = useOpenSlot();
  const [picked, setServiceId] = useState('');
  const [day, setDay] = useState(() => localDayKey(new Date()));
  const [week, setWeek] = useState(() => startOfWeek(new Date()));
  const [time, setTime] = useState('');
  const [notes, setNotes] = useState('');
  const [packOnly, setPackOnly] = useState(false);
  const [error, setError] = useState<MessageKey | null>(null);
  // A trainer with one service has nothing to choose: it is the choice.
  const services = query.data?.services ?? [];
  const serviceId = picked || (services.length === 1 ? (services[0]?.id ?? '') : '');
  const todayKey = localDayKey(new Date());
  const thisWeek = startOfWeek(new Date());
  const days = weekDays(week);
  const submit = () => {
    if (mutation.isPending || !online) return;
    const validated = validateSlot(
      services.some((service) => service.id === serviceId) ? serviceId : '',
      day,
      time.trim(),
      Date.now(),
    );
    setError(validated.error);
    if (validated.error !== null) return;
    mutation.mutate(
      { serviceId, startsAt: validated.startsAt, notes: notes.trim(), packOnly },
      {
        onSuccess: (slot) => {
          toast.success(t('coach.newSlot.opened'));
          router.replace({
            pathname: '/coach/schedule/slot/[id]',
            params: { id: slot.id, startsAt: slot.startsAt },
          });
        },
        onError: (failure) => toast.error(t(scheduleErrorKey(failure))),
      },
    );
  };
  return (
    <SchedulePage
      title={t('coach.newSlot.title')}
      subtitle={t('coach.newSlot.subtitle')}
      queries={[query]}
      testID="coach-new-slot"
    >
      {query.data?.services.length === 0 ? (
        <EmptyState
          icon="briefcase"
          title={t('coach.newSlot.noServicesTitle')}
          body={t('coach.newSlot.noServicesBody')}
        />
      ) : (
        <>
          <CoachSection title={t('coach.newSlot.service')} />
          <View style={{ gap: spacing[2] }} accessibilityRole="radiogroup">
            {services.map((service) => {
              const selected = serviceId === service.id;
              const minutes = t('coach.common.minutes', { count: service.durationMinutes });
              return (
                <Pressable
                  key={service.id}
                  testID={`coach-new-slot-service-${service.id}`}
                  accessibilityRole="radio"
                  accessibilityLabel={`${coachServiceTitle(service, t)}, ${minutes}`}
                  accessibilityState={{ checked: selected, disabled: mutation.isPending }}
                  disabled={mutation.isPending}
                  onPress={() => setServiceId(service.id)}
                  style={({ pressed }) => ({ opacity: pressed ? 0.7 : 1 })}
                >
                  <Surface
                    tone={selected ? 'booked' : 'card'}
                    radius="container"
                    padding={4}
                    style={{ flexDirection: 'row', alignItems: 'center', gap: spacing[3] }}
                  >
                    <Surface
                      tone={selected ? 'accent' : 'quiet'}
                      radius="full"
                      style={{
                        width: 40,
                        height: 40,
                        alignItems: 'center',
                        justifyContent: 'center',
                      }}
                    >
                      <Icon
                        name={selected ? 'check' : 'dumbbell'}
                        size={18}
                        color={selected ? 'onAccent' : 'onQuiet'}
                      />
                    </Surface>
                    <View style={{ flex: 1, minWidth: 0, gap: spacing[0.5] }}>
                      <Text variant="subheading" numberOfLines={2}>
                        {coachServiceTitle(service, t)}
                      </Text>
                      <Text variant="bodySmall" color="textSecondary">
                        {minutes}
                      </Text>
                    </View>
                  </Surface>
                </Pressable>
              );
            })}
          </View>

          <CoachSection title={t('coach.newSlot.day')} />
          <Surface tone="card" radius="container" padding={4} style={{ gap: spacing[3] }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing[2] }}>
              <IconButton
                icon="chevronLeft"
                variant="surface"
                accessibilityLabel={t('coach.schedule.previousWeek')}
                disabled={week.getTime() <= thisWeek.getTime()}
                testID="coach-new-slot-prev-week"
                onPress={() => setWeek(addDays(week, -7))}
              />
              <Text variant="caption" align="center" style={{ flex: 1 }} numberOfLines={1}>
                {`${formatMediumDate(locale, week)} – ${formatMediumDate(locale, addDays(week, 6))}`}
              </Text>
              <IconButton
                icon="chevronRight"
                variant="surface"
                accessibilityLabel={t('coach.schedule.nextWeek')}
                testID="coach-new-slot-next-week"
                onPress={() => setWeek(addDays(week, 7))}
              />
            </View>
            <View
              style={{ flexDirection: 'row', gap: spacing[1.5] }}
              accessibilityRole="radiogroup"
              accessibilityLabel={t('coach.newSlot.day')}
            >
              {days.map((date) => {
                const key = localDayKey(date);
                return (
                  <DayCell
                    key={key}
                    fill
                    weekday={formatWeekdayShort(locale, date)}
                    date={formatDayOfMonth(date)}
                    selected={key === day}
                    disabled={key < todayKey || mutation.isPending}
                    accessibilityLabel={formatDayLong(locale, date)}
                    onPress={() => {
                      setDay(key);
                      setError(null);
                    }}
                    testID={`coach-new-slot-day-${key}`}
                  />
                );
              })}
            </View>
            <Text variant="caption" color="textSecondary" testID="coach-new-slot-day-picked">
              {formatDayLong(locale, new Date(`${day}T12:00:00`))}
            </Text>
          </Surface>

          <TextField
            testID="coach-new-slot-time"
            label={t('coach.newSlot.time')}
            hint={t('coach.newSlot.timeHint')}
            startIcon="clock"
            value={time}
            onChangeText={(value) => {
              setTime(value);
              setError(null);
            }}
            placeholder="18:30"
            maxLength={5}
            keyboardType="numbers-and-punctuation"
            disabled={mutation.isPending}
          />
          <Surface tone="card" radius="container" padding={4}>
            <SwitchRow
              testID="coach-new-slot-pack-only"
              label={t('coach.newSlot.packOnly')}
              description={t('coach.newSlot.packOnlyHint')}
              checked={packOnly}
              onChange={setPackOnly}
              disabled={mutation.isPending}
            />
          </Surface>
          <TextField
            testID="coach-new-slot-notes"
            label={t('coach.newSlot.notes')}
            hint={t('coach.newSlot.notesHint')}
            value={notes}
            onChangeText={setNotes}
            maxLength={2000}
            multiline
            disabled={mutation.isPending}
          />
          {error ? <CoachNote testID="coach-new-slot-error">{t(error)}</CoachNote> : null}
          <Button
            testID="coach-new-slot-submit"
            label={t('coach.newSlot.submit')}
            icon="calendarPlus"
            variant="primary"
            fullWidth
            busy={mutation.isPending}
            busyLabel={t('coach.newSlot.busy')}
            disabled={!online}
            onPress={submit}
          />
          <Text variant="caption" color="textSecondary" align="center">
            {t('coach.schedule.deviceTime')}
          </Text>
        </>
      )}
    </SchedulePage>
  );
}
