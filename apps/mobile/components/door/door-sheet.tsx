import { Linking, View } from 'react-native';
import { Button, Sheet, Text, spacing } from '@fit/ui-mobile';
import { DoorIllustration } from '../door/door-illustration';
import { useDoorOpening } from '../../hooks/useDoorOpening';
import { useI18n } from '../../providers/I18nProvider';
import { doorErrors } from './door-errors';
import { SwipeToOpen } from './swipe-to-open';

// Keep this component mounted when the sheet closes: its hook owns the request
// guard and cooldown across dismiss/reopen, from every tab.
export function DoorSheet({
  gymId,
  available,
  open,
  onClose,
}: {
  gymId: string;
  /** What the server says: `false` is "not here (yet)", `undefined` is "not known yet". */
  available: boolean | undefined;
  open: boolean;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const door = useDoorOpening(gymId);
  const opened = door.phase === 'opened';
  const busy = door.phase === 'locating' || door.phase === 'opening';
  const busyLabel = t(
    door.phase === 'locating' ? 'member.mobile.door.locating' : 'member.mobile.door.opening',
  );
  return (
    <Sheet
      open={open}
      onClose={onClose}
      title={t('member.mobile.door.open')}
      closeAccessibilityLabel={t('member.mobile.door.close')}
      testID="door-sheet"
    >
      <View style={{ alignItems: 'center', gap: spacing[3], paddingBottom: spacing[4] }}>
        <DoorIllustration size={180} opened={opened} testID="door-illustration" />
        <Text variant="heading" accessibilityRole="header" style={{ textAlign: 'center' }}>
          {t(opened ? 'member.mobile.door.opened' : 'member.mobile.door.title')}
        </Text>
        <Text variant="bodySmall" color="textSecondary" style={{ textAlign: 'center' }}>
          {t('member.mobile.door.sheetHint')}
        </Text>
        <View
          accessibilityLiveRegion="polite"
          style={{ minHeight: spacing[10], alignItems: 'center', gap: spacing[1] }}
        >
          <Text
            variant="bodySmall"
            color={door.error && available ? 'textRed' : opened ? 'success' : 'textSecondary'}
            style={{ textAlign: 'center' }}
          >
            {available === false
              ? t('member.mobile.door.notReady')
              : door.error
                ? t(doorErrors[door.error] ?? 'member.mobile.door.unknownOutcome')
                : busy
                  ? busyLabel
                  : t(opened ? 'member.mobile.door.recorded' : 'member.mobile.door.hint')}
          </Text>
          {door.remaining > 0 ? (
            <Text variant="caption">
              {t('member.mobile.door.wait', { seconds: door.remaining })}
            </Text>
          ) : null}
        </View>
        {door.error === 'permissionDenied' || door.error === 'servicesDisabled' ? (
          <Button
            label={t('member.mobile.door.settings')}
            onPress={() => {
              void Linking.openSettings().catch(() => undefined);
            }}
          />
        ) : null}
        <SwipeToOpen
          label={t(opened ? 'member.mobile.door.opened' : 'member.mobile.door.swipe')}
          busyLabel={busyLabel}
          state={door.phase}
          disabled={!open || !available || door.blocked || door.remaining > 0}
          onComplete={() => {
            void door.open();
          }}
          accessibilityHint={t('member.mobile.door.activateHint')}
          testID="door-swipe"
        />
      </View>
    </Sheet>
  );
}
