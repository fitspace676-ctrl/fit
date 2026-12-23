import { Pressable, View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { Permission, type AdminClassInstanceRosterEntry } from '@fit/types';
import {
  Avatar,
  Button,
  EmptyState,
  Icon,
  Pill,
  StatTile,
  Surface,
  Text,
  TileGrid,
  spacing,
  useToast,
  type IconName,
} from '@fit/ui-mobile';
import { useI18n } from '../../../../providers/I18nProvider';
import {
  useCoachClass,
  useCoachIdentity,
  useCoachPermissions,
} from '../../../../hooks/queries/useCoach';
import { useMarkAttendance } from '../../../../hooks/mutations/useCoachMutations';
import { useIsOnline } from '../../../../components/auth/use-online';
import { useBookingClock } from '../../../../hooks/useBookingClock';
import { Facts, SchedulePage } from '../../../../components/coach/schedule/ui';
import { CoachNote, CoachSection } from '../../../../components/coach/ui';
import { canMarkAttendance, scheduleErrorKey } from '../../../../components/coach/schedule/model';
import { trainerInitials } from '../../../../components/trainers/trainer-filters';
import { formatDayHeading, formatTimeRange } from '../../../../components/services/date-format';

type Mark = 'ATTENDED' | 'NO_SHOW';

export default function CoachClass() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { t, locale } = useI18n();
  const identity = useCoachIdentity();
  const permissions = useCoachPermissions();
  const query = useCoachClass(id ?? null);
  const mutation = useMarkAttendance();
  const toast = useToast();
  const now = useBookingClock();
  const online = useIsOnline();
  const instance = query.data;
  const trainerId = identity.data?.trainerId ?? null;
  // A gym can let trainers mark any class (ClassAttendance), not only their own.
  const anyClass = permissions.data?.grants.includes(Permission.ClassAttendance) ?? false;
  const own = !!trainerId && instance?.trainerId === trainerId;
  const allowed = instance ? canMarkAttendance(instance, trainerId, now, anyClass) : false;
  // Whose roster this is to mark: the toggles show (disabled until the class
  // starts) for its coach; anyone else reads the outcomes as they stand.
  const markable = !!instance && (own || anyClass) && instance.status !== 'CANCELED';
  const locked = !allowed || mutation.isPending || !online;
  const mark = (entries: { bookingId: string; status: Mark }[]) => {
    if (locked || !id || entries.length === 0) return;
    mutation.mutate(
      { id, entries },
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
  const seated = instance?.roster.filter((entry) => entry.status !== 'WAITLIST') ?? [];
  const waitlist = instance?.roster.filter((entry) => entry.status === 'WAITLIST') ?? [];
  const unmarked = seated.filter((entry) => entry.status === 'BOOKED');
  const came = seated.filter((entry) => entry.status === 'ATTENDED').length;
  const missed = seated.filter((entry) => entry.status === 'NO_SHOW').length;
  const note =
    instance?.status === 'CANCELED'
      ? t('coach.class.cancelled')
      : !own && !anyClass
        ? t('coach.class.attendance.notYours')
        : !allowed
          ? t('coach.class.attendance.afterStart')
          : null;
  return (
    <SchedulePage
      title={instance?.title ?? t('coach.class.title')}
      {...(instance
        ? {
            subtitle: `${formatDayHeading(locale, instance.startsAt)} · ${formatTimeRange(locale, instance.startsAt, instance.endsAt)}`,
          }
        : {})}
      queries={[identity, query]}
      testID="coach-class"
    >
      {instance ? (
        <>
          <TileGrid columns={3} gap={3}>
            <StatTile
              variant="compact"
              label={t('coach.class.facts.seats')}
              value={String(instance.bookedCount)}
              suffix={`/${String(instance.capacity)}`}
            />
            <StatTile
              variant="compact"
              label={t('coach.class.roster.attended')}
              value={String(came)}
            />
            <StatTile
              variant="compact"
              label={t('coach.class.roster.noShow')}
              value={String(missed)}
            />
          </TileGrid>
          <Facts
            facts={[
              {
                icon: 'dumbbell',
                label: t('coach.class.facts.coach'),
                value: own
                  ? t('coach.common.you')
                  : (instance.trainerName ?? t('coach.class.facts.noCoach')),
              },
              ...([instance.locationName, instance.room].some(Boolean)
                ? [
                    {
                      icon: 'pin' as IconName,
                      label: t('coach.class.facts.place'),
                      value: [instance.locationName, instance.room].filter(Boolean).join(' · '),
                    },
                  ]
                : []),
              ...(instance.waitlistCount > 0
                ? [
                    {
                      icon: 'clock' as IconName,
                      label: t('coach.class.facts.waitlist'),
                      value: String(instance.waitlistCount),
                    },
                  ]
                : []),
            ]}
          />
          {note ? <CoachNote testID="coach-class-note">{note}</CoachNote> : null}
          <CoachSection title={t('coach.class.roster.title')} />
          {seated.length === 0 ? (
            <EmptyState icon="users" title={t('coach.class.roster.empty')} />
          ) : (
            <Surface tone="card" radius="container" padding={2}>
              {seated.map((entry) => (
                <RosterRow
                  key={entry.bookingId}
                  entry={entry}
                  locked={locked}
                  canMark={markable}
                  onMark={(status) => mark([{ bookingId: entry.bookingId, status }])}
                />
              ))}
            </Surface>
          )}
          {allowed && unmarked.length > 1 ? (
            <Button
              testID="coach-class-mark-rest"
              icon="check"
              variant="secondary"
              fullWidth
              label={t('coach.class.roster.markRest', { count: unmarked.length })}
              disabled={locked}
              busy={mutation.isPending}
              busyLabel={t('coach.schedule.saving')}
              onPress={() =>
                mark(unmarked.map((entry) => ({ bookingId: entry.bookingId, status: 'ATTENDED' })))
              }
            />
          ) : null}
          {waitlist.length > 0 ? (
            <>
              <CoachSection title={t('coach.class.roster.waitlistTitle')} />
              <Surface tone="card" radius="container" padding={2}>
                {waitlist.map((entry) => (
                  <RosterRow key={entry.bookingId} entry={entry} locked canMark={false} />
                ))}
              </Surface>
            </>
          ) : null}
        </>
      ) : (
        <EmptyState
          icon="calendar"
          title={t('coach.class.missingTitle')}
          body={t('coach.class.missingBody')}
        />
      )}
    </SchedulePage>
  );
}

function RosterRow({
  entry,
  locked,
  canMark,
  onMark,
}: {
  entry: AdminClassInstanceRosterEntry;
  locked: boolean;
  canMark: boolean;
  onMark?: (status: Mark) => void;
}) {
  const { t } = useI18n();
  const name = entry.memberName ?? entry.memberEmail;
  const waiting = entry.status === 'WAITLIST';
  const toggles = !waiting && canMark && onMark;
  return (
    <View
      testID={`coach-roster-${entry.bookingId}`}
      style={{
        flexDirection: 'row',
        alignItems: toggles ? 'flex-start' : 'center',
        gap: spacing[3],
        padding: spacing[2],
      }}
    >
      <Avatar initials={trainerInitials(name)} size={36} />
      <View style={{ flex: 1, minWidth: 0, gap: spacing[1.5] }}>
        <View
          style={{ flexDirection: 'row', alignItems: 'center', gap: spacing[2], minHeight: 36 }}
        >
          <Text variant="body" numberOfLines={1} style={{ flex: 1 }}>
            {name}
          </Text>
          {waiting ? (
            <Text variant="caption" color="textSecondary">
              {t('coach.class.roster.position', { position: entry.waitlistPosition ?? 0 })}
            </Text>
          ) : entry.status === 'BOOKED' || toggles ? null : (
            <Pill
              size="sm"
              tone={entry.status === 'ATTENDED' ? 'booked' : 'danger'}
              icon={entry.status === 'ATTENDED' ? 'check' : 'x'}
            >
              {t(`coach.class.roster.status.${entry.status}`)}
            </Pill>
          )}
        </View>
        {toggles ? (
          <View style={{ flexDirection: 'row', gap: spacing[2] }}>
            <MarkToggle
              icon="check"
              label={t('coach.class.roster.attended')}
              accessibilityLabel={t('coach.class.roster.markAttended', { name })}
              selected={entry.status === 'ATTENDED'}
              disabled={locked}
              onPress={() => onMark('ATTENDED')}
            />
            <MarkToggle
              icon="x"
              danger
              label={t('coach.class.roster.noShow')}
              accessibilityLabel={t('coach.class.roster.markNoShow', { name })}
              selected={entry.status === 'NO_SHOW'}
              disabled={locked}
              onPress={() => onMark('NO_SHOW')}
            />
          </View>
        ) : null}
      </View>
    </View>
  );
}

/** One of a roster row's two outcomes; filled once it is the recorded one. */
function MarkToggle({
  icon,
  label,
  accessibilityLabel,
  selected,
  disabled,
  danger = false,
  onPress,
}: {
  icon: IconName;
  label: string;
  accessibilityLabel: string;
  selected: boolean;
  disabled: boolean;
  danger?: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ selected, disabled }}
      disabled={disabled}
      onPress={onPress}
      hitSlop={4}
      style={({ pressed }) => ({
        flex: 1,
        opacity: disabled && !selected ? 0.45 : pressed ? 0.7 : 1,
      })}
    >
      <Surface
        tone={selected ? (danger ? 'none' : 'accent') : 'quiet'}
        {...(selected && danger ? { background: 'backgroundRed' } : {})}
        radius="full"
        padHorizontal={3}
        padVertical={2}
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'center',
          gap: spacing[1],
          minHeight: 36,
        }}
      >
        <Icon
          name={icon}
          size={14}
          color={selected ? (danger ? 'textRed' : 'onAccent') : 'onQuiet'}
        />
        <Text
          variant="caption"
          color={selected ? (danger ? 'textRed' : 'onAccent') : 'onQuiet'}
          numberOfLines={1}
        >
          {label}
        </Text>
      </Surface>
    </Pressable>
  );
}
