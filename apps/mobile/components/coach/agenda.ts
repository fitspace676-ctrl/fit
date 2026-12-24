// The coach's agenda: classes and session slots as one list of things that
// happen at a time.
//
// A coach's day is not two schedules. The 09:00 class and the 10:30 session are
// both "where I have to be", so every coach screen that shows time (Today, the
// schedule's day list) reads this one merged, sorted list rather than two
// queries it has to interleave itself. Pure: no React, no clock of its own.
//
// What is left out on purpose: a cancelled class and a cancelled slot. They
// hold nobody's time, and a coach who has just cancelled a session expects it
// gone from the day, not struck through in it.

import type { AdminScheduleInstance, AdminServiceSession, TrainerClientRow } from '@fit/types';

import { localDayKey } from '../services/date-format';

/** Where an item sits against the clock. Exactly one item is `next`. */
export type AgendaPhase = 'done' | 'now' | 'next' | 'later';

interface AgendaBase {
  readonly id: string;
  readonly title: string;
  readonly startsAt: string;
  readonly endsAt: string;
  readonly durationMinutes: number;
  /** Branch and room, joined; `null` when the row carries neither. */
  readonly place: string | null;
  readonly phase: AgendaPhase;
}

/** A group class occurrence. */
export interface AgendaClass extends AgendaBase {
  readonly kind: 'class';
  readonly booked: number;
  readonly capacity: number;
  /** The coach profile it is assigned to, when it has one. */
  readonly trainerId: string | null;
  readonly trainerName: string | null;
}

/** A session slot: open, or booked by a member. */
export interface AgendaSlot extends AgendaBase {
  readonly kind: 'slot';
  readonly status: AdminServiceSession['status'];
  readonly serviceType: AdminServiceSession['serviceType'];
  readonly memberName: string | null;
  readonly staffId: string;
  readonly staffName: string;
  /** For pack holders only, rather than a single paid session. */
  readonly packOnly: boolean;
}

export type AgendaItem = AgendaClass | AgendaSlot;

function joinPlace(...parts: readonly (string | null)[]): string | null {
  const kept = parts.filter((part): part is string => part !== null && part.trim() !== '');
  return kept.length > 0 ? kept.join(' · ') : null;
}

/**
 * Merge classes and slots into one list, oldest first, with each item's phase
 * against `now`. Cancelled rows are dropped.
 */
export function buildAgenda(input: {
  classes: readonly AdminScheduleInstance[];
  slots: readonly AdminServiceSession[];
  now: Date;
}): AgendaItem[] {
  const merged: Omit<AgendaItem, 'phase'>[] = [
    ...input.classes
      .filter((row) => row.status !== 'CANCELED')
      .map(
        (row): Omit<AgendaClass, 'phase'> => ({
          kind: 'class',
          id: row.id,
          title: row.title,
          startsAt: row.startsAt,
          endsAt: row.endsAt,
          durationMinutes: row.durationMinutes,
          place: joinPlace(row.locationName, row.room),
          booked: row.bookedCount,
          capacity: row.capacity,
          trainerId: row.trainerId ?? null,
          trainerName: row.trainerName,
        }),
      ),
    ...input.slots
      .filter((row) => row.status !== 'CANCELLED')
      .map(
        (row): Omit<AgendaSlot, 'phase'> => ({
          kind: 'slot',
          id: row.id,
          title: row.serviceName,
          serviceType: row.serviceType,
          startsAt: row.startsAt,
          endsAt: row.endsAt,
          durationMinutes: row.durationMinutes,
          place: joinPlace(row.locationName),
          status: row.status,
          memberName: row.memberName,
          staffId: row.staffId,
          staffName: row.staffName,
          packOnly: row.packOnly,
        }),
      ),
  ];

  merged.sort(
    (a, b) =>
      Date.parse(a.startsAt) - Date.parse(b.startsAt) ||
      // A stable order for two things at the same minute: classes first, then by id.
      a.kind.localeCompare(b.kind) ||
      a.id.localeCompare(b.id),
  );

  const now = input.now.getTime();
  let nextMarked = false;
  return merged.map((item): AgendaItem => {
    const start = Date.parse(item.startsAt);
    const end = Date.parse(item.endsAt);
    let phase: AgendaPhase = 'later';
    if (end <= now) {
      phase = 'done';
    } else if (start <= now) {
      phase = 'now';
    } else if (!nextMarked) {
      phase = 'next';
      nextMarked = true;
    }
    return { ...item, phase } as AgendaItem;
  });
}

