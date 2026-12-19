'use client';

import { useEffect, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import * as stylex from '@stylexjs/stylex';
import type { ListMemberMessagesResponse, MemberMessageRow, MessageChannel } from '@fit/types';
import { createDateTimeFormat } from '@fit/i18n';
import { Badge, Button, Card, SegmentedControl, SelectField } from '@fit/ui-kit';
import { ListPager } from '@/components/list-pager';
import { useGymTimeZone } from '@/components/gym-timezone';
import { fetchMemberMessagesAction } from '../actions';

const SENT_EVENT = 'member-message-sent';

/** Tell an open history that a message just went out from this page. */
export function announceMessageSent(): void {
  window.dispatchEvent(new Event(SENT_EVENT));
}

const PAGE_SIZE = 20;
const CHANNELS: readonly MessageChannel[] = ['SMS', 'EMAIL', 'PUSH', 'IN_APP'];
const PERIODS = [7, 30, 90, 365] as const;
/** A body longer than this is folded, so one newsletter does not push the rest away. */
const FOLD_AT = 220;

const styles = stylex.create({
  card: { display: 'flex', flexDirection: 'column', gap: '1rem', padding: '1.25rem' },
  title: { margin: 0, fontSize: '1rem', fontWeight: 600, color: 'var(--color-text-primary)' },
  muted: { margin: 0, fontSize: '0.875rem', color: 'var(--color-text-secondary)' },
  error: { margin: 0, fontSize: '0.875rem', color: 'var(--color-text-red)' },
  filters: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'flex-end',
    justifyContent: 'space-between',
    gap: '0.75rem',
  },
  // Five channels do not fit a phone's width; the strip scrolls, the page does not.
  channels: { maxWidth: '100%', overflowX: 'auto' },
  period: { width: { default: '100%', '@media (min-width: 640px)': '14rem' } },
  list: {
    listStyle: 'none',
    margin: 0,
    padding: 0,
    display: 'flex',
    flexDirection: 'column',
    gap: '0.5rem',
  },
  stale: { opacity: 0.5 },
  row: {
    display: 'flex',
    flexDirection: 'column',
    gap: '0.375rem',
    borderRadius: 'var(--radius-element)',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'var(--color-border)',
    backgroundColor: 'var(--color-background-surface)',
    paddingInline: '1rem',
    paddingBlock: '0.75rem',
  },
  head: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '0.5rem' },
  meta: { fontSize: '0.75rem', color: 'var(--color-text-secondary)', overflowWrap: 'anywhere' },
  time: {
    marginInlineStart: 'auto',
    fontSize: '0.75rem',
    fontVariantNumeric: 'tabular-nums',
    color: 'var(--color-text-secondary)',
  },
  subject: {
    margin: 0,
    fontSize: '0.875rem',
    fontWeight: 500,
    color: 'var(--color-text-primary)',
    overflowWrap: 'anywhere',
  },
  body: {
    margin: 0,
    fontSize: '0.875rem',
    color: 'var(--color-text-secondary)',
    whiteSpace: 'pre-wrap',
    overflowWrap: 'anywhere',
  },
});

/**
 * Everything the gym sent this member, newest first, across SMS, email, push and
 * the app. Loaded when the tab opens rather than with the page: it is the one list
 * here that grows without end, so it is filtered and paged by the API.
 */
