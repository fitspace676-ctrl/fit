// Request an email link or an SMS code; never branch on account existence.
import { loginIdentifier } from '@fit/types';
import { Alert as Advisory, Button, spacing } from '@fit/ui-mobile';
import { useRouter } from 'expo-router';
import { useState } from 'react';
import { View } from 'react-native';

import { AuthScreen } from '../../components/auth/auth-screen';
import { authErrorKey } from '../../components/auth/auth-error';
import { AuthField } from '../../components/auth/field';
import { CoolDownNotice, OfflineNotice } from '../../components/auth/notices';
import { coolDownSecondsFor, useCoolDown } from '../../components/auth/use-cool-down';
import { useIsOnline } from '../../components/auth/use-online';
import { requestPasswordReset, resolveGymSlug } from '../../lib/auth/session';
import type { MessageKey } from '../../lib/i18n/keys';
import { useI18n } from '../../providers/I18nProvider';

export default function ForgotPasswordScreen() {
  const { t } = useI18n();
  const router = useRouter();
  const online = useIsOnline();
  const coolDown = useCoolDown();

  const [email, setEmail] = useState('');
  const [pending, setPending] = useState(false);
  const [errorKey, setErrorKey] = useState<MessageKey | null>(null);
  const [sent, setSent] = useState(false);

  const blocked = pending || coolDown.active || !online;

  const submit = (): void => {
    if (blocked) return;
    setPending(true);
    setErrorKey(null);
    const identifier = loginIdentifier(email);
    const gymSlug = resolveGymSlug();
    const phoneRequest = 'phone' in identifier
      ? { phone: identifier.phone, ...(gymSlug ? { gymSlug } : {}) }
      : null;
    requestPasswordReset(phoneRequest ?? email)
      .then(() => {
        setPending(false);
        if (phoneRequest) {
          router.replace({ pathname: '/reset-password', params: phoneRequest });
        } else {
          setSent(true);
        }
      })
      .catch((error: unknown) => {
        setPending(false);
        const seconds = coolDownSecondsFor(error);
        if (seconds !== null) {
          coolDown.start(seconds);
          return;
        }
        setErrorKey(authErrorKey(error));
      });
  };

  const backToLogin = (): void => {
    router.replace('/login');
  };

  // The named way back. The header's chevron runs the same handler; this one
  // stays because it says WHERE back goes, which a bare chevron does not.
  const backLink = (
    <Button
      variant="ghost"
      size="md"
      fullWidth
      icon="arrowLeft"
      testID="forgot-back"
      label={t('auth.forgot.backToLogin')}
      onPress={backToLogin}
    />
  );

  // Once the link is on its way there is nothing left to fill in, so the form is
  // replaced rather than left standing beside its own confirmation — which would
  // also invite a second submit against a five-request budget.
  if (sent) {
    return (
      <AuthScreen
        testID="forgot"
        title={t('auth.forgot.title')}
        subtitle={t('auth.forgot.identifierSubtitle')}
        onBack={backToLogin}
        // Nothing is left to send, so the way out takes the action's place.
        footer={backLink}
      >
        <Advisory
          testID="forgot-sent"
          tone="success"
          live
          icon="mail"
          title={t('auth.forgot.sent')}
        />
      </AuthScreen>
    );
  }

  return (
    <AuthScreen
      testID="forgot"
      title={t('auth.forgot.title')}
      subtitle={t('auth.forgot.identifierSubtitle')}
      onBack={backToLogin}
      footer={
        <Button
          testID="forgot-submit"
          variant="primary"
          size="lg"
          fullWidth
          label={t('auth.forgot.sendInstructions')}
          busyLabel={t('auth.forgot.submitting')}
          busy={pending}
          disabled={coolDown.active || !online}
          onPress={submit}
        />
      }
    >
      {/* TODO(i18n): `common.offline.title` / `common.offline.body`. */}
      {online ? null : <OfflineNotice testID="forgot-offline" />}

      {coolDown.active ? (
        <CoolDownNotice testID="forgot-cooldown" secondsLeft={coolDown.secondsLeft} />
      ) : null}

      {errorKey === null ? null : (
        <Advisory testID="forgot-error" tone="danger" live title={t(errorKey)} />
      )}

      <AuthField
        testID="forgot-email"
        label={t('auth.fields.emailOrPhone')}
        placeholder={t('auth.fields.emailOrPhonePlaceholder')}
        value={email}
        onChangeText={setEmail}
        disabled={pending}
        invalid={errorKey !== null}
        keyboardType="default"
        autoCapitalize="none"
        autoCorrect={false}
        autoComplete="username"
        textContentType="username"
        // The only field on the screen, so there is no chain — "go" straight to
        // submit rather than a "next" that has nowhere to go.
        returnKeyType="go"
        onSubmitEditing={submit}
      />

      <View style={{ marginTop: spacing[2] }}>{backLink}</View>
    </AuthScreen>
  );
}
