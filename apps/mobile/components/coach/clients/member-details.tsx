import { useState } from 'react';
import { Linking, View } from 'react-native';
import { Button, PersonRow, Surface, Text, TextField, spacing } from '@fit/ui-mobile';
import type { GetMemberResponse } from '@fit/types';
import { useAddMemberNote } from '../../../hooks/mutations/useCoachMutations';
import { ApiError } from '../../../lib/http/api-error';
import type { MessageKey } from '../../../lib/i18n/keys';
import { useI18n } from '../../../providers/I18nProvider';
import { formatMediumDate, formatTime } from '../../services/date-format';
import { trainerInitials } from '../../trainers/trainer-filters';
import { CoachNote, CoachRow } from '../ui';
import { ClientSessions } from './client-sessions';
import { Section } from './ui';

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

const dial = (phone: string) => `tel:${phone.replace(/[^+\d]/g, '')}`;

/** Why a note was refused, in the words the rest of the coach view uses. */
function noteErrorKey(error: unknown): MessageKey {
  if (!ApiError.is(error)) return 'coach.member.notes.error';
  if (error.code === 'BRANCH_SCOPE_UNASSIGNED') return 'coach.common.noBranchBody';
  if (['FORBIDDEN', 'BRANCH_FORBIDDEN', 'INSUFFICIENT_PERMISSION'].includes(error.code))
    return 'coach.common.noAccessBody';
  return 'coach.member.notes.error';
}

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
      <Surface tone="card">
        {bookings.map((booking) => (
          <CoachRow
            key={booking.id}
            title={booking.title}
            hint={when(booking.startsAt)}
            value={status(booking.status)}
          />
        ))}
      </Surface>
    );
  const emergency = [member.emergencyContactName, member.emergencyContactPhone]
    .map((value) => value?.trim() ?? '')
    .filter(Boolean)
    .join(' · ');
  const emergencyPhone = member.emergencyContactPhone?.trim() ?? '';
  return (
    <View style={{ gap: spacing[6] }}>
      <PersonRow
        name={member.name}
        initials={trainerInitials(member.name)}
        avatarSource={member.photoUrl ? { uri: member.photoUrl } : undefined}
        meta={`${t(`coach.member.standing.${member.kind}`)} · ${status(member.status)}`}
      />
      <Section title={t('coach.member.contact')}>
        <Surface tone="card">
          {member.phone ? (
            <CoachRow
              testID="coach-member-call"
              icon="phone"
              title={member.phone}
              hint={t('coach.member.phone')}
              onPress={() => contact(dial(member.phone ?? ''))}
            />
          ) : (
            <CoachRow icon="phone" title={t('coach.member.noPhone')} chevron={false} />
          )}
          {member.email ? (
            <CoachRow
              testID="coach-member-email"
              icon="mail"
              title={member.email}
              hint={t('coach.member.email')}
              onPress={() => contact(`mailto:${encodeURIComponent(member.email)}`)}
            />
          ) : (
            <CoachRow icon="mail" title={t('coach.member.noEmail')} chevron={false} />
          )}
        </Surface>
        {linkFailed ? <CoachNote>{t('coach.member.linkError')}</CoachNote> : null}
      </Section>
      <Section title={t('coach.member.membership')}>
        {plans.length === 0 ? (
          <Text color="textSecondary">{t('coach.member.noPlan')}</Text>
        ) : (
          <Surface tone="card">
            {plans.map((plan) => (
              <CoachRow
                key={plan.subscriptionId}
                title={plan.name}
                hint={
                  plan.upcoming
                    ? t('coach.member.startsOn', {
                        date: formatMediumDate(locale, plan.currentPeriodStart),
                      })
                    : t('coach.member.until', {
                        date: formatMediumDate(locale, plan.currentPeriodEnd),
                      })
                }
                value={plan.periodEnded ? t('coach.member.status.expired') : status(plan.status)}
              />
            ))}
          </Surface>
        )}
      </Section>
      <Section title={t('coach.member.health')}>
        <Surface tone="card">
          <CoachRow
            icon="shield"
            title={t('coach.member.medical')}
            hint={member.medicalNotes?.trim() || t('coach.member.noMedical')}
            hintLines={6}
          />
          {emergencyPhone ? (
            <CoachRow
              testID="coach-member-emergency"
              icon="phone"
              title={t('coach.member.emergency')}
              hint={emergency}
              onPress={() => contact(dial(emergencyPhone))}
            />
          ) : (
            <CoachRow
              icon="phone"
              title={t('coach.member.emergency')}
              hint={emergency || t('coach.member.noEmergency')}
            />
          )}
        </Surface>
      </Section>
      <ClientSessions memberId={member.id} />
      <Section title={t('coach.member.bookings')}>{renderBookings(upcoming)}</Section>
      <Section title={t('coach.member.recentBookings')}>{renderBookings(recent)}</Section>
      <Section title={t('coach.member.notes.title')}>
        {member.notes.length === 0 ? (
          <Text color="textSecondary">{t('coach.member.notes.empty')}</Text>
        ) : (
          <Surface tone="card" padding={4} style={{ gap: spacing[4] }}>
            {member.notes.map((item) => (
              <View key={item.id} style={{ gap: spacing[1] }}>
                <Text variant="bodyRegular">{item.body}</Text>
                <Text variant="caption" color="textSecondary">
                  {t('coach.member.notes.by', { author: item.author, date: when(item.createdAt) })}
                </Text>
              </View>
            ))}
          </Surface>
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
        {note.isError ? <CoachNote>{t(noteErrorKey(note.error))}</CoachNote> : null}
        {saved ? <CoachNote>{t('coach.member.notes.saved')}</CoachNote> : null}
        <Button
          testID="coach-member-save-note"
          label={t('coach.member.notes.add')}
          busyLabel={t('coach.member.notes.busy')}
          busy={note.isPending}
          disabled={!body.trim()}
          onPress={submit}
        />
      </Section>
    </View>
  );
}