export function MessagesPanel({ memberId }: { memberId: string }) {
  const t = useTranslations('admin.members.messages');
  const [channel, setChannel] = useState<MessageChannel | ''>('');
  const [days, setDays] = useState<number | null>(null);
  const [page, setPage] = useState(1);
  const [result, setResult] = useState<ListMemberMessagesResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [sentCount, setSentCount] = useState(0);

  useEffect(() => {
    const refresh = (): void => setSentCount((count) => count + 1);
    window.addEventListener(SENT_EVENT, refresh);
    return () => window.removeEventListener(SENT_EVENT, refresh);
  }, []);

  useEffect(() => {
    // A slow answer to the previous filter must not overwrite the current one.
    let current = true;
    setLoading(true);
    void fetchMemberMessagesAction(memberId, {
      page,
      limit: PAGE_SIZE,
      ...(channel ? { channel } : {}),
      ...(days ? { days } : {}),
    })
      .catch(() => ({ ok: false as const, error: t('loadFailed') }))
      .then((answer) => {
        if (!current) return;
        setLoading(false);
        setError(answer.ok ? null : answer.error);
        if (answer.ok) setResult(answer.data ?? null);
      });
    return () => {
      current = false;
    };
  }, [memberId, channel, days, page, sentCount, t]);

  return (
    <Card padding="none" xstyle={styles.card}>
      <div>
        <h3 {...stylex.props(styles.title)}>{t('title')}</h3>
        <p {...stylex.props(styles.muted)}>{t('hint')}</p>
      </div>

      <div {...stylex.props(styles.filters)}>
        <div {...stylex.props(styles.channels)}>
          <SegmentedControl<MessageChannel | ''>
            label={t('channelLabel')}
            value={channel}
            onChange={(next) => {
              setChannel(next);
              setPage(1);
            }}
            options={[
              { value: '', label: t('all') },
              ...CHANNELS.map((value) => ({ value, label: t(`channels.${value}`) })),
            ]}
          />
        </div>
        <SelectField
          label={t('period')}
          size="chrome"
          value={days === null ? '' : String(days)}
          onChange={(event) => {
            setDays(event.target.value ? Number(event.target.value) : null);
            setPage(1);
          }}
          options={[
            { value: '', label: t('allTime') },
            ...PERIODS.map((value) => ({
              value: String(value),
              label: t('lastDays', { days: value }),
            })),
          ]}
          xstyle={styles.period}
        />
      </div>

      {error ? (
        <p role="alert" {...stylex.props(styles.error)}>
          {error}
        </p>
      ) : result === null ? (
        <p role="status" {...stylex.props(styles.muted)}>
          {t('loading')}
        </p>
      ) : result.data.length === 0 ? (
        <p role="status" {...stylex.props(styles.muted)}>
          {channel || days ? t('noMatch') : t('empty')}
        </p>
      ) : (
        <>
          <ul aria-busy={loading} {...stylex.props(styles.list, loading && styles.stale)}>
            {result.data.map((message) => (
              <MessageItem key={message.id} message={message} />
            ))}
          </ul>
          <ListPager
            page={page}
            pageCount={Math.ceil(result.total / result.limit)}
            onPage={setPage}
          />
        </>
      )}
    </Card>
  );
}

function MessageItem({ message }: { message: MemberMessageRow }) {
  const t = useTranslations('admin.members.messages');
  const locale = useLocale();
  const timeZone = useGymTimeZone();
  const [open, setOpen] = useState(false);
  const folds = message.body !== null && message.body.length > FOLD_AT;
  const body = folds && !open ? `${message.body!.slice(0, FOLD_AT).trimEnd()}…` : message.body;

  return (
    <li {...stylex.props(styles.row)}>
      <div {...stylex.props(styles.head)}>
        <Badge label={t(`channels.${message.channel}`)} />
        {message.status === 'FAILED' ? <Badge tone="danger" label={t('statuses.FAILED')} /> : null}
        <span {...stylex.props(styles.meta)}>
          {t(`kinds.${message.kind}`)}
          {message.recipient ? ` · ${message.recipient}` : ''}
        </span>
        <time dateTime={message.createdAt} {...stylex.props(styles.time)}>
          {createDateTimeFormat(locale, {
            timeZone,
            year: 'numeric',
            month: 'short',
            day: 'numeric',
            hour: '2-digit',
            minute: '2-digit',
          }).format(new Date(message.createdAt))}
        </time>
      </div>
      {message.subject ? <p {...stylex.props(styles.subject)}>{message.subject}</p> : null}
      <p {...stylex.props(styles.body)}>{body ?? t('hidden')}</p>
      {folds ? (
        <div>
          <Button
            variant="ghost"
            size="inline"
            aria-expanded={open}
            onClick={() => setOpen(!open)}
            label={open ? t('less') : t('more')}
          />
        </div>
      ) : null}
    </li>
  );
}
