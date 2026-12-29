'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import * as stylex from '@stylexjs/stylex';
import { Banner, Button } from '@fit/ui-kit';
import { Icon } from '@/components/ui';
import { searchCheckInMembersAction, type CheckInCandidate } from './reception-actions';

/** Wait this long after the last keystroke before searching. */
const SEARCH_DEBOUNCE_MS = 250;

const styles = stylex.create({
  searchWrap: {
    position: 'relative',
  },
  searchIcon: {
    position: 'absolute',
    insetInlineStart: '0.875rem',
    top: '50%',
    transform: 'translateY(-50%)',
    width: '1.125rem',
    height: '1.125rem',
    color: 'var(--color-text-secondary)',
    pointerEvents: 'none',
  },
  input: {
    width: '100%',
    height: '2.75rem',
    paddingInlineStart: '2.5rem',
    paddingInlineEnd: '0.875rem',
    borderRadius: 'var(--radius-element)',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: { default: 'var(--color-border)', ':focus': 'var(--color-accent)' },
    backgroundColor: 'var(--color-background-body)',
    color: 'var(--color-text-primary)',
    fontSize: '0.9375rem',
    outline: 'none',
  },
  list: {
    listStyle: 'none',
    margin: 0,
    padding: 0,
    display: 'flex',
    flexDirection: 'column',
  },
  row: {
    display: 'flex',
    alignItems: 'center',
    gap: '0.75rem',
    paddingBlock: '0.625rem',
    borderBlockStartWidth: '1px',
    borderBlockStartStyle: 'solid',
    borderBlockStartColor: 'var(--color-border)',
  },
  main: {
    flex: 1,
    minWidth: 0,
    display: 'flex',
    flexDirection: 'column',
    gap: '0.125rem',
  },
  name: {
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    fontSize: '0.875rem',
    fontWeight: 600,
    color: 'var(--color-text-primary)',
  },
  sub: {
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    fontSize: '0.75rem',
    color: 'var(--color-text-secondary)',
  },
  hint: {
    margin: 0,
    fontSize: '0.8125rem',
    color: 'var(--color-text-secondary)',
  },
});

/**
 * The desk's member search: matches as staff type, each with one button. Remount
 * it (a new `key`) to clear it for the next member.
 */
export function MemberSearch({
  placeholder,
  hint,
  action,
  busyId,
  onPick,
  onType,
  children,
}: {
  placeholder: string;
  /** Shown until something is typed. */
  hint: string;
  /** Label of the button on every match. */
  action: string;
  /** The member being recorded; every button waits meanwhile. */
  busyId: string | null;
  onPick: (member: CheckInCandidate) => void;
  onType?: () => void;
  /** Sits between the field and the matches. */
  children?: ReactNode;
}) {
  const t = useTranslations('admin.dashboard.reception');
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<CheckInCandidate[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const latest = useRef('');

  useEffect(() => {
    const trimmed = query.trim();
    latest.current = trimmed;
    if (!trimmed) {
      setResults(null);
      setError(null);
      return;
    }
    const timer = setTimeout(() => {
      void searchCheckInMembersAction(trimmed)
        .catch(() => ({ ok: false as const, error: t('searchFailed') }))
        .then((result) => {
          if (latest.current !== trimmed) return;
          if (result.ok) {
            setResults(result.data);
            setError(null);
          } else {
            setError(result.error);
          }
        });
    }, SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [query, t]);

  return (
    <>
      <div {...stylex.props(styles.searchWrap)}>
        <Icon name="search" {...stylex.props(styles.searchIcon)} />
        <input
          type="search"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            onType?.();
          }}
          placeholder={placeholder}
          aria-label={placeholder}
          autoComplete="off"
          {...stylex.props(styles.input)}
        />
      </div>

      {children}
      {error ? <Banner tone="error">{error}</Banner> : null}

      {results === null ? (
        <p {...stylex.props(styles.hint)}>{hint}</p>
      ) : results.length === 0 ? (
        <p {...stylex.props(styles.hint)}>{t('checkIn.noMatch', { query: query.trim() })}</p>
      ) : (
        <ul {...stylex.props(styles.list)}>
          {results.map((member) => (
            <li key={member.id} {...stylex.props(styles.row)}>
              <span {...stylex.props(styles.main)}>
                <span {...stylex.props(styles.name)}>{member.name}</span>
                <span {...stylex.props(styles.sub)}>
                  {[member.phone, member.planName ?? t('checkIn.noPlan')]
                    .filter(Boolean)
                    .join(' · ')}
                </span>
              </span>
              <Button
                variant="primary"
                size="inline"
                label={busyId === member.id ? t('checkIn.saving') : action}
                loading={busyId === member.id}
                disabled={busyId !== null}
                onClick={() => onPick(member)}
              />
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
