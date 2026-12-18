import { afterEach, describe, expect, it, vi } from 'vitest';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { ClassTemplateStatus, InstanceStatus } from '@fit/db';
import type {
  CreateClassTemplateData,
  ListAdminClassTemplatesQuery,
  UpdateClassTemplateData,
} from '@fit/types';
import { AdminClassTemplatesService } from './admin-class-templates.service';
import type { TenantPrismaService } from '../common/prisma/tenant-prisma.service';
import type { TenantContext } from '../common/tenant/tenant.context';

/** A class-template row as the service's projection selects it. */
interface ClassTemplateRecord {
  id: string;
  title: string;
  description: string;
  category: string;
  trainerId: string | null;
  locationId: string | null;
  room: string | null;
  capacity: number;
  durationMinutes: number;
  startTime: string;
  rrule: string;
  color: string;
  imageUrl: string | null;
  status: ClassTemplateStatus;
  validFrom: Date;
  validUntil: Date | null;
  createdAt: Date;
  updatedAt: Date;
  trainer: { name: string } | null;
  location: { name: string } | null;
}

interface FindManyArgs {
  where?: { status?: unknown; OR?: unknown; locationId?: unknown };
  orderBy?: unknown;
  skip?: number;
  take?: number;
}
interface WhereArgs {
  where?: { id?: unknown; locationId?: unknown };
  data?: Record<string, unknown>;
}

const row = (over?: Partial<ClassTemplateRecord>): ClassTemplateRecord => ({
  id: 'ct-1',
  title: 'Morning HIIT',
  description: 'High-intensity interval training.',
  category: 'Cardio',
  trainerId: 'tr-1',
  locationId: 'loc-1',
  room: 'Studio A',
  capacity: 20,
  durationMinutes: 45,
  startTime: '09:00',
  rrule: 'FREQ=WEEKLY;BYDAY=MO,WE,FR',
  color: '#2563eb',
  imageUrl: null,
  status: ClassTemplateStatus.ACTIVE,
  validFrom: new Date('2026-06-01T00:00:00.000Z'),
  validUntil: new Date('2026-12-31T00:00:00.000Z'),
  createdAt: new Date('2026-03-01T00:00:00.000Z'),
  updatedAt: new Date('2026-03-02T00:00:00.000Z'),
  trainer: { name: 'Jane Coach' },
  location: { name: 'Downtown' },
  ...over,
});

/** A future class-instance row as the regeneration query selects it. */
interface InstanceRecord {
  id: string;
  startsAt: Date;
  endsAt: Date;
  status: InstanceStatus;
  bookedCount: number;
  detachedAt: Date | null;
}

