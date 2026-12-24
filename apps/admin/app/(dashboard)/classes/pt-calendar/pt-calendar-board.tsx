'use client';

import { useCallback, useMemo, useState, useTransition } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import * as stylex from '@stylexjs/stylex';
import { Dialog } from '@astryxdesign/core/Dialog';
import { DialogHeader } from '@/components/ui/dialog-header';
import { Layout, LayoutContent } from '@astryxdesign/core/Layout';
import type { AdminPtSession, AdminServiceSession, ClassInstanceStatus } from '@fit/types';
import { Badge, Button, Card, type BadgeTone } from '@fit/ui-kit';
import { Icon } from '@/components/ui';
import { LIVE_REFRESH_MS, useLiveRefresh } from '@/hooks/use-live-refresh';
import { useSlideDrawer } from '@/hooks/use-slide-drawer';
import {
  CalendarBoard,
  FilterSelect,
  type CalendarEvent,
  type ScheduleOption,
  type ScheduleView,
} from '../schedule/calendar-board';
import { zonedClock, zonedIsoDate } from '../schedule/week';
import { AddSlotDrawer, type ServiceOption, type SlotSeed } from './add-slot-drawer';
import { SlotDetail } from './slot-detail';
import { cancelPtSessionAction, completePtSessionAction } from './pt-session-actions';

const STATUS_TONES: Record<ClassInstanceStatus, BadgeTone> = {
  SCHEDULED: 'positive',
  COMPLETED: 'neutral',
  CANCELED: 'danger',
};

const styles = stylex.create({
  /** Icon size inside a kit `Button`. */
  kitGlyph: { height: '1rem', width: '1rem' },
  drawer: {
    height: 'calc(100dvh - 1.5rem)',
    borderRadius: 'var(--radius-container)',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'var(--color-border-emphasized)',
    backgroundColor: 'var(--color-background-body)',
    boxShadow: 'var(--shadow-high)',
  },
  drawerHead: { paddingBlock: '0.5rem' },
  drawerContent: { padding: '1.5rem', display: 'flex', flexDirection: 'column', gap: '1.25rem' },
  detailRow: { display: 'flex', flexDirection: 'column', gap: '0.25rem' },
  detailLabel: {
    fontSize: '0.6875rem',
    fontWeight: 700,
    textTransform: 'uppercase',
    letterSpacing: '0.05em',
    color: 'var(--color-text-secondary)',
  },
  detailValue: { fontSize: '0.9375rem', color: 'var(--color-text-primary)' },
  detailActions: { display: 'flex', gap: '0.75rem', marginTop: '0.5rem' },
  errorCard: {
    display: 'flex',
    alignItems: 'flex-start',
    gap: '0.75rem',
    padding: '1rem',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'var(--color-error)',
    backgroundColor: 'var(--color-error-muted)',
  },
  errorIcon: {
    marginTop: '0.125rem',
    width: '1.25rem',
    height: '1.25rem',
    flexShrink: 0,
    color: 'var(--color-error)',
  },
  errorText: { margin: 0, fontSize: '0.875rem', color: 'var(--color-error)' },
});

/**
 * One thing on the PT calendar, in the shape the shared calendar draws, still
 * holding the record it came from so the right detail drawer can open on it:
 * a session on the trainer calendar, or a service slot a member can book.
 */
export type PtCalendarEvent = CalendarEvent &
  ({ kind: 'session'; session: AdminPtSession } | { kind: 'slot'; slot: AdminServiceSession });

/**
 * A stable hue for a name, so the same trainer wears the same colour on every
 * card without anyone having to pick one. Sessions with a workout type wear
 * that type's colour instead, exactly as a class does.
 */
function hueOf(name: string): number {
  let hash = 0;
  for (const ch of name) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  return hash % 360;
}

function colorFor(name: string): string {
  return `hsl(${hueOf(name)} 55% 42%)`;
}

