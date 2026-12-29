'use client';

import { useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import * as stylex from '@stylexjs/stylex';
import { Avatar, Badge, Banner, Button, Card, Dialog, type BadgeTone } from '@fit/ui-kit';
import { createDateTimeFormat } from '@fit/i18n';
import type { CardScanDirection, CardScanResponse, EligibilityStatus } from '@fit/types';
import { useGymTimeZone } from '@/components/gym-timezone';
import { CardTitle } from '../card-title';
import { MemberSearch } from './member-search';
import { scanCardAction, type ScanTarget } from './reception-actions';
import { useCardReader } from './use-card-reader';

/** A card left on the reader is read again; the same number this soon is one tap. */
const REPEAT_MS = 3000;

const STATUS_TONE: Record<EligibilityStatus, BadgeTone> = {
  ACTIVE: 'positive',
  FROZEN: 'pending',
  UPCOMING: 'pending',
  EXPIRED: 'danger',
};

const styles = stylex.create({
  card: { display: 'flex', flexDirection: 'column', gap: '1rem', padding: '1.25rem' },
  hint: { margin: 0, fontSize: '0.8125rem', color: 'var(--color-text-secondary)' },
  buttons: { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.75rem' },
  body: { display: 'flex', flexDirection: 'column', gap: '1rem' },
  search: {
    marginBlockStart: '1rem',
    paddingBlockStart: '1rem',
    borderBlockStartWidth: '1px',
    borderBlockStartStyle: 'solid',
    borderBlockStartColor: 'var(--color-border)',
  },
  waiting: {
    margin: 0,
    paddingBlock: '2.5rem',
    textAlign: 'center',
    fontSize: '1rem',
    fontWeight: 600,
    color: 'var(--color-text-primary)',
  },
  member: { display: 'flex', alignItems: 'center', gap: '1rem' },
  photo: {
    width: '8rem',
    height: '8rem',
    flexShrink: 0,
    objectFit: 'cover',
    borderRadius: 'var(--radius-inner)',
  },
  who: { display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: '0.5rem' },
  name: {
    margin: 0,
    fontSize: '1.25rem',
    fontWeight: 700,
    overflowWrap: 'anywhere',
    color: 'var(--color-text-primary)',
  },
  link: { fontSize: '0.8125rem', color: 'var(--color-text-accent)' },
  facts: {
    display: 'grid',
    gridTemplateColumns: 'auto 1fr',
    columnGap: '1rem',
    rowGap: '0.375rem',
    margin: 0,
    fontSize: '0.875rem',
  },
  term: { color: 'var(--color-text-secondary)' },
  value: { margin: 0, fontWeight: 600, color: 'var(--color-text-primary)' },
});

/** The theme's own wrapper: on the bare body the popup would lose the admin's colours. */
function overlayRoot(): Element {
  return document.querySelector('body [data-astryx-theme]') ?? document.body;
}

/**
 * Entry and exit by card, for a gym without a turnstile. Staff press a button and
 * the member taps their card on the USB reader; the popup shows who it is, their
 * photo and membership, and what was recorded. It keeps listening, so the next
 * member can tap without another press. A member without their card is found by
 * name in the same popup.
 */
export function CardDesk({ locationId }: { locationId: string | null }) {
  const t = useTranslations('admin.dashboard.cardDesk');
  const router = useRouter();
  const [direction, setDirection] = useState<CardScanDirection | null>(null);
  const [busy, setBusy] = useState(false);
  const [scan, setScan] = useState<{ target: ScanTarget; response: CardScanResponse } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pickedId, setPickedId] = useState<string | null>(null);
  // Counts the members recorded; each one clears the search.
  const [round, setRound] = useState(0);
  // Only the latest tap may fill the popup, and never after it moved on.
  const latest = useRef(0);
  const lastTap = useRef({ card: '', at: 0 });

  function show(next: CardScanDirection | null): void {
    latest.current += 1;
    lastTap.current = { card: '', at: 0 };
    setDirection(next);
    setScan(null);
    setError(null);
    setBusy(false);
    setPickedId(null);
    setRound((n) => n + 1);
  }

  function tapped(card: string): void {
    const now = Date.now();
    const repeat = lastTap.current.card === card && now - lastTap.current.at < REPEAT_MS;
    lastTap.current = { card, at: now };
    if (!repeat) void record({ cardNumber: card });
  }

  async function record(target: ScanTarget, confirm = false): Promise<void> {
    if (!direction) return;
    const id = ++latest.current;
    setBusy(true);
    setPickedId('gymMemberId' in target ? target.gymMemberId : null);
    setError(null);
    const result = await scanCardAction({ ...target, direction, locationId, confirm }).catch(
      () => ({ ok: false as const, error: t('failed') }),
    );
    if (result.ok && (result.data.result === 'ENTERED' || result.data.result === 'LEFT')) {
      router.refresh();
    }
    if (latest.current !== id) return;
    setBusy(false);
    setPickedId(null);
    if (result.ok) {
      setRound((n) => n + 1);
      setScan({ target, response: result.data });
    } else {
      setScan(null);
      setError(result.error);
      // Let the same card be tapped again straight away.
      lastTap.current = { card: '', at: 0 };
    }
  }

  const typed = useCardReader(direction !== null, tapped);
  const held = scan?.response.result === 'NOT_ACTIVE' || scan?.response.result === 'ALREADY_INSIDE';

  return (
    <Card padding="none" xstyle={styles.card}>
      <CardTitle icon="qr">{t('title')}</CardTitle>
      <p {...stylex.props(styles.hint)}>{t('hint')}</p>
      <div {...stylex.props(styles.buttons)}>
        <Button variant="primary" size="block" label={t('in')} onClick={() => show('IN')} />
        <Button variant="secondary" size="block" label={t('out')} onClick={() => show('OUT')} />
      </div>

      {/* A column of the reception page would confine the fixed overlay. */}
      {direction !== null
        ? createPortal(
            <Dialog
              open
              onClose={() => show(null)}
              title={direction === 'OUT' ? t('out') : t('in')}
              actions={
                <>
                  <Button
                    variant="ghost"
                    size="card"
                    label={direction === 'OUT' ? t('switchIn') : t('switchOut')}
                    onClick={() => show(direction === 'OUT' ? 'IN' : 'OUT')}
                  />
                  <Button
                    variant="secondary"
                    size="card"
                    label={t('close')}
                    onClick={() => show(null)}
                  />
                </>
              }
            >
              <div aria-live="polite" {...stylex.props(styles.body)}>
                {error ? <Banner tone="error">{error}</Banner> : null}
                {scan && !busy ? (
                  <>
                    <ScanResult response={scan.response} />
                    {held ? (
                      <Button
                        variant="primary"
                        size="block"
                        label={
                          scan.response.result === 'NOT_ACTIVE' ? t('enterAnyway') : t('enterAgain')
                        }
                        onClick={() => void record(scan.target, true)}
                      />
                    ) : null}
                  </>
                ) : null}
                {typed ? (
                  <p {...stylex.props(styles.hint)}>{t('typed', { card: typed })}</p>
                ) : busy ? (
                  <p {...stylex.props(styles.waiting)}>{t('checking')}</p>
                ) : scan ? (
                  <p {...stylex.props(styles.hint)}>{t('waitingNext')}</p>
                ) : (
                  <p {...stylex.props(styles.waiting)}>{t('waiting')}</p>
                )}
              </div>
              <div {...stylex.props(styles.body, styles.search)}>
                <MemberSearch
                  key={round}
                  placeholder={t('search')}
                  hint={t('searchHint')}
                  action={direction === 'OUT' ? t('out') : t('in')}
                  busyId={pickedId}
                  onPick={(member) => void record({ gymMemberId: member.id })}
                />
              </div>
            </Dialog>,
            overlayRoot(),
          )
        : null}
    </Card>
  );
}

function ScanResult({ response }: { response: CardScanResponse }) {
  const t = useTranslations('admin.dashboard.cardDesk');
  const locale = useLocale();
  const timeZone = useGymTimeZone();
  const { member, result } = response;
  const date = createDateTimeFormat(locale, { dateStyle: 'medium', timeZone });
  const time = createDateTimeFormat(locale, {
    hour: '2-digit',
    minute: '2-digit',
    timeZone,
  });
  const recorded = result === 'ENTERED' || result === 'LEFT';

  const facts: [string, string][] = [[t('plan'), member.planName ?? t('noPlan')]];
  if (member.startsAt) {
    facts.push([t('starts'), date.format(new Date(member.startsAt))]);
  } else if (member.endsAt) {
    const over = new Date(member.endsAt).getTime() < Date.now();
    facts.push([over ? t('ended') : t('until'), date.format(new Date(member.endsAt))]);
  }
  if (response.checkedInAt) {
    facts.push([t('enteredAt'), time.format(new Date(response.checkedInAt))]);
  }
  if (response.checkedOutAt) {
    facts.push([t('leftAt'), time.format(new Date(response.checkedOutAt))]);
  }

  return (
    <>
      <Banner tone={recorded ? 'success' : 'error'}>{t(`result.${result}`)}</Banner>
      <div {...stylex.props(styles.member)}>
        {member.photoUrl ? (
          <img src={member.photoUrl} alt="" {...stylex.props(styles.photo)} />
        ) : (
          <Avatar name={member.name} size={128} />
        )}
        <div {...stylex.props(styles.who)}>
          <p {...stylex.props(styles.name)}>{member.name}</p>
          <Badge tone={STATUS_TONE[member.status]} label={t(`status.${member.status}`)} />
          <Link href={`/members/${encodeURIComponent(member.id)}`} {...stylex.props(styles.link)}>
            {t('openProfile')}
          </Link>
        </div>
      </div>
      <dl {...stylex.props(styles.facts)}>
        {facts.map(([term, value]) => (
          <FactRow key={term} term={term} value={value} />
        ))}
      </dl>
    </>
  );
}

function FactRow({ term, value }: { term: string; value: string }) {
  return (
    <>
      <dt {...stylex.props(styles.term)}>{term}</dt>
      <dd {...stylex.props(styles.value)}>{value}</dd>
    </>
  );
}