/** The items that start on the local calendar day `dayKey` (`YYYY-MM-DD`). */
export function agendaOn(items: readonly AgendaItem[], dayKey: string): AgendaItem[] {
  return items.filter((item) => localDayKey(item.startsAt) === dayKey);
}

/** How many items start on each local day, for the week strip's dots. */
export function agendaCounts(items: readonly AgendaItem[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const item of items) {
    const key = localDayKey(item.startsAt);
    counts[key] = (counts[key] ?? 0) + 1;
  }
  return counts;
}

/** The four figures at the top of Today. */
export interface AgendaMetrics {
  readonly todayClasses: number;
  readonly todayBooked: number;
  readonly todayCapacity: number;
  /** Session slots today, open ones included. */
  readonly todaySessions: number;
  /** Of those, the ones a member has booked. */
  readonly todaySessionsBooked: number;
  /** Everything in the window the list covers. */
  readonly weekItems: number;
  readonly weekMinutes: number;
}

export function agendaMetrics(items: readonly AgendaItem[], todayKey: string): AgendaMetrics {
  const today = agendaOn(items, todayKey);
  const classes = today.filter((item): item is AgendaClass => item.kind === 'class');
  const slots = today.filter((item): item is AgendaSlot => item.kind === 'slot');
  return {
    todayClasses: classes.length,
    todayBooked: classes.reduce((sum, item) => sum + item.booked, 0),
    todayCapacity: classes.reduce((sum, item) => sum + item.capacity, 0),
    todaySessions: slots.length,
    todaySessionsBooked: slots.filter((item) => item.status !== 'OPEN').length,
    weekItems: items.length,
    weekMinutes: items.reduce((sum, item) => sum + item.durationMinutes, 0),
  };
}

/**
 * Clients with a session ahead first (soonest first), then the rest by their
 * most recent session. The order a coach scans for "who am I seeing next".
 */
export function sortClients(clients: readonly TrainerClientRow[]): TrainerClientRow[] {
  return [...clients].sort((a, b) => {
    if (a.nextSessionAt && b.nextSessionAt) {
      return Date.parse(a.nextSessionAt) - Date.parse(b.nextSessionAt);
    }
    if (a.nextSessionAt || b.nextSessionAt) {
      return a.nextSessionAt ? -1 : 1;
    }
    return (
      Date.parse(b.lastSessionAt ?? '1970-01-01') - Date.parse(a.lastSessionAt ?? '1970-01-01') ||
      a.name.localeCompare(b.name)
    );
  });
}

/**
 * What a slot's status lets its coach do right now.
 *
 * Mirrors the API's own rules (`service-sessions.service.ts`): a member is
 * booked into an OPEN slot that has not started; complete and no-show need a
 * BOOKED slot that HAS started; cancel takes OPEN or BOOKED; reopen undoes a
 * complete or a no-show.
 */
export interface SlotActions {
  readonly book: boolean;
  readonly complete: boolean;
  readonly noShow: boolean;
  readonly cancel: boolean;
  readonly reopen: boolean;
  /** BOOKED but not started yet: complete / no-show come later. */
  readonly waitingToStart: boolean;
}

export function slotActions(
  slot: Pick<AdminServiceSession, 'status' | 'startsAt'>,
  now: Date,
): SlotActions {
  const started = Date.parse(slot.startsAt) <= now.getTime();
  const booked = slot.status === 'BOOKED';
  return {
    book: slot.status === 'OPEN' && !started,
    complete: booked && started,
    noShow: booked && started,
    cancel: slot.status === 'OPEN' || booked,
    reopen: slot.status === 'COMPLETED' || slot.status === 'NO_SHOW',
    waitingToStart: booked && !started,
  };
}
