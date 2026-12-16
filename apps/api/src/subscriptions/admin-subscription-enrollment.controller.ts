import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { z } from 'zod';
import {
  Permission,
  adminEnrollSubscriptionSchema,
  changeSubscriptionStartSchema,
  subscriptionRenewalQuerySchema,
  type EnrollSubscriptionResponse,
  type SubscriptionRenewalPreview,
} from '@fit/types';
import { RequirePermissions } from '../common/decorators/require-permissions.decorator';
import { RateLimit, RATE_LIMITS } from '../common/rate-limit/rate-limit.decorator';
import { PermissionsGuard } from '../common/rbac/permissions.guard';
import { TenantGuard } from '../common/tenant/tenant.guard';
import { SubscriptionEnrollmentService } from './subscription-enrollment.service';

/**
 * Staff-console member-enrolment API (`POST /admin/subscriptions/enroll`, T5.3).
 *
 * Sits under `/admin/subscriptions` alongside the plan CRUD
 * ({@link AdminSubscriptionPlansController}, T8.2) but is a distinct capability:
 * this enrols a *member* on a plan (creating a {@link Subscription}), whereas the
 * plan CRUD manages the catalogue. It is a staff write, so it is gated by
 * {@link Permission.MembershipSell} (the front-desk "sell a membership"
 * capability) behind {@link TenantGuard} + the global {@link PermissionsGuard}. The
 * member self-checkout counterpart is `POST /subscriptions`
 * ({@link SubscriptionsController}, `SubscriptionManage`); both delegate to the one
 * {@link SubscriptionEnrollmentService} so the enrolment invariants live in a single
 * place.
 */
@Controller('admin/subscriptions')
@UseGuards(TenantGuard, PermissionsGuard)
export class AdminSubscriptionEnrollmentController {
  constructor(private readonly enrollment: SubscriptionEnrollmentService) {}

  /**
   * `POST /admin/subscriptions/enroll` — enrol `memberId` on `planId`. Both are
   * validated to belong to the caller's gym. Returns `201 { subscription }`.
   * Failure modes: `404 MEMBER_NOT_FOUND`, `404 SUBSCRIPTION_PLAN_NOT_FOUND`, `409
   * SUBSCRIPTION_PLAN_INACTIVE`, and `409 ALREADY_SUBSCRIBED`.
   */
  @Post('enroll')
  @HttpCode(HttpStatus.CREATED)
  @RequirePermissions(Permission.MembershipSell)
  @RateLimit(RATE_LIMITS.enroll)
  async enroll(@Body() body: unknown): Promise<EnrollSubscriptionResponse> {
    const input = parse(adminEnrollSubscriptionSchema, body);
    return this.enrollment.enrollMember(input.memberId, input.planId);
  }

  /**
   * `GET /admin/subscriptions/enroll/renewal?memberId&planId` - whether selling this plan to
   * this member extends a membership they hold, and to when. The till shows it before
   * the money is taken and sends `from` back as the sale's `renewFrom`.
   */
  @Get('enroll/renewal')
  @RequirePermissions(Permission.MembershipSell)
  async renewal(@Query() query: unknown): Promise<SubscriptionRenewalPreview> {
    const input = parse(subscriptionRenewalQuerySchema, query);
    return this.enrollment.previewRenewal(input.memberId, input.planId);
  }

  /**
   * `PATCH /admin/subscriptions/:id/start-date` - move the start of a membership bought
   * for later. Failure modes: `404 SUBSCRIPTION_NOT_FOUND`, `409
   * SUBSCRIPTION_ALREADY_STARTED`, `409 ALREADY_SUBSCRIBED` (it would run alongside the
   * same plan) and `422 START_DATE_INVALID`.
   */
  @Patch(':id/start-date')
  @RequirePermissions(Permission.MembershipManage)
  async changeStart(
    @Param('id') id: string,
    @Body() body: unknown,
  ): Promise<EnrollSubscriptionResponse> {
    const { startDate } = parse(changeSubscriptionStartSchema, body);
    return this.enrollment.changeStart(id, startDate);
  }
}

/**
 * Parse `data` with `schema`, raising a `400` whose body lists each failing field
 * as `path: message` — mirroring the other controllers so validation errors read
 * identically across the API.
 */
function parse<TSchema extends z.ZodTypeAny>(schema: TSchema, data: unknown): z.infer<TSchema> {
  const result = schema.safeParse(data);
  if (!result.success) {
    throw new BadRequestException(
      result.error.issues.map((issue) => {
        const path = issue.path.join('.');
        return path ? `${path}: ${issue.message}` : issue.message;
      }),
    );
  }
  return result.data as z.infer<TSchema>;
}
