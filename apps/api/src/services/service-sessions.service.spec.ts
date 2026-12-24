import { afterEach, describe, expect, it, vi } from 'vitest';
import { ConflictException, ForbiddenException } from '@nestjs/common';
import { Permission } from '@fit/types';
import type { AutomationExecutorService } from '../automation/automation-executor.service';
import type { InvoiceService } from '../billing/invoice.service';
import type { TenantPrismaService } from '../common/prisma/tenant-prisma.service';
import type { TenantContext } from '../common/tenant/tenant.context';
import type { RequestAccessResolver } from '../common/rbac/request-access';
import type { PrismaService } from '../prisma/prisma.service';
import { ServiceSessionsService } from './service-sessions.service';

type Args = Record<string, unknown>;

const person = (id: string, first: string, last: string) => ({
  id,
  firstName: first,
  lastName: last,
  user: { name: `${first} ${last}` },
});

const service = {
  name: 'Personal session - Nino Beridze',
  type: 'PERSONAL_TRAINING',
  coverUrl: null,
  durationMinutes: 60,
  priceMinor: 5000,
  currency: 'GEL',
};

const row = (over: Args = {}) => ({
  id: 'ss-1',
  serviceId: 's-1',
  staffId: 'gm-1',
  memberId: null,
  startsAt: new Date('2026-09-01T14:00:00Z'),
  endsAt: new Date('2026-09-01T15:00:00Z'),
  status: 'OPEN',
  notes: '',
  service,
  staff: person('gm-1', 'Nino', 'Beridze'),
  member: null,
  locationId: 'loc-1',
  location: { name: 'Vake' },
  invoice: null,
  creditPack: null,
  confirmedBy: null,
  confirmedAt: null,
  ...over,
});

