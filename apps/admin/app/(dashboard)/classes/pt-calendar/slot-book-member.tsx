'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import * as stylex from '@stylexjs/stylex';
import { coveringPack, type AdminServiceSession, type OwnClient } from '@fit/types';
import { Field } from '@fit/ui-kit';
import { Icon } from '@/components/ui';
import type { MemberSearchResult } from '../schedule/actions';
import { listOwnClientsAction, searchMembersForSlotAction } from './pt-session-actions';

const spin = stylex.keyframes({ to: { transform: 'rotate(360deg)' } });

const styles = stylex.create({
  section: {
    display: 'flex',
    flexDirection: 'column',
    gap: '0.75rem',
    borderTopWidth: '1px',
    borderTopStyle: 'solid',
    borderTopColor: 'var(--color-border)',
    paddingTop: '1.25rem',
  },
  title: {
    margin: 0,
    fontSize: '0.6875rem',
    fontWeight: 600,
    textTransform: 'uppercase',
    letterSpacing: '0.08em',
    color: 'var(--color-text-secondary)',
  },
  group: {
    margin: 0,
    fontSize: '0.8125rem',
    fontWeight: 600,
    color: 'var(--color-text-primary)',
  },
  hint: { margin: 0, fontSize: '0.875rem', color: 'var(--color-text-secondary)' },
  error: { margin: 0, fontSize: '0.875rem', color: 'var(--color-error)' },
  list: {
    display: 'flex',
    flexDirection: 'column',
    gap: '0.375rem',
    margin: 0,
    padding: 0,
    listStyle: 'none',
  },
  row: {
    display: 'flex',
    alignItems: 'center',
    gap: '0.75rem',
    borderRadius: 'var(--radius-container)',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'var(--color-border)',
    backgroundColor: 'var(--color-background-surface)',
    padding: '0.625rem',
  },
  avatar: {
    display: 'grid',
    height: '2.25rem',
    width: '2.25rem',
    flexShrink: 0,
    placeItems: 'center',
    borderRadius: 'var(--radius-full)',
    backgroundColor: 'var(--color-background-muted)',
    fontSize: '0.75rem',
    fontWeight: 700,
    textTransform: 'uppercase',
    color: 'var(--color-text-secondary)',
  },
  text: { display: 'flex', minWidth: 0, flex: 1, flexDirection: 'column' },
  name: {
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    fontSize: '0.875rem',
    fontWeight: 600,
    color: 'var(--color-text-primary)',
  },
  email: {
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    fontSize: '0.75rem',
    color: 'var(--color-text-secondary)',
  },
  button: {
    display: 'inline-flex',
    height: '2rem',
    flexShrink: 0,
    alignItems: 'center',
    gap: '0.25rem',
    borderRadius: 'var(--radius-element)',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'var(--color-accent)',
    paddingInline: '0.625rem',
    fontSize: '0.75rem',
    fontWeight: 600,
    color: 'var(--color-text-accent)',
    backgroundColor: { default: 'transparent', ':hover': 'var(--color-accent-muted)' },
    cursor: 'pointer',
    outlineStyle: 'none',
    opacity: { default: 1, ':disabled': 0.4 },
    pointerEvents: { default: 'auto', ':disabled': 'none' },
  },
  icon: { width: '0.875rem', height: '0.875rem' },
  spinner: {
    width: '0.875rem',
    height: '0.875rem',
    borderRadius: 'var(--radius-full)',
    borderWidth: '2px',
    borderStyle: 'solid',
    borderColor: 'currentColor',
    borderRightColor: 'transparent',
    animationName: spin,
    animationDuration: '0.6s',
    animationIterationCount: 'infinite',
    animationTimingFunction: 'linear',
  },
});

function initials(label: string): string {
  return label
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0])
    .join('');
}

/** One person to book: initials, name, a second line and the button. */
function MemberRow({
  label,
  meta,
  onBook,
  booking,
  busy,
}: {
  label: string;
  meta: string | null;
  onBook: () => void;
  booking: boolean;
  busy: boolean;
}) {
  const t = useTranslations('admin.services.sessions.book');
  return (
    <li {...stylex.props(styles.row)}>
      <span {...stylex.props(styles.avatar)}>{initials(label)}</span>
      <div {...stylex.props(styles.text)}>
        <span {...stylex.props(styles.name)}>{label}</span>
        {meta ? <span {...stylex.props(styles.email)}>{meta}</span> : null}
      </div>
      <button
        type="button"
        aria-label={t('bookMember', { member: label })}
        title={t('bookMember', { member: label })}
        onClick={onBook}
        disabled={busy}
        {...stylex.props(styles.button)}
      >
        {booking ? (
          <span {...stylex.props(styles.spinner)} aria-hidden />
        ) : (
          <Icon name="plus" sw={2.5} {...stylex.props(styles.icon)} />
        )}
        <span>{t('action')}</span>
      </button>
    </li>
  );
}

/**
 * "Book a member" on an open PT slot, the same way a member books it in the portal.
 *
 * On the coach's own slot their clients are listed without typing, whatever branch
 * they are registered at; a pack slot lists only those whose pack can pay for it,
 * because the API refuses everyone else. The search by name or email covers the
 * other members, and is all the desk sees.
 */
