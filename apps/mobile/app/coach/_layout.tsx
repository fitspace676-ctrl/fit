import { Tabs, type BottomTabBarProps } from 'expo-router/js-tabs';
import { StackActions } from 'expo-router/react-navigation';
import { FloatingTabBar, type IconName } from '@fit/ui-mobile';
import { usePushRegistration } from '../../components/notifications/use-push-registration';
import { useCoachPushNavigation } from '../../components/coach/ui/use-coach-push-navigation';
import { useI18n } from '../../providers/I18nProvider';

export const unstable_settings = { initialRouteName: 'today' };
const tabs = ['today', 'schedule', 'clients', 'profile'] as const;
const icons: Record<(typeof tabs)[number], IconName> = {
  today: 'home',
  schedule: 'calendar',
  clients: 'users',
  profile: 'user',
};
function CoachTabBar({ state, navigation }: BottomTabBarProps) {
  const { t } = useI18n();
  return (
    <FloatingTabBar
      items={tabs.map((key) => ({
        key,
        icon: icons[key],
        accessibilityLabel: t(`coach.nav.${key}`),
      }))}
      activeKey={tabs.find((key) => key === state.routes[state.index]?.name) ?? 'today'}
      accessibilityLabel={t('coach.nav.primary')}
      onSelect={(key) => {
        const route = state.routes.find((item) => item.name === key);
        if (!route) return;
        const event = navigation.emit({
          type: 'tabPress',
          target: route.key,
          canPreventDefault: true,
        });
        if (event.defaultPrevented) return;
        if (route.state?.key && (route.state.index ?? 0) > 0) {
          navigation.dispatch({ ...StackActions.popToTop(), target: route.state.key });
        }
        navigation.navigate(route.name);
      }}
    />
  );
}
export default function CoachLayout() {
  usePushRegistration();
  useCoachPushNavigation();
  return (
    <Tabs screenOptions={{ headerShown: false }} tabBar={(props) => <CoachTabBar {...props} />}>
      <Tabs.Screen name="today" />
      <Tabs.Screen name="schedule" />
      <Tabs.Screen name="clients" />
      <Tabs.Screen name="profile" />
    </Tabs>
  );
}
