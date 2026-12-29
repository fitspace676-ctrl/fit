import { IntegrationsModule } from './integrations/integrations.module';
import { ZktecoModule } from './integrations/zkteco/zkteco.module';
import { PaymentsModule } from './payments/payments.module';
import { GymOnboardingModule } from './gym-onboarding/gym-onboarding.module';
import { Module, type MiddlewareConsumer, type NestModule, RequestMethod } from '@nestjs/common';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { ScheduleModule } from '@nestjs/schedule';
import { SentryModule } from '@sentry/nestjs/setup';
import { LoggerModule } from 'nestjs-pino';
import { ActivityModule } from './activity/activity.module';
import { AgentModule } from './agent/agent.module';
import { AnalyticsModule } from './analytics/analytics.module';
import { AuditModule } from './audit/audit.module';
import { AuthModule } from './auth/auth.module';
import { AutomationModule } from './automation/automation.module';
import { BannersModule } from './banners/banners.module';
import { BillingModule } from './billing/billing.module';
import { BlogModule } from './blog/blog.module';
import { CartModule } from './cart/cart.module';
import { CartIdentityMiddleware } from './cart/cart-identity.middleware';
import { CatalogueModule } from './catalogue/catalogue.module';
import { CheckInModule } from './check-in/check-in.module';
import { ClassesModule } from './classes/classes.module';
import { DashboardModule } from './dashboard/dashboard.module';
import { GymsModule } from './gyms/gyms.module';
import { HealthModule } from './health/health.module';
import { LiveModule } from './live/live.module';
import { LocationsModule } from './locations/locations.module';
import { LoyaltyModule } from './loyalty/loyalty.module';
import { MailModule } from './mail/mail.module';
import { MarketingModule } from './marketing/marketing.module';
import { MembersModule } from './members/members.module';
import { NotificationsModule } from './notifications/notifications.module';
import { OpsModule } from './ops/ops.module';
import { OrdersModule } from './orders/orders.module';
import { PaymentMethodsModule } from './payment-methods/payment-methods.module';
import { PackagePlansModule } from './packages/package-plans.module';
import { PlatformModule } from './platform/platform.module';
import { PrismaModule } from './prisma/prisma.module';
import { ProductsModule } from './products/products.module';
import { ServicesModule } from './services/services.module';
import { RedisModule } from './redis/redis.module';
import { ReportsModule } from './reports/reports.module';
import { ReviewsModule } from './reviews/reviews.module';
import { StaffModule } from './staff/staff.module';
import { MeModule } from './me/me.module';
import { StorageModule } from './storage/storage.module';
import { SubscriptionPlansModule } from './subscriptions/subscription-plans.module';
import { SubscriptionsModule } from './subscriptions/subscriptions.module';
import { SuperAdminModule } from './superadmin/superadmin.module';
import { TrainersModule } from './trainers/trainers.module';
import { AllExceptionsFilter } from './common/filters/all-exceptions.filter';
import { loggerConfig } from './common/logging';
import { SubdomainTenantMiddleware } from './common/middleware/subdomain-tenant.middleware';
import { PermissionsGuard } from './common/rbac/permissions.guard';
import { RateLimitModule } from './common/rate-limit/rate-limit.module';
import { RbacModule } from './common/rbac/rbac.module';
import { TenantModule } from './common/tenant/tenant.module';
import { TenantMiddleware } from './common/tenant/tenant.middleware';

