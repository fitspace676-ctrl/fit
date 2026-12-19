'use client';

import { useEffect, useRef, useState, useTransition } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import * as stylex from '@stylexjs/stylex';
import { MAX_SMS_LENGTH, smsPartCount, type MemberMessageRow } from '@fit/types';
import { createDateTimeFormat } from '@fit/i18n';
import { Banner, Button, Drawer, TextareaField } from '@fit/ui-kit';
import { Icon, useToast } from '@/components/ui';
import { useGymTimeZone } from '@/components/gym-timezone';
import { fetchMemberMessagesAction, sendMemberSmsAction } from '../actions';
import { announceMessageSent } from './messages-panel';

const styles = stylex.create({
  kitGlyph: { height: '1rem', width: '1rem' },
  muted: { margin: 0, fontSize: '0.8125rem', color: 'var(--color-text-secondary)' },
  to: {
    margin: 0,
    fontSize: '0.9375rem',
    fontWeight: 600,
    fontVariantNumeric: 'tabular-nums',
    color: 'var(--color-text-primary)',
    overflowWrap: 'anywhere',
  },
  // A phone's thread: everything here is from the gym, so every bubble sits right.
  thread: {
    listStyle: 'none',
    margin: 0,
    padding: 0,
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'flex-end',
    gap: '0.75rem',
  },
  message: {
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'flex-end',
    gap: '0.25rem',
    maxWidth: '85%',
  },
  bubble: {
    margin: 0,
    paddingInline: '0.875rem',
    paddingBlock: '0.5rem',
    borderRadius: 'var(--radius-container)',
    borderEndEndRadius: '0.25rem',
    backgroundColor: 'var(--color-accent)',
    backgroundImage: 'var(--brand-fill-image, none)',
    color: 'var(--color-on-accent)',
    fontSize: '0.875rem',
    lineHeight: 1.45,
    whiteSpace: 'pre-wrap',
    overflowWrap: 'anywhere',
  },
  bubbleQuiet: {
    backgroundColor: 'var(--color-background-muted)',
    backgroundImage: 'none',
    color: 'var(--color-text-secondary)',
  },
  stamp: {
    fontSize: '0.6875rem',
    fontVariantNumeric: 'tabular-nums',
    color: 'var(--color-text-secondary)',
  },
  failed: { color: 'var(--color-text-red)', fontWeight: 600 },
  composer: { display: 'flex', flexDirection: 'column', gap: '0.625rem', width: '100%' },
  composerRow: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: '0.75rem',
  },
});

/**
 * The member page's **SMS** action, laid out like a phone's messages: the texts this
 * member already got, oldest first, and the box for the next one underneath, with the
 * number beside it because the thread opens scrolled to its end. It stays open after a
 * send, with the new text in the thread. Staff who may not read the member's messages
 * (they quote debts) get the box alone.
 */
export function SmsMemberDrawer({
  memberId,
  memberName,
  memberPhone,
  canReadMessages,
}: {
  memberId: string;
  memberName: string;
  memberPhone: string | null;
  canReadMessages: boolean;
}) {
  const t = useTranslations('admin.members.sms');
  const locale = useLocale();
  const timeZone = useGymTimeZone();
  const { toast } = useToast();
  const [isOpen, setIsOpen] = useState(false);
  const [body, setBody] = useState('');
  const [history, setHistory] = useState<MemberMessageRow[] | null>(null);
  const [sending, startSending] = useTransition();
  const threadRef = useRef<HTMLUListElement>(null);

  const text = body.trim();

  async function loadHistory(): Promise<void> {
    if (!canReadMessages) return;
    const result = await fetchMemberMessagesAction(memberId, { channel: 'SMS', limit: 20 }).catch(
      () => null,
    );
    // Without its history the box still works, so a failed read is not an error here.
    if (result?.ok && result.data) setHistory([...result.data.data].reverse());
  }

  function open(): void {
    setBody('');
    setHistory(null);
    setIsOpen(true);
    void loadHistory();
  }

  useEffect(() => {
    threadRef.current?.lastElementChild?.scrollIntoView?.({ block: 'nearest' });
  }, [history]);

  function send(): void {
    startSending(async () => {
      const result = await sendMemberSmsAction(memberId, { body: text }).catch(() => null);
      if (result?.ok) {
        setBody('');
        toast(t('sent', { name: memberName }), { tone: 'success', icon: 'check' });
      } else {
        toast(result?.error ?? t('unconfirmed'), { tone: 'danger', icon: 'info' });
      }
      // A refused text is in the history too, marked as not sent.
      announceMessageSent();
      await loadHistory();
    });
  }

  return (
    <>
      <Button
        variant="secondary"
        size="inline"
        icon={<Icon name="phone" {...stylex.props(styles.kitGlyph)} />}
        onClick={open}
        label={t('button')}
      />

      {isOpen ? (
        <Drawer
          open
          onClose={() => setIsOpen(false)}
          label={t('title')}
          closeLabel={t('close')}
          footer={
            memberPhone ? (
              <div {...stylex.props(styles.composer)}>
                <div>
                  <p {...stylex.props(styles.to)}>
                    {t('to', { name: memberName, phone: memberPhone })}
                  </p>
                  <p {...stylex.props(styles.muted)}>{t('cost')}</p>
                </div>
                <TextareaField
                  label={t('bodyLabel')}
                  value={body}
                  maxLength={MAX_SMS_LENGTH}
                  rows={3}
                  placeholder={t('bodyPlaceholder')}
                  onChange={(event) => setBody(event.target.value)}
                />
                <div {...stylex.props(styles.composerRow)}>
                  <span {...stylex.props(styles.stamp)}>
                    {t('count', {
                      length: text.length,
                      max: MAX_SMS_LENGTH,
                      parts: smsPartCount(text),
                    })}
                  </span>
                  <Button
                    variant="primary"
                    size="card"
                    onClick={send}
                    disabled={text.length === 0 || sending}
                    loading={sending}
                    label={sending ? t('sending') : t('send')}
                  />
                </div>
              </div>
            ) : (
              <Banner tone="info">{t('noPhone')}</Banner>
            )
          }
        >
          {history?.length === 0 ? (
            <p {...stylex.props(styles.muted)}>{t('noHistory')}</p>
          ) : history ? (
            <ul ref={threadRef} aria-label={t('historyLabel')} {...stylex.props(styles.thread)}>
              {history.map((message) => (
                <li key={message.id} {...stylex.props(styles.message)}>
                  <p
                    {...stylex.props(
                      styles.bubble,
                      (message.body === null || message.status === 'FAILED') && styles.bubbleQuiet,
                    )}
                  >
                    {message.body ?? t('hidden')}
                  </p>
                  <span {...stylex.props(styles.stamp)}>
                    {message.status === 'FAILED' ? (
                      <span {...stylex.props(styles.failed)}>{t('failed')} · </span>
                    ) : null}
                    {createDateTimeFormat(locale, {
                      timeZone,
                      month: 'short',
                      day: 'numeric',
                      hour: '2-digit',
                      minute: '2-digit',
                    }).format(new Date(message.createdAt))}
                  </span>
                </li>
              ))}
            </ul>
          ) : null}
        </Drawer>
      ) : null}
    </>
  );
}
