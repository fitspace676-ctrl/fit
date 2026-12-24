import { afterEach, describe, expect, it, vi } from 'vitest';
import { env } from '../env';
import { ApiError } from '../http/api-error';
import { COACH_ENDPOINTS } from './endpoints';
import {
  coachPath,
  listSchedule,
  listSlots,
  getClassInstance,
  markAttendance,
  bookSlotForMember,
  changeSlot,
  addMemberNote,
  changeMyPassword,
  searchMembers,
  getMyCoach,
  getMyPermissions,
  getOwnClientSessions,
  listOwnClients,
  listOwnServices,
  listCoachClients,
  getCoachAvailability,
  getMember,
  openSlot,
} from './coach';

function transport(body: unknown = {}, status = 200) {
  const fetcher = vi.fn((_url: string, _init: RequestInit) =>
    Promise.resolve(
      new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json' },
      }),
    ),
  );
  vi.stubGlobal('fetch', fetcher);
  return fetcher;
}
afterEach(() => vi.unstubAllGlobals());

describe('coach API contracts', () => {
  it('encodes path parameters and refuses missing ids', () => {
    expect(coachPath(COACH_ENDPOINTS.getClassInstance, { id: 'class/one' })).toBe(
      '/admin/schedule/instances/class%2Fone',
    );
    expect(() => coachPath(COACH_ENDPOINTS.getClassInstance)).toThrow('Missing path parameter');
  });
  it('passes the window and identity filters separately to both agendas', async () => {
    const fetcher = transport();
    await listSchedule({ from: 'start', to: 'end', trainerId: 'trainer-1' });
    await listSlots({ from: 'start', to: 'end', staffId: 'staff-1' });
    expect(fetcher.mock.calls[0]?.[0]).toBe(
      `${env.apiUrl}/admin/schedule?from=start&to=end&trainerId=trainer-1`,
    );
    expect(fetcher.mock.calls[1]?.[0]).toBe(
      `${env.apiUrl}/admin/service-sessions?from=start&to=end&staffId=staff-1`,
    );
  });
  it('sends the attendance roster and booking body without member financial fields', async () => {
    const fetcher = transport();
    await markAttendance({
      id: 'class-1',
      entries: [{ bookingId: 'booking-1', status: 'ATTENDED' }],
    });
    await bookSlotForMember({ id: 'slot-1', memberId: 'member-1' });
    expect(JSON.parse(fetcher.mock.calls[0]?.[1].body as string)).toEqual({
      entries: [{ bookingId: 'booking-1', status: 'ATTENDED' }],
    });
    expect(JSON.parse(fetcher.mock.calls[1]?.[1].body as string)).toEqual({ memberId: 'member-1' });
  });
  it.each([
    ['complete', 'complete'],
    ['noShow', 'no-show'],
    ['cancel', 'cancel'],
    ['reopen', 'reopen'],
  ] as const)('uses the %s status route', async (action, path) => {
    const fetcher = transport();
    await changeSlot({ id: 'slot-1', action });
    expect(fetcher.mock.calls[0]?.[0]).toBe(`${env.apiUrl}/admin/service-sessions/slot-1/${path}`);
    expect(fetcher.mock.calls[0]?.[1].method).toBe('POST');
  });
  it('adds a note and changes the password with the current device token', async () => {
    const fetcher = transport();
    await addMemberNote({ id: 'member-1', body: 'Invented training note' });
    await changeMyPassword({
      currentPassword: 'old-example',
      password: 'new-example',
      refreshToken: 'device-example',
    });
    expect(JSON.parse(fetcher.mock.calls[0]?.[1].body as string)).toEqual({
      body: 'Invented training note',
    });
    expect(JSON.parse(fetcher.mock.calls[1]?.[1].body as string)).toEqual({
      currentPassword: 'old-example',
      password: 'new-example',
      refreshToken: 'device-example',
    });
  });
  it('searches names with the explicit page size and order', async () => {
    const fetcher = transport();
    await searchMembers({ search: 'Nino', limit: 20 });
    expect(fetcher.mock.calls[0]?.[0]).toBe(
      `${env.apiUrl}/members?search=Nino&limit=20&sort=name&dir=asc`,
    );
  });
  it('keeps the branch refusal as an ApiError for the screen', async () => {
    transport({ code: 'BRANCH_SCOPE_UNASSIGNED', message: 'No branch', details: null }, 403);
    await expect(getClassInstance({ id: 'class-1' })).rejects.toMatchObject({
      code: 'BRANCH_SCOPE_UNASSIGNED',
    });
    await expect(getClassInstance({ id: 'class-1' })).rejects.toBeInstanceOf(ApiError);
  });
});

describe('coach read routes', () => {
  it.each([
    [() => getMyCoach(), '/admin/schedule/my-trainer'],
    [() => getMyPermissions(), '/me/permissions'],
    [() => listOwnServices(), '/admin/service-sessions/own-services'],
    [() => listOwnClients(), '/admin/service-sessions/own-clients'],
    [
      () => getOwnClientSessions({ memberId: 'member-1' }),
      '/admin/service-sessions/own-clients/member-1',
    ],
    [() => listCoachClients({ trainerId: 'trainer-1' }), '/admin/trainers/trainer-1/clients'],
    [
      () => getCoachAvailability({ trainerId: 'trainer-1' }),
      '/admin/trainers/trainer-1/availability',
    ],
    [() => getMember({ id: 'member-1' }), '/members/member-1'],
  ] as const)('uses the central path for %s', async (read, path) => {
    const fetcher = transport({ result: 'example' });
    await expect(read()).resolves.toEqual({ result: 'example' });
    expect(fetcher.mock.calls[0]?.[0]).toBe(`${env.apiUrl}${path}`);
    expect(fetcher.mock.calls[0]?.[1].method).toBe('GET');
  });
  it('creates a slot with only the supplied service input', async () => {
    const fetcher = transport();
    const input = { serviceId: 'service-1', startsAt: '2026-12-20T08:00:00Z' };
    await openSlot(input);
    expect(fetcher.mock.calls[0]?.[0]).toBe(`${env.apiUrl}/admin/service-sessions`);
    expect(JSON.parse(fetcher.mock.calls[0]?.[1].body as string)).toEqual(input);
  });
});