function setup(
  over: {
    clash?: boolean;
    slot?: Args | null;
    userId?: string | null;
    /** The branches this service's staff member is rostered at. */
    assignments?: string[];
    /** Whether a branch id the caller sent resolves to one of this gym's. */
    locationExists?: boolean;
    /** Whether the member a staff booking names belongs to this gym. */
    memberExists?: boolean;
    /** The caller's live grants; defaults to full `PtSessionManage`. */
    grants?: Permission[];
    /** The `User.id` behind the service's staff member. */
    serviceOwner?: string;
  } = {},
) {
  const sessionCreate = vi.fn((args: Args) => Promise.resolve({ id: 'ss-1', ...args }));
  const sessionUpdateMany = vi.fn<(args: Args) => Promise<{ count: number }>>(() =>
    Promise.resolve({ count: 1 }),
  );
  const sessionUpdate = vi.fn<(args: Args) => Promise<{ id: string }>>(() =>
    Promise.resolve({ id: 'ss-1' }),
  );
  const issue = vi.fn<(tx: unknown, input: Args) => Promise<Args>>(() =>
    Promise.resolve({ id: 'inv-1', number: 'FC-2026-1', seq: 1, year: 2026 }),
  );
  const findFirst = vi.fn((args: Args) => {
    const select = args.select as Args;
    // The overlap probe selects only `id`; the reads select the full row.
    if (Object.keys(select).length === 1 && 'id' in select) {
      return Promise.resolve(over.clash ? { id: 'ss-0' } : null);
    }
    if (Object.keys(select).length === 1 && 'staff' in select) {
      return Promise.resolve(
        over.slot === null ? null : { staff: { userId: over.serviceOwner ?? 'u-coach' } },
      );
    }
    if ('status' in select && !('service' in select) && Object.keys(select).length === 1) {
      return Promise.resolve({ status: 'OPEN' });
    }
    return Promise.resolve(over.slot === null ? null : row(over.slot));
  });
  const tx = {
    serviceSession: { updateMany: sessionUpdateMany, update: sessionUpdate },
    invoice: { updateMany: vi.fn(() => Promise.resolve({ count: 1 })) },
    // No pack for the service: every booking here is invoiced. Packs are proven
    // against a real database in `service-packs.int-spec.ts`.
    creditPack: { findMany: vi.fn(() => Promise.resolve([])) },
  };
  const locationFindFirst = vi.fn(() =>
    Promise.resolve(over.locationExists === false ? null : { id: 'loc-2' }),
  );
  const sessionFindMany = vi.fn((_args: Args) => Promise.resolve([row()]));
  const locationStaffFindMany = vi.fn(() =>
    Promise.resolve((over.assignments ?? []).map((locationId) => ({ locationId }))),
  );
  const serviceFindMany = vi.fn((_args: Args) =>
    Promise.resolve([
      {
        id: 's-1',
        type: 'PERSONAL_TRAINING',
        name: 'Personal session - Nino Beridze',
        durationMinutes: 60,
        category: null,
        staff: { firstName: 'Nino', lastName: 'Beridze', user: { name: 'Nino B.' } },
      },
    ]),
  );
  const client = {
    service: {
      findFirst: vi.fn(() =>
        Promise.resolve({
          id: 's-1',
          staffId: 'gm-1',
          durationMinutes: 60,
          staff: { userId: over.serviceOwner ?? 'u-coach' },
        }),
      ),
      findMany: serviceFindMany,
    },
    serviceSession: {
      findFirst,
      findMany: sessionFindMany,
      create: sessionCreate,
      update: sessionUpdate,
    },
    gymMember: {
      findFirst: vi.fn(() => Promise.resolve(over.memberExists === false ? null : { id: 'gm-9' })),
    },
    // A trainer with no group class; the clash is proven in `trainer-clash.int-spec.ts`.
    classInstance: { findFirst: vi.fn(() => Promise.resolve(null)) },
    location: { findFirst: locationFindFirst },
    locationStaff: { findMany: locationStaffFindMany },
    $transaction: vi.fn((fn: (tx: unknown) => Promise<unknown>) => fn(tx)),
  };
  const prisma = { client } as unknown as TenantPrismaService;
  const base = { client } as unknown as PrismaService;
  const userId = over.userId === undefined ? 'u-1' : over.userId;
  const tenant = {
    gymId: 'gym-1',
    userId,
    current: { gymId: 'gym-1', userId, role: 'MANAGER' },
  } as unknown as TenantContext;
  const access: RequestAccessResolver = {
    resolve: () =>
      Promise.resolve({
        role: 'MANAGER',
        grants: over.grants ?? [Permission.PtSessionManage],
        branchScope: 'all',
        allowedLocationIds: null,
        defaultLocationId: null,
      }),
    invalidateGym: () => undefined,
  };
  const invoices = { issue } as unknown as InvoiceService;
  // Booking / cancelling fires automation triggers (T12.5) best-effort.
  const automation = {
    dispatchForGym: vi.fn<(...args: unknown[]) => Promise<number>>(() => Promise.resolve(0)),
  };
  return {
    svc: new ServiceSessionsService(
      prisma,
      base,
      tenant,
      invoices,
      automation as unknown as AutomationExecutorService,
      access,
    ),
    automation,
    serviceFindMany,
    sessionCreate,
    sessionUpdateMany,
    sessionUpdate,
    issue,
    findFirst,
    sessionFindMany,
    locationStaffFindMany,
  };
}

