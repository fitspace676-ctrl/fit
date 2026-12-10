// @fit/types — authentication contracts.
//
// Single source of truth for the shapes crossing the API boundary for auth
// flows: the API validates inbound bodies with these Zod schemas and the web /
// mobile clients reuse the inferred types so request/response shapes never
// drift between sender and receiver.

import { z } from 'zod';

/** Minimum password length enforced everywhere a password is set. */
export const PASSWORD_MIN_LENGTH = 8;
/**
 * Upper bound on password length. argon2 hashes the raw input, so an
 * unbounded password is a cheap denial-of-service vector (hashing megabytes of
 * input). 256 is comfortably above any real passphrase.
 */
export const PASSWORD_MAX_LENGTH = 256;

/**
 * Body for `POST /auth/register`. Email is lower-cased and trimmed so a single
 * identity can't be registered twice under differing case; the password is only
 * length-bounded (composition rules add friction without much security).
 */
/**
 * An optional staff-invite token (T4.7) carried through registration and login.
 * When present and matching a live invitation for the same address, completing
 * the flow redeems it — creating the gym-staff `GymMember` with the invited role.
 * An absent / unknown / expired token is simply ignored, so a normal sign-up or
 * sign-in is unaffected; the token is therefore never a credential, only context.
 */
export const inviteTokenSchema = z.string().trim().min(1).max(128).optional();

export const registerSchema = z.object({
  email: z.string().trim().toLowerCase().email(),
  password: z.string().min(PASSWORD_MIN_LENGTH).max(PASSWORD_MAX_LENGTH),
  name: z.string().trim().min(1).max(100),
  inviteToken: inviteTokenSchema,
  gymSlug: z.string().trim().toLowerCase().min(1).max(63).optional(),
});

export type RegisterInput = z.infer<typeof registerSchema>;

/** Query for `GET /auth/verify`. */
export const verifyEmailSchema = z.object({
  token: z.string().trim().min(1),
});

export type VerifyEmailInput = z.infer<typeof verifyEmailSchema>;

/** Query for `GET /auth/accept-invite` — the single-use token from the emailed link. */
export const acceptInviteSchema = z.object({
  token: z.string().trim().min(1),
});

export type AcceptInviteInput = z.infer<typeof acceptInviteSchema>;

/**
 * The tenant a session-issuing call asks to be scoped to — optional context, not
 * a credential. When the sign-in happens on a tenant subdomain (`<slug>.fit.ge`)
 * the client forwards that slug so the issued session binds to *that* gym rather
 * than the user's earliest-joined "primary" one. It is held only to loose
 * DNS-label shape (the real authority is whether the user actually has a
 * membership in the named gym); a slug the user doesn't belong to at all is
 * refused with `403 NOT_A_MEMBER` ({@link NOT_A_MEMBER_CODE}), so a crafted value
 * can never escalate scope — nor land a session for another gym on this one. The full {@link gymSlugSchema} lives in `./gyms`, but is
 * re-derived loosely here to avoid an import cycle.
 *
 * Shared by every flow that mints a session on a subdomain — password login and
 * both OAuth providers — so "which gym did I sign in on?" is one contract rather
 * than one per provider.
 */
export const sessionGymSlugSchema = z.string().trim().toLowerCase().min(1).max(63).optional();

/**
 * Which of a gym's two separate sets of accounts a call is about.
 *
 * A gym has **staff accounts** (the people who run it: owner, managers,
 * receptionists, trainers — they sign in to the admin console) and **member
 * accounts** (its customers — the member portal and the mobile app). The two sets
 * are independent: the same e-mail address may hold one of each in the same gym,
 * with its own password, name and sessions, and neither can open the other's
 * app. Accounts are also separate per gym: the same address at two gyms is two
 * unrelated accounts.
 *
 * The admin console sends `staff`; the member portal and the mobile app send
 * `member`. A client that sends nothing (a build from before the split) is
 * matched against the gym's member account first and its staff account second.
 */
