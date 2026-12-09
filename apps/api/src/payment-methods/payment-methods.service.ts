import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@fit/db';
import {
  defaultGymPaymentMethods,
  GYM_PAYMENT_METHOD_ERROR_CODES as CODES,
  GYM_PAYMENT_METHODS_MAX,
  gymSettingsStoredSchema,
  isPaymentMethodEnabled,
  parseBuiltinPaymentMethodId,
  Permission,
  togglesForMethods,
  type CreateGymPaymentMethodInput,
  type GymPaymentMethod,
  type GymPaymentMethodList,
  type GymPaymentMethods,
  type PaymentMethod,
  type ReorderGymPaymentMethodsInput,
  type UpdateGymPaymentMethodInput,
} from '@fit/types';
import { assertPermission } from '../common/rbac/assert-permission';
import { TenantContext } from '../common/tenant/tenant.context';
import { TenantPrismaService } from '../common/prisma/tenant-prisma.service';
import { KIND_TO_DB, KIND_TO_WIRE } from './payment-method-kinds';

/** The columns a method is read with, plus whether any payment used it. */
const METHOD_SELECT = {
  id: true,
  name: true,
  kind: true,
  description: true,
  active: true,
  sortOrder: true,
  isSystem: true,
  _count: { select: { payments: true } },
} satisfies Prisma.GymPaymentMethodSelect;

type MethodRow = Prisma.GymPaymentMethodGetPayload<{ select: typeof METHOD_SELECT }>;

/** A transaction on the tenant-scoped client — the same alias the integrations use. */
type TenantTx = Parameters<Parameters<TenantPrismaService['client']['$transaction']>[0]>[0];

/** The slice of a Prisma client (scoped or transactional) these helpers query. */
type MethodDb = Pick<TenantTx, 'gymPaymentMethod'>;

/** A stored method → the wire shape. */
function toDto(row: MethodRow): GymPaymentMethod {
  return {
    id: row.id,
    name: row.name,
    kind: KIND_TO_WIRE[row.kind],
    description: row.description,
    active: row.active,
    sortOrder: row.sortOrder,
    isSystem: row.isSystem,
    virtual: false,
    used: row._count.payments > 0,
  };
}

/** The gym's methods in till order. Explicit `gymId`: also used inside transactions. */
function readRows(db: MethodDb, gymId: string): Promise<MethodRow[]> {
  return db.gymPaymentMethod.findMany({
    where: { gymId },
    orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
    select: METHOD_SELECT,
  });
}

/** Case-insensitive name comparison, so "Cash" and "cash" cannot both exist. */
function sameName(a: string, b: string): boolean {
  return a.trim().toLocaleLowerCase() === b.trim().toLocaleLowerCase();
}

/** What a POS sale settles with, once its method has been checked. */
export interface ResolvedSaleMethod {
  /** The settlement kind written to `Payment.method`. */
  kind: PaymentMethod;
  /** The gym's method row, or `null` (older client, or a gym on the virtual defaults). */
  gymPaymentMethodId: string | null;
  /** The gym's name for it, for the receipt; `null` when no row is involved. */
  name: string | null;
}

/**
 * Check the payment method a POS sale names and work out what it settles as.
 *
 * - With a row id: the row must belong to this gym (`gymId` is part of the
 *   lookup, so another gym's id is simply not found) and be switched on; the
 *   sale's kind is the ROW's kind, whatever the client claimed.
 * - With a virtual `builtin:<kind>` id, or no id at all (an older till): the kind
 *   is the client's, and it must be accepted — by an active stored method of
 *   that kind once the gym has stored methods, by the legacy Settings → Payments
 *   toggle while it has none. No row is attached, exactly as before.
 *
 * Kept as a plain function over a client rather than a service method so the
 * orders service can call it without a new constructor dependency.
 */
