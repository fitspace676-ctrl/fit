import { describe, expect, it } from 'vitest';
import { BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common';
import { gymPaymentMethodsSchema } from '@fit/types';
import { PaymentMethodsService, resolveSaleMethod } from './payment-methods.service';
import type { TenantPrismaService } from '../common/prisma/tenant-prisma.service';
import type { TenantContext } from '../common/tenant/tenant.context';

type Kind = 'CASH' | 'CARD' | 'BANK_TRANSFER' | 'MEMBER_ACCOUNT';

interface Row {
  id: string;
  gymId: string;
  name: string | null;
  kind: Kind;
  description: string | null;
  active: boolean;
  sortOrder: number;
  isSystem: boolean;
  createdAt: Date;
  /** How many payments reference it — served as `_count.payments`. */
  paymentCount: number;
}

interface Where {
  id?: string;
  gymId?: string;
}

/**
 * A small in-memory stand-in for the two tables the service touches. Everything
 * is invented: gym ids, names and amounts mean nothing outside this file.
 */
function fakeDb(options: { rows?: Partial<Row>[]; settings?: unknown } = {}) {
  let seq = 0;
  const rows: Row[] = (options.rows ?? []).map((row, index) => ({
    id: row.id ?? `pm_${++seq}`,
    gymId: row.gymId ?? 'gym-a',
    name: row.name === undefined ? `Method ${index}` : row.name,
    kind: row.kind ?? 'CARD',
    description: row.description ?? null,
    active: row.active ?? true,
    sortOrder: row.sortOrder ?? index,
    isSystem: row.isSystem ?? false,
    createdAt: new Date(2026, 0, 1, 0, index),
    paymentCount: row.paymentCount ?? 0,
  }));
  const gym: { id: string; settings: unknown } = { id: 'gym-a', settings: options.settings ?? {} };

  const matches = (row: Row, where: Where = {}) =>
    (where.id === undefined || row.id === where.id) &&
    (where.gymId === undefined || row.gymId === where.gymId);
  const project = (row: Row) => ({ ...row, _count: { payments: row.paymentCount } });
  const sorted = () =>
    [...rows].sort((a, b) => a.sortOrder - b.sortOrder || +a.createdAt - +b.createdAt);

  const client = {
    gymPaymentMethod: {
      findMany: ({ where }: { where?: Where } = {}) =>
        Promise.resolve(
          sorted()
            .filter((row) => matches(row, where))
            .map(project),
        ),
      findFirst: ({ where }: { where?: Where } = {}) =>
        Promise.resolve(rows.find((row) => matches(row, where)) ?? null),
      create: ({ data }: { data: Omit<Row, 'id' | 'createdAt' | 'paymentCount'> }) => {
        const row: Row = { ...data, id: `pm_${++seq}`, createdAt: new Date(), paymentCount: 0 };
        rows.push(row);
        return Promise.resolve(row);
      },
      createMany: ({ data }: { data: Omit<Row, 'id' | 'createdAt' | 'paymentCount'>[] }) => {
        for (const item of data) {
          rows.push({ ...item, id: `pm_${++seq}`, createdAt: new Date(), paymentCount: 0 });
        }
        return Promise.resolve({ count: data.length });
      },
      update: ({ where, data }: { where: Where; data: Partial<Row> }) => {
        const row = rows.find((candidate) => candidate.id === where.id);
        if (!row) throw new Error('missing row');
        Object.assign(row, data);
        return Promise.resolve(row);
      },
      delete: ({ where }: { where: Where }) => {
        const index = rows.findIndex((candidate) => candidate.id === where.id);
        const [removed] = rows.splice(index, 1);
        return Promise.resolve(removed);
      },
    },
    gym: {
      findFirst: () => Promise.resolve({ settings: gym.settings }),
      update: ({ data }: { data: { settings: unknown } }) => {
        gym.settings = data.settings;
        return Promise.resolve(gym);
      },
    },
    $queryRaw: () => Promise.resolve([]),
    $transaction: async <T>(fn: (tx: unknown) => Promise<T>): Promise<T> => {
      // All-or-nothing, like the real thing: a throw restores the rows.
      const snapshot = rows.map((row) => ({ ...row }));
      try {
        return await fn(client);
      } catch (error) {
        rows.splice(0, rows.length, ...snapshot);
        throw error;
      }
    },
  };
  return { client, rows, gym };
}

function setup(options: Parameters<typeof fakeDb>[0] & { role?: string } = {}) {
  const db = fakeDb(options);
  const prisma = { client: db.client } as unknown as TenantPrismaService;
  const tenant = { gymId: 'gym-a', role: options.role ?? 'OWNER' } as unknown as TenantContext;
  return { ...db, service: new PaymentMethodsService(prisma, tenant) };
}

/** Built-in rows the gym never renamed: no stored label. */
const BUILTINS = [
  { name: null, kind: 'CASH', isSystem: true },
  { name: null, kind: 'CARD', isSystem: true },
  { name: null, kind: 'MEMBER_ACCOUNT', isSystem: true },
] as const;

describe('PaymentMethodsService', () => {
  it('serves the built-in methods when the gym has no rows, without writing any', async () => {
    const { service, rows } = setup();
    const list = await service.list(true);
    expect(list.customised).toBe(false);
    expect(list.methods.map((method) => [method.id, method.active])).toEqual([
      ['builtin:cash', true],
      ['builtin:card', true],
      ['builtin:bank_transfer', false],
      ['builtin:member_account', true],
    ]);
    expect(rows).toHaveLength(0);
  });

  it('serves the virtual defaults unnamed, for each reader to translate', async () => {
    const { service } = setup({ settings: { locale: { language: 'ka' } } });
    const { methods } = await service.list(false);
    expect(methods.map((method) => [method.name, method.description])).toEqual([
      [null, null],
      [null, null],
      [null, null],
    ]);
  });

  it('only hands the full list to the settings permission', async () => {
    const { service } = setup({ role: 'RECEPTIONIST' });
    await expect(service.list(true)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(service.list(false)).resolves.toBeDefined();
  });

  it('materialises the defaults on the first edit and applies the edit to one of them', async () => {
    const { service, rows, gym } = setup();
    const list = await service.update('builtin:card', { name: 'Front terminal' });
    expect(list.customised).toBe(true);
    expect(rows).toHaveLength(4);
    expect(rows.every((row) => row.isSystem)).toBe(true);
    // Only the explicit rename stores text; the other built-ins stay unnamed.
    expect(list.methods.map((method) => method.name)).toEqual([null, 'Front terminal', null, null]);
    expect(rows.filter((row) => row.description !== null)).toHaveLength(0);
    // The legacy toggles follow the stored list.
    expect((gym.settings as { payments: unknown }).payments).toEqual({
      acceptCash: true,
      acceptCard: true,
      acceptBankTransfer: false,
      acceptPrepaidCredits: true,
    });
  });

  it('un-renames a built-in, and keeps its cleared second line cleared', async () => {
    const { service, rows } = setup({
      rows: [{ id: 'pm_card', name: 'Front terminal', kind: 'CARD', isSystem: true }],
    });
    await service.update('pm_card', { name: null, description: null });
    expect(rows[0]).toMatchObject({ name: null, description: '' });
  });

  it('does not let a gym-added method lose its name', async () => {
    const { service } = setup({ rows: [...BUILTINS, { id: 'pm_gift', name: 'Gift card' }] });
    await expect(service.update('pm_gift', { name: null })).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('adds a method at the end, switched on', async () => {
    const { service } = setup({ rows: [...BUILTINS] });
    const list = await service.create({
      name: 'Gift card',
      kind: 'card',
      description: 'Paper voucher',
    });
    const added = list.methods.at(-1);
    expect(added).toMatchObject({ name: 'Gift card', kind: 'card', active: true, isSystem: false });
  });

  it('refuses a name another method already has, ignoring case', async () => {
    const { service } = setup({ rows: [...BUILTINS, { name: 'Gift card' }] });
    await expect(service.create({ name: 'gift CARD', kind: 'card' })).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  it('cannot switch off the last active method', async () => {
    const { service, rows } = setup({
      rows: [
        { id: 'pm_on', name: 'Cash', kind: 'CASH', isSystem: true },
        { id: 'pm_off', name: 'Card', kind: 'CARD', isSystem: true, active: false },
      ],
    });
    await expect(service.deactivate('pm_on')).rejects.toMatchObject({
      response: { code: 'PAYMENT_METHOD_LAST_ACTIVE' },
    });
    expect(rows.find((row) => row.id === 'pm_on')?.active).toBe(true);
  });

  it('switches a used method off instead of deleting it', async () => {
    const { service, rows } = setup({
      rows: [...BUILTINS, { id: 'pm_gift', name: 'Gift card', kind: 'CARD', paymentCount: 3 }],
    });
    await expect(service.remove('pm_gift')).rejects.toMatchObject({
      response: { code: 'PAYMENT_METHOD_IN_USE' },
    });
    const list = await service.deactivate('pm_gift');
    expect(rows.find((row) => row.id === 'pm_gift')?.active).toBe(false);
    expect(list.methods.find((method) => method.id === 'pm_gift')?.used).toBe(true);
  });

  it('deletes an unused method added by mistake', async () => {
    const { service, rows } = setup({ rows: [...BUILTINS, { id: 'pm_typo', name: 'Csah' }] });
    await service.remove('pm_typo');
    expect(rows.some((row) => row.id === 'pm_typo')).toBe(false);
  });

  it('fixes the kind once the method has been used', async () => {
    const { service } = setup({
      rows: [
        ...BUILTINS,
        { id: 'pm_used', name: 'Voucher', kind: 'CARD', paymentCount: 1 },
        { id: 'pm_new', name: 'Transfer desk', kind: 'CARD' },
      ],
    });
    await expect(service.update('pm_used', { kind: 'cash' })).rejects.toMatchObject({
      response: { code: 'PAYMENT_METHOD_KIND_LOCKED' },
    });
    const list = await service.update('pm_new', { kind: 'bank_transfer' });
    expect(list.methods.find((method) => method.id === 'pm_new')?.kind).toBe('bank_transfer');
  });

  it("does not find another gym's method", async () => {
    const { service } = setup({
      rows: [...BUILTINS, { id: 'pm_foreign', gymId: 'gym-b', name: 'Elsewhere' }],
    });
    await expect(service.update('pm_foreign', { name: 'Mine now' })).rejects.toMatchObject({
      response: { code: 'PAYMENT_METHOD_NOT_FOUND' },
    });
  });

  it('reorders the whole list and refuses a partial one', async () => {
    const { service, rows } = setup({
      rows: [
        { id: 'pm_a', name: 'Cash', kind: 'CASH', isSystem: true },
        { id: 'pm_b', name: 'Card', kind: 'CARD', isSystem: true },
      ],
    });
    const list = await service.reorder({ ids: ['pm_b', 'pm_a'] });
    expect(list.methods.map((method) => method.id)).toEqual(['pm_b', 'pm_a']);
    await expect(service.reorder({ ids: ['pm_a'] })).rejects.toBeInstanceOf(BadRequestException);
    expect(rows.find((row) => row.id === 'pm_b')?.sortOrder).toBe(0);
  });
});

describe('resolveSaleMethod', () => {
  const payments = gymPaymentMethodsSchema.parse({});

  it('derives the kind from the chosen method, whatever the client claimed', async () => {
    const { client } = fakeDb({
      rows: [...BUILTINS, { id: 'pm_gift', name: 'Gift card', kind: 'MEMBER_ACCOUNT' }],
    });
    const resolved = await resolveSaleMethod(client as never, 'gym-a', payments, {
      kind: 'cash',
      gymPaymentMethodId: 'pm_gift',
    });
    expect(resolved).toEqual({
      kind: 'member_account',
      gymPaymentMethodId: 'pm_gift',
      name: 'Gift card',
    });
  });

  it("rejects another gym's method and a switched-off one", async () => {
    const { client } = fakeDb({
      rows: [
        ...BUILTINS,
        { id: 'pm_foreign', gymId: 'gym-b', name: 'Elsewhere' },
        { id: 'pm_off', name: 'Old terminal', active: false },
      ],
    });
    await expect(
      resolveSaleMethod(client as never, 'gym-a', payments, {
        kind: 'card',
        gymPaymentMethodId: 'pm_foreign',
      }),
    ).rejects.toMatchObject({ response: { code: 'PAYMENT_METHOD_NOT_FOUND' } });
    await expect(
      resolveSaleMethod(client as never, 'gym-a', payments, {
        kind: 'card',
        gymPaymentMethodId: 'pm_off',
      }),
    ).rejects.toMatchObject({ response: { code: 'PAYMENT_METHOD_INACTIVE' } });
  });

  it('without an id, behaves as before for a gym on the defaults', async () => {
    const { client } = fakeDb();
    await expect(
      resolveSaleMethod(client as never, 'gym-a', payments, { kind: 'card' }),
    ).resolves.toEqual({ kind: 'card', gymPaymentMethodId: null, name: null });
    await expect(
      resolveSaleMethod(client as never, 'gym-a', payments, { kind: 'bank_transfer' }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('without an id, a stored list decides which kinds are accepted', async () => {
    const { client } = fakeDb({
      rows: [
        { name: 'Cash', kind: 'CASH', isSystem: true, active: false },
        { name: 'Card', kind: 'CARD', isSystem: true },
      ],
    });
    await expect(
      resolveSaleMethod(client as never, 'gym-a', payments, { kind: 'cash' }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      resolveSaleMethod(client as never, 'gym-a', payments, { kind: 'card' }),
    ).resolves.toMatchObject({ kind: 'card' });
  });
});
