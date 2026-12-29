// @fit/types — gym settings contracts (brand, locale, business hours, policies).
//
// Shapes crossing the API boundary for the staff console's gym-configuration
// page (T4.8): `GET /gyms/settings`, `PATCH /gyms/settings`, and the logo
// finaliser `POST /gyms/settings/logo`. The API validates inbound bodies with
// these Zod schemas and the admin client reuses the inferred types so the
// request/response contract never drifts between sender and receiver.
//
// Settings live in a single JSON column on the `Gym` row. The gym's display
// `name` is the one field NOT stored here: it stays on `Gym.name` (the canonical
// name rosters and the public lookup already read), surfaced as `brand.name` in
// the response and written through to `Gym.name` when `brand.name` is PATCHed —
// so there is exactly one source of truth for the name.

import { z } from 'zod';
import { locationHoursSchema, type LocationHours } from './locations-admin';
import {
  gymRolePermissionsSettingsSchema,
  updateGymRolePermissionsSchema,
  type GymRolePermissionsSettings,
} from './role-permissions';
import { paymentMethodSchema, type PaymentMethod } from './orders';

/**
 * The gym's default business hours — the same seven-day shape a location's
 * opening hours use (T4.5), so the form and the public projection agree. A
 * location inherits these as the base it can then override per branch.
 */
export const weeklyHoursSchema = locationHoursSchema;

/** The gym's default weekly business hours — {@link weeklyHoursSchema}. */
export type WeeklyHours = LocationHours;

/** A six-digit hex colour, e.g. `#4f46e5`. */
export const HEX_COLOR_PATTERN = /^#[0-9a-fA-F]{6}$/;
const HEX_COLOR_MESSAGE = 'Color must be a hex value like #4f46e5';

/** Default brand colours for a gym that has not customised them yet. */
export const DEFAULT_PRIMARY_COLOR = '#4f46e5';
export const DEFAULT_SECONDARY_COLOR = '#0f172a';

/** Locale defaults — the platform serves a Georgia-first audience (fit.ge). */
export const DEFAULT_LANGUAGE = 'en';
export const DEFAULT_CURRENCY = 'GEL';
export const DEFAULT_TIMEZONE = 'Asia/Tbilisi';

/** Largest logo width (px) accepted; the admin form rejects anything wider. */
export const GYM_LOGO_MAX_WIDTH = 1000;

/**
 * Default class-cancellation cutoff (hours before an occurrence starts).
 * `0` means *no* cutoff — a member may cancel right up to the start — so the
 * policy is opt-in: a gym sets a positive value to start enforcing it.
 */
export const DEFAULT_CANCELLATION_CUTOFF_HOURS = 0;

/**
 * Largest cancellation cutoff a gym can set (hours) — one week. A ceiling keeps
 * the value sane (a cutoff longer than the booking window would freeze every
 * booking the moment it is made) and bounds what is stored / rendered.
 */
export const MAX_CANCELLATION_CUTOFF_HOURS = 168;

/** The interface languages a gym can default its members' experience to. */
export const gymLanguageSchema = z.enum(['en', 'ka', 'ru']);

/** A supported interface language — a member of {@link gymLanguageSchema}. */
export type GymLanguage = z.infer<typeof gymLanguageSchema>;

/** The supported language codes, for rendering the locale select. */
export const SUPPORTED_LANGUAGES = gymLanguageSchema.options;

/** Human labels for each supported language, for the locale select. */
export const LANGUAGE_LABELS: Record<GymLanguage, string> = {
  en: 'English',
  ka: 'Georgian',
  ru: 'Russian',
};

/**
 * True when `tz` is an IANA time-zone the runtime recognises. Used to validate
 * the stored timezone so a typo can never break a downstream `formatDate` that
 * trusts it. `Intl.DateTimeFormat` throws a `RangeError` for an unknown zone.
 */
export function isValidTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/**
 * The brand fields stored in the settings JSON. `name` is deliberately absent —
 * it lives on `Gym.name` (see the file header). `logoUrl` is the R2 public URL
 * of the uploaded logo (or `null`); the colours drive client + email theming and
 * default to the platform palette so a brand is always renderable.
 */
export const gymBrandSettingsSchema = z.object({
  logoUrl: z.string().url().nullable().default(null),
  primaryColor: z
    .string()
    .regex(HEX_COLOR_PATTERN, HEX_COLOR_MESSAGE)
    .default(DEFAULT_PRIMARY_COLOR),
  secondaryColor: z
    .string()
    .regex(HEX_COLOR_PATTERN, HEX_COLOR_MESSAGE)
    .default(DEFAULT_SECONDARY_COLOR),
});

/** The stored brand fields — {@link gymBrandSettingsSchema}. */
export type GymBrandSettings = z.infer<typeof gymBrandSettingsSchema>;

/**
 * The member portal's own look — what a visitor sees on the tenant's public site
 * before and after signing in.
 *
 * SEPARATE from {@link gymBrandSettingsSchema} on purpose. The brand block is the
 * gym's identity as it appears on documents it hands out — the logo on an invoice,
 * the colour on a receipt — and changing it changes printed artefacts. This block
 * is a skin for one surface, and a gym that wants its own portal colour without
 * that colour reaching an invoice needs to be able to say so. `null` on the colour
 * means "follow the brand", so a gym that has never opened this screen still
 * renders as its brand does.
 *
 * ONE COLOUR, not two. `primaryColor` is the surface a gym paints — the sign-in
 * button, the active field, the block fills. The accent that marks small things
 * (links, ticks, icons) is NOT configurable and stays the product's lime: it is a
 * fixed part of how the portal reads rather than a brand slot, it already carries
 * a light/dark pair in `formacore.css` that a single hex could not replace, and
 * the field that used to exist inherited `brand.secondaryColor` — a near-black
 * chosen for documents, which is not an accent at all.
 *
 * `loginImageUrl` is the R2 public URL of the photograph on the sign-in panel (the
 * `AuthPhotoShell` column), or `null` for the bundled `/gym-hero.webp` — the same
 * finalise-by-`photoKey` flow the brand logo uses, so the upload path, the
 * ownership check and the orphan sweep are shared rather than reimplemented.
 *
 * `logoUrl` is the wordmark the portal's own chrome carries — the join wizard's
 * header, the sign-in panel, the signed-in header — or `null` for "inherit",
 * which falls through to `brand.logoUrl` and then to the bundled FormaCore mark.
 *
 * A SECOND LOGO FIELD IS NOT A MISTAKE, and the reason is not aesthetic. A gym
 * has one logo, and two marks that drift apart would be a real cost — so this
 * field exists ONLY to widen what may be uploaded. `brand.logoUrl` is restricted
 * to JPEG/PNG because `pdfkit` draws it into every invoice, and a WebP or SVG
 * accepted there renders on screen and silently vanishes from the PDF. The portal
 * wordmark is never drawn into a document, so it can take WebP — and it can do so
 * without loosening the format gate on the one asset that must stay embeddable.
 *
 * `null` therefore means exactly what it means for the colour: this screen has
 * nothing of its own to say, so read the brand. Unlike the colour, that
 * inheritance needs no undoing on the client (see `chosenPortalColors` in
 * `apps/web`): `brand.logoUrl` has no platform default to leak — it is `null`
 * until a gym uploads a file — so a brand logo reaching the portal is always one
 * the gym deliberately supplied.
 */
/** Length ceilings for the sign-in join card's copy: see {@link gymJoinCardSettingsSchema}. */
export const JOIN_CARD_LIMITS = {
  title: 80,
  subtitle: 200,
  benefit: 100,
  benefits: 5,
  cta: 30,
} as const;

/**
 * One line of join-card copy: a trimmed string, or `null` for "the built-in
 * translation". A blank line is folded into `null` here rather than in each
 * client, because clearing a field in the console sends `''` and that has to mean
 * "back to the default" everywhere the value is read.
 */
