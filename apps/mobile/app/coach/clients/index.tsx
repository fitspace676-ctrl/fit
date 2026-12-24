import { useEffect, useState } from 'react';
import { View } from 'react-native';
import { useRouter } from 'expo-router';
import { Button, PersonRow, Text, TextField, spacing } from '@fit/ui-mobile';
import {
  useCoachClients,
  useCoachIdentity,
  useMemberSearch,
  useOwnClients,
  MEMBER_SEARCH_MIN,
} from '../../../hooks/queries/useCoach';
import { useI18n } from '../../../providers/I18nProvider';
import { trainerInitials } from '../../../components/trainers/trainer-filters';
import { formatMediumDate, formatTime } from '../../../components/services/date-format';
import { CoachError, CoachLoading, CoachScreen } from '../../../components/coach/ui';
import { Section } from '../../../components/coach/clients/ui';

export default function ClientsScreen() {
  const { t, locale } = useI18n();
  const router = useRouter();
  const identity = useCoachIdentity();
  const clients = useCoachClients(identity.data?.trainerId ?? null);
  // Someone who bought a pack is a client before their first booking.
  const own = useOwnClients();
  const counted = new Set(clients.data?.clients.map((client) => client.memberId));
  const packHolders = (own.data?.clients ?? []).filter(
    (client) => client.packs.length > 0 && !counted.has(client.memberId),
  );
  const [input, setInput] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  useEffect(() => {
    const timer = setTimeout(() => {
      setSearch(input.trim());
      setPage(1);
    }, 350);
    return () => clearTimeout(timer);
  }, [input]);
  // Hide old results immediately, including while a new term is debouncing.
  const ready = input.trim() === search && search.length >= MEMBER_SEARCH_MIN;
  const members = useMemberSearch(ready ? search : '', page);
  const refresh = () => {
    void identity.refetch();
    if (identity.data?.trainerId) void clients.refetch();
    void own.refetch();
    if (ready) void members.refetch();
  };
  const open = (id: string) => router.push({ pathname: '/coach/clients/[id]', params: { id } });
  return (
    <CoachScreen
      title={t('coach.clients.title')}
      testID="coach-clients-screen"
      refreshing={identity.isRefetching || clients.isRefetching || members.isRefetching}
      onRefresh={refresh}
    >
      <View style={{ gap: spacing[6] }}>
        <Section title={t('coach.clients.mineTitle')}>
          {identity.isError ? (
            <CoachError
              error={identity.error}
              onRetry={() => {
                void identity.refetch();
              }}
            />
          ) : identity.isPending ? (
            <CoachLoading height={72} />
          ) : !identity.data.trainerId ? (
            <Text color="textSecondary">{t('coach.common.notLinkedBody')}</Text>
          ) : clients.isError ? (
            <CoachError
              error={clients.error}
              onRetry={() => {
                void clients.refetch();
              }}
            />
          ) : clients.isPending ? (
            <CoachLoading height={72} />
          ) : clients.data.clients.length + packHolders.length === 0 ? (
            <Text color="textSecondary">{t('coach.clients.mineEmpty')}</Text>
          ) : (
            <>
              {clients.data.clients.map((client) => (
                <PersonRow
                  key={client.memberId}
                  name={client.name}
                  initials={trainerInitials(client.name)}
                  eyebrow={t(
                    client.sessionCount === 1
                      ? 'coach.clients.sessionsOne'
                      : 'coach.clients.sessions',
                    { count: client.sessionCount },
                  )}
                  meta={
                    client.nextSessionAt
                      ? t('coach.clients.next', {
                          date: `${formatMediumDate(locale, client.nextSessionAt)} · ${formatTime(locale, client.nextSessionAt)}`,
                        })
                      : t('coach.clients.noNext')
                  }
                  accessibilityLabel={t('coach.clients.open', { name: client.name })}
                  onPress={() => open(client.memberId)}
                />
              ))}
              {packHolders.map((client) => (
                <PersonRow
                  key={client.memberId}
                  name={client.name}
                  initials={trainerInitials(client.name)}
                  eyebrow={client.packs
                    .map((pack) =>
                      t('coach.slot.facts.leftOf', {
                        remaining: pack.remainingCredits,
                        total: pack.totalCredits,
                      }),
                    )
                    .join(' · ')}
                  meta={t('coach.clients.noNext')}
                  accessibilityLabel={t('coach.clients.open', { name: client.name })}
                  onPress={() => open(client.memberId)}
                />
              ))}
            </>
          )}
        </Section>
        <Section title={t('coach.clients.search')}>
          <TextField
            testID="coach-member-search"
            label={t('coach.clients.search')}
            labelHidden
            startIcon="search"
            placeholder={t('coach.clients.placeholder')}
            value={input}
            onChangeText={setInput}
            maxLength={100}
            autoCorrect={false}
            autoCapitalize="none"
            returnKeyType="search"
          />
          {input.trim().length < MEMBER_SEARCH_MIN ? (
            <Text color="textSecondary">{t('coach.clients.hint')}</Text>
          ) : !ready || members.isPending ? (
            <CoachLoading height={72} />
          ) : members.isError ? (
            <CoachError
              error={members.error}
              onRetry={() => {
                void members.refetch();
              }}
            />
          ) : (
            <>
              {members.data.data.length === 0 ? (
                <Text color="textSecondary">{t('coach.clients.empty')}</Text>
              ) : (
                members.data.data.map((member) => (
                  <PersonRow
                    key={member.id}
                    name={member.name}
                    initials={trainerInitials(member.name)}
                    avatarSource={member.photoUrl ? { uri: member.photoUrl } : undefined}
                    accessibilityLabel={t('coach.clients.open', { name: member.name })}
                    onPress={() => open(member.id)}
                  />
                ))
              )}
              {page > 1 || page * members.data.limit < members.data.total ? (
                <View style={{ flexDirection: 'row', gap: spacing[2] }}>
                  {page > 1 ? (
                    <Button
                      style={{ flex: 1 }}
                      variant="secondary"
                      label={t('coach.clients.previous')}
                      onPress={() => setPage((value) => value - 1)}
                    />
                  ) : null}
                  {page * members.data.limit < members.data.total ? (
                    <Button
                      style={{ flex: 1 }}
                      variant="secondary"
                      label={t('coach.clients.nextPage')}
                      onPress={() => setPage((value) => value + 1)}
                    />
                  ) : null}
                </View>
              ) : null}
            </>
          )}
        </Section>
      </View>
    </CoachScreen>
  );
}
