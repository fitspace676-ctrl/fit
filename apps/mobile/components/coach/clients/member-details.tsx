import { useState } from 'react';
import { Linking, View } from 'react-native';
import { Button, PersonRow, Text, TextField, spacing } from '@fit/ui-mobile';
import type { GetMemberResponse } from '@fit/types';
import { useAddMemberNote } from '../../../hooks/mutations/useCoachMutations';
import { ApiError } from '../../../lib/http/api-error';
import type { MessageKey } from '../../../lib/i18n/keys';
import { useI18n } from '../../../providers/I18nProvider';
import { formatMediumDate, formatTime } from '../../services/date-format';
import { trainerInitials } from '../../trainers/trainer-filters';
import { QueryError, Section } from './ui';

const STATUS: Readonly<Record<string, MessageKey>> = {
  ACTIVE: 'coach.member.status.active',
  INVITED: 'coach.member.status.invited',
  SUSPENDED: 'coach.member.status.suspended',
  FROZEN: 'coach.member.status.frozen',
  CANCELLED: 'coach.member.status.cancelled',
  CANCELED: 'coach.member.status.cancelled',
  EXPIRED: 'coach.member.status.expired',
  TRIALING: 'coach.member.status.trial',
  BOOKED: 'coach.member.status.booked',
  CONFIRMED: 'coach.member.status.booked',
  ATTENDED: 'coach.member.status.attended',
  COMPLETED: 'coach.member.status.completed',
  NO_SHOW: 'coach.member.status.noShow',
  WAITLISTED: 'coach.member.status.waitlisted',
};

/** Explicit display allowlist: never spread the member response into a generic detail renderer.
 * Financial fields also occur inside currentPlan and recentActivity, so neither is dumped.
 */
export function MemberDetails({ member }: { member: GetMemberResponse }) {
  const { t, locale } = useI18n();
  const note = useAddMemberNote();
  const [body, setBody] = useState('');
  const [saved, setSaved] = useState(false);
  const [linkFailed, setLinkFailed] = useState(false);
  const now = Date.now();
  const upcoming = member.bookings
    .filter((item) => Date.parse(item.startsAt) >= now)
    .sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt));
  const recent = member.bookings
    .filter((item) => Date.parse(item.startsAt) < now)
    .sort((a, b) => Date.parse(b.startsAt) - Date.parse(a.startsAt));
  const plans =
    member.currentPlans.length > 0
      ? member.currentPlans
      : member.currentPlan
        ? [member.currentPlan]
        : [];
  const status = (value: string) => t(STATUS[value] ?? 'coach.member.status.unknown');
  const when = (iso: string) => `${formatMediumDate(locale, iso)} · ${formatTime(locale, iso)}`;
  const contact = (url: string) => {
    setLinkFailed(false);
    void Linking.openURL(url).catch(() => setLinkFailed(true));
  };
  const submit = () => {
    const value = body.trim();
    if (!value || note.isPending) return;
    setSaved(false);
    note.mutate(
      { id: member.id, body: value },
      {
        onSuccess: () => {
          setBody('');
          setSaved(true);
        },
      },
    );
  };
  const renderBookings = (bookings: GetMemberResponse['bookings']) =>
    bookings.length === 0 ? (
      <Text color="textSecondary">{t('coach.member.noBookings')}</Text>
    ) : (
      bookings.map((booking) => (
        <View key={booking.id} style={{ gap: spacing[1] }}>
          <Text>{booking.title}</Text>
          <Text variant="caption" color="textSecondary">
            {when(booking.startsAt)} · {status(booking.status)}
          </Text>
        </View>
      ))
    );
  return (
    <View style={{ gap: spacing[6] }}>
      <PersonRow
        name={member.name}
        initials={trainerInitials(member.name)}
        avatarSource={member.photoUrl ? { uri: member.photoUrl } : undefined}
        meta={t(`coach.member.standing.${member.kind}`)}
      />
      <Section title={t('coach.member.contact')}>
        {member.phone ? (
          <Button
            testID="coach-member-call"
            label={member.phone}
            onPress={() => contact(`tel:${member.phone?.replace(/[^+\d]/g, '')}`)}
          />
        ) : (
          <Text color="textSecondary">{t('coach.member.noPhone')}</Text>
        )}
        {member.email ? (
          <Button
            testID="coach-member-email"
            label={member.email}
            onPress={() => contact(`mailto:${encodeURIComponent(member.email)}`)}
          />
        ) : (
          <Text color="textSecondary">{t('coach.member.noEmail')}</Text>
        )}
        {linkFailed && <Text accessibilityLiveRegion="polite">{t('coach.member.linkError')}</Text>}
      </Section>
      <Section title={t('coach.member.membership')}>
        <Text>{status(member.status)}</Text>
        {plans.length === 0 ? (
          <Text color="textSecondary">{t('coach.member.noPlan')}</Text>
        ) : (
          plans.map((plan) => (
            <View key={plan.subscriptionId} style={{ gap: spacing[1] }}>
              <Text>{plan.name}</Text>
              <Text color="textSecondary">
                {plan.upcoming
                  ? t('coach.member.startsOn', {
                      date: formatMediumDate(locale, plan.currentPeriodStart),
                    })
                  : plan.periodEnded
                    ? t('coach.member.status.expired')
                    : status(plan.status)}
              </Text>
              <Text variant="caption">
                {t('coach.member.until', { date: formatMediumDate(locale, plan.currentPeriodEnd) })}
              </Text>
            </View>
          ))
        )}
      </Section>
      <Section title={t('coach.member.bookings')}>{renderBookings(upcoming)}</Section>
      <Section title={t('coach.member.recentBookings')}>{renderBookings(recent)}</Section>
      {member.medicalNotes && (
        <Section title={t('coach.member.medical')}>
          <Text variant="bodyRegular">{member.medicalNotes}</Text>
        </Section>
      )}
      <Section title={t('coach.member.notes.title')}>
        {member.notes.length === 0 ? (
          <Text color="textSecondary">{t('coach.member.notes.empty')}</Text>
        ) : (
          member.notes.map((item) => (
            <View key={item.id} style={{ gap: spacing[1] }}>
              <Text variant="bodyRegular">{item.body}</Text>
              <Text variant="caption" color="textSecondary">
                {t('coach.member.notes.by', { author: item.author, date: when(item.createdAt) })}
              </Text>
            </View>
          ))
        )}
        <TextField
          testID="coach-member-note"
          label={t('coach.member.notes.label')}
          placeholder={t('coach.member.notes.placeholder')}
          value={body}
          multiline
          maxLength={2000}
          onChangeText={(value) => {
            setBody(value);
            setSaved(false);
          }}
          disabled={note.isPending}
        />
        {note.isError &&
          (ApiError.is(note.error) &&
          ['BRANCH_SCOPE_UNASSIGNED', 'FORBIDDEN', 'BRANCH_FORBIDDEN'].includes(note.error.code) ? (
            <QueryError error={note.error} retry={submit} />
          ) : (
            <Text accessibilityLiveRegion="polite">{t('coach.member.notes.error')}</Text>
          ))}
        {saved && <Text accessibilityLiveRegion="polite">{t('coach.member.notes.saved')}</Text>}
        <Button
          testID="coach-member-save-note"
          label={t(note.isPending ? 'coach.member.notes.busy' : 'coach.member.notes.add')}
          disabled={!body.trim() || note.isPending}
          onPress={submit}
        />
      </Section>
    </View>
  );
}
