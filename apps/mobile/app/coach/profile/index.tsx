import { Pressable, View } from 'react-native';
import { useRouter } from 'expo-router';
import { Icon, Surface, Text, spacing } from '@fit/ui-mobile';
import appJson from '../../../app.json';
import {
  CoachError,
  CoachLoading,
  CoachRow,
  CoachScreen,
  CoachSection,
} from '../../../components/coach/ui';
import { ProfilePhoto } from '../../../components/profile/profile-photo';
import { SignOutSection } from '../../../components/settings/sign-out-section';
import { useMyProfile } from '../../../hooks/queries/useAccount';
import { useUnreadCount } from '../../../hooks/queries/useNotifications';
import { signOut } from '../../../lib/auth/session';
import { useI18n } from '../../../providers/I18nProvider';

const APP_VERSION = appJson.expo.version;

export default function CoachProfile() {
  const { t, locale, localeNames } = useI18n();
  const router = useRouter();
  const profile = useMyProfile();
  const unread = useUnreadCount();
  const unreadCount = unread.data?.unread ?? 0;
  const name = profile.data?.profile.name?.trim() ?? '';
  const phone = profile.data?.profile.phone?.trim() ?? '';
  const trainer = t('settings.account.roles.TRAINER');
  const retry = () => {
    void profile.refetch();
    void unread.refetch();
  };
  return (
    <CoachScreen
      title={t('coach.profile.title')}
      testID="coach-profile"
      refreshing={profile.isRefetching}
      onRefresh={retry}
    >
      {profile.error ? (
        <CoachError error={profile.error} onRetry={retry} />
      ) : profile.isPending ? (
        <CoachLoading height={88} />
      ) : (
        <Surface tone="card" radius="container" padding={4}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing[4] }}>
            <ProfilePhoto name={name} photoUrl={profile.data.profile.photoUrl} />
            <Pressable
              testID="coach-profile-identity"
              accessibilityRole="button"
              accessibilityLabel={name || trainer}
              accessibilityHint={t('coach.profile.edit')}
              onPress={() => router.push('/coach/profile/edit')}
              style={({ pressed }) => ({
                flex: 1,
                minWidth: 0,
                flexDirection: 'row',
                alignItems: 'center',
                gap: spacing[2],
                opacity: pressed ? 0.6 : 1,
              })}
            >
              <View style={{ flex: 1, minWidth: 0, gap: spacing[1] }}>
                <Text variant="heading" numberOfLines={2}>
                  {name || trainer}
                </Text>
                {phone ? (
                  <Text variant="bodySmall" color="textSecondary">
                    {phone}
                  </Text>
                ) : null}
                <Text variant="caption" color="textSecondary">
                  {t('coach.profile.signedInAs', { role: trainer })}
                </Text>
              </View>
              <Icon name="chevronRight" size={16} color="iconDisabled" />
            </Pressable>
          </View>
        </Surface>
      )}
      <CoachSection title={t('coach.profile.account')} />
      <Surface tone="card">
        <CoachRow
          icon="user"
          title={t('coach.profile.edit')}
          testID="coach-profile-edit"
          onPress={() => router.push('/coach/profile/edit')}
        />
        <CoachRow
          icon="lock"
          title={t('coach.profile.password')}
          testID="coach-profile-password"
          onPress={() => router.push('/coach/profile/password')}
        />
        <CoachRow
          icon="clock"
          title={t('coach.profile.hours')}
          testID="coach-profile-hours"
          onPress={() => router.push('/coach/profile/hours')}
        />
      </Surface>
      <CoachSection title={t('coach.profile.preferences')} />
      <Surface tone="card">
        <CoachRow
          icon="bell"
          title={t('coach.profile.notifications')}
          testID="coach-profile-notifications"
          {...(unreadCount > 0 ? { value: String(unreadCount) } : {})}
          onPress={() => router.push('/coach/profile/notifications')}
        />
        <CoachRow
          icon="globe"
          title={t('coach.profile.language')}
          testID="coach-profile-language"
          value={localeNames[locale]}
          onPress={() => router.push('/coach/profile/language')}
        />
      </Surface>
      <Surface tone="card">
        <SignOutSection onSignOut={signOut} testID="coach-sign-out" />
      </Surface>
      <Text variant="caption" color="textSecondary" style={{ textAlign: 'center' }}>
        {t('coach.profile.version', { version: APP_VERSION })}
      </Text>
    </CoachScreen>
  );
}
