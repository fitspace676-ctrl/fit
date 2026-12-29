import { activeMemberWhere } from '../common/live-membership.util';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { GymMemberStatus, Prisma, Role } from '@fit/db';
import { gymMemberIntakeSettingsSchema, listMembersQuerySchema } from '@fit/types';
import type {
  CreateMemberInput,
  ExportMembersQuery,
  GymMemberIntakeSettings,
  ListMembersQuery,
} from '@fit/types';
import * as argon2 from 'argon2';
import { nothingBoughtNextWhere } from '../common/live-membership.util';
import { MembersService } from './members.service';
import type { SmsResult } from '../sms/sms.service';
import type { AutomationExecutorService } from '../automation/automation-executor.service';
import type { GymMemberIntakeService } from '../gyms/gym-member-intake.service';
import type { LoyaltyPointsService } from '../loyalty/loyalty-points.service';
import type { TenantPrismaService } from '../common/prisma/tenant-prisma.service';
import type { TenantContext } from '../common/tenant/tenant.context';
import type { MailerService } from '../mail/mailer.service';

/**
 * A membership row as the service's projection selects it (superset of every
 * select). Carries the live `subscriptions` + latest `checkIns` the roster now
 * joins for the "formacore" plan / next-billing / last-visit cells.
 */
interface MemberRecord {
  photoUrl?: string | null;
  id: string;
  userId: string;
  role?: string;
  status: GymMemberStatus;
  joinedAt: Date;
  deletedAt: Date | null;
  dateOfBirth: Date | null;
  startDate: Date | null;
  gender: 'MALE' | 'FEMALE' | 'OTHER' | null;
  address: string | null;
  emergencyContactName: string | null;
  emergencyContactPhone: string | null;
  medicalNotes: string | null;
  user: {
    name: string | null;
    email: string;
    phone: string | null;
    credentials?: { name: string | null; phone: string | null }[];
  };
  invoices: { amount: number; currency: string }[];
  subscriptions: Array<{
    id: string;
    planId: string | null;
    status: string;
    priceAmount: number;
    currency: string;
    interval: 'MONTH' | 'YEAR';
    intervalCount: number;
    currentPeriodStart: Date;
    currentPeriodEnd: Date;
    plan: { name: string } | null;
  }>;
  checkIns: Array<{ checkedInAt: Date }>;
  /** Staff's pinned standing; `null` lets the derivation decide. */
  kindOverride: 'MEMBER' | 'GUEST' | 'INACTIVE' | null;
  /**
   * Every subscription ever held — what separates a lapsed member from a guest —
   * and the visit count behind `{{member_checkin_count}}` on the email path.
   */
  _count: { subscriptions: number; checkIns: number };
}

/** The subset of a Prisma `findMany` arg shape the assertions inspect. */
interface FindManyArgs {
  where?: {
    role?: unknown;
    status?: unknown;
    user?: unknown;
    subscriptions?: unknown;
    AND?: unknown[];
    /** The kind segment's clause — an override branch plus a derived branch. */
    OR?: unknown[];
  };
  orderBy?: unknown;
  skip?: number;
  take?: number;
}
interface WhereArgs {
  where?: { id?: unknown; role?: unknown; userId?: unknown };
  data?: Record<string, unknown>;
}

function setup(overrides?: {
  findMany?: MemberRecord[];
  count?: number;
  findFirst?: MemberRecord | null;
  /** What `location.findFirst` resolves to — the branch lookup on create/update. */
  location?: { id: string } | null;
  userFindUnique?: { id: string } | null;
  userCreate?: { id: string };
  gymMemberCreate?: { id: string };
  plan?: {
    id: string;
    priceAmount: number;
    currency: string;
    interval: 'MONTH' | 'YEAR';
    intervalCount: number;
    status: string;
  } | null;
  checkIns?: unknown[];
  orders?: unknown[];
  notes?: unknown[];
  tasks?: unknown[];
  taskFindFirst?: { id: string } | null;
  mailerConfigured?: boolean;
  /**
   * The newest loyalty ledger balance behind `{{member_points_balance}}`.
   * `undefined` means the member has no ledger row at all, which must read `0`.
   */
  pointsBalance?: number;
  /**
   * The gym's Settings → Membership toggles. Defaults to a gym that asks for
   * nothing beyond name + email, so the create tests below stay about creation
   * mechanics; the intake-policy tests opt fields in explicitly.
   */
  intake?: Partial<GymMemberIntakeSettings>;
  /** Settings → Membership → first password is the personal id. */
  personalIdPassword?: boolean;
}) {
  const findMany = vi.fn<(args: FindManyArgs) => Promise<MemberRecord[]>>(() =>
    Promise.resolve(overrides?.findMany ?? []),
  );
  const count = vi.fn<(args: WhereArgs) => Promise<number>>(() =>
    Promise.resolve(overrides?.count ?? 0),
  );
  const findFirst = vi.fn<(args: WhereArgs) => Promise<MemberRecord | null>>(() =>
    Promise.resolve(overrides?.findFirst ?? null),
  );
  const gymMemberCreate = vi.fn<(args: WhereArgs) => Promise<{ id: string }>>(() =>
    Promise.resolve(overrides?.gymMemberCreate ?? { id: 'gm-1' }),
  );
  const gymMemberUpdate = vi.fn<(args: WhereArgs) => Promise<{ id: string }>>(() =>
    Promise.resolve({ id: 'gm-1' }),
  );
  const gymMemberGroupBy = vi.fn<(args: unknown) => Promise<unknown[]>>(() => Promise.resolve([]));
  const userFindUnique = vi.fn<(args: WhereArgs) => Promise<{ id: string } | null>>(() =>
    Promise.resolve(overrides?.userFindUnique ?? null),
  );
  const userCreate = vi.fn<(args: WhereArgs) => Promise<{ id: string }>>(() =>
    Promise.resolve(overrides?.userCreate ?? { id: 'u-new' }),
  );
  const userUpdate = vi.fn<(args: WhereArgs) => Promise<{ id: string }>>(() =>
    Promise.resolve({ id: 'u-1' }),
  );

  // Permissive stubs for the enrichment queries — the detail path aggregates over
  // these but the projection assertions don't depend on their shapes, so empty
  // results / zero sums are the safe defaults.
  const subscriptionGroupBy = vi.fn<(args: unknown) => Promise<unknown[]>>(() =>
    Promise.resolve([]),
  );
  const subscriptionFindMany = vi.fn<(args: unknown) => Promise<unknown[]>>(() =>
    Promise.resolve([]),
  );
  const subscriptionFindFirst = vi.fn<(args: unknown) => Promise<unknown>>(() =>
    Promise.resolve(null),
  );
  const subscriptionCreate = vi.fn<(args: unknown) => Promise<{ id: string }>>(() =>
    Promise.resolve({ id: 'sub-new' }),
  );
  const subscriptionPlanFindMany = vi.fn<(args: unknown) => Promise<unknown[]>>(() =>
    Promise.resolve([]),
  );
  const subscriptionPlanFindFirst = vi.fn<(args: unknown) => Promise<unknown>>(() =>
    Promise.resolve(overrides?.plan ?? null),
  );
  const paymentAggregate = vi.fn<(args: unknown) => Promise<{ _sum: { amount: number | null } }>>(
    () => Promise.resolve({ _sum: { amount: null } }),
  );
  const paymentFindMany = vi.fn<(args: unknown) => Promise<unknown[]>>(() => Promise.resolve([]));
  const checkInCount = vi.fn<(args: unknown) => Promise<number>>(() => Promise.resolve(0));
  const checkInFindMany = vi.fn<(args: unknown) => Promise<unknown[]>>(() =>
    Promise.resolve(overrides?.checkIns ?? []),
  );
  const bookingFindMany = vi.fn<(args: unknown) => Promise<unknown[]>>(() => Promise.resolve([]));
  const invoiceFindMany = vi.fn<(args: unknown) => Promise<unknown[]>>(() => Promise.resolve([]));
  const orderFindMany = vi.fn<(args: unknown) => Promise<unknown[]>>(() =>
    Promise.resolve(overrides?.orders ?? []),
  );
  const memberNoteFindMany = vi.fn<(args: unknown) => Promise<unknown[]>>(() =>
    Promise.resolve(overrides?.notes ?? []),
  );
  const memberNoteCreate = vi.fn<(args: unknown) => Promise<{ id: string }>>(() =>
    Promise.resolve({ id: 'note-new' }),
  );
  const memberTaskFindMany = vi.fn<(args: unknown) => Promise<unknown[]>>(() =>
    Promise.resolve(overrides?.tasks ?? []),
  );
  const memberTaskCreate = vi.fn<(args: unknown) => Promise<{ id: string }>>(() =>
    Promise.resolve({ id: 'task-new' }),
  );
  const memberTaskFindFirst = vi.fn<(args: unknown) => Promise<{ id: string } | null>>(() =>
    Promise.resolve(overrides?.taskFindFirst ?? null),
  );
  const memberTaskUpdate = vi.fn<(args: unknown) => Promise<{ id: string }>>(() =>
    Promise.resolve({ id: 'task-1' }),
  );

  const gymFindFirst = vi.fn<(args: unknown) => Promise<{ name: string } | null>>(() =>
    Promise.resolve({ name: 'Iron Gym' }),
  );

  // The loyalty ledger's newest row, for `{{member_points_balance}}`. No row is
  // the common case (a member who never earned any) and must resolve to 0.
  const loyaltyLedgerFindFirst = vi.fn<(args: unknown) => Promise<{ balanceAfter: number } | null>>(
    () =>
      Promise.resolve(
        overrides?.pointsBalance === undefined ? null : { balanceAfter: overrides.pointsBalance },
      ),
  );

  // The home-branch lookup: either the branch the caller named, or the gym's
  // default when they named none. Defaults to a hit, so every existing create
  // test keeps exercising the happy path.
  const locationFindFirst = vi.fn<(args: unknown) => Promise<{ id: string } | null>>(() =>
    Promise.resolve(overrides?.location === undefined ? { id: 'loc-default' } : overrides.location),
  );

  // Name and phone are written only to the current gym credential.
  const credentialUpsert = vi.fn<(args: unknown) => Promise<{ id: string }>>(() =>
    Promise.resolve({ id: 'credential-1' }),
  );

  const userUpdateMany = vi.fn().mockResolvedValue({ count: 1 });
  // The same-number lookup behind a new member's starting password.
  const gymFindUnique = vi.fn((_args?: unknown) =>
    Promise.resolve({
      name: 'ჩვენი დარბაზი',
      slug: 'our-gym',
      settings: {
        locale: { language: 'ka' },
        memberLogin: { personalIdPassword: overrides?.personalIdPassword ?? false },
      },
    }),
  );
  const queryRaw = vi.fn().mockResolvedValue([]);
  const credentialFindMany = vi.fn().mockResolvedValue([]);
  const credentialFindUnique = vi.fn().mockResolvedValue(null);
  const credentialUpdateMany = vi.fn().mockResolvedValue({ count: 1 });
  const credentialCreate = vi.fn().mockResolvedValue({ id: 'credential-new' });
  const refreshTokenDeleteMany = vi.fn().mockResolvedValue({ count: 1 });
  const pushTokenDeleteMany = vi.fn().mockResolvedValue({ count: 1 });
  const auditCreate = vi.fn().mockResolvedValue({});
  const client: Record<string, unknown> = {
    auditLog: { create: auditCreate },
    user: {
      findUnique: userFindUnique,
      create: userCreate,
      update: userUpdate,
      updateMany: userUpdateMany,
    },
    gymCredential: {
      upsert: credentialUpsert,
      findMany: credentialFindMany,
      findUnique: credentialFindUnique,
      updateMany: credentialUpdateMany,
      create: credentialCreate,
    },
    $queryRaw: queryRaw,
    refreshToken: { deleteMany: refreshTokenDeleteMany },
    pushToken: { deleteMany: pushTokenDeleteMany },
    gym: {
      findFirst: gymFindFirst,
      findUnique: gymFindUnique,
    },
    location: { findFirst: locationFindFirst },
    gymMember: {
      findMany,
      count,
      findFirst,
      create: gymMemberCreate,
      update: gymMemberUpdate,
      groupBy: gymMemberGroupBy,
    },
    subscription: {
      groupBy: subscriptionGroupBy,
      findFirst: subscriptionFindFirst,
      findMany: subscriptionFindMany,
      create: subscriptionCreate,
    },
    subscriptionPlan: { findMany: subscriptionPlanFindMany, findFirst: subscriptionPlanFindFirst },
    payment: { aggregate: paymentAggregate, findMany: paymentFindMany },
    checkIn: { count: checkInCount, findMany: checkInFindMany },
    booking: { findMany: bookingFindMany },
    invoice: { findMany: invoiceFindMany },
    order: { findMany: orderFindMany },
    loyaltyLedgerEntry: { findFirst: loyaltyLedgerFindFirst },
    memberNote: { findMany: memberNoteFindMany, create: memberNoteCreate },
    memberTask: {
      findMany: memberTaskFindMany,
      create: memberTaskCreate,
      findFirst: memberTaskFindFirst,
      update: memberTaskUpdate,
    },
  };
  // Interactive transaction: run the callback against the same scoped client.
  client.$transaction = vi.fn((cb: (tx: typeof client) => unknown) => cb(client));

  const prisma = { client } as unknown as TenantPrismaService;
  const tenant = { gymId: 'gym-1' } as unknown as TenantContext;
  // Member creation fires the `member_joined` automation trigger (T12.5)
  // best-effort; a no-op executor keeps these tests focused on member behaviour.
  const automationDispatch = vi.fn(() => Promise.resolve(0));
  const automation = {
    dispatchForGym: automationDispatch,
  } as unknown as AutomationExecutorService;
  // Member creation also grants the loyalty signup bonus (T12.10) best-effort; a
  // no-op earn hook keeps these tests focused on member behaviour.
  const loyaltyAward = vi.fn(() => Promise.resolve());
  const loyalty = {
    awardSignupBonus: loyaltyAward,
  } as unknown as LoyaltyPointsService;
  // Outbound mail (T-member-email). `isConfigured` gates the send; default a
  // configured mailer that reports a successful dispatch.
  const mailerSend = vi.fn<(message: unknown) => Promise<{ sent: boolean; id: string | null }>>(
    () => Promise.resolve({ sent: true, id: 'email-1' }),
  );
  const mailer = {
    isConfigured: overrides?.mailerConfigured ?? true,
    send: mailerSend,
  } as unknown as MailerService;

  // Settings → Membership decides which intake fields a create must supply. All
  // toggles start off here so a test only pays for the policy it is asserting.
  const allOff = Object.fromEntries(
    Object.keys(gymMemberIntakeSettingsSchema.parse({})).map((field) => [field, false]),
  ) as GymMemberIntakeSettings;
  const intake = {
    get: vi.fn(() => Promise.resolve({ ...allOff, ...overrides?.intake })),
  } as unknown as GymMemberIntakeService;

  const service = new MembersService(prisma, tenant, automation, loyalty, mailer, intake);
  const redisSet = vi.fn(() => Promise.resolve('OK'));
  const smsSend = vi.fn<(gymId: string, input: unknown) => Promise<SmsResult>>(() =>
    Promise.resolve({ status: 'sent', messageId: 'sms-1' }),
  );
  Object.assign(service, { redis: { client: { set: redisSet } }, sms: { send: smsSend } });
  return {
    smsSend,
    service,
    subscriptionFindFirst,
    userUpdateMany,
    auditCreate,
    refreshTokenDeleteMany,
    pushTokenDeleteMany,
    queryRaw,
    credentialFindMany,
    credentialFindUnique,
    credentialUpdateMany,
    credentialCreate,
    redisSet,
    automationDispatch,
    loyaltyAward,
    mailerSend,
    gymFindFirst,
    locationFindFirst,
    loyaltyLedgerFindFirst,
    findMany,
    count,
    findFirst,
    gymMemberGroupBy,
    gymMemberCreate,
    gymMemberUpdate,
    credentialUpsert,
    userFindUnique,
    userCreate,
    userUpdate,
    subscriptionCreate,
    subscriptionPlanFindFirst,
    memberNoteCreate,
    memberTaskCreate,
    memberTaskFindFirst,
    memberTaskUpdate,
  };
}

