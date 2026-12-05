import { useCallback } from 'react';
import { Linking, View } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Button, Text, spacing } from '@fit/ui-mobile';
import { doorQueryKey, getMyDoor } from '../../lib/api/door';
import { useGymId } from '../../hooks/useActiveGym';
import { useDoorOpening } from '../../hooks/useDoorOpening';
import { useI18n } from '../../providers/I18nProvider';
import type { MessageKey } from '../../lib/i18n/keys';

const errors: Record<string, MessageKey> = {
  permissionDenied: 'member.mobile.door.permissionDenied',
  servicesDisabled: 'member.mobile.door.servicesDisabled',
  locationFailed: 'member.mobile.door.locationFailed',
  DOOR_DISABLED: 'member.mobile.door.disabled',
  DOOR_LOCATION_UNCONFIGURED: 'member.mobile.door.unconfigured',
  DOOR_MEMBERSHIP_INACTIVE: 'member.mobile.door.inactive',
  DOOR_TOO_FAR: 'member.mobile.door.tooFar',
  DOOR_LOCATION_INACCURATE: 'member.mobile.door.inaccurate',
  DOOR_RATE_LIMITED: 'member.mobile.door.rateLimited',
  DOOR_UNREACHABLE: 'member.mobile.door.unreachable',
  DOOR_INVALID_LOCATION: 'member.mobile.door.inaccurate',
  DOOR_UNAVAILABLE: 'member.mobile.door.unavailable',
  DOOR_CHECK_IN_FAILED: 'member.mobile.door.checkInFailed',
};

export function DoorButton() {
  const gymId = useGymId();
  return gymId ? <GymDoorButton key={gymId} gymId={gymId} /> : null;
}

function GymDoorButton({ gymId }: { gymId: string }) {
  const { t } = useI18n();
  const client = useQueryClient();
  const visibility = useQuery({
    queryKey: doorQueryKey(gymId),
    queryFn: ({ signal }) => getMyDoor(signal),
    retry: false,
    staleTime: 0,
  });
  useFocusEffect(
    useCallback(() => {
      void client.invalidateQueries({ queryKey: doorQueryKey(gymId) });
    }, [client, gymId]),
  );
  const door = useDoorOpening(gymId);
  if (!visibility.data?.visible || visibility.isError) return null;
  const busy = door.phase === 'locating' || door.phase === 'opening';
  return (
    <View style={{ gap: spacing[2] }} testID="home-door">
      <Button
        label={t(door.phase === 'opened' ? 'member.mobile.door.opened' : 'member.mobile.door.open')}
        variant="primary"
        size="lg"
        fullWidth
        busy={busy}
        busyLabel={t(
          door.phase === 'locating' ? 'member.mobile.door.locating' : 'member.mobile.door.opening',
        )}
        disabled={door.blocked || door.remaining > 0}
        onPress={() => {
          void door.open();
        }}
        accessibilityHint={t('member.mobile.door.hint')}
        testID="door-open"
      />
      <Text variant="caption" accessibilityLiveRegion="polite">
        {door.error
          ? t(errors[door.error] ?? 'member.mobile.door.unknownOutcome')
          : t(door.phase === 'opened' ? 'member.mobile.door.recorded' : 'member.mobile.door.hint')}
      </Text>
      {door.remaining > 0 ? (
        <Text variant="caption">{t('member.mobile.door.wait', { seconds: door.remaining })}</Text>
      ) : null}
      {door.error === 'permissionDenied' || door.error === 'servicesDisabled' ? (
        <Button
          label={t('member.mobile.door.settings')}
          onPress={() => {
            void Linking.openSettings().catch(() => undefined);
          }}
        />
      ) : null}
    </View>
  );
}
