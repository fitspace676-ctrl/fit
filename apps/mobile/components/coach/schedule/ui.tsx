import type { ReactNode } from 'react';
import { View } from 'react-native';
import type { Href } from 'expo-router';
import { EmptyState, ListRow, Surface, spacing, type IconName } from '@fit/ui-mobile';
import { useI18n } from '../../../providers/I18nProvider';
import { CoachError, CoachScreen, isCoachRefusal } from '../ui';
import { scheduleErrorKey } from './model';

export interface QueryState {
  isPending: boolean;
  isFetching: boolean;
  isError: boolean;
  error: unknown;
  refetch: () => Promise<unknown>;
}

/**
 * The schedule's page: the coach shell's own screen (app bar, back chevron,
 * offline banner, skeleton) over a set of queries. A refusal (no branch, no
 * access) reads in the shell's words; any other failure in the schedule's, so a
 * removed class says so instead of "could not load".
 */
export function SchedulePage({
  title,
  subtitle,
  queries,
  children,
  back = '/coach/schedule',
  testID,
}: {
  title: string;
  subtitle?: string;
  queries: QueryState[];
  children: ReactNode;
  /** Where Back goes with no history. `false` on the tab's own root. */
  back?: Href | false;
  testID?: string;
}) {
  const { t } = useI18n();
  const failed = queries.find((query) => query.isError);
  const pending = queries.some((query) => query.isPending);
  const refresh = () => {
    void Promise.all(queries.map((query) => query.refetch()));
  };
  return (
    <CoachScreen
      title={title}
      {...(subtitle ? { subtitle } : {})}
      {...(back === false ? {} : { back })}
      {...(testID ? { testID } : {})}
      loading={pending && !failed}
      refreshing={queries.some((query) => query.isFetching) && !pending}
      onRefresh={refresh}
    >
      {failed ? (
        isCoachRefusal(failed.error) ? (
          <CoachError error={failed.error} onRetry={refresh} />
        ) : (
          <EmptyState
            testID="coach-schedule-error"
            icon="info"
            title={t(scheduleErrorKey(failed.error))}
            action={{ label: t('coach.common.retry'), onPress: refresh }}
          />
        )
      ) : (
        children
      )}
    </CoachScreen>
  );
}

/** A card of related content. */
export function Block({ children, testID }: { children: ReactNode; testID?: string }) {
  return (
    <Surface
      tone="card"
      radius="container"
      padding={4}
      style={{ gap: spacing[3] }}
      {...(testID ? { testID } : {})}
    >
      {children}
    </Surface>
  );
}

export interface Fact {
  icon: IconName;
  label: string;
  value: string;
}

/** A detail screen's facts: one card, one icon row per fact. */
export function Facts({ facts, testID }: { facts: readonly Fact[]; testID?: string }) {
  return (
    <Surface tone="card" {...(testID ? { testID } : {})}>
      {facts.map((fact) => (
        <ListRow
          key={fact.label}
          icon={fact.icon}
          title={fact.value}
          titleLines={3}
          hint={fact.label}
          accessibilityLabel={`${fact.label}: ${fact.value}`}
        />
      ))}
    </Surface>
  );
}

/** Buttons that share a row equally. */
export function ActionRow({ children }: { children: ReactNode }) {
  return <View style={{ flexDirection: 'row', gap: spacing[2] }}>{children}</View>;
}
