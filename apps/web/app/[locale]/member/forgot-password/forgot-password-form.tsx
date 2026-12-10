'use client';

import { type FormEvent, useEffect, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';
import { loginIdentifier } from '@fit/types';
import { postLoginPath, requestPasswordReset, resetPassword, SignInError } from '@/lib/auth';
import { Banner, Button, Field, Form, spacing } from '@/src/components/ui/kit';

/** Email links and SMS codes share the same identifier field and generic acknowledgement. */
export function ForgotPasswordForm() {
  const t = useTranslations('auth');
  const locale = useLocale();
  const router = useRouter();
  const [identifier, setIdentifier] = useState('');
  const [gymSlug, setGymSlug] = useState<string>();
  const [phone, setPhone] = useState<string>();
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  useEffect(() => {
    const query = new URLSearchParams(window.location.search);
    setIdentifier(query.get('email') ?? query.get('phone') ?? '');
    setGymSlug(query.get('gymSlug') ?? undefined);
  }, []);

  const onSubmit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    setPending(true);
    setError(null);
    try {
      if (phone) {
        const result = await resetPassword({ phone, code, gymSlug }, password);
        router.replace(
          result.sessionIssued
            ? await postLoginPath(null, locale)
            : `/${locale}/member/login?reset=done`,
        );
      } else {
        await requestPasswordReset(identifier, gymSlug);
        const parsed = loginIdentifier(identifier);
        if ('phone' in parsed) setPhone(parsed.phone);
        else setSent(true);
      }
    } catch (err) {
      setError(
        err instanceof SignInError && err.code === 'RESET_CODE_INVALID'
          ? t('forgot.invalidCode')
          : err instanceof Error
            ? err.message
            : t('genericError'),
      );
    } finally {
      setPending(false);
    }
  };

  if (sent) return <Banner tone="success">{t('forgot.sent')}</Banner>;

  return (
    <Form onSubmit={(event) => void onSubmit(event)}>
      {error ? <Banner tone="error">{error}</Banner> : null}
      {phone ? (
        <>
          <Banner tone="success">{t('forgot.phoneSent')}</Banner>
          <Field
            label={t('forgot.code')}
            name="code"
            type="text"
            inputMode="numeric"
            autoComplete="one-time-code"
            pattern="[0-9]{6}"
            minLength={6}
            maxLength={6}
            required
            value={code}
            onChange={(event) => setCode(event.target.value)}
            disabled={pending}
            invalid={error !== null}
          />
          <Field
            label={t('fields.password')}
            type="password"
            name="password"
            autoComplete="new-password"
            required
            minLength={8}
            maxLength={256}
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            disabled={pending}
            invalid={error !== null}
            revealLabels={{ show: t('showPassword'), hide: t('hidePassword') }}
            hint={t('fields.passwordHint')}
          />
        </>
      ) : (
        <Field
          label={t('forgot.identifier')}
          type="text"
          name="identifier"
          autoComplete="username"
          required
          placeholder={t('forgot.identifierPlaceholder')}
          value={identifier}
          onChange={(event) => setIdentifier(event.target.value)}
          disabled={pending}
          invalid={error !== null}
        />
      )}
      <Button
        type="submit"
        variant="primary"
        size="door"
        fullWidth
        loading={pending}
        label={
          phone
            ? pending
              ? t('reset.submitting')
              : t('reset.submit')
            : pending
              ? t('forgot.submitting')
              : t('forgot.submit')
        }
        xstyle={spacing.formAction}
      />
      {phone ? (
        <Button
          type="button"
          variant="secondary"
          label={t('forgot.tryAgain')}
          disabled={pending}
          onClick={() => {
            setPhone(undefined);
            setCode('');
            setPassword('');
            setError(null);
          }}
        />
      ) : null}
    </Form>
  );
}
