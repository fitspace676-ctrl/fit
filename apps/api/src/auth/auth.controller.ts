import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Post,
  Query,
  Redirect,
} from '@nestjs/common';
import { z } from 'zod';
import {
  acceptInviteSchema,
  activateAccountSchema,
  appleAuthSchema,
  forgotPasswordSchema,
  googleAuthSchema,
  loginRequestSchema,
  loginSchema,
  refreshSchema,
  memberSignupSchema,
  registerGymSchema,
  registerSchema,
  resetPasswordSchema,
  verifyEmailSchema,
  type ActivateAccountResponse,
  type ForgotPasswordResponse,
  type RegisterGymResponse,
  type RegisterResponse,
  type ResetPasswordResponse,
  type TokenPair,
} from '@fit/types';
import { buildConsoleUrl } from '../common/console-url';
import { Public } from '../common/decorators/public.decorator';
import {
  resolveTenantSlug,
  type TenantHeaders,
} from '../common/middleware/subdomain-tenant.middleware';
import { env } from '../config/env';
import { RateLimit, RATE_LIMITS } from '../common/rate-limit/rate-limit.decorator';
import { parseAcceptLanguage } from '../mail/email-locale';
import { AuthService } from './auth.service';

/**
 * A social sign-in's input with the gym filled in from the tenant host when the
 * body names none. The body wins when it does; either way the slug is only a
 * selector — the service still needs a membership in that gym.
 */
function withHostGymSlug<TInput extends { gymSlug?: string }>(
  input: TInput,
  headers: TenantHeaders,
): TInput {
  if (input.gymSlug) {
    return input;
  }
  const gymSlug = resolveTenantSlug(headers, env.PLATFORM_ROOT_DOMAIN);
  return gymSlug ? { ...input, gymSlug } : input;
}

/**
 * Auth endpoints for email/password registration + verification.
 *
 * Bodies / queries are validated against the shared `@fit/types` Zod schemas by
 * hand: the API runs no global `ValidationPipe`, and parsing here keeps the
 * request contract co-located with the route. A failed parse becomes a `400`
 * whose per-field messages surface as the error body's `details`.
 *
 * The whole controller is `@Public()`: every route must work before a session
 * exists (register, login, refresh, password reset, OAuth), so it opts out of
 * the global deny-by-default {@link PermissionsGuard}.
 *
 * Because it is public and unauthenticated it is also the API's most abuse-prone
 * surface, so the whole controller carries the `auth` per-IP rate-limit budget
 * (T9.7). The account-mutating / email-sending routes (register, gym provisioning,
 * password forgot/reset) override it with the far tighter `authStrict` budget, as
 * each is rarer and more costly to abuse.
 */
