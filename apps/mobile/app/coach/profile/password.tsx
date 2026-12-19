import { useState } from 'react';
import { PASSWORD_MIN_LENGTH, PASSWORD_MAX_LENGTH } from '@fit/types';
import { Button, Text, TextField, useToast } from '@fit/ui-mobile';
import { CoachScreen } from '../../../components/coach/ui';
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
  return (
    <CoachScreen
      title={t('coach.profile.passwordScreen.title')}
      back
      onRefresh={() => mutation.reset()}
    >
      <Text>{t('coach.profile.passwordScreen.subtitle')}</Text>
      <TextField
        label={t('coach.profile.passwordScreen.current')}
        value={current}
        onChangeText={setCurrent}
        secureTextEntry
        autoCapitalize="none"
      />
      <TextField
        label={t('coach.profile.passwordScreen.next')}
        value={next}
        onChangeText={setNext}
        secureTextEntry
        autoCapitalize="none"
        maxLength={PASSWORD_MAX_LENGTH}
        hint={t('coach.profile.passwordScreen.hint', { min: PASSWORD_MIN_LENGTH })}
      />
      <TextField
        label={t('coach.profile.passwordScreen.confirm')}
        value={confirm}
        onChangeText={setConfirm}
        secureTextEntry
        autoCapitalize="none"
      />
      {error ? <Text>{error}</Text> : null}
      <Button
        label={t('coach.profile.passwordScreen.submit')}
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
