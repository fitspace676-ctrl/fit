// @fit/mobile — pause the membership. `mobile-profile.tsx:370-418`.
//
// ===========================================================================
// THE ALLOWANCE IS READ, NOT DISCOVERED AS A 400.
//
// `GET /me/subscription` carries `freezeDaysPerPeriod`, `freezeDaysUsed` and
// `freezeDaysRemaining` for exactly one reason, and `useSubscriptionMutations.ts`
// states it: "the sheet should disable the control rather than discover the
// plan's allowance as a 400". So the durations this sheet offers are narrowed
// to what the member can actually spend (`freezeRange` in `derive.ts`), and a
// plan with nothing left never opens the sheet at all — the button is absent
// from the block above it.
//
// ---------------------------------------------------------------------------
// FOUR THINGS THAT ARE NOT OBVIOUS.
//
//   1. **`startDate` is now, as an ISO instant.** `freezeSubscriptionSchema`
//      takes `z.string().datetime()`, not a calendar date, so a bare
//      `YYYY-MM-DD` is a 400. The pinned `now` the screen already holds is the
//      right value: a freeze the member asks for is a freeze that starts when
//      they ask.
//
//   2. **Any number of days, inside the range the server accepts.** A day
//      picker from `freezeRange` (`derive.ts`): at least one day and the gym's
//      minimum, at most the allowance left and the gym's maximum. A member with
//      a 7-day allowance can pause for 3 days and keep 4; a fixed ladder of
//      2 weeks / 1 month could not offer that. Resuming early gives the unused
//      days back (the API's `freezeDaysCharged`), so a long pick costs nothing.
//
//   3. **Shortcuts beside the picker.** 7 / 14 / 30 days and "everything left"
//      as one-tap `Chip`s, only the ones that fit; the picker is the real
//      control and the chips only set it. The sheet says the date the pause
//      ends, so the member reads the outcome, not just a number.
//
//   4. **This is a `Sheet`, and a screen may hold only one.** Two overlapping
//      `Modal`s flash black on iOS. The screens that mount this hold a single
//      `sheet: <name> | null`, never a boolean apiece.
//
// ---------------------------------------------------------------------------
// NO "CANCEL MEMBERSHIP" LIVES HERE EITHER. Freeze and cancel are adjacent in
// every product that has both, and only one of them is a member route on this
// API — see `membership-card.tsx`'s header and plan §7.

import { useEffect, useState } from 'react';
import { View } from 'react-native';
import type { MeSubscription } from '@fit/types';
import { Button, Chip, QtyStepper, Sheet, Text, spacing, useToast } from '@fit/ui-mobile';

import { useFreezeSubscription } from '../../hooks/mutations/useSubscriptionMutations';
import { formatMediumDate } from '../services/date-format';
import { useI18n } from '../../providers/I18nProvider';
import { freezeAllowance, freezeRange, freezeShortcuts, type FreezeShortcut } from './derive';