/** Build a full list query with defaults, overridable per test. */
function query(overrides?: Partial<ListMembersQuery>): ListMembersQuery {
  return {
    page: 1,
    limit: 20,
    sort: 'name',
    dir: 'asc',
    view: 'active',
    frozen: false,
    ...overrides,
  };
}

/** Build a full create body with defaults, overridable per test. */
function createInput(overrides?: Partial<CreateMemberInput>): CreateMemberInput {
  return {
    name: 'Nino Beridze',
    email: 'nino@example.com',
    phone: undefined,
    status: 'ACTIVE',
    ...overrides,
  };
}

const row = (over?: Partial<MemberRecord>): MemberRecord => ({
  id: 'gm-1',
  userId: 'u-1',
  status: GymMemberStatus.ACTIVE,
  joinedAt: new Date('2026-01-15T00:00:00.000Z'),
  deletedAt: null,
  dateOfBirth: null,
  startDate: null,
  gender: null,
  address: null,
  emergencyContactName: null,
  emergencyContactPhone: null,
  medicalNotes: null,
  user: { name: 'Nino Beridze', email: 'nino@example.com', phone: null },
  subscriptions: [],
  checkIns: [],
  invoices: [],
  kindOverride: null,
  _count: { subscriptions: 0, checkIns: 0 },
  ...over,
});

