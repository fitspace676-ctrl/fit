import { AppBar, Screen, Text, Surface } from '@fit/ui-mobile';
import { SignOutSection } from '../components/settings/sign-out-section';
import { signOut } from '../lib/auth/session';
import { useI18n } from '../providers/I18nProvider';

export default function StaffNotice() {
  const { t } = useI18n();
  return (
    <Screen
      testID="staff-notice"
      reserveTabBar={false}
      header={<AppBar title={t('coach.staffNotice.title')} />}
    >
      <Text>{t('coach.staffNotice.bodyNoRole')}</Text>
      <Surface tone="card">
        <SignOutSection onSignOut={signOut} testID="staff-sign-out" />
      </Surface>
    </Screen>
  );
}