describe('ServiceSessionsService.create', () => {
  afterEach(() => vi.clearAllMocks());

  it('lets an own-only coach open a slot on their own service', async () => {
    const { svc, sessionCreate } = setup({
      grants: [Permission.PtSessionManageOwn],
      serviceOwner: 'u-1',
    });
    await svc.create({
      serviceId: 's-1',
      startsAt: '2026-09-01T14:00:00.000Z',
      notes: '',
      packOnly: false,
    });
    expect(sessionCreate).toHaveBeenCalledTimes(1);
  });

  it("403s an own-only coach opening a slot on someone else's service", async () => {
    const { svc, sessionCreate } = setup({
      grants: [Permission.PtSessionManageOwn],
      serviceOwner: 'u-other',
    });
    await expect(
      svc.create({
        serviceId: 's-1',
        startsAt: '2026-09-01T14:00:00.000Z',
        notes: '',
        packOnly: false,
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(sessionCreate).not.toHaveBeenCalled();
  });

  it('opens a slot with endsAt from the service duration and the staff snapshotted', async () => {
    const { svc, sessionCreate } = setup();
    await svc.create({
      serviceId: 's-1',
      startsAt: '2026-09-01T14:00:00.000Z',
      notes: '',
      packOnly: false,
    });
    expect(sessionCreate.mock.calls[0]?.[0]).toMatchObject({
      data: {
        gymId: 'gym-1',
        serviceId: 's-1',
        staffId: 'gm-1',
        startsAt: new Date('2026-09-01T14:00:00Z'),
        endsAt: new Date('2026-09-01T15:00:00Z'),
      },
    });
  });

  describe('the branch a slot runs at (Stage 6)', () => {
    const input = {
      serviceId: 's-1',
      startsAt: '2026-09-01T14:00:00.000Z',
      notes: '',
      packOnly: false,
    };

    it("takes the branch the caller sent, after checking it is this gym's", async () => {
      const { svc, sessionCreate } = setup({ assignments: ['loc-1', 'loc-9'] });
      await svc.create({ ...input, locationId: 'loc-2' });
      expect(sessionCreate.mock.calls[0]?.[0]?.data).toMatchObject({ locationId: 'loc-2' });
    });

    it("422s a branch that is not one of this gym's, rather than an FK 500", async () => {
      const { svc, sessionCreate } = setup({ locationExists: false });
      await expect(svc.create({ ...input, locationId: 'loc-elsewhere' })).rejects.toMatchObject({
        response: { code: 'LOCATION_INVALID' },
      });
      expect(sessionCreate).not.toHaveBeenCalled();
    });

    it('infers the branch when the coach is rostered at exactly one', async () => {
      const { svc, sessionCreate } = setup({ assignments: ['loc-1'] });
      await svc.create(input);
      // Not a guess: there is exactly one possible answer. The ambiguity Stage 6
      // refused to resolve through the roster exists only for a coach who covers
      // two sites, and this is the other case.
      expect(sessionCreate.mock.calls[0]?.[0]?.data).toMatchObject({ locationId: 'loc-1' });
    });

    it('leaves it unattributed when the coach covers two sites, or none', async () => {
      const two = setup({ assignments: ['loc-1', 'loc-2'] });
      await two.svc.create(input);
      expect(two.sessionCreate.mock.calls[0]?.[0]?.data).toMatchObject({ locationId: null });

      const none = setup({ assignments: [] });
      await none.svc.create(input);
      expect(none.sessionCreate.mock.calls[0]?.[0]?.data).toMatchObject({ locationId: null });
    });

    it("never falls back to the gym's default branch", async () => {
      const { svc, sessionCreate, locationStaffFindMany } = setup({ assignments: [] });
      await svc.create(input);
      // Stages 2 and 3 defaulted, because a member and a check-in are FACTS that
      // happened and a lossy attribution beats none. A slot is a PLAN: defaulting
      // one books an appointment at a door nobody chose, and the utilisation
      // figures downstream would then reconcile perfectly against something that
      // never happened. Nothing here asks for `isDefault`.
      expect(locationStaffFindMany).toHaveBeenCalled();
      const created = sessionCreate.mock.calls[0]?.[0]?.data as
        | { locationId?: string | null }
        | undefined;
      expect(created?.locationId).toBeNull();
    });

    it('narrows the calendar feed on the column, beside the PT blocks', async () => {
      const { svc, sessionFindMany } = setup();
      await svc.list({
        from: '2026-09-01T00:00:00.000Z',
        to: '2026-09-08T00:00:00.000Z',
        locationId: 'loc-1',
      });
      // The PT calendar draws `ServiceSession` and `PtSession` blocks side by side,
      // so the two narrow the same way. Give one a filter and not the other and a
      // branch-filtered calendar is assembled from two populations.
      expect((sessionFindMany.mock.calls[0]?.[0] as Args)?.where).toMatchObject({
        locationId: 'loc-1',
      });
    });
  });

  it("refuses a slot overlapping the staff member's other session", async () => {
    const { svc, sessionCreate } = setup({ clash: true });
    await expect(
      svc.create({
        serviceId: 's-1',
        startsAt: '2026-09-01T14:30:00.000Z',
        notes: '',
        packOnly: false,
      }),
    ).rejects.toMatchObject({ response: { code: 'STAFF_BUSY' } });
    expect(sessionCreate).not.toHaveBeenCalled();
  });
});

describe('ServiceSessionsService.book', () => {
  afterEach(() => vi.clearAllMocks());

  it('claims the slot for the member and raises a PENDING invoice for the service price', async () => {
    const { svc, sessionUpdateMany, issue, sessionUpdate } = setup({
      slot: { startsAt: new Date(Date.now() + 86_400_000) },
    });
    await svc.book('ss-1');
    expect(sessionUpdateMany.mock.calls[0]?.[0]).toMatchObject({
      where: { id: 'ss-1', status: 'OPEN' },
      data: { status: 'BOOKED', memberId: 'gm-9' },
    });
    expect(issue.mock.calls[0]?.[1]).toMatchObject({
      gymId: 'gym-1',
      memberId: 'gm-9',
      amount: 5000,
      currency: 'GEL',
      status: 'PENDING',
      type: 'PERSONAL_TRAINING',
    });
    expect(sessionUpdate.mock.calls[0]?.[0]).toMatchObject({ data: { invoiceId: 'inv-1' } });
  });

  it('refuses a pack slot to a member without a pack, raising no invoice', async () => {
    const { svc, issue } = setup({
      slot: { packOnly: true, startsAt: new Date(Date.now() + 86_400_000) },
    });
    await expect(svc.book('ss-1')).rejects.toMatchObject({ response: { code: 'PACK_REQUIRED' } });
    expect(issue).not.toHaveBeenCalled();
  });

  it('fires pt_session_booked for the claimed slot (T12.5)', async () => {
    const { svc, automation } = setup({
      slot: { startsAt: new Date(Date.now() + 86_400_000) },
    });
    await svc.book('ss-1');
    expect(automation.dispatchForGym).toHaveBeenCalledTimes(1);
    expect(automation.dispatchForGym).toHaveBeenCalledWith('gym-1', 'pt_session_booked', {
      entityId: 'ss-1',
      entityType: 'service_session',
    });
  });

  it('is a 409 SESSION_TAKEN when another member won the race', async () => {
    const { svc, sessionUpdateMany, issue, automation } = setup({
      slot: { startsAt: new Date(Date.now() + 86_400_000) },
    });
    sessionUpdateMany.mockResolvedValueOnce({ count: 0 });
    await expect(svc.book('ss-1')).rejects.toBeInstanceOf(ConflictException);
    expect(issue).not.toHaveBeenCalled();
    expect(automation.dispatchForGym).not.toHaveBeenCalled();
  });

  it('refuses a slot that is no longer open', async () => {
    const { svc } = setup({
      slot: { status: 'BOOKED', startsAt: new Date(Date.now() + 86_400_000) },
    });
    await expect(svc.book('ss-1')).rejects.toMatchObject({ response: { code: 'SESSION_TAKEN' } });
  });

  it('requires a member session', async () => {
    const { svc } = setup({ userId: null });
    await expect(svc.book('ss-1')).rejects.toMatchObject({
      response: { code: 'MEMBER_SESSION_REQUIRED' },
    });
  });
});

describe('ServiceSessionsService.bookFor (staff book a member)', () => {
  afterEach(() => vi.clearAllMocks());

  it('claims the slot for the picked member, raises the invoice and fires pt_session_booked', async () => {
    const { svc, sessionUpdateMany, issue, automation } = setup({
      slot: { startsAt: new Date(Date.now() + 86_400_000) },
      userId: 'staff-user',
    });
    await svc.bookFor('ss-1', 'gm-9');
    expect(sessionUpdateMany.mock.calls[0]?.[0]).toMatchObject({
      where: { id: 'ss-1', status: 'OPEN' },
      data: { status: 'BOOKED', memberId: 'gm-9' },
    });
    expect(issue.mock.calls[0]?.[1]).toMatchObject({ memberId: 'gm-9', status: 'PENDING' });
    expect(automation.dispatchForGym).toHaveBeenCalledWith('gym-1', 'pt_session_booked', {
      entityId: 'ss-1',
      entityType: 'service_session',
    });
  });

  it('is a 404 MEMBER_NOT_FOUND for a member outside this gym', async () => {
    const { svc, sessionUpdateMany } = setup({
      slot: { startsAt: new Date(Date.now() + 86_400_000) },
      memberExists: false,
    });
    await expect(svc.bookFor('ss-1', 'gm-other')).rejects.toMatchObject({
      response: { code: 'MEMBER_NOT_FOUND' },
    });
    expect(sessionUpdateMany).not.toHaveBeenCalled();
  });

  it('refuses a slot that is no longer open', async () => {
    const { svc } = setup({
      slot: { status: 'BOOKED', startsAt: new Date(Date.now() + 86_400_000) },
    });
    await expect(svc.bookFor('ss-1', 'gm-9')).rejects.toMatchObject({
      response: { code: 'SESSION_TAKEN' },
    });
  });
});

describe('ServiceSessionsService.cancel / complete', () => {
  afterEach(() => vi.clearAllMocks());

  it('fires pt_session_cancelled with cancelled_by trainer when staff cancel a booked session', async () => {
    const { svc, sessionUpdateMany, automation } = setup({
      slot: { status: 'BOOKED', memberId: 'gm-9' },
    });
    await svc.cancel('ss-1');
    expect(sessionUpdateMany.mock.calls[0]?.[0]).toMatchObject({
      where: { status: 'BOOKED' },
      data: { status: 'CANCELLED' },
    });
    expect(automation.dispatchForGym).toHaveBeenCalledWith('gym-1', 'pt_session_cancelled', {
      entityId: 'ss-1',
      entityType: 'service_session',
      extraValues: { cancelled_by: 'trainer' },
    });
  });

  it('does not fire when an OPEN slot with no member is cancelled', async () => {
    const { svc, automation } = setup({ slot: { status: 'OPEN', memberId: null } });
    await svc.cancel('ss-1');
    expect(automation.dispatchForGym).not.toHaveBeenCalled();
  });

  it('does not fire pt_session_cancelled when a session is completed', async () => {
    const { svc, automation } = setup({ slot: { status: 'BOOKED', memberId: 'gm-9' } });
    await svc.complete('ss-1');
    expect(automation.dispatchForGym).not.toHaveBeenCalled();
  });

  it('keeps who marked the visit and when, and clears it when the mark is undone', async () => {
    const came = setup({ slot: { status: 'BOOKED', memberId: 'gm-9' } });
    await came.svc.complete('ss-1');
    expect(came.sessionUpdateMany.mock.calls[0]?.[0]).toMatchObject({
      data: { status: 'COMPLETED', confirmedById: 'gm-9', confirmedAt: expect.any(Date) as Date },
    });
    const undone = setup({ slot: { status: 'COMPLETED', memberId: 'gm-9' } });
    await undone.svc.reopen('ss-1');
    expect(undone.sessionUpdateMany.mock.calls[0]?.[0]).toMatchObject({
      data: { status: 'BOOKED', confirmedById: null, confirmedAt: null },
    });
  });

  it('refuses to mark a visit that has not started', async () => {
    const { svc, sessionUpdateMany } = setup({
      slot: { status: 'BOOKED', memberId: 'gm-9', startsAt: new Date(Date.now() + 86_400_000) },
    });
    await expect(svc.complete('ss-1')).rejects.toMatchObject({
      response: { code: 'SESSION_NOT_STARTED' },
    });
    expect(sessionUpdateMany).not.toHaveBeenCalled();
  });

  it('opening a slot fires nothing (no member yet)', async () => {
    const { svc, automation } = setup();
    await svc.create({
      serviceId: 's-1',
      startsAt: '2026-09-01T14:00:00.000Z',
      notes: '',
      packOnly: false,
    });
    expect(automation.dispatchForGym).not.toHaveBeenCalled();
  });
});

describe('ServiceSessionsService.listOpenSlots', () => {
  afterEach(() => vi.clearAllMocks());

  const window = { from: '2099-01-01T00:00:00.000Z', to: '2099-01-08T00:00:00.000Z' };

  it('narrows to the branch the controller resolved, inside the gym', async () => {
    const { svc, sessionFindMany } = setup();

    await svc.listOpenSlots({ gymId: 'gym-1', locationId: 'loc-1', ...window });

    expect(sessionFindMany.mock.calls[0]?.[0]).toMatchObject({
      // A slot for pack holders never reaches the public list.
      where: { gymId: 'gym-1', status: 'OPEN', packOnly: false, locationId: 'loc-1' },
    });
  });

  it('adds no branch predicate when no branch is resolved', async () => {
    const { svc, sessionFindMany } = setup();

    const result = await svc.listOpenSlots({ gymId: 'gym-1', ...window });

    expect(sessionFindMany.mock.calls[0]?.[0]?.where).not.toHaveProperty('locationId');
    expect(result.slots).toHaveLength(1);
  });
});

describe('ServiceSessionsService.listOwnServices', () => {
  it("lists only the caller's own active services", async () => {
    const { svc, serviceFindMany } = setup({ userId: 'u-1' });
    const result = await svc.listOwnServices();
    expect(serviceFindMany.mock.calls[0]?.[0]).toMatchObject({
      where: { status: 'ACTIVE', staff: { userId: 'u-1' } },
    });
    expect(result.services).toEqual([
      {
        id: 's-1',
        type: 'PERSONAL_TRAINING',
        name: 'Personal session - Nino Beridze',
        staffName: 'Nino Beridze',
        category: null,
        durationMinutes: 60,
      },
    ]);
  });

  it('returns nothing without a signed-in user', async () => {
    const { svc, serviceFindMany } = setup({ userId: null });
    expect(await svc.listOwnServices()).toEqual({ services: [] });
    expect(serviceFindMany).not.toHaveBeenCalled();
  });
});

describe('ServiceSessionsService own clients without a signed-in user', () => {
  it('returns nothing', async () => {
    const { svc } = setup({ userId: null });
    expect(await svc.listOwnClients()).toEqual({ clients: [] });
    expect(await svc.listOwnClientSessions('gm-9')).toEqual({ packs: [], sessions: [] });
  });
});

describe('ServiceSessionsService own-slot management', () => {
  afterEach(() => vi.clearAllMocks());

  it('lets an own-only coach book a member onto their own slot', async () => {
    const { svc, sessionUpdateMany } = setup({
      grants: [Permission.PtSessionManageOwn],
      serviceOwner: 'u-1',
      slot: { startsAt: new Date(Date.now() + 86_400_000) },
    });
    await expect(svc.bookFor('ss-1', 'gm-9')).resolves.toBeDefined();
    expect(sessionUpdateMany).toHaveBeenCalled();
  });

  it("403s an own-only coach booking, cancelling or completing someone else's slot", async () => {
    const { svc, sessionUpdateMany } = setup({
      grants: [Permission.PtSessionManageOwn],
      serviceOwner: 'u-other',
    });
    await expect(svc.bookFor('ss-1', 'gm-9')).rejects.toBeInstanceOf(ForbiddenException);
    await expect(svc.cancel('ss-1')).rejects.toBeInstanceOf(ForbiddenException);
    await expect(svc.complete('ss-1')).rejects.toBeInstanceOf(ForbiddenException);
    expect(sessionUpdateMany).not.toHaveBeenCalled();
  });
});