export const accountAudienceSchema = z.enum(['staff', 'member']);

export type AccountAudience = z.infer<typeof accountAudienceSchema>;

/**
 * The key two phone numbers are compared by at sign-in: the last nine digits,
 * or `null` when there are fewer than nine. Numbers are stored as the gym typed
 * them (`599 12 34 56`, `+995599123456`, `0599-123456`), so the country prefix,
 * the trunk `0` and the punctuation all have to drop out before two spellings
 * of one number agree. Nine is the length of a national number here.
 *
 * The API's lookup computes the same key in SQL (see the
 * `phone_login_key` indexes), so the two must change together.
 */
export function phoneLoginKey(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const digits = raw.replace(/\D/g, '');
  return digits.length >= 9 ? digits.slice(-9) : null;
}

/** A phone number as a sign-in identifier: digits and the usual punctuation only. */
const loginPhoneSchema = z
  .string()
  .trim()
  .max(32)
  .regex(/^\+?[\d\s().-]+$/, 'A valid phone number is required')
  .refine((value) => {
    const digits = value.replace(/\D/g, '');
    return digits.length >= 9 && digits.length <= 15;
  }, 'A valid phone number is required');

/**
 * Body for `POST /auth/login`: a password, and the account's e-mail address
 * **or** its phone number — exactly one of the two (see
 * {@link loginRequestSchema}, which enforces that; this object stays a plain
 * one so its fields can be reused).
 *
 * Email is normalised the same way registration normalises it so the lookup
 * matches the stored row. A phone is matched by {@link phoneLoginKey} against
 * the number on the account, in whatever spelling it was saved. The password is
 * only required to be non-empty here — the registration policy (length bounds)
 * is irrelevant to verifying an already-stored credential, and re-asserting it
 * would needlessly leak the policy to an attacker probing the endpoint.
 *
 * `gymSlug` is the subdomain the sign-in happened on — see
 * {@link sessionGymSlugSchema}.
 */
export const loginSchema = z.object({
  email: z.string().trim().toLowerCase().email().optional(),
  phone: loginPhoneSchema.optional(),
  password: z.string().min(1),
  gymSlug: sessionGymSlugSchema,
  /** Which set of the gym's accounts — see {@link accountAudienceSchema}. */
  audience: accountAudienceSchema.optional(),
  inviteToken: inviteTokenSchema,
});

/** {@link loginSchema} with its one rule across fields: an e-mail or a phone, not both. */
export const loginRequestSchema = loginSchema.refine(
  (value) => (value.email === undefined) !== (value.phone === undefined),
  { message: 'Provide an email address or a phone number', path: ['email'] },
);

export type LoginInput = z.infer<typeof loginSchema>;

/**
 * What a visitor typed in a sign-in form's single "email or phone" field, as the
 * body field it belongs in: anything with an `@` is an address, anything else
 * that reads as a phone number is one, and the rest is sent as an address so the
 * API's own validation answers for it.
 */
export function loginIdentifier(raw: string): { email: string } | { phone: string } {
  const value = raw.trim();
  if (!value.includes('@') && loginPhoneSchema.safeParse(value).success) {
    return { phone: value };
  }
  return { email: value };
}

/**
 * Body for `POST /auth/refresh` and `POST /auth/logout`. Carries the opaque
 * refresh token the client received from a previous session-issuing call.
 */
export const refreshSchema = z.object({
  refreshToken: z.string().trim().min(1),
});

export type RefreshInput = z.infer<typeof refreshSchema>;

/**
 * `403` code returned when the caller explicitly named a gym (a subdomain
 * sign-in) they *do* hold a membership in, but that membership is not `ACTIVE` —
 * invited-but-not-yet-joined, or suspended by the gym.
 *
 * Distinct from a gym the user has no membership in at all
 * ({@link NOT_A_MEMBER_CODE}): asking for a gym you belong to and being quietly
 * signed into a *different* one is the failure this code exists to make visible.
 * The client turns it into "your membership here isn't active yet" rather than a
 * mysterious wrong-tenant session.
 */