/** The service slot's own states, in the calendar's three-word vocabulary. */
function slotStatus(slot: AdminServiceSession): ClassInstanceStatus {
  switch (slot.status) {
    case 'COMPLETED':
    case 'NO_SHOW':
      return 'COMPLETED';
    case 'CANCELLED':
      return 'CANCELED';
    case 'OPEN':
      // Nobody took it and its time has gone.
      return Date.parse(slot.endsAt) <= Date.now() ? 'COMPLETED' : 'SCHEDULED';
    default:
      return 'SCHEDULED';
  }
}

/**
 * How a slot ended, or that it is waiting for someone to say: a booked slot whose
 * time has passed is not "completed" until the visit is confirmed.
 */
function slotOutcomeKey(slot: AdminServiceSession): string | null {
  if (slot.status === 'COMPLETED') return 'attended';
  if (slot.status === 'NO_SHOW') return 'noShow';
  if (Date.parse(slot.endsAt) > Date.now()) return null;
  if (slot.status === 'BOOKED') return 'toConfirm';
  return slot.status === 'OPEN' ? 'unbooked' : null;
}

/**
 * The Classes hub's PT Calendar: the shared {@link CalendarBoard} - the same
 * toolbar, the same day / week / month / list views as the class Schedule -
 * drawn over every trainer's one-to-one sessions and every service slot in the
 * window, with a trainer filter, the "Open a slot" drawer (seeded by
 * click-to-create), and a detail drawer per kind of record.
 *
 * Two kinds of record share the calendar because the product records a PT
 * session in two places: the trainer calendar (`PtSession` - a trainer and a
 * time) and a service slot (`ServiceSession` - a staff member, a time, and the
 * member who booked it). The trainer filter narrows the first kind only: a
 * slot is keyed by staff member, not trainer profile, and there is no link to
 * narrow it by. The category filter narrows the second kind only: a category
 * belongs to a service, and the trainer calendar has none.
 */