const joinCardLine = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((value) => (value === '' ? null : value))
    .nullable()
    .default(null);

/**
 * The join card's copy in ONE language. `benefits` is `null` for the built-in
 * three, and `[]` for a card with no ticks at all, two different choices, so
 * the empty list is not folded into `null` the way a blank line is.
 */
export const gymJoinCardCopySchema = z.object({
  title: joinCardLine(JOIN_CARD_LIMITS.title),
  subtitle: joinCardLine(JOIN_CARD_LIMITS.subtitle),
  benefits: z
    .array(z.string().trim().min(1).max(JOIN_CARD_LIMITS.benefit))
    .max(JOIN_CARD_LIMITS.benefits)
    .nullable()
    .default(null),
  cta: joinCardLine(JOIN_CARD_LIMITS.cta),
});

/** One language's join-card copy: {@link gymJoinCardCopySchema}. */
export type GymJoinCardCopy = z.infer<typeof gymJoinCardCopySchema>;

/**
 * The "not a member yet" card on the member sign-in screen (`AuthPhotoShell`):
 * whether it shows, and what it says in each portal language.
 *
 * PER LANGUAGE, not one string. The portal is served in `ka` and `en`, and a gym
 * that writes its own heading in Georgian must not have it shown to an English
 * visitor. A language left all-`null` reads exactly as the product's own copy, so
 * a gym can customise one and leave the other alone.
 *
 * A `title` may carry `{gym}`, which the portal replaces with the gym's name:
 * the same token the built-in heading uses.
 *
 * The limits are layout limits: the card is a fixed panel over a photograph,
 * and copy past them pushes the call to action off it.
 */
export const gymJoinCardSettingsSchema = z.object({
  hidden: z.boolean().default(false),
  ka: gymJoinCardCopySchema.default({}),
  en: gymJoinCardCopySchema.default({}),
});

/** The sign-in join card: {@link gymJoinCardSettingsSchema}. */
export type GymJoinCardSettings = z.infer<typeof gymJoinCardSettingsSchema>;

/**
 * How large the portal draws the gym's logo, as one of three presets rather than
 * a pixel value: each preset is a pair of bounds per surface (the headers, and
 * the sign-in photograph) that the member site has checked against its layouts,
 * so no setting can push a header out of shape. `sm` is the original size.
 */
export const PORTAL_LOGO_SIZES = ['sm', 'md', 'lg'] as const;

/** One of {@link PORTAL_LOGO_SIZES}. */
export type PortalLogoSize = (typeof PORTAL_LOGO_SIZES)[number];

export const portalLogoSizeSchema = z.enum(PORTAL_LOGO_SIZES);

export const gymMemberPortalSettingsSchema = z.object({
  loginImageUrl: z.string().url().nullable().default(null),
  logoUrl: z.string().url().nullable().default(null),
  /**
   * The logo's size preset. Defaults to `md`, so gyms saved before the field
   * existed get the larger mark too; only an explicit `sm` keeps the old size.
   */
  logoSize: portalLogoSizeSchema.default('md'),
  /**
   * The browser-tab icon of the member site, or `null` to keep using the logo.
   * A wordmark squeezed into a 16px tab is unreadable, so a gym can give the tab
   * a square mark of its own without touching the logo in the portal's chrome.
   */
  faviconUrl: z.string().url().nullable().default(null),
  primaryColor: z.string().regex(HEX_COLOR_PATTERN, HEX_COLOR_MESSAGE).nullable().default(null),
  joinCard: gymJoinCardSettingsSchema.default({}),
});

/**
 * The staff console's own look: one colour, separate from the member portal's,
 * so an owner can paint the console and leave the member site alone (or the
 * reverse). `null` is the shipped default, the theme's sky blue; the brand colour
 * is not a fallback, because it is set for invoices and receipts.
 */
export const gymConsoleSettingsSchema = z.object({
  primaryColor: z.string().regex(HEX_COLOR_PATTERN, HEX_COLOR_MESSAGE).nullable().default(null),
});

/** The console's look, {@link gymConsoleSettingsSchema}. */
export type GymConsoleSettings = z.infer<typeof gymConsoleSettingsSchema>;

/** The member portal's look — {@link gymMemberPortalSettingsSchema}. */
export type GymMemberPortalSettings = z.infer<typeof gymMemberPortalSettingsSchema>;

/**
 * Body for `POST /gyms/settings/portal-image` — the R2 object `photoKey` of an
 * already-uploaded sign-in photograph, mirroring {@link uploadGymLogoSchema}.
 */
export const uploadGymPortalImageSchema = z.object({
  photoKey: z.string().trim().min(1),
});

/** Validated `POST /gyms/settings/portal-image` body. */
export type UploadGymPortalImageInput = z.infer<typeof uploadGymPortalImageSchema>;

/** Successful `POST /gyms/settings/portal-image` response. */
export interface UploadGymPortalImageResponse {
  loginImageUrl: string;
}

/**
 * Body for `POST /gyms/settings/portal-logo` — the R2 object `photoKey` of an
 * already-uploaded portal wordmark, mirroring {@link uploadGymPortalImageSchema}.
 *
 * A third finalise route rather than a `target` discriminator on one: each of the
 * three writes a different settings field, and a route that took the field name
 * from the body would be one typo away from letting a client aim an upload at a
 * setting nobody meant it for.
 */
export const uploadGymPortalLogoSchema = z.object({
  photoKey: z.string().trim().min(1),
});

/** Validated `POST /gyms/settings/portal-logo` body. */
export type UploadGymPortalLogoInput = z.infer<typeof uploadGymPortalLogoSchema>;

/** Successful `POST /gyms/settings/portal-logo` response. */
export interface UploadGymPortalLogoResponse {
  logoUrl: string;
}

/**
 * Body for `POST /gyms/settings/portal-favicon`: the R2 object `photoKey` of an
 * already-uploaded tab icon. Its own route for the reason the logo has one: each
 * finalise route writes exactly one settings field.
 */
export const uploadGymPortalFaviconSchema = z.object({
  photoKey: z.string().trim().min(1),
});

/** Validated `POST /gyms/settings/portal-favicon` body. */
export type UploadGymPortalFaviconInput = z.infer<typeof uploadGymPortalFaviconSchema>;

/** Successful `POST /gyms/settings/portal-favicon` response. */
export interface UploadGymPortalFaviconResponse {
  faviconUrl: string;
}

/**
 * Locale settings: the default interface `language`, the `currency` member-facing
 * prices render in (ISO-4217 three-letter code), and the `timezone` every
 * displayed time is localised to. Each defaults so a never-configured gym still
 * returns a complete, sensible locale.
 */
export const gymLocaleSchema = z.object({
  language: gymLanguageSchema.default(DEFAULT_LANGUAGE),
  currency: z
    .string()
    .regex(/^[A-Z]{3}$/, 'Currency must be a 3-letter ISO code, e.g. GEL')
    .default(DEFAULT_CURRENCY),
  timezone: z.string().refine(isValidTimeZone, 'Unknown time zone').default(DEFAULT_TIMEZONE),
});

/** The gym's locale settings — {@link gymLocaleSchema}. */
export type GymLocale = z.infer<typeof gymLocaleSchema>;

/** Penalty amount interpretation shared by the cancellation + no-show policies. */
export const penaltyTypeSchema = z.enum(['fixed', 'percentage']);

/** A penalty amount interpretation — a member of {@link penaltyTypeSchema}. */
export type PenaltyType = z.infer<typeof penaltyTypeSchema>;

/** Default penalty interpretation — a flat, fixed amount. */
export const DEFAULT_PENALTY_TYPE: PenaltyType = 'fixed';

/** How a freed waitlist seat is offered: auto-promoted, or held for staff. */
export const waitlistModeSchema = z.enum(['auto', 'manual']);