export const MEMBERSHIP_NOT_ACTIVE_CODE = 'MEMBERSHIP_NOT_ACTIVE';

/**
 * `403` code returned when a sign-in names a gym (password, Google or Apple on a
 * tenant subdomain) the account holds no membership in. It used to be signed
 * into its primary gym instead — a session the gym's own site then threw away as
 * foreign. Only after the credentials or the provider token check out, so it
 * tells nobody anything about an address they cannot sign in as. The same code
 * the member routes already answer a non-member with.
 */
export const NOT_A_MEMBER_CODE = 'NOT_A_MEMBER';

/**
 * `409` code returned by `POST /auth/login` when the sign-in named no gym (the
 * mobile app, `app.<root>`) and the password opened the address's credential at
 * **more than one** gym — passwords are per gym (T1.25), and the day they became
 * so every account had the same one everywhere. The body carries the gyms the
 * password unlocked as `data.gyms` ({@link GymSelectionRequiredResponse}); the
 * client asks which and signs in again with that `gymSlug`. Only ever sent after
 * the password has checked out, so the list is never shown to anyone but its
 * owner.
 */
export const GYM_SELECTION_REQUIRED_CODE = 'GYM_SELECTION_REQUIRED';

/** One gym a sign-in could continue on — {@link GymSelectionRequiredResponse}. */
export interface GymSelectionOption {
  slug: string;
  name: string;
}

/** Error body of a `409 GYM_SELECTION_REQUIRED` — {@link GYM_SELECTION_REQUIRED_CODE}. */
export interface GymSelectionRequiredResponse {
  code: typeof GYM_SELECTION_REQUIRED_CODE;
  message: string;
  data: { gyms: GymSelectionOption[] };
}

/**
 * The gyms a `409 GYM_SELECTION_REQUIRED` body offers, or `null` when `body` is
 * anything else — the one parser both the web and mobile sign-in forms use, so
 * neither has to know the error envelope's shape.
 */
export function gymSelectionOptions(body: unknown): GymSelectionOption[] | null {
  if (typeof body !== 'object' || body === null) return null;
  const { code, data } = body as { code?: unknown; data?: unknown };
  if (code !== GYM_SELECTION_REQUIRED_CODE) return null;
  const gyms = (data as { gyms?: unknown } | null | undefined)?.gyms;
  if (!Array.isArray(gyms)) return null;
  const options = gyms.filter(
    (gym): gym is GymSelectionOption =>
      typeof gym === 'object' &&
      gym !== null &&
      typeof (gym as GymSelectionOption).slug === 'string' &&
      typeof (gym as GymSelectionOption).name === 'string',
  );
  return options.length > 0 ? options : null;
}

/**
 * `403` code returned when an authenticated request arrives on one gym's
 * subdomain carrying a session bound to a different gym (the access token's
 * `gymSlug` claim disagrees with the tenant host). The web and admin servers
 * answer it by clearing the session and sending the visitor to that host's
 * sign-in, so they can pick up a session for the gym they are actually on.
 */
export const TENANT_MISMATCH_CODE = 'TENANT_MISMATCH';

/**
 * Code returned when a gym-scoped route runs with no gym in scope. `404` for a
 * public request whose host names no active gym — `app.<root>`, the API's own
 * host, a slug nobody owns — since that gym's resource simply is not there; `403`
 * for a session bound to no gym (a platform account). Before it existed the
 * public case surfaced as an opaque `500 INTERNAL_ERROR`.
 */
export const TENANT_REQUIRED_CODE = 'TENANT_REQUIRED';

