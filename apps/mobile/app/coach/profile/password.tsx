import { useState } from 'react';
import { PASSWORD_MIN_LENGTH, PASSWORD_MAX_LENGTH } from '@fit/types';
import { View } from 'react-native';
import { Button, Text, TextField, spacing, useToast } from '@fit/ui-mobile';
import { CoachNote, CoachScreen } from '../../../components/coach/ui';
import { useChangePassword } from '../../../hooks/mutations/useCoachMutations';
import { ApiError } from '../../../lib/http/api-error';
import { useI18n } from '../../../providers/I18nProvider';

export default function CoachPassword() {
  const { t } = useI18n();
  const toast = useToast();
  const mutation = useChangePassword();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState('');
  const reveal = {
    show: t('coach.profile.passwordScreen.show'),
    hide: t('coach.profile.passwordScreen.hide'),
  };
  return (
    <CoachScreen
      title={t('coach.profile.passwordScreen.title')}
      testID="coach-password-screen"
      back="/coach/profile"
    >
      <Text color="textSecondary">{t('coach.profile.passwordScreen.subtitle')}</Text>
      <View style={{ gap: spacing[3] }}>
        <TextField
          label={t('coach.profile.passwordScreen.current')}
          value={current}
          onChangeText={setCurrent}
          secureTextEntry
          revealLabels={reveal}
          autoCapitalize="none"
        />
        <TextField
          label={t('coach.profile.passwordScreen.next')}
          value={next}
          onChangeText={setNext}
          secureTextEntry
          revealLabels={reveal}
          autoCapitalize="none"
          maxLength={PASSWORD_MAX_LENGTH}
          hint={t('coach.profile.passwordScreen.hint', { min: PASSWORD_MIN_LENGTH })}
        />
        <TextField
          label={t('coach.profile.passwordScreen.confirm')}
          value={confirm}
          onChangeText={setConfirm}
          secureTextEntry
          revealLabels={reveal}
          autoCapitalize="none"
        />
      </View>
      {error ? <CoachNote testID="coach-password-error">{error}</CoachNote> : null}
      <Button
        testID="coach-password-submit"
        label={t('coach.profile.passwordScreen.submit')}
        busyLabel={t('coach.profile.passwordScreen.busy')}
        busy={mutation.isPending}
        onPress={() => {
          const key = !current
            ? 'currentRequired'
            : next.length < PASSWORD_MIN_LENGTH
              ? 'tooShort'
              : next !== confirm
                ? 'mismatch'
                : next === current
                  ? 'same'
                  : null;
          if (key) {
            setError(t(`coach.profile.passwordScreen.errors.${key}`, { min: PASSWORD_MIN_LENGTH }));
            return;
          }
          setError('');
          mutation.mutate(
            { currentPassword: current, password: next },
            {
              onSuccess: () => {
                setCurrent('');
                setNext('');
                setConfirm('');
                toast.success(t('coach.profile.passwordScreen.saved'));
              },
              onError: (reason) =>
                setError(
                  t(
                    ApiError.is(reason) && reason.code === 'RATE_LIMITED'
                      ? 'coach.profile.passwordScreen.errors.rateLimited'
                      : ApiError.is(reason) && reason.code === 'INVALID_CREDENTIALS'
                        ? 'coach.profile.passwordScreen.errors.wrongCurrent'
                        : ApiError.is(reason) && reason.code === 'PASSWORD_INVALID'
                          ? 'coach.profile.passwordScreen.errors.invalid'
                          : 'coach.profile.passwordScreen.errors.generic',
                  ),
                ),
            },
          );
        }}
      />
    </CoachScreen>
  );
}