describe('MembersService', () => {
  afterEach(() => vi.clearAllMocks());

  describe('exportMembers', () => {
    const exportQuery = (over?: Partial<ExportMembersQuery>): ExportMembersQuery => {
      const { page: _page, limit: _limit, ...rest } = query();
      return { ...rest, ...over };
    };

    it('writes the roster view as a workbook, one row per member, with the profile columns', async () => {
      const { service, findMany } = setup({
        findMany: [
          row({
            user: { name: 'ლუიზა ფატიხოვა', email: 'luiza@example.com', phone: '591066687' },
            gender: 'FEMALE',
            address: 'მარჯანიშვილი 6',
            dateOfBirth: new Date('1999-04-27T00:00:00.000Z'),
          }),
        ],
      });

      const workbook = await service.exportMembers(exportQuery({ kind: 'GUEST' }), 'ka');

      const text = workbook.toString('utf8');
      expect(text).toContain('ლუიზა ფატიხოვა');
      expect(text).toContain('591066687');
      expect(text).toContain('მდედრობითი');
      expect(text).toContain('მარჯანიშვილი 6');
      expect(text).toContain('1999-04-27');
      expect(text).toContain('რეგისტრაციის თარიღი');
      // The roster's own filters decide who is in the file, read in batches.
      expect(findMany.mock.calls[0]?.[0]).toMatchObject({ skip: 0, take: 500 });
    });

    it('narrows to the selected ids on top of the view', async () => {
      const { service, findMany } = setup({ findMany: [row()] });

      await service.exportMembers(exportQuery({ ids: ['gm-1', 'gm-2'] }), 'en');

      const where = findMany.mock.calls[0]?.[0]?.where;
      expect(where?.AND).toEqual(expect.arrayContaining([{ id: { in: ['gm-1', 'gm-2'] } }]));
    });

    it('keeps reading until a batch comes back short', async () => {
      const { service, findMany } = setup();
      const full = Array.from({ length: 500 }, (_, i) => row({ id: `gm-${i}` }));
      findMany.mockResolvedValueOnce(full).mockResolvedValueOnce([row({ id: 'gm-last' })]);

      await service.exportMembers(exportQuery(), 'en');

      expect(findMany).toHaveBeenCalledTimes(2);
      expect(findMany.mock.calls[1]?.[0]).toMatchObject({ skip: 500, take: 500 });
    });
  });

  describe('listMembers', () => {
    it('uses the dashboard live-membership query for the header active figure', async () => {
      const { service, count } = setup();
      await service.listMembers(query({ locationId: 'loc-1' }));
      expect(count).toHaveBeenCalledWith({
        where: activeMemberWhere(expect.any(Date) as Date, 'loc-1'),
      });
    });

    it('projects rows to denormalised MemberRows and echoes pagination totals', async () => {
      const { service } = setup({
        findMany: [
          row({
            user: { name: 'Nino Beridze', email: 'nino@example.com', phone: '+995 555 10 20 30' },
          }),
        ],
        count: 1,
      });

      const result = await service.listMembers(query());

      expect(result).toMatchObject({
        data: [
          {
            id: 'gm-1',
            name: 'Nino Beridze',
            email: 'nino@example.com',
            phone: '+995 555 10 20 30',
            status: 'ACTIVE',
            planName: null,
            plan: null,
            lastVisitAt: null,
            nextBillingAt: null,
            billingState: 'none',
          },
        ],
        total: 1,
        page: 1,
        limit: 20,
        planMix: { total: 0, plans: [] },
        // `active` and `frozen` are dedicated `gymMember.count` queries,
        // which shares the single `count` stub with the pagination total (1 here);
        // the other buckets come from the empty `groupBy` stub.
        counts: { all: 0, active: 1, frozen: 1, trial: 0, expired: 0 },
      });
    });

    it('projects the live plan, last visit and next billing from the joins', async () => {
      // Pinned inside the June period below: "live" is relative to today, and an
      // unpinned clock would read this fixture as a membership that ended.
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date('2026-06-21T12:00:00.000Z'));
      const { service } = setup({
        findMany: [
          row({
            subscriptions: [
              {
                id: 'sub-1',
                planId: 'plan-1',
                status: 'ACTIVE',
                priceAmount: 4500,
                currency: 'GEL',
                interval: 'MONTH',
                intervalCount: 1,
                currentPeriodStart: new Date('2026-06-01T00:00:00.000Z'),
                currentPeriodEnd: new Date('2026-07-01T00:00:00.000Z'),
                plan: { name: 'Premium' },
              },
            ],
            checkIns: [{ checkedInAt: new Date('2026-06-20T09:30:00.000Z') }],
          }),
        ],
        count: 1,
      });

      const result = await service.listMembers(query());
      const member = result.data[0];

      expect(member?.plan).toMatchObject({
        planId: 'plan-1',
        name: 'Premium',
        interval: 'MONTH',
        intervalCount: 1,
        priceAmount: 4500,
        currency: 'GEL',
        detail: 'monthly',
      });
      expect(member?.planName).toBe('Premium');
      expect(member?.lastVisitAt).toBe('2026-06-20T09:30:00.000Z');
      expect(member?.nextBillingAt).toBe('2026-07-01T00:00:00.000Z');
      expect(member?.billingState).toBe('due');
      expect(member?.kind).toBe('MEMBER');
      vi.useRealTimers();
    });

    // The production case: a subscription still reading ACTIVE whose period ran
    // out with nothing renewing it (billing off for the gym). Every read must
    // call it over, the way the standing, the dashboard and the door already do.
    it('reads an ACTIVE subscription whose period is over as ended, not as current', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date('2026-12-09T12:00:00.000Z'));
      const { service } = setup({
        findMany: [
          row({
            subscriptions: [
              {
                id: 'sub-1',
                planId: 'plan-1',
                status: 'ACTIVE',
                priceAmount: 22000,
                currency: 'GEL',
                interval: 'MONTH',
                intervalCount: 1,
                currentPeriodStart: new Date('2026-11-06T08:00:00.000Z'),
                currentPeriodEnd: new Date('2026-12-06T08:00:00.000Z'),
                plan: { name: '07:00-00:00 1 month' },
              },
            ],
            checkIns: [{ checkedInAt: new Date('2026-12-03T16:09:00.000Z') }],
          }),
        ],
        count: 1,
      });

      const member = (await service.listMembers(query())).data[0];

      expect(member?.kind).toBe('INACTIVE');
      expect(member?.plan?.detail).toBe('ended');
      expect(member?.billingState).toBe('ended');
      expect(member?.nextBillingAt).toBe('2026-12-06T08:00:00.000Z');
      vi.useRealTimers();
    });

    it('reads a frozen subscription as a paused plan + next-billing cell', async () => {
      const { service } = setup({
        findMany: [
          row({
            subscriptions: [
              {
                id: 'sub-2',
                planId: 'plan-2',
                status: 'FROZEN',
                priceAmount: 4500,
                currency: 'GEL',
                interval: 'MONTH',
                intervalCount: 1,
                currentPeriodStart: new Date('2026-06-01T00:00:00.000Z'),
                currentPeriodEnd: new Date('2026-07-01T00:00:00.000Z'),
                plan: { name: 'Standard' },
              },
            ],
          }),
        ],
        count: 1,
      });

      const member = (await service.listMembers(query())).data[0];
      expect(member?.plan?.detail).toBe('paused');
      expect(member?.billingState).toBe('paused');
      expect(member?.nextBillingAt).toBeNull();
    });

    it('falls back to the email when the user has no name', async () => {
      const { service } = setup({
        findMany: [row({ user: { name: null, email: 'x@y.z', phone: null } })],
        count: 1,
      });

      const result = await service.listMembers(query());

      expect(result.data[0]?.name).toBe('x@y.z');
    });

    it('only ever lists MEMBER-role memberships', async () => {
      const { service, findMany, count } = setup();

      await service.listMembers(query());

      expect(findMany.mock.calls[0]?.[0]?.where).toMatchObject({ role: Role.MEMBER });
      expect(count.mock.calls[0]?.[0]?.where).toMatchObject({ role: Role.MEMBER });
    });

    it('paginates server-side with skip/take derived from page + limit', async () => {
      const { service, findMany } = setup();

      await service.listMembers(query({ page: 3, limit: 25 }));

      expect(findMany.mock.calls[0]?.[0]).toMatchObject({ skip: 50, take: 25 });
    });

    it('adds a status filter when provided', async () => {
      const { service, findMany } = setup();

      await service.listMembers(query({ status: 'SUSPENDED' }));

      expect(findMany.mock.calls[0]?.[0]?.where).toMatchObject({ status: 'SUSPENDED' });
    });

    it('narrows to members holding a live subscription on the given plan', async () => {
      const { service, findMany } = setup();

      await service.listMembers(query({ planId: 'plan-1' }));

      expect(findMany.mock.calls[0]?.[0]?.where?.AND).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            subscriptions: {
              some: { planId: 'plan-1', status: { in: ['TRIAL', 'ACTIVE', 'PAST_DUE', 'FROZEN'] } },
            },
          }),
        ]),
      );
    });

    it('narrows the Frozen tab to frozen members with nothing in force', async () => {
      const { service, findMany } = setup();

      await service.listMembers(query({ frozen: true }));

      const where = findMany.mock.calls[0]?.[0]?.where as { AND?: unknown[] };
      expect(where.AND?.[0]).toMatchObject({
        kindOverride: null,
        status: { not: 'SUSPENDED' },
        subscriptions: { some: { status: 'FROZEN' } },
        NOT: { status: 'ACTIVE' },
      });
    });

    it('combines the plan and Frozen filters via AND so neither clobbers the other', async () => {
      const { service, findMany } = setup();

      await service.listMembers(query({ planId: 'plan-1', frozen: true }));

      const where = findMany.mock.calls[0]?.[0]?.where as {
        AND?: Array<{ subscriptions: { some: Record<string, unknown> } }>;
        subscriptions?: unknown;
      };
      expect(where.subscriptions).toBeUndefined();
      expect(where.AND).toHaveLength(2);
      expect(where.AND?.[0]).toMatchObject({ subscriptions: { some: { status: 'FROZEN' } } });
      expect(where.AND?.[1]).toMatchObject({ subscriptions: { some: { planId: 'plan-1' } } });
    });

    describe('dashboard figures opened as the roster', () => {
      // 14 Dec 2026, 10:00 in Tbilisi (UTC+4).
      const now = new Date('2026-12-14T06:00:00.000Z');
      beforeEach(() => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(now);
      });
      afterEach(() => {
        vi.useRealTimers();
      });

      function withZone(service: MembersService) {
        const get = vi.fn(() => Promise.resolve({ timezone: 'Asia/Tbilisi', currency: 'GEL' }));
        Object.assign(service, { locales: { get } });
        return get;
      }
      const whereOf = (findMany: ReturnType<typeof setup>['findMany']) =>
        findMany.mock.calls[0]?.[0]?.where as { AND?: unknown[] };

      it('pastDue lists members holding a PAST_DUE subscription', async () => {
        const { service, findMany } = setup();
        const get = withZone(service);

        await service.listMembers(query({ focus: 'pastDue' }));

        expect(whereOf(findMany).AND).toContainEqual({
          subscriptions: { some: { status: 'PAST_DUE' } },
        });
        // No calendar question, so no settings read.
        expect(get).not.toHaveBeenCalled();
      });

      it('expiring lists live subscriptions ending within 7 days of now', async () => {
        const { service, findMany } = setup();
        withZone(service);

        await service.listMembers(query({ focus: 'expiring' }));

        expect(whereOf(findMany).AND).toContainEqual({
          subscriptions: {
            some: {
              status: { in: ['TRIAL', 'ACTIVE', 'PAST_DUE', 'FROZEN'] },
              currentPeriodStart: { lte: now },
              currentPeriodEnd: { gte: now, lte: new Date('2026-12-21T06:00:00.000Z') },
              ...nothingBoughtNextWhere(now),
            },
          },
        });
      });

      it('renewals lists live subscriptions ending this month on the gym clock', async () => {
        const { service, findMany } = setup();
        withZone(service);

        await service.listMembers(query({ focus: 'renewals' }));

        expect(whereOf(findMany).AND).toContainEqual({
          subscriptions: {
            some: {
              status: { in: ['TRIAL', 'ACTIVE', 'PAST_DUE', 'FROZEN'] },
              currentPeriodEnd: {
                gte: new Date('2026-11-30T20:00:00.000Z'),
                lt: new Date('2026-12-31T20:00:00.000Z'),
              },
              ...nothingBoughtNextWhere(now),
            },
          },
        });
      });

      it('active lists members with a membership in force', async () => {
        const { service, findMany } = setup();
        withZone(service);

        await service.listMembers(query({ focus: 'active' }));

        expect(whereOf(findMany).AND?.[0]).toMatchObject({
          status: 'ACTIVE',
          subscriptions: { some: { currentPeriodEnd: { gte: now } } },
        });
      });

      it('joinedFrom/joinedTo bound joinedAt by whole gym-local days', async () => {
        const { service, findMany } = setup();
        withZone(service);

        await service.listMembers(query({ joinedFrom: '2026-12-08', joinedTo: '2026-12-14' }));

        expect(whereOf(findMany).AND).toContainEqual({
          joinedAt: {
            gte: new Date('2026-12-07T20:00:00.000Z'),
            lt: new Date('2026-12-14T20:00:00.000Z'),
          },
        });
      });
    });

    it('builds a case-insensitive name/email search', async () => {
      const { service, findMany } = setup();

      await service.listMembers(query({ search: 'nino' }));

      expect(findMany.mock.calls[0]?.[0]?.where?.user).toEqual({
        OR: [
          { name: { contains: 'nino', mode: 'insensitive' } },
          { email: { contains: 'nino', mode: 'insensitive' } },
        ],
      });
    });

    it('matches a name and surname in either order', async () => {
      const { service, findMany } = setup();

      await service.listMembers(query({ search: 'beridze  nino' }));

      expect(findMany.mock.calls[0]?.[0]?.where?.user).toEqual({
        OR: [
          {
            AND: [
              { name: { contains: 'beridze', mode: 'insensitive' } },
              { name: { contains: 'nino', mode: 'insensitive' } },
            ],
          },
          { email: { contains: 'beridze  nino', mode: 'insensitive' } },
        ],
      });
    });

    it.each(['1234', '12345678'])(
      'finds an exact card or prefix %s alongside name/email',
      async (search) => {
        const { service, findMany } = setup();
        await service.listMembers(query({ search, planId: 'plan-1' }));
        const where = findMany.mock.calls[0]?.[0]?.where;
        expect(where?.AND).toEqual(
          expect.arrayContaining([
            {
              OR: [
                {
                  user: {
                    OR: [
                      { name: { contains: search, mode: 'insensitive' } },
                      { email: { contains: search, mode: 'insensitive' } },
                    ],
                  },
                },
                { accessCardNumber: { startsWith: search } },
              ],
            },
            // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment -- asymmetric matcher
            { subscriptions: { some: { planId: 'plan-1', status: { in: expect.any(Array) } } } },
          ]),
        );
        expect(where?.role).toBe('MEMBER');
        expect((where as { deletedAt?: unknown } | undefined)?.deletedAt).toBeNull();
      },
    );
    it('finds a card typed by a desk reader, zero-padded to ten digits', async () => {
      const { service, findMany } = setup();
      await service.listMembers(query({ search: '0005551234' }));
      expect(JSON.stringify(findMany.mock.calls[0]?.[0]?.where)).toContain(
        '"accessCardNumber":{"startsWith":"5551234"}',
      );
    });
    it.each(['123', '12345678901', '1234x', '0000000123'])(
      'does not search cards for %s',
      async (search) => {
        const { service, findMany } = setup();
        await service.listMembers(query({ search }));
        expect(findMany.mock.calls[0]?.[0]?.where?.user).toBeDefined();
        expect(JSON.stringify(findMany.mock.calls[0]?.[0]?.where)).not.toContain(
          'accessCardNumber',
        );
      },
    );

    it('maps the sort column + direction to a Prisma orderBy', async () => {
      const { service, findMany } = setup();

      // Every order ends on `id`, so a page boundary inside a tie is stable.
      await service.listMembers(query({ sort: 'name', dir: 'desc' }));
      expect(findMany.mock.calls[0]?.[0]?.orderBy).toEqual([
        { user: { name: 'desc' } },
        { id: 'desc' },
      ]);

      await service.listMembers(query({ sort: 'status', dir: 'asc' }));
      expect(findMany.mock.calls[1]?.[0]?.orderBy).toEqual([{ status: 'asc' }, { id: 'asc' }]);

      // lastVisitAt has no scalar column → stable joinedAt fallback.
      await service.listMembers(query({ sort: 'lastVisitAt', dir: 'desc' }));
      expect(findMany.mock.calls[2]?.[0]?.orderBy).toEqual([{ joinedAt: 'desc' }, { id: 'desc' }]);
    });

    it('lists the newest registration first when no sort is asked for', async () => {
      const { service, findMany } = setup();

      await service.listMembers(listMembersQuerySchema.parse({}));

      expect(findMany.mock.calls[0]?.[0]?.orderBy).toEqual([{ joinedAt: 'desc' }, { id: 'desc' }]);
    });
  });

  it.each([
    [[{ name: 'Gym Nino', phone: '777' }], 'Gym Nino', '777'],
    [[], 'Global Nino', '555'],
    [[{ name: null, phone: null }], 'Global Nino', '555'],
  ])('uses gym display fields in list and detail (%j)', async (credentials, name, phone) => {
    const member = row({
      user: { name: 'Global Nino', email: 'nino@example.com', phone: '555', credentials },
    });
    const { service, findMany, findFirst } = setup({ findMany: [member], findFirst: member });
    expect(
      (await service.listMembers({ page: 1, limit: 20 } as ListMembersQuery)).data[0],
    ).toMatchObject({ name, phone });
    expect(await service.getMember('gm-1')).toMatchObject({ name, phone });
    for (const query of [findMany, findFirst]) {
      expect(query.mock.calls[0]?.[0]).toMatchObject({
        select: {
          user: {
            select: {
              credentials: {
                where: { gymId: 'gym-1' },
                select: { name: true, phone: true },
                take: 1,
              },
            },
          },
        },
      });
    }
  });

  describe('getMember', () => {
    afterEach(() => vi.useRealTimers());
    it('shows the latest expired membership only in detail, keeping roster standing inactive', async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-06-10T12:00:00Z'));
      const member = row({ subscriptions: [], _count: { subscriptions: 1, checkIns: 0 } });
      const { service, subscriptionFindFirst } = setup({ findFirst: member, findMany: [member] });
      subscriptionFindFirst.mockResolvedValue({
        id: 'expired-1',
        planId: 'plan-1',
        status: 'EXPIRED',
        priceAmount: 10000,
        currency: 'GEL',
        interval: 'MONTH',
        intervalCount: 1,
        currentPeriodStart: new Date('2026-05-01T00:00:00Z'),
        currentPeriodEnd: new Date('2026-06-01T00:00:00Z'),
        frozenUntil: null,
        freezeDaysUsed: 0,
        plan: { name: 'Monthly', freezeDaysPerPeriod: 7 },
      });
      expect(await service.getMember('gm-1')).toMatchObject({
        currentPlans: [],
        currentPlan: {
          subscriptionId: 'expired-1',
          status: 'EXPIRED',
          periodEnded: true,
          currentPeriodEnd: '2026-06-01T00:00:00.000Z',
        },
      });
      expect(subscriptionFindFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { memberId: 'gm-1' },
          orderBy: [{ currentPeriodEnd: 'desc' }, { createdAt: 'desc' }],
        }),
      );
      expect((await service.listMembers(listMembersQuerySchema.parse({}))).data[0]).toMatchObject({
        kind: 'INACTIVE',
        plan: null,
      });
    });

    it('returns the detail with the projected phone and the formacore fields', async () => {
      const { service } = setup({
        findFirst: row({
          user: { name: 'Nino Beridze', email: 'nino@example.com', phone: '+995 555' },
        }),
      });

      const result = await service.getMember('gm-1');

      expect(result).toMatchObject({
        id: 'gm-1',
        name: 'Nino Beridze',
        email: 'nino@example.com',
        phone: '+995 555',
        status: 'ACTIVE',
        planName: null,
        plan: null,
        lastVisitAt: null,
        nextBillingAt: null,
        billingState: 'none',
        joinedAt: '2026-01-15T00:00:00.000Z',
        lifetimeValue: 0,
        totalVisits: 0,
        currentPlan: null,
        recentActivity: [
          { kind: 'milestone', title: 'Joined the gym', at: '2026-01-15T00:00:00.000Z' },
        ],
        subscriptions: [],
        bookings: [],
        payments: [],
        purchases: [],
        accessLog: [],
        notes: [],
        tasks: [],
      });
      // The attendance chart always frames a full 8 weeks.
      expect(result.attendance8w).toHaveLength(8);
    });

    it('scopes the lookup to MEMBER-role rows', async () => {
      const { service, findFirst } = setup({ findFirst: row() });

      await service.getMember('gm-1');

      expect(findFirst.mock.calls[0]?.[0]?.where).toMatchObject({ id: 'gm-1', role: Role.MEMBER });
    });

    it('throws 404 MEMBER_NOT_FOUND for an unknown / cross-tenant id', async () => {
      const { service } = setup({ findFirst: null });

      await expect(service.getMember('missing')).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('createMember', () => {
    it('sends a Georgian welcome with a tenant-bound password setup token', async () => {
      const { service, mailerSend, redisSet } = setup({
        userFindUnique: null,
        userCreate: { id: 'u-new' },
        findFirst: row(),
      });
      await service.createMember(createInput());
      expect(redisSet).toHaveBeenCalledWith(
        expect.stringMatching(/^password-reset:/),
        JSON.stringify({ userId: 'u-new', gymId: 'gym-1', email: createInput().email }),
        'EX',
        expect.any(Number),
      );
      expect(mailerSend).toHaveBeenCalledWith(
        expect.objectContaining({
          subject: 'მოგესალმებათ ჩვენი დარბაზი',
          from: expect.stringContaining('ჩვენი დარბაზი') as string,
          text: expect.stringContaining('/member/reset-password?token=') as string,
        }),
      );
    });

    it('creates a member without an email: a reserved address, no lookup, no welcome', async () => {
      const ctx = setup({ userCreate: { id: 'u-new' }, findFirst: row() });
      await ctx.service.createMember(createInput({ email: undefined, phone: '593100733' }));
      expect(ctx.userFindUnique).not.toHaveBeenCalled();
      const created = ctx.userCreate.mock.calls[0]![0] as { data: { email: string } };
      expect(created.data.email).toMatch(/@no-login\.fit\.local$/);
      expect(ctx.mailerSend).not.toHaveBeenCalled();
      expect(ctx.redisSet).not.toHaveBeenCalled();
    });

    it('refuses a reserved address typed in as an email', async () => {
      const ctx = setup({ findFirst: row() });
      await expect(
        ctx.service.createMember(createInput({ email: 'x@no-login.fit.local' })),
      ).rejects.toMatchObject({ response: { code: 'INVALID_EMAIL' } });
      expect(ctx.userCreate).not.toHaveBeenCalled();
    });

    it('preserves the created member when welcome delivery fails', async () => {
      const { service, mailerSend } = setup({ userFindUnique: null, findFirst: row() });
      mailerSend.mockRejectedValueOnce(new Error('Provider unavailable'));
      await expect(service.createMember(createInput())).resolves.toMatchObject({ id: 'gm-1' });
    });

    it('mints a new user + MEMBER membership when the email is unknown', async () => {
      const { service, userFindUnique, userCreate, gymMemberCreate } = setup({
        userFindUnique: null,
        userCreate: { id: 'u-new' },
        gymMemberCreate: { id: 'gm-new' },
        // The post-create re-read resolves the new member's detail.
        findFirst: row({ id: 'gm-new', userId: 'u-new' }),
      });

      const result = await service.createMember(
        createInput({
          name: 'New Person',
          email: 'new@example.com',
          phone: '555',
          status: 'INVITED',
        }),
      );

      // The gym's member realm only (accounts are per gym and per staff/member).
      expect(userFindUnique.mock.calls[0]?.[0]?.where).toEqual({
        email_realm: { email: 'new@example.com', realm: 'gym-1:member' },
      });
      expect(userCreate.mock.calls[0]?.[0]?.data).toMatchObject({
        name: 'New Person',
        email: 'new@example.com',
        phone: '555',
        realm: 'gym-1:member',
      });
      expect(gymMemberCreate.mock.calls[0]?.[0]?.data).toMatchObject({
        userId: 'u-new',
        role: Role.MEMBER,
        status: 'INVITED',
      });
      expect(result.id).toBe('gm-new');
      expect(result.subscriptions).toEqual([]);
    });

    it('creates a separate member account for an address that is staff of this gym', async () => {
      // The staff account lives in 'gym-1:staff': the member realm finds nothing.
      const { service, userCreate, userUpdate, gymMemberCreate } = setup({
        userFindUnique: null,
        userCreate: { id: 'u-member' },
        gymMemberCreate: { id: 'gm-member' },
        findFirst: row({ id: 'gm-member', userId: 'u-member' }),
      });

      await service.createMember(createInput({ email: 'coach@example.com' }));

      expect(userCreate.mock.calls[0]?.[0]?.data).toMatchObject({
        email: 'coach@example.com',
        realm: 'gym-1:member',
      });
      expect(userUpdate).not.toHaveBeenCalled();
      expect(gymMemberCreate.mock.calls[0]?.[0]?.data).toMatchObject({
        userId: 'u-member',
        role: Role.MEMBER,
      });
    });

    it('frees an address held only by a deleted member and creates a fresh account', async () => {
      const ctx = setup({
        userFindUnique: { id: 'u-old' },
        userCreate: { id: 'u-new' },
        findFirst: row({ id: 'gm-2', userId: 'u-new' }),
        gymMemberCreate: { id: 'gm-2' },
      });
      // No LIVE member holds it (a trashed one is filtered out by the query).
      ctx.findFirst.mockResolvedValueOnce(null);

      await ctx.service.createMember(createInput({ email: 'existing@example.com' }));

      expect(ctx.findFirst.mock.calls[0]?.[0]?.where).toEqual({
        userId: 'u-old',
        deletedAt: null,
      });
      const freed = ctx.userUpdate.mock.calls[0]![0] as unknown as {
        where: unknown;
        data: Record<string, unknown>;
      };
      expect(freed.where).toEqual({ id: 'u-old' });
      expect(freed.data).toMatchObject({ emailVerifiedAt: null, googleId: null, appleId: null });
      expect(freed.data.email).toMatch(/@no-login\.fit\.local$/);
      expect(ctx.refreshTokenDeleteMany).toHaveBeenCalledWith({ where: { userId: 'u-old' } });
      expect(ctx.pushTokenDeleteMany).toHaveBeenCalledWith({ where: { userId: 'u-old' } });
      expect(ctx.gymMemberCreate.mock.calls[0]?.[0]?.data).toMatchObject({ userId: 'u-new' });
    });

    it('throws 409 MEMBER_EXISTS when the person is already a member of this gym', async () => {
      const { service, gymMemberCreate } = setup({
        userFindUnique: { id: 'u-existing' },
        findFirst: row({ userId: 'u-existing' }),
      });

      await expect(service.createMember(createInput())).rejects.toMatchObject({
        response: {
          code: 'MEMBER_EXISTS',
          data: { memberId: 'gm-1', memberName: row().user.name },
        },
      });
      expect(gymMemberCreate).not.toHaveBeenCalled();
    });
  });

  describe('updateMember', () => {
    const emailInput = { name: 'Example Member', phone: null, email: ' New.Member@Example.com ' };
    function placeholderRow() {
      const member = row();
      member.user.email = 'imported-example@no-login.fit.local';
      return member;
    }

    it('sets and normalises the first email, audits it and makes it usable at once', async () => {
      const ctx = setup({ findFirst: placeholderRow() });
      await ctx.service.updateMember('gm-1', emailInput);
      expect(ctx.userFindUnique).toHaveBeenCalledWith({
        where: { email_realm: { email: 'new.member@example.com', realm: 'gym-1:member' } },
        select: { id: true },
      });
      expect(ctx.userUpdateMany).toHaveBeenCalledWith({
        where: { id: 'u-1', realm: 'gym-1:member', email: 'imported-example@no-login.fit.local' },
        data: { email: 'new.member@example.com', emailVerifiedAt: expect.any(Date) as Date },
      });
      /* eslint-disable @typescript-eslint/no-unsafe-assignment -- asymmetric matchers are typed any */
      expect(ctx.credentialUpsert).toHaveBeenCalledWith(
        expect.objectContaining({
          create: expect.objectContaining({
            passwordHash: null,
            emailVerifiedAt: expect.any(Date),
          }),
          update: { name: 'Example Member', phone: null, emailVerifiedAt: expect.any(Date) },
        }),
      );
      expect(ctx.auditCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            action: 'member.email_added',
            targetId: 'gm-1',
            gymId: 'gym-1',
          }),
        }),
      );
      /* eslint-enable @typescript-eslint/no-unsafe-assignment */
    });

    it('leaves the account alone when the submitted address is unchanged', async () => {
      const member = row();
      const ctx = setup({ findFirst: member });
      await ctx.service.updateMember('gm-1', { ...emailInput, email: member.user.email });
      expect(ctx.userUpdateMany).not.toHaveBeenCalled();
      expect(ctx.refreshTokenDeleteMany).not.toHaveBeenCalled();
      expect(ctx.auditCreate).not.toHaveBeenCalled();
      expect(ctx.credentialUpsert).toHaveBeenCalledWith(
        expect.objectContaining({ update: { name: 'Example Member', phone: null } }),
      );
    });

    it('changes a real email: signs the member out everywhere and audits both addresses', async () => {
      const member = row();
      const ctx = setup({ findFirst: member });
      await ctx.service.updateMember('gm-1', emailInput);
      expect(ctx.userUpdateMany).toHaveBeenCalledWith({
        where: { id: 'u-1', realm: 'gym-1:member', email: member.user.email },
        data: {
          email: 'new.member@example.com',
          emailVerifiedAt: expect.any(Date) as Date,
          googleId: null,
          appleId: null,
          tokenVersion: { increment: 1 },
        },
      });
      expect(ctx.refreshTokenDeleteMany).toHaveBeenCalledWith({ where: { userId: 'u-1' } });
      expect(ctx.pushTokenDeleteMany).toHaveBeenCalledWith({ where: { userId: 'u-1' } });
      expect(ctx.auditCreate.mock.calls[0]?.[0]).toMatchObject({
        data: {
          action: 'member.email_changed',
          metadata: { userId: 'u-1', from: member.user.email, to: 'new.member@example.com' },
        },
      });
    });

    it('removes the email but not the member or their password', async () => {
      const member = row();
      const ctx = setup({ findFirst: member });
      await ctx.service.updateMember('gm-1', { ...emailInput, email: '' });
      const freed = ctx.userUpdate.mock.calls[0]![0] as unknown as {
        where: unknown;
        data: Record<string, unknown>;
      };
      expect(freed.where).toEqual({ id: 'u-1' });
      expect(freed.data.email).toMatch(/@no-login\.fit\.local$/);
      expect(ctx.refreshTokenDeleteMany).toHaveBeenCalledWith({ where: { userId: 'u-1' } });
      expect(ctx.auditCreate.mock.calls[0]?.[0]).toMatchObject({
        data: { action: 'member.email_removed', metadata: { from: member.user.email, to: null } },
      });
      // The credential keeps its password and verification: phone sign-in still works.
      expect(ctx.credentialUpsert).toHaveBeenCalledWith(
        expect.objectContaining({ update: { name: 'Example Member', phone: null } }),
      );
    });

    it('does nothing when an already empty email is saved empty', async () => {
      const ctx = setup({ findFirst: placeholderRow() });
      await ctx.service.updateMember('gm-1', { ...emailInput, email: null });
      expect(ctx.userUpdate).not.toHaveBeenCalled();
      expect(ctx.auditCreate).not.toHaveBeenCalled();
    });

    it('names the live member who holds the address', async () => {
      const ctx = setup({ findFirst: row(), userFindUnique: { id: 'other-user' } });
      ctx.findFirst.mockResolvedValueOnce(row());
      ctx.findFirst.mockResolvedValueOnce(
        row({
          id: 'gm-other',
          userId: 'other-user',
          user: { name: 'Nino Beridze', email: 'new.member@example.com', phone: null },
        }),
      );
      await expect(ctx.service.updateMember('gm-1', emailInput)).rejects.toMatchObject({
        response: {
          code: 'EMAIL_IN_USE',
          data: { memberId: 'gm-other', memberName: 'Nino Beridze' },
        },
      });
      expect(ctx.userUpdateMany).not.toHaveBeenCalled();
      expect(ctx.userUpdate).not.toHaveBeenCalled();
      expect(ctx.auditCreate).not.toHaveBeenCalled();
    });

    it('takes the address off a deleted member who held it', async () => {
      const ctx = setup({ findFirst: row(), userFindUnique: { id: 'u-deleted' } });
      ctx.findFirst.mockResolvedValueOnce(row());
      ctx.findFirst.mockResolvedValueOnce(null);
      await ctx.service.updateMember('gm-1', emailInput);
      expect(ctx.userUpdate.mock.calls[0]?.[0]).toMatchObject({ where: { id: 'u-deleted' } });
      expect(ctx.userUpdateMany).toHaveBeenCalledTimes(1);
    });

    it('returns not found for another gym’s member before checking its email', async () => {
      const ctx = setup({ findFirst: null });
      await expect(ctx.service.updateMember('other-gym-member', emailInput)).rejects.toMatchObject({
        response: { code: 'MEMBER_NOT_FOUND' },
      });
      expect(ctx.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'other-gym-member', gymId: 'gym-1', role: Role.MEMBER, deletedAt: null },
        }),
      );
      expect(ctx.userFindUnique).not.toHaveBeenCalled();
    });

    it('rejects a concurrent change of the email', async () => {
      const ctx = setup({ findFirst: placeholderRow() });
      ctx.userUpdateMany.mockResolvedValueOnce({ count: 0 });
      await expect(ctx.service.updateMember('gm-1', emailInput)).rejects.toMatchObject({
        response: { code: 'EMAIL_CHANGED' },
      });
      expect(ctx.credentialUpsert).not.toHaveBeenCalled();
    });

    it('maps a concurrent unique constraint failure to the same conflict code', async () => {
      const ctx = setup({ findFirst: placeholderRow() });
      ctx.userUpdateMany.mockRejectedValueOnce(
        new Prisma.PrismaClientKnownRequestError('duplicate', {
          code: 'P2002',
          clientVersion: 'test',
        }),
      );
      await expect(ctx.service.updateMember('gm-1', emailInput)).rejects.toMatchObject({
        response: { code: 'EMAIL_IN_USE' },
      });
    });

    it.each(['invalid', 'another@no-login.fit.local'])(
      'rejects invalid or synthetic email %s',
      async (email) => {
        const ctx = setup({ findFirst: placeholderRow() });
        await expect(
          ctx.service.updateMember('gm-1', { ...emailInput, email }),
        ).rejects.toMatchObject({
          response: { code: 'INVALID_EMAIL' },
        });
        expect(ctx.userUpdateMany).not.toHaveBeenCalled();
      },
    );

    it('upserts only the gym credential and returns the detail', async () => {
      const { service, findFirst, userUpdate, credentialUpsert } = setup({
        findFirst: row(),
      });

      const result = await service.updateMember('gm-1', { name: 'Renamed', phone: '777' });

      expect(findFirst.mock.calls[0]?.[0]?.where).toMatchObject({ id: 'gm-1', role: Role.MEMBER });
      expect(userUpdate).not.toHaveBeenCalled();
      expect(credentialUpsert).toHaveBeenCalledWith({
        where: { userId_gymId: { userId: 'u-1', gymId: 'gym-1' } },
        create: {
          userId: 'u-1',
          gymId: 'gym-1',
          passwordHash: null,
          name: 'Renamed',
          phone: '777',
        },
        update: { name: 'Renamed', phone: '777' },
      });
      expect(result.id).toBe('gm-1');
    });

    it('clears the phone when passed null', async () => {
      const { service, credentialUpsert, userUpdate } = setup({ findFirst: row() });

      await service.updateMember('gm-1', { name: 'Nino', phone: null });

      expect(credentialUpsert).toHaveBeenCalledWith(
        expect.objectContaining({ update: { name: 'Nino', phone: null } }),
      );
      expect(userUpdate).not.toHaveBeenCalled();
    });

    it('throws 404 for an unknown / cross-tenant id', async () => {
      const { service, userUpdate } = setup({ findFirst: null });

      await expect(
        service.updateMember('missing', { name: 'X', phone: null }),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(userUpdate).not.toHaveBeenCalled();
    });
  });

  describe('deactivateMember / reactivateMember', () => {
    it('sets the status to SUSPENDED on deactivate', async () => {
      const { service, gymMemberUpdate } = setup({ findFirst: row() });

      await service.deactivateMember('gm-1');

      expect(gymMemberUpdate.mock.calls[0]?.[0]).toMatchObject({
        where: { id: 'gm-1' },
        data: { status: GymMemberStatus.SUSPENDED },
      });
    });

    it('sets the status to ACTIVE on reactivate', async () => {
      const { service, gymMemberUpdate } = setup({ findFirst: row() });

      await service.reactivateMember('gm-1');

      expect(gymMemberUpdate.mock.calls[0]?.[0]?.data).toMatchObject({
        status: GymMemberStatus.ACTIVE,
      });
    });

    it('throws 404 for an unknown / cross-tenant id without updating', async () => {
      const { service, gymMemberUpdate } = setup({ findFirst: null });

      await expect(service.deactivateMember('missing')).rejects.toBeInstanceOf(NotFoundException);
      expect(gymMemberUpdate).not.toHaveBeenCalled();
    });
  });

  describe('softDeleteMember / restoreMember (trash)', () => {
    it('stamps deletedAt when trashing a live member', async () => {
      const { service, findFirst, gymMemberUpdate } = setup({ findFirst: row() });

      await service.softDeleteMember('gm-1');

      // Guarded against LIVE members only (deletedAt: null in the require query).
      expect(findFirst.mock.calls[0]?.[0]?.where).toMatchObject({
        id: 'gm-1',
        role: Role.MEMBER,
        deletedAt: null,
      });
      const data = gymMemberUpdate.mock.calls[0]?.[0]?.data as { deletedAt: unknown };
      expect(data.deletedAt).toBeInstanceOf(Date);
    });

    it('throws 404 without trashing when the member is unknown / already trashed', async () => {
      const { service, gymMemberUpdate } = setup({ findFirst: null });

      await expect(service.softDeleteMember('missing')).rejects.toBeInstanceOf(NotFoundException);
      expect(gymMemberUpdate).not.toHaveBeenCalled();
    });

    it('clears deletedAt when restoring a trashed member', async () => {
      const { service, findFirst, gymMemberUpdate } = setup({
        findFirst: row({ deletedAt: new Date('2026-07-01T00:00:00.000Z') }),
      });

      await service.restoreMember('gm-1');

      // Restore only resolves a currently-TRASHED member (deletedAt is set).
      expect(findFirst.mock.calls[0]?.[0]?.where).toMatchObject({
        id: 'gm-1',
        role: Role.MEMBER,
        deletedAt: { not: null },
      });
      expect(gymMemberUpdate.mock.calls[0]?.[0]).toMatchObject({
        where: { id: 'gm-1' },
        data: { deletedAt: null },
      });
    });

    it('throws 404 without restoring when the member is not in trash', async () => {
      const { service, gymMemberUpdate } = setup({ findFirst: null });

      await expect(service.restoreMember('gm-1')).rejects.toBeInstanceOf(NotFoundException);
      expect(gymMemberUpdate).not.toHaveBeenCalled();
    });

    it('lists only soft-deleted members in the trash view', async () => {
      const { service, findMany } = setup({ findMany: [], count: 0 });

      await service.listMembers(query({ view: 'trash' }));

      expect(findMany.mock.calls[0]?.[0]?.where).toMatchObject({
        role: Role.MEMBER,
        deletedAt: { not: null },
      });
    });

    /**
     * The roster keeps its search box and Filter panel on screen in the trash
     * view, so they have to narrow it like they narrow any other view — a trash
     * that ignores them is a search box that does nothing. Only the `status`
     * segments are excluded, being the one axis the view itself replaces.
     */
    it('narrows the trash view by search and the plan filter', async () => {
      const { service, findMany } = setup({ findMany: [], count: 0 });

      await service.listMembers(query({ view: 'trash', search: 'nino', planId: 'plan-1' }));

      const where = findMany.mock.calls[0]?.[0]?.where;
      expect(where).toMatchObject({ deletedAt: { not: null } });
      expect(where?.user).toEqual({
        OR: [
          { name: { contains: 'nino', mode: 'insensitive' } },
          { email: { contains: 'nino', mode: 'insensitive' } },
        ],
      });
      expect(where?.AND).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            subscriptions: {
              some: { planId: 'plan-1', status: { in: ['TRIAL', 'ACTIVE', 'PAST_DUE', 'FROZEN'] } },
            },
          }),
        ]),
      );
    });

    it('excludes trashed members from the default (active) view', async () => {
      const { service, findMany } = setup({ findMany: [], count: 0 });

      await service.listMembers(query());

      expect(findMany.mock.calls[0]?.[0]?.where).toMatchObject({
        role: Role.MEMBER,
        deletedAt: null,
      });
    });
  });

  describe('createMember — starting password', () => {
    type Upsert = { create: { passwordHash: string | null; emailVerifiedAt?: Date } };
    const withIds = { phone: '593 10 07 33', personalId: '010 010-12345' };

    it('is the personal id when the member has a phone number, and lets them in', async () => {
      const ctx = setup({ findFirst: row(), personalIdPassword: true });
      await ctx.service.createMember(createInput(withIds));
      const { create } = ctx.credentialUpsert.mock.calls[0]![0] as Upsert;
      expect(create.passwordHash).toMatch(/^\$argon2id\$/);
      expect(await argon2.verify(create.passwordHash!, '01001012345')).toBe(true);
      expect(create.emailVerifiedAt).toBeInstanceOf(Date);
      // Looked up in this gym's member realm by the last 9 digits.
      expect(ctx.queryRaw.mock.calls[0]?.[0]).toMatchObject({
        values: ['gym-1:member', '593100733', 'gym-1:member', 'gym-1', '593100733'],
      });
    });

    it('stays empty in a gym that has not switched it on', async () => {
      const ctx = setup({ findFirst: row() });
      await ctx.service.createMember(createInput(withIds));
      expect((ctx.credentialUpsert.mock.calls[0]![0] as Upsert).create.passwordHash).toBeNull();
      expect(ctx.queryRaw).not.toHaveBeenCalled();
    });

    it.each([
      ['no phone', { personalId: '01001012345' }],
      ['no personal id', { phone: '593100733' }],
      ['a short id', { phone: '593100733', personalId: '123' }],
    ])('stays empty with %s', async (_what, ids) => {
      const ctx = setup({ findFirst: row(), personalIdPassword: true });
      await ctx.service.createMember(createInput(ids));
      const { create } = ctx.credentialUpsert.mock.calls[0]![0] as Upsert;
      expect(create.passwordHash).toBeNull();
      expect(create.emailVerifiedAt).toBeUndefined();
    });

    it('stays empty when another member already signs in with the same number and id', async () => {
      const ctx = setup({ findFirst: row(), personalIdPassword: true });
      ctx.queryRaw.mockResolvedValueOnce([{ id: 'u-twin' }]);
      ctx.credentialFindMany.mockResolvedValueOnce([
        { passwordHash: await argon2.hash('01001012345', { type: argon2.argon2id }) },
      ]);
      await ctx.service.createMember(createInput(withIds));
      expect((ctx.credentialUpsert.mock.calls[0]![0] as Upsert).create.passwordHash).toBeNull();
    });

    it('is still set for a family member sharing the number', async () => {
      const ctx = setup({ findFirst: row(), personalIdPassword: true });
      ctx.queryRaw.mockResolvedValueOnce([{ id: 'u-parent' }]);
      ctx.credentialFindMany.mockResolvedValueOnce([
        { passwordHash: await argon2.hash('01001099999', { type: argon2.argon2id }) },
      ]);
      await ctx.service.createMember(createInput(withIds));
      expect((ctx.credentialUpsert.mock.calls[0]![0] as Upsert).create.passwordHash).not.toBeNull();
    });
  });

  describe('updateMember — personal-id password', () => {
    type Write = {
      where: { passwordHash: string | null };
      data: { passwordHash: string; emailVerifiedAt?: Date };
    };
    const hash = (value: string) => argon2.hash(value, { type: argon2.argon2id });
    const member = (personalId: string | null) =>
      row({
        ...({ personalId } as object),
        user: { name: 'Nino', email: 'nino@example.com', phone: '593100733' },
      });
    const edit = (personalId: string | null) => ({ name: 'Nino', phone: '593100733', personalId });
    const passwordWrite = (ctx: ReturnType<typeof setup>) =>
      ctx.credentialUpdateMany.mock.calls
        .map((call) => call[0] as Write)
        .find((args) => args.data?.passwordHash !== undefined);

    it('follows a corrected personal id while the password is still the old one', async () => {
      const ctx = setup({ findFirst: member('1001012345'), personalIdPassword: true });
      const old = await hash('1001012345');
      ctx.credentialFindUnique.mockResolvedValueOnce({ passwordHash: old, phone: null });
      await ctx.service.updateMember('gm-1', edit('01001012345'));
      const write = passwordWrite(ctx)!;
      expect(write.where.passwordHash).toBe(old);
      expect(await argon2.verify(write.data.passwordHash, '01001012345')).toBe(true);
      expect(write.data.emailVerifiedAt).toBeUndefined();
    });

    it('gives a member without a password one once the id is on file', async () => {
      const ctx = setup({ findFirst: member('1'), personalIdPassword: true });
      ctx.credentialFindUnique.mockResolvedValueOnce({ passwordHash: null, phone: null });
      await ctx.service.updateMember('gm-1', edit('01001012345'));
      const write = passwordWrite(ctx)!;
      expect(write.where.passwordHash).toBeNull();
      expect(await argon2.verify(write.data.passwordHash, '01001012345')).toBe(true);
      expect(write.data.emailVerifiedAt).toBeInstanceOf(Date);
    });

    it('creates the credential when the member has none', async () => {
      const ctx = setup({ findFirst: member(null), personalIdPassword: true });
      ctx.credentialUpdateMany.mockResolvedValue({ count: 0 });
      await ctx.service.updateMember('gm-1', edit('01001012345'));
      expect(ctx.credentialCreate).toHaveBeenCalledWith({
        data: expect.objectContaining({ userId: 'u-1', gymId: 'gym-1' }) as unknown,
      });
    });

    it('never touches a password the member chose', async () => {
      const ctx = setup({ findFirst: member('1001012345'), personalIdPassword: true });
      ctx.credentialFindUnique.mockResolvedValueOnce({
        passwordHash: await hash('my-own-pass'),
        phone: null,
      });
      await ctx.service.updateMember('gm-1', edit('01001012345'));
      expect(passwordWrite(ctx)).toBeUndefined();
    });

    it('leaves the password alone when the id did not change', async () => {
      const ctx = setup({ findFirst: member('01001012345'), personalIdPassword: true });
      ctx.credentialFindUnique.mockResolvedValueOnce({
        passwordHash: await hash('01001012345'),
        phone: null,
      });
      await ctx.service.updateMember('gm-1', edit('01001012345'));
      expect(passwordWrite(ctx)).toBeUndefined();
    });

    it('does nothing in a gym that has not switched it on', async () => {
      const ctx = setup({ findFirst: member('1'), personalIdPassword: false });
      await ctx.service.updateMember('gm-1', edit('01001012345'));
      expect(ctx.credentialFindUnique).not.toHaveBeenCalled();
      expect(passwordWrite(ctx)).toBeUndefined();
    });
  });

  describe('resetPasswordToPersonalId', () => {
    const member = (personalId: string | null, phone: string | null = '593100733') =>
      row({
        ...({ personalId } as object),
        user: { name: 'Nino', email: 'nino@example.com', phone },
      });
    type Upsert = {
      create: { passwordHash: string };
      update: { passwordHash: string; emailVerifiedAt?: Date };
    };

    it('replaces any password with the personal id and signs the member out', async () => {
      const ctx = setup({ findFirst: member('010 010-12345'), personalIdPassword: true });
      ctx.credentialFindUnique.mockResolvedValueOnce({ phone: null, emailVerifiedAt: new Date() });
      await expect(ctx.service.resetPasswordToPersonalId('gm-1')).resolves.toEqual({ ok: true });
      const { update } = ctx.credentialUpsert.mock.calls[0]![0] as Upsert;
      expect(await argon2.verify(update.passwordHash, '01001012345')).toBe(true);
      expect(update.emailVerifiedAt).toBeUndefined();
      expect(ctx.userUpdate).toHaveBeenCalledWith({
        where: { id: 'u-1' },
        data: { tokenVersion: { increment: 1 } },
      });
      expect(ctx.refreshTokenDeleteMany).toHaveBeenCalledWith({ where: { userId: 'u-1' } });
      expect(ctx.auditCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            action: 'member.password_reset_to_personal_id',
          }) as unknown,
        }),
      );
    });

    it('is refused where the gym has not switched it on', async () => {
      const ctx = setup({ findFirst: member('01001012345') });
      await expect(ctx.service.resetPasswordToPersonalId('gm-1')).rejects.toMatchObject({
        response: { code: 'PERSONAL_ID_PASSWORD_OFF' },
      });
      expect(ctx.credentialUpsert).not.toHaveBeenCalled();
    });

    it.each([
      ['MEMBER_NO_PHONE', member('01001012345', null)],
      ['MEMBER_NO_PERSONAL_ID', member(null)],
      ['PERSONAL_ID_TOO_SHORT', member('123')],
      ['PERSONAL_ID_IS_PHONE', member('593100733')],
    ])('says %s when the member cannot sign in that way', async (code, record) => {
      const ctx = setup({ findFirst: record, personalIdPassword: true });
      await expect(ctx.service.resetPasswordToPersonalId('gm-1')).rejects.toMatchObject({
        response: { code },
      });
      expect(ctx.credentialUpsert).not.toHaveBeenCalled();
    });

    it('refuses when another member signs in with the same phone and id', async () => {
      const ctx = setup({ findFirst: member('01001012345'), personalIdPassword: true });
      ctx.queryRaw.mockResolvedValueOnce([{ id: 'u-1' }, { id: 'u-twin' }]);
      ctx.credentialFindMany.mockResolvedValueOnce([
        { passwordHash: await argon2.hash('01001012345', { type: argon2.argon2id }) },
      ]);
      await expect(ctx.service.resetPasswordToPersonalId('gm-1')).rejects.toMatchObject({
        response: { code: 'SAME_PHONE_AND_ID' },
      });
      // The member's own account is not a twin of itself.
      expect(ctx.credentialFindMany.mock.calls[0]?.[0]).toMatchObject({
        where: { userId: { in: ['u-twin'] } },
      });
    });
  });

  describe('createMember — gym credential', () => {
    it('creates a password-less credential for the new account', async () => {
      const ctx = setup({ findFirst: row() });
      await ctx.service.createMember(createInput());
      expect(ctx.credentialUpsert).toHaveBeenCalledWith({
        where: { userId_gymId: { userId: 'u-new', gymId: 'gym-1' } },
        create: {
          userId: 'u-new',
          gymId: 'gym-1',
          passwordHash: null,
          name: createInput().name,
          phone: null,
        },
        update: {},
      });
      expect(ctx.userUpdate).not.toHaveBeenCalled();
    });
  });

  // Settings → Membership: a toggle that is on means the field is asked for *and*
  // required. The console renders it required, but rendering is not enforcement —
  // a stale tab, the till, or a direct POST all land here.
  describe('createMember — intake policy', () => {
    it('rejects a create missing a field the gym switched on, before touching the db', async () => {
      const { service, userFindUnique, gymMemberCreate } = setup({
        intake: { phone: true, personalId: true },
      });

      await expect(service.createMember(createInput({ phone: undefined }))).rejects.toMatchObject({
        response: { code: 'MEMBER_INTAKE_REQUIRED', fields: ['phone', 'personalId'] },
      });
      expect(userFindUnique).not.toHaveBeenCalled();
      expect(gymMemberCreate).not.toHaveBeenCalled();
    });

    it('accepts the same create once every switched-on field is supplied', async () => {
      const { service, gymMemberCreate } = setup({
        intake: { phone: true, personalId: true },
        userFindUnique: null,
        findFirst: row(),
      });

      await service.createMember(createInput({ phone: '555', personalId: '01001000000' }));

      expect(gymMemberCreate).toHaveBeenCalled();
    });

    it('ignores a blank field the gym switched off', async () => {
      const { service, gymMemberCreate } = setup({
        intake: { personalId: false },
        userFindUnique: null,
        findFirst: row(),
      });

      await service.createMember(createInput({ personalId: undefined }));

      expect(gymMemberCreate).toHaveBeenCalled();
    });

    // One toggle, two columns: a next of kin with no number is not a next of kin.
    it('demands both halves of the emergency contact', async () => {
      const { service } = setup({ intake: { emergencyContact: true } });

      await expect(
        service.createMember(
          createInput({ emergencyContactName: 'Data', emergencyContactPhone: undefined }),
        ),
      ).rejects.toMatchObject({
        response: { code: 'MEMBER_INTAKE_REQUIRED', fields: ['emergencyContact'] },
      });
    });

    // Whitespace is not an answer — otherwise a space bar defeats the whole setting.
    it('treats a whitespace-only value as missing', async () => {
      const { service } = setup({ intake: { address: true } });

      await expect(service.createMember(createInput({ address: '   ' }))).rejects.toMatchObject({
        response: { code: 'MEMBER_INTAKE_REQUIRED', fields: ['address'] },
      });
    });

    // The console folds surname into `name` before sending, so there is nothing
    // separate left here to find missing — enforcing it would reject every create.
    it('never blocks a create over surname, which arrives folded into name', async () => {
      const { service, gymMemberCreate } = setup({
        intake: { surname: true },
        userFindUnique: null,
        findFirst: row(),
      });

      await service.createMember(createInput({ name: 'Nino Beridze' }));

      expect(gymMemberCreate).toHaveBeenCalled();
    });

    // The enrolment block is hidden outright at the till, so requiring either of
    // these would make a walk-in impossible to create.
    it('never demands membershipPlan or paymentMethod', async () => {
      const { service, gymMemberCreate } = setup({
        intake: { membershipPlan: true, paymentMethod: true },
        userFindUnique: null,
        findFirst: row(),
      });

      await service.createMember(createInput({ planId: undefined, paymentMethod: undefined }));

      expect(gymMemberCreate).toHaveBeenCalled();
    });

    // The newest toggle behaves like every other one: on means asked for AND
    // required, and the exhaustive map in `assertIntakeSatisfied` is what keeps
    // it from being rendered as mandatory and never checked.
    it('demands a start date once the gym switches the toggle on', async () => {
      const { service } = setup({ intake: { startDate: true } });

      await expect(
        service.createMember(createInput({ startDate: undefined })),
      ).rejects.toMatchObject({
        response: { code: 'MEMBER_INTAKE_REQUIRED', fields: ['startDate'] },
      });
    });
  });

  describe('member start date', () => {
    const created = () =>
      setup({
        userFindUnique: null,
        gymMemberCreate: { id: 'gm-new' },
        findFirst: row({ id: 'gm-new' }),
      });

    it('records the day on the membership at UTC midnight', async () => {
      const { service, gymMemberCreate } = created();

      await service.createMember(createInput({ startDate: '2026-07-10' }));

      const data = (gymMemberCreate.mock.calls[0]?.[0] as { data: Record<string, unknown> }).data;
      expect(data.startDate).toEqual(new Date('2026-07-10T00:00:00.000Z'));
    });

    it('writes no start date at all when the desk records none', async () => {
      const { service, gymMemberCreate } = created();

      await service.createMember(createInput());

      // Absent, not null: an omitted profile field leaves its column alone, which
      // is the same rule every other optional extra follows.
      const data = (gymMemberCreate.mock.calls[0]?.[0] as { data: Record<string, unknown> }).data;
      expect(data).not.toHaveProperty('startDate');
    });

    // Backdating an enrolment is a staff correction — the start-date window bounds
    // what a signed-out visitor may pick, and the desk is deliberately outside it.
    it('lets the desk record a date the join wizard could never pick', async () => {
      const { service, gymMemberCreate } = created();

      await service.createMember(createInput({ startDate: '2020-01-01' }));

      const data = (gymMemberCreate.mock.calls[0]?.[0] as { data: Record<string, unknown> }).data;
      expect(data.startDate).toEqual(new Date('2020-01-01T00:00:00.000Z'));
    });

    it('edits the recorded day, and clears it when the field is emptied', async () => {
      const { service, gymMemberUpdate } = setup({ findFirst: row() });

      await service.updateMember('gm-1', {
        name: 'Nino Beridze',
        phone: null,
        startDate: '2026-08-01',
      });
      await service.updateMember('gm-1', { name: 'Nino Beridze', phone: null, startDate: null });

      expect(gymMemberUpdate.mock.calls[0]?.[0]).toMatchObject({
        data: { startDate: new Date('2026-08-01T00:00:00.000Z') },
      });
      expect(gymMemberUpdate.mock.calls[1]?.[0]).toMatchObject({ data: { startDate: null } });
    });

    it('reads the recorded day back onto the detail as an ISO instant', async () => {
      const { service } = setup({
        findFirst: row({ startDate: new Date('2026-07-10T00:00:00.000Z') }),
      });

      await expect(service.getMember('gm-1')).resolves.toMatchObject({
        startDate: '2026-07-10T00:00:00.000Z',
      });
    });

    it('reads back null for a membership recorded before the gym asked for one', async () => {
      const { service } = setup({ findFirst: row() });

      await expect(service.getMember('gm-1')).resolves.toMatchObject({ startDate: null });
    });
  });

  describe('getMember — new detail sections', () => {
    it('maps profile extras, access log, purchases, notes and tasks from the joins', async () => {
      const { service } = setup({
        findMany: [row({ userId: 'u-1', role: 'TRAINER' })],
        findFirst: row({
          gender: 'FEMALE',
          address: '12 Rustaveli Ave',
          emergencyContactName: 'Data',
          emergencyContactPhone: '555',
          medicalNotes: 'None',
          dateOfBirth: new Date('1994-03-02T00:00:00.000Z'),
        }),
        checkIns: [{ id: 'ci-1', checkedInAt: new Date('2026-06-20T09:30:00.000Z') }],
        orders: [
          {
            id: 'o-1',
            createdAt: new Date('2026-06-19T10:00:00.000Z'),
            total: 1500,
            currency: 'GEL',
            locationId: 'loc-1',
            items: [{ label: 'Protein Bar', qty: 2 }],
            payment: { method: 'CASH' },
          },
        ],
        notes: [
          {
            id: 'n-1',
            authorId: 'u-1',
            authorName: 'Admin',
            body: 'Called back',
            createdAt: new Date('2026-06-18T00:00:00.000Z'),
          },
        ],
        tasks: [
          {
            id: 't-1',
            title: 'Follow up',
            dueDate: new Date('2026-07-01T00:00:00.000Z'),
            assignee: 'Front Desk',
            status: 'PENDING',
            createdAt: new Date('2026-06-17T00:00:00.000Z'),
          },
        ],
      });

      const result = await service.getMember('gm-1');

      expect(result).toMatchObject({
        gender: 'FEMALE',
        address: '12 Rustaveli Ave',
        emergencyContactName: 'Data',
        emergencyContactPhone: '555',
        medicalNotes: 'None',
        dateOfBirth: '1994-03-02T00:00:00.000Z',
        accessLog: [{ id: 'ci-1', at: '2026-06-20T09:30:00.000Z', location: null }],
        purchases: [
          {
            id: 'o-1',
            total: 1500,
            currency: 'GEL',
            method: 'CASH',
            location: 'loc-1',
            items: [{ label: 'Protein Bar', qty: 2 }],
          },
        ],
        notes: [{ id: 'n-1', author: 'Admin', authorRole: 'TRAINER', body: 'Called back' }],
        tasks: [{ id: 't-1', title: 'Follow up', assignee: 'Front Desk', status: 'PENDING' }],
      });
    });
  });

  describe('createMember — plan enrolment', () => {
    it('creates an ACTIVE subscription with a computed period when a plan + start date are given', async () => {
      const { service, subscriptionCreate } = setup({
        userFindUnique: null,
        userCreate: { id: 'u-new' },
        gymMemberCreate: { id: 'gm-new' },
        findFirst: row({ id: 'gm-new', userId: 'u-new' }),
        plan: {
          id: 'plan-1',
          priceAmount: 4500,
          currency: 'GEL',
          interval: 'MONTH',
          intervalCount: 1,
          status: 'ACTIVE',
        },
      });

      await service.createMember(createInput({ planId: 'plan-1', startDate: '2026-07-01' }));

      const data = subscriptionCreate.mock.calls[0]?.[0] as { data: Record<string, unknown> };
      expect(data.data).toMatchObject({
        planId: 'plan-1',
        memberId: 'gm-new',
        status: 'ACTIVE',
        priceAmount: 4500,
        currency: 'GEL',
        interval: 'MONTH',
        intervalCount: 1,
      });
      // Month plan → period end one month after the start.
      expect((data.data.currentPeriodEnd as Date).toISOString()).toBe('2026-08-01T00:00:00.000Z');
    });

    it('rejects an inactive plan with a 400 and does not create a subscription', async () => {
      const { service, subscriptionCreate } = setup({
        userFindUnique: null,
        gymMemberCreate: { id: 'gm-new' },
        findFirst: row({ id: 'gm-new' }),
        plan: {
          id: 'plan-x',
          priceAmount: 1,
          currency: 'GEL',
          interval: 'MONTH',
          intervalCount: 1,
          status: 'ARCHIVED',
        },
      });

      await expect(
        service.createMember(createInput({ planId: 'plan-x', startDate: '2026-07-01' })),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(subscriptionCreate).not.toHaveBeenCalled();
    });
  });

  describe('addNote / addTask / setTaskStatus', () => {
    it('adds a note (author falls back to "Staff" with no session user) and returns the detail', async () => {
      const { service, memberNoteCreate } = setup({ findFirst: row() });

      const result = await service.addNote('gm-1', { body: 'Called back' });

      expect(memberNoteCreate.mock.calls[0]?.[0]).toMatchObject({
        data: { memberId: 'gm-1', authorName: 'Staff', body: 'Called back' },
      });
      expect(result.id).toBe('gm-1');
    });

    it('adds a task with a coerced due date', async () => {
      const { service, memberTaskCreate } = setup({ findFirst: row() });

      await service.addTask('gm-1', {
        title: 'Follow up',
        dueDate: '2026-07-10',
        assignee: 'Sales',
      });

      const data = memberTaskCreate.mock.calls[0]?.[0] as { data: Record<string, unknown> };
      expect(data.data).toMatchObject({ memberId: 'gm-1', title: 'Follow up', assignee: 'Sales' });
      expect((data.data.dueDate as Date).toISOString()).toBe('2026-07-10T00:00:00.000Z');
    });

    it('toggles a task that belongs to the member', async () => {
      const { service, memberTaskUpdate } = setup({
        findFirst: row(),
        taskFindFirst: { id: 't-1' },
      });

      await service.setTaskStatus('gm-1', 't-1', { status: 'DONE' });

      expect(memberTaskUpdate.mock.calls[0]?.[0]).toMatchObject({
        where: { id: 't-1' },
        data: { status: 'DONE' },
      });
    });

    it('throws 404 when the task does not belong to the member', async () => {
      const { service, memberTaskUpdate } = setup({ findFirst: row(), taskFindFirst: null });

      await expect(
        service.setTaskStatus('gm-1', 'missing', { status: 'DONE' }),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(memberTaskUpdate).not.toHaveBeenCalled();
    });
  });

  describe('bulkExport', () => {
    it('returns a jobId handle for the async export', async () => {
      const { service } = setup();

      const result = await service.bulkExport({ ids: ['gm-1', 'gm-2'] });

      expect(result.jobId).toEqual(expect.any(String));
      expect(result.jobId.length).toBeGreaterThan(0);
    });
  });
});

