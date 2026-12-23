import { WEEKDAYS } from '@fit/types';
import { EmptyState, Surface, Text } from '@fit/ui-mobile';
import { CoachScreen, CoachRow } from '../../../components/coach/ui';
import { useCoachIdentity, useCoachAvailability } from '../../../hooks/queries/useCoach';
import { useI18n } from '../../../providers/I18nProvider';

export default function CoachHours() {
  const { t } = useI18n();
  const identity = useCoachIdentity();
  const id = identity.data?.trainerId ?? null;
  const hours = useCoachAvailability(id);
  return (
    <CoachScreen
      title={t('coach.profile.hoursScreen.title')}
      testID="coach-hours-screen"
      back="/coach/profile"
      loading={identity.isPending || (id !== null && hours.isPending)}
      error={identity.error ?? hours.error}
      refreshing={identity.isRefetching || hours.isRefetching}
      onRefresh={() => {
        void identity.refetch();
        if (id) void hours.refetch();
      }}
    >
      {!id ? (
        <EmptyState
          icon="user"
          title={t('coach.common.notLinkedTitle')}
          body={t('coach.common.notLinkedBody')}
        />
      ) : (
        <>
          <Text color="textSecondary">{t('coach.profile.hoursScreen.note')}</Text>
          <Surface tone="card">
            {WEEKDAYS.map((day) => {
              const entry = hours.data?.availability[day];
              const open = entry?.available === true && entry.windows.length > 0;
              return (
                <CoachRow
                  key={day}
                  testID={`coach-hours-${day}`}
                  title={t(`coach.profile.hoursScreen.days.${day}`)}
                  value={
                    open
                      ? entry.windows.map((window) => `${window.start}–${window.end}`).join(', ')
                      : t('coach.profile.hoursScreen.dayOff')
                  }
                />
              );
            })}
          </Surface>
        </>
      )}
    </CoachScreen>
  );
}
