import { RefreshControl } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { AppBar, IconButton, Screen, Text } from '@fit/ui-mobile';
import { useCoachMember } from '../../../hooks/queries/useCoach';
import { ApiError } from '../../../lib/http/api-error';
import { useI18n } from '../../../providers/I18nProvider';
import { MemberDetails } from '../../../components/coach/clients/member-details';
import { Loading, QueryError } from '../../../components/coach/clients/ui';

export default function CoachMemberScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const memberId = typeof id === 'string' && id.trim() ? id : null;
  const member = useCoachMember(memberId);
  const { t } = useI18n();
  const router = useRouter();
  const missing =
    memberId === null || (ApiError.is(member.error) && member.error.code === 'NOT_FOUND');
  return (
    <Screen
      testID="coach-member-screen"
      keyboardAvoiding
      header={
        <AppBar
          title={t('coach.member.title')}
          leading={
            <IconButton
              icon="chevronLeft"
              variant="surface"
              accessibilityLabel={t('coach.common.back')}
              onPress={() => {
                if (router.canGoBack()) router.back();
                else router.replace('/coach/clients');
              }}
            />
          }
        />
      }
      refreshControl={
        <RefreshControl
          refreshing={member.isRefetching}
          onRefresh={() => {
            if (memberId) void member.refetch();
          }}
        />
      }
    >
      {missing ? (
        <>
          <Text variant="section">{t('coach.member.missingTitle')}</Text>
          <Text>{t('coach.member.missingBody')}</Text>
        </>
      ) : member.isError ? (
        <QueryError
          error={member.error}
          retry={() => {
            void member.refetch();
          }}
        />
      ) : member.isPending ? (
        <Loading />
      ) : (
        <MemberDetails key={member.data.id} member={member.data} />
      )}
    </Screen>
  );
}