/** A waitlist-promotion mode — a member of {@link waitlistModeSchema}. */
export type WaitlistMode = z.infer<typeof waitlistModeSchema>;

/** Largest late/no-show/guest/trial money amount a gym can configure. */
export const MAX_PENALTY_AMOUNT = 100_000;

/**
 * Booking + cancellation policy: how the class-booking flow (T5.4–T5.6) behaves
 * for this gym. `cancellationCutoffHours` is the window before an occurrence's
 * start within which a member may no longer release a confirmed seat (T5.6) — `0`
 * disables it (cancel allowed up to the start); leaving a *waitlist* is always
 * permitted regardless, since it holds no seat. The remaining fields deepen the
 * policy for gym-admin parity (T12.16): the late-cancellation `lateCancellation*`
 * penalty applied inside the cutoff, the `bookingWindowDays` a member may book
 * ahead, per-day / per-week booking caps (`0` = unlimited), and how a freed
 * waitlist seat is offered. Every field defaults so a never-configured gym parses
 * to a complete, permissive (cutoff-free, uncapped) policy.
 */
export const gymBookingSettingsSchema = z.object({
  cancellationCutoffHours: z
    .number()
    .int()
    .min(0)
    .max(MAX_CANCELLATION_CUTOFF_HOURS)
    .default(DEFAULT_CANCELLATION_CUTOFF_HOURS),
  lateCancellationPenalty: z.number().min(0).max(MAX_PENALTY_AMOUNT).default(0),
  lateCancellationPenaltyType: penaltyTypeSchema.default(DEFAULT_PENALTY_TYPE),
  bookingWindowDays: z.number().int().min(0).max(365).default(14),
  maxBookingsPerDay: z.number().int().min(0).max(100).default(0),
  maxBookingsPerWeek: z.number().int().min(0).max(500).default(0),
  waitlistMode: waitlistModeSchema.default('auto'),
});

/** The gym's booking + cancellation policy — {@link gymBookingSettingsSchema}. */
export type GymBookingSettings = z.infer<typeof gymBookingSettingsSchema>;

/**
 * Business information shown on receipts, invoices, and the member-portal contact
 * surface. All nullable — an unset field simply isn't rendered. The gym's `name`
 * is the canonical `Gym.name`, surfaced under `brand`, and is not duplicated here.
 */
export const gymBusinessSettingsSchema = z.object({
  address: z.string().trim().max(200).nullable().default(null),
  phone: z.string().trim().max(40).nullable().default(null),
  email: z.string().email().nullable().default(null),
  website: z.string().trim().max(200).nullable().default(null),
});

/** The gym's business information — {@link gymBusinessSettingsSchema}. */
export type GymBusinessSettings = z.infer<typeof gymBusinessSettingsSchema>;

/**
 * No-show policy: the `penalty` for missing a booked class (interpreted by
 * `penaltyType`), the `penaltyDays` it applies for, and the `autoCancelMinutes`
 * grace after a class starts before an un-checked-in booking is released
 * (`0` = never auto-cancel). Config only; defaults impose nothing.
 */
export const gymNoShowSettingsSchema = z.object({
  strikeLimit: z.number().int().min(0).max(50).default(0),
  strikeWindowDays: z.number().int().min(0).max(365).default(0),
  blockDays: z.number().int().min(0).max(365).default(0),
  strikesSince: z.string().datetime().nullable().default(null),
  penalty: z.number().min(0).max(MAX_PENALTY_AMOUNT).default(0),
  penaltyType: penaltyTypeSchema.default(DEFAULT_PENALTY_TYPE),
  penaltyDays: z.number().int().min(0).max(365).default(0),
  autoCancelMinutes: z.number().int().min(0).max(240).default(0),
});

/** The gym's no-show policy — {@link gymNoShowSettingsSchema}. */
export type GymNoShowSettings = z.infer<typeof gymNoShowSettingsSchema>;

/**
 * Membership freeze (pause) policy, read by the freeze flow (T5.x / T8.4) that
 * enforces it: `minFreezeDays` / `maxFreezeDays` bound a single freeze's length
 * (`0` on either means no per-freeze limit at that end), `maxFreezeDaysPerYear`
 * bounds the annual total (`0` = no annual cap), `freezeFee` is charged per
 * freeze, and `requiresApproval` gates member-initiated freezes on staff sign-off.
 * Defaults are permissive so an unconfigured gym imposes no gym-level limit beyond
 * the plan's own allowance.
 */
export const gymFreezeSettingsSchema = z.object({
  minFreezeDays: z.number().int().min(0).max(365).default(0),
  maxFreezeDays: z.number().int().min(0).max(365).default(0),
  maxFreezeDaysPerYear: z.number().int().min(0).max(365).default(0),
  freezeFee: z.number().min(0).max(MAX_PENALTY_AMOUNT).default(0),
  requiresApproval: z.boolean().default(false),
});

/** The gym's freeze policy — {@link gymFreezeSettingsSchema}. */
export type GymFreezeSettings = z.infer<typeof gymFreezeSettingsSchema>;

/**
 * Guest-pass rules: passes granted per member per month (`0` disables guest
 * passes), the `price`, how many `durationDays` a pass is valid, waiver /
 * accompaniment requirements, and a `sameGuestCooldownDays` before the same guest
 * may return.
 */
export const gymGuestPassSettingsSchema = z.object({
  passesPerMonth: z.number().int().min(0).max(100).default(0),
  price: z.number().min(0).max(MAX_PENALTY_AMOUNT).default(0),
  durationDays: z.number().int().min(1).max(30).default(1),
  requiresWaiver: z.boolean().default(true),
  mustBeAccompanied: z.boolean().default(true),
  sameGuestCooldownDays: z.number().int().min(0).max(365).default(0),
});

/** The gym's guest-pass rules — {@link gymGuestPassSettingsSchema}. */
export type GymGuestPassSettings = z.infer<typeof gymGuestPassSettingsSchema>;

/**
 * Trial-membership rules: `durationDays` (`0` disables trials), `price`, whether
 * classes are `includesClasses` and how many `maxClassBookings` may be booked,
 * whether a payment method is `requiresPaymentMethod` up front, and the
 * `conversionDiscountPercent` off the first paid period on conversion.
 */
export const gymTrialSettingsSchema = z.object({
  durationDays: z.number().int().min(0).max(365).default(0),
  price: z.number().min(0).max(MAX_PENALTY_AMOUNT).default(0),
  includesClasses: z.boolean().default(true),
  maxClassBookings: z.number().int().min(0).max(100).default(0),
  requiresPaymentMethod: z.boolean().default(false),
  conversionDiscountPercent: z.number().min(0).max(100).default(0),
});

/** The gym's trial-membership rules — {@link gymTrialSettingsSchema}. */
export type GymTrialSettings = z.infer<typeof gymTrialSettingsSchema>;

/**
 * The free (no-purchase) membership the public join wizard may offer.
 *
 * A gym that wants a way in for someone not ready to buy switches `enabled` on;
 * the join screen then offers a "free account" alongside the paid plans, and
 * choosing it registers the member with **no** plan, order or subscription —
 * exactly the state a walk-in added at the desk without a plan is already in.
 * There is no new membership tier behind this: "free" IS a member with nothing
 * bought yet, which is why enabling it needs no catalogue row.
 *
 * `name` and `description` are the gym's own wording for the offer ("Free
 * account", "Book a tour, browse the schedule"). Both may be blank, in which
 * case the portal falls back to its translated default copy — so a gym can turn
 * the offer on without being made to write marketing to do it.
 *
 * Off by default: a gym that has never opened Settings sells only what it lists.
 */
export const gymFreeAccountSettingsSchema = z.object({
  enabled: z.boolean().default(false),
  name: z.string().trim().max(60).default(''),
  description: z.string().trim().max(240).default(''),
});

