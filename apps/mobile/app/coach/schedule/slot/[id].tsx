import { useState } from 'react';
import { useLocalSearchParams } from 'expo-router';
import { Button, Sheet, Text, useToast } from '@fit/ui-mobile';
import { useI18n } from '../../../../providers/I18nProvider';
import { useCoachSlots, useCoachIdentity } from '../../../../hooks/queries/useCoach';
import { useBookSlot, useChangeSlot } from '../../../../hooks/mutations/useCoachMutations';
import { useBookingClock } from '../../../../hooks/useBookingClock';
import { SLOT_ACTIONS, type SlotAction } from '../../../../lib/api/coach';
import { slotActions } from '../../../../components/coach/agenda';
import { SchedulePage } from '../../../../components/coach/schedule/ui';
import { MemberPicker } from '../../../../components/coach/schedule/member-picker';
import { scheduleErrorKey, slotWindow } from '../../../../components/coach/schedule/model';
import { formatDayHeading, formatTimeRange } from '../../../../components/services/date-format';
import { useIsOnline } from '../../../../components/auth/use-online';

const successKeys = {
  complete: 'coach.slot.toast.completed',
  noShow: 'coach.slot.toast.noShow',
  cancel: 'coach.slot.toast.cancelled',
  reopen: 'coach.slot.toast.reopened',
} as const;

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
  const refresh = () => {
    void query.refetch();
  };
  const apply = (action: SlotAction) => {
    if (!own || !actions?.[action] || pending || !online) return;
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
    if (!own || !actions?.book || pending || !online) return;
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
  return (
    <>
      <SchedulePage title={slot?.serviceName ?? t('coach.slot.title')} queries={[query, identity]}>
        {slot ? (
          <>
            <Text>
              {formatDayHeading(locale, slot.startsAt)} ·{' '}
              {formatTimeRange(locale, slot.startsAt, slot.endsAt)}
            </Text>
            <Text>{t(`coach.schedule.slotStatus.${slot.status}`)}</Text>
            <Text>
              {t('coach.slot.facts.coach')}: {slot.staffName}
            </Text>
            {slot.locationName ? (
              <Text>
                {t('coach.slot.facts.place')}: {slot.locationName}
              </Text>
            ) : null}
            <Text>
              {t('coach.slot.facts.member')}: {slot.memberName ?? t('coach.slot.facts.noMember')}
            </Text>
            {slot.pack ? (
              <Text>
                {t('coach.slot.facts.packLeft', {
                  name: slot.pack.name,
                  remaining: slot.pack.remainingCredits,
                  total: slot.pack.totalCredits,
                })}
              </Text>
            ) : slot.packOnly ? (
              <Text>{t('coach.slot.facts.packOnly')}</Text>
            ) : null}
            {slot.notes ? <Text>{slot.notes}</Text> : null}
            {!own ? (
              <Text>{t('coach.slot.notYours')}</Text>
            ) : (
              <>
                {actions?.waitingToStart ? <Text>{t('coach.slot.waitingToStart')}</Text> : null}
                {actions?.book ? (
                  <Button
                    label={t('coach.slot.actions.book')}
                    variant="primary"
                    disabled={pending || !online}
                    onPress={() => setPicker(true)}
                  />
                ) : null}
                {(Object.keys(SLOT_ACTIONS) as SlotAction[])
                  .filter((action) => actions?.[action])
                  .map((action) => (
                    <Button
                      key={action}
                      label={t(`coach.slot.actions.${action}`)}
                      disabled={pending || !online}
                      onPress={() => (action === 'cancel' ? setConfirmCancel(true) : apply(action))}
                    />
                  ))}
                {pending ? (
                  <Text accessibilityRole="progressbar">{t('coach.schedule.saving')}</Text>
                ) : null}
              </>
            )}
          </>
        ) : (
          <Text>{t('coach.slot.missingBody')}</Text>
        )}
      </SchedulePage>
      <MemberPicker
        open={picker}
        pending={pending}
        onClose={() => setPicker(false)}
        onSelect={select}
      />
      <Sheet
        open={confirmCancel}
        onClose={() => setConfirmCancel(false)}
        title={t('coach.slot.cancelSheet.title')}
        closeAccessibilityLabel={t('coach.common.close')}
      >
        <Text>
          {slot?.memberId
            ? t('coach.slot.cancelSheet.noteBooked', {
                name: slot.memberName ?? t('coach.slot.facts.member'),
              })
            : t('coach.slot.cancelSheet.noteOpen')}
        </Text>
        <Button
          label={t('coach.slot.cancelSheet.confirm')}
          disabled={pending || !online}
          onPress={() => apply('cancel')}
        />
        <Button label={t('coach.slot.cancelSheet.keep')} onPress={() => setConfirmCancel(false)} />
      </Sheet>
    </>
  );
}