/**
 * Root module.
 *
 * - {@link SentryModule} + {@link AllExceptionsFilter} catch every unhandled
 *   exception: the filter normalises the response body and forwards 5xx errors
 *   to Sentry (no-op when `SENTRY_DSN` is unset — see `instrument.ts`).
 * - {@link LoggerModule} (nestjs-pino) provides structured request logging with
 *   a per-request `requestId`.
 * - {@link PrismaModule} exposes a shared Prisma client; {@link RedisModule}
 *   exposes a shared Redis client; {@link HealthModule} serves `GET /health`.
 * - {@link StorageModule} exposes the Cloudflare R2 signed-upload service and
 *   serves `POST /uploads`.
 * - {@link AuthModule} serves email/password registration + verification
 *   (`POST /auth/register`, `GET /auth/verify`) and gym provisioning +
 *   owner onboarding (`POST /auth/register-gym`).
 * - {@link GymsModule} serves the SUPER_ADMIN-only platform gym roster
 *   (`GET /gyms`); {@link SuperAdminModule} serves the operator console API
 *   (`/admin/gyms` — list, suspend/reactivate, audited owner impersonation).
 * - {@link MembersModule} serves the staff console's tenant-scoped member
 *   roster + detail (`/members` — list, detail, bulk-export; `MemberRead`).
 * - {@link StaffModule} serves the staff console's tenant-scoped staff management
 *   (`/staff` — invite, list, re-role, remove; revoke invites; `StaffManage`).
 * - {@link AuditModule} serves the staff console's tenant-scoped audit-log viewer
 *   (`/audit-logs` — filtered, paginated read of the gym's action trail; `AuditRead`).
 * - {@link DashboardModule} serves the staff console's tenant-scoped dashboard KPIs
 *   (`/dashboard/stats` — live member/trainer/location/product counts; `ReportView`).
 * - {@link CheckInModule} serves the staff console's tenant-scoped reception
 *   (`/admin/check-ins` — record arrivals, today's live feed, KPI stats, and
 *   per-member eligibility; `MemberRead` / `MemberWrite`).
 * - {@link AutomationModule} serves the staff console's tenant-scoped Automation
 *   (T12.5) (`/automation` — "when X happens, do Y" rules, reusable templates,
 *   the builder catalog, and the executor's run log; `AutomationRead` /
 *   `AutomationManage`). Its exported executor fires event-driven triggers inline
 *   (e.g. `member_joined`) and runs a daily scanner for the time-based ones.
 * - {@link MarketingModule} serves the staff console's tenant-scoped Marketing
 *   (T12.7) (`/marketing` — campaigns, promo codes, audience segments with a
 *   live member-preview resolver, message templates, and the promo
 *   validate/redeem path POS/checkout consumes; `MarketingRead` /
 *   `MarketingManage`).
 * - {@link BannersModule} serves both halves of the member app's home-screen
 *   carousel (T1.16): the staff CRUD at `/marketing/banners` (same `MarketingRead`
 *   / `MarketingManage` capabilities as the module above, since a banner is a
 *   marketing asset) and the `@Public()` member listing `GET /banners?gymId=`,
 *   which is excluded from `TenantMiddleware` like the other public listings.
 * - {@link AnalyticsModule} serves the staff console's tenant-scoped analytics
 *   (`/admin/analytics?range=` — range-windowed revenue/attendance/churn KPIs,
 *   revenue series, channel/plan mix, top classes; `ReportView`).
 * - {@link ReportsModule} serves the staff console's tenant-scoped operational
 *   reports (`/admin/reports` — revenue by channel, attendance by class, membership
 *   growth, no-show rate; previewable as JSON and downloadable as CSV/XLSX;
 *   `ReportView`) and runs the scheduled weekly/monthly report-digest cron that
 *   emails those reports to each gym's owners/managers (T4.10). {@link ScheduleModule}
 *   (`.forRoot()`) provides the cron runtime the digest job registers against.
 * - {@link OpsModule} runs the owner/manager ops-alert crons (T8.8) — a daily
 *   low-stock reorder digest and an end-of-day summary email — with no HTTP surface.
 * - {@link ActivityModule} serves the staff console's tenant-scoped Activity feed
 *   (`/admin/activity` — a paginated, filterable newest-first merge of the gym's
 *   signups, bookings, check-ins, sales, and subscription enrolments derived from
 *   existing tables; `ReportView`).
 * - {@link AgentModule} serves the admin console's tenant + per-user-scoped
 *   AI-agent chat session persistence (`/agent/sessions` — list, get, upsert,
 *   delete; `ProfileManage`, T12.22), replacing browser `localStorage`.
 * - {@link LiveModule} provides the app-wide `ActivityStreamService` — the
 *   Redis-backed pub/sub seam behind the live activity stream
 *   (`GET /admin/activity/stream`, SSE): reception check-ins publish to it and the
 *   activity SSE endpoint subscribes, fanning events out across API replicas (T8.9).
 * - {@link LocationsModule} serves the staff console's tenant-scoped location
 *   management (`/admin/locations` — CRUD with hours + amenities; `LocationRead`
 *   / `LocationWrite`).
 * - {@link ProductsModule} serves the staff console's tenant-scoped product
 *   management (`/admin/products` — CRUD with image gallery + variants;
 *   `ProductRead` / `ProductWrite`).
 * - {@link PackagePlansModule} serves the staff console's tenant-scoped
 *   personal-training package-plan management (`/admin/packages` — CRUD with
 *   billing cadence, session count, and features; `PackageRead` / `PackageWrite`)
 *   and the public, gymId-scoped package catalogue (`GET /packages`) the web
 *   purchase wizard and mobile Personal Training screen browse.
 * - {@link SubscriptionPlansModule} serves the staff console's tenant-scoped
 *   recurring-membership subscription-plan management (`/admin/subscriptions` —
 *   CRUD with renewal cadence + features; `BillingRead` / `BillingManage`).
 * - {@link SubscriptionsModule} serves the member-facing subscription lifecycle
 *   (`/subscriptions/:id/freeze` + `.../unfreeze` — the freeze/pause flow with the
 *   per-plan allowance policy; `SubscriptionManage`, T8.4).
 * - {@link BillingModule} serves the member-facing credit pack / class pass flow
 *   (`POST /credit-packs/purchase` + `GET /members/me/credit-packs`;
 *   `CreditPackManage`, T8.5) and exports the credit draw/refund used inside the
 *   booking transaction.
 * - {@link TenantModule} provides tenant scoping (context, guard, scoped Prisma);
 *   {@link TenantMiddleware} establishes the request's tenant for every route
 *   except the public ones (`/auth/*`, `/health`, `/uploads`).
 * - {@link RbacModule} provides the role/permission guards (`RolesGuard`,
 *   `PermissionsGuard`). {@link PermissionsGuard} is registered here as a global
 *   `APP_GUARD`: it runs on every route and **denies by default**, so a handler
 *   is reachable only if it declares `@Public()`, `@RequirePermissions(...)`,
 *   `@Roles(...)`, or `@AllowCrossTenant()`.
 * - {@link RateLimitModule} registers the global, opt-in {@link RateLimitGuard}
 *   (T9.7): a per-IP, Redis-backed fixed-window limiter that throttles the
 *   abuse-prone surfaces which declare a `@RateLimit(...)` policy — the auth
 *   credential routes, subscription enrolment, and reception check-in — while
 *   leaving every other route unlimited. Fails open when Redis is unreachable.
 */
