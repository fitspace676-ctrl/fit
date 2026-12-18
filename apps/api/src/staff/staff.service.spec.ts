import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ForbiddenException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { GymMemberStatus, Role } from '@fit/db';
import { StaffService } from './staff.service';
import type { TenantPrismaService } from '../common/prisma/tenant-prisma.service';
import type { TenantContext } from '../common/tenant/tenant.context';
import type { CreditPacksService } from '../billing/credit-packs.service';
import type { NotificationService } from '../notifications/notification.service';
import type { EmailService } from '../auth/email.service';
import type { TokenService } from '../auth/token.service';

/** A staff membership row as the service's projection selects it (superset of every select). */
interface StaffRecord {
  id: string;
  userId: string;
  role: Role;
  status: GymMemberStatus;
  joinedAt: Date;
  firstName: string | null;
  lastName: string | null;
  /**
   * The branch assignments as `STAFF_SELECT` reads them since Stage 6 — the
   * `LocationStaff` join, not the deprecated `assignedLocationIds` array. The wire
   * shape the projection produces is unchanged; its SOURCE is not, and that is
   * exactly what these tests pin.
   */
  locationAssignments: { locationId: string; location: { name: string } }[];
  user: { name: string | null; email: string; phone: string | null };
  /** The linked coach profile (staff ⇄ trainer link), or `null` when they have none. */
  trainerProfile: { id: string } | null;
}

const row = (over?: Partial<StaffRecord>): StaffRecord => ({
  id: 'gm-1',
  userId: 'u-1',
  role: Role.MANAGER,
  status: GymMemberStatus.ACTIVE,
  joinedAt: new Date('2026-01-15T00:00:00.000Z'),
  firstName: null,
  lastName: null,
  locationAssignments: [],
  user: { name: 'Nino Beridze', email: 'nino@example.com', phone: null },
  trainerProfile: null,
  ...over,
});