function setup(overrides?: {
  findMany?: ClassTemplateRecord[];
  count?: number;
  findFirst?: ClassTemplateRecord | null;
  trainer?: { id: string } | null;
  location?: { id: string } | null;
  instances?: InstanceRecord[];
}) {
  const findMany = vi.fn<(args: FindManyArgs) => Promise<ClassTemplateRecord[]>>(() =>
    Promise.resolve(overrides?.findMany ?? []),
  );
  const count = vi.fn<(args: WhereArgs) => Promise<number>>(() =>
    Promise.resolve(overrides?.count ?? 0),
  );
  const findFirst = vi.fn<(args: WhereArgs) => Promise<ClassTemplateRecord | null>>(() =>
    Promise.resolve(overrides?.findFirst ?? null),
  );
  const create = vi.fn<(args: WhereArgs) => Promise<ClassTemplateRecord>>(() =>
    Promise.resolve(row()),
  );
  const update = vi.fn<(args: WhereArgs) => Promise<ClassTemplateRecord>>(() =>
    Promise.resolve(row()),
  );
  const trainerFindFirst = vi.fn(() =>
    Promise.resolve(overrides?.trainer === undefined ? { id: 'tr-1' } : overrides.trainer),
  );
  const locationFindFirst = vi.fn(() =>
    Promise.resolve(overrides?.location === undefined ? { id: 'loc-1' } : overrides.location),
  );

  const instanceFindMany = vi.fn<(args: WhereArgs) => Promise<InstanceRecord[]>>(() =>
    Promise.resolve(overrides?.instances ?? []),
  );
  const instanceCreateMany = vi.fn<(args: { data: unknown[] }) => Promise<{ count: number }>>(
    (args) => Promise.resolve({ count: args.data.length }),
  );
  const instanceUpdateMany = vi.fn<(args: WhereArgs) => Promise<{ count: number }>>(() =>
    Promise.resolve({ count: 0 }),
  );
  const instanceUpdate = vi.fn<(args: WhereArgs) => Promise<unknown>>(() => Promise.resolve({}));
  const instanceDeleteMany = vi.fn<(args: WhereArgs) => Promise<{ count: number }>>(() =>
    Promise.resolve({ count: 0 }),
  );

  const client: Record<string, unknown> = {
    classTemplate: { findMany, count, findFirst, create, update },
    classInstance: {
      findMany: instanceFindMany,
      createMany: instanceCreateMany,
      updateMany: instanceUpdateMany,
      update: instanceUpdate,
      deleteMany: instanceDeleteMany,
    },
    trainer: { findFirst: trainerFindFirst },
    // A free trainer; clashes are proven in `trainer-clash.int-spec.ts`.
    ptSession: { findMany: vi.fn(() => Promise.resolve([])) },
    location: { findFirst: locationFindFirst },
    // The gym's zone is what a `startTime` wall clock resolves against. Pinned to
    // UTC so the instants these tests assert on are the clock times they name.
    gym: {
      findUnique: vi.fn(() => Promise.resolve({ settings: { locale: { timezone: 'UTC' } } })),
    },
  };

  const prisma = { client } as unknown as TenantPrismaService;
  const tenant = { gymId: 'gym-1' } as unknown as TenantContext;

  return {
    service: new AdminClassTemplatesService(prisma, tenant),
    findMany,
    count,
    findFirst,
    create,
    update,
    trainerFindFirst,
    locationFindFirst,
    instanceFindMany,
    instanceCreateMany,
    instanceUpdateMany,
    instanceUpdate,
    instanceDeleteMany,
  };
}

function query(overrides?: Partial<ListAdminClassTemplatesQuery>): ListAdminClassTemplatesQuery {
  return { page: 1, limit: 20, sort: 'title', dir: 'asc', ...overrides };
}

const createInput = (over?: Partial<CreateClassTemplateData>): CreateClassTemplateData => ({
  title: 'Morning HIIT',
  description: 'High-intensity interval training.',
  category: 'Cardio',
  trainerId: null,
  locationId: 'loc-1',
  room: null,
  capacity: 20,
  durationMinutes: 45,
  startTime: '09:00',
  rrule: 'FREQ=WEEKLY;BYDAY=MO,WE,FR',
  color: '#2563eb',
  imageUrl: null,
  status: 'ACTIVE',
  pricingRule: 'FREE',
  priceMinor: null,
  includedPlanIds: [],
  minAttendance: null,
  pt30Minor: null,
  pt45Minor: null,
  pt60Minor: null,
  validFrom: '2026-06-01',
  validUntil: '2026-12-31',
  ...over,
});

const updateInput = (over?: Partial<UpdateClassTemplateData>): UpdateClassTemplateData => ({
  title: 'Evening HIIT',
  description: 'Updated copy.',
  category: 'Strength',
  trainerId: null,
  locationId: 'loc-1',
  room: 'Studio B',
  capacity: 30,
  durationMinutes: 60,
  startTime: '09:00',
  rrule: 'FREQ=WEEKLY;INTERVAL=2;BYDAY=TU',
  color: '#16a34a',
  imageUrl: null,
  pricingRule: 'FREE',
  priceMinor: null,
  includedPlanIds: [],
  minAttendance: null,
  pt30Minor: null,
  pt45Minor: null,
  pt60Minor: null,
  validFrom: '2026-07-01',
  validUntil: null,
  ...over,
});