export function SlotBookMember({
  slot,
  own,
  onBook,
  bookingMemberId,
  busy,
}: {
  slot: Pick<AdminServiceSession, 'serviceId' | 'startsAt' | 'packOnly'>;
  /** The signed-in coach's own slot. */
  own: boolean;
  onBook: (memberId: string) => void;
  /** The member whose booking is in flight, if any - its row shows a spinner. */
  bookingMemberId: string | null;
  busy: boolean;
}) {
  const t = useTranslations('admin.services.sessions.book');
  const tSessions = useTranslations('admin.services.sessions');
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<MemberSearchResult[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [clients, setClients] = useState<OwnClient[] | null>(null);
  const [clientsError, setClientsError] = useState<string | null>(null);

  // A coach's pack slot has nobody to search for beyond the pack holders.
  const holdersOnly = own && slot.packOnly;

  useEffect(() => {
    if (!own) return;
    let active = true;
    void listOwnClientsAction().then((result) => {
      if (!active) return;
      setClients(result.ok ? result.data : []);
      setClientsError(result.ok ? null : result.error);
    });
    return () => {
      active = false;
    };
  }, [own]);

  // Debounced search; a stale response is dropped so results never land out of order.
  useEffect(() => {
    const trimmed = query.trim();
    if (!trimmed || holdersOnly) {
      setResults([]);
      setSearching(false);
      setSearchError(null);
      return;
    }
    setSearching(true);
    let active = true;
    const handle = setTimeout(() => {
      void searchMembersForSlotAction(trimmed).then((result) => {
        if (!active) return;
        if (result.ok) {
          setResults(result.data);
          setSearchError(null);
        } else {
          setResults([]);
          setSearchError(result.error);
        }
        setSearching(false);
      });
    }, 250);
    return () => {
      active = false;
      clearTimeout(handle);
    };
  }, [query, holdersOnly]);

  const trimmed = query.trim();
  const mine = (clients ?? [])
    .map((client) => ({ ...client, pack: coveringPack(client.packs, slot) }))
    .filter((client) => !slot.packOnly || client.pack !== null);
  const shown = mine.filter((client) =>
    client.name.toLocaleLowerCase().includes(trimmed.toLocaleLowerCase()),
  );
  const known = new Set(mine.map((client) => client.memberId));
  const others = results.filter((member) => !known.has(member.id));
  const loadingOwn = own && clients === null;

  return (
    <div {...stylex.props(styles.section)}>
      <h3 {...stylex.props(styles.title)}>{t('title')}</h3>
      <Field
        label={t('searchLabel')}
        labelHidden
        size="chrome"
        type="search"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        placeholder={t(holdersOnly ? 'searchHolders' : 'searchPlaceholder')}
        disabled={busy}
        autoComplete="off"
      />
      {loadingOwn ? <p {...stylex.props(styles.hint)}>{t('loading')}</p> : null}
      {clientsError ? (
        <p role="alert" {...stylex.props(styles.error)}>
          {clientsError}
        </p>
      ) : null}
      {shown.length > 0 ? (
        <>
          <p {...stylex.props(styles.group)}>{t(slot.packOnly ? 'holders' : 'mine')}</p>
          <ul {...stylex.props(styles.list)}>
            {shown.map((client) => (
              <MemberRow
                key={client.memberId}
                label={client.name}
                meta={
                  slot.packOnly && client.pack
                    ? `${client.pack.name} · ${tSessions('packLeft', {
                        remaining: client.pack.remainingCredits,
                        total: client.pack.totalCredits,
                      })}`
                    : null
                }
                onBook={() => onBook(client.memberId)}
                booking={bookingMemberId === client.memberId}
                busy={busy}
              />
            ))}
          </ul>
        </>
      ) : null}
      {holdersOnly ? (
        shown.length > 0 || loadingOwn || clientsError ? null : (
          <p {...stylex.props(styles.hint)}>
            {mine.length === 0 ? t('noHolders') : t('noResults', { query: trimmed })}
          </p>
        )
      ) : !trimmed ? (
        <p {...stylex.props(styles.hint)}>
          {t(own ? 'hintOwn' : slot.packOnly ? 'hintPack' : 'hint')}
        </p>
      ) : searching ? (
        <p {...stylex.props(styles.hint)}>{t('searching')}</p>
      ) : searchError ? (
        <p role="alert" {...stylex.props(styles.error)}>
          {searchError}
        </p>
      ) : others.length === 0 ? (
        shown.length > 0 ? null : (
          <p {...stylex.props(styles.hint)}>{t('noResults', { query: trimmed })}</p>
        )
      ) : (
        <>
          {shown.length > 0 ? <p {...stylex.props(styles.group)}>{t('others')}</p> : null}
          <ul {...stylex.props(styles.list)}>
            {others.map((member) => (
              <MemberRow
                key={member.id}
                label={member.name?.trim() || member.email}
                meta={member.name ? member.email : null}
                onBook={() => onBook(member.id)}
                booking={bookingMemberId === member.id}
                busy={busy}
              />
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