/**
 * Body for `POST /auth/forgot-password`: exactly one email or phone. Email is normalised the same way
 * registration normalises it so the lookup matches the stored row. The endpoint
 * never reveals whether the address is registered — it always returns the same
 * generic acknowledgement — so no password policy is asserted here either.
 */
export const forgotPasswordSchema = z
  .object({
    email: z.string().trim().toLowerCase().email().optional(),
    phone: loginPhoneSchema.optional(),
    /** Which set of the gym's accounts — see {@link accountAudienceSchema}. */
    audience: accountAudienceSchema.optional(),
    /**
     * The gym whose password is being reset — see {@link sessionGymSlugSchema}.
     * A client on a gym's own site can leave it out (the host names the gym); the
     * mobile app sends the gym it last signed in to. With neither, the API resets
     * the one gym the address belongs to, or every gym when it belongs to several.
     */
    gymSlug: sessionGymSlugSchema,
  })
  .refine((value) => Boolean(value.email) !== Boolean(value.phone), {
    message: 'Provide exactly one of email or phone',
  });

export type ForgotPasswordInput = z.infer<typeof forgotPasswordSchema>;

/**
 * Body for `POST /auth/reset-password`: a phone/SMS code or the reset token from
 * the emailed deep link plus the replacement password, which is held to the same
 * length bounds registration enforces (the reset is where a password is *set*,
 * so the registration policy applies — unlike login, which only verifies one).
 */
export const resetPasswordSchema = z.union([
  z.object({
    token: z.string().trim().min(1),
    phone: z.never().optional(),
    code: z.never().optional(),
    password: z.string().min(PASSWORD_MIN_LENGTH).max(PASSWORD_MAX_LENGTH),
  }),
  z.object({
    token: z.never().optional(),
    phone: loginPhoneSchema,
    code: z.string().regex(/^\d{6}$/),
    gymSlug: sessionGymSlugSchema,
    password: z.string().min(PASSWORD_MIN_LENGTH).max(PASSWORD_MAX_LENGTH),
  }),
]);

export type ResetPasswordInput = z.infer<typeof resetPasswordSchema>;

/**
 * Body for `POST /auth/activate` — the gym owner's onboarding link (T2.x). Carries
 * the single-use verification token from the onboarding email plus the password
 * the owner is choosing, held to the same length bounds registration enforces.
 *
 * This is the reset schema's shape, deliberately kept as its own contract: the two
 * endpoints redeem tokens from *different* Redis namespaces and answer differently
 * (a reset signs you in, an activation does not), so a shared alias would invite
 * a client to send one where the other is meant.
 */
export const activateAccountSchema = z.object({
  token: z.string().trim().min(1),
  password: z.string().min(PASSWORD_MIN_LENGTH).max(PASSWORD_MAX_LENGTH),
});

export type ActivateAccountInput = z.infer<typeof activateAccountSchema>;

/**
 * Response of `POST /auth/activate`. Deliberately NOT a {@link TokenPair}: setting
 * the password does not sign the owner in. The address is echoed back only so the
 * console can pre-fill the sign-in field it sends them to next — the owner types
 * the password they just chose, which is what makes the first sign-in a real one.
 */
export interface ActivateAccountResponse {
  email: string;
}

/**
 * Body for `POST /auth/google`. Carries the Google-issued ID token (a signed
 * JWT) the web / mobile client obtained from Google Sign-In. The API verifies
 * the token against Google's public keys, then issues its own session — so the
 * client never sees, and the API never trusts, anything but a Google-signed JWT.
 *
 * `gymSlug` carries the subdomain the sign-in happened on, exactly as
 * {@link loginSchema} does — a social sign-in on `<slug>.fit.ge` has to land on
 * the same tenant a password sign-in there would ({@link sessionGymSlugSchema}).
 */
export const googleAuthSchema = z.object({
  idToken: z.string().trim().min(1),
  gymSlug: sessionGymSlugSchema,
  /** Which set of the gym's accounts — see {@link accountAudienceSchema}. */
  audience: accountAudienceSchema.optional(),
});