function setup(overrides?: {
  staffFindMany?: StaffRecord[];
  inviteFindMany?: Array<{
    id: string;
    email: string;
    role: Role;
    expiresAt: Date;
    createdAt: Date;
  }>;
  staffFindFirst?: StaffRecord | null;
  ownerCount?: number;
  deleteManyCount?: number;
  /** The coach profile already linked to the member under test, if any. */
  trainerFindFirst?: { id: string; staffId?: string | null } | null;
  /** The ids of the gym's live branches, for the write paths' pre-flight check. */
  locations?: string[];
  /** The gym's default branch id (`Location.isDefault`), or `null` when it has none. */
  defaultLocation?: string | null;
  /** The caller's own role (an OWNER unless a test says otherwise). */
  callerRole?: Role;
  serviceCount?: number;
  futureClasses?: Array<{
    id: string;
    startsAt: Date;
    template: { title: string } | null;
    classType: { name: string } | null;
    bookings: Array<{ status: string; creditPackId: string | null; member: { userId: string } }>;
  }>;
  bookedSlots?: Array<{
    id: string;
    startsAt: Date;
    service: { name: string };
    member: { userId: string } | null;
  }>;
}) {
  const gymMemberFindMany = vi.fn(
    (_args: { where?: Record<string, unknown>; data?: Record<string, unknown> }) =>
      Promise.resolve(overrides?.staffFindMany ?? []),
  );
  const gymMemberFindFirst = vi.fn(() =>
    Promise.resolve(overrides?.staffFindFirst === undefined ? row() : overrides.staffFindFirst),
  );
  const gymMemberCount = vi.fn(() => Promise.resolve(overrides?.ownerCount ?? 1));
  const gymMemberUpdate = vi.fn(
    (_args: { where?: Record<string, unknown>; data?: Record<string, unknown> }) =>
      Promise.resolve(row()),
  );
  const gymMemberDelete = vi.fn(() => Promise.resolve(row()));

  const inviteFindMany = vi.fn(() =>
    Promise.resolve(
      (overrides?.inviteFindMany ?? []).map((row) => ({
        firstName: null,
        lastName: null,
        locationIds: ['loc-1'],
        ...row,
      })),
    ),
  );
  const inviteDeleteMany = vi.fn(() => Promise.resolve({ count: overrides?.deleteManyCount ?? 1 }));
  const inviteCreate = vi.fn((_args: unknown) => Promise.resolve({ id: 'inv-1' }));

  const gymFindUnique = vi.fn(() =>
    Promise.resolve({ name: 'Downtown Fitness', settings: { locale: { language: 'ka' } } }),
  );
  const userUpdate = vi.fn(() => Promise.resolve({ id: 'u-1' }));

  // Staff ⇄ trainer link: role changes and removals keep the coach profile in step.
  const trainerFindFirst = vi.fn(() => Promise.resolve(overrides?.trainerFindFirst ?? null));
  const trainerCreate = vi.fn(() => Promise.resolve({ id: 'tr-1' }));
  const trainerUpdate = vi.fn(() => Promise.resolve({ id: 'tr-1' }));
  const trainerUpdateMany = vi.fn(() => Promise.resolve({ count: 1 }));

  // The gym's live branches, and the join table the assignments are written to.
  const locationFindMany = vi.fn(() =>
    Promise.resolve((overrides?.locations ?? ['loc-1']).map((id) => ({ id }))),
  );
  const locationFindFirst = vi.fn((_args: { where?: Record<string, unknown> }) =>
    Promise.resolve(
      overrides?.defaultLocation === undefined
        ? { id: 'loc-default' }
        : overrides.defaultLocation === null
          ? null
          : { id: overrides.defaultLocation },
    ),
  );
  const locationStaffDeleteMany = vi.fn(() => Promise.resolve({ count: 0 }));
  const locationStaffCreateMany = vi.fn((_args: { data?: Record<string, unknown>[] }) =>
    Promise.resolve({ count: 0 }),
  );
  const userFindUnique = vi.fn<(args: unknown) => Promise<{ id: string } | null>>(() =>
    Promise.resolve(null),
  );
  const credentialUpsert = vi.fn(() => Promise.resolve({ id: 'cred-1' }));
  const userCreate = vi.fn(() => Promise.resolve({ id: 'u-new' }));
  const gymMemberCreate = vi.fn(
    (_args: { where?: Record<string, unknown>; data?: Record<string, unknown> }) =>
      Promise.resolve({ id: 'gm-new' }),
  );
  // The mirrored shift rows a profile edit rewrites - except for a coach, whose
  // week is written on `Trainer.availability` instead.
  const shiftSlotCreateMany = vi.fn((_args: { data?: Record<string, unknown>[] }) =>
    Promise.resolve({ count: 0 }),
  );
  const shiftSlotDeleteMany = vi.fn((_args: unknown) => Promise.resolve({ count: 0 }));

  const invoiceUpdateMany = vi.fn((_args: unknown) => Promise.resolve({ count: 1 }));
  const classUpdateMany = vi.fn(() => Promise.resolve({ count: 1 }));
  const classInstanceFindMany = vi.fn((_args: unknown) =>
    Promise.resolve(overrides?.futureClasses ?? []),
  );
  const bookingUpdateMany = vi.fn((_args: unknown) => Promise.resolve({ count: 1 }));
  const credentialUpdateMany = vi.fn((_args: unknown) => Promise.resolve({ count: 1 }));
  const templateUpdateMany = vi.fn(() => Promise.resolve({ count: 1 }));
  const ptUpdateMany = vi.fn(() => Promise.resolve({ count: 1 }));
  const client: Record<string, unknown> = {
    service: {
      count: vi.fn(() => Promise.resolve(overrides?.serviceCount ?? 0)),
      updateMany: vi.fn(() => Promise.resolve({ count: 1 })),
    },
    invoice: { updateMany: invoiceUpdateMany },
    serviceSession: {
      count: vi.fn(() => Promise.resolve(0)),
      updateMany: vi.fn(() => Promise.resolve({ count: 1 })),
      findMany: vi.fn(() => Promise.resolve(overrides?.bookedSlots ?? [])),
    },
    classInstance: {
      updateMany: classUpdateMany,
      count: vi.fn(() => Promise.resolve(2)),
      findMany: classInstanceFindMany,
    },
    booking: { updateMany: bookingUpdateMany },
    classTemplate: { updateMany: templateUpdateMany },
    ptSession: { updateMany: ptUpdateMany, count: vi.fn(() => Promise.resolve(1)) },
    gymMember: {
      findMany: gymMemberFindMany,
      findFirst: gymMemberFindFirst,
      count: gymMemberCount,
      create: gymMemberCreate,
      update: gymMemberUpdate,
      delete: gymMemberDelete,
    },
    gymCredential: { upsert: credentialUpsert, updateMany: credentialUpdateMany },
    staffInvite: {
      findMany: inviteFindMany,
      deleteMany: inviteDeleteMany,
      create: inviteCreate,
    },
    gym: { findUnique: gymFindUnique },
    user: {
      update: userUpdate,
      create: userCreate,
      findUnique: userFindUnique,
    },
    trainer: {
      findFirst: trainerFindFirst,
      create: trainerCreate,
      update: trainerUpdate,
      updateMany: trainerUpdateMany,
    },
    location: { findMany: locationFindMany, findFirst: locationFindFirst },
    locationStaff: {
      deleteMany: locationStaffDeleteMany,
      createMany: locationStaffCreateMany,
    },
    shiftSlot: { createMany: shiftSlotCreateMany, deleteMany: shiftSlotDeleteMany },
  };
  // The write paths run inside one transaction; the mock hands the callback the
  // same client, so an assertion on `locationStaff.createMany` proves the
  // assignment landed in the SAME transaction as the member write beside it.
  client.$transaction = <T>(fn: (tx: unknown) => Promise<T>): Promise<T> => fn(client);

  const prisma = { client } as unknown as TenantPrismaService;
  const tenant = {
    gymId: 'gym-1',
    role: overrides?.callerRole ?? Role.OWNER,
  } as unknown as TenantContext;
  const sendStaffInviteEmail = vi.fn(() => Promise.resolve());
  const email = { sendStaffInviteEmail } as unknown as EmailService;
  const revokeAllForUser = vi.fn(() => Promise.resolve());
  const tokens = { revokeAllForUser } as unknown as TokenService;

  const refundCredit = vi.fn((_tx: unknown, _pack: string | null, _gym?: string) =>
    Promise.resolve(),
  );
  const creditPacks = { refundCredit } as unknown as CreditPacksService;
  const notify = vi.fn((_input: unknown) => Promise.resolve({ delivered: true }));
  const notifications = { send: notify } as unknown as NotificationService;

  return {
    service: new StaffService(prisma, tenant, email, tokens, creditPacks, notifications),
    classInstanceFindMany,
    bookingUpdateMany,
    credentialUpdateMany,
    refundCredit,
    notify,
    locationFindMany,
    locationFindFirst,
    classUpdateMany,
    templateUpdateMany,
    ptUpdateMany,
    gymMemberFindMany,
    locationStaffDeleteMany,
    locationStaffCreateMany,
    gymMemberCreate,
    shiftSlotCreateMany,
    shiftSlotDeleteMany,
    gymMemberFindFirst,
    gymMemberCount,
    gymMemberUpdate,
    invoiceUpdateMany,
    gymMemberDelete,
    inviteDeleteMany,
    inviteCreate,
    sendStaffInviteEmail,
    revokeAllForUser,
    userUpdate,
    userCreate,
    userFindUnique,
    credentialUpsert,
    trainerFindFirst,
    trainerCreate,
    trainerUpdate,
    trainerUpdateMany,
  };
}

