import { WEEKDAYS } from '@fit/types';
import { EmptyState, Text } from '@fit/ui-mobile';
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
      back
      loading={identity.isPending || (id !== null && hours.isPending)}
      error={identity.error ?? hours.error}
      refreshing={identity.isRefetching || hours.isRefetching}
      onRefresh={() => {
        void identity.refetch();
        if (id) void hours.refetch();
      }}
    >
      <Text>{t('coach.profile.hoursScreen.note')}</Text>
      {!id ? (
        <EmptyState
          title={t('coach.common.notLinkedTitle')}
          body={t('coach.common.notLinkedBody')}
        />
      ) : (
        WEEKDAYS.map((day) => {
          const entry = hours.data?.availability[day];
          return (
            <CoachRow
              key={day}
              title={t(`coach.profile.hoursScreen.days.${day}`)}
              hint={
                entry?.available
                  ? entry.windows.map((window) => `${window.start} – ${window.end}`).join(', ')
                  : t('coach.profile.hoursScreen.dayOff')
              }
            />
          );
        })
      )}
    </CoachScreen>
  );
}
