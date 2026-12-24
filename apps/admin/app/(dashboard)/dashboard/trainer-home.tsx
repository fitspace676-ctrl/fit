import { getLocale, getTranslations } from 'next-intl/server';
import { unmarkedSlots, type AdminServiceSession, type TrainerClientRow } from '@fit/types';
import {
  fetchAdminServiceSessions,
  fetchMyProfile,
  fetchMyScheduleTrainer,
  fetchPtSessions,
  fetchSchedule,
  fetchTrainer,
  fetchTrainerClients,
} from '@/lib/api';
import { gymCalendarContext } from '@/lib/gym-time';
import { addDays, dayWindow, toIsoDate, zonedToday } from '../classes/schedule/week';
import {
  Agenda,
  CardLink,
  CardNote,
  EmptyNote,
  HomeHeader,
  HomePage,
  MetricStrip,
  type MetricCell,
  PersonList,
  PersonRow,
  SectionCard,
  Upcoming,
  WorkArea,
  greetingLine,
  makeFormatters,
  type Formatters,
  type T,
} from './home-parts';
import { buildTrainerHome, sortClients, type TrainerHomeModel } from './trainer-home-model';

/** Days the home view looks ahead, today included. */
const WINDOW_DAYS = 7;
const CLIENTS_LIMIT = 5;
/** How far back unmarked sessions are looked for. The API lists at most 62 days at once. */
const UNMARKED_DAYS = 60;
const UNMARKED_LIMIT = 5;

/**
 * The trainer's landing page: their own day and week, from the endpoints a
 * TRAINER already holds — classes they teach (`ClassRead`), their PT sessions
 * (`PtSessionRead`) and their PT clients (`TrainerRead` + `MemberRead`). Nothing
 * gym-wide and nothing about money. Each source fails on its own: a section whose
 * fetch failed says so, the rest still render.
 */
export async function TrainerHome() {
  const [t, locale, calendar, profile, link] = await Promise.all([
    getTranslations('admin.dashboard'),
    getLocale(),
    gymCalendarContext(),
    fetchMyProfile().catch(() => null),
    fetchMyScheduleTrainer().catch(() => ({ trainerId: null })),
  ]);
  const { timeZone } = calendar;
  const now = new Date();
  const today = zonedToday(now, timeZone);
  const todayWindow = dayWindow(today, timeZone);
  const window = {
    from: todayWindow.from,
    to: dayWindow(addDays(today, WINDOW_DAYS - 1), timeZone).to,
  };

  const fmt = makeFormatters(locale, timeZone);
  const greeting = greetingLine(t, locale, timeZone, profile?.profile.name, now);

  const header = (
    <HomeHeader
      title={greeting.title}
      subtitle={t('trainer.subtitle', { date: greeting.longDate })}
    />
  );

  const trainerId = link.trainerId;
  if (!trainerId) {
    return (
      <HomePage>
        {header}
        <EmptyNote>{t('trainer.notLinked')}</EmptyNote>
      </HomePage>
    );
  }

  // The PT members actually book are service slots, keyed by the coach's staff record.
  const staffId = fetchTrainer(trainerId).then((trainer) => trainer.staffId);
  const ownSlots = (range: { from: string; to: string }) =>
    staffId.then((id) =>
      id ? fetchAdminServiceSessions({ ...range, staffId: id }) : { sessions: [] },
    );
  const [classes, pt, clients, slots, past] = await Promise.allSettled([
    fetchSchedule({ ...window, trainerId }),
    fetchPtSessions({ ...window, trainerId }),
    fetchTrainerClients(trainerId),
    ownSlots(window),
    ownSlots({
      from: dayWindow(addDays(today, -UNMARKED_DAYS), timeZone).from,
      to: todayWindow.to,
    }),
  ]);
  const scheduleFailed = classes.status === 'rejected' || pt.status === 'rejected';
  const model = buildTrainerHome({
    classes: classes.status === 'fulfilled' ? classes.value.instances : [],
    ptSessions: pt.status === 'fulfilled' ? pt.value.sessions : [],
    slots: slots.status === 'fulfilled' ? slots.value.sessions : [],
    todayEnd: todayWindow.to,
    now,
  });
  const unmarked = past.status === 'fulfilled' ? unmarkedSlots(past.value.sessions, now) : [];
  const clientRows = clients.status === 'fulfilled' ? clients.value.clients : null;

  return (
    <HomePage>
      {header}
      <Metrics t={t} fmt={fmt} model={model} clients={clientRows} />
      <WorkArea
        main={
          <>
            {unmarked.length > 0 ? (
              <Unmarked t={t} fmt={fmt} slots={unmarked} timeZone={timeZone} />
            ) : null}
            <Agenda
              t={t}
              fmt={fmt}
              items={model.today}
              failed={scheduleFailed}
              title={t('trainer.agenda.title')}
              emptyText={t('trainer.agenda.empty')}
            />
          </>
        }
        rail={
          <>
            <Upcoming t={t} fmt={fmt} items={model.upcoming} failed={scheduleFailed} />
            <Clients t={t} fmt={fmt} rows={clientRows} trainerId={trainerId} />
          </>
        }
      />
    </HomePage>
  );
}