export async function resolveSaleMethod(
  db: MethodDb,
  gymId: string,
  payments: GymPaymentMethods,
  requested: { kind: PaymentMethod; gymPaymentMethodId?: string | undefined },
): Promise<ResolvedSaleMethod> {
  const builtinKind = requested.gymPaymentMethodId
    ? parseBuiltinPaymentMethodId(requested.gymPaymentMethodId)
    : null;

  if (requested.gymPaymentMethodId && builtinKind === null) {
    const row = await db.gymPaymentMethod.findFirst({
      where: { id: requested.gymPaymentMethodId, gymId },
      select: { id: true, name: true, kind: true, active: true },
    });
    if (!row) {
      throw new BadRequestException({
        message: 'That payment method does not exist at this gym',
        code: CODES.notFound,
      });
    }
    if (!row.active) {
      throw new BadRequestException({
        message: 'That payment method is switched off — check Settings → Payment methods',
        code: CODES.inactive,
      });
    }
    return { kind: KIND_TO_WIRE[row.kind], gymPaymentMethodId: row.id, name: row.name };
  }

  const kind = builtinKind ?? requested.kind;
  const stored = await db.gymPaymentMethod.findMany({
    where: { gymId },
    select: { kind: true, active: true },
  });
  const accepted =
    stored.length > 0
      ? stored.some((row) => row.active && row.kind === KIND_TO_DB[kind])
      : isPaymentMethodEnabled(payments, kind);
  if (!accepted) {
    throw new BadRequestException(
      `This gym does not accept ${kind} payments — check Settings → Payment methods`,
    );
  }
  return { kind, gymPaymentMethodId: null, name: null };
}

/**
 * A gym's own payment methods — the options staff pick when taking a payment
 * (Settings → Payment methods).
 *
 * A gym that has never edited the list has no rows and is served the built-in
 * set virtually ({@link defaultGymPaymentMethods}), switched on by the legacy
 * toggles. Every write first MATERIALISES those defaults as `isSystem` rows, so
 * the first edit changes one method without losing the others. A built-in row
 * stores no name or second line until the gym writes one: readers translate it
 * into their own language (see `paymentMethodText` in `@fit/types`). After every write the legacy toggles are rewritten from the
 * stored list ({@link togglesForMethods}) so the readers of the old setting keep
 * seeing the truth.
 *
 * Rules held here: a method with payments is never hard-deleted (switch it off);
 * at least one method stays on; a method's kind is fixed once it has been used
 * (and always for the built-ins); names are unique per gym, ignoring case.
 * Writers of one gym are serialised by locking that gym's method rows, so two
 * operators switching off the last two methods at once cannot leave none on.
 */
@Injectable()
export class PaymentMethodsService {
  constructor(
    private readonly prisma: TenantPrismaService,
    private readonly tenant: TenantContext,
  ) {}

  private gymId(): string {
    const gymId = this.tenant.gymId;
    if (!gymId) {
      throw new ForbiddenException('Tenant scope is required');
    }
    return gymId;
  }

  /** The gym's legacy toggles, and its raw settings, from its settings row. */
  private async gymPolicy(
    db: Pick<TenantTx, 'gym'>,
    gymId: string,
  ): Promise<{ payments: GymPaymentMethods; raw: unknown }> {
    const gym = await db.gym.findFirst({ where: { id: gymId }, select: { settings: true } });
    const parsed = gymSettingsStoredSchema.parse(gym?.settings ?? {});
    return { payments: parsed.payments, raw: gym?.settings ?? {} };
  }

  /**
   * `GET /payment-methods` — the methods in till order. `all` (the settings page)
   * includes switched-off ones and needs the settings permission; without it only
   * the active methods a till offers are returned.
   */
  async list(all: boolean): Promise<GymPaymentMethodList> {
    if (all) {
      assertPermission(this.tenant.role, Permission.GymManage);
    }
    const gymId = this.gymId();
    const rows = await readRows(this.prisma.client, gymId);
    const customised = rows.length > 0;
    let methods: GymPaymentMethod[];
    if (customised) {
      methods = rows.map(toDto);
    } else {
      const policy = await this.gymPolicy(this.prisma.client, gymId);
      methods = defaultGymPaymentMethods(policy.payments);
    }
    return { methods: all ? methods : methods.filter((method) => method.active), customised };
  }