describe('MembersService.sendMemberEmail', () => {
  afterEach(() => vi.clearAllMocks());

  const emailMember = () =>
    row({
      user: { name: 'Davit Kvaratskhelia', email: 'davit@example.com', phone: '+995 555 10 20 30' },
      subscriptions: [
        {
          id: 'sub-1',
          planId: 'plan-1',
          status: 'ACTIVE',
          priceAmount: 7500,
          currency: 'GEL',
          interval: 'MONTH',
          intervalCount: 1,
          currentPeriodStart: new Date('2026-07-05T00:00:00.000Z'),
          currentPeriodEnd: new Date('2026-08-05T00:00:00.000Z'),
          plan: { name: 'Standard' },
        },
      ],
      _count: { subscriptions: 1, checkIns: 42 },
    });

  it('uses the current gym name and phone in email merge fields', async () => {
    const member = emailMember();
    member.user.credentials = [{ name: 'Local Davit', phone: '777' }];
    const { service, mailerSend, findFirst } = setup({ findFirst: member });
    await service.sendMemberEmail('gm-1', {
      subject: '{{full_name}}',
      body: '{{phone}} / {{member_full_name}} / {{member_phone}}',
    });
    expect(mailerSend).toHaveBeenCalledWith(
      expect.objectContaining({
        to: member.user.email,
        subject: 'Local Davit',
        text: '777 / Local Davit / 777',
      }),
    );
    expect(findFirst.mock.calls[0]?.[0]).toMatchObject({
      select: {
        user: {
          select: {
            credentials: {
              where: { gymId: 'gym-1' },
              select: { name: true, phone: true },
              take: 1,
            },
          },
        },
      },
    });
  });

  it('sends a branded email to the member, interpolating merge fields for this member', async () => {
    const { service, mailerSend } = setup({ findFirst: emailMember() });

    const result = await service.sendMemberEmail('gm-1', {
      subject: 'Hi {{first_name}}',
      body: 'Your {{plan_name}} plan renews on {{expiry_date}}.',
    });

    expect(result).toEqual({ sent: true });
    expect(mailerSend).toHaveBeenCalledTimes(1);
    const message = mailerSend.mock.calls[0]?.[0] as {
      to: string;
      subject: string;
      text: string;
      html: string;
    };
    expect(message.to).toBe('davit@example.com');
    expect(message.subject).toBe('Hi Davit');
    expect(message.text).toBe('Your Standard plan renews on 2026-08-05.');
    expect(message.html).toContain('Standard');
  });

  // The drawer's template picker lists automation rule bodies beside marketing
  // templates, so these two automation-only tokens can reach this send path.
  // Both are *known* keys, so an unfilled one is not a visible `{{...}}` staff
  // would catch in the preview — it is a blank in the member's inbox.
  it('fills the check-in count and the loyalty balance an automation body may quote', async () => {
    const { service, mailerSend, loyaltyLedgerFindFirst } = setup({
      findFirst: emailMember(),
      pointsBalance: 275,
    });

    await service.sendMemberEmail('gm-1', {
      subject: 'Hi',
      body: '{{member_checkin_count}} visits, {{member_points_balance}} points.',
    });

    expect(loyaltyLedgerFindFirst.mock.calls[0]?.[0]).toMatchObject({
      where: { gymId: 'gym-1', memberId: 'gm-1' },
      orderBy: { createdAt: 'desc' },
    });
    const message = mailerSend.mock.calls[0]?.[0] as { text: string };
    expect(message.text).toBe('42 visits, 275 points.');
  });

  it('reads a member with no ledger row as a zero balance, not a blank', async () => {
    const { service, mailerSend } = setup({ findFirst: emailMember() });

    await service.sendMemberEmail('gm-1', {
      subject: 'Hi',
      body: 'You have {{member_points_balance}} points.',
    });

    const message = mailerSend.mock.calls[0]?.[0] as { text: string };
    expect(message.text).toBe('You have 0 points.');
  });

  it('404s an unknown / cross-tenant / trashed member and never sends', async () => {
    const { service, mailerSend } = setup({ findFirst: null });

    await expect(
      service.sendMemberEmail('missing', { subject: 'Hi', body: 'There' }),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(mailerSend).not.toHaveBeenCalled();
  });

  it('fails loud (no false success) when outbound mail is not configured', async () => {
    const { service, mailerSend } = setup({ findFirst: emailMember(), mailerConfigured: false });

    await expect(
      service.sendMemberEmail('gm-1', { subject: 'Hi', body: 'There' }),
    ).rejects.toMatchObject({ response: { code: 'EMAIL_NOT_CONFIGURED' } });
    expect(mailerSend).not.toHaveBeenCalled();
  });
});

describe('MembersService.sendMemberSms', () => {
  const member = (phone: string | null = '+995 555 10 20 30') => {
    const found = row({ user: { name: 'Davit', email: 'davit@example.com', phone } });
    found.user.credentials = [{ name: 'Local Davit', phone }];
    return found;
  };

  it("texts the number on file here, filled in for the member, and files it as staff's own", async () => {
    const { service, smsSend } = setup({ findFirst: member() });
    await expect(
      service.sendMemberSms('gm-1', { body: 'Hi {{member_full_name}}' }),
    ).resolves.toEqual({ sent: true });
    expect(smsSend).toHaveBeenCalledWith('gym-1', {
      to: '+995 555 10 20 30',
      content: 'Hi Local Davit',
      kind: 'informational',
      log: { userId: member().userId, kind: 'DIRECT' },
    });
  });

  it.each([
    [{ status: 'skipped', reason: 'not_configured' }, 503, 'SMS_NOT_CONFIGURED'],
    [{ status: 'skipped', reason: 'invalid_phone' }, 422, 'MEMBER_PHONE_INVALID'],
    [{ status: 'failed', reason: 'rejected' }, 422, 'SMS_SEND_FAILED'],
    // Not "failed": the text may have arrived, so staff must not simply resend.
    [{ status: 'failed', reason: 'unreachable' }, 503, 'SMS_UNCONFIRMED'],
  ] as const)('never reports %o as sent', async (result, status, code) => {
    const { service, smsSend } = setup({ findFirst: member() });
    smsSend.mockResolvedValue(result);
    await expect(service.sendMemberSms('gm-1', { body: 'Hi' })).rejects.toMatchObject({
      status,
      response: { code },
    });
  });

  it('404s an unknown member and sends nothing', async () => {
    const { service, smsSend } = setup({ findFirst: null });
    await expect(service.sendMemberSms('missing', { body: 'Hi' })).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(smsSend).not.toHaveBeenCalled();
  });
});

/** One live subscription, as the roster's join selects it. */
const liveSub = () => ({
  id: 's-1',
  planId: 'plan-1',
  status: 'ACTIVE',
  priceAmount: 4500,
  currency: 'GEL',
  interval: 'MONTH' as const,
  intervalCount: 1,
  currentPeriodStart: new Date('2026-06-01T00:00:00.000Z'),
  currentPeriodEnd: new Date('2026-07-01T00:00:00.000Z'),
  plan: { name: 'Premium' },
});

/** A subscription whose current period contains the real clock's now. */
const inForceSub = (status = 'ACTIVE') => ({
  ...liveSub(),
  status,
  currentPeriodStart: new Date(Date.now() - 10 * 24 * 60 * 60 * 1000),
  currentPeriodEnd: new Date(Date.now() + 20 * 24 * 60 * 60 * 1000),
});

describe('MembersService — member / frozen / guest / inactive', () => {
  it('reads a member with a membership in force as MEMBER', async () => {
    const { service } = setup({
      findMany: [row({ subscriptions: [inForceSub()], _count: { subscriptions: 1, checkIns: 0 } })],
      count: 1,
    });

    const result = await service.listMembers(query());

    expect(result.data[0]).toMatchObject({ kind: 'MEMBER', kindOverride: null });
  });

  it('reads an ACTIVE subscription whose period is over as INACTIVE, not MEMBER', async () => {
    // The status column was never moved to EXPIRED; the period end decides.
    const { service } = setup({
      findMany: [row({ subscriptions: [liveSub()], _count: { subscriptions: 1, checkIns: 0 } })],
      count: 1,
    });

    const result = await service.listMembers(query());

    expect(result.data[0]?.kind).toBe('INACTIVE');
  });

  it('reads a frozen membership with nothing in force as FROZEN', async () => {
    const { service } = setup({
      findMany: [
        row({
          subscriptions: [inForceSub('FROZEN')],
          _count: { subscriptions: 1, checkIns: 0 },
        }),
      ],
      count: 1,
    });

    const result = await service.listMembers(query());

    expect(result.data[0]?.kind).toBe('FROZEN');
  });

  it('counts the four segments with clauses that partition every account', async () => {
    const { service, count } = setup();

    await service.listMembers(query());

    const wheres = count.mock.calls.map((call: unknown[]) => (call[0] as { where: unknown }).where);
    // Frozen: not pinned, not suspended, a frozen membership, nothing in force.
    expect(wheres).toContainEqual(
      expect.objectContaining({
        kindOverride: null,
        status: { not: 'SUSPENDED' },
        subscriptions: { some: { status: 'FROZEN' } },
        NOT: expect.objectContaining({ status: 'ACTIVE' }) as unknown,
      }),
    );
    // Inactive excludes both the in-force and the frozen, so nobody is counted twice.
    expect(wheres).toContainEqual(
      expect.objectContaining({
        OR: expect.arrayContaining([
          expect.objectContaining({
            kindOverride: null,
            subscriptions: { some: {} },
            AND: [
              { NOT: expect.objectContaining({ status: 'ACTIVE' }) as unknown },
              { NOT: { subscriptions: { some: { status: 'FROZEN' } } } },
            ],
          }),
        ]) as unknown,
      }),
    );
  });

  it('reads someone who never subscribed as GUEST', async () => {
    // How a till walk-in lands on the roster: created with no subscription, so
    // nothing extra has to mark them a guest — the derivation already does.
    const { service } = setup({
      findMany: [row({ subscriptions: [], _count: { subscriptions: 0, checkIns: 0 } })],
      count: 1,
    });

    const result = await service.listMembers(query());

    expect(result.data[0]?.kind).toBe('GUEST');
  });

  it('reads a lapsed member as INACTIVE, not as a guest', async () => {
    const { service } = setup({
      findMany: [row({ subscriptions: [], _count: { subscriptions: 2, checkIns: 0 } })],
      count: 1,
    });

    const result = await service.listMembers(query());

    expect(result.data[0]?.kind).toBe('INACTIVE');
  });

  it('lets a staff override win over the subscription', async () => {
    const { service } = setup({
      findMany: [
        row({
          subscriptions: [],
          _count: { subscriptions: 0, checkIns: 0 },
          kindOverride: 'MEMBER',
        }),
      ],
      count: 1,
    });

    const result = await service.listMembers(query());

    expect(result.data[0]).toMatchObject({ kind: 'MEMBER', kindOverride: 'MEMBER' });
  });

  it('filters the roster by kind through the override + subscription clauses', async () => {
    const { service, findMany } = setup();

    await service.listMembers(query({ kind: 'GUEST' }));

    // The clause has to mirror `resolveMemberKind`, or a tab would show a count
    // its own list cannot reproduce: pinned to GUEST, or unpinned with no
    // subscriptions and not suspended.
    const where = findMany.mock.calls[0]![0].where as { AND?: Array<{ OR?: unknown }> };
    expect(where.AND?.[0]?.OR).toEqual([
      { kindOverride: 'GUEST' },
      expect.objectContaining({ kindOverride: null, subscriptions: { none: {} } }),
    ]);
  });
});

describe('MembersService — home branch', () => {
  it('stamps the gym default on a member created without a branch', async () => {
    const { service, gymMemberCreate, locationFindFirst } = setup({
      findFirst: row({ id: 'gm-new' }),
    });

    await service.createMember({
      name: 'Ana',
      email: 'ana@example.com',
      status: 'ACTIVE',
    } as never);

    expect(locationFindFirst.mock.calls[0]?.[0]).toMatchObject({ where: { isDefault: true } });
    expect(gymMemberCreate.mock.calls[0]?.[0]?.data).toMatchObject({ locationId: 'loc-default' });
  });

  it('stamps the branch the desk named, without consulting the default', async () => {
    const { service, gymMemberCreate, locationFindFirst } = setup({
      findFirst: row({ id: 'gm-new' }),
      location: { id: 'loc-2' },
    });

    await service.createMember({
      name: 'Ana',
      email: 'ana@example.com',
      status: 'ACTIVE',
      locationId: 'loc-2',
    } as never);

    expect(locationFindFirst.mock.calls[0]?.[0]).toMatchObject({ where: { id: 'loc-2' } });
    expect(gymMemberCreate.mock.calls[0]?.[0]?.data).toMatchObject({ locationId: 'loc-2' });
  });

  it('rejects a branch belonging to another gym', async () => {
    // The scoped client simply never matches it, so the lookup misses.
    const { service } = setup({ findFirst: row({ id: 'gm-new' }), location: null });

    await expect(
      service.createMember({
        name: 'Ana',
        email: 'ana@example.com',
        status: 'ACTIVE',
        locationId: 'loc-other-gym',
      } as never),
    ).rejects.toMatchObject({ response: { code: 'LOCATION_NOT_FOUND' } });
  });

  // A half-configured branch list must not be the reason a front desk cannot add
  // a member; the member is created unattributed instead.
  it('creates an unattributed member when the gym has no default branch', async () => {
    const { service, gymMemberCreate } = setup({
      findFirst: row({ id: 'gm-new' }),
      location: null,
    });

    await service.createMember({
      name: 'Ana',
      email: 'ana@example.com',
      status: 'ACTIVE',
    } as never);

    expect(gymMemberCreate.mock.calls[0]?.[0]?.data).toMatchObject({ locationId: null });
  });

  it('narrows the roster, its pager and its tab badges by the same branch', async () => {
    const { service, findMany, count, gymMemberGroupBy } = setup({});

    await service.listMembers({
      page: 1,
      limit: 20,
      sort: 'name',
      dir: 'asc',
      frozen: false,
      view: 'active',
      locationId: 'loc-1',
    } as never);

    expect(findMany.mock.calls[0]?.[0]?.where).toMatchObject({ locationId: 'loc-1' });
    expect(count.mock.calls[0]?.[0]?.where).toMatchObject({ locationId: 'loc-1' });
    // The tab badges count the same population the rows come from — a badge that
    // counts the whole gym above one branch's rows is the screen contradicting itself.
    const groupByArgs = gymMemberGroupBy.mock.calls[0]?.[0] as { where?: unknown } | undefined;
    expect(groupByArgs?.where).toMatchObject({ locationId: 'loc-1' });
  });

  it('leaves the roster gym-wide when no branch is selected', async () => {
    const { service, findMany } = setup({});

    await service.listMembers({
      page: 1,
      limit: 20,
      sort: 'name',
      dir: 'asc',
      frozen: false,
      view: 'active',
    } as never);

    expect(findMany.mock.calls[0]?.[0]?.where).not.toHaveProperty('locationId');
  });
});

describe('member photo projections', () => {
  it('includes the gym membership photo in both roster and detail', async () => {
    const photoUrl = 'https://images.example/gym-1/memberphotos/ana.jpg';
    const { service } = setup({ findMany: [row({ photoUrl })], findFirst: row({ photoUrl }) });
    expect((await service.listMembers(query())).data[0]?.photoUrl).toBe(photoUrl);
    expect((await service.getMember('gm-1')).photoUrl).toBe(photoUrl);
  });
});