/**
 * How the members staff add get into their account. With `personalIdPassword` on,
 * a member added with a phone number and a personal id signs in with those two
 * straight away, until they choose a password of their own. For gyms whose members
 * cannot receive the emailed or texted first-password link. Off by default.
 */
export const gymMemberLoginSettingsSchema = z.object({
  personalIdPassword: z.boolean().default(false),
});

export type GymMemberLoginSettings = z.infer<typeof gymMemberLoginSettingsSchema>;

/**
 * The front desk. With `cardDesk` on, the console's landing page has a card block:
 * staff press entry or exit and the member taps a USB card reader. For gyms without
 * a turnstile. Off by default.
 */
export const gymReceptionSettingsSchema = z.object({
  cardDesk: z.boolean().default(false),
});

export type GymReceptionSettings = z.infer<typeof gymReceptionSettingsSchema>;

/** The gym's free-account offer — {@link gymFreeAccountSettingsSchema}. */
export type GymFreeAccountSettings = z.infer<typeof gymFreeAccountSettingsSchema>;

/** Longest member-terms text a gym can store, per language. */
export const MEMBER_TERMS_MAX_LENGTH = 20_000;

/** One language's terms: trimmed text, or `null` when the gym has written none. */
const memberTermsText = z
  .string()
  .trim()
  .max(MEMBER_TERMS_MAX_LENGTH)
  .transform((value) => (value === '' ? null : value))
  .nullable()
  .default(null);

/**
 * The gym's own terms and conditions for members: cancellation, refunds,
 * freezes, house rules. The join wizard's "I agree" box links to them and the
 * member portal shows them at `/member/terms`.
 *
 * The GYM's text, not FormaCore's: the member contracts with the gym, and the
 * platform's own terms are a separate B2B document. Per language like the join
 * card, so Georgian text is not shown to an English visitor. Plain text; blank
 * lines separate paragraphs.
 */
export const gymMemberTermsSettingsSchema = z.object({
  ka: memberTermsText,
  en: memberTermsText,
});

/** The gym's member terms — {@link gymMemberTermsSettingsSchema}. */
export type GymMemberTermsSettings = z.infer<typeof gymMemberTermsSettingsSchema>;

/**
 * Which inputs the member-create form asks for — the admin-console Add-Member drawer
 * and the POS till's, which are the same form reading this same config.
 *
 * A field that is **on** is shown *and* required; a field that is off is not shown
 * at all. There is no third state where the desk is offered a box it may ignore,
 * because that is the state that produced rosters full of half-filled profiles at
 * gyms that had deliberately switched the field on. {@link requiredIntakeFields}
 * derives the mandatory set (and names the handful of exemptions); the create form
 * and the API both enforce it from there.
 *
 * `name`/`email` are required by `createMemberSchema` regardless, so they default on
 * (the Settings UI warns when they are turned off). `surname` is a UI-only split
 * joined onto `name`. `startDate` is back — off by default — because the public join
 * wizard needs to let a buyer say when their membership begins; when it is off the
 * API still defaults enrolment to today, which is the behaviour that held while the
 * toggle did not exist.
 *
 * The identity and contact fields default **on**: a gym that registers someone
 * without a date of birth, a national id or a next of kin generally wanted them and
 * had no prompt to ask, and the edit form has always shown all of them anyway. A gym
 * that wants a leaner desk turns them off — which is the cheap direction, because
 * chasing a member later for data you never asked for is the expensive one.
 *
 * Still off by default: `medicalNotes` (health data — worth an explicit decision
 * rather than collecting it because a form offered the box), `paymentMethod`, and
 * the `surname` split.
 */
export const gymMemberIntakeSettingsSchema = z.object({
  name: z.boolean().default(true),
  surname: z.boolean().default(false),
  email: z.boolean().default(true),
  phone: z.boolean().default(true),
  gender: z.boolean().default(true),
  dateOfBirth: z.boolean().default(true),
  /**
   * When the membership is to BEGIN, as the member/desk chooses it.
   *
   * Off by default because it is the one intake field that asks a question rather
   * than recording a fact: a gym that enrols people on the spot has no use for it,
   * and the API's "starts today" default is the right answer for them. A gym that
   * pre-sells January memberships in December turns it on, and then
   * {@link gymStartDatePolicySchema} bounds how far ahead the date may land.
   */
  startDate: z.boolean().default(false),
  /**
   * National identity number. Independent of the public join wizard, which always
   * requires one.
   */
  personalId: z.boolean().default(true),
  address: z.boolean().default(true),
  emergencyContact: z.boolean().default(true),
  membershipPlan: z.boolean().default(true),
  paymentMethod: z.boolean().default(false),
  medicalNotes: z.boolean().default(false),
});

/**
 * How far ahead of today a chosen membership `startDate` may land, and whether a
 * past one is accepted at all.
 *
 * A SIBLING of {@link gymMemberIntakeSettingsSchema} rather than a field in it,
 * because that schema is all-boolean by contract (the whole console derives the
 * required set by mapping its keys) and a window is a number. The intake toggle
 * decides whether the date is asked for; this decides which dates are answerable.
 *
 * `maxDaysAhead` is inclusive and counted in whole days in the GYM's time zone,
 * not the visitor's: `0` means today only, `14` means today through a fortnight
 * out. It is capped at a year — past that the date is a guess, not a plan, and
 * the membership it prices has probably changed.
 *
 * `allowPast` is off by default. Backdating an enrolment is a correction, and
 * corrections belong to staff on the member record, not to a self-serve wizard
 * where the only reason to pick last month is to argue about it later.
 */
export const gymStartDatePolicySchema = z.object({
  maxDaysAhead: z.number().int().min(0).max(365).default(14),
  allowPast: z.boolean().default(false),
});

/** The membership start-date window — {@link gymStartDatePolicySchema}. */
export type GymStartDatePolicy = z.infer<typeof gymStartDatePolicySchema>;

/**
 * The inclusive `[min, max]` calendar days a start date may fall on, as
 * `YYYY-MM-DD` strings in the gym's own zone, from its {@link GymStartDatePolicy}.
 *
 * Both ends are produced here, once, so the join wizard's `<input type="date">`
 * bounds, the console's picker and the API's validator cannot drift apart — a
 * date the form offers but the API rejects is the failure this exists to prevent.
 *
 * @param policy  the gym's configured window
 * @param today   today in the gym's zone, `YYYY-MM-DD` (the caller resolves the
 *                zone — this function does no time-zone maths of its own)
 */
export function startDateBounds(
  policy: GymStartDatePolicy,
  today: string,
): { min: string; max: string } {
  const day = 86_400_000;
  const base = Date.parse(`${today}T00:00:00Z`);
  const iso = (ms: number): string => new Date(ms).toISOString().slice(0, 10);
  return {
    // A gym that allows backdating is not thereby allowing ANY past date: the
    // window opens as far back as it reaches forward, which keeps one number in
    // the settings form rather than two that gyms would have to reason about.
    min: policy.allowPast ? iso(base - policy.maxDaysAhead * day) : today,
    max: iso(base + policy.maxDaysAhead * day),
  };
}

/**
 * Whether `value` (a `YYYY-MM-DD` day) is an acceptable start date under `policy`,
 * given `today` in the gym's zone. Non-dates are rejected rather than coerced.
 */
export function isStartDateWithinPolicy(
  value: string,
  policy: GymStartDatePolicy,
  today: string,
): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || Number.isNaN(Date.parse(`${value}T00:00:00Z`))) {
    return false;
  }
  const { min, max } = startDateBounds(policy, today);
  return value >= min && value <= max;
}

/** The Add-Member drawer field-visibility config — {@link gymMemberIntakeSettingsSchema}. */
export type GymMemberIntakeSettings = z.infer<typeof gymMemberIntakeSettingsSchema>;

