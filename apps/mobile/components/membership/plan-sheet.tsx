// Plans are bought through POST /checkout. Flitt approval activates the period;
// the next period is purchased manually. A plan still held is sold to follow the
// one running, and any plan may be bought today to start on a later day.

import { useOnlinePayments } from '../../hooks/useOnlinePayments';
import { usePaymentBrowser } from '../../hooks/usePaymentBrowser';
import { Fragment, useState } from 'react';
import { View } from 'react-native';
import {
  MAX_START_DAYS_AHEAD,
  membershipStartChoices,
  type MembershipStartChoice,
  type MeSubscription,
} from '@fit/types';
import {
  Button,
  EmptyState,
  ListRow,
  Segmented,
  Sheet,
  Skeleton,
  Text,
  spacing,
  useToast,
} from '@fit/ui-mobile';

import { useCreateCheckout } from '../../hooks/mutations/useCheckoutMutations';
import { useCatalogue } from '../../hooks/queries/useShop';
import { formatMoney } from '../services/money';
import { addDays, dayKey } from '../classes/schedule';
import { StartDateField } from '../checkout/start-date-field';
import { dayFromIso, deviceToday } from '../checkout/start-date';
import { formatMediumDate } from '../services/date-format';
import { planErrorKey } from './plan-errors';
import { planPeriodSuffix } from '../../lib/plan-period';
import { useI18n } from '../../providers/I18nProvider';

export interface PlanSheetProps {
  open: boolean;
  onClose: () => void;
  /** The memberships the member holds: marked, and what a new one may have to follow. */
  held: readonly MeSubscription[];
  testID?: string;
}

