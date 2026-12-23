import { useLocalSearchParams } from 'expo-router';
import { EmptyState } from '@fit/ui-mobile';
import { useCoachMember } from '../../../hooks/queries/useCoach';
import { ApiError } from '../../../lib/http/api-error';
import { useI18n } from '../../../providers/I18nProvider';
import { MemberDetails } from '../../../components/coach/clients/member-details';
import { CoachScreen } from '../../../components/coach/ui';

/** The API's code for an unknown or removed member, plus the generic 404 fallback. */
const MISSING = new Set(['MEMBER_NOT_FOUND', 'NOT_FOUND']);

export default function CoachMemberScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const memberId = typeof id === 'string' && id.trim() ? id : null;
  const member = useCoachMember(memberId);
  const { t } = useI18n();
  const missing =
    memberId === null || (ApiError.is(member.error) && MISSING.has(member.error.code));
  return (
    <CoachScreen
      title={t('coach.member.title')}
      testID="coach-member-screen"
      back="/coach/clients"
      loading={!missing && member.isPending}
      error={missing ? undefined : member.error}
      refreshing={member.isRefetching}
      onRefresh={() => {
        if (memberId) void member.refetch();
      }}
    >
      {missing ? (
        <EmptyState
          testID="coach-member-missing"
          icon="user"
          title={t('coach.member.missingTitle')}
          body={t('coach.member.missingBody')}
        />
      ) : member.data ? (
        <MemberDetails key={member.data.id} member={member.data} />
      ) : null}
    </CoachScreen>
  );
}