  /** `POST /payment-methods` — add a method at the end of the list. */
  async create(input: CreateGymPaymentMethodInput): Promise<GymPaymentMethodList> {
    return this.write(async (tx, gymId, rows) => {
      if (rows.length >= GYM_PAYMENT_METHODS_MAX) {
        throw new ConflictException({
          message: `A gym can keep at most ${GYM_PAYMENT_METHODS_MAX} payment methods`,
          code: CODES.tooMany,
        });
      }
      this.assertUniqueName(rows, input.name, null);
      await tx.gymPaymentMethod.create({
        data: {
          gymId,
          name: input.name,
          kind: KIND_TO_DB[input.kind],
          description: input.description ?? null,
          active: input.active ?? true,
          sortOrder: rows.reduce((max, row) => Math.max(max, row.sortOrder), -1) + 1,
          isSystem: false,
        },
      });
    });
  }

  /** `PATCH /payment-methods/:id` — rename, re-describe, switch, move, or (unused) re-kind. */
  async update(id: string, input: UpdateGymPaymentMethodInput): Promise<GymPaymentMethodList> {
    return this.write(async (tx, _gymId, rows) => {
      const row = this.find(rows, id);
      if (input.kind !== undefined && KIND_TO_DB[input.kind] !== row.kind) {
        if (row.isSystem || row._count.payments > 0) {
          throw new ConflictException({
            message: row.isSystem
              ? 'A built-in method keeps its type — add a new method instead'
              : 'This method has payments, so its type can no longer change — add a new method instead',
            code: CODES.kindLocked,
          });
        }
      }
      if (input.name === null && !row.isSystem) {
        // Only a built-in has a translated label to fall back to.
        throw new BadRequestException('A payment method needs a name');
      }
      if (input.name) {
        this.assertUniqueName(rows, input.name, row.id);
      }
      // On a built-in, `null` means "the translated default second line"; a
      // cleared line is stored as `''` so it stays cleared.
      const description =
        input.description === null && row.isSystem ? '' : input.description;
      if (input.active === false) {
        this.assertAnotherActive(rows, row.id);
      }
      await tx.gymPaymentMethod.update({
        where: { id: row.id },
        data: {
          ...(input.name !== undefined ? { name: input.name } : {}),
          ...(description !== undefined ? { description } : {}),
          ...(input.active !== undefined ? { active: input.active } : {}),
          ...(input.sortOrder !== undefined ? { sortOrder: input.sortOrder } : {}),
          ...(input.kind !== undefined ? { kind: KIND_TO_DB[input.kind] } : {}),
        },
      });
    });
  }

  /** `POST /payment-methods/:id/deactivate` — hide it from the tills; old payments keep its name. */
  async deactivate(id: string): Promise<GymPaymentMethodList> {
    return this.update(id, { active: false });
  }

  /**
   * `DELETE /payment-methods/:id` — remove a method added by mistake. Only a
   * gym-added method nobody has paid with can go; anything else is switched off.
   */
  async remove(id: string): Promise<GymPaymentMethodList> {
    return this.write(async (tx, _gymId, rows) => {
      const row = this.find(rows, id);
      if (row.isSystem || row._count.payments > 0) {
        throw new ConflictException({
          message: 'This method is built in or has payments — switch it off instead',
          code: CODES.inUse,
        });
      }
      if (row.active) {
        this.assertAnotherActive(rows, row.id);
      }
      await tx.gymPaymentMethod.delete({ where: { id: row.id } });
    });
  }

  /** `PUT /payment-methods/order` — the whole list's new order. */
  async reorder(input: ReorderGymPaymentMethodsInput): Promise<GymPaymentMethodList> {
    return this.write(async (tx, _gymId, rows) => {
      const ordered = input.ids.map((id) => this.find(rows, id));
      const distinct = new Set(ordered.map((row) => row.id));
      if (distinct.size !== rows.length || ordered.length !== rows.length) {
        throw new BadRequestException({
          message: 'Send every payment method exactly once',
          code: CODES.reorderMismatch,
        });
      }
      for (const [index, row] of ordered.entries()) {
        if (row.sortOrder !== index) {
          await tx.gymPaymentMethod.update({ where: { id: row.id }, data: { sortOrder: index } });
        }
      }
    });
  }