export function PtCalendarBoard({
  view,
  weekStart,
  monthAnchor,
  dayAnchor,
  sessions,
  slots,
  services,
  trainers,
  trainerId,
  ownTrainerId = null,
  ownStaffId = null,
  categories,
  categoryId,
  canWrite,
  canMarkPaid = false,
  canAdd = canWrite,
  showTrainerFilter = true,
  timeZone,
  openHour,
  closeHour,
}: {
  view: ScheduleView;
  weekStart: string;
  monthAnchor: string;
  dayAnchor: string;
  sessions: AdminPtSession[];
  /** The service slots (open / booked / done) in the same window. */
  slots: AdminServiceSession[];
  /** ACTIVE services the "Open a slot" drawer can pick from. */
  services: ServiceOption[];
  /** The trainer filter's options. */
  trainers: ScheduleOption[];
  /** The trainer the URL narrows to, `'mine'` for the coach's own, or '' for everyone. */
  trainerId: string;
  /** The signed-in staffer's own coach profile, when they have one — shows "My PT". */
  ownTrainerId?: string | null;
  /** The coach's own staff record — slots on it are theirs to book / cancel / complete. */
  ownStaffId?: string | null;
  /** The service-category filter's options (the gym's own categories, from Services). */
  categories: ScheduleOption[];
  /** The category the URL narrows to, or '' for all. */
  categoryId: string;
  /** Cancel / complete / book — the full `PtSessionManage` capability. */
  canWrite: boolean;
  /** `BillingManage` - mark a session's invoice paid. */
  canMarkPaid?: boolean;
  /** Open new slots — `PtSessionManage`, or a coach on their own services. */
  canAdd?: boolean;
  /** The trainer dropdown — managers pick a coach; a coach only toggles "My PT". */
  showTrainerFilter?: boolean;
  /** The gym's IANA zone - the grid's rows and clock labels are read on it. */
  timeZone: string;
  /** The gym's opening window, from Settings > Business hours. */
  openHour: number;
  closeHour: number;
}) {
  const t = useTranslations('admin.ptCalendar');
  const locale = useLocale();
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();

  // `?kind=single|pack`: individual sessions, or the ones for pack holders.
  const kindParam = searchParams.get('kind');
  const kind = kindParam === 'single' || kindParam === 'pack' ? kindParam : '';

  // Both kinds mapped into one ordered list, so the calendar buckets and sorts
  // them together the way it does classes.
  const events = useMemo<PtCalendarEvent[]>(() => {
    const fallbackTitle = t('session.title');
    const openLabel = t('slot.open');
    // The trainer has a line of their own, so a title says what the session is and
    // whether it is an individual one or a pack's.
    const slotTitle = (slot: AdminServiceSession) =>
      [
        slot.serviceType === 'PERSONAL_TRAINING' ? t('slot.personal') : slot.serviceName,
        t(slot.packOnly ? 'slot.pack' : 'slot.single'),
      ].join(' · ');
    const outcomeLabel = (slot: AdminServiceSession) => {
      const key = slotOutcomeKey(slot);
      return key ? t(`slot.${key}`) : null;
    };
    const mapped: PtCalendarEvent[] = [
      // A session on the trainer calendar is an individual one.
      ...(kind === 'pack' ? [] : sessions).map(
        (session): PtCalendarEvent => ({
          kind: 'session',
          session,
          id: `session:${session.id}`,
          title: session.classTypeName ?? fallbackTitle,
          color: session.classTypeColor ?? colorFor(session.trainerName),
          startsAt: session.startsAt,
          endsAt: session.endsAt,
          durationMinutes: session.durationMinutes,
          trainerName: session.trainerName,
          locationName: null,
          room: null,
          capacity: null,
          bookedCount: null,
          status: session.status,
          subtitle: null,
        }),
      ),
      ...slots
        .filter((slot) => kind === '' || slot.packOnly === (kind === 'pack'))
        .map(
          (slot): PtCalendarEvent => ({
            kind: 'slot',
            slot,
            id: `slot:${slot.id}`,
            title: slotTitle(slot),
            color: colorFor(slot.staffName),
            startsAt: slot.startsAt,
            endsAt: slot.endsAt,
            durationMinutes: slot.durationMinutes,
            trainerName: slot.staffName,
            locationName: null,
            room: null,
            capacity: null,
            bookedCount: null,
            status: slotStatus(slot),
            subtitle: slot.status === 'OPEN' ? openLabel : slot.memberName,
            statusLabel: outcomeLabel(slot),
          }),
        ),
    ];
    return mapped.sort((a, b) => a.startsAt.localeCompare(b.startsAt));
  }, [sessions, slots, kind, t]);

  // The trainer and the desk both confirm visits: what one of them marks reaches
  // the other's open calendar, and their open drawer, without a reload.
  useLiveRefresh(LIVE_REFRESH_MS.ptCalendar);

  const [pickedSession, setSelected] = useState<AdminPtSession | null>(null);
  const selected = sessions.find((session) => session.id === pickedSession?.id) ?? pickedSession;
  const detail = useSlideDrawer();
  const [pickedSlot, setSelectedSlot] = useState<AdminServiceSession | null>(null);
  const selectedSlot = slots.find((slot) => slot.id === pickedSlot?.id) ?? pickedSlot;
  // The drawer opens on the day in view, or today when that is already behind us.
  const inView = view === 'day' ? dayAnchor : weekStart;
  const todayIso = zonedIsoDate(new Date(), timeZone);
  const slotDate = inView < todayIso ? todayIso : inView;
  const ownsSelected =
    ownStaffId !== null && selectedSlot !== null && selectedSlot.staffId === ownStaffId;
  const slotDetail = useSlideDrawer();

  const openEvent = useCallback(
    (event: PtCalendarEvent) => {
      if (event.kind === 'session') {
        setSelected(event.session);
        detail.open();
      } else {
        setSelectedSlot(event.slot);
        slotDetail.open();
      }
    },
    [detail, slotDetail],
  );

  // Click-to-create: the slot the operator pointed at, and a counter that asks
  // the "Open a slot" drawer to open on it - the class schedule's own mechanism.
  const [slotSeed, setSlotSeed] = useState<SlotSeed | undefined>(undefined);
  const [slotRequests, setSlotRequests] = useState(0);
  const pickSlot = useCallback((dayIso: string, startTime: string) => {
    setSlotSeed({ date: dayIso, time: startTime });
    setSlotRequests((count) => count + 1);
  }, []);

  /** Push a new URL with a batch of params set (or removed when null/empty). */
  const setParams = useCallback(
    (entries: Record<string, string | null>) => {
      const next = new URLSearchParams(searchParams.toString());
      for (const [key, value] of Object.entries(entries)) {
        if (value === null || value === '') next.delete(key);
        else next.set(key, value);
      }
      const qs = next.toString();
      router.push(qs ? `${pathname}?${qs}` : pathname);
    },
    [pathname, router, searchParams],
  );

  const hasFilters = trainerId !== '' || categoryId !== '' || kind !== '';

  return (
    <CalendarBoard
      view={view}
      weekStart={weekStart}
      monthAnchor={monthAnchor}
      dayAnchor={dayAnchor}
      events={events}
      filtered={hasFilters}
      timeZone={timeZone}
      openHour={openHour}
      closeHour={closeHour}
      t={t}
      onOpen={openEvent}
      onPickSlot={canAdd ? pickSlot : null}
      action={
        canAdd ? (
          <AddSlotDrawer
            services={services}
            defaultDate={slotDate}
            timeZone={timeZone}
            seed={slotSeed}
            openToken={slotRequests}
          />
        ) : null
      }
      filters={
        <>
          {/* "My PT" is its own toggle, as on the class schedule: the calendar
              opens on every trainer and a coach narrows to theirs with one press. */}
          {ownTrainerId ? (
            <Button
              variant={trainerId === 'mine' ? 'primary' : 'secondary'}
              size="inline"
              aria-pressed={trainerId === 'mine'}
              onClick={() => setParams({ trainerId: trainerId === 'mine' ? null : 'mine' })}
              icon={<Icon name="user" {...stylex.props(styles.kitGlyph)} />}
              label={t('filters.mySessions')}
            />
          ) : null}
          {showTrainerFilter ? (
            <FilterSelect
              label={t('filters.trainer')}
              value={trainerId === 'mine' ? '' : trainerId}
              allLabel={t('filters.allTrainers')}
              options={trainers}
              onChange={(value) => setParams({ trainerId: value })}
            />
          ) : null}
          <FilterSelect
            label={t('filters.kind')}
            value={kind}
            allLabel={t('filters.allKinds')}
            options={[
              { id: 'single', name: t('filters.single') },
              { id: 'pack', name: t('filters.pack') },
            ]}
            onChange={(value) => setParams({ kind: value })}
          />
          <FilterSelect
            label={t('filters.category')}
            value={categoryId}
            allLabel={t('filters.allCategories')}
            options={categories}
            onChange={(value) => setParams({ categoryId: value })}
          />
          {hasFilters ? (
            <Button
              variant="ghost"
              size="inline"
              onClick={() => setParams({ trainerId: null, categoryId: null, kind: null })}
              icon={<Icon name="x" {...stylex.props(styles.kitGlyph)} />}
              label={t('filters.clear')}
            />
          ) : null}
        </>
      }
    >
      <PtSessionDetail
        drawer={detail}
        session={selected}
        timeZone={timeZone}
        canWrite={canWrite}
        onChanged={() => router.refresh()}
      />
      <SlotDetail
        drawer={slotDetail}
        slot={selectedSlot}
        locale={locale}
        timeZone={timeZone}
        canWrite={canWrite || ownsSelected}
        own={ownsSelected}
        canMarkPaid={canMarkPaid}
        onChanged={() => router.refresh()}
      />
    </CalendarBoard>
  );
}

