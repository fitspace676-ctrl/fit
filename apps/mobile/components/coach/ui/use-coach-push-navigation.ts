import { useEffect } from 'react';
import { Platform } from 'react-native';
import { useRouter } from 'expo-router';
import * as Notifications from 'expo-notifications';

/** A coach notice carries a fixed app route, never an arbitrary external URL. */
export function useCoachPushNavigation() {
  const router = useRouter();
  useEffect(() => {
    if (Platform.OS === 'web') return;
    let active = true;
    const opened = new Set<string>();
    const open = (response: Notifications.NotificationResponse | null) => {
      if (!active || !response) return;
      const request = response.notification.request;
      if (request.content.data?.href !== '/coach/schedule' || opened.has(request.identifier))
        return;
      opened.add(request.identifier);
      router.push('/coach/schedule');
      void Notifications.clearLastNotificationResponseAsync().catch(() => undefined);
    };
    const subscription = Notifications.addNotificationResponseReceivedListener(open);
    void Notifications.getLastNotificationResponseAsync()
      .then(open)
      .catch(() => undefined);
    return () => {
      active = false;
      subscription.remove();
    };
  }, [router]);
}