export interface FreezeSheetProps {
  open: boolean;
  onClose: () => void;
  /** The live subscription. `null` closes the sheet — there is nothing to freeze. */
  subscription: MeSubscription | null;
  /** Pinned "now". The freeze starts here. */
  now: Date;
  testID?: string;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** The freeze confirmation sheet. */
export function FreezeSheet({
  open,
  onClose,
  subscription,
  now,
  testID = 'freeze-sheet',
}: FreezeSheetProps) {
  const { t, locale } = useI18n();
  const toast = useToast();
  const freeze = useFreezeSubscription();

  const allowance = freezeAllowance(subscription);
  const range = freezeRange(subscription);
  const shortcuts = freezeShortcuts(range);
  const [days, setDays] = useState(0);

  // Opens on the shortest of the usual lengths that fits, so one tap pauses for a
  // sensible stretch and the picker is there for anything else.
  useEffect(() => {
    if (!open || range === null) return;
    setDays(shortcuts[0]?.days ?? range.min);
  }, [open, range?.min, range?.max]);

  if (subscription === null) return null;

  const picked = range === null ? null : Math.min(Math.max(days, range.min), range.max);
  const until = picked === null ? null : new Date(now.getTime() + picked * DAY_MS);
  const dayLabel = (count: number) =>
    t('member.profile.mobile.freezeSheet.optDays', { days: count });
  const shortcutLabel = (shortcut: FreezeShortcut) =>
    shortcut.key === null
      ? dayLabel(shortcut.days)
      : t(`member.profile.mobile.freezeSheet.${shortcut.key}`);

  function confirm() {
    if (picked === null || subscription === null || freeze.isPending) return;
    freeze.mutate(
      {
        subscriptionId: subscription.id,
        startDate: now.toISOString(),
        durationDays: picked,
      },
      {
        onSuccess: (response) => {
          toast.success(
            t('member.membership.freeze.frozenToast', {
              date: formatMediumDate(locale, response.frozenUntil),
            }),
          );
          onClose();
        },
        onError: () => {
          toast.error(t('member.membership.freeze.errGeneric'));
        },
      },
    );
  }

  return (
    <Sheet
      testID={testID}
      open={open}
      onClose={onClose}
      title={t('member.membership.freeze.modalTitle')}
      subtitle={t('member.profile.mobile.freezeSheet.subtitle')}
      closeAccessibilityLabel={t('member.membership.freeze.cancel')}
      footer={
        <Button
          testID={`${testID}-confirm`}
          label={
            picked === null
              ? t('member.membership.freeze.confirmFreeze')
              : t('member.profile.mobile.freezeSheet.confirm', { label: dayLabel(picked) })
          }
          icon="check"
          fullWidth
          busy={freeze.isPending}
          busyLabel={t('member.membership.freeze.working')}
          disabled={picked === null}
          onPress={confirm}
        />
      }
    >
      <View style={{ gap: spacing[4] }}>
        {range === null || picked === null ? (
          <Text variant="bodySmall" color="textSecondary">
            {allowance.offered
              ? t('member.membership.freeze.exhausted')
              : t('member.membership.freeze.notAvailable')}
          </Text>
        ) : (
          <>
            <View style={{ gap: spacing[2] }}>
              <Text variant="label" color="textSecondary">
                {t('member.membership.freeze.durationLabel')}
              </Text>
              <View
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: spacing[3],
                }}
              >
                <Text variant="title" testID={`${testID}-days`}>
                  {dayLabel(picked)}
                </Text>
                <QtyStepper
                  testID={`${testID}-stepper`}
                  value={picked}
                  min={range.min}
                  max={range.max}
                  disabled={freeze.isPending}
                  onChange={setDays}
                  labels={{
                    decrease: t('member.membership.freeze.durationLess'),
                    increase: t('member.membership.freeze.durationMore'),
                    value: t('member.membership.freeze.durationLabel'),
                  }}
                />
              </View>
              <Text variant="caption" color="textSecondary">
                {t('member.membership.freeze.range', { min: range.min, max: range.max })}
              </Text>
            </View>

            {shortcuts.length > 1 ? (
              <View
                style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing[2] }}
                testID={`${testID}-shortcuts`}
              >
                {shortcuts.map((shortcut) => (
                  <Chip
                    key={shortcut.days}
                    size="sm"
                    label={shortcutLabel(shortcut)}
                    selected={shortcut.days === picked}
                    disabled={freeze.isPending}
                    onPress={() => setDays(shortcut.days)}
                    testID={`${testID}-shortcut-${shortcut.days}`}
                  />
                ))}
              </View>
            ) : null}

            {until ? (
              <Text variant="body" testID={`${testID}-until`}>
                {t('member.membership.freeze.frozenUntil', {
                  date: formatMediumDate(locale, until.toISOString()),
                })}
              </Text>
            ) : null}
          </>
        )}

        <Text variant="bodySmall" color="textSecondary" testID={`${testID}-carryover`}>
          {t('member.profile.mobile.freezeSheet.carryover', { days: allowance.remaining })}
        </Text>

        <Text variant="caption" color="textSecondary">
          {t('member.membership.freeze.used', {
            used: allowance.used,
            total: allowance.perPeriod,
          })}
        </Text>
      </View>
    </Sheet>
  );
}
