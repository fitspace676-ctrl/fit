import type { ReactNode } from 'react';
import { RefreshControl, View } from 'react-native';
import { useRouter, type Href } from 'expo-router';
import {
  Alert,
  AppBar,
  EmptyState,
  IconButton,
  InlineNote,
  Screen,
  Skeleton,
  spacing,
} from '@fit/ui-mobile';
import { useIsOnline } from '../../auth/use-online';
import { ApiError } from '../../../lib/http/api-error';
import { useI18n } from '../../../providers/I18nProvider';

// Keep the app's established row, pill and heading props across all coach screens.
export {
  ListRow as CoachRow,
  Pill as CoachStatus,
  SectionHeader as CoachSection,
} from '@fit/ui-mobile';
export { AgendaCard } from './agenda-card';

const NO_ACCESS = new Set(['FORBIDDEN', 'INSUFFICIENT_PERMISSION', 'BRANCH_FORBIDDEN']);

/** The codes CoachError explains in words of their own rather than as a load failure. */
export function isCoachRefusal(error: unknown): boolean {
  return (
    ApiError.is(error) && (error.code === 'BRANCH_SCOPE_UNASSIGNED' || NO_ACCESS.has(error.code))
  );
}

export function CoachError({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  const { t } = useI18n();
  const code = ApiError.is(error) ? error.code : null;
  const branch = code === 'BRANCH_SCOPE_UNASSIGNED';
  const forbidden = code !== null && NO_ACCESS.has(code);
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

/** The one loading placeholder every coach screen and section shows. */
export function CoachLoading({ height = 160 }: { height?: number }) {
  const { t } = useI18n();
  return (
    <View
      accessible
      accessibilityLabel={t('coach.clients.loading')}
      accessibilityLiveRegion="polite"
    >
      <Skeleton height={height} radius="page" testID="coach-loading" />
    </View>
  );
}

/** A form's message under its fields: a refusal, a validation problem or a save failure. */
export function CoachNote({ children, testID }: { children: string; testID?: string }) {
  return (
    <InlineNote icon="info" live {...(testID ? { testID } : {})}>
      {children}
    </InlineNote>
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
  /** Without it the screen has no pull-to-refresh (forms, the language list). */
  onRefresh?: () => void;
  /**
   * Shows a back button. The value is where it goes when there is nothing to go
   * back to inside the app — a deep link, a push tap, or a web reload.
   */
  back?: Href;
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
  back,
  testID,
}: CoachScreenProps) {
  const { t } = useI18n();
  const router = useRouter();
  const online = useIsOnline();
  return (
    <Screen
      keyboardAvoiding
      {...(testID ? { testID } : {})}
      header={
        <AppBar
          title={title}
          {...(subtitle ? { subtitle } : {})}
          {...(back === undefined
            ? { eyebrow: t('coach.common.eyebrow') }
            : {
                leading: (
                  <IconButton
                    icon="chevronLeft"
                    variant="surface"
                    testID="coach-back"
                    accessibilityLabel={t('coach.common.back')}
                    onPress={() => {
                      if (router.canGoBack()) router.back();
                      else router.replace(back);
                    }}
                  />
                ),
              })}
        />
      }
      {...(onRefresh
        ? { refreshControl: <RefreshControl refreshing={refreshing} onRefresh={onRefresh} /> }
        : {})}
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
          <CoachError error={error} onRetry={() => onRefresh?.()} />
        ) : loading ? (
          <CoachLoading />
        ) : empty ? (
          <EmptyState icon="calendar" title={emptyTitle ?? title} />
        ) : (
          children
        )}
      </View>
    </Screen>
  );
}