@Public()
@RateLimit(RATE_LIMITS.auth)
@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  /** `POST /auth/register` — create an account and send the verification email. */
  @Post('register')
  @HttpCode(HttpStatus.CREATED)
  @RateLimit(RATE_LIMITS.authStrict)
  async register(
    @Body() body: unknown,
    @Headers('accept-language') acceptLanguage?: string,
    @Headers() headers: TenantHeaders = {},
  ): Promise<RegisterResponse> {
    const input = withHostGymSlug(parse(registerSchema, body), headers);
    return this.auth.register(input, parseAcceptLanguage(acceptLanguage));
  }

  /**
   * `POST /auth/signup` — public member self-signup on one gym (the join
   * wizard's step 3). Creates the account *and* its `MEMBER` membership with the
   * captured profile, sends the verification email, and returns a session so the
   * buyer continues straight into checkout. Carries the same `authStrict` budget
   * as the other account-creating, email-sending routes.
   *
   * Failure modes the wizard branches on: `400 GYM_NOT_FOUND` (unknown or
   * suspended tenant) and `409 ALREADY_MEMBER` (the address already belongs to this gym,
   * which the wizard turns into a sign-in prompt).
   */
  @Post('signup')
  @HttpCode(HttpStatus.CREATED)
  @RateLimit(RATE_LIMITS.authStrict)
  async signup(
    @Body() body: unknown,
    @Headers('accept-language') acceptLanguage?: string,
  ): Promise<TokenPair> {
    const input = parse(memberSignupSchema, body);
    return this.auth.signupMember(input, parseAcceptLanguage(acceptLanguage));
  }

  /** `POST /auth/register-gym` — provision a gym tenant and onboard its owner. */
  @Post('register-gym')
  @HttpCode(HttpStatus.CREATED)
  @RateLimit(RATE_LIMITS.authStrict)
  async registerGym(
    @Body() body: unknown,
    @Headers('accept-language') acceptLanguage?: string,
  ): Promise<RegisterGymResponse> {
    const input = parse(registerGymSchema, body);
    return this.auth.registerGym(input, undefined, parseAcceptLanguage(acceptLanguage));
  }

  /** `GET /auth/verify?token=…` — verify the email and issue the first session. */
  @Get('verify')
  @HttpCode(HttpStatus.OK)
  async verify(@Query() query: unknown): Promise<TokenPair> {
    const { token } = parse(verifyEmailSchema, query);
    return this.auth.verifyEmail(token);
  }

  /**
   * `POST /auth/activate` — redeem a gym owner's onboarding token: verify the
   * address and set the first password in one request, then answer with the
   * address alone. No session: the console sends the owner to its sign-in with
   * that address pre-filled, and they enter the password they just chose.
   *
   * Carries the `authStrict` budget like the other password-setting route — this
   * one writes a credential from an emailed token, which is the same class of
   * surface as `POST /auth/reset-password`.
   *
   * The tenant host (`x-tenant-host` from the console) is passed through so the
   * service can refuse a link opened on another gym's console.
   */
  @Post('activate')
  @HttpCode(HttpStatus.OK)
  @RateLimit(RATE_LIMITS.authStrict)
  async activate(
    @Body() body: unknown,
    @Headers() headers: TenantHeaders = {},
  ): Promise<ActivateAccountResponse> {
    const input = parse(activateAccountSchema, body);
    return this.auth.activateAccount(input, resolveTenantSlug(headers, env.PLATFORM_ROOT_DOMAIN));
  }

  /** Email entry point; only redirects, never consumes the token. */
  @Get('accept-invite')
  @Redirect()
  async acceptInvite(@Query() query: unknown): Promise<{ url: string }> {
    const { token } = parse(acceptInviteSchema, query);
    return this.auth.acceptInvite(token);
  }

  @Get('staff-invite')
  async inspectStaffInvite(@Query() query: unknown, @Headers() headers: TenantHeaders = {}) {
    const { token } = parse(acceptInviteSchema, query);
    const { invite, needsPassword } = await this.auth.inspectStaffInvite(
      token,
      resolveTenantSlug(headers, env.PLATFORM_ROOT_DOMAIN),
    );
    return {
      email: invite.email,
      gymName: invite.gym.name,
      needsPassword,
      // The invite is for a STAFF account, so recovery is the admin console's own
      // forgot-password page on the gym's host, not the member site's.
      forgotPasswordUrl: staffForgotPasswordUrl(invite.email, invite.gym.slug),
    };
  }

  @Post('accept-invite')
  @RateLimit(RATE_LIMITS.authStrict)
  async completeStaffInvite(@Body() body: unknown, @Headers() headers: TenantHeaders = {}) {
    const input = parse(
      acceptInviteSchema.extend({
        password: activateAccountSchema.shape.password.optional(),
        currentPassword: loginSchema.shape.password.optional(),
      }),
      body,
    );
    return this.auth.completeStaffInvite(
      input,
      resolveTenantSlug(headers, env.PLATFORM_ROOT_DOMAIN),
    );
  }

  /**
   * `POST /auth/login` — authenticate an email (or phone number) and password, and
   * issue a session.
   *
   * The gym whose password is checked is the body's `gymSlug`, else the tenant
   * host the call names (read the same way as on `POST /auth/refresh`). With
   * neither, the password is tried against every gym the address belongs to; a
   * password that opens several answers `409 GYM_SELECTION_REQUIRED` with the
   * list, and the client signs in again naming one.
   */
  @Post('login')
  @HttpCode(HttpStatus.OK)
  async login(@Body() body: unknown, @Headers() headers: TenantHeaders = {}): Promise<TokenPair> {
    const input = parse(loginRequestSchema, body);
    return this.auth.login(input, resolveTenantSlug(headers, env.PLATFORM_ROOT_DOMAIN));
  }

  /**
   * `POST /auth/forgot-password` — mint a reset token and email the reset link.
   *
   * The gym is the body's `gymSlug` (the mobile app's remembered gym), else the
   * tenant host the call names, read the same way as on `POST /auth/refresh`; the
   * service mints the token for that gym's credential and addresses the link at
   * its site.
   */
  @Post('forgot-password')
  @HttpCode(HttpStatus.OK)
  @RateLimit(RATE_LIMITS.passwordReset)
  async forgotPassword(
    @Body() body: unknown,
    @Headers('accept-language') acceptLanguage?: string,
    @Headers() headers: TenantHeaders = {},
  ): Promise<ForgotPasswordResponse> {
    const input = parse(forgotPasswordSchema, body);
    return this.auth.requestPasswordReset(
      input,
      parseAcceptLanguage(acceptLanguage),
      resolveTenantSlug(headers, env.PLATFORM_ROOT_DOMAIN),
    );
  }

  /**
   * `POST /auth/reset-password` — consume a reset token, set the new password, and
   * issue a session when the host allows one.
   *
   * The tenant host is read the same way as on `POST /auth/refresh`: on a gym host
   * the session binds to that gym, or none is issued; a tenant-less host gets the
   * account's primary gym.
   */
  @Post('reset-password')
  @HttpCode(HttpStatus.OK)
  @RateLimit(RATE_LIMITS.passwordReset)
  async resetPassword(
    @Body() body: unknown,
    @Headers() headers: TenantHeaders = {},
  ): Promise<ResetPasswordResponse> {
    const input = parse(resetPasswordSchema, body);
    return this.auth.resetPassword(input, resolveTenantSlug(headers, env.PLATFORM_ROOT_DOMAIN));
  }

  /**
   * `POST /auth/google` — verify a Google ID token and issue a session.
   *
   * The gym is the body's `gymSlug`, else the tenant host the call names (read
   * the same way as on `POST /auth/refresh`), so a client that only sends
   * `x-tenant-host` still signs in on the gym whose site it is on.
   */
  @Post('google')
  @HttpCode(HttpStatus.OK)
  async google(@Body() body: unknown, @Headers() headers: TenantHeaders = {}): Promise<TokenPair> {
    const input = parse(googleAuthSchema, body);
    return this.auth.loginWithGoogle(withHostGymSlug(input, headers));
  }

  /** `POST /auth/apple` — verify an Apple ID token and issue a session; the gym as on Google. */
  @Post('apple')
  @HttpCode(HttpStatus.OK)
  async apple(@Body() body: unknown, @Headers() headers: TenantHeaders = {}): Promise<TokenPair> {
    const input = parse(appleAuthSchema, body);
    return this.auth.loginWithApple(withHostGymSlug(input, headers));
  }

  /**
   * `POST /auth/refresh` — rotate the refresh token and issue a fresh session.
   *
   * The tenant host the call names (`x-tenant-host`, then `Forwarded`,
   * `x-forwarded-host`, `Host`) only matters for a token not yet pinned to a gym;
   * a pinned token always stays on its own gym.
   */
  @Post('refresh')
  @HttpCode(HttpStatus.OK)
  async refresh(@Body() body: unknown, @Headers() headers: TenantHeaders = {}): Promise<TokenPair> {
    const input = parse(refreshSchema, body);
    return this.auth.refresh(input, resolveTenantSlug(headers, env.PLATFORM_ROOT_DOMAIN));
  }

  /** `POST /auth/logout` — revoke the refresh token's family, ending the session. */
  @Post('logout')
  @HttpCode(HttpStatus.NO_CONTENT)
  async logout(@Body() body: unknown): Promise<void> {
    const input = parse(refreshSchema, body);
    await this.auth.logout(input);
  }
}

/**
 * Parse `data` with `schema`, raising a `400` whose `details` list each failing
 * field. Centralised so every route reports validation errors identically.
 */
function parse<TSchema extends z.ZodTypeAny>(schema: TSchema, data: unknown): z.infer<TSchema> {
  const result = schema.safeParse(data);
  if (!result.success) {
    const details = result.error.issues.map((issue) => {
      const path = issue.path.join('.');
      return path ? `${path}: ${issue.message}` : issue.message;
    });
    throw new BadRequestException(details);
  }
  return result.data as z.infer<TSchema>;
}

/** The admin console's forgot-password page for a staff account of `gymSlug`. */
function staffForgotPasswordUrl(email: string, gymSlug: string): string {
  const path = `forgot-password?email=${encodeURIComponent(email)}&gymSlug=${encodeURIComponent(gymSlug)}`;
  return buildConsoleUrl(path, gymSlug) ?? `${env.ADMIN_BASE_PATH}/${path}`;
}