/** One member-intake toggle — a key of {@link gymMemberIntakeSettingsSchema}. */
export type MemberIntakeField = keyof GymMemberIntakeSettings;

/**
 * The intake toggles that are visibility-only: switching them on shows the input
 * but never makes it mandatory.
 *
 * `name` because {@link createMemberSchema} already requires it. `email` because
 * the desk may add a member without one (they sign in by phone), so the toggle
 * only decides whether the form offers the box. `membershipPlan` and
 * `paymentMethod` because both live in the enrolment block the POS till hides
 * structurally (at the till the enrolment *is* the cart), so requiring a field
 * its operator cannot see would make creating a walk-in impossible — and "no plan
 * yet" is a legitimate state for one anyway.
 */
const ALWAYS_OPTIONAL_INTAKE_FIELDS = [
  'name',
  'email',
  'membershipPlan',
  'paymentMethod',
] as const satisfies readonly MemberIntakeField[];

/**
 * Which fields a member-create must actually supply, given the gym's toggles.
 *
 * This is the single statement of the "on means required" policy: the admin form
 * marks these inputs required and the API rejects a create that omits one, both
 * by calling this — so the console and the server can never drift into disagreeing
 * about what the gym asked for.
 *
 * `surname` is included, but only the browser can act on it: the form joins it
 * onto `name` before the request is sent, so by the time the API sees the payload
 * there is no separate surname left to check.
 */
export function requiredIntakeFields(intake: GymMemberIntakeSettings): MemberIntakeField[] {
  return (Object.keys(intake) as MemberIntakeField[]).filter(
    (field) =>
      intake[field] &&
      !(ALWAYS_OPTIONAL_INTAKE_FIELDS as readonly MemberIntakeField[]).includes(field),
  );
}

/**
 * What the staff page shows — which roster columns, and which blocks of the page
 * itself.
 *
 * Unlike {@link gymMemberIntakeSettingsSchema}, nothing here is made mandatory:
 * these are display choices, not data-collection policy. On shows it, off hides it.
 *
 * Every default reproduces the page as it stands, so a gym that never opens this
 * screen sees no change. That is why the four fields the roster already carries but
 * has never rendered (`location`, `email`, `phone`, `joined`) start **off** despite
 * the data being there — surfacing them is the gym's decision, not an upgrade
 * applied to everyone.
 *
 * First name has no toggle. It is the row's identity and its click target; a roster
 * of anonymous rows is not a leaner roster.
 */
export const gymStaffDirectorySettingsSchema = z.object({
  // -- Roster columns --
  lastName: z.boolean().default(true),
  role: z.boolean().default(true),
  status: z.boolean().default(true),
  location: z.boolean().default(false),
  email: z.boolean().default(false),
  phone: z.boolean().default(false),
  joined: z.boolean().default(false),
  // -- Page blocks --
  whosWorking: z.boolean().default(true),
  roles: z.boolean().default(true),
});

/** The staff-page display config — {@link gymStaffDirectorySettingsSchema}. */
export type GymStaffDirectorySettings = z.infer<typeof gymStaffDirectorySettingsSchema>;

/** One staff-page toggle — a key of {@link gymStaffDirectorySettingsSchema}. */
export type StaffDirectoryField = keyof GymStaffDirectorySettings;

/**
 * The toggles that add a column to the roster, in the order they appear after the
 * always-present first-name column.
 */
export const STAFF_COLUMN_FIELDS = [
  'lastName',
  'role',
  'location',
  'email',
  'phone',
  'status',
  'joined',
] as const satisfies readonly StaffDirectoryField[];

/**
 * The toggles that add a block to the page: the "who's working now" card first
 * (it sits above the tabs), then the tabs in the order they are offered.
 */
export const STAFF_SECTION_FIELDS = [
  'whosWorking',
  'roles',
] as const satisfies readonly StaffDirectoryField[];

/**
 * Which reports the Reports hub offers.
 *
 * Every key is one entry of `REPORT_KEYS`; switching it off removes that report
 * from the hub's tabs and chips. It does NOT revoke access — the preview and
 * export routes keep serving a disabled report to anyone holding
 * `Permission.ReportView`, so a bookmarked link and a scheduled export both keep
 * working. Hiding a card is housekeeping; withholding a report is a permission,
 * and a toggle that half-enforced access would be worse than one that plainly
 * does not.
 *
 * All default **on**: the catalogue is the product's own list, so a gym that
 * never opens Settings sees exactly what it saw before this existed.
 *
 * Keys are the report keys verbatim rather than camel-cased, so the drift test
 * can compare this object's keys against `REPORT_KEYS` directly.
 */
export const gymReportsSettingsSchema = z.object({
  // Sales
  'sales-summary': z.boolean().default(true),
  'sales-by-payment-method': z.boolean().default(true),
  'plan-performance': z.boolean().default(true),
  'sales-by-staff': z.boolean().default(true),
  'discounts-and-promotions': z.boolean().default(true),
  'refunds-detail': z.boolean().default(true),
  'pos-transaction-log': z.boolean().default(true),
  'sales-transactions': z.boolean().default(true),
  'daily-reconciliation': z.boolean().default(true),
  // Members
  'membership-movement': z.boolean().default(true),
  'retention-and-churn': z.boolean().default(true),
  'members-at-risk': z.boolean().default(true),
  'expiring-memberships': z.boolean().default(true),
  'member-roster': z.boolean().default(true),
  'member-check-in-log': z.boolean().default(true),
  'upcoming-occasions': z.boolean().default(true),
  // Revenue
  'revenue-summary': z.boolean().default(true),
  'revenue-by-channel': z.boolean().default(true),
  'revenue-by-location': z.boolean().default(true),
  'revenue-by-payment-method': z.boolean().default(true),
  'outstanding-invoices': z.boolean().default(true),
  'projected-revenue': z.boolean().default(true),
  'refunds-accounting': z.boolean().default(true),
  // Products
  'product-sales': z.boolean().default(true),
  'product-sales-detail': z.boolean().default(true),
  'stock-inventory': z.boolean().default(true),
  'stock-movements': z.boolean().default(true),
  // Classes
  'attendance-by-class': z.boolean().default(true),
  'class-utilization': z.boolean().default(true),
  'class-cancellations': z.boolean().default(true),
  'waitlist-demand': z.boolean().default(true),
  'pt-sessions': z.boolean().default(true),
  'credit-usage': z.boolean().default(true),
  'no-show-rate': z.boolean().default(true),
  // Staff
  'trainer-activity': z.boolean().default(true),
  'trainer-activity-detail': z.boolean().default(true),
  'trainer-performance': z.boolean().default(true),
  'trainer-sales': z.boolean().default(true),
  'trainer-sales-detail': z.boolean().default(true),
  'staff-schedule': z.boolean().default(true),
  'audit-log': z.boolean().default(true),
});

/** The report visibility config — {@link gymReportsSettingsSchema}. */
export type GymReportsSettings = z.infer<typeof gymReportsSettingsSchema>;

/** One report toggle — a key of {@link GymReportsSettings}. */
export type ReportToggle = keyof GymReportsSettings;

/** Which payment methods the POS + checkout accept. */
export const gymPaymentMethodsSchema = z.object({
  acceptCash: z.boolean().default(true),
  acceptCard: z.boolean().default(true),
  acceptPrepaidCredits: z.boolean().default(true),
  // Off by default: a transfer has to be checked against the bank before the
  // sale is real, and a gym that does not do that at the desk should not see
  // the button.
  acceptBankTransfer: z.boolean().default(false),
});

/** The gym's accepted payment methods — {@link gymPaymentMethodsSchema}. */
export type GymPaymentMethods = z.infer<typeof gymPaymentMethodsSchema>;

/**
 * Which toggle governs each settlement method.
 *
 * `acceptPrepaidCredits` maps to `member_account`: the balance a member pays from
 * *is* their account, so the setting and the till's third button are one policy
 * wearing two names. Written as a total record so adding a settlement method to
 * {@link paymentMethodSchema} fails to compile until it is given a toggle, rather
 * than silently defaulting to "always accepted".
 */
