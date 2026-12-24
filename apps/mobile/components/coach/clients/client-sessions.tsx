import { View } from 'react-native';
import { useRouter } from 'expo-router';
import { Surface, Text, spacing } from '@fit/ui-mobile';
import type { AdminServiceSession } from '@fit/types';
import { useOwnClientSessions } from '../../../hooks/queries/useCoach';
import { useI18n } from '../../../providers/I18nProvider';
import { formatMediumDate, formatTime } from '../../services/date-format';
import { coachServiceTitle } from '../schedule/model';
import { CoachError, CoachLoading, CoachRow } from '../ui';
import { Section } from './ui';

/** How many past sessions the page lists. */
const PAST_LIMIT = 10;

/**
 * What this client has with the signed-in coach: the packs and what is left on
 * them, the sessions ahead and the recent ones. The gym's classes are a section of
 * their own. Invoice amounts are in the response and are never shown to a coach.
 */
export function ClientSessions({ memberId }: { memberId: string }) {
  const { t, locale } = useI18n();
  const router = useRouter();
  const query = useOwnClientSessions(memberId);
  const now = Date.now();
  const sessions = query.data?.sessions ?? [];
  const ended = (row: AdminServiceSession) => Date.parse(row.endsAt) <= now;
  // Newest first from the API; what is ahead reads soonest first.
  const rows = [
    ...sessions.filter((row) => !ended(row)).reverse(),
    ...sessions.filter(ended).slice(0, PAST_LIMIT),
  ];
  const packs = query.data?.packs ?? [];
  return (
    <Section title={t('coach.member.sessions.title')}>
      {query.isError ? (
        <CoachError
          error={query.error}
          onRetry={() => {
            void query.refetch();
          }}
        />
      ) : query.isPending ? (
        <CoachLoading height={72} />
      ) : (
        <View style={{ gap: spacing[3] }}>
          {packs.length ? (
            <Surface tone="card">
              {packs.map((pack) => (
                <CoachRow
                  key={pack.id}
                  testID={`coach-client-pack-${pack.id}`}
                  icon="ticket"
                  title={pack.name}
                  titleLines={2}
                  hint={[
                    t('coach.slot.facts.leftOf', {
                      remaining: pack.remainingCredits,
                      total: pack.totalCredits,
                    }),
                    pack.expiresAt
                      ? t('coach.member.until', { date: formatMediumDate(locale, pack.expiresAt) })
                      : null,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                />
              ))}
            </Surface>
          ) : null}
          {rows.length ? (
            <Surface tone="card">
              {rows.map((row) => {
                const when = `${formatMediumDate(locale, row.startsAt)} · ${formatTime(locale, row.startsAt)}`;
                const service = coachServiceTitle(
                  { type: row.serviceType, name: row.serviceName, staffName: row.staffName },
                  t,
                );
                const status =
                  row.status === 'BOOKED' && ended(row)
                    ? t('coach.member.sessions.unmarked')
                    : t(`coach.schedule.slotStatus.${row.status}`);
                return (
                  <CoachRow
                    key={row.id}
                    testID={`coach-client-session-${row.id}`}
                    title={when}
                    hint={service}
                    value={status}
                    accessibilityLabel={`${when}, ${service}, ${status}`}
                    onPress={() =>
                      router.push({
                        pathname: '/coach/schedule/slot/[id]',
                        params: { id: row.id, startsAt: row.startsAt },
                      })
                    }
                  />
                );
              })}
            </Surface>
          ) : (
            <Text color="textSecondary">{t('coach.member.sessions.empty')}</Text>
          )}
        </View>
      )}
    </Section>
  );
}
