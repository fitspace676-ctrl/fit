import { z } from 'zod';
import { enabledPaymentMethods, type GymPaymentMethods } from './gym-settings';
import { paymentMethodSchema, type PaymentMethod } from './orders';

// ── A gym's own payment methods (Settings → Payment methods) ─────────────
//
// The options staff pick when taking a payment at the till. Each one carries the
// gym's own `name` (and an optional second line) and inherits its accounting
// behaviour from a `kind` — one of the four settlement methods
// ({@link paymentMethodSchema}). A payment taken with a named method stores both:
// the method's id, and its kind in `Payment.method`, so every report, export and
// integration that groups by kind keeps working unchanged.
//
// A gym that has never edited the list has no rows. The API then serves the
// built-in set as VIRTUAL methods (ids `builtin:<kind>`), switched on/off by the
// legacy Settings → Payments toggles; the first edit writes them as real
// `isSystem` rows. Online payments are not part of this list.
//
// A built-in method carries NO stored label until the gym renames it: `name` is
// null and every reader translates it into its own reader's language — the admin
// and the till from their i18n catalogue (`admin.pos.payment.methods`), reports
// and receipts from their own string tables. Only an explicit rename stores text.
// See {@link paymentMethodText}.

/** Longest name a gym may give a payment method. */
export const GYM_PAYMENT_METHOD_NAME_MAX = 40;

/** Longest second line under a method's name. */
export const GYM_PAYMENT_METHOD_DESCRIPTION_MAX = 80;

/** How many payment methods one gym may keep (active and inactive together). */
export const GYM_PAYMENT_METHODS_MAX = 24;

/** The prefix a virtual (not yet stored) built-in method's id carries. */
export const BUILTIN_PAYMENT_METHOD_ID_PREFIX = 'builtin:';

/**
 * The built-in methods in the till's display order — the same order the fixed
 * tiles had before methods became editable.
 */
export const BUILTIN_PAYMENT_METHOD_KINDS: readonly PaymentMethod[] = paymentMethodSchema.options;

/** The id a virtual built-in method of `kind` is served under. */
export function builtinPaymentMethodId(kind: PaymentMethod): string {
  return `${BUILTIN_PAYMENT_METHOD_ID_PREFIX}${kind}`;
}

/** The kind a virtual built-in id names, or `null` when `id` is not one. */
export function parseBuiltinPaymentMethodId(id: string): PaymentMethod | null {
  if (!id.startsWith(BUILTIN_PAYMENT_METHOD_ID_PREFIX)) {
    return null;
  }
  const parsed = paymentMethodSchema.safeParse(id.slice(BUILTIN_PAYMENT_METHOD_ID_PREFIX.length));
  return parsed.success ? parsed.data : null;
}

/** One payment method as the API serves it. */
export const gymPaymentMethodSchema = z.object({
  /** The row id, or `builtin:<kind>` for a virtual default not stored yet. */
  id: z.string().min(1),
  /**
   * The gym's own label; `null` on a built-in method it has not renamed — show
   * the built-in label in the reader's language ({@link paymentMethodText}).
   */
  name: z.string().min(1).max(GYM_PAYMENT_METHOD_NAME_MAX).nullable(),
  kind: paymentMethodSchema,
  /**
   * The second line. On a built-in method `null` means "the translated default
   * second line" and `''` means "none"; on a gym-added method `null` is none.
   */
  description: z.string().max(GYM_PAYMENT_METHOD_DESCRIPTION_MAX).nullable(),
  active: z.boolean(),
  sortOrder: z.number().int(),
  isSystem: z.boolean(),
  /** True for a virtual default — there is no row behind it yet. */
  virtual: z.boolean(),
  /** At least one payment was taken with it, so its `kind` can no longer change. */
  used: z.boolean(),
});

/** One payment method — {@link gymPaymentMethodSchema}. */
export type GymPaymentMethod = z.infer<typeof gymPaymentMethodSchema>;

/**
 * Query for `GET /payment-methods`. Without `all` only the active methods are
 * returned (what a till offers); `all=true` is the settings page's full list,
 * switched-off methods included, and needs the settings permission.
 */
export const listGymPaymentMethodsQuerySchema = z.object({
  all: z
    .enum(['true', 'false'])
    .optional()
    .transform((value) => value === 'true'),
});

/** Validated `GET /payment-methods` query. */
export type ListGymPaymentMethodsQuery = z.infer<typeof listGymPaymentMethodsQuerySchema>;

/** `GET /payment-methods` (and every write's) response: the methods, in till order. */
export const gymPaymentMethodListSchema = z.object({
  methods: z.array(gymPaymentMethodSchema),
  /** False while the gym still runs on the virtual defaults. */
  customised: z.boolean(),
});

/** The payment-method list — {@link gymPaymentMethodListSchema}. */
export type GymPaymentMethodList = z.infer<typeof gymPaymentMethodListSchema>;

const methodNameSchema = z
  .string()
  .trim()
  .min(1, 'Name is required')
  .max(GYM_PAYMENT_METHOD_NAME_MAX, `At most ${GYM_PAYMENT_METHOD_NAME_MAX} characters`);