const PAYMENT_METHOD_TOGGLES = {
  cash: 'acceptCash',
  card: 'acceptCard',
  bank_transfer: 'acceptBankTransfer',
  member_account: 'acceptPrepaidCredits',
} as const satisfies Record<PaymentMethod, keyof GymPaymentMethods>;

/**
 * The settlement methods this gym accepts, in the till's display order.
 *
 * The single statement of the "a switched-off method cannot be used" policy: the
 * POS renders exactly these buttons and the API refuses a sale settled with
 * anything outside them, both by calling this — so the screen and the server can
 * never disagree about what the gym accepts.
 */
export function enabledPaymentMethods(payments: GymPaymentMethods): PaymentMethod[] {
  return paymentMethodSchema.options.filter((method) => payments[PAYMENT_METHOD_TOGGLES[method]]);
}

/** Whether this gym accepts `method` — {@link enabledPaymentMethods} for one method. */
export function isPaymentMethodEnabled(
  payments: GymPaymentMethods,
  method: PaymentMethod,
): boolean {
  return payments[PAYMENT_METHOD_TOGGLES[method]];
}

/** How invoice numbers are composed. */
export const invoiceNumberFormatSchema = z.enum([
  'prefix-number',
  'prefix-year-number',
  'year-number',
]);

/** An invoice-number composition — a member of {@link invoiceNumberFormatSchema}. */
export type InvoiceNumberFormat = z.infer<typeof invoiceNumberFormatSchema>;

/**
 * Invoice numbering: the `prefix`, the first sequence `startNumber`, and the
 * composed `format`.
 *
 * The default is the short, readable run `INV-01`, `INV-02` … `INV-99`,
 * `INV-100`: one gym-wide sequence from 1 that never restarts, so a member's
 * invoices read as a plain count. A gym that wants the year in its references
 * (or another start) picks that under Settings → Invoicing.
 */
export const gymInvoiceSettingsSchema = z.object({
  prefix: z.string().trim().max(10).default('INV'),
  startNumber: z.number().int().min(1).max(1_000_000_000).default(1),
  format: invoiceNumberFormatSchema.default('prefix-number'),
});

/** The gym's invoice settings — {@link gymInvoiceSettingsSchema}. */
export type GymInvoiceSettings = z.infer<typeof gymInvoiceSettingsSchema>;

/** Digits the sequence number is zero-padded to (`01`, `42`, `99`, then `100`). */
export const INVOICE_SEQ_PAD_WIDTH = 2;

/** The composition an invoice reference is built from — prefix + shape. */
export type InvoiceNumbering = Pick<GymInvoiceSettings, 'prefix' | 'format'>;

/** The composition used when a caller states none — the shape that predates the setting. */
const DEFAULT_NUMBERING: InvoiceNumbering = { prefix: '', format: 'year-number' };

/**
 * Compose an invoice reference from its fiscal `year`, its sequence number `seq`, and
 * the gym's chosen shape: `"INV-01"`, `"INV-2026-01"`, or `"2026-01"`.
 *
 * The single statement of the numbering rule: the settings screen previews the next
 * reference with it and the API stamps the minted invoice with it, so the sample a
 * gym is shown is the number it actually gets. (The atomic allocation of `seq` is a
 * database concern and stays in the API's `InvoiceService`; this half is pure.)
 *
 * `seq` is 1-based and zero-padded to {@link INVOICE_SEQ_PAD_WIDTH} digits; a `seq`
 * that outgrows the pad width (≥ 100) renders at its natural width rather than
 * truncating, so the reference stays unique and monotonic. A blank prefix contributes
 * no segment at all rather than a leading dash.
 *
 * `numbering` defaults to the bare `"<year>-<seq>"` produced before the setting was
 * honoured — the shape every invoice minted until then already carries.
 */
export function formatInvoiceNumber(
  year: number,
  seq: number,
  numbering: InvoiceNumbering = DEFAULT_NUMBERING,
): string {
  const padded = String(seq).padStart(INVOICE_SEQ_PAD_WIDTH, '0');
  const prefix = numbering.prefix.trim();
  const segments =
    numbering.format === 'year-number'
      ? [String(year), padded]
      : numbering.format === 'prefix-number'
        ? [prefix, padded]
        : [prefix, String(year), padded];
  return segments.filter((segment) => segment.length > 0).join('-');
}

/**
 * Whether a reference built with `numbering` carries its fiscal year.
 *
 * The sequence counter is partitioned by fiscal year so each January starts fresh —
 * but a shape with no year in it would then hand out `"INV-1000"` a second time and
 * collide with this year's. The mint site uses this to pick the counter bucket:
 * per-year for the year-bearing shapes, one continuous gym-wide bucket for the shape
 * without.
 */
export function invoiceNumberCarriesYear(numbering: InvoiceNumbering): boolean {
  return numbering.format !== 'prefix-number';
}

/** Receipt delivery channels. */
export const gymReceiptSettingsSchema = z.object({
  emailEnabled: z.boolean().default(true),
  printEnabled: z.boolean().default(false),
});

/** The gym's receipt settings — {@link gymReceiptSettingsSchema}. */
export type GymReceiptSettings = z.infer<typeof gymReceiptSettingsSchema>;

/**
 * The complete settings blob as stored in `Gym.settings`. Every section defaults,
 * so a bare `{}` (a gym that has never opened the settings page) parses to a full,
 * sensible default — the API always reads and returns a complete object so the
 * form never has to guess at missing fields.
 */
export const gymShopSettingsSchema = z.object({
  memberDiscountPercent: z.number().int().min(0).max(90).default(0),
});

export const gymSettingsStoredSchema = z.object({
  shop: gymShopSettingsSchema.default({}),
  brand: gymBrandSettingsSchema.default({}),
  business: gymBusinessSettingsSchema.default({}),
  locale: gymLocaleSchema.default({}),
  hours: weeklyHoursSchema.default({}),
  booking: gymBookingSettingsSchema.default({}),
  noShow: gymNoShowSettingsSchema.default({}),
  freeze: gymFreezeSettingsSchema.default({}),
  guestPass: gymGuestPassSettingsSchema.default({}),
  trial: gymTrialSettingsSchema.default({}),
  freeAccount: gymFreeAccountSettingsSchema.default({}),
  memberLogin: gymMemberLoginSettingsSchema.default({}),
  reception: gymReceptionSettingsSchema.default({}),
  memberTerms: gymMemberTermsSettingsSchema.default({}),
  memberIntake: gymMemberIntakeSettingsSchema.default({}),
  startDatePolicy: gymStartDatePolicySchema.default({}),
  memberPortal: gymMemberPortalSettingsSchema.default({}),
  console: gymConsoleSettingsSchema.default({}),
  staffDirectory: gymStaffDirectorySettingsSchema.default({}),
  reports: gymReportsSettingsSchema.default({}),
  payments: gymPaymentMethodsSchema.default({}),
  invoice: gymInvoiceSettingsSchema.default({}),
  receipt: gymReceiptSettingsSchema.default({}),
  permissions: gymRolePermissionsSettingsSchema.default({}),
});

/** The stored settings blob — {@link gymSettingsStoredSchema}. */
export type GymSettingsStored = z.infer<typeof gymSettingsStoredSchema>;

/** The brand as the API returns it — the stored fields plus the gym's `name`. */
export interface GymBrand extends GymBrandSettings {
  /** The gym's display name (its canonical `Gym.name`). */
  name: string;
}

/**
 * The full gym settings as `GET /gyms/settings` returns them: the stored
 * brand/locale/hours/policies, with the gym's `name` folded into `brand`.
 */