@Module({
  imports: [
    SentryModule.forRoot(),
    LoggerModule.forRoot(loggerConfig()),
    ScheduleModule.forRoot(),
    PrismaModule,
    RedisModule,
    MailModule,
    LiveModule,
    HealthModule,
    StorageModule,
    AuthModule,
    GymOnboardingModule,
    IntegrationsModule,
    ZktecoModule,
    PaymentsModule,
    ClassesModule,
    TrainersModule,
    LocationsModule,
    ProductsModule,
    ServicesModule,
    PackagePlansModule,
    CatalogueModule,
    SubscriptionPlansModule,
    SubscriptionsModule,
    MeModule,
    BillingModule,
    ReviewsModule,
    NotificationsModule,
    MembersModule,
    OrdersModule,
    PaymentMethodsModule,
    CartModule,
    StaffModule,
    AuditModule,
    DashboardModule,
    CheckInModule,
    AutomationModule,
    MarketingModule,
    BannersModule,
    LoyaltyModule,
    AnalyticsModule,
    ReportsModule,
    OpsModule,
    ActivityModule,
    AgentModule,
    GymsModule,
    SuperAdminModule,
    PlatformModule,
    BlogModule,
    TenantModule,
    RbacModule,
    RateLimitModule,
  ],
  providers: [
    SubdomainTenantMiddleware,
    TenantMiddleware,
    CartIdentityMiddleware,
    {
      provide: APP_FILTER,
      useClass: AllExceptionsFilter,
    },
    {
      // Global deny-by-default authorization. Reuses the same instance the
      // RbacModule provides so `@RequirePermissions` routes and the global gate
      // share one guard.
      provide: APP_GUARD,
      useExisting: PermissionsGuard,
    },
  ],
})
export class AppModule implements NestModule {
  /**
   * Wire the two tenant middlewares, in order:
   *
   * 1. {@link SubdomainTenantMiddleware} runs on every route. For an
   *    unauthenticated request on a `<slug>.fit.ge` subdomain it establishes the
   *    tenant from the host; for everything else (a session-bearing request, or
   *    no tenant subdomain) it is a pass-through.
   * 2. {@link TenantMiddleware} establishes the tenant from the JWT on every
   *    route except the public ones: auth (must work before any session exists),
   *    the health probe, the self-hosted API docs (`GET /docs`, `/docs-json`),
   *    the public discovery listings
   *    (`GET /class-instances`, `GET /class-instances/:id`, the public live
   *    occupancy stream `GET /class-instances/occupancy/stream`, `GET /trainers`,
   *    `GET /banners` (the member app's home carousel, drawn on first render),
   *    `GET /trainers/:id/reviews`, `GET /packages`, `GET /products`, `GET /locations`) — which an unauthenticated
   *    visitor browses on a gym subdomain and which carry their `gymId` as a
   *    query param rather than a session — the public tenant lookup
   *    (`GET /gyms/by-subdomain/:slug`) the member site resolves before any
   *    session exists, and the payment-gateway webhooks (`/webhooks/*`) a
   *    provider posts tokenless, naming their own gym inside a signed payload,
   *    and the public platform lead capture (`/platform/*`, T8.2) the marketing
   *    site posts to before any account or tenant exists.
   *    A session always
   *    wins over the subdomain, and an
   *    unauthenticated request to a protected route is still rejected here.
   *    (`/uploads` is no longer excluded — it now runs behind the session and
   *    derives its `gymId` from the tenant context, not the request body.)
   *
   * New protected routes are tenant-scoped automatically; existing controllers
   * stay untouched, keeping both middlewares transparent.
   */
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(SubdomainTenantMiddleware).forRoutes('*');
    consumer
      .apply(TenantMiddleware)
      .exclude(
        { path: 'auth/(.*)', method: RequestMethod.ALL },
        { path: 'gym-onboarding/(.*)', method: RequestMethod.ALL },
        { path: 'health', method: RequestMethod.ALL },
        { path: 'docs', method: RequestMethod.GET },
        { path: 'docs/(.*)', method: RequestMethod.GET },
        { path: 'docs-json', method: RequestMethod.GET },
        { path: 'class-instances', method: RequestMethod.ALL },
        { path: 'class-instances/occupancy/stream', method: RequestMethod.GET },
        { path: 'class-instances/:id', method: RequestMethod.GET },
        { path: 'trainers', method: RequestMethod.ALL },
        { path: 'banners', method: RequestMethod.GET },
        { path: 'trainers/:id', method: RequestMethod.GET },
        { path: 'trainers/:id/reviews', method: RequestMethod.GET },
        { path: 'packages', method: RequestMethod.GET },
        { path: 'products', method: RequestMethod.GET },
        { path: 'services', method: RequestMethod.GET },
        { path: 'service-sessions', method: RequestMethod.GET },
        { path: 'locations', method: RequestMethod.GET },
        { path: 'catalogue', method: RequestMethod.GET },
        { path: 'cart', method: RequestMethod.ALL },
        { path: 'cart/(.*)', method: RequestMethod.ALL },
        { path: 'gyms/by-subdomain/(.*)', method: RequestMethod.ALL },
        { path: 'webhooks/(.*)', method: RequestMethod.ALL },
        // The providers' browser return: the buyer's browser carries no
        // session, and the route reads nothing from it but the attempt id.
        { path: 'payments/flitt/(.*)', method: RequestMethod.ALL },
        { path: 'payments/bog/(.*)', method: RequestMethod.ALL },
        { path: 'platform/(.*)', method: RequestMethod.ALL },
      )
      .forRoutes('*');
    // The cart is reachable signed-in or anonymously, so it is excluded from the
    // mandatory JWT middleware above and gets optional-auth scoping instead: a
    // bearer token establishes the member's tenant, while a guest falls through
    // to the subdomain tenant `SubdomainTenantMiddleware` already resolved.
    consumer
      .apply(CartIdentityMiddleware)
      .forRoutes(
        { path: 'cart', method: RequestMethod.ALL },
        { path: 'cart/(.*)', method: RequestMethod.ALL },
      );
  }
}