/** The plan chooser. */
export function PlanSheet({ open, onClose, held, testID = 'plan-sheet' }: PlanSheetProps) {
  const { t, locale } = useI18n();
  const toast = useToast();
  const payments = useOnlinePayments();
  const openPayment = usePaymentBrowser();
  const catalogue = useCatalogue();
  const enroll = useCreateCheckout();

  const [selected, setSelected] = useState<string | null>(null);
  /** The start the member picked; empty while the earliest possible one stands. */
  const [pickedStart, setPickedStart] = useState('');
  /** When it should begin, once the member says; the usual choice until then. */
  const [pickedChoice, setPickedChoice] = useState<MembershipStartChoice | null>(null);

  const plans = catalogue.data?.subscriptionPlans ?? [];
  const chosen = plans.find((plan) => plan.id === selected) ?? null;

  // Days on the device's calendar, like every date in the app (`start-date.ts`).
  const today = deviceToday();
  const latest = dayKey(addDays(dayFromIso(today) ?? new Date(), MAX_START_DAYS_AHEAD));
  const lastEnd = (of: readonly MeSubscription[]): string | null =>
    of
      .map((sub) => dayKey(new Date(sub.currentPeriodEnd)))
      .filter((day) => day >= today)
      .sort()
      .at(-1) ?? null;
  const samePlanUntil =
    chosen === null ? null : lastEnd(held.filter((sub) => sub.planId === chosen.id));
  const heldUntil = lastEnd(held);
  const earliest = samePlanUntil ?? today;
  const startChoices = membershipStartChoices({
    samePlan: samePlanUntil !== null,
    any: heldUntil !== null,
  });
  const startChoice = pickedChoice ?? startChoices[0] ?? 'NOW';
  const startDate =
    startChoice === 'NOW'
      ? today
      : startChoice === 'AFTER' && heldUntil !== null
        ? heldUntil
        : pickedStart === ''
          ? earliest
          : pickedStart;

  const dayText = (day: string) => formatMediumDate(locale, dayFromIso(day) ?? new Date());

  function confirm() {
    if (!payments.enabled || chosen === null || enroll.isPending) return;
    enroll.mutate(
      {
        productType: 'subscription',
        productId: chosen.id,
        ...(startChoice !== 'NOW' ? { startDate } : {}),
      },
      {
        onSuccess: (result) => {
          if (result.payment?.status === 'requires_action') {
            onClose();
            void openPayment(result.payment);
            return;
          }
          toast.success(
            t(
              startDate > today
                ? 'member.membership.plan.scheduledTitle'
                : 'member.membership.plan.startedTitle',
            ),
          );
          onClose();
        },
        onError: (error: unknown) => {
          toast.error(t(planErrorKey(error)));
        },
      },
    );
  }

  return (
    <Sheet
      testID={testID}
      open={open}
      onClose={onClose}
      title={t('member.membership.choosePlan')}
      subtitle={t('member.payment.planBody')}
      closeAccessibilityLabel={t('member.membership.plan.cancel')}
      footer={
        plans.length === 0 ? undefined : (
          <Button
            testID={`${testID}-confirm`}
            label={
              chosen === null
                ? t('member.membership.choosePlan')
                : t('member.membership.plan.start', { plan: chosen.name })
            }
            fullWidth
            disabled={!payments.enabled || chosen === null}
            busy={enroll.isPending}
            busyLabel={t('member.membership.plan.working')}
            onPress={confirm}
          />
        )
      }
    >
      <View style={{ gap: spacing[2] }}>
        {!payments.enabled ? <Text>{t('member.payment.frontDesk')}</Text> : null}
        {catalogue.isPending && catalogue.data === undefined ? (
          <View
            testID={`${testID}-loading`}
            accessible
            accessibilityLabel={t('member.membership.plan.loading')}
            style={{ gap: spacing[2] }}
          >
            <Skeleton height={64} radius={22} />
            <Skeleton height={64} radius={22} />
          </View>
        ) : null}

        {catalogue.isError ? (
          <EmptyState
            testID={`${testID}-error`}
            icon="info"
            title={t('member.membership.plan.error')}
            action={{
              label: t('billing.retry'),
              onPress: () => {
                // The one place a screen-level refetch is not available: this
                // sheet holds no query key of its own. `useCatalogue`'s key is
                // `queryKeys.catalogue(gymId)` and the membership screen
                // invalidates it — see `membership.tsx`'s `retryCatalogue`.
                onClose();
              },
              variant: 'secondary',
              testID: `${testID}-retry`,
            }}
          />
        ) : null}

        {!catalogue.isPending && !catalogue.isError && plans.length === 0 ? (
          <EmptyState
            testID={`${testID}-empty`}
            icon="card"
            title={t('member.membership.plan.none')}
            body={t('member.membership.plan.noneHint')}
          />
        ) : null}

        {plans.map((plan) => {
          const isCurrent = held.some((sub) => sub.planId === plan.id);
          const price = `${formatMoney(plan.priceAmount, plan.currency, locale)} ${planPeriodSuffix(
            {
              interval: plan.interval,
              intervalCount: plan.intervalCount ?? 1,
              oneTime: plan.oneTime ?? false,
            },
            t,
          )}`;
          return (
            <Fragment key={plan.id}>
              <ListRow
                testID={`${testID}-plan-${plan.id}`}
                title={plan.name}
                hint={plan.description === '' ? price : `${price} · ${plan.description}`}
                value={isCurrent ? t('member.membership.plan.current') : undefined}
                icon={selected === plan.id ? 'check' : 'card'}
                onPress={() => {
                  setSelected(plan.id);
                  setPickedStart('');
                  setPickedChoice(null);
                }}
                accessibilityLabel={`${plan.name}, ${price}${
                  isCurrent ? `, ${t('member.membership.plan.keep')}` : ''
                }`}
              />
              {chosen?.id === plan.id ? (
                <View style={{ gap: spacing[2] }}>
                  <Text variant="caption" color="textSecondary">
                    {t('member.membership.plan.startWhen')}
                  </Text>
                  <Segmented
                    testID={`${testID}-start-choice`}
                    label={t('member.membership.plan.startWhen')}
                    value={startChoice}
                    onChange={setPickedChoice}
                    labelLines={2}
                    disabled={enroll.isPending}
                    options={startChoices.map((choice) => ({
                      value: choice,
                      label: t(`member.membership.plan.startChoice.${choice}`),
                    }))}
                  />
                  {startChoice === 'DATE' ? (
                    <StartDateField
                      key={chosen.id}
                      testID={`${testID}-start`}
                      label={t('member.membership.plan.startDate')}
                      value={startDate}
                      onChange={setPickedStart}
                      policy={null}
                      window={{ min: earliest, max: latest }}
                      today={today}
                      invalid={false}
                      disabled={enroll.isPending}
                      {...(samePlanUntil !== null
                        ? {
                            hint: t('member.membership.plan.startHeld', {
                              date: dayText(samePlanUntil),
                            }),
                          }
                        : {})}
                    />
                  ) : heldUntil !== null ? (
                    <Text variant="caption" color="textSecondary">
                      {t('member.membership.plan.heldUntil', { date: dayText(heldUntil) })}
                    </Text>
                  ) : null}
                  {startDate > today ? (
                    <Text testID={`${testID}-starts-later`}>
                      {t('member.membership.plan.startsLater', { date: dayText(startDate) })}
                    </Text>
                  ) : null}
                </View>
              ) : null}
            </Fragment>
          );
        })}

        <Text variant="caption" color="textSecondary">
          {t('member.membership.plan.subtitle')}
        </Text>
      </View>
    </Sheet>
  );
}
