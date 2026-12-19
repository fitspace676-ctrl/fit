import { useRouter } from 'expo-router';
import { Skeleton, Surface } from '@fit/ui-mobile';
import { CoachScreen, CoachRow, CoachError } from '../../../components/coach/ui';
import { ProfilePhoto } from '../../../components/profile/profile-photo';
import { SignOutSection } from '../../../components/settings/sign-out-section';
import { useMyProfile } from '../../../hooks/queries/useAccount';
import { signOut } from '../../../lib/auth/session';
import { useI18n } from '../../../providers/I18nProvider';

export default function CoachProfile() {
  const { t } = useI18n();
  const router = useRouter();
  const profile = useMyProfile();
  return (
    <CoachScreen
      title={t('coach.profile.title')}
      refreshing={profile.isRefetching}
      onRefresh={() => {
        void profile.refetch();
      }}
    >
      {profile.error ? (
        <CoachError
          error={profile.error}
          onRetry={() => {
            void profile.refetch();
          }}
        />
      ) : profile.isPending ? (
        <Skeleton height={160} />
      ) : null}
      {profile.data && !profile.error ? (
        <>
          <ProfilePhoto
            name={profile.data.profile.name ?? ''}
            photoUrl={profile.data.profile.photoUrl}
          />
          <CoachRow
            title={profile.data.profile.name ?? ''}
            hint={profile.data.profile.phone ?? ''}
          />
        </>
      ) : null}
      <Surface tone="card">
        <CoachRow
          title={t('coach.profile.edit')}
          onPress={() => router.push('/coach/profile/edit')}
        />
        <CoachRow
          title={t('coach.profile.password')}
          onPress={() => router.push('/coach/profile/password')}
        />
        <CoachRow
          title={t('coach.profile.language')}
          onPress={() => router.push('/coach/profile/language')}
        />
        <CoachRow
          title={t('coach.profile.notifications')}
          onPress={() => router.push('/coach/profile/notifications')}
        />
        <CoachRow
          title={t('coach.profile.hours')}
          onPress={() => router.push('/coach/profile/hours')}
        />
        <SignOutSection onSignOut={signOut} />
      </Surface>
    </CoachScreen>
  );
}