export interface GymSettings {
  shop?: z.infer<typeof gymShopSettingsSchema>;
  brand: GymBrand;
  business: GymBusinessSettings;
  locale: GymLocale;
  hours: WeeklyHours;
  booking: GymBookingSettings;
  noShow: GymNoShowSettings;
  freeze: GymFreezeSettings;
  guestPass: GymGuestPassSettings;
  trial: GymTrialSettings;
  freeAccount: GymFreeAccountSettings;
  memberLogin: GymMemberLoginSettings;
  reception: GymReceptionSettings;
  memberTerms: GymMemberTermsSettings;
  memberIntake: GymMemberIntakeSettings;
  startDatePolicy: GymStartDatePolicy;
  memberPortal: GymMemberPortalSettings;
  console: GymConsoleSettings;
  staffDirectory: GymStaffDirectorySettings;
  reports: GymReportsSettings;
  payments: GymPaymentMethods;
  invoice: GymInvoiceSettings;
  receipt: GymReceiptSettings;
  permissions: GymRolePermissionsSettings;
}

/** Successful `GET /gyms/settings` response. */
export type GetGymSettingsResponse = GymSettings;

/**
 * Body for `PATCH /gyms/settings` — a partial update. Any section may be omitted;
 * within a provided section, any field may be omitted, and only the supplied
 * fields are changed (hours, when present, replaces the whole week, since the
 * form always sends the complete seven-day grid). `brand.name` writes through to
 * the gym's canonical `Gym.name`. Unknown keys are rejected so a client typo
 * surfaces as a `400` rather than being silently dropped.
 */
export const updateGymSettingsSchema = z
  .object({
    shop: gymShopSettingsSchema.partial().strict().optional(),
    brand: z
      .object({
        name: z.string().trim().min(1).max(100).optional(),
        logoUrl: z.string().url().nullable().optional(),
        primaryColor: z.string().regex(HEX_COLOR_PATTERN, HEX_COLOR_MESSAGE).optional(),
        secondaryColor: z.string().regex(HEX_COLOR_PATTERN, HEX_COLOR_MESSAGE).optional(),
      })
      .strict()
      .optional(),
    business: gymBusinessSettingsSchema.partial().strict().optional(),
    locale: z
      .object({
        language: gymLanguageSchema.optional(),
        currency: z
          .string()
          .regex(/^[A-Z]{3}$/, 'Currency must be a 3-letter ISO code, e.g. GEL')
          .optional(),
        timezone: z.string().refine(isValidTimeZone, 'Unknown time zone').optional(),
      })
      .strict()
      .optional(),
    hours: weeklyHoursSchema.optional(),
    booking: gymBookingSettingsSchema.partial().strict().optional(),
    noShow: gymNoShowSettingsSchema.omit({ strikesSince: true }).partial().strict().optional(),
    freeze: gymFreezeSettingsSchema.partial().strict().optional(),
    guestPass: gymGuestPassSettingsSchema.partial().strict().optional(),
    trial: gymTrialSettingsSchema.partial().strict().optional(),
    freeAccount: gymFreeAccountSettingsSchema.partial().strict().optional(),
    memberLogin: gymMemberLoginSettingsSchema.partial().strict().optional(),
    reception: gymReceptionSettingsSchema.partial().strict().optional(),
    memberTerms: gymMemberTermsSettingsSchema.partial().strict().optional(),
    memberIntake: gymMemberIntakeSettingsSchema.partial().strict().optional(),
    startDatePolicy: gymStartDatePolicySchema.partial().strict().optional(),
    memberPortal: gymMemberPortalSettingsSchema.partial().strict().optional(),
    console: gymConsoleSettingsSchema.partial().strict().optional(),
    staffDirectory: gymStaffDirectorySettingsSchema.partial().strict().optional(),
    reports: gymReportsSettingsSchema.partial().strict().optional(),
    payments: gymPaymentMethodsSchema.partial().strict().optional(),
    invoice: gymInvoiceSettingsSchema.partial().strict().optional(),
    receipt: gymReceiptSettingsSchema.partial().strict().optional(),
    permissions: updateGymRolePermissionsSchema.optional(),
  })
  .strict();

/** Validated `PATCH /gyms/settings` body — {@link updateGymSettingsSchema}. */
export type UpdateGymSettingsInput = z.infer<typeof updateGymSettingsSchema>;

const classRulesBookingSchema = gymBookingSettingsSchema.pick({ cancellationCutoffHours: true });
const classRulesNoShowSchema = gymNoShowSettingsSchema.pick({
  strikeLimit: true,
  strikeWindowDays: true,
  blockDays: true,
});

/**
 * The class-booking rules slice of the gym settings (`GET /gyms/class-rules`):
 * the cancellation cutoff and the no-show block rule. Served on its own route so
 * the people who run classes (`ClassWrite`, e.g. a MANAGER) can tune them without
 * the owner-only `GymManage` that guards the rest of the settings.
 */
export const classRulesSchema = z.object({
  booking: classRulesBookingSchema,
  noShow: classRulesNoShowSchema,
});

/** The class-booking rules — {@link classRulesSchema}. */
export type ClassRules = z.infer<typeof classRulesSchema>;

/** Body for `PATCH /gyms/class-rules`: a partial update of {@link classRulesSchema}. */
export const updateClassRulesSchema = z
  .object({
    booking: classRulesBookingSchema.partial().strict().optional(),
    noShow: classRulesNoShowSchema.partial().strict().optional(),
  })
  .strict();

/** Validated `PATCH /gyms/class-rules` body — {@link updateClassRulesSchema}. */
export type UpdateClassRulesInput = z.infer<typeof updateClassRulesSchema>;

/**
 * What the Add-Member form needs from the gym's settings (`GET /gyms/member-intake`):
 * which fields to ask for, the start-date window policy and the gym's time zone
 * that window is anchored on. Served on its own route, guarded by `MemberWrite`,
 * because the staff who register members (receptionists, managers) do not hold
 * the owner-only `GymManage` — without it their form silently fell back to the
 * schema defaults and ignored Settings → Membership.
 */
export interface MemberIntakeSettingsResponse {
  memberIntake: GymMemberIntakeSettings;
  startDatePolicy: GymStartDatePolicy;
  timezone: string;
  /** Members sign in with phone + personal id (Settings → Membership → member login). */
  personalIdPassword: boolean;
  /** The landing page offers the card entry/exit block (Settings → Membership → card desk). */
  cardDesk: boolean;
}

/** Successful `PATCH /gyms/settings` response — the full, updated settings. */
export type UpdateGymSettingsResponse = GymSettings;

/**
 * Body for `POST /gyms/settings/logo` — the R2 object `photoKey` of an
 * already-uploaded logo. The API turns it into a public URL, stores it as the
 * brand's `logoUrl`, and echoes the URL back.
 */
export const uploadGymLogoSchema = z.object({
  photoKey: z.string().trim().min(1),
});

/** Validated `POST /gyms/settings/logo` body — {@link uploadGymLogoSchema}. */
export type UploadGymLogoInput = z.infer<typeof uploadGymLogoSchema>;

/** Successful `POST /gyms/settings/logo` response. */
export interface UploadGymLogoResponse {
  logoUrl: string;
}

/**
 * The public-facing brand a visitor's tenant lookup (`GET /gyms/by-subdomain`)
 * surfaces — the name plus the renderable brand assets, never the private locale
 * or business settings.
 */
export interface GymPublicBrand {
  name: string;
  logoUrl: string | null;
  primaryColor: string;
  secondaryColor: string;
}

/**
 * The gym's public contact details — the address, phone, email and website a
 * member is meant to reach it on. Exactly the {@link GymBusinessSettings} the
 * staff console fills in under Settings → Business info; every field is nullable
 * and an unset one is simply not rendered.
 *
 * Public on purpose, and only these four: they are the details a gym prints on
 * its own door. The rest of the settings blob (locale, sender addresses, every
 * policy) never leaves the authenticated surface.
 */
