'use client';

import { useEffect, useState, type FormEvent } from 'react';
import { useTranslations } from 'next-intl';
import * as stylex from '@stylexjs/stylex';
import { Button, Card, ConfirmDialog } from '@fit/ui-kit';
import { Input, Label } from '@/components/ui';
import { setMemberAccessCardSchema, type ZktecoMemberCard } from '@fit/types';
import { getZktecoMemberCard, setZktecoMemberCard } from '../../integrations/zkteco-actions';

const styles = stylex.create({
  stack: { display: 'flex', flexDirection: 'column', gap: '0.75rem' },
  row: { display: 'flex', flexWrap: 'wrap', gap: '0.75rem' },
  status: { fontSize: '0.875rem', color: 'var(--color-text-secondary)' },
  error: { color: 'var(--color-error)' },
});

/** Read the private card separately from the member roster. */
export function AccessCard({
  memberId,
  canWrite = true,
}: {
  memberId: string;
  canWrite?: boolean;
}) {
  const t = useTranslations('admin.integrations.zkteco');
  const [card, setCard] = useState<ZktecoMemberCard>();
  const [loading, setLoading] = useState(true);
  const [confirmClear, setConfirmClear] = useState(false);
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    let active = true;
    setLoading(true);
    setCard(undefined);
    setError(undefined);
    setSaved(false);
    setValue('');
    void getZktecoMemberCard(memberId)
      .then((result) => {
        if (!active) return;
        if (result.ok && result.data) setCard(result.data);
        else setError(result.error ?? 'unreachable');
      })
      .catch(() => {
        if (active) setError('unreachable');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [memberId]);

  async function save(cardNumber: string | null) {
    setSaved(false);
    setError(undefined);
    if (!setMemberAccessCardSchema.safeParse({ cardNumber }).success) {
      setError('invalidCard');
      return;
    }
    setBusy(true);
    try {
      const result = await setZktecoMemberCard(memberId, cardNumber);
      if (!result.ok) {
        setError(result.error ?? 'unreachable');
        return;
      }
      setCard(result.data);
      setValue('');
      setSaved(true);
      setConfirmClear(false);
    } catch {
      setError('unreachable');
    } finally {
      setBusy(false);
    }
  }
  function submit(e: FormEvent) {
    e.preventDefault();
    void save(value);
  }
  return (
    <Card>
      {loading && <p role="status">{t('cardLoading')}</p>}
      {card && (
        <div {...stylex.props(styles.stack)} aria-live="polite">
          <p>
            {t('currentCard')}: <strong>{card.cardNumber ?? t('noCard')}</strong>
          </p>
          <p {...stylex.props(styles.status)}>
            {t(`cardStatus.${card.turnstile}`)}
            {card.turnstile === 'failed' && card.lastError && (
              <>
                : {t(`errors.${t.has(`errors.${card.lastError}`) ? card.lastError : 'unexpected'}`)}
              </>
            )}
          </p>
        </div>
      )}
      {error && (
        <p role="alert" {...stylex.props(styles.error)}>
          {t(`errors.${t.has(`errors.${error}`) ? error : 'unexpected'}`)}
        </p>
      )}
      {canWrite && (
        <form onSubmit={submit} {...stylex.props(styles.stack)}>
          <Label htmlFor="member-access-card">{t('cardNumber')}</Label>
          <Input
            id="member-access-card"
            inputMode="numeric"
            autoComplete="off"
            value={value}
            disabled={busy || loading}
            onChange={(e) => setValue(e.target.value)}
            aria-describedby="access-card-hint"
          />
          <p id="access-card-hint">{t('cardHint')}</p>
          {saved && <p role="status">{t('cardSaved')}</p>}
          <div {...stylex.props(styles.row)}>
            <Button
              type="submit"
              variant="primary"
              disabled={busy || loading || !value}
              label={t('saveCard')}
            />
            <Button
              type="button"
              variant="secondary"
              disabled={busy || loading}
              label={t('clearCard')}
              onClick={() => {
                setError(undefined);
                setConfirmClear(true);
              }}
            />
          </div>
        </form>
      )}
      <ConfirmDialog
        open={confirmClear}
        onClose={() => {
          if (!busy) setConfirmClear(false);
        }}
        onConfirm={() => void save(null)}
        title={t('clearCardTitle')}
        description={
          error
            ? t(`errors.${t.has(`errors.${error}`) ? error : 'unexpected'}`)
            : t('clearCardDescription')
        }
        confirmLabel={t('clearCard')}
        cancelLabel={t('cancel')}
        loading={busy}
      />
    </Card>
  );
}
