'use client';

import { useState, type FormEvent } from 'react';
import { useFormatter, useTranslations } from 'next-intl';
import * as stylex from '@stylexjs/stylex';
import { connectBogSchema, type GymIntegration } from '@fit/types';
import { Badge, Button, Card, Switch } from '@fit/ui-kit';
import { useGymTimeZone } from '@/components/gym-timezone';
import { ConfirmDialog, Input, Label, useToast } from '@/components/ui';
import { changeBog, type BogCommand, type IntegrationError } from './actions';
import { SecretInput } from './secret-input';

const styles = stylex.create({
  stack: { display: 'flex', flexDirection: 'column', gap: '1rem' },
  row: { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '0.75rem' },
  heading: { margin: 0, fontSize: '1.25rem', fontWeight: 700 },
  text: { margin: 0, color: 'var(--color-text-secondary)', fontSize: '0.875rem', lineHeight: 1.6 },
  error: { color: 'var(--color-error)', fontSize: '0.875rem', margin: 0 },
  field: { display: 'flex', flexDirection: 'column', gap: '0.5rem' },
  details: {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fit, minmax(10rem, 1fr))',
    gap: '1rem',
    margin: 0,
  },
  value: { margin: 0, marginTop: '0.25rem', overflowWrap: 'anywhere' },
  block: { display: 'block', marginTop: '0.5rem' },
  link: { color: 'var(--color-text-primary)', textDecoration: 'underline' },
});