/** An empty second line clears it. */
const methodDescriptionSchema = z
  .string()
  .trim()
  .max(GYM_PAYMENT_METHOD_DESCRIPTION_MAX)
  .nullable()
  .transform((value) => (value ? value : null));

/** Body for `POST /payment-methods` — add a method. */
export const createGymPaymentMethodSchema = z
  .object({
    name: methodNameSchema,
    kind: paymentMethodSchema,
    description: methodDescriptionSchema.optional(),
    active: z.boolean().optional(),
  })
  .strict();

/** Validated `POST /payment-methods` body. */
export type CreateGymPaymentMethodInput = z.infer<typeof createGymPaymentMethodSchema>;

/**
 * Body for `PATCH /payment-methods/:id`. `kind` is accepted only while the method
 * has never been used for a payment; after that the API refuses a change.
 */
export const updateGymPaymentMethodSchema = z
  .object({
    /** `null` returns a built-in method to its translated label. */
    name: methodNameSchema.nullable().optional(),
    description: methodDescriptionSchema.optional(),
    active: z.boolean().optional(),
    sortOrder: z.number().int().min(0).max(10_000).optional(),
    kind: paymentMethodSchema.optional(),
  })
  .strict()
  .refine((value) => Object.values(value).some((field) => field !== undefined), {
    message: 'Nothing to update',
  });

/** Validated `PATCH /payment-methods/:id` body. */
export type UpdateGymPaymentMethodInput = z.infer<typeof updateGymPaymentMethodSchema>;

/** Body for `PUT /payment-methods/order` — every method's id, in the new order. */
export const reorderGymPaymentMethodsSchema = z
  .object({
    ids: z.array(z.string().min(1)).min(1).max(GYM_PAYMENT_METHODS_MAX),
  })
  .strict()
  .refine((value) => new Set(value.ids).size === value.ids.length, {
    message: 'Each method may appear once',
    path: ['ids'],
  });

/** Validated `PUT /payment-methods/order` body. */
export type ReorderGymPaymentMethodsInput = z.infer<typeof reorderGymPaymentMethodsSchema>;

/** Stable error codes the payment-method endpoints answer with. */
export const GYM_PAYMENT_METHOD_ERROR_CODES = {
  notFound: 'PAYMENT_METHOD_NOT_FOUND',
  inactive: 'PAYMENT_METHOD_INACTIVE',
  lastActive: 'PAYMENT_METHOD_LAST_ACTIVE',
  kindLocked: 'PAYMENT_METHOD_KIND_LOCKED',
  duplicateName: 'PAYMENT_METHOD_DUPLICATE_NAME',
  tooMany: 'PAYMENT_METHOD_LIMIT',
  inUse: 'PAYMENT_METHOD_IN_USE',
  reorderMismatch: 'PAYMENT_METHOD_REORDER_MISMATCH',
} as const;

/**
 * The virtual defaults for a gym with no stored methods: the four built-ins in
 * the till's order, unnamed (each reader translates them), each switched on
 * exactly when today's Settings → Payments toggle accepts its kind — so such a
 * gym's till looks and behaves the way it did before methods became editable.
 */
export function defaultGymPaymentMethods(payments: GymPaymentMethods): GymPaymentMethod[] {
  const accepted = enabledPaymentMethods(payments);
  return BUILTIN_PAYMENT_METHOD_KINDS.map((kind, index) => ({
    id: builtinPaymentMethodId(kind),
    name: null,
    kind,
    description: null,
    active: accepted.includes(kind),
    sortOrder: index,
    isSystem: true,
    virtual: true,
    used: false,
  }));
}

/**
 * The legacy Settings → Payments toggles that agree with a stored list: a kind
 * is "accepted" while at least one active method of that kind exists. The API
 * writes this back whenever the list changes, so every reader of the toggles
 * (onboarding review, platform console) still sees the truth.
 */
export function togglesForMethods(
  methods: ReadonlyArray<Pick<GymPaymentMethod, 'kind' | 'active'>>,
): GymPaymentMethods {
  const on = (kind: PaymentMethod): boolean =>
    methods.some((method) => method.active && method.kind === kind);
  return {
    acceptCash: on('cash'),
    acceptCard: on('card'),
    acceptBankTransfer: on('bank_transfer'),
    acceptPrepaidCredits: on('member_account'),
  };
}

/**
 * What a method shows: its label and second line, in the reader's language.
 *
 * `builtin` gives the built-in label and second line for a kind from the
 * caller's own catalogue (the admin's i18n messages, a report's string table).
 * A gym's own name always wins; a built-in method without one is labelled by
 * `builtin`. A built-in's `description` of `null` means its default second line,
 * `''` means none; a gym-added method's second line is exactly what it stored.
 */
export function paymentMethodText(
  method: Pick<GymPaymentMethod, 'name' | 'kind' | 'description' | 'isSystem'>,
  builtin: (kind: PaymentMethod) => { label: string; hint: string },
): { label: string; hint: string | null } {
  const defaults = builtin(method.kind);
  const label = method.name ?? defaults.label;
  let hint: string | null;
  if (method.description !== null) {
    hint = method.description;
  } else {
    hint = method.isSystem ? defaults.hint : null;
  }
  return { label, hint: hint ? hint : null };
}