/** Sessions that are over and still wait for "came" or "no show". Gone once each is marked. */
function Unmarked({
  t,
  fmt,
  slots,
  timeZone,
}: {
  t: T;
  fmt: Formatters;
  slots: AdminServiceSession[];
  timeZone: string;
}) {
  const dayHref = (slot: AdminServiceSession) =>
    `/classes/pt-calendar?view=day&trainerId=mine&week=${toIsoDate(
      zonedToday(new Date(slot.startsAt), timeZone),
    )}`;
  const more = slots.length - UNMARKED_LIMIT;
  return (
    <SectionCard
      icon="clock"
      title={t('trainer.unmarked.title', { count: slots.length })}
      action={more > 0 ? <CardNote>{t('trainer.upcoming.more', { count: more })}</CardNote> : null}
    >
      <CardNote>{t('trainer.unmarked.hint')}</CardNote>
      <PersonList>
        {slots.slice(0, UNMARKED_LIMIT).map((slot) => (
          <PersonRow
            key={slot.id}
            name={slot.memberName ?? slot.serviceName}
            href={dayHref(slot)}
            sub={
              slot.serviceType === 'PERSONAL_TRAINING'
                ? t('trainer.kind.ptWith', { staff: slot.staffName })
                : slot.serviceName
            }
            aside={`${fmt.date(slot.startsAt)}, ${fmt.time(slot.startsAt)}`}
          />
        ))}
      </PersonList>
    </SectionCard>
  );
}

function Metrics({
  t,
  fmt,
  model,
  clients,
}: {
  t: T;
  fmt: Formatters;
  model: TrainerHomeModel;
  clients: TrainerClientRow[] | null;
}) {
  const m = model.metrics;
  const cells: MetricCell[] = [
    {
      icon: 'calendar',
      label: t('trainer.metrics.todayClasses'),
      value: fmt.number(m.todayClasses),
      foot:
        m.todayCapacity > 0
          ? t('trainer.metrics.seats', {
              booked: fmt.number(m.todayBooked),
              capacity: fmt.number(m.todayCapacity),
            })
          : t('trainer.metrics.noClasses'),
    },
    {
      icon: 'dumbbell',
      label: t('trainer.metrics.todayPt'),
      value: fmt.number(m.todayPt),
      foot: t('trainer.metrics.ptFoot'),
    },
    {
      icon: 'chart',
      label: t('trainer.metrics.week'),
      value: fmt.number(m.weekSessions),
      foot: t('trainer.metrics.hours', { hours: fmt.number(m.weekMinutes / 60) }),
    },
    {
      icon: 'users',
      label: t('trainer.metrics.clients'),
      value: clients ? fmt.number(clients.length) : '',
      foot: clients
        ? t('trainer.metrics.clientsFoot', {
            count: clients.filter((c) => c.nextSessionAt).length,
          })
        : t('trainer.loadError'),
    },
  ];
  return <MetricStrip cells={cells} />;
}

function Clients({
  t,
  fmt,
  rows,
  trainerId,
}: {
  t: T;
  fmt: Formatters;
  rows: TrainerClientRow[] | null;
  trainerId: string;
}) {
  const shown = rows ? sortClients(rows).slice(0, CLIENTS_LIMIT) : [];
  return (
    <SectionCard
      icon="users"
      title={t('trainer.clients.title')}
      action={
        rows && rows.length > 0 ? (
          <CardLink href={`/trainers/${encodeURIComponent(trainerId)}`}>
            {t('trainer.clients.seeAll')}
          </CardLink>
        ) : null
      }
    >
      {rows === null ? (
        <EmptyNote>{t('trainer.loadError')}</EmptyNote>
      ) : shown.length === 0 ? (
        <EmptyNote>{t('trainer.clients.empty')}</EmptyNote>
      ) : (
        <PersonList>
          {shown.map((client) => (
            <PersonRow
              key={client.memberId}
              name={client.name}
              sub={
                client.nextSessionAt
                  ? t('trainer.clients.next', { date: fmt.date(client.nextSessionAt) })
                  : t('trainer.clients.noNext')
              }
              aside={t('trainer.clients.sessions', { count: client.sessionCount })}
            />
          ))}
        </PersonList>
      )}
    </SectionCard>
  );
}