export type GoogleAuthInput = z.infer<typeof googleAuthSchema>;

/**
 * The verified subset of a Google ID token's claims the API consumes once the
 * token's signature, issuer, audience, and expiry have been validated. `email`
 * is normalised lower-case to match how local accounts store it.
 */
export interface GoogleProfile {
  /** Google's stable, unique account identifier (the `sub` claim). */
  googleId: string;
  /** The account's email address, lower-cased. */
  email: string;
  /** Whether Google has verified the address (`email_verified` claim). */
  emailVerified: boolean;
  /** The account's display name, when Google supplies one. */
  name?: string;
}

/**
 * Body for `POST /auth/apple`. Carries the Apple-issued ID token (a signed JWT)
 * the web / mobile client obtained from Sign in with Apple. The API verifies the
 * token against Apple's public keys, then issues its own session.
 *
 * Apple never includes the user's name in the ID token — it returns it once,
 * out-of-band, on the first authorization — so the client forwards it in the
 * optional `name` field, used only when creating a brand-new account.
 *
 * `gymSlug` carries the subdomain the sign-in happened on, exactly as
 * {@link loginSchema} does — a social sign-in on `<slug>.fit.ge` has to land on
 * the same tenant a password sign-in there would ({@link sessionGymSlugSchema}).
 */
export const appleAuthSchema = z.object({
  idToken: z.string().trim().min(1),
  name: z.string().trim().min(1).max(100).optional(),
  gymSlug: sessionGymSlugSchema,
  /** Which set of the gym's accounts — see {@link accountAudienceSchema}. */
  audience: accountAudienceSchema.optional(),
});

export type AppleAuthInput = z.infer<typeof appleAuthSchema>;

/**
 * The verified subset of an Apple ID token's claims the API consumes once the
 * token's signature, issuer, audience, and expiry have been validated.
 *
 * Unlike {@link GoogleProfile} the `email` is optional: Apple only includes it on
 * the first authorization (and for some private-relay setups), so a returning
 * sign-in is resolved by `appleId` alone. There is no `name` — Apple never puts
 * it in the token.
 */
export interface AppleProfile {
  /** Apple's stable, unique account identifier (the `sub` claim). */
  appleId: string;
  /** The account's email address, lower-cased — absent on returning sign-ins. */
  email?: string;
  /** Whether Apple has verified the address (`email_verified` claim). */
  emailVerified: boolean;
}

/** Successful `POST /auth/register` response. */
export interface RegisterResponse {
  message: string;
}

/**
 * Successful `POST /auth/forgot-password` response. Deliberately generic: it is
 * returned identically whether or not the email matched an account, so the
 * endpoint can't be used to enumerate which addresses are registered.
 */
export interface ForgotPasswordResponse {
  message: string;
}

/**
 * A signed session: a short-lived access JWT plus an opaque, rotating refresh
 * token. Returned by `GET /auth/verify`, `POST /auth/login`, and
 * `POST /auth/refresh` (which rotates the refresh token on each call).
 */
export interface TokenPair {
  accessToken: string;
  refreshToken: string;
}

/**
 * Response of `POST /auth/reset-password`. The password is always written; whether
 * the reset also signs the caller in depends on the host it was completed on.
 *
 * - `sessionIssued: true` — a fresh {@link TokenPair}: on a gym host, bound to that
 *   gym (the caller holds an active membership there); on a tenant-less host
 *   (`app.<root>`, the mobile app), bound to the account's primary gym.
 * - `sessionIssued: false` — completed on a gym host the account holds no active
 *   membership in. No session is minted rather than one on some other gym; the
 *   client sends the user to sign in with the new password.
 */
export type ResetPasswordResponse =
  | (TokenPair & { sessionIssued: true })
  | { ok: true; sessionIssued: false };