describe('StaffService', () => {
  afterEach(() => vi.clearAllMocks());

  describe('listStaff', () => {
    it('projects staff rows and computes invite expiry', async () => {
      const past = new Date(Date.now() - 1000);
      const future = new Date(Date.now() + 1_000_000);
      const { service } = setup({
        staffFindMany: [row({ id: 'gm-1', role: Role.OWNER })],
        inviteFindMany: [
          {
            id: 'inv-1',
            email: 'a@example.com',
            role: Role.MANAGER,
            expiresAt: future,
            createdAt: past,
          },
          {
            id: 'inv-2',
            email: 'b@example.com',
            role: Role.TRAINER,
            expiresAt: past,
            createdAt: past,
          },
        ],
      });

      const result = await service.listStaff();

      expect(result.staff).toEqual([
        {
          id: 'gm-1',
          userId: 'u-1',
          name: 'Nino Beridze',
          firstName: 'Nino',
          lastName: 'Beridze',
          email: 'nino@example.com',
          phone: null,
          role: 'OWNER',
          status: 'ACTIVE',
          assignedLocationIds: [],
          locations: [],
          joinedAt: '2026-01-15T00:00:00.000Z',
          trainerId: null,
        },
      ]);
      expect(result.invites[0]?.expired).toBe(false);
      expect(result.invites[1]?.expired).toBe(true);
    });

    it('resolves branch ids AND names off the join table, in one round trip', async () => {
      const { service, locationFindMany } = setup({
        staffFindMany: [
          row({
            locationAssignments: [
              { locationId: 'loc-1', location: { name: 'Vake' } },
              { locationId: 'loc-2', location: { name: 'Saburtalo' } },
            ],
          }),
        ],
      });

      const result = await service.listStaff();

      expect(result.staff[0]?.assignedLocationIds).toEqual(['loc-1', 'loc-2']);
      expect(result.staff[0]?.locations).toEqual(['Vake', 'Saburtalo']);
      // The array forced a second `location.findMany` to turn ids into names, plus
      // a `.filter(Boolean)` to drop ids naming branches that no longer existed.
      // The relation returns both with the row and the FK cascade makes a dangling
      // id impossible, so neither is needed — asserted so a re-added lookup shows
      // up as a failing test rather than as an extra query nobody notices.
      expect(locationFindMany).not.toHaveBeenCalled();
    });

    it('narrows by branch through the ROSTER, never through the base-branch column', async () => {
      const { service, gymMemberFindMany } = setup({ staffFindMany: [] });

      await service.listStaff({ locationId: 'loc-1' });

      const where = gymMemberFindMany.mock.calls[0]?.[0]?.where ?? {};
      // "Who can work here" — the availability half of the Stage 6 rule.
      expect(where.locationAssignments).toEqual({ some: { locationId: 'loc-1' } });
      // And emphatically NOT `GymMember.locationId`. On a staff row that column is
      // the person's BASE branch: it partitions the payroll, so it is what a
      // head-count reads. Filtering the roster on it would answer a different
      // question with a number that looks the same.
      expect(where).not.toHaveProperty('locationId');
    });

    it('leaves the pending-invite list unfiltered under a branch filter', async () => {
      const { service } = setup({
        staffFindMany: [],
        inviteFindMany: [
          {
            id: 'inv-1',
            email: 'a@example.com',
            role: Role.MANAGER,
            expiresAt: new Date(Date.now() + 1000),
            createdAt: new Date(),
          },
        ],
      });

      // An invitation names an email and a role; the person has no membership yet,
      // so there are no assignments to filter on. The roster narrows and this does
      // not — the honest rendering of "nobody has said where they will work".
      const result = await service.listStaff({ locationId: 'loc-1' });
      expect(result.invites).toHaveLength(1);
    });
  });

  describe('staff accounts are per gym', () => {
    const input = {
      firstName: 'Nino',
      lastName: 'Beridze',
      email: 'nino@example.com',
      role: 'MANAGER' as const,
      status: 'ACTIVE' as const,
      assignedLocationIds: [],
      workingHours: [],
    };

    it("looks the address up in this gym's staff realm only", async () => {
      const ctx = setup();
      await ctx.service.createStaff(input);
      expect(ctx.userFindUnique).toHaveBeenCalledWith({
        where: { email_realm: { email: 'nino@example.com', realm: 'gym-1:staff' } },
        select: { id: true },
      });
    });

    it('gives an address that is a MEMBER of this gym (or known elsewhere) a new staff account', async () => {
      // The member account lives in 'gym-1:member', so the staff realm finds nothing.
      const ctx = setup();
      ctx.userFindUnique.mockResolvedValue(null);
      await ctx.service.createStaff(input);
      expect(ctx.userCreate).toHaveBeenCalledWith({
        data: {
          email: 'nino@example.com',
          realm: 'gym-1:staff',
          name: 'Nino Beridze',
          phone: null,
        },
        select: { id: true },
      });
      expect(ctx.userUpdate).not.toHaveBeenCalled();
      expect(ctx.gymMemberCreate.mock.calls[0]?.[0]).toMatchObject({
        data: { userId: 'u-new', gymId: 'gym-1', role: 'MANAGER' },
      });
      expect(ctx.credentialUpsert).toHaveBeenCalledWith({
        where: { userId_gymId: { userId: 'u-new', gymId: 'gym-1' } },
        create: {
          userId: 'u-new',
          gymId: 'gym-1',
          passwordHash: null,
          name: 'Nino Beridze',
          phone: null,
        },
        update: {},
      });
    });

    it("rejects an address already on this gym's staff with 409 EMAIL_IN_USE", async () => {
      const ctx = setup();
      ctx.userFindUnique.mockResolvedValue({ id: 'staff-user' });
      await expect(ctx.service.createStaff(input)).rejects.toMatchObject({
        response: { code: 'EMAIL_IN_USE' },
      });
      expect(ctx.gymMemberFindFirst).toHaveBeenCalledWith({
        where: { userId: 'staff-user', gymId: 'gym-1' },
        select: { id: true, archivedAt: true },
      });
      expect(ctx.credentialUpsert).not.toHaveBeenCalled();
    });

    it('checks a changed e-mail for uniqueness inside the staff realm only', async () => {
      const ctx = setup({ staffFindFirst: row({ role: Role.RECEPTIONIST }) });
      ctx.userFindUnique.mockResolvedValue(null);
      await ctx.service.updateStaffProfile('gm-1', { email: 'New@Example.com' });
      expect(ctx.userFindUnique).toHaveBeenCalledWith({
        where: { email_realm: { email: 'new@example.com', realm: 'gym-1:staff' } },
        select: { id: true },
      });
    });
  });

  describe('createStaff sign-in invitation', () => {
    const base = {
      firstName: 'Nino',
      lastName: 'Beridze',
      role: 'RECEPTIONIST' as const,
      status: 'ACTIVE' as const,
      assignedLocationIds: ['loc-1'],
      workingHours: [],
    };

    it('invites an active member added with an email to sign in', async () => {
      const ctx = setup({ locations: ['loc-1'] });
      const result = await ctx.service.createStaff({ ...base, email: 'Nino@Example.com' });
      expect(ctx.inviteCreate.mock.calls[0]?.[0]).toMatchObject({
        data: {
          email: 'nino@example.com',
          role: 'RECEPTIONIST',
          firstName: 'Nino',
          lastName: 'Beridze',
          locationIds: ['loc-1'],
        },
      });
      expect(ctx.sendStaffInviteEmail).toHaveBeenCalledTimes(1);
      expect(result.inviteSent).toBe(true);
      // Pending until they accept — redemption flips it to ACTIVE.
      expect(ctx.gymMemberCreate.mock.calls[0]?.[0]).toMatchObject({ data: { status: 'INVITED' } });
    });

    it('sends nothing without an email, or for a member added suspended', async () => {
      const noEmail = setup({ locations: ['loc-1'] });
      expect((await noEmail.service.createStaff(base)).inviteSent).toBeNull();
      expect(noEmail.gymMemberCreate.mock.calls[0]?.[0]).toMatchObject({
        data: { status: 'ACTIVE' },
      });
      const suspended = setup({ locations: ['loc-1'] });
      const result = await suspended.service.createStaff({
        ...base,
        email: 'nino@example.com',
        status: 'SUSPENDED',
      });
      expect(result.inviteSent).toBeNull();
      expect(noEmail.sendStaffInviteEmail).not.toHaveBeenCalled();
      expect(suspended.sendStaffInviteEmail).not.toHaveBeenCalled();
    });

    it('keeps the new member when the invitation email fails to send', async () => {
      const ctx = setup({ locations: ['loc-1'] });
      ctx.sendStaffInviteEmail.mockRejectedValueOnce(new Error('smtp down'));
      const result = await ctx.service.createStaff({ ...base, email: 'nino@example.com' });
      expect(result.inviteSent).toBe(false);
      expect(result.id).toBeDefined();
      expect(ctx.inviteCreate).toHaveBeenCalledTimes(1);
    });
  });

  describe('branch assignments and shift branches (the Stage 6 write paths)', () => {
    const shift = { dayOfWeek: 1, startTime: '09:00', endTime: '17:00', locationId: 'loc-1' };
    const createInput = {
      firstName: 'Nino',
      lastName: 'Beridze',
      role: 'TRAINER' as const,
      status: 'ACTIVE' as const,
      assignedLocationIds: ['loc-1'],
      workingHours: [shift],
    };

    it('writes a shift with locationId — NOT the free-text `location` Prisma now rejects', async () => {
      const { service, shiftSlotCreateMany } = setup({ locations: ['loc-1'] });

      await service.createStaff(createInput);

      const data = shiftSlotCreateMany.mock.calls[0]?.[0]?.data ?? [];
      expect(data).toEqual([
        {
          gymId: 'gym-1',
          staffId: 'gm-new',
          dayOfWeek: 1,
          startTime: '09:00',
          endTime: '17:00',
          locationId: 'loc-1',
        },
      ]);
      // The regression this pins is INVISIBLE to the compiler: a `location:` key
      // inside a `createMany` array literal escapes excess-property checking
      // entirely, so the old code type-checked cleanly and threw
      // `Unknown argument \`location\`` at runtime on every staff create.
      expect(data[0]).not.toHaveProperty('location');
    });

    it('writes the join table AND the deprecated shadow array, in one transaction', async () => {
      const { service, locationStaffCreateMany, locationStaffDeleteMany, gymMemberCreate } = setup({
        locations: ['loc-1'],
      });

      await service.createStaff(createInput);

      // Authoritative.
      expect(locationStaffDeleteMany).toHaveBeenCalledWith({ where: { staffId: 'gm-new' } });
      expect(locationStaffCreateMany).toHaveBeenCalledWith({
        data: [{ gymId: 'gym-1', staffId: 'gm-new', locationId: 'loc-1' }],
      });
      // The shadow, written in the same transaction. `assignedLocationIds` is
      // deprecated and no read path touches it any more, but it is kept in step
      // rather than left to rot: the column exists to keep the PREVIOUS API image
      // working through a rolling deploy, and that image renders the roster's
      // branch column off it. Stale here means a staff member edited during the
      // deploy window silently loses their branches on the old screens.
      expect(gymMemberCreate.mock.calls[0]?.[0]?.data?.assignedLocationIds).toEqual(['loc-1']);
    });

    it('collapses a duplicated branch id rather than violating the pair unique', async () => {
      const { service, locationStaffCreateMany } = setup({ locations: ['loc-1'] });

      await service.createStaff({ ...createInput, assignedLocationIds: ['loc-1', 'loc-1'] });

      // A duplicate in the old `String[]` was silently legal and doubled the person
      // in anything counted off it. The join table's `@@unique([staffId, locationId])`
      // would reject it outright, so it is collapsed at the boundary.
      expect(locationStaffCreateMany.mock.calls[0]?.[0]?.data).toHaveLength(1);
    });

    it("422s a branch id that is not one of this gym's, on either field", async () => {
      const assignment = setup({ locations: ['loc-1'] });
      await expect(
        assignment.service.createStaff({ ...createInput, assignedLocationIds: ['loc-elsewhere'] }),
      ).rejects.toBeInstanceOf(UnprocessableEntityException);
      // Nothing was written: the check runs before the transaction opens.
      expect(assignment.locationStaffCreateMany).not.toHaveBeenCalled();

      const rota = setup({ locations: ['loc-1'] });
      await expect(
        rota.service.createStaff({
          ...createInput,
          workingHours: [{ ...shift, locationId: 'loc-elsewhere' }],
        }),
      ).rejects.toBeInstanceOf(UnprocessableEntityException);
      expect(rota.shiftSlotCreateMany).not.toHaveBeenCalled();
    });

    it('bases a single-branch hire at that branch, without reading the default', async () => {
      const { service, gymMemberCreate, locationFindFirst } = setup({ locations: ['loc-1'] });

      await service.createStaff(createInput);

      expect(gymMemberCreate.mock.calls[0]?.[0]?.data?.locationId).toBe('loc-1');
      expect(locationFindFirst).not.toHaveBeenCalled();
    });

    it("bases a hire on several branches, or none, at the gym's default branch", async () => {
      const several = setup({ locations: ['loc-1', 'loc-2'] });
      await several.service.createStaff({
        ...createInput,
        assignedLocationIds: ['loc-1', 'loc-2'],
      });
      expect(several.gymMemberCreate.mock.calls[0]?.[0]?.data?.locationId).toBe('loc-default');
      expect(several.locationFindFirst).toHaveBeenCalledWith({
        where: { gymId: 'gym-1', isDefault: true },
        select: { id: true },
      });

      const none = setup({ locations: ['loc-1'] });
      await none.service.createStaff({ ...createInput, assignedLocationIds: [], workingHours: [] });
      expect(none.gymMemberCreate.mock.calls[0]?.[0]?.data?.locationId).toBe('loc-default');

      // A duplicated single id is still one branch, not "several".
      const doubled = setup({ locations: ['loc-1'] });
      await doubled.service.createStaff({
        ...createInput,
        assignedLocationIds: ['loc-1', 'loc-1'],
      });
      expect(doubled.gymMemberCreate.mock.calls[0]?.[0]?.data?.locationId).toBe('loc-1');
    });

    it('leaves the base branch null when the gym has no default branch', async () => {
      const { service, gymMemberCreate } = setup({ locations: ['loc-1'], defaultLocation: null });

      await service.createStaff({ ...createInput, assignedLocationIds: [], workingHours: [] });

      expect(gymMemberCreate.mock.calls[0]?.[0]?.data?.locationId).toBeNull();
    });

    it("never bases a hire at another gym's branch", async () => {
      const { service, gymMemberCreate } = setup({ locations: ['loc-1'] });

      // A lone foreign id would otherwise be the "exactly one branch" case.
      await expect(
        service.createStaff({ ...createInput, assignedLocationIds: ['loc-other-gym'] }),
      ).rejects.toBeInstanceOf(UnprocessableEntityException);
      expect(gymMemberCreate).not.toHaveBeenCalled();
    });

    it('replaces both sources on an edit, and leaves them alone when the field is absent', async () => {
      const edited = setup({ locations: ['loc-1', 'loc-2'] });
      await edited.service.updateStaffProfile('gm-1', { assignedLocationIds: ['loc-2'] });

      expect(edited.locationStaffDeleteMany).toHaveBeenCalledWith({ where: { staffId: 'gm-1' } });
      expect(edited.locationStaffCreateMany).toHaveBeenCalledWith({
        data: [{ gymId: 'gym-1', staffId: 'gm-1', locationId: 'loc-2' }],
      });
      expect(edited.gymMemberUpdate.mock.calls[0]?.[0]?.data?.assignedLocationIds).toEqual([
        'loc-2',
      ]);

      // A partial update that does not mention branches must not clear them —
      // set-based replacement applies to a SENT list, not to an absent one.
      const renamed = setup({ locations: ['loc-1'] });
      await renamed.service.updateStaffProfile('gm-1', { firstName: 'Nina' });
      expect(renamed.locationStaffDeleteMany).not.toHaveBeenCalled();
    });

    it('clears every assignment when an explicitly empty list is sent', async () => {
      const { service, locationStaffDeleteMany, locationStaffCreateMany } = setup({
        locations: ['loc-1'],
      });

      await service.updateStaffProfile('gm-1', { assignedLocationIds: [] });

      // "Works nowhere" is a real state, and it is not the same as "unchanged":
      // such a person is on the gym-wide roster and under no branch filter.
      expect(locationStaffDeleteMany).toHaveBeenCalledWith({ where: { staffId: 'gm-1' } });
      expect(locationStaffCreateMany).not.toHaveBeenCalled();
    });

    it('writes locationId on the schedule half of an edit too', async () => {
      const { service, shiftSlotCreateMany } = setup({ locations: ['loc-1'] });

      await service.updateStaffProfile('gm-1', { workingHours: [shift] });

      // The second of the two `createMany` sites the rename broke, and the second
      // that only failed at runtime.
      const data = shiftSlotCreateMany.mock.calls[0]?.[0]?.data ?? [];
      expect(data[0]).toMatchObject({ staffId: 'gm-1', locationId: 'loc-1' });
      expect(data[0]).not.toHaveProperty('location');
    });
  });

  describe('inviteStaff', () => {
    it('rejects a foreign branch before replacing an invite', async () => {
      const { service, inviteCreate, inviteDeleteMany } = setup({ staffFindFirst: null });
      await expect(
        service.inviteStaff({
          email: 'foreign@example.com',
          role: 'RECEPTIONIST',
          firstName: 'Nino',
          lastName: 'Beridze',
          locationIds: ['foreign'],
        }),
      ).rejects.toMatchObject({ response: { code: 'LOCATION_INVALID' } });
      expect(inviteCreate).not.toHaveBeenCalled();
      expect(inviteDeleteMany).not.toHaveBeenCalled();
    });
    it('rejects an address that is already staff with 409 ALREADY_STAFF', async () => {
      const { service, inviteCreate } = setup({ staffFindFirst: row() });

      await expect(
        service.inviteStaff({
          email: 'nino@example.com',
          role: 'MANAGER',
          firstName: 'Nino',
          lastName: 'Beridze',
          locationIds: ['loc-1'],
        }),
      ).rejects.toMatchObject({ response: { code: 'ALREADY_STAFF' } });
      expect(inviteCreate).not.toHaveBeenCalled();
    });

    it('replaces prior pending invites, stores the invite, and emails the link', async () => {
      const { service, inviteDeleteMany, inviteCreate, sendStaffInviteEmail } = setup({
        staffFindFirst: null,
      });

      const result = await service.inviteStaff({
        email: 'new@example.com',
        role: 'TRAINER',
        firstName: 'Nino',
        lastName: 'Beridze',
        locationIds: ['loc-1'],
      });

      expect(result).toEqual({ inviteId: 'inv-1' });
      expect(inviteDeleteMany).toHaveBeenCalledWith({
        where: { email: 'new@example.com', usedAt: null },
      });
      expect(inviteCreate.mock.calls[0]?.[0]).toMatchObject({
        data: { firstName: 'Nino', lastName: 'Beridze', locationIds: ['loc-1'] },
      });
      expect(sendStaffInviteEmail).toHaveBeenCalledWith(
        'new@example.com',
        expect.any(String),
        'Downtown Fitness',
        'TRAINER',
        // The gym's interface language decides the invite's language.
        'ka',
      );
    });

    it('surfaces an error when the invite email fails to send', async () => {
      const { service, sendStaffInviteEmail } = setup({ staffFindFirst: null });
      sendStaffInviteEmail.mockRejectedValueOnce(new Error('resend down'));

      await expect(
        service.inviteStaff({
          email: 'new@example.com',
          role: 'TRAINER',
          firstName: 'Nino',
          lastName: 'Beridze',
          locationIds: ['loc-1'],
        }),
      ).rejects.toMatchObject({ response: { code: 'EMAIL_SEND_FAILED' } });
    });
  });

  describe('revokeInvite', () => {
    it('404s when no pending invite matches', async () => {
      const { service } = setup({ deleteManyCount: 0 });
      await expect(service.revokeInvite('inv-x')).rejects.toBeInstanceOf(NotFoundException);
    });

    it('resolves when an invite is deleted', async () => {
      const { service } = setup({ deleteManyCount: 1 });
      await expect(service.revokeInvite('inv-1')).resolves.toBeUndefined();
    });
  });

  describe('updateRole', () => {
    it('refuses a role change that would turn staff into a member (different accounts)', async () => {
      const ctx = setup({ staffFindFirst: row({ role: Role.MANAGER }) });

      await expect(
        ctx.service.updateRole('gm-1', { role: 'MEMBER' as never }),
      ).rejects.toMatchObject({ response: { code: 'ROLE_CHANGES_ACCOUNT_TYPE' } });
      expect(ctx.gymMemberUpdate).not.toHaveBeenCalled();
    });

    it("cancels the coach's future classes, refunds held seats and tells the members", async () => {
      const startsAt = new Date(Date.now() + 86_400_000);
      const ctx = setup({
        trainerFindFirst: { id: 'tr-1' },
        staffFindFirst: row({ role: Role.TRAINER }),
        futureClasses: [
          {
            id: 'ci-1',
            startsAt,
            template: { title: 'Morning Yoga' },
            classType: null,
            bookings: [
              { status: 'BOOKED', creditPackId: 'cp-1', member: { userId: 'u-a' } },
              { status: 'WAITLIST', creditPackId: null, member: { userId: 'u-b' } },
            ],
          },
        ],
      });

      await ctx.service.removeStaff('gm-1');

      // Taught directly OR inherited from the template.
      expect(ctx.classInstanceFindMany.mock.calls[0]?.[0]).toMatchObject({
        where: {
          status: 'SCHEDULED',
          OR: [{ trainerId: 'tr-1' }, { trainerId: null, template: { trainerId: 'tr-1' } }],
        },
      });
      // Only the held seat paid a credit.
      expect(ctx.refundCredit).toHaveBeenCalledTimes(1);
      expect(ctx.refundCredit.mock.calls[0]?.[1]).toBe('cp-1');
      expect(ctx.bookingUpdateMany).toHaveBeenCalledWith({
        where: { classInstanceId: { in: ['ci-1'] }, status: { not: 'CANCELED' } },
        data: { status: 'CANCELED', waitlistPosition: null },
      });
      expect(ctx.classUpdateMany).toHaveBeenCalledWith({
        where: { id: { in: ['ci-1'] } },
        data: { status: 'CANCELED', bookedCount: 0 },
      });
      // Both the booked and the waitlisted member hear about it.
      expect(ctx.notify).toHaveBeenCalledTimes(2);
      expect(ctx.notify.mock.calls.map((c) => (c[0] as { userId: string }).userId)).toEqual([
        'u-a',
        'u-b',
      ]);
    });

    it("clears the gym's password so a re-invite chooses a new one", async () => {
      const ctx = setup({ staffFindFirst: row({ role: Role.RECEPTIONIST }) });
      await ctx.service.removeStaff('gm-1');
      expect(ctx.credentialUpdateMany).toHaveBeenCalledWith({
        where: { userId: expect.any(String) as string, gymId: 'gym-1' },
        data: { passwordHash: null },
      });
    });

    it('404s an unknown staff id', async () => {
      const { service } = setup({ staffFindFirst: null });
      await expect(service.updateRole('gm-x', { role: 'MANAGER' })).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });

    it('refuses to downgrade the only owner with 403 LAST_OWNER', async () => {
      const { service, gymMemberUpdate } = setup({
        staffFindFirst: row({ role: Role.OWNER }),
        ownerCount: 1,
      });

      await expect(service.updateRole('gm-1', { role: 'MANAGER' })).rejects.toMatchObject({
        response: { code: 'LAST_OWNER' },
      });
      expect(gymMemberUpdate).not.toHaveBeenCalled();
    });

    it('allows downgrading an owner when another owner exists', async () => {
      const { service, gymMemberUpdate } = setup({
        staffFindFirst: row({ role: Role.OWNER }),
        ownerCount: 2,
      });

      await service.updateRole('gm-1', { role: 'MANAGER' });
      expect(gymMemberUpdate).toHaveBeenCalledWith({
        where: { id: 'gm-1' },
        data: { role: 'MANAGER' },
      });
    });

    it('does not run the owner guard for a non-owner change', async () => {
      const { service, gymMemberCount, gymMemberUpdate } = setup({
        staffFindFirst: row({ role: Role.RECEPTIONIST }),
      });

      await service.updateRole('gm-1', { role: 'MANAGER' });
      expect(gymMemberCount).not.toHaveBeenCalled();
      expect(gymMemberUpdate).toHaveBeenCalledOnce();
    });

    it('signs the person out everywhere when the role really changes', async () => {
      const { service, revokeAllForUser, userUpdate } = setup({
        staffFindFirst: row({ role: Role.MANAGER }),
      });

      await service.updateRole('gm-1', { role: 'RECEPTIONIST' });

      // The old role rides in their access token; bumping tokenVersion fails it
      // on the next request instead of leaving manager rights for 15 minutes.
      expect(revokeAllForUser).toHaveBeenCalledOnce();
      expect(userUpdate).toHaveBeenCalledWith({
        where: { id: expect.any(String) as string },
        data: { tokenVersion: { increment: 1 } },
      });
    });

    it('leaves sessions alone when the role is unchanged', async () => {
      const { service, revokeAllForUser, gymMemberUpdate } = setup({
        staffFindFirst: row({ role: Role.RECEPTIONIST }),
      });

      await service.updateRole('gm-1', { role: 'RECEPTIONIST' });

      expect(gymMemberUpdate).not.toHaveBeenCalled();
      expect(revokeAllForUser).not.toHaveBeenCalled();
    });

    it('creates the coach profile when someone becomes a TRAINER', async () => {
      const { service, trainerCreate } = setup({
        staffFindFirst: row({ role: Role.RECEPTIONIST, firstName: 'Nino', lastName: 'Beridze' }),
        trainerFindFirst: null,
      });

      await service.updateRole('gm-1', { role: 'TRAINER' });

      // Without this the person sits on the staff roster as a coach but cannot be
      // picked as a class trainer, because classes hang off `Trainer`.
      expect(trainerCreate).toHaveBeenCalledWith({
        data: { gymId: 'gym-1', name: 'Nino Beridze', staffId: 'gm-1' },
        select: { id: true },
      });
    });

    it('reactivates the profile they had before rather than creating a second one', async () => {
      const { service, trainerCreate, trainerUpdate } = setup({
        staffFindFirst: row({ role: Role.MANAGER }),
        trainerFindFirst: { id: 'tr-1' },
      });

      await service.updateRole('gm-1', { role: 'TRAINER' });

      expect(trainerCreate).not.toHaveBeenCalled();
      expect(trainerUpdate).toHaveBeenCalledWith({
        where: { id: 'tr-1' },
        data: { name: 'Nino Beridze', status: 'ACTIVE', archivedAt: null },
      });
    });

    it('deactivates the coach profile when the TRAINER role is taken away', async () => {
      const { service, trainerUpdate } = setup({
        staffFindFirst: row({ role: Role.TRAINER }),
        trainerFindFirst: { id: 'tr-1' },
      });

      await service.updateRole('gm-1', { role: 'RECEPTIONIST' });

      // Deactivated, never deleted — the classes they taught still point at it.
      expect(trainerUpdate).toHaveBeenCalledWith({
        where: { id: 'tr-1' },
        data: { status: 'INACTIVE' },
      });
    });
  });

  describe('owner role restriction', () => {
    it('refuses a MANAGER promoting someone to OWNER with 403 OWNER_ROLE_RESTRICTED', async () => {
      const { service, gymMemberUpdate } = setup({
        staffFindFirst: row({ role: Role.MANAGER }),
        callerRole: Role.MANAGER,
      });

      await expect(service.updateRole('gm-1', { role: 'OWNER' })).rejects.toMatchObject({
        response: { code: 'OWNER_ROLE_RESTRICTED' },
      });
      expect(gymMemberUpdate).not.toHaveBeenCalled();
    });

    it('refuses a MANAGER re-roling an existing OWNER', async () => {
      const { service, gymMemberUpdate } = setup({
        staffFindFirst: row({ role: Role.OWNER }),
        ownerCount: 2,
        callerRole: Role.MANAGER,
      });

      await expect(service.updateRole('gm-1', { role: 'MANAGER' })).rejects.toMatchObject({
        response: { code: 'OWNER_ROLE_RESTRICTED' },
      });
      expect(gymMemberUpdate).not.toHaveBeenCalled();
    });

    it('refuses a MANAGER removing an OWNER', async () => {
      const { service, gymMemberDelete } = setup({
        staffFindFirst: row({ role: Role.OWNER }),
        ownerCount: 2,
        callerRole: Role.MANAGER,
      });

      await expect(service.removeStaff('gm-1')).rejects.toMatchObject({
        response: { code: 'OWNER_ROLE_RESTRICTED' },
      });
      expect(gymMemberDelete).not.toHaveBeenCalled();
    });

    it('refuses a MANAGER inviting an OWNER', async () => {
      const { service, inviteCreate } = setup({ callerRole: Role.MANAGER });

      await expect(
        service.inviteStaff({
          email: 'boss@example.com',
          role: 'OWNER',
          firstName: 'Nino',
          lastName: 'Beridze',
          locationIds: ['loc-1'],
        }),
      ).rejects.toMatchObject({ response: { code: 'OWNER_ROLE_RESTRICTED' } });
      expect(inviteCreate).not.toHaveBeenCalled();
    });

    it('lets an OWNER promote a manager to OWNER', async () => {
      const { service, gymMemberUpdate } = setup({
        staffFindFirst: row({ role: Role.MANAGER }),
        callerRole: Role.OWNER,
      });

      await service.updateRole('gm-1', { role: 'OWNER' });
      expect(gymMemberUpdate).toHaveBeenCalledWith({
        where: { id: 'gm-1' },
        data: { role: 'OWNER' },
      });
    });

    it('lets a SUPER_ADMIN touch owners too', async () => {
      const { service, gymMemberUpdate } = setup({
        staffFindFirst: row({ role: Role.OWNER }),
        ownerCount: 2,
        callerRole: Role.SUPER_ADMIN,
      });

      await service.updateRole('gm-1', { role: 'MANAGER' });
      expect(gymMemberUpdate).toHaveBeenCalledOnce();
    });
  });

  describe('updateStaffProfile', () => {
    it('needs staff:assign-location to change assignedLocationIds', async () => {
      // A RECEPTIONIST never reaches this route (no staff:manage), but the check
      // is the service's own: it must not rely on the route guard.
      const { service, gymMemberUpdate } = setup({
        staffFindFirst: row({ role: Role.TRAINER }),
        callerRole: Role.RECEPTIONIST,
      });

      await expect(
        service.updateStaffProfile('gm-1', { assignedLocationIds: ['loc-1'] }),
      ).rejects.toMatchObject({ response: { code: 'INSUFFICIENT_PERMISSION' } });
      expect(gymMemberUpdate).not.toHaveBeenCalled();
    });

    it('ignores a sent working week for a coach, whose hours come from availability', async () => {
      const { service, shiftSlotDeleteMany } = setup({
        staffFindFirst: row({ role: Role.TRAINER }),
      });

      await service.updateStaffProfile('gm-1', {
        workingHours: [{ dayOfWeek: 0, startTime: '09:00', endTime: '17:00' }],
      });

      // A coach's hours have exactly one writer - `Trainer.availability`, which
      // mirrors onto these rows. Accepting them here would be the second.
      expect(shiftSlotDeleteMany).not.toHaveBeenCalled();
    });

    it('still replaces the week for a non-coach', async () => {
      const { service, shiftSlotDeleteMany, shiftSlotCreateMany } = setup({
        staffFindFirst: row({ role: Role.RECEPTIONIST }),
      });

      await service.updateStaffProfile('gm-1', {
        workingHours: [{ dayOfWeek: 0, startTime: '09:00', endTime: '17:00' }],
      });

      expect(shiftSlotDeleteMany).toHaveBeenCalledWith({ where: { staffId: 'gm-1' } });
      expect(shiftSlotCreateMany).toHaveBeenCalled();
    });
  });

  describe('removeTrainer', () => {
    it('removes linked staff with session revocation', async () => {
      const { service, gymMemberDelete, revokeAllForUser } = setup({
        trainerFindFirst: { id: 'tr-1', staffId: 'gm-1' },
      });
      await service.removeTrainer('tr-1');
      expect(gymMemberDelete).toHaveBeenCalled();
      expect(revokeAllForUser).toHaveBeenCalled();
    });
    it('archives an orphan without removing a membership', async () => {
      const { service, gymMemberDelete, trainerUpdate } = setup({
        trainerFindFirst: { id: 'tr-1', staffId: null },
      });
      await service.removeTrainer('tr-1');
      expect(gymMemberDelete).not.toHaveBeenCalled();
      expect(trainerUpdate).toHaveBeenCalled();
    });
    it('keeps LAST_OWNER protection when deleting via trainer', async () => {
      const { service, trainerUpdate } = setup({
        trainerFindFirst: { id: 'tr-1', staffId: 'gm-1' },
        staffFindFirst: row({ role: Role.OWNER }),
      });
      await expect(service.removeTrainer('tr-1')).rejects.toMatchObject({
        response: { code: 'LAST_OWNER' },
      });
      expect(trainerUpdate).not.toHaveBeenCalled();
    });
    it('returns the future scheduled impact', async () => {
      const { service } = setup({ trainerFindFirst: { id: 'tr-1' } });
      expect(await service.trainerDeleteImpact('tr-1')).toEqual({ classes: 2, ptSessions: 1 });
    });
    it('404s a missing or archived trainer', async () => {
      const { service } = setup();
      await expect(service.removeTrainer('tr-x')).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('removeStaff', () => {
    it('archives staff with service history without deleting the membership', async () => {
      const { service, gymMemberDelete, gymMemberUpdate, revokeAllForUser } = setup({
        serviceCount: 1,
      });
      await service.removeStaff('gm-1');
      expect(gymMemberDelete).not.toHaveBeenCalled();
      expect(gymMemberUpdate).toHaveBeenCalledWith({
        where: { id: 'gm-1' },
        data: { archivedAt: expect.any(Date) as Date, status: 'SUSPENDED' },
      });
      expect(revokeAllForUser).toHaveBeenCalled();
    });

    it('tells a member whose booked PT slot the removal cancelled', async () => {
      const ctx = setup({
        serviceCount: 1,
        bookedSlots: [
          {
            id: 'ss-1',
            startsAt: new Date(Date.now() + 86_400_000),
            service: { name: 'Personal session' },
            member: { userId: 'u-client' },
          },
        ],
      });
      await ctx.service.removeStaff('gm-1');
      expect(ctx.notify).toHaveBeenCalledTimes(1);
      expect(ctx.notify.mock.calls[0]?.[0]).toMatchObject({
        userId: 'u-client',
        dedupeKey: 'coach-removed:pt:ss-1',
      });
      // Nothing is owed for a session that will not happen.
      expect(ctx.invoiceUpdateMany).toHaveBeenCalledWith({
        where: {
          status: 'PENDING',
          serviceSessions: { some: expect.objectContaining({ staffId: 'gm-1' }) as unknown },
        },
        data: { status: 'CANCELLED' },
      });
    });

    it('retires the coach profile before deleting the membership', async () => {
      const {
        service,
        trainerUpdate,
        gymMemberDelete,
        classUpdateMany,
        templateUpdateMany,
        ptUpdateMany,
      } = setup({
        trainerFindFirst: { id: 'tr-1' },
        staffFindFirst: row({ role: Role.TRAINER }),
      });

      await service.removeStaff('gm-1');

      // The FK is SET NULL, so the profile survives the delete — but the person no
      // longer works here, so it must drop off the roster and the class picker.
      expect(trainerUpdate).toHaveBeenCalledWith({
        where: { id: 'tr-1' },
        data: { status: 'INACTIVE', archivedAt: expect.any(Date) as Date },
      });
      const future = {
        trainerId: 'tr-1',
        startsAt: { gt: expect.any(Date) as Date },
        status: 'SCHEDULED',
      };
      // No future classes in this fixture — nothing to cancel, nothing unassigned.
      expect(classUpdateMany).not.toHaveBeenCalled();
      expect(ptUpdateMany).toHaveBeenCalledWith({ where: future, data: { status: 'CANCELED' } });
      expect(templateUpdateMany).toHaveBeenCalledWith({
        where: { trainerId: 'tr-1' },
        data: { trainerId: null },
      });
      expect(gymMemberDelete).toHaveBeenCalledOnce();
    });

    it('404s an unknown staff id', async () => {
      const { service } = setup({ staffFindFirst: null });
      await expect(service.removeStaff('gm-x')).rejects.toBeInstanceOf(NotFoundException);
    });

    it('refuses to remove the only owner with 403 LAST_OWNER', async () => {
      const { service, gymMemberDelete } = setup({
        staffFindFirst: row({ role: Role.OWNER }),
        ownerCount: 1,
      });

      await expect(service.removeStaff('gm-1')).rejects.toBeInstanceOf(ForbiddenException);
      expect(gymMemberDelete).not.toHaveBeenCalled();
    });

    it('deletes the membership and revokes the user’s sessions', async () => {
      const { service, gymMemberDelete, revokeAllForUser, userUpdate } = setup({
        staffFindFirst: row({ id: 'gm-1', userId: 'u-9', role: Role.RECEPTIONIST }),
      });

      await service.removeStaff('gm-1');

      expect(gymMemberDelete).toHaveBeenCalledWith({ where: { id: 'gm-1' } });
      expect(revokeAllForUser).toHaveBeenCalledWith(
        'u-9',
        undefined,
        expect.objectContaining({ gymMember: expect.any(Object) as object }),
      );
      expect(userUpdate).toHaveBeenCalledWith({
        where: { id: 'u-9' },
        data: { tokenVersion: { increment: 1 } },
      });
    });
  });
});
