import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { GymMemberStatus, GymStatus, Role, ServiceType } from '@fit/db';
import { Permission, createClassTemplateSchema, type CreateClassTemplateData } from '@fit/types';
import type { AutomationExecutorService } from '../automation/automation-executor.service';
import type { CreditPacksService } from '../billing/credit-packs.service';
import { InvoiceService } from '../billing/invoice.service';
import type { TenantPrismaService } from '../common/prisma/tenant-prisma.service';
import type { RequestAccessResolver } from '../common/rbac/request-access';
import { TenantContext } from '../common/tenant/tenant.context';
import { PrismaService } from '../prisma/prisma.service';
import { ServiceSessionsService } from '../services/service-sessions.service';
import { asTenant, disconnect, prisma, resetDb, tenantPrisma } from '../test/integration-db';
import { AdminClassTemplatesService } from './admin-class-templates.service';
import { AdminScheduleService } from './admin-schedule.service';
import type { ClassOccupancyPublisher } from './class-occupancy.publisher';
import { PtSessionsService } from './pt-sessions.service';

/** A trainer is never given a group class and a personal session at once, whichever comes first. */
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

const scoped = { client: tenantPrisma } as unknown as TenantPrismaService;
const tenant = new TenantContext();
const automation = {
  dispatchForGym: () => Promise.resolve(0),
} as unknown as AutomationExecutorService;
const access = {
  resolve: () =>
    Promise.resolve({
      role: 'OWNER',
      grants: [Permission.PtSessionManage],
      branchScope: 'all',
      allowedLocationIds: null,
      defaultLocationId: null,
    }),
  invalidateGym: () => undefined,
} as unknown as RequestAccessResolver;

const sessions = new ServiceSessionsService(
  scoped,
  new PrismaService(),
  tenant,
  new InvoiceService(),
  automation,
  access,
);
const templates = new AdminClassTemplatesService(scoped, tenant);
const schedule = new AdminScheduleService(
  scoped,
  {} as CreditPacksService,
  tenant,
  {} as ClassOccupancyPublisher,
  automation,
);
const ptSessions = new PtSessionsService(scoped, tenant, access);

const codeOf = (promise: Promise<unknown>): Promise<unknown> =>
  promise.then(
    () => 'OK',
    (error: { response?: { code?: string } }) => error.response?.code ?? error,
  );

