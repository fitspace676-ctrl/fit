import { useState } from 'react';
import { View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import {
  Avatar,
  Button,
  ConfirmSheet,
  EmptyState,
  Icon,
  Pill,
  Surface,
  Text,
  spacing,
  useToast,
  type IconName,
  type PillTone,
} from '@fit/ui-mobile';
import { useI18n } from '../../../../providers/I18nProvider';
import { useCoachSlots, useCoachIdentity } from '../../../../hooks/queries/useCoach';
import { useBookSlot, useChangeSlot } from '../../../../hooks/mutations/useCoachMutations';
import { useBookingClock } from '../../../../hooks/useBookingClock';
import type { SlotAction } from '../../../../lib/api/coach';
import { slotActions } from '../../../../components/coach/agenda';
import {
  ActionRow,
  Facts,
  SchedulePage,
  type Fact,
} from '../../../../components/coach/schedule/ui';
import { CoachNote } from '../../../../components/coach/ui';
import { MemberPicker } from '../../../../components/coach/schedule/member-picker';
import {
  coachServiceTitle,
  scheduleErrorKey,
  slotWindow,
} from '../../../../components/coach/schedule/model';
import { trainerInitials } from '../../../../components/trainers/trainer-filters';
import { formatDayHeading, formatTimeRange } from '../../../../components/services/date-format';
import { useIsOnline } from '../../../../components/auth/use-online';

const successKeys = {
  complete: 'coach.slot.toast.completed',
  noShow: 'coach.slot.toast.noShow',
  cancel: 'coach.slot.toast.cancelled',
  reopen: 'coach.slot.toast.reopened',
} as const;

const STATUS_TONE: Record<string, PillTone> = {
  OPEN: 'outline',
  BOOKED: 'booked',
  COMPLETED: 'quiet',
  NO_SHOW: 'danger',
  CANCELLED: 'quiet',
};

export default function CoachSlot() {
  const { id, startsAt } = useLocalSearchParams<{ id: string; startsAt?: string }>();
  const { t, locale } = useI18n();
  const toast = useToast();
  const online = useIsOnline();
  const now = useBookingClock();
  const [fallbackDay] = useState(() => new Date());
  const query = useCoachSlots(slotWindow(startsAt, fallbackDay));
  const identity = useCoachIdentity();
  const change = useChangeSlot();
  const book = useBookSlot();
  const [picker, setPicker] = useState(false);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const slot = query.data?.sessions.find((row) => row.id === id);
  // The API checks the staff assignment frozen on the slot at creation.
  const own = !!slot && !!identity.data?.staffId && slot.staffId === identity.data.staffId;
  const actions = slot ? slotActions(slot, new Date(now)) : null;
  const pending = change.isPending || book.isPending;
  const locked = pending || !online;
  const refresh = () => {
    void query.refetch();
  };
  const apply = (action: SlotAction) => {
    if (!own || !actions?.[action] || locked || !id) return;
    change.mutate(
      { id, action },
      {
        onSuccess: () => {
          setConfirmCancel(false);
          toast.success(t(successKeys[action]));
          refresh();
        },
        onError: (error) => {
          setConfirmCancel(false);
          toast.error(t(scheduleErrorKey(error)));
          refresh();
        },
      },
    );
  };
  const select = (memberId: string) => {
    if (!own || !actions?.book || locked || !id) return;
    book.mutate(
      { id, memberId },
      {
        onSuccess: () => {
          setPicker(false);
          toast.success(t('coach.slot.toast.booked'));
          refresh();
        },
        onError: (error) => {
          toast.error(t(scheduleErrorKey(error)));
          refresh();
        },
      },
    );
  };
  const facts: Fact[] = slot
    ? [
        {
          icon: 'dumbbell',
          label: t('coach.slot.facts.coach'),
          value: own ? t('coach.common.you') : slot.staffName,
        },
        ...(slot.locationName
          ? [
              {
                icon: 'pin' as IconName,
                label: t('coach.slot.facts.place'),
                value: slot.locationName,
              },
            ]
          : []),
        ...(slot.pack
          ? [
              {
                icon: 'ticket' as IconName,
                label: t('coach.slot.facts.pack'),
                value: slot.pack.name,
              },
              {
                icon: 'refresh' as IconName,
                label: t('coach.slot.facts.left'),
                value: t('coach.slot.facts.leftValue', {
                  remaining: slot.pack.remainingCredits,
                  total: slot.pack.totalCredits,
                }),
              },
            ]
          : [
              {
                icon: 'ticket' as IconName,
                label: t('coach.slot.facts.kind'),
                value: t(slot.packOnly ? 'coach.slot.facts.packOnly' : 'coach.slot.facts.single'),
              },
            ]),
        ...(slot.notes
          ? [{ icon: 'message' as IconName, label: t('coach.slot.facts.notes'), value: slot.notes }]
          : []),
      ]
    : [];
  const memberName = slot?.memberName ?? null;
  return (
    <>
      <SchedulePage
        title={
          slot
            ? coachServiceTitle(
                { type: slot.serviceType, name: slot.serviceName, staffName: slot.staffName },
                t,
              )
            : t('coach.slot.title')
        }
        {...(slot
          ? {
              subtitle: `${formatDayHeading(locale, slot.startsAt)} · ${formatTimeRange(locale, slot.startsAt, slot.endsAt)}`,
            }
          : {})}
        queries={[query, identity]}
        testID="coach-slot"
      >
        {slot ? (
          <>
            <Surface
              tone={slot.status === 'BOOKED' ? 'booked' : 'card'}
              radius="container"
              padding={4}
              style={{ flexDirection: 'row', alignItems: 'center', gap: spacing[3] }}
            >
              {memberName ? (
                <Avatar size={48} initials={trainerInitials(memberName)} />
              ) : (
                <Surface
                  tone="quiet"
                  radius="full"
                  style={{ width: 48, height: 48, alignItems: 'center', justifyContent: 'center' }}
                >
                  <Icon name="user" size={20} color="onQuiet" />
                </Surface>
              )}
              <View style={{ flex: 1, minWidth: 0, gap: spacing[1] }}>
                <Text variant="eyebrow" color="textSecondary">
                  {t('coach.slot.facts.member')}
                </Text>
                <Text variant="subheading" numberOfLines={2}>
                  {memberName ?? t('coach.slot.facts.noMember')}
                </Text>
              </View>
              <Pill size="md" tone={STATUS_TONE[slot.status] ?? 'quiet'} testID="coach-slot-status">
                {t(`coach.schedule.slotStatus.${slot.status}`)}
              </Pill>
            </Surface>
            <Facts facts={facts} />
            {!own ? (
              <CoachNote testID="coach-slot-not-yours">{t('coach.slot.notYours')}</CoachNote>
            ) : (
              <View style={{ gap: spacing[3] }}>
                {actions?.waitingToStart ? (
                  <CoachNote>{t('coach.slot.waitingToStart')}</CoachNote>
                ) : null}
                {actions?.book ? (
                  <Button
                    label={t('coach.slot.actions.book')}
                    icon="plus"
                    variant="primary"
                    fullWidth
                    disabled={locked}
                    onPress={() => setPicker(true)}
                  />
                ) : null}
                {actions?.complete || actions?.noShow ? (
                  <ActionRow>
                    {actions.complete ? (
                      <Button
                        style={{ flex: 1 }}
                        label={t('coach.slot.actions.complete')}
                        icon="check"
                        variant="primary"
                        disabled={locked}
                        busy={change.isPending && change.variables?.action === 'complete'}
                        onPress={() => apply('complete')}
                      />
                    ) : null}
                    {actions.noShow ? (
                      <Button
                        style={{ flex: 1 }}
                        label={t('coach.slot.actions.noShow')}
                        icon="x"
                        variant="secondary"
                        disabled={locked}
                        busy={change.isPending && change.variables?.action === 'noShow'}
                        onPress={() => apply('noShow')}
                      />
                    ) : null}
                  </ActionRow>
                ) : null}
                {actions?.reopen ? (
                  <Button
                    label={t('coach.slot.actions.reopen')}
                    icon="refresh"
                    variant="secondary"
                    fullWidth
                    disabled={locked}
                    busy={change.isPending && change.variables?.action === 'reopen'}
                    onPress={() => apply('reopen')}
                  />
                ) : null}
                {actions?.cancel ? (
                  <Button
                    label={t('coach.slot.actions.cancel')}
                    icon="trash"
                    variant="ghost"
                    fullWidth
                    disabled={locked}
                    onPress={() => setConfirmCancel(true)}
                  />
                ) : null}
              </View>
            )}
          </>
        ) : (
          <EmptyState
            icon="calendar"
            title={t('coach.slot.missingTitle')}
            body={t('coach.slot.missingBody')}
          />
        )}
      </SchedulePage>
      <MemberPicker
        open={picker}
        slot={slot ?? null}
        pending={pending}
        onClose={() => setPicker(false)}
        onSelect={select}
      />
      <ConfirmSheet
        open={confirmCancel}
        onClose={() => setConfirmCancel(false)}
        onConfirm={() => apply('cancel')}
        destructive
        title={t('coach.slot.cancelSheet.title')}
        closeAccessibilityLabel={t('coach.common.close')}
        confirmLabel={t('coach.slot.cancelSheet.confirm')}
        cancelLabel={t('coach.slot.cancelSheet.keep')}
        busy={change.isPending && change.variables?.action === 'cancel'}
        busyLabel={t('coach.slot.cancelSheet.busy')}
        note={
          slot?.memberId
            ? t('coach.slot.cancelSheet.noteBooked', {
                name: memberName ?? t('coach.slot.facts.member'),
              })
            : t('coach.slot.cancelSheet.noteOpen')
        }
        noteIcon="info"
      />
    </>
  );
}