export type GymPublicContact = GymBusinessSettings;

/**
 * Project a gym's raw stored settings to its {@link GymPublicContact}. Tolerates a
 * `null` / legacy / hand-edited value by falling back to the schema defaults, so
 * the caller always gets four fields and never has to null-check the container.
 */
export function gymPublicContact(rawSettings: unknown): GymPublicContact {
  return gymSettingsStoredSchema.parse(rawSettings ?? {}).business;
}

/**
 * The IANA time zone a gym's wall-clock times are read in, out of its raw stored
 * settings, falling back to {@link DEFAULT_TIMEZONE}.
 *
 * Public on purpose. Every class time the portal shows is an instant that has to
 * be rendered in the GYM's zone, not the viewer's: a member checking tomorrow's
 * schedule from another country must see the hour they will actually turn up at,
 * and the gym's own staff must see the hour they teach. The instant alone cannot
 * say which that is — only this can.
 */
export function gymPublicTimezone(rawSettings: unknown): string {
  return gymSettingsStoredSchema.parse(rawSettings ?? {}).locale.timezone;
}

/**
 * Project a gym's raw stored settings to its {@link GymFreeAccountSettings}.
 *
 * Public on purpose — the join wizard is browsed signed out and has to know
 * whether this gym offers a free way in *before* anyone has an account. Only the
 * offer itself crosses: whether it is on and the gym's wording for it. Tolerates
 * a `null` / legacy value by falling back to the schema defaults, so the caller
 * never has to null-check the container; the default is "off".
 */
export function gymPublicFreeAccount(rawSettings: unknown): GymFreeAccountSettings {
  return gymSettingsStoredSchema.parse(rawSettings ?? {}).freeAccount;
}

/**
 * Project a gym's raw stored settings to its {@link GymMemberTermsSettings}.
 *
 * Public on purpose: a visitor agrees to these before they have an account, so
 * they must be readable signed out.
 */
export function gymPublicMemberTerms(rawSettings: unknown): GymMemberTermsSettings {
  return gymSettingsStoredSchema.parse(rawSettings ?? {}).memberTerms;
}

/** Successful `GET /gyms/by-subdomain/:slug/terms` response. */
export type GymMemberTermsResponse = GymMemberTermsSettings;

/**
 * Project a gym's raw stored settings to its {@link GymMemberIntakeSettings}.
 *
 * Public on purpose, and the reason the public join wizard can honour the same
 * Settings → Membership switches the staff console's Add-Member drawer does: the
 * visitor filling in the join form has no session, so the only way the form can
 * know which fields this gym asks for is to be told alongside the catalogue.
 *
 * It leaks nothing a visitor cannot already see by looking at the form. Tolerates
 * a `null` / legacy value by falling back to the schema defaults.
 */
export function gymPublicMemberIntake(rawSettings: unknown): GymMemberIntakeSettings {
  return gymSettingsStoredSchema.parse(rawSettings ?? {}).memberIntake;
}

/**
 * Project a gym's raw stored settings to its {@link GymMemberPortalSettings}.
 *
 * Public on purpose: this IS the public site's skin, and the sign-in screen has to
 * paint it before anyone has a session. It carries a photograph URL and two hex
 * colours — nothing a visitor cannot read off the rendered page.
 */
export function gymPublicMemberPortal(rawSettings: unknown): GymMemberPortalSettings {
  return gymSettingsStoredSchema.parse(rawSettings ?? {}).memberPortal;
}

/**
 * Project a gym's raw stored settings to its {@link GymStartDatePolicy}.
 *
 * Public on purpose, for the same reason {@link gymPublicMemberIntake} is: the
 * signed-out join wizard renders the start-date picker and must bound it to the
 * days the API will actually accept.
 */
export function gymPublicStartDatePolicy(rawSettings: unknown): GymStartDatePolicy {
  return gymSettingsStoredSchema.parse(rawSettings ?? {}).startDatePolicy;
}

/**
 * The member portal's resolved skin — {@link GymMemberPortalSettings} with each
 * `null` colour replaced by the brand's, so a consumer renders one complete set of
 * values and never has to know which layer answered.
 *
 * `logoUrl` is resolved the same way but stays nullable, because the chain has a
 * third link the API cannot supply: `null` here means "no tenant mark at all", and
 * the portal answers it with the bundled FormaCore wordmark it ships. A URL never
 * crosses the wire for that fallback — the file is in `apps/web/public`, and
 * naming it here would put a member-app asset path in a shared contract.
 */
export interface GymPortalTheme {
  loginImageUrl: string | null;
  logoUrl: string | null;
  /** The logo's size preset (`memberPortal.logoSize`). */
  logoSize: PortalLogoSize;
  /**
   * The tab icon the gym uploaded, or `null`. Not resolved against anything: the
   * member site falls back to `logoUrl` and then to its bundled icon itself.
   */
  faviconUrl: string | null;
  primaryColor: string;
  /**
   * The colour the gym set under Settings → Member portal itself, or `null` when
   * `primaryColor` above is the brand's standing in. Carried alongside the
   * resolved value because the member site needs the distinction the resolution
   * erases: a gym that never chose keeps the shipped palette, and a gym that
   * chose exactly its brand colour gets it — the two were indistinguishable by
   * comparison alone.
   */
  chosenPrimaryColor: string | null;
  /**
   * The sign-in screen's join card, as stored: `null` lines are the portal's
   * own translations, which only the member app has, so they are resolved there.
   */
  joinCard: GymJoinCardSettings;
  /**
   * The staff console's colour (`console.primaryColor`), or `null` for the
   * default. Carried on this public theme so every staff role, not just the owner
   * who can read settings, sees the console in the colour the owner chose. It is
   * a hex, nothing a visitor could not read off the console itself.
   */
  consolePrimaryColor: string | null;
}

/**
 * Resolve the portal skin against the brand: a colour the gym never set on the
 * portal falls through to the brand's, which itself defaults to the platform
 * palette. The result is always renderable.
 *
 * `logoUrl` falls through the same way — `memberPortal.logoUrl ?? brand.logoUrl` —
 * and may still come out `null`, which is the "gym has uploaded no mark anywhere"
 * case the portal renders its bundled wordmark for.
 */
export function gymPortalTheme(rawSettings: unknown): GymPortalTheme {
  const stored = gymSettingsStoredSchema.parse(rawSettings ?? {});
  return {
    loginImageUrl: stored.memberPortal.loginImageUrl,
    logoUrl: stored.memberPortal.logoUrl ?? stored.brand.logoUrl,
    logoSize: stored.memberPortal.logoSize,
    faviconUrl: stored.memberPortal.faviconUrl,
    primaryColor: stored.memberPortal.primaryColor ?? stored.brand.primaryColor,
    chosenPrimaryColor: stored.memberPortal.primaryColor,
    joinCard: stored.memberPortal.joinCard,
    consolePrimaryColor: stored.console.primaryColor,
  };
}

/**
 * Project a gym's `name` + raw stored settings to its public {@link GymPublicBrand}.
 * Tolerates a `null`/legacy/hand-edited settings value by falling back to the
 * schema defaults, so the public lookup always has a complete, renderable brand.
 */
export function gymPublicBrand(name: string, rawSettings: unknown): GymPublicBrand {
  const stored = gymSettingsStoredSchema.parse(rawSettings ?? {});
  return {
    name,
    logoUrl: stored.brand.logoUrl,
    primaryColor: stored.brand.primaryColor,
    secondaryColor: stored.brand.secondaryColor,
  };
}

export function isNoShowBlockRuleActive(
  rule: Pick<GymNoShowSettings, 'strikeLimit' | 'strikeWindowDays' | 'blockDays'>,
): boolean {
  return rule.strikeLimit > 0 && rule.strikeWindowDays > 0 && rule.blockDays > 0;
}