describe('A trainer at one place at a time (integration)', () => {
  let gymId: string;
  let trainerId: string;
  let otherTrainerId: string;
  let locationId: string;
  let serviceId: string;
  let classTypeId: string;
  /** 10:00 UTC three days from now: every test plans around it. */
  let ten: Date;

  const asOwner = <T>(run: () => Promise<T>): Promise<T> =>
    asTenant({ userId: 'owner', gymId, role: Role.OWNER, allowCrossTenant: false }, run);
  const at = (hours: number): Date => new Date(ten.getTime() + hours * HOUR);

  const openSlot = (startsAt: Date) =>
    asOwner(() =>
      sessions.create({ serviceId, startsAt: startsAt.toISOString(), packOnly: false, notes: '' }),
    );
  /** A daily hour-long class from tomorrow, at 10:00 unless told otherwise. */
  const daily = (over: Record<string, unknown> = {}): CreateClassTemplateData =>
    createClassTemplateSchema.parse({
      title: 'Boxing',
      category: 'Boxing',
      trainerId,
      locationId,
      capacity: 10,
      durationMinutes: 60,
      startTime: '10:00',
      rrule: 'FREQ=DAILY',
      color: '#2563eb',
      status: 'ACTIVE',
      validFrom: new Date(Date.now() + DAY).toISOString().slice(0, 10),
      ...over,
    });

  beforeEach(async () => {
    await resetDb();
    ten = new Date(`${new Date(Date.now() + 3 * DAY).toISOString().slice(0, 10)}T10:00:00.000Z`);
    const gym = await prisma.gym.create({
      data: {
        name: 'Clash Gym',
        slug: 'clash-gym',
        status: GymStatus.ACTIVE,
        settings: { locale: { timezone: 'UTC' } },
      },
    });
    gymId = gym.id;
    locationId = (await prisma.location.create({ data: { gymId, name: 'Vake' } })).id;
    const coach = async (name: string) => {
      const user = await prisma.user.create({ data: { email: `${name}@example.com`, name } });
      const staff = await prisma.gymMember.create({
        data: { userId: user.id, gymId, role: Role.TRAINER, status: GymMemberStatus.ACTIVE },
      });
      const trainer = await prisma.trainer.create({ data: { gymId, name, staffId: staff.id } });
      return { staffId: staff.id, trainerId: trainer.id };
    };
    const dato = await coach('dato');
    trainerId = dato.trainerId;
    otherTrainerId = (await coach('nino')).trainerId;
    serviceId = (
      await prisma.service.create({
        data: {
          gymId,
          type: ServiceType.PERSONAL_TRAINING,
          name: 'PT - Dato',
          staffId: dato.staffId,
          durationMinutes: 60,
          priceMinor: 5000,
          currency: 'GEL',
        },
      })
    ).id;
    classTypeId = (
      await prisma.classType.create({
        data: { gymId, name: 'Boxing', capacity: 10, durationMinutes: 60 },
      })
    ).id;
  });

  afterAll(async () => {
    await disconnect();
  });

  it('opens no personal slot over a class the trainer teaches', async () => {
    const template = await asOwner(() => templates.createClassTemplate(daily()));
    const refused = await openSlot(at(0.5)).catch((error: unknown) => error);
    expect(refused).toMatchObject({
      response: { code: 'TRAINER_HAS_CLASS', data: { startsAt: ten.toISOString() } },
    });
    // Back to back is fine, and so is a class that was called off.
    expect(await codeOf(openSlot(at(1)))).toBe('OK');
    await prisma.classInstance.updateMany({
      where: { templateId: template.id, startsAt: ten },
      data: { status: 'CANCELED' },
    });
    expect(await codeOf(openSlot(at(0)))).toBe('OK');
  });

  it('goes by the trainer of the occurrence before the one of its template', async () => {
    const template = await asOwner(() => templates.createClassTemplate(daily()));
    await prisma.classInstance.updateMany({
      where: { templateId: template.id, startsAt: ten },
      data: { trainerId: otherTrainerId },
    });
    expect(await codeOf(openSlot(at(0)))).toBe('OK');
  });

  it('schedules no class over a personal session, and saves nothing when refused', async () => {
    const slot = await openSlot(at(0));
    const refused = await asOwner(() => templates.createClassTemplate(daily())).catch(
      (error: unknown) => error,
    );
    expect(refused).toMatchObject({
      response: { code: 'TRAINER_HAS_SESSION', data: { startsAt: ten.toISOString() } },
    });
    expect(await prisma.classTemplate.count()).toBe(0);
    const single = {
      classTypeId,
      trainerId,
      locationId,
      room: null,
      capacityOverride: null,
      startsAt: at(0.5).toISOString(),
    };
    expect(await codeOf(asOwner(() => schedule.scheduleClass(single)))).toBe('TRAINER_HAS_SESSION');

    // Somebody else may teach it, and a cancelled session is in nobody's way.
    expect(
      await codeOf(asOwner(() => schedule.scheduleClass({ ...single, trainerId: otherTrainerId }))),
    ).toBe('OK');
    await asOwner(() => sessions.cancel(slot.id));
    expect(await codeOf(asOwner(() => templates.createClassTemplate(daily())))).toBe('OK');
  });

  it('checks an edit that moves, stretches or reassigns a class, and no other', async () => {
    await openSlot(at(0));
    const input = daily({ startTime: '08:00' });
    const { id } = await asOwner(() => templates.createClassTemplate(input));
    const edit = (over: Record<string, unknown>) =>
      codeOf(asOwner(() => templates.updateClassTemplate(id, { ...input, ...over })));

    expect(await edit({ startTime: '10:30' })).toBe('TRAINER_HAS_SESSION');
    expect(await edit({ durationMinutes: 150 })).toBe('TRAINER_HAS_SESSION');
    expect((await prisma.classTemplate.findUniqueOrThrow({ where: { id } })).startTime).toBe(
      '08:00',
    );
    expect(await edit({ trainerId: otherTrainerId, startTime: '10:00' })).toBe('OK');
    expect(await edit({ trainerId, startTime: '10:00' })).toBe('TRAINER_HAS_SESSION');

    // An overlap from before this rule does not lock the class.
    await prisma.classTemplate.update({ where: { id }, data: { trainerId } });
    expect(await edit({ startTime: '10:00', title: 'Boxing for beginners' })).toBe('OK');
  });

  it('holds a desk PT session to the same rule', async () => {
    await asOwner(() => templates.createClassTemplate(daily()));
    const book = (startsAt: Date) =>
      codeOf(
        asOwner(() =>
          ptSessions.createPtSession({
            trainerId,
            classTypeId,
            startsAt: startsAt.toISOString(),
            durationMinutes: 60,
            notes: '',
          }),
        ),
      );
    expect(await book(at(0))).toBe('TRAINER_HAS_CLASS');
    expect(await book(at(3))).toBe('OK');
    expect(await book(at(3.5))).toBe('TRAINER_HAS_SESSION');
  });
});
