import { Linking } from 'react-native';
import { useRouter } from 'expo-router';
import { Button, EmptyState, Surface, SwitchRow, Text } from '@fit/ui-mobile';
import { CoachScreen, CoachRow } from '../../../components/coach/ui';
import { syncPushPreference, useDevicePrefs } from '../../../components/notifications/device-prefs';
import { useNotifications } from '../../../hooks/queries/useNotifications';
import { useMarkNotificationsRead } from '../../../hooks/mutations/useNotificationMutations';
import { useSession } from '../../../hooks/useSession';
import { useI18n } from '../../../providers/I18nProvider';

export default function CoachNotifications() {
  const { t } = useI18n();
  const router = useRouter();
  const inbox = useNotifications();
  const read = useMarkNotificationsRead();
  const { userId } = useSession();
  const prefs = useDevicePrefs();
  const own = prefs.userId === userId;
  const items = (inbox.data?.data ?? []).filter((item) => item.category !== 'BILLING');
  return (
    <CoachScreen
      title={t('coach.profile.notifications')}
      back
      loading={inbox.isPending}
      error={inbox.error}
      refreshing={inbox.isRefetching}
      onRefresh={() => {
        void inbox.refetch();
        if (userId) void syncPushPreference(userId);
      }}
    >
      <SwitchRow
        label={t('notifications.mobile.push')}
        description={t('notifications.mobile.pushHint')}
        checked={own && prefs.push}
        disabled={!userId || prefs.busy || prefs.permission === 'unsupported'}
        onChange={(value) => {
          if (userId) void syncPushPreference(userId, value);
        }}
      />
      {own && prefs.permission === 'denied' ? (
        <Button
          label={t('notifications.mobile.openSettings')}
          onPress={() => {
            void Linking.openSettings().catch(() => undefined);
          }}
        />
      ) : null}
      {own && prefs.error ? <Text>{t('notifications.mobile.error')}</Text> : null}
      {read.error ? <Text>{t('coach.profile.notificationReadError')}</Text> : null}
      {!items.length ? (
        <EmptyState title={t('coach.profile.notificationsEmpty')} />
      ) : (
        <Surface tone="card">
          {items.map((item) => (
            <CoachRow
              key={item.id}
              title={item.title}
              hint={item.body}
              value={item.readAt ? '' : t('coach.profile.unread')}
              onPress={() => {
                if (!item.readAt) read.mutate({ ids: [item.id] });
                if (item.href === '/coach/schedule') router.push('/coach/schedule');
              }}
            />
          ))}
        </Surface>
      )}
    </CoachScreen>
  );
}