  /**
   * Run one change against the stored list, in a transaction: lock the gym's
   * rows, materialise the virtual defaults if there are none, apply `change`,
   * re-sync the legacy toggles, and return the fresh full list.
   */
  private async write(
    change: (tx: TenantTx, gymId: string, rows: MethodRow[]) => Promise<void>,
  ): Promise<GymPaymentMethodList> {
    const gymId = this.gymId();
    try {
      await this.prisma.client.$transaction(async (tx) => {
        // Serialise this gym's writers (see the class note). Locks nothing when the
        // gym has no rows yet; two first edits racing then both materialise, and
        // `skipDuplicates` on the unique (gymId, name) lets the second be a no-op.
        await tx.$queryRaw`SELECT "id" FROM "gym_payment_methods" WHERE "gymId" = ${gymId} FOR UPDATE`;
        let rows = await readRows(tx, gymId);
        if (rows.length === 0) {
          const policy = await this.gymPolicy(tx, gymId);
          await tx.gymPaymentMethod.createMany({
            data: defaultGymPaymentMethods(policy.payments).map((method) => ({
              gymId,
              name: method.name,
              kind: KIND_TO_DB[method.kind],
              description: method.description,
              active: method.active,
              sortOrder: method.sortOrder,
              isSystem: true,
            })),
            skipDuplicates: true,
          });
          rows = await readRows(tx, gymId);
        }

        await change(tx, gymId, rows);

        const after = await readRows(tx, gymId);
        if (!after.some((row) => row.active)) {
          // Defence in depth: every path above already refuses this.
          throw this.lastActive();
        }
        await this.syncToggles(tx, gymId, after);
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new ConflictException({
          message: 'Another payment method already has that name',
          code: CODES.duplicateName,
        });
      }
      throw error;
    }
    return this.list(true);
  }

  /** Rewrite `settings.payments` from the stored list, leaving every other setting alone. */
  private async syncToggles(tx: TenantTx, gymId: string, rows: MethodRow[]): Promise<void> {
    const { raw } = await this.gymPolicy(tx, gymId);
    const base = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    const payments = togglesForMethods(
      rows.map((row) => ({ kind: KIND_TO_WIRE[row.kind], active: row.active })),
    );
    await tx.gym.update({
      where: { id: gymId },
      data: {
        settings: { ...(base as Record<string, unknown>), payments } as Prisma.InputJsonValue,
      },
    });
  }

  /** A row by id — a virtual `builtin:<kind>` id names the materialised built-in of that kind. */
  private find(rows: MethodRow[], id: string): MethodRow {
    const builtin = parseBuiltinPaymentMethodId(id);
    const row = builtin
      ? rows.find((candidate) => candidate.isSystem && candidate.kind === KIND_TO_DB[builtin])
      : rows.find((candidate) => candidate.id === id);
    if (!row) {
      throw new NotFoundException({ message: 'Payment method not found', code: CODES.notFound });
    }
    return row;
  }

  private assertUniqueName(rows: MethodRow[], name: string, selfId: string | null): void {
    if (rows.some((row) => row.id !== selfId && row.name !== null && sameName(row.name, name))) {
      throw new ConflictException({
        message: 'Another payment method already has that name',
        code: CODES.duplicateName,
      });
    }
  }

  private assertAnotherActive(rows: MethodRow[], selfId: string): void {
    if (!rows.some((row) => row.id !== selfId && row.active)) {
      throw this.lastActive();
    }
  }

  private lastActive(): ConflictException {
    return new ConflictException({
      message: 'Keep at least one payment method on — the till cannot take a payment without one',
      code: CODES.lastActive,
    });
  }
}
