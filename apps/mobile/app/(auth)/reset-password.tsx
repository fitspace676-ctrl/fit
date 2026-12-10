// Complete either an emailed token or a phone/SMS code through the same session owner.
import { loginIdentifier } from '@fit/types';
import { Alert as Advisory, Button, EmptyState, spacing } from '@fit/ui-mobile';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useEffect, useState } from 'react';
import { View } from 'react-native';

import { AuthScreen } from '../../components/auth/auth-screen';
import { authErrorKey } from '../../components/auth/auth-error';
import { AuthField } from '../../components/auth/field';
import { CoolDownNotice, OfflineNotice } from '../../components/auth/notices';
import { coolDownSecondsFor, useCoolDown } from '../../components/auth/use-cool-down';
import { useIsOnline } from '../../components/auth/use-online';
import { completePasswordReset, requestPasswordReset } from '../../lib/auth/session';
import type { MessageKey } from '../../lib/i18n/keys';
import { useI18n } from '../../providers/I18nProvider';

/** `?token=` may arrive absent, empty, or (from a malformed link) repeated. */
function firstToken(raw: string | string[] | undefined): string | null {
  const value = Array.isArray(raw) ? raw[0] : raw;
  const trimmed = value?.trim();
  return trimmed === undefined || trimmed.length === 0 ? null : trimmed;
}

