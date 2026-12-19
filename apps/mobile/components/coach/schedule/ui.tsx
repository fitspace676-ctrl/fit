import type { ReactNode } from 'react';
import { RefreshControl, View } from 'react-native';
import { useRouter } from 'expo-router';
import { Button, Screen, Surface, Text, spacing } from '@fit/ui-mobile';
import { useI18n } from '../../../providers/I18nProvider';
import { useIsOnline } from '../../auth/use-online';
import { scheduleErrorKey } from './model';

export interface QueryState {
  isPending: boolean;
  isFetching: boolean;
  isError: boolean;
  error: unknown;
  refetch: () => Promise<unknown>;
}
export function SchedulePage({
  title,
  queries,
  children,
  back = true,
}: {
  title: string;
  queries: QueryState[];
  children: ReactNode;
  back?: boolean;
}) {
  const { t } = useI18n();
  const router = useRouter();
  const online = useIsOnline();
  const failed = queries.find((query) => query.isError);
  const pending = queries.some((query) => query.isPending);
  const refresh = () => {
    void Promise.all(queries.map((query) => query.refetch()));
  };
  return (
    <Screen
      refreshControl={
        <RefreshControl
          refreshing={queries.some((query) => query.isFetching) && !pending}
          onRefresh={refresh}
        />
      }
    >
      <View style={{ gap: spacing[4], paddingVertical: spacing[4] }}>
        {back ? (
          <Button
            label={t('coach.common.back')}
            onPress={() => (router.canGoBack() ? router.back() : router.replace('/coach/schedule'))}
          />
        ) : null}
        <Text variant="heading" accessibilityRole="header">
          {title}
        </Text>
        {!online ? <Text accessibilityRole="alert">{t('coach.schedule.offline')}</Text> : null}
        {failed ? (
          <>
            <Text accessibilityRole="alert">{t(scheduleErrorKey(failed.error))}</Text>
            <Button label={t('coach.common.retry')} onPress={refresh} />
          </>
        ) : pending ? (
          <Text accessibilityRole="progressbar">{t('coach.schedule.loading')}</Text>
        ) : (
          children
        )}
      </View>
    </Screen>
  );
}

export function Block({ children }: { children: ReactNode }) {
  return (
    <Surface padding={4} style={{ gap: spacing[3] }}>
      {children}
    </Surface>
  );
}