/** The gym's own Bank of Georgia online-payment account, beside Flitt's card. */
export function BogCard({ initial }: { initial: GymIntegration }) {
  const t = useTranslations('admin.integrations');
  const b = useTranslations('admin.integrations.bog');
  const format = useFormatter();
  const timeZone = useGymTimeZone();
  const { toast } = useToast();
  const [integration, setIntegration] = useState(initial);
  const [editing, setEditing] = useState(!initial.connected);
  const [clientId, setClientId] = useState(initial.merchantId ?? '');
  const [clientSecret, setClientSecret] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState<IntegrationError | null>(null);
  const [fields, setFields] = useState<{ clientId?: boolean; clientSecret?: boolean }>({});
  const [tested, setTested] = useState(false);
  const state = !integration.connected ? 'disconnected' : integration.enabled ? 'active' : 'off';

  /** The shared messages, except the two that name Flitt's fields or portal. */
  function errorText(code: IntegrationError): string {
    if (code === 'bad_key' || code === 'unknown_merchant') return b('badKey');
    if (code === 'invalid') return b('invalid');
    return t(`errors.${code}`);
  }

  async function run(command: BogCommand) {
    setBusy(true);
    setError(null);
    setTested(false);
    try {
      const result = await changeBog(command);
      if (result.data) {
        setIntegration(result.data);
        setClientId(result.data.merchantId ?? '');
      }
      if (!result.ok) {
        setError(result.error);
        return;
      }
      if (command.kind === 'connect' || command.kind === 'disconnect') {
        setClientSecret('');
        setEditing(!result.data.connected);
      }
      setTested(result.tested === true);
      setConfirm(false);
      toast(t(result.tested ? 'testSuccess' : 'saved'), { tone: 'success', icon: 'check' });
    } catch {
      setError('unreachable');
    } finally {
      setBusy(false);
    }
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    const parsed = connectBogSchema.safeParse({ clientId, clientSecret });
    if (!parsed.success) {
      setFields({
        clientId: parsed.error.issues.some((i) => i.path[0] === 'clientId'),
        clientSecret: parsed.error.issues.some((i) => i.path[0] === 'clientSecret'),
      });
      return;
    }
    setFields({});
    void run({ kind: 'connect', ...parsed.data });
  }

  const lastError = integration.lastError;
  return (
    <section aria-label={b('title')} {...stylex.props(styles.stack)}>
      <Card>
        <div {...stylex.props(styles.stack)}>
          <div {...stylex.props(styles.row)}>
            <h2 {...stylex.props(styles.heading)}>{b('title')}</h2>
            <Badge
              tone={integration.enabled ? 'positive' : 'neutral'}
              label={t(`state.${state}`)}
            />
          </div>
          <p {...stylex.props(styles.text)}>{b('description')}</p>
          {integration.connected && (
            <dl {...stylex.props(styles.details)}>
              <div>
                <dt>{b('clientId')}</dt>
                <dd {...stylex.props(styles.value)}>{integration.merchantId}</dd>
              </div>
              <div>
                <dt>{b('clientSecret')}</dt>
                <dd {...stylex.props(styles.value)}>••••{integration.secretHint}</dd>
              </div>
              <div>
                <dt>{t('verifiedAt')}</dt>
                <dd {...stylex.props(styles.value)}>
                  {integration.verifiedAt
                    ? format.dateTime(new Date(integration.verifiedAt), {
                        timeZone,
                        dateStyle: 'medium',
                        timeStyle: 'short',
                      })
                    : t('neverVerified')}
                </dd>
              </div>
            </dl>
          )}
          {lastError && (
            <p {...stylex.props(styles.error)}>
              {t('lastError')}:{' '}
              {errorText(
                lastError === 'bad_key' || lastError === 'unreachable' ? lastError : 'unexpected',
              )}
            </p>
          )}
          <Switch
            label={t('enable')}
            description={b(integration.enabled ? 'onConsequence' : 'offConsequence')}
            checked={integration.enabled}
            disabled={busy || !integration.connected}
            onChange={(enabled) => void run({ kind: 'enable', enabled })}
          />
          {error && !confirm && (
            <p role="alert" {...stylex.props(styles.error)}>
              {errorText(error)}
            </p>
          )}
          {tested && <p role="status">{t('testSuccess')}</p>}
          {integration.connected && (
            <div {...stylex.props(styles.row)}>
              <Button
                variant="secondary"
                disabled={busy}
                onClick={() => void run({ kind: 'test' })}
                label={t('test')}
              />
              <Button
                variant="secondary"
                disabled={busy}
                onClick={() => {
                  setEditing(true);
                  setClientSecret('');
                  setFields({});
                }}
                label={t('replace')}
              />
              <Button
                variant="secondary"
                disabled={busy}
                onClick={() => setConfirm(true)}
                label={t('disconnect')}
              />
            </div>
          )}
          {editing && (
            <form onSubmit={submit} noValidate {...stylex.props(styles.stack)}>
              <div {...stylex.props(styles.field)}>
                <Label htmlFor="bog-client-id">{b('clientId')}</Label>
                <Input
                  id="bog-client-id"
                  autoComplete="off"
                  value={clientId}
                  disabled={busy}
                  onChange={(e) => setClientId(e.target.value)}
                  invalid={fields.clientId}
                  aria-describedby={fields.clientId ? 'bog-client-id-error' : undefined}
                />
                {fields.clientId && (
                  <p id="bog-client-id-error" role="alert" {...stylex.props(styles.error)}>
                    {b('clientIdInvalid')}
                  </p>
                )}
              </div>
              <div {...stylex.props(styles.field)}>
                <Label htmlFor="bog-client-secret">{b('clientSecret')}</Label>
                <SecretInput
                  id="bog-client-secret"
                  autoComplete="new-password"
                  value={clientSecret}
                  disabled={busy}
                  onChange={(e) => setClientSecret(e.target.value)}
                  invalid={fields.clientSecret}
                  aria-describedby={fields.clientSecret ? 'bog-client-secret-error' : undefined}
                />
                {fields.clientSecret && (
                  <p id="bog-client-secret-error" role="alert" {...stylex.props(styles.error)}>
                    {b('clientSecretInvalid')}
                  </p>
                )}
              </div>
              <div {...stylex.props(styles.row)}>
                <Button
                  type="submit"
                  variant="primary"
                  disabled={busy}
                  label={t(integration.connected ? 'save' : 'connect')}
                />
                {integration.connected && (
                  <Button
                    type="button"
                    variant="secondary"
                    disabled={busy}
                    onClick={() => {
                      setEditing(false);
                      setClientSecret('');
                      setClientId(integration.merchantId ?? '');
                    }}
                    label={t('cancel')}
                  />
                )}
              </div>
            </form>
          )}
        </div>
      </Card>
      <Card>
        <div {...stylex.props(styles.stack)}>
          <h2 {...stylex.props(styles.heading)}>{t('helpTitle')}</h2>
          <p {...stylex.props(styles.text)}>{b('help')}</p>
          <a
            href="https://businessmanager.bog.ge"
            target="_blank"
            rel="noopener noreferrer"
            {...stylex.props(styles.link)}
          >
            {b('portal')}
          </a>
        </div>
      </Card>
      <ConfirmDialog
        open={confirm}
        onClose={() => {
          if (!busy) setConfirm(false);
        }}
        onConfirm={() => void run({ kind: 'disconnect' })}
        title={b('disconnectTitle')}
        message={
          <>
            {b('disconnectMessage')}
            {error && (
              <span role="alert" {...stylex.props(styles.error, styles.block)}>
                {errorText(error)}
              </span>
            )}
          </>
        }
        confirmLabel={t('disconnect')}
        cancelLabel={t('cancel')}
        danger
        busy={busy}
      />
    </section>
  );
}