/** The session detail drawer - workout type, time, status, notes + cancel / complete. */
function PtSessionDetail({
  drawer,
  session,
  timeZone,
  canWrite,
  onChanged,
}: {
  drawer: ReturnType<typeof useSlideDrawer>;
  session: AdminPtSession | null;
  timeZone: string;
  canWrite: boolean;
  onChanged: () => void;
}) {
  const t = useTranslations('admin.ptCalendar');
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  if (!session) return null;

  const isScheduled = session.status === 'SCHEDULED';
  const clock = (iso: string) => zonedClock(new Date(iso), timeZone);

  function run(action: (id: string) => Promise<{ ok: boolean; error?: string }>): void {
    if (!session) return;
    setError(null);
    const id = session.id;
    startTransition(async () => {
      const result = await action(id);
      if (result.ok) {
        onChanged();
        drawer.requestClose();
      } else {
        setError(result.error ?? t('session.unexpected'));
        onChanged();
      }
    });
  }

  return (
    <Dialog
      isOpen={drawer.isOpen}
      onOpenChange={drawer.handleOpenChange}
      purpose="info"
      aria-label={t('session.title')}
      width="30rem"
      maxHeight="100dvh"
      position={{ top: '0.75rem', right: '0.75rem', bottom: '0.75rem' }}
      padding={6}
      xstyle={[styles.drawer, drawer.motion]}
    >
      <Layout
        height="fill"
        header={
          <DialogHeader
            title={t('session.title')}
            hasDivider={false}
            onOpenChange={drawer.handleOpenChange}
            xstyle={styles.drawerHead}
          />
        }
        content={
          <LayoutContent padding={0} isScrollable xstyle={styles.drawerContent}>
            <div {...stylex.props(styles.detailRow)}>
              <span {...stylex.props(styles.detailLabel)}>{t('session.trainer')}</span>
              <span {...stylex.props(styles.detailValue)}>{session.trainerName}</span>
            </div>
            <div {...stylex.props(styles.detailRow)}>
              <span {...stylex.props(styles.detailLabel)}>{t('session.workoutType')}</span>
              <span {...stylex.props(styles.detailValue)}>{session.classTypeName ?? '-'}</span>
            </div>
            <div {...stylex.props(styles.detailRow)}>
              <span {...stylex.props(styles.detailLabel)}>{t('session.when')}</span>
              <span {...stylex.props(styles.detailValue)}>
                {clock(session.startsAt)}-{clock(session.endsAt)} ·{' '}
                {t('day.minutes', { count: session.durationMinutes })}
              </span>
            </div>
            <div {...stylex.props(styles.detailRow)}>
              <span {...stylex.props(styles.detailLabel)}>{t('session.branch')}</span>
              {/*
                The door this hour was booked at, and a dash when the session has
                none — never a blank line, which reads as a row that failed to
                render. Unattributed is a real state: Stage 6 gives a PT session the
                branch it was created with, or the coach's branch when they are
                rostered at exactly one, and otherwise leaves it null rather than
                inventing a room. Only reachable in all-branches mode, since a
                filtered week matches by equality.
              */}
              <span {...stylex.props(styles.detailValue)}>{session.locationName ?? '-'}</span>
            </div>
            <div {...stylex.props(styles.detailRow)}>
              <span {...stylex.props(styles.detailLabel)}>{t('session.status')}</span>
              <span>
                <Badge tone={STATUS_TONES[session.status]} label={t(`status.${session.status}`)} />
              </span>
            </div>
            {session.notes ? (
              <div {...stylex.props(styles.detailRow)}>
                <span {...stylex.props(styles.detailLabel)}>{t('session.notes')}</span>
                <span {...stylex.props(styles.detailValue)}>{session.notes}</span>
              </div>
            ) : null}

            {error ? (
              <Card padding="none" xstyle={styles.errorCard}>
                <Icon name="info" {...stylex.props(styles.errorIcon)} />
                <p role="alert" {...stylex.props(styles.errorText)}>
                  {error}
                </p>
              </Card>
            ) : null}

            {canWrite && isScheduled ? (
              <div {...stylex.props(styles.detailActions)}>
                <Button
                  variant="primary"
                  size="card"
                  onClick={() => run(completePtSessionAction)}
                  disabled={pending}
                  label={t('session.markComplete')}
                />
                <Button
                  variant="secondary"
                  size="card"
                  onClick={() => run(cancelPtSessionAction)}
                  disabled={pending}
                  label={t('session.cancel')}
                />
              </div>
            ) : null}
          </LayoutContent>
        }
      />
    </Dialog>
  );
}
