import type { ReactNode } from 'react';
import { RefreshControl, View } from 'react-native';
import { useRouter } from 'expo-router';
import { Alert, AppBar, EmptyState, IconButton, Screen, Skeleton, spacing } from '@fit/ui-mobile';
import { useIsOnline } from '../../auth/use-online';
import { ApiError } from '../../../lib/http/api-error';
import { useI18n } from '../../../providers/I18nProvider';

// Keep the app's established row, pill and heading props across all coach screens.
export {
  ListRow as CoachRow,
  Pill as CoachStatus,
  SectionHeader as CoachSection,
} from '@fit/ui-mobile';

export function CoachError({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  const { t } = useI18n();
  const code = ApiError.is(error) ? error.code : null;
  const branch = code === 'BRANCH_SCOPE_UNASSIGNED';
  const forbidden = code === 'FORBIDDEN' || code === 'INSUFFICIENT_PERMISSION';
  return (
    <EmptyState
      testID={branch ? 'coach-no-branch' : 'coach-error'}
      icon="info"
      title={t(
        branch
          ? 'coach.common.noBranchTitle'
          : forbidden
            ? 'coach.common.noAccessTitle'
            : 'coach.common.loadError',
      )}
      {...(branch || forbidden
        ? { body: t(branch ? 'coach.common.noBranchBody' : 'coach.common.noAccessBody') }
        : {})}
      action={{ label: t('coach.common.retry'), onPress: onRetry }}
    />
  );
}

export interface CoachScreenProps {
  title: string;
  subtitle?: string;
  children?: ReactNode;
  loading?: boolean;
  error?: unknown;
  empty?: boolean;
  emptyTitle?: string;
  refreshing?: boolean;
  onRefresh: () => void;
  back?: boolean;
  testID?: string;
}

export function CoachScreen({
  title,
  subtitle,
  children,
  loading = false,
  error,
  empty = false,
  emptyTitle,
  refreshing = false,
  onRefresh,
  back = false,
  testID,
}: CoachScreenProps) {
  const { t } = useI18n();
  const router = useRouter();
  const online = useIsOnline();
  return (
    <Screen
      {...(testID ? { testID } : {})}
      header={
        <AppBar
          title={title}
          {...(subtitle ? { subtitle } : {})}
          {...(back
            ? {
                leading: (
                  <IconButton
                    icon="arrowLeft"
                    accessibilityLabel={t('coach.common.back')}
                    onPress={() => router.back()}
                  />
                ),
              }
            : {})}
        />
      }
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}
    >
      <View style={{ gap: spacing[4] }}>
        {online ? null : (
          <Alert
            testID="coach-offline"
            tone="warning"
            title={t('coach.common.offlineTitle')}
            body={t('coach.common.offlineBody')}
          />
        )}
        {error ? (
          <CoachError error={error} onRetry={onRefresh} />
        ) : loading ? (
          <Skeleton height={160} testID="coach-loading" />
        ) : empty ? (
          <EmptyState icon="calendar" title={emptyTitle ?? title} />
        ) : (
          children
        )}
      </View>
    </Screen>
  );
}