describe('AdminClassTemplatesService', () => {
  afterEach(() => {
    vi.clearAllMocks();
    vi.useRealTimers();
  });

  describe('listClassTemplates', () => {
    it('projects rows to denormalised rows with a human recurrence + relation names', async () => {
      const { service } = setup({ findMany: [row()], count: 1 });

      const result = await service.listClassTemplates(query());

      expect(result).toEqual({
        data: [
          {
            id: 'ct-1',
            title: 'Morning HIIT',
            category: 'Cardio',
            capacity: 20,
            durationMinutes: 45,
            startTime: '09:00',
            recurrence: 'Every week on Mon, Wed, Fri',
            color: '#2563eb',
            trainerName: 'Jane Coach',
            locationName: 'Downtown',
            status: 'ACTIVE',
            validFrom: '2026-06-01',
            validUntil: '2026-12-31',
            createdAt: '2026-03-01T00:00:00.000Z',
          },
        ],
        total: 1,
        page: 1,
        limit: 20,
      });
    });

    it('reports null relation names + validUntil for a bare template', async () => {
      const { service } = setup({
        findMany: [row({ trainer: null, location: null, validUntil: null })],
        count: 1,
      });

      const result = await service.listClassTemplates(query());

      expect(result.data[0]).toMatchObject({
        trainerName: null,
        locationName: null,
        validUntil: null,
      });
    });

    it('paginates server-side with skip/take derived from page + limit', async () => {
      const { service, findMany } = setup();

      await service.listClassTemplates(query({ page: 3, limit: 25 }));

      expect(findMany.mock.calls[0]?.[0]).toMatchObject({ skip: 50, take: 25 });
    });

    it('builds a case-insensitive title/category search', async () => {
      const { service, findMany } = setup();

      await service.listClassTemplates(query({ search: 'hiit' }));

      expect(findMany.mock.calls[0]?.[0]?.where?.OR).toEqual([
        { title: { contains: 'hiit', mode: 'insensitive' } },
        { category: { contains: 'hiit', mode: 'insensitive' } },
      ]);
    });

    // Branches are separate operating units, so a manager standing at one site
    // sees only the classes that run there. The template's own `locationId` is
    // the filter — it is required on create, so it is where the class belongs.
    it('narrows the roster to one branch by the template’s own locationId', async () => {
      const { service, findMany, count } = setup();

      await service.listClassTemplates(query({ locationId: 'loc-2' }));

      expect(findMany.mock.calls[0]?.[0]?.where?.locationId).toBe('loc-2');
      // The pager's total has to span the same branch, or the count disagrees
      // with the rows it is counting.
      expect(count.mock.calls[0]?.[0]?.where?.locationId).toBe('loc-2');
    });

    it('leaves the roster gym-wide when no branch is selected', async () => {
      const { service, findMany } = setup();

      await service.listClassTemplates(query());

      expect(findMany.mock.calls[0]?.[0]?.where).not.toHaveProperty('locationId');
    });

    it('maps the sort column + direction to a Prisma orderBy', async () => {
      const { service, findMany } = setup();

      await service.listClassTemplates(query({ sort: 'title', dir: 'desc' }));
      expect(findMany.mock.calls[0]?.[0]?.orderBy).toEqual({ title: 'desc' });

      await service.listClassTemplates(query({ sort: 'capacity', dir: 'asc' }));
      expect(findMany.mock.calls[1]?.[0]?.orderBy).toEqual({ capacity: 'asc' });

      await service.listClassTemplates(query({ sort: 'validFrom', dir: 'asc' }));
      expect(findMany.mock.calls[2]?.[0]?.orderBy).toEqual({ validFrom: 'asc' });

      await service.listClassTemplates(query({ sort: 'createdAt', dir: 'desc' }));
      expect(findMany.mock.calls[3]?.[0]?.orderBy).toEqual({ createdAt: 'desc' });
    });
  });

  describe('getClassTemplate', () => {
    it('returns the full detail projection with the raw rrule + relation ids', async () => {
      const { service } = setup({ findFirst: row() });

      const result = await service.getClassTemplate('ct-1');

      expect(result).toMatchObject({
        id: 'ct-1',
        title: 'Morning HIIT',
        recurrence: 'Every week on Mon, Wed, Fri',
        rrule: 'FREQ=WEEKLY;BYDAY=MO,WE,FR',
        trainerId: 'tr-1',
        locationId: 'loc-1',
        room: 'Studio A',
        description: 'High-intensity interval training.',
        validFrom: '2026-06-01',
        validUntil: '2026-12-31',
        updatedAt: '2026-03-02T00:00:00.000Z',
      });
    });

    it('throws 404 CLASS_TEMPLATE_NOT_FOUND for an unknown / cross-tenant id', async () => {
      const { service } = setup({ findFirst: null });

      await expect(service.getClassTemplate('missing')).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('createClassTemplate', () => {
    it('stamps the tenant gymId and persists the profile fields as dates', async () => {
      const { service, create } = setup();

      await service.createClassTemplate(createInput({ status: 'PAUSED' }));

      expect(create.mock.calls[0]?.[0]?.data).toMatchObject({
        gymId: 'gym-1',
        title: 'Morning HIIT',
        capacity: 20,
        durationMinutes: 45,
        startTime: '09:00',
        rrule: 'FREQ=WEEKLY;BYDAY=MO,WE,FR',
        color: '#2563eb',
        status: 'PAUSED',
        room: null,
      });
      const data = create.mock.calls[0]?.[0]?.data ?? {};
      expect((data.validFrom as Date).toISOString()).toBe('2026-06-01T00:00:00.000Z');
      expect((data.validUntil as Date).toISOString()).toBe('2026-12-31T00:00:00.000Z');
    });

    it('stores a null validUntil for an open-ended template', async () => {
      const { service, create } = setup();

      await service.createClassTemplate(createInput({ validUntil: null }));

      expect(create.mock.calls[0]?.[0]?.data?.validUntil).toBeNull();
    });

    it('persists the cover imageUrl and returns it on the detail', async () => {
      const { service, create } = setup();

      const detail = await service.createClassTemplate(
        createInput({ imageUrl: 'https://pub.example.com/gym-1/classes/cover.jpg' }),
      );

      expect(create.mock.calls[0]?.[0]?.data).toMatchObject({
        imageUrl: 'https://pub.example.com/gym-1/classes/cover.jpg',
      });
      // The mocked row carries imageUrl: null — the detail must pass it through.
      expect(detail.imageUrl).toBeNull();
    });

    it("materialises today's occurrence even when its start time has already passed", async () => {
      // Monday 10:00 UTC — an hour past the template's 09:00 start. The class was
      // created *for today*, so today's occurrence must still appear on the
      // calendar (as an already-started/ended class), not silently never exist.
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-06-08T10:00:00.000Z'));

      const { service, instanceCreateMany } = setup();

      await service.createClassTemplate(createInput());

      const created = instanceCreateMany.mock.calls[0]?.[0]?.data as Array<{ startsAt: Date }>;
      expect(created[0]?.startsAt.toISOString()).toBe('2026-06-08T09:00:00.000Z');
    });

    it('validates a provided trainerId against the gym (400 when missing)', async () => {
      const { service, create } = setup({ trainer: null });

      await expect(
        service.createClassTemplate(createInput({ trainerId: 'cross-tenant' })),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(create).not.toHaveBeenCalled();
    });

    it('validates a provided locationId against the gym (400 when missing)', async () => {
      const { service, create } = setup({ location: null });

      await expect(
        service.createClassTemplate(createInput({ locationId: 'cross-tenant' })),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(create).not.toHaveBeenCalled();
    });
  });

  describe("the cover image must be one of this gym's uploads", () => {
    const foreign = 'https://pub.example.com/gym-2/classes/cover.jpg';

    it("refuses to create a class on another gym's cover, writing nothing", async () => {
      const { service, create } = setup();
      await expect(
        service.createClassTemplate(createInput({ imageUrl: foreign })),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(create).not.toHaveBeenCalled();
    });

    it("refuses to point a class at another gym's cover, writing nothing", async () => {
      const { service, update } = setup({ findFirst: row() });
      await expect(
        service.updateClassTemplate('ct-1', updateInput({ imageUrl: foreign })),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(update).not.toHaveBeenCalled();
    });

    it('lets an edit through that keeps the stored cover, even an older one', async () => {
      const legacy = 'https://old-cdn.example/cover.jpg';
      const { service, update } = setup({ findFirst: { ...row(), imageUrl: legacy } });
      await service.updateClassTemplate('ct-1', updateInput({ imageUrl: legacy }));
      expect(update).toHaveBeenCalled();
    });
  });

  describe('updateClassTemplate', () => {
    it('updates the profile fields (not status) and returns the detail', async () => {
      const { service, findFirst, update } = setup({ findFirst: row() });

      await service.updateClassTemplate('ct-1', updateInput());

      expect(findFirst.mock.calls[0]?.[0]?.where).toMatchObject({ id: 'ct-1' });
      const data = update.mock.calls[0]?.[0]?.data ?? {};
      expect(data).toMatchObject({
        title: 'Evening HIIT',
        capacity: 30,
        durationMinutes: 60,
        startTime: '09:00',
        rrule: 'FREQ=WEEKLY;INTERVAL=2;BYDAY=TU',
        color: '#16a34a',
        room: 'Studio B',
        validUntil: null,
      });
      expect(data).not.toHaveProperty('status');
    });

    it('persists an edited cover imageUrl', async () => {
      const { service, update } = setup({ findFirst: row() });

      await service.updateClassTemplate(
        'ct-1',
        updateInput({ imageUrl: 'https://pub.example.com/gym-1/classes/new-cover.jpg' }),
      );

      expect(update.mock.calls[0]?.[0]?.data).toMatchObject({
        imageUrl: 'https://pub.example.com/gym-1/classes/new-cover.jpg',
      });
    });

    it('throws 404 for an unknown / cross-tenant id', async () => {
      const { service, update } = setup({ findFirst: null });

      await expect(service.updateClassTemplate('missing', updateInput())).rejects.toBeInstanceOf(
        NotFoundException,
      );
      expect(update).not.toHaveBeenCalled();
    });
  });

  describe('updateClassTemplate — instance regeneration (T5.8)', () => {
    /** Fix "now" to a Monday so the reconciled occurrence set is deterministic. */
    const now = new Date('2026-06-08T00:00:00.000Z');
    const at = (iso: string): Date => new Date(`${iso}T00:00:00.000Z`);

    function regenInput() {
      // Weekly-Monday rule, 60-minute occurrences, open-ended from Jun 1.
      // Midnight so the desired occurrences land on the same instants as the
      // fixtures below: this test is about realign/delete/detach/create, not
      // about where on the clock the class sits.
      return updateInput({
        rrule: 'FREQ=WEEKLY;BYDAY=MO',
        durationMinutes: 60,
        startTime: '00:00',
        validFrom: '2026-06-01',
        validUntil: null,
      });
    }

    it('reconciles future occurrences: realigns, deletes, detaches, and creates', async () => {
      vi.useFakeTimers();
      vi.setSystemTime(now);

      const monday = {
        id: 'mon',
        startsAt: at('2026-06-08'),
        endsAt: new Date('2026-06-08T00:45:00.000Z'), // old 45-min duration
        status: InstanceStatus.SCHEDULED,
        bookedCount: 0,
        detachedAt: null,
      };
      const wednesday = {
        id: 'wed',
        startsAt: at('2026-06-10'),
        endsAt: new Date('2026-06-10T00:45:00.000Z'),
        status: InstanceStatus.SCHEDULED,
        bookedCount: 0,
        detachedAt: null,
      };
      const friday = {
        id: 'fri',
        startsAt: at('2026-06-12'),
        endsAt: new Date('2026-06-12T00:45:00.000Z'),
        status: InstanceStatus.SCHEDULED,
        bookedCount: 2,
        detachedAt: null,
      };

      const {
        service,
        instanceFindMany,
        instanceUpdate,
        instanceUpdateMany,
        instanceDeleteMany,
        instanceCreateMany,
      } = setup({ findFirst: row(), instances: [monday, wednesday, friday] });

      await service.updateClassTemplate('ct-1', regenInput());

      // Future instances are loaded for this template, scoped to the horizon window.
      expect(instanceFindMany.mock.calls[0]?.[0]?.where).toMatchObject({ templateId: 'ct-1' });

      // Wednesday is off the new MO rule and unbooked → deleted.
      expect(instanceDeleteMany).toHaveBeenCalledWith({ where: { id: { in: ['wed'] } } });

      // Friday is off the rule but booked → detached (preserved), stamped with now.
      expect(instanceUpdateMany).toHaveBeenCalledWith({
        where: { id: { in: ['fri'] } },
        data: { detachedAt: now },
      });

      // The surviving Monday keeps its slot; endsAt realigns to the new 60 min.
      expect(instanceUpdate).toHaveBeenCalledWith({
        where: { id: 'mon' },
        data: { endsAt: new Date('2026-06-08T01:00:00.000Z') },
      });

      // The remaining Mondays in the window are created as SCHEDULED rows.
      const created = instanceCreateMany.mock.calls[0]?.[0]?.data as Array<Record<string, unknown>>;
      expect(created.map((r) => (r.startsAt as Date).toISOString())).toEqual([
        at('2026-06-15').toISOString(),
        at('2026-06-22').toISOString(),
        at('2026-06-29').toISOString(),
      ]);
      expect(created[0]).toMatchObject({
        gymId: 'gym-1',
        templateId: 'ct-1',
        status: InstanceStatus.SCHEDULED,
        endsAt: new Date('2026-06-15T01:00:00.000Z'),
      });
    });

    it('only creates when no occurrences are materialised yet (no delete/detach/realign)', async () => {
      vi.useFakeTimers();
      vi.setSystemTime(now);

      const {
        service,
        instanceUpdate,
        instanceUpdateMany,
        instanceDeleteMany,
        instanceCreateMany,
      } = setup({ findFirst: row(), instances: [] });

      await service.updateClassTemplate('ct-1', regenInput());

      expect(instanceDeleteMany).not.toHaveBeenCalled();
      expect(instanceUpdateMany).not.toHaveBeenCalled();
      expect(instanceUpdate).not.toHaveBeenCalled();
      // 4 Mondays in [Jun 8, Jul 6).
      const created = instanceCreateMany.mock.calls[0]?.[0]?.data as unknown[];
      expect(created).toHaveLength(4);
    });

    it('skips regeneration entirely for a PAUSED template (it materialises nothing)', async () => {
      vi.useFakeTimers();
      vi.setSystemTime(now);

      const { service, instanceFindMany, instanceCreateMany, instanceDeleteMany, update } = setup({
        findFirst: row({ status: ClassTemplateStatus.PAUSED }),
      });

      await service.updateClassTemplate('ct-1', regenInput());

      // The profile is still updated, but no instance reconciliation runs.
      expect(update).toHaveBeenCalledTimes(1);
      expect(instanceFindMany).not.toHaveBeenCalled();
      expect(instanceCreateMany).not.toHaveBeenCalled();
      expect(instanceDeleteMany).not.toHaveBeenCalled();
    });

    it("stamps the template's branch on every occurrence it creates", async () => {
      vi.useFakeTimers();
      vi.setSystemTime(now);

      const { service, instanceCreateMany } = setup({ findFirst: row(), instances: [] });

      await service.updateClassTemplate('ct-1', { ...regenInput(), locationId: 'loc-vake' });

      const created = instanceCreateMany.mock.calls[0]?.[0]?.data as Array<Record<string, unknown>>;
      expect(created).toHaveLength(4);
      // On the row, not only reachable through the template: the read side's
      // `OR template.locationId` is for historical rows, not for new ones.
      expect(created.every((r) => r.locationId === 'loc-vake')).toBe(true);
    });

    it('moves kept future occurrences with a template that changed branch', async () => {
      vi.useFakeTimers();
      vi.setSystemTime(now);

      const instance = (id: string, iso: string, extra: Record<string, unknown>) =>
        ({
          id,
          startsAt: at(iso),
          endsAt: new Date(`${iso}T01:00:00.000Z`),
          status: InstanceStatus.SCHEDULED,
          bookedCount: 0,
          detachedAt: null,
          ...extra,
        }) as InstanceRecord;

      const { service, instanceUpdateMany } = setup({
        findFirst: row(),
        instances: [
          instance('stamped', '2026-06-08', { locationId: 'loc-old' }),
          instance('legacy', '2026-06-15', { locationId: null }),
          instance('already', '2026-06-22', { locationId: 'loc-vake' }),
          // Detached earlier: it left the rule, and its seat was booked at the old branch.
          instance('detached', '2026-06-29', {
            locationId: 'loc-old',
            detachedAt: new Date('2026-06-01T00:00:00.000Z'),
          }),
        ],
      });

      await service.updateClassTemplate('ct-1', { ...regenInput(), locationId: 'loc-vake' });

      // Otherwise a stamped row would sit at the old branch on its own column and
      // at the new one through the template — shown at both.
      expect(instanceUpdateMany).toHaveBeenCalledWith({
        where: { id: { in: ['stamped', 'legacy'] } },
        data: { locationId: 'loc-vake' },
      });
    });

    it('stamps a newly created template’s branch on its first occurrences', async () => {
      vi.useFakeTimers();
      vi.setSystemTime(now);

      const { service, instanceCreateMany } = setup();

      await service.createClassTemplate(createInput());

      const created = instanceCreateMany.mock.calls[0]?.[0]?.data as Array<Record<string, unknown>>;
      expect(created.length).toBeGreaterThan(0);
      // `create` resolves `row()`, whose branch is `loc-1`.
      expect(created.every((r) => r.locationId === 'loc-1')).toBe(true);
    });
  });

  describe('pauseClassTemplate / resumeClassTemplate', () => {
    it('sets the status to PAUSED on pause', async () => {
      const { service, update } = setup({ findFirst: row() });

      await service.pauseClassTemplate('ct-1');

      expect(update.mock.calls[0]?.[0]).toMatchObject({
        where: { id: 'ct-1' },
        data: { status: ClassTemplateStatus.PAUSED },
      });
    });

    it('sets the status to ACTIVE on resume', async () => {
      const { service, update } = setup({ findFirst: row() });

      await service.resumeClassTemplate('ct-1');

      expect(update.mock.calls[0]?.[0]?.data).toMatchObject({ status: ClassTemplateStatus.ACTIVE });
    });

    it('throws 404 for an unknown / cross-tenant id without updating', async () => {
      const { service, update } = setup({ findFirst: null });

      await expect(service.pauseClassTemplate('missing')).rejects.toBeInstanceOf(NotFoundException);
      expect(update).not.toHaveBeenCalled();
    });
  });
});