export default function ResetPasswordScreen() {
  const { t } = useI18n();
  const router = useRouter();
  const params = useLocalSearchParams<{
    token?: string | string[];
    phone?: string | string[];
    gymSlug?: string | string[];
  }>();
  const token = firstToken(params.token);
  const phoneIdentifier = loginIdentifier(firstToken(params.phone) ?? '');
  const phone = token === null && 'phone' in phoneIdentifier ? phoneIdentifier.phone : null;
  const gymSlug = firstToken(params.gymSlug);
  const phoneRequest = phone === null ? null : { phone, ...(gymSlug ? { gymSlug } : {}) };

  const online = useIsOnline();
  const coolDown = useCoolDown();

  const resendCoolDown = useCoolDown();
  const { start: startResendCoolDown } = resendCoolDown;
  useEffect(() => {
    if (phone !== null) startResendCoolDown(60);
  }, [phone, startResendCoolDown]);

  const [code, setCode] = useState('');
  const [codeError, setCodeError] = useState<MessageKey | null>(null);
  const [resending, setResending] = useState(false);
  const [password, setPassword] = useState('');
  const [pending, setPending] = useState(false);
  const [errorKey, setErrorKey] = useState<MessageKey | null>(null);

  const backToLogin = (): void => {
    router.replace('/login');
  };

  // The named way back, under the field. The header's chevron runs the same
  // handler; this one stays because it says WHERE back goes.
  const backLink = (
    <Button
      variant="ghost"
      size="md"
      fullWidth
      icon="arrowLeft"
      testID="reset-back"
      label={t('auth.reset.backToLogin')}
      onPress={backToLogin}
    />
  );

  // Neither a usable email token nor a phone: offer a fresh reset request.
  if (token === null && phoneRequest === null) {
    return (
      <AuthScreen
        testID="reset"
        title={t('auth.reset.title')}
        subtitle={t('auth.reset.subtitle')}
        onBack={backToLogin}
        footer={
          <Button
            testID="reset-request-new"
            variant="primary"
            size="lg"
            fullWidth
            label={t('auth.forgot.submit')}
            onPress={() => {
              router.replace('/forgot-password');
            }}
          />
        }
      >
        <EmptyState testID="reset-missing-token" icon="info" title={t('auth.reset.missingToken')} />
      </AuthScreen>
    );
  }

  const blocked = pending || resending || coolDown.active || !online;

  const submit = (): void => {
    if (blocked) return;
    if (phoneRequest && !/^\d{6}$/.test(code)) {
      setCodeError('auth.reset.codeRequired');
      return;
    }
    setCodeError(null);
    setPending(true);
    setErrorKey(null);
    const input = phoneRequest
      ? { ...phoneRequest, code, password }
      : { token: token ?? '', password };
    completePasswordReset(input)
      .then(() => {
        // No `setPending(false)` and no navigation: a session was just issued,
        // so `RouteGuard` is about to replace this route. See `login.tsx`.
      })
      .catch((error: unknown) => {
        setPending(false);
        const seconds = coolDownSecondsFor(error);
        if (seconds !== null) {
          coolDown.start(seconds);
          return;
        }
        const key = authErrorKey(error);
        if (phoneRequest && key === 'auth.reset.codeInvalid') setCodeError(key);
        else setErrorKey(key);
      });
  };

  const resend = (): void => {
    if (!phoneRequest || blocked || resendCoolDown.active) return;
    setResending(true);
    setErrorKey(null);
    requestPasswordReset(phoneRequest)
      .then(() => {
        startResendCoolDown(60);
        setCode('');
        setCodeError(null);
      })
      .catch((error: unknown) => {
        const seconds = coolDownSecondsFor(error);
        if (seconds !== null) coolDown.start(seconds);
        else setErrorKey(authErrorKey(error));
      })
      .finally(() => setResending(false));
  };

  return (
    <AuthScreen
      testID="reset"
      title={t('auth.reset.title')}
      subtitle={t(phoneRequest ? 'auth.reset.smsSent' : 'auth.reset.subtitle')}
      onBack={backToLogin}
      footer={
        <Button
          testID="reset-submit"
          variant="primary"
          size="lg"
          fullWidth
          label={t('auth.reset.submit')}
          busyLabel={t('auth.reset.submitting')}
          busy={pending}
          disabled={resending || coolDown.active || !online}
          onPress={submit}
        />
      }
    >
      {/* TODO(i18n): `common.offline.title` / `common.offline.body`. */}
      {online ? null : <OfflineNotice testID="reset-offline" />}

      {coolDown.active ? (
        <CoolDownNotice testID="reset-cooldown" secondsLeft={coolDown.secondsLeft} />
      ) : null}

      {errorKey === null ? null : (
        <Advisory testID="reset-error" tone="danger" live title={t(errorKey)} />
      )}

      {phoneRequest ? (
        <>
          <AuthField
            testID="reset-code"
            label={t('auth.reset.codeLabel')}
            value={code}
            onChangeText={(value) => {
              setCode(value.replace(/[^0-9]/g, '').slice(0, 6));
              setCodeError(null);
            }}
            disabled={pending || resending}
            invalid={codeError !== null}
            {...(codeError === null ? {} : { error: t(codeError) })}
            keyboardType="number-pad"
            textContentType="oneTimeCode"
            autoComplete="sms-otp"
            maxLength={6}
          />
          <Button
            testID="reset-resend"
            variant="ghost"
            fullWidth
            label={resendCoolDown.active
              ? t('auth.reset.resendIn', { seconds: resendCoolDown.secondsLeft })
              : t('auth.reset.resend')}
            busy={resending}
            disabled={blocked || resendCoolDown.active}
            onPress={resend}
          />
        </>
      ) : null}

      <AuthField
        testID="reset-password"
        label={t('auth.fields.password')}
        placeholder={t('auth.fields.passwordPlaceholder')}
        hint={t('auth.fields.passwordHint')}
        value={password}
        onChangeText={setPassword}
        disabled={pending || resending}
        invalid={errorKey !== null}
        secureTextEntry
        autoCapitalize="none"
        autoCorrect={false}
        // A NEW password, not the stored one. Telling the password manager which
        // is which is what makes it offer to UPDATE the saved entry instead of
        // filling the old one back in.
        autoComplete="new-password"
        textContentType="newPassword"
        revealLabels={{ show: t('auth.showPassword'), hide: t('auth.hidePassword') }}
        returnKeyType="go"
        onSubmitEditing={submit}
      />

      <View style={{ marginTop: spacing[2] }}>{backLink}</View>
    </AuthScreen>
  );
}
