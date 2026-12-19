import { useEffect, useState } from 'react';
import { RefreshControl, View } from 'react-native';
import { useRouter } from 'expo-router';
import { AppBar, Button, PersonRow, Screen, Text, TextField, spacing } from '@fit/ui-mobile';
import {
  useCoachClients,
  useCoachIdentity,
  useMemberSearch,
  MEMBER_SEARCH_MIN,
} from '../../../hooks/queries/useCoach';
import { useI18n } from '../../../providers/I18nProvider';
import { trainerInitials } from '../../../components/trainers/trainer-filters';
import { formatMediumDate, formatTime } from '../../../components/services/date-format';
import { Loading, QueryError, Section } from '../../../components/coach/clients/ui';

export default function ClientsScreen() {
  const { t, locale } = useI18n();
  const router = useRouter();
  const identity = useCoachIdentity();
  const clients = useCoachClients(identity.data?.trainerId ?? null);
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
    if (ready) void members.refetch();
  };
  const open = (id: string) => router.push({ pathname: '/coach/clients/[id]', params: { id } });
  return (
    <Screen
      testID="coach-clients-screen"
      header={<AppBar title={t('coach.clients.title')} eyebrow={t('coach.common.eyebrow')} />}
      refreshControl={
        <RefreshControl
          refreshing={identity.isRefetching || clients.isRefetching || members.isRefetching}
          onRefresh={refresh}
        />
      }
    >
      <View style={{ gap: spacing[6] }}>
        <Section title={t('coach.clients.mineTitle')}>
          {identity.isError ? (
            <QueryError
              error={identity.error}
              retry={() => {
                void identity.refetch();
              }}
            />
          ) : identity.isPending ? (
            <Loading />
          ) : !identity.data.trainerId ? (
            <Text>{t('coach.common.notLinkedBody')}</Text>
          ) : clients.isError ? (
            <QueryError
              error={clients.error}
              retry={() => {
                void clients.refetch();
              }}
            />
          ) : clients.isPending ? (
            <Loading />
          ) : clients.data.clients.length === 0 ? (
            <Text color="textSecondary">{t('coach.clients.mineEmpty')}</Text>
          ) : (
            clients.data.clients.map((client) => (
              <View key={client.memberId} style={{ gap: spacing[1] }}>
                <PersonRow
                  name={client.name}
                  initials={trainerInitials(client.name)}
                  meta={t(
                    client.sessionCount === 1
                      ? 'coach.clients.sessionsOne'
                      : 'coach.clients.sessions',
                    { count: client.sessionCount },
                  )}
                  accessibilityLabel={t('coach.clients.open', { name: client.name })}
                  onPress={() => open(client.memberId)}
                />
                <Text variant="caption" color="textSecondary">
                  {client.nextSessionAt
                    ? t('coach.clients.next', {
                        date: `${formatMediumDate(locale, client.nextSessionAt)} · ${formatTime(locale, client.nextSessionAt)}`,
                      })
                    : t('coach.clients.noNext')}
                </Text>
              </View>
            ))
          )}
        </Section>
        <Section title={t('coach.clients.search')}>
          <TextField
            testID="coach-member-search"
            label={t('coach.clients.search')}
            labelHidden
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
            <Loading />
          ) : members.isError ? (
            <QueryError
              error={members.error}
              retry={() => {
                void members.refetch();
              }}
            />
          ) : (
            <>
              {members.data.data.length === 0 ? (
                <Text>{t('coach.clients.empty')}</Text>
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
              <View style={{ gap: spacing[2] }}>
                {page > 1 && (
                  <Button
                    label={t('coach.clients.previous')}
                    onPress={() => setPage((value) => value - 1)}
                  />
                )}
                {page * members.data.limit < members.data.total && (
                  <Button
                    label={t('coach.clients.nextPage')}
                    onPress={() => setPage((value) => value + 1)}
                  />
                )}
              </View>
            </>
          )}
        </Section>
      </View>
    </Screen>
  );
}
