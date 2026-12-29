import { Injectable } from '@nestjs/common';
import { contactEmail } from '../common/directory-identity';
import {
  BookingStatus,
  InstanceStatus,
  InvoiceStatus,
  PaymentStatus,
  Role,
  type SubscriptionInterval,
  SubscriptionStatus,
  addInterval,
  monthlyEquivalent,
  OrderStatus,
  PackageBillingInterval,
  PaymentMethod,
  ServiceType,
  ServiceSessionStatus,
  StockMovementReason,
  CreditPackStatus,
} from '@fit/db';
import {
  deriveOrderChannel,
  gymSettingsStoredSchema,
  REPORT_CATALOG,
  REPORT_DEFINITIONS,
  reportCsvRow,
  reportXlsxRow,
  type OrderChannel,
  type ReportCatalogResponse,
  type ReportColumn,
  type ReportKey,
  type ReportQuery,
  type ReportResult,
  type ReportRow,
  type ReportToggle,
  reportWindowInput,
  type ReportDigestSection,
  type ReportWindowInput,
  type ReportWindowPreset,
  decodeVariantRef,
  productVariantsSchema,
  type ProductVariant,
  AUDIT_ACTION_LABELS,
  isGymWideReport,
} from '@fit/types';
import { TenantPrismaService } from '../common/prisma/tenant-prisma.service';
import { TenantContext } from '../common/tenant/tenant.context';
import { GymLocaleService } from '../gyms/gym-locale.service';
import { buildReportWorkbook } from './xlsx';
import {
  bucketKey,
  DAY_MS,
  emptyBuckets,
  isoDate,
  rate,
  resolveWindow,
  windowDays,
  type ReportWindow,
} from './report-window.util';
import { addZonedDays, zonedDayStart, zonedParts } from './zoned-time.util';
import { resolveEmailLocale } from '../mail/email-locale';
import { OPENING_COUNT_NOTE } from '../products/admin-products.service';
import { parseBranchCounts } from '../products/order-stock';
import { atLocation, memberAtLocation } from '../common/location-filter.util';
import { nothingBoughtNextWhere } from '../common/live-membership.util';
import { joinFollowed, runsUntil } from '../subscriptions/subscription-periods';
import {
  localizeColumns,
  localizeDefinition,
  reportStrings,
  type ReportLocale,
  type ReportStrings,
} from './report-strings';

/** The precomputed shape a report resolves to before it is shaped for a surface. */
interface ComputedReport {
  name: string;
  currency: string;
  columns: ReportColumn[];
  rows: ReportRow[];
  /** The window the rows were computed over, for the response to echo. */
  window: ReportWindow;
}

/**
 * Read side of the admin console's Reports screen (T4.8).
 *
 * Runs on the **tenant-scoped** {@link TenantPrismaService}: every aggregate below
 * is auto-constrained to the caller's gym by the Prisma tenant extension, so the
 * whole report is this-gym-only by construction — there is no `gymId` to pass or
 * to forget, exactly like {@link AnalyticsService}.
 *
 * Every report is a REAL aggregation over rows that already exist, grouped by the
 * segment it is filed under (`@fit/types`'s `REPORT_SEGMENTS`): Sales reads
 * {@link Payment} / {@link Order} / {@link Refund} / {@link PromoRedemption},
 * Members reads {@link GymMember} / {@link Subscription} / {@link CheckIn},
 * Revenue and Classes the channels and bookings behind them.
 *
 * Two conventions run through all of them, and both are deliberate:
 *
 *   • A time series is DENSE — a period with no activity is a real zero, because
 *     the period happened. A categorical slice with no rows is ABSENT rather than
 *     zeroed, because the slice may simply not exist.
 *   • A rate with no denominator is `null`, never `0`. "Nobody churned" and
 *     "nobody was subscribed" are different facts and the file has to say which.
 *
 * The service produces {@link ReportRow}s keyed by the columns declared in
 * {@link REPORT_DEFINITIONS}; the CSV stream and the XLSX writer read those same
 * columns, so the on-screen table and both downloads never drift.
 *
 * Most aggregates ride the tenant extension's automatic scoping. {@link CheckIn}
 * is NOT in its model set (see `check-in.service.ts`), so the check-in log pins
 * `gymId` from {@link TenantContext} by hand — forgetting that would read every
 * gym's visits.
 *
 * ## The branch filter
 *
 * `ReportQuery.locationId` narrows a report to one branch; absent, every read
 * issues exactly the query it would without the feature. Each report reads the
 * branch its own ROWS can answer for - the rule in `common/location-filter.util.ts`,
 * applied per read rather than per model:
 *
 *   - ORDER-backed (sales, till log, reconciliation, revenue, refunds, product
 *     sales) - the branch that rang the sale up: `Payment` / `Refund` / `Order`.
 *   - CLASS-backed (attendance, utilisation, cancellations, waitlist, no-shows) -
 *     `ClassInstance.locationId`, reached through the instance by bookings.
 *   - MEMBER-backed (roster, movement, retention, at-risk, expiries, occasions,
 *     projected revenue, credit packs) - the member's home branch: on the
 *     `GymMember` row, through `member` for `Subscription` and `CreditPack`.
 *     Outstanding invoices read the frozen `Invoice.locationId` instead.
 *   - VISIT-backed (the check-in log) - `CheckIn.locationId`, the door walked into.
 *   - DELIVERY-backed (PT sessions, trainer activity and performance, PT sales,
 *     the shift schedule, stock movements) - where the hour, the shift or the
 *     movement happened: `PtSession` / `ServiceSession` / `ShiftSlot` /
 *     `StockMovement`. `stock-inventory` reads the branch's own `ProductStock`.
 *
 * Never two attributions inside one figure. `revenue-summary` carries both rules,
 * but in separate COLUMNS - the takings flow follows the till, the MRR stock
 * follows the member - never added together.
 *
 * `GYM_WIDE_REPORT_KEYS` (`@fit/types`) are the reports whose data cannot answer
 * "which branch". They never receive the branch, and the console says so.
 */
@Injectable()
export class ReportsService {
  constructor(
    private readonly prisma: TenantPrismaService,
    private readonly tenant: TenantContext,
    private readonly locale: GymLocaleService,
  ) {}

  /**
   * `GET /admin/reports` — the catalogue this gym offers.
   *
   * Filtered by the gym's `reports` settings, which are a DISPLAY preference: a
   * report switched off is absent from this list, but `preview` and `export`
   * still serve it to anyone holding `Permission.ReportView`. Do not add a
   * permission check to those routes on the strength of this filter — a
   * bookmarked preview link and a scheduled export are both expected to keep
   * working after a gym tidies its hub.
   */
  async catalog(
    lang: ReportLocale | null = null,
    { includeHidden = false }: { includeHidden?: boolean } = {},
  ): Promise<ReportCatalogResponse> {
    const gym = await this.prisma.client.gym.findFirst({
      where: { id: this.tenant.gymId },
      select: { settings: true },
    });
    const stored = gymSettingsStoredSchema.parse(gym?.settings ?? {});
    const { reports } = stored;
    // The caller's language when it said, the gym's own otherwise — the same
    // rule every report body follows, so the hub and its previews agree.
    const language = lang ?? resolveEmailLocale(stored.locale.language);

    // Fail OPEN: a report only disappears when its toggle is explicitly `false`.
    // If a report ever reached REPORT_CATALOG without a matching toggle, reading
    // `reports[key]` would be `undefined` — falsy — and a strict truthiness check
    // would silently drop that report from every gym's hub. This is a display
    // preference, so the friendlier failure is to keep showing it until someone
    // deliberately hides it.
    return {
      // `includeHidden` is the settings screen: it lists every report so a gym
      // can switch one back on, and it needs the same language as the hub.
      reports: REPORT_CATALOG.filter(
        (report) => includeHidden || reports[report.key as ReportToggle] !== false,
      ).map((report) => localizeDefinition(report, language)),
      segments: reportStrings(language).segments,
    };
  }

  /** Run one report for on-screen preview — its columns plus the computed rows. */
  async runReport(
    key: ReportKey,
    query: ReportQuery,
    lang: ReportLocale | null = null,
  ): Promise<ReportResult> {
    const computed = await this.computeReport(
      key,
      reportWindowInput(query),
      lang,
      query.locationId,
    );
    return {
      key,
      name: computed.name,
      range: query.range,
      // The days the window RESOLVED to, for every range — a preset's are implied
      // by its token, but the screen's date control shows them, and the reader
      // should see the same window the figures were computed over.
      ...windowDays(computed.window),
      currency: computed.currency,
      columns: computed.columns,
      rows: computed.rows,
    };
  }

  /**
   * One section of the emailed digest: the same computation as {@link runReport}
   * over a window PRESET rather than a console range. The digest's monthly
   * cadence windows over `30d`, which the console no longer offers, so it cannot
   * go through {@link ReportQuery} — and a section carries no `range` of its own
   * because the digest states it once for all of them.
   */
  async runDigestSection(key: ReportKey, preset: ReportWindowPreset): Promise<ReportDigestSection> {
    // No caller language: the digest is written in the GYM's language, like
    // every other mail it sends.
    const computed = await this.computeReport(key, preset, null);
    return {
      key,
      name: computed.name,
      currency: computed.currency,
      columns: computed.columns,
      rows: computed.rows,
    };
  }

  /**
   * Stream one report as CSV, header row first then one line per row. Money cells
   * render as major-unit decimals and percentages to one decimal (see
   * {@link reportCsvRow}); each cell is RFC-4180 escaped before joining. The
   * controller pipes each yielded chunk straight to the response.
   */
  async *streamReportCsv(
    key: ReportKey,
    query: ReportQuery,
    lang: ReportLocale | null = null,
  ): AsyncGenerator<string> {
    const { columns, rows } = await this.computeReport(
      key,
      reportWindowInput(query),
      lang,
      query.locationId,
    );
    yield `${columns.map((column) => csvCell(column.label)).join(',')}\r\n`;
    for (const row of rows) {
      yield `${reportCsvRow(columns, row).map(csvCell).join(',')}\r\n`;
    }
  }

  /**
   * Build one report as an XLSX workbook buffer. Reports are bounded aggregates, so
   * the workbook is assembled in memory (see {@link buildReportWorkbook}); money
   * cells are numeric major units and percentages numeric, so the spreadsheet can
   * sum and sort them.
   */
  async buildReportXlsx(
    key: ReportKey,
    query: ReportQuery,
    lang: ReportLocale | null = null,
  ): Promise<Buffer> {
    const { name, columns, rows } = await this.computeReport(
      key,
      reportWindowInput(query),
      lang,
      query.locationId,
    );
    const headers = columns.map((column) => column.label);
    const cells = rows.map((row) => reportXlsxRow(columns, row));
    return buildReportWorkbook(name, headers, cells);
  }

  /* ---------------------------------------------------------------------- */
  /*  Computation                                                            */
  /* ---------------------------------------------------------------------- */

  /** Resolve a report to its columns, rows, and (for money reports) currency. */
  private async computeReport(
    key: ReportKey,
    input: ReportWindowInput,
    lang: ReportLocale | null,
    locationId?: string,
  ): Promise<ComputedReport> {
    // The gym's own zone, for the same reason the dashboard passes it: "today"
    // and "this month" are calendar questions, and UTC answers them wrong for
    // the first hours of every day in Tbilisi.
    const locale = await this.locale.get();
    const win = resolveWindow(input, locale.timezone);
    // The language the CALLER reads, when it said (the console forwards its own
    // interface language); the gym's own otherwise (a scheduled export, the digest).
    const language = lang ?? resolveEmailLocale(locale.language);
    const s = reportStrings(language);
    const computed = await this.computeRows(key, win, s, locationId);
    return {
      ...computed,
      name: s.catalogue[key].name,
      columns: localizeColumns(key, computed.columns, language),
      window: win,
    };
  }

  /**
   * Dispatch one report key to its aggregate over an already-resolved window.
   * `s` is the language for the values a report WRITES ITSELF ("No plan", a
   * payment method); the labels around them are localised by the caller.
   */
  private async computeRows(
    key: ReportKey,
    win: ReportWindow,
    s: ReportStrings,
    requested: string | undefined,
  ): Promise<Omit<ComputedReport, 'window'>> {
    const definition = REPORT_DEFINITIONS[key];
    // Resolved once, here: a gym-wide report never sees the branch, so no later
    // edit inside its method can start filtering it on a proxy by accident.
    const locationId = isGymWideReport(key) ? undefined : requested;

    switch (key) {
      /* ---- Sales -------------------------------------------------------- */
      case 'sales-summary': {
        const [currency, rows] = await Promise.all([
          this.resolveCurrency(),
          this.salesSummary(win, locationId),
        ]);
        return { name: definition.name, currency, columns: definition.columns, rows };
      }
      case 'sales-by-payment-method': {
        const [currency, rows] = await Promise.all([
          this.resolveCurrency(),
          this.salesByPaymentMethod(win, s, locationId),
        ]);
        return { name: definition.name, currency, columns: definition.columns, rows };
      }
      case 'plan-performance': {
        const [currency, rows] = await Promise.all([
          this.resolveCurrency(),
          this.planPerformance(win, s, locationId),
        ]);
        return { name: definition.name, currency, columns: definition.columns, rows };
      }
      case 'sales-by-staff': {
        const [currency, rows] = await Promise.all([
          this.resolveCurrency(),
          this.salesByStaff(win, s, locationId),
        ]);
        return { name: definition.name, currency, columns: definition.columns, rows };
      }
      case 'discounts-and-promotions': {
        const [currency, rows] = await Promise.all([
          this.resolveCurrency(),
          // Gym-wide under every branch: see GYM_WIDE_REPORTS below.
          this.discountsAndPromotions(win),
        ]);
        return { name: definition.name, currency, columns: definition.columns, rows };
      }
      case 'refunds-detail': {
        const [currency, rows] = await Promise.all([
          this.resolveCurrency(),
          this.refundsDetail(win, s, locationId),
        ]);
        return { name: definition.name, currency, columns: definition.columns, rows };
      }
      case 'sales-transactions': {
        const [currency, rows] = await Promise.all([
          this.resolveCurrency(),
          this.salesTransactions(win, s, locationId),
        ]);
        return { name: definition.name, currency, columns: definition.columns, rows };
      }
      case 'daily-reconciliation': {
        const [currency, rows] = await Promise.all([
          this.resolveCurrency(),
          this.dailyReconciliation(win, locationId),
        ]);
        return { name: definition.name, currency, columns: definition.columns, rows };
      }
      case 'pos-transaction-log': {
        const [currency, rows] = await Promise.all([
          this.resolveCurrency(),
          this.posTransactionLog(win, s, locationId),
        ]);
        return { name: definition.name, currency, columns: definition.columns, rows };
      }

      /* ---- Revenue ------------------------------------------------------- */
      case 'revenue-summary': {
        const [currency, rows] = await Promise.all([
          this.resolveCurrency(),
          this.revenueSummary(win, locationId),
        ]);
        return { name: definition.name, currency, columns: definition.columns, rows };
      }
      case 'revenue-by-location': {
        const [currency, rows] = await Promise.all([
          this.resolveCurrency(),
          this.revenueByLocation(win, s, locationId),
        ]);
        return { name: definition.name, currency, columns: definition.columns, rows };
      }
      case 'revenue-by-payment-method': {
        const [currency, rows] = await Promise.all([
          this.resolveCurrency(),
          this.revenueByPaymentMethod(win, s, locationId),
        ]);
        return { name: definition.name, currency, columns: definition.columns, rows };
      }
      case 'outstanding-invoices': {
        const [currency, rows] = await Promise.all([
          this.resolveCurrency(),
          this.outstandingInvoices(win, s, locationId),
        ]);
        return { name: definition.name, currency, columns: definition.columns, rows };
      }
      case 'projected-revenue': {
        const [currency, rows] = await Promise.all([
          this.resolveCurrency(),
          this.projectedRevenue(win, s, locationId),
        ]);
        return { name: definition.name, currency, columns: definition.columns, rows };
      }
      case 'refunds-accounting': {
        const [currency, rows] = await Promise.all([
          this.resolveCurrency(),
          this.refundsAccounting(win, locationId),
        ]);
        return { name: definition.name, currency, columns: definition.columns, rows };
      }
      case 'revenue-by-channel': {
        const [currency, rows] = await Promise.all([
          this.resolveCurrency(),
          this.revenueByChannel(win, locationId),
        ]);
        return { name: definition.name, currency, columns: definition.columns, rows };
      }
      /* ---- Classes ------------------------------------------------------- */
      case 'product-sales': {
        const [currency, rows] = await Promise.all([
          this.resolveCurrency(),
          this.productSales(win, s, locationId),
        ]);
        return { name: definition.name, currency, columns: definition.columns, rows };
      }
      case 'product-sales-detail': {
        const [currency, rows] = await Promise.all([
          this.resolveCurrency(),
          this.productSalesDetail(win, s, locationId),
        ]);
        return { name: definition.name, currency, columns: definition.columns, rows };
      }
      case 'stock-inventory': {
        const [currency, rows] = await Promise.all([
          this.resolveCurrency(),
          this.stockInventory(s, locationId),
        ]);
        return { name: definition.name, currency, columns: definition.columns, rows };
      }
      case 'stock-movements': {
        const [currency, rows] = await Promise.all([
          this.resolveCurrency(),
          this.stockMovements(win, s, locationId),
        ]);
        return { name: definition.name, currency, columns: definition.columns, rows };
      }
      case 'attendance-by-class':
        return {
          name: definition.name,
          currency: await this.resolveCurrency(),
          columns: definition.columns,
          rows: await this.attendanceByClass(win, s, locationId),
        };
      case 'class-utilization':
        return {
          name: definition.name,
          currency: await this.resolveCurrency(),
          columns: definition.columns,
          rows: await this.classUtilization(win, s, locationId),
        };
      case 'class-cancellations':
        return {
          name: definition.name,
          currency: await this.resolveCurrency(),
          columns: definition.columns,
          rows: await this.classCancellations(win, s, locationId),
        };
      case 'waitlist-demand':
        return {
          name: definition.name,
          currency: await this.resolveCurrency(),
          columns: definition.columns,
          rows: await this.waitlistDemand(win, s, locationId),
        };
      case 'pt-sessions':
        return {
          name: definition.name,
          currency: await this.resolveCurrency(),
          columns: definition.columns,
          rows: await this.ptSessions(win, s, locationId),
        };

      /* ---- Trainers & staff ---------------------------------------------- */
      case 'credit-usage': {
        const [currency, rows] = await Promise.all([
          this.resolveCurrency(),
          this.creditUsage(win, s, locationId),
        ]);
        return { name: definition.name, currency, columns: definition.columns, rows };
      }
      case 'trainer-sales': {
        const [currency, rows] = await Promise.all([
          this.resolveCurrency(),
          this.trainerSales(win, s, locationId),
        ]);
        return { name: definition.name, currency, columns: definition.columns, rows };
      }
      case 'trainer-sales-detail': {
        const [currency, rows] = await Promise.all([
          this.resolveCurrency(),
          this.trainerSalesDetail(win, s, locationId),
        ]);
        return { name: definition.name, currency, columns: definition.columns, rows };
      }
      case 'staff-schedule': {
        const [currency, rows] = await Promise.all([
          this.resolveCurrency(),
          this.staffSchedule(win, s, locationId),
        ]);
        return { name: definition.name, currency, columns: definition.columns, rows };
      }
      case 'audit-log': {
        const [currency, rows] = await Promise.all([
          this.resolveCurrency(), // Gym-wide: see GYM_WIDE_REPORTS.
          this.auditLog(win, s),
        ]);
        return { name: definition.name, currency, columns: definition.columns, rows };
      }
      case 'trainer-activity': {
        const [currency, rows] = await Promise.all([
          this.resolveCurrency(),
          this.trainerActivity(win, s, locationId),
        ]);
        return { name: definition.name, currency, columns: definition.columns, rows };
      }
      case 'trainer-activity-detail': {
        const [currency, rows] = await Promise.all([
          this.resolveCurrency(),
          this.trainerActivityDetail(win, s, locationId),
        ]);
        return { name: definition.name, currency, columns: definition.columns, rows };
      }
      case 'trainer-performance':
        return {
          name: definition.name,
          currency: await this.resolveCurrency(),
          columns: definition.columns,
          rows: await this.trainerPerformance(win, s, locationId),
        };
      /* ---- Members ------------------------------------------------------- */
      case 'membership-movement':
        return {
          name: definition.name,
          currency: await this.resolveCurrency(),
          columns: definition.columns,
          rows: await this.membershipMovement(win, locationId),
        };
      case 'retention-and-churn':
        return {
          name: definition.name,
          currency: await this.resolveCurrency(),
          columns: definition.columns,
          rows: await this.retentionAndChurn(win, locationId),
        };
      case 'members-at-risk':
        return {
          name: definition.name,
          currency: await this.resolveCurrency(),
          columns: definition.columns,
          rows: await this.membersAtRisk(win, s, locationId),
        };
      case 'expiring-memberships':
        return {
          name: definition.name,
          currency: await this.resolveCurrency(),
          columns: definition.columns,
          rows: await this.expiringMemberships(win, s, locationId),
        };
      case 'member-roster':
        return {
          name: definition.name,
          currency: await this.resolveCurrency(),
          columns: definition.columns,
          rows: await this.memberRoster(win, s, locationId),
        };
      case 'member-check-in-log':
        return {
          name: definition.name,
          currency: await this.resolveCurrency(),
          columns: definition.columns,
          rows: await this.memberCheckInLog(win, s, locationId),
        };
      case 'upcoming-occasions':
        return {
          name: definition.name,
          currency: await this.resolveCurrency(),
          columns: definition.columns,
          rows: await this.upcomingOccasions(win, s, locationId),
        };
      case 'no-show-rate':
        return {
          name: definition.name,
          currency: await this.resolveCurrency(),
          columns: definition.columns,
          rows: await this.noShowRate(win, s, locationId),
        };
    }
  }

  /**
   * The gym's reporting currency — its configured `settings.locale.currency`,
   * mirroring {@link AnalyticsService}.
   *
   * This used to be read off the most recent captured payment, so a gym that had
   * taken no money was reported in `USD` regardless of what it had configured, and
   * one foreign payment relabelled every column. The gym states its currency in
   * Settings; that is the answer, and it is the same one the POS and the catalogue
   * use.
   */
  private async resolveCurrency(): Promise<string> {
    return (await this.locale.get()).currency;
  }

  /* ---------------------------------------------------------------------- */
  /*  Sales                                                                  */
  /* ---------------------------------------------------------------------- */

  /**
   * Gross takings, refunds and net per bucket across the window.
   *
   * Gross is captured {@link Payment} rows bucketed by when the money came in;
   * refunds are {@link Refund} rows bucketed by when the money went back out. That
   * is deliberately NOT `Payment.refundedAmount`: that column is a running total
   * against the original sale, so a refund issued this month against last month's
   * order would land in last month's bucket and quietly restate a period that has
   * already been reported. Takings in the period minus refunds in the period is
   * what a till reconciles to.
   *
   * The series is dense — a period with no takings shows a real zero, because the
   * period genuinely happened and earned nothing. That is different from the
   * catalogue's other reports, where an absent SLICE (a channel, a trainer) is
   * omitted rather than invented.
   */
  private async salesSummary(win: ReportWindow, locationId?: string): Promise<ReportRow[]> {
    const [payments, refunds] = await Promise.all([
      this.prisma.client.payment.findMany({
        where: {
          status: PaymentStatus.CAPTURED,
          createdAt: { gte: win.start, lt: win.end },
          ...atLocation(locationId),
        },
        select: { amount: true, createdAt: true },
      }),
      this.prisma.client.refund.findMany({
        where: { createdAt: { gte: win.start, lt: win.end }, ...atLocation(locationId) },
        select: { amount: true, createdAt: true },
      }),
    ]);

    const gross = emptyBuckets(win, win.zone);
    const refunded = emptyBuckets(win, win.zone);
    const orders = emptyBuckets(win, win.zone);
    for (const payment of payments) {
      const key = bucketKey(payment.createdAt, win.bucket, win.zone);
      if (gross.has(key)) {
        gross.set(key, (gross.get(key) ?? 0) + payment.amount);
        orders.set(key, (orders.get(key) ?? 0) + 1);
      }
    }
    for (const refund of refunds) {
      const key = bucketKey(refund.createdAt, win.bucket, win.zone);
      if (refunded.has(key)) {
        refunded.set(key, (refunded.get(key) ?? 0) + refund.amount);
      }
    }

    return [...gross.entries()].map(([period, grossAmount]) => {
      const refundedAmount = refunded.get(period) ?? 0;
      return {
        period,
        orders: orders.get(period) ?? 0,
        gross: grossAmount,
        refunded: refundedAmount,
        net: grossAmount - refundedAmount,
      };
    });
  }

  /**
   * Captured takings grouped by how they were settled. Unlike the channel report
   * (which derives POS vs online from the provider key), `method` is a real column
   * the till writes, so this groups in the database. A method nobody used in the
   * window is absent rather than shown as a zero row.
   */
  private async salesByPaymentMethod(
    win: ReportWindow,
    s: ReportStrings,
    locationId?: string,
  ): Promise<ReportRow[]> {
    const grouped = await this.prisma.client.payment.groupBy({
      by: ['method', 'gymPaymentMethodId'],
      where: {
        status: PaymentStatus.CAPTURED,
        createdAt: { gte: win.start, lt: win.end },
        ...atLocation(locationId),
      },
      _sum: { amount: true, refundedAmount: true },
      _count: { _all: true },
    });

    // The gym's own method names (Settings → Payment methods), for the groups that
    // carry one. A payment without one — recorded before named methods, online, or
    // by an older till — falls back to its kind's built-in label.
    const ids = [
      ...new Set(
        grouped.flatMap((group) => (group.gymPaymentMethodId ? [group.gymPaymentMethodId] : [])),
      ),
    ];
    const names = new Map(
      ids.length > 0
        ? (
            await this.prisma.client.gymPaymentMethod.findMany({
              where: { id: { in: ids } },
              select: { id: true, name: true },
            })
          ).map((row) => [row.id, row.name])
        : [],
    );

    // One row per (label, kind): every payment lands in exactly one row, so the
    // rows still add up to the window's takings. `kind` keeps the totals by
    // settlement kind readable — the cash rows are what the drawer is counted
    // against, whatever the gym called them.
    const rows = new Map<
      string,
      { method: string; kind: string; orders: number; gross: number; refunded: number }
    >();
    for (const group of grouped) {
      const kind = paymentMethodLabel(s, group.method);
      const method =
        (group.gymPaymentMethodId ? names.get(group.gymPaymentMethodId) : undefined) ?? kind;
      const key = `${group.method}|${method}`;
      const row = rows.get(key) ?? { method, kind, orders: 0, gross: 0, refunded: 0 };
      row.orders += group._count._all;
      row.gross += group._sum.amount ?? 0;
      row.refunded += group._sum.refundedAmount ?? 0;
      rows.set(key, row);
    }

    return [...rows.values()]
      .map((row) => ({
        method: row.method,
        kind: row.kind,
        orders: row.orders,
        gross: row.gross,
        refunded: row.refunded,
        net: row.gross - row.refunded,
      }))
      .sort((a, b) => b.net - a.net || a.method.localeCompare(b.method));
  }

  /**
   * Sales count and revenue per plan or package, ranked by revenue.
   *
   * Only orders that name a {@link PackagePlan} are counted. A retail sale has no
   * plan, and folding it into a "plan performance" ranking under some catch-all
   * label would answer a different question than the one asked; the POS
   * transaction log is where line-item retail lives.
   */
  private async planPerformance(
    win: ReportWindow,
    s: ReportStrings,
    locationId?: string,
  ): Promise<ReportRow[]> {
    const orders = await this.prisma.client.order.findMany({
      where: {
        createdAt: { gte: win.start, lt: win.end },
        ...atLocation(locationId),
        payment: { is: { status: PaymentStatus.CAPTURED } },
      },
      select: {
        total: true,
        packageId: true,
        package: { select: { id: true, name: true, billingInterval: true, sessionCount: true } },
        location: { select: { name: true } },
        items: {
          select: {
            label: true,
            amount: true,
            qty: true,
            productVariantId: true,
            serviceId: true,
            service: { select: { id: true, name: true, type: true } },
          },
        },
      },
    });

    // One lookup for every product sold in the window, by the product half of its ref.
    const productIds = new Set<string>();
    for (const order of orders) {
      for (const item of order.items) {
        const ref = item.productVariantId ? decodeVariantRef(item.productVariantId) : null;
        if (ref) productIds.add(ref.productId);
      }
    }
    const products = new Map<string, { name: string; category: string | null }>();
    if (productIds.size > 0) {
      const rows = await this.prisma.client.product.findMany({
        where: { id: { in: [...productIds] } },
        select: { id: true, name: true, category: { select: { name: true } } },
      });
      for (const row of rows) {
        products.set(row.id, { name: row.name, category: row.category?.name ?? null });
      }
    }

    interface Entry {
      item: string;
      category: string;
      sold: number;
      revenue: number;
      location: string;
    }
    const entries = new Map<string, Entry>();
    const add = (
      key: string,
      seed: Omit<Entry, 'sold' | 'revenue'>,
      sold: number,
      revenue: number,
    ) => {
      const entry = entries.get(key) ?? { ...seed, sold: 0, revenue: 0 };
      entry.sold += sold;
      entry.revenue += revenue;
      entries.set(key, entry);
    };

    for (const order of orders) {
      const location = order.location?.name ?? '';
      // The plan's own money is its line (the one with no product and no
      // service behind it); an order with no lines at all - an online plan
      // purchase - IS the plan. Promo lines are negative and never a plan.
      let planRevenue = 0;
      // A till sale can carry a membership beside the pack: the pack's own line is
      // the one that bears its name.
      let namedRevenue: number | null = null;
      for (const item of order.items) {
        if (item.serviceId) {
          const category =
            item.service?.type === ServiceType.PERSONAL_TRAINING
              ? s.values.categoryPersonalTraining
              : s.values.categoryService;
          add(
            `service:${item.serviceId}|${location}`,
            { item: item.service?.name ?? item.label, category, location },
            item.qty,
            item.amount,
          );
          continue;
        }
        const ref = item.productVariantId ? decodeVariantRef(item.productVariantId) : null;
        if (ref) {
          const product = products.get(ref.productId);
          add(
            `product:${ref.productId}|${location}`,
            {
              item: product?.name ?? item.label,
              category: product?.category ?? s.values.categoryUncategorised,
              location,
            },
            item.qty,
            item.amount,
          );
          continue;
        }
        if (item.amount > 0) {
          planRevenue += item.amount;
          if (item.label === order.package?.name) namedRevenue = item.amount;
        }
      }
      if (order.package) {
        const plan = order.package;
        const category =
          plan.billingInterval === PackageBillingInterval.ONE_TIME
            ? plan.sessionCount
              ? s.values.categorySessionPack
              : s.values.categoryOneTimePlan
            : s.values.categoryMembership;
        add(
          `plan:${plan.id}|${location}`,
          { item: plan.name, category, location },
          1,
          order.items.length === 0 ? order.total : (namedRevenue ?? planRevenue),
        );
      }
    }

    const total = [...entries.values()].reduce((sum, entry) => sum + entry.revenue, 0);
    return [...entries.values()]
      .sort((a, b) => b.revenue - a.revenue || a.item.localeCompare(b.item))
      .map((entry) => ({
        item: entry.item,
        category: entry.category,
        sold: entry.sold,
        revenue: entry.revenue,
        share: total > 0 ? rate(entry.revenue, total) : null,
        location: entry.location,
      }));
  }

  /**
   * Till takings per staff member over the window.
   *
   * Gross is what the seller captured; net subtracts what came back against those
   * same sales, so a seller is not credited with a refunded one. Sales with no
   * seller get their OWN row rather than being dropped: every self-serve online
   * purchase lands there, as does every till sale rung before the attribution
   * existed, and hiding them would make the rows fail to add up to the gym's total.
   */
  private async salesByStaff(
    win: ReportWindow,
    s: ReportStrings,
    locationId?: string,
  ): Promise<ReportRow[]> {
    const orders = await this.prisma.client.order.findMany({
      where: {
        createdAt: { gte: win.start, lt: win.end },
        ...atLocation(locationId),
        payment: { is: { status: PaymentStatus.CAPTURED } },
      },
      select: {
        soldById: true,
        payment: { select: { amount: true, refundedAmount: true } },
        soldBy: {
          select: {
            role: true,
            firstName: true,
            lastName: true,
            user: { select: { name: true } },
          },
        },
      },
    });

    const byStaff = new Map<
      string,
      { staff: string; role: string; orders: number; gross: number; net: number }
    >();
    for (const order of orders) {
      const key = order.soldById ?? UNATTRIBUTED_KEY;
      const entry = byStaff.get(key) ?? {
        staff: order.soldBy
          ? staffName(order.soldBy, s.values.unattributed)
          : s.values.unattributed,
        role: order.soldBy?.role ?? '',
        orders: 0,
        gross: 0,
        net: 0,
      };
      const gross = order.payment?.amount ?? 0;
      entry.orders += 1;
      entry.gross += gross;
      entry.net += gross - (order.payment?.refundedAmount ?? 0);
      byStaff.set(key, entry);
    }

    return [...byStaff.values()].sort((a, b) => b.net - a.net || a.staff.localeCompare(b.staff));
  }

  /**
   * Every promo code redeemed in the window, with what it gave away. Reads the
   * {@link PromoRedemption} ledger rather than `PromoCode.usedCount`, because that
   * counter is a lifetime running total and cannot be windowed — and because the
   * ledger is the only place the discounted AMOUNT is recorded.
   *
   * GYM-WIDE under every branch filter (`GYM_WIDE_REPORT_KEYS`): a redemption has
   * no branch, no order relation to hop through, and no member for a walk-in. An
   * empty table here would read as "this branch gave nothing away".
   */
  private async discountsAndPromotions(win: ReportWindow): Promise<ReportRow[]> {
    const redemptions = await this.prisma.client.promoRedemption.findMany({
      where: { createdAt: { gte: win.start, lt: win.end } },
      select: {
        discountAmount: true,
        promoCode: { select: { id: true, code: true, discountType: true } },
      },
    });

    const byCode = new Map<
      string,
      { code: string; discountType: string; redemptions: number; discountGiven: number }
    >();
    for (const redemption of redemptions) {
      const entry = byCode.get(redemption.promoCode.id) ?? {
        code: redemption.promoCode.code,
        discountType: redemption.promoCode.discountType,
        redemptions: 0,
        discountGiven: 0,
      };
      entry.redemptions += 1;
      entry.discountGiven += redemption.discountAmount;
      byCode.set(redemption.promoCode.id, entry);
    }

    return [...byCode.values()].sort(
      (a, b) => b.discountGiven - a.discountGiven || a.code.localeCompare(b.code),
    );
  }

  /**
   * Every refund in the window, line by line, newest first — the operational view
   * the summary total cannot give: which sale, how much, why, and who issued it.
   *
   * `processedBy` reads the refund's OWN operator rather than the order's
   * `REFUNDED` status event, which is written only once a capture is fully
   * reversed and so names nobody for a partial refund.
   */
  private async refundsDetail(
    win: ReportWindow,
    s: ReportStrings,
    locationId?: string,
  ): Promise<ReportRow[]> {
    const refunds = await this.prisma.client.refund.findMany({
      where: { createdAt: { gte: win.start, lt: win.end }, ...atLocation(locationId) },
      select: {
        createdAt: true,
        orderId: true,
        amount: true,
        reason: true,
        processedBy: {
          select: { firstName: true, lastName: true, user: { select: { name: true } } },
        },
        order: {
          select: {
            customerName: true,
            member: {
              select: { firstName: true, lastName: true, user: { select: { name: true } } },
            },
            location: { select: { name: true } },
            items: { select: { label: true } },
          },
        },
      },
      orderBy: { createdAt: 'desc' },
      take: DETAIL_ROW_LIMIT,
    });

    return refunds.map((refund) => ({
      date: isoDate(refund.createdAt, win.zone),
      time: clockTime(refund.createdAt, win.zone),
      customer: refund.order.member
        ? memberName(refund.order.member, s.values.unknownMember)
        : (refund.order.customerName ?? s.values.guest),
      order: shortId(refund.orderId),
      items: refund.order.items.map((item) => item.label).join(', '),
      amount: refund.amount,
      reason: refund.reason,
      processedBy: refund.processedBy
        ? staffName(refund.processedBy, s.values.unattributed)
        : s.values.unattributed,
      location: refund.order.location?.name ?? '',
    }));
  }

  /**
   * Receipt-level till detail — one row per POS sale, newest first, with its lines
   * folded into a single readable cell.
   *
   * Scoped to `pos`-provider payments, the same test the order roster's POS filter
   * uses, so "what the till sold" means one thing across the console.
   */
  private async posTransactionLog(
    win: ReportWindow,
    s: ReportStrings,
    locationId?: string,
  ): Promise<ReportRow[]> {
    const orders = await this.prisma.client.order.findMany({
      where: {
        createdAt: { gte: win.start, lt: win.end },
        ...atLocation(locationId),
        payment: { is: { provider: POS_PROVIDER } },
      },
      select: {
        id: true,
        createdAt: true,
        total: true,
        items: { select: { label: true, qty: true } },
        payment: { select: { method: true, gymPaymentMethod: { select: { name: true } } } },
        soldBy: {
          select: { firstName: true, lastName: true, user: { select: { name: true } } },
        },
      },
      orderBy: { createdAt: 'desc' },
      take: DETAIL_ROW_LIMIT,
    });

    return orders.map((order) => ({
      date: isoDate(order.createdAt, win.zone),
      time: clockTime(order.createdAt, win.zone),
      order: shortId(order.id),
      items: order.items.map((item) => item.label).join(', '),
      method: order.payment ? paymentLabel(s, order.payment) : '',
      total: order.total,
      staff: order.soldBy ? staffName(order.soldBy, s.values.unattributed) : s.values.unattributed,
    }));
  }

  /**
   * Each day's takings split by how the money was collected, beside the refunds
   * issued that day and the receipts behind the total - the end-of-day sheet.
   *
   * Always by calendar DAY in the gym's zone, whatever bucket the window would
   * otherwise use: a reconciliation is done against a day's till, and a weekly
   * row would have nothing to be checked against. Days with no sales are real
   * zero rows, so a closed Sunday reads as closed rather than missing.
   *
   * The columns follow the till's own vocabulary: cash, card at the till and a
   * bank transfer the desk recorded are the named `pos`-provider methods;
   * everything captured by a gateway is "online"; whatever is left (a member's
   * account balance today, any method the till learns later) is "other", so
   * the five method columns always add up to the day's total.
   */
  private async dailyReconciliation(win: ReportWindow, locationId?: string): Promise<ReportRow[]> {
    const days: ReportWindow = { ...win, bucket: 'day' };
    const [payments, refunds] = await Promise.all([
      this.prisma.client.payment.findMany({
        where: {
          status: PaymentStatus.CAPTURED,
          createdAt: { gte: win.start, lt: win.end },
          ...atLocation(locationId),
        },
        select: { amount: true, createdAt: true, method: true, provider: true, orderId: true },
        orderBy: { createdAt: 'asc' },
      }),
      this.prisma.client.refund.findMany({
        where: { createdAt: { gte: win.start, lt: win.end }, ...atLocation(locationId) },
        select: { amount: true, createdAt: true },
      }),
    ]);

    interface Day {
      total: number;
      cash: number;
      card: number;
      online: number;
      bankTransfer: number;
      other: number;
      refunds: number;
      transactions: number;
      references: string[];
    }
    const byDay = new Map<string, Day>();
    for (const key of emptyBuckets(days, win.zone).keys()) {
      byDay.set(key, {
        total: 0,
        cash: 0,
        card: 0,
        online: 0,
        bankTransfer: 0,
        other: 0,
        refunds: 0,
        transactions: 0,
        references: [],
      });
    }
    for (const payment of payments) {
      const day = byDay.get(bucketKey(payment.createdAt, 'day', win.zone));
      if (!day) continue;
      day.total += payment.amount;
      day.transactions += 1;
      day.references.push(shortId(payment.orderId));
      if (deriveOrderChannel(payment.provider) !== 'POS') {
        day.online += payment.amount;
      } else if (payment.method === PaymentMethod.CASH) {
        day.cash += payment.amount;
      } else if (payment.method === PaymentMethod.BANK_TRANSFER) {
        day.bankTransfer += payment.amount;
      } else if (payment.method === PaymentMethod.CARD) {
        day.card += payment.amount;
      } else {
        day.other += payment.amount;
      }
    }
    for (const refund of refunds) {
      const day = byDay.get(bucketKey(refund.createdAt, 'day', win.zone));
      if (day) day.refunds += refund.amount;
    }

    return [...byDay.entries()].map(([date, day]) => ({
      date,
      total: day.total,
      cash: day.cash,
      card: day.card,
      online: day.online,
      bankTransfer: day.bankTransfer,
      other: day.other,
      refunds: day.refunds,
      transactions: day.transactions,
      references: day.references.join(', '),
    }));
  }

  /**
   * Every sale in the window, one row per transaction, across BOTH channels -
   * the till and the online shop - where {@link posTransactionLog} is the till
   * alone. A transaction is an `Order`: its lines are folded into one cell the
   * way the POS log folds them, and the category cell names what those lines
   * were - a shelved product's own category, a service, a membership plan -
   * as a distinct list, because one basket can hold a towel and a plan.
   *
   * Product categories are not reachable through the order line: an
   * `OrderItem.productVariantId` is the cart's `"<productId>:<segment>"` wire
   * ref, not a foreign key, so the product half is decoded and looked up in one
   * query for the whole page of rows.
   *
   * Status is the order's own, except that a paid order with money handed back
   * but not all of it reads "partially refunded" - `OrderStatus` has no such
   * state, and "paid" would hide the refund.
   */
  private async salesTransactions(
    win: ReportWindow,
    s: ReportStrings,
    locationId?: string,
  ): Promise<ReportRow[]> {
    const orders = await this.prisma.client.order.findMany({
      where: { createdAt: { gte: win.start, lt: win.end }, ...atLocation(locationId) },
      select: {
        id: true,
        createdAt: true,
        total: true,
        status: true,
        customerName: true,
        packageId: true,
        member: {
          select: { firstName: true, lastName: true, user: { select: { name: true } } },
        },
        location: { select: { name: true } },
        items: { select: { label: true, productVariantId: true, serviceId: true } },
        payment: {
          select: {
            method: true,
            provider: true,
            refundedAmount: true,
            gymPaymentMethod: { select: { name: true } },
          },
        },
        soldBy: {
          select: { firstName: true, lastName: true, user: { select: { name: true } } },
        },
      },
      orderBy: { createdAt: 'desc' },
      take: DETAIL_ROW_LIMIT,
    });

    // One lookup for every product sold on the page, by the product half of its ref.
    const productIds = new Set<string>();
    for (const order of orders) {
      for (const item of order.items) {
        const ref = item.productVariantId ? decodeVariantRef(item.productVariantId) : null;
        if (ref) productIds.add(ref.productId);
      }
    }
    const categoryByProduct = new Map<string, string | null>();
    if (productIds.size > 0) {
      const products = await this.prisma.client.product.findMany({
        where: { id: { in: [...productIds] } },
        select: { id: true, category: { select: { name: true } } },
      });
      for (const product of products) {
        categoryByProduct.set(product.id, product.category?.name ?? null);
      }
    }

    return orders.map((order) => {
      const categories = new Set<string>();
      if (order.packageId) categories.add(s.values.categoryPlan);
      for (const item of order.items) {
        if (item.serviceId) {
          categories.add(s.values.categoryService);
          continue;
        }
        const ref = item.productVariantId ? decodeVariantRef(item.productVariantId) : null;
        if (ref) {
          categories.add(categoryByProduct.get(ref.productId) ?? s.values.categoryUncategorised);
        }
      }
      const refunded = order.payment?.refundedAmount ?? 0;
      const statusKey =
        order.status === OrderStatus.PAID && refunded > 0 && refunded < order.total
          ? 'PARTIALLY_REFUNDED'
          : order.status;
      return {
        date: isoDate(order.createdAt, win.zone),
        time: clockTime(order.createdAt, win.zone),
        reference: shortId(order.id),
        customer: order.member
          ? memberName(order.member, s.values.unknownMember)
          : (order.customerName ?? s.values.guest),
        items: order.items.map((item) => item.label).join(', '),
        category: [...categories].join(', '),
        amount: order.total,
        method: order.payment ? paymentLabel(s, order.payment) : '',
        channel:
          deriveOrderChannel(order.payment?.provider) === 'POS'
            ? s.values.channelPos
            : s.values.channelOnline,
        location: order.location?.name ?? '',
        staff: order.soldBy
          ? staffName(order.soldBy, s.values.unattributed)
          : s.values.unattributed,
        status: s.values.statuses[statusKey] ?? statusKey,
      };
    });
  }

  /* ---------------------------------------------------------------------- */
  /*  Products                                                               */
  /* ---------------------------------------------------------------------- */

  /**
   * The products behind a set of ids, with their variants parsed - one lookup
   * for a whole report's worth of lines. A variant's SKU and stock live in the
   * product's `variants` JSON; its cost is the product's (there is no per-variant
   * cost), and its category is the product's.
   */
  private async loadProducts(ids: Iterable<string>): Promise<Map<string, ProductRecord>> {
    const wanted = [...new Set(ids)];
    if (wanted.length === 0) return new Map();
    const rows = await this.prisma.client.product.findMany({
      where: { id: { in: wanted } },
      select: {
        id: true,
        name: true,
        costAmount: true,
        priceAmount: true,
        stock: true,
        lowStockThreshold: true,
        category: { select: { name: true } },
        variants: true,
      },
    });
    return new Map(rows.map((row) => [row.id, toProductRecord(row)]));
  }

  /** Every product line sold in the window, resolved to its product and variant. */
  private async soldProductLines(
    win: ReportWindow,
    s: ReportStrings,
    locationId?: string,
  ): Promise<SoldLine[]> {
    const orders = await this.prisma.client.order.findMany({
      where: {
        createdAt: { gte: win.start, lt: win.end },
        ...atLocation(locationId),
        payment: { is: { status: PaymentStatus.CAPTURED } },
      },
      select: {
        id: true,
        createdAt: true,
        customerName: true,
        member: {
          select: { firstName: true, lastName: true, user: { select: { name: true } } },
        },
        location: { select: { name: true } },
        soldBy: {
          select: { firstName: true, lastName: true, user: { select: { name: true } } },
        },
        payment: {
          select: { method: true, provider: true, gymPaymentMethod: { select: { name: true } } },
        },
        items: { select: { label: true, amount: true, qty: true, productVariantId: true } },
      },
      orderBy: { createdAt: 'asc' },
      take: DETAIL_ROW_LIMIT,
    });
    const refs = orders.flatMap((order) =>
      order.items.map((item) =>
        item.productVariantId ? decodeVariantRef(item.productVariantId) : null,
      ),
    );
    const products = await this.loadProducts(refs.flatMap((ref) => (ref ? [ref.productId] : [])));

    const lines: SoldLine[] = [];
    for (const order of orders) {
      for (const item of order.items) {
        const ref = item.productVariantId ? decodeVariantRef(item.productVariantId) : null;
        if (!ref) continue;
        const product = products.get(ref.productId);
        const variant =
          ref.variantIndex === null ? null : (product?.variants[ref.variantIndex] ?? null);
        const cost = product?.costAmount ?? null;
        lines.push({
          order,
          item,
          productId: ref.productId,
          variantIndex: ref.variantIndex,
          product: product?.name ?? item.label,
          variant: variant?.name ?? '',
          sku: variant?.sku ?? '',
          category: product?.category ?? s.values.categoryUncategorised,
          cost: cost === null ? null : cost * item.qty,
          channel: deriveOrderChannel(order.payment?.provider),
        });
      }
    }
    return lines;
  }

  /**
   * Product performance per product, variant and branch: quantity, sales value,
   * cost of goods, gross margin, average price, the POS / online split, and how
   * many sales carried it. Cost of goods is the product's recorded cost times the
   * quantity; a product with no cost on file reads null for cost and margin
   * rather than a margin of 100%.
   */
  private async productSales(
    win: ReportWindow,
    s: ReportStrings,
    locationId?: string,
  ): Promise<ReportRow[]> {
    const lines = await this.soldProductLines(win, s, locationId);
    interface Entry {
      product: string;
      variant: string;
      sku: string;
      category: string;
      quantity: number;
      revenue: number;
      cogs: number | null;
      posSales: number;
      onlineSales: number;
      orders: Set<string>;
      location: string;
    }
    const entries = new Map<string, Entry>();
    for (const line of lines) {
      const location = line.order.location?.name ?? '';
      const key = `${line.productId}:${line.variantIndex ?? 'base'}|${location}`;
      const entry = entries.get(key) ?? {
        product: line.product,
        variant: line.variant,
        sku: line.sku,
        category: line.category,
        quantity: 0,
        revenue: 0,
        cogs: line.cost === null ? null : 0,
        posSales: 0,
        onlineSales: 0,
        orders: new Set<string>(),
        location,
      };
      entry.quantity += line.item.qty;
      entry.revenue += line.item.amount;
      if (entry.cogs !== null && line.cost !== null) entry.cogs += line.cost;
      if (line.channel === 'POS') entry.posSales += line.item.amount;
      else entry.onlineSales += line.item.amount;
      entry.orders.add(line.order.id);
      entries.set(key, entry);
    }
    return [...entries.values()]
      .sort((a, b) => b.revenue - a.revenue || a.product.localeCompare(b.product))
      .map((entry) => {
        const margin = entry.cogs === null ? null : entry.revenue - entry.cogs;
        return {
          product: entry.product,
          variant: entry.variant,
          sku: entry.sku,
          category: entry.category,
          quantity: entry.quantity,
          revenue: entry.revenue,
          cogs: entry.cogs,
          margin,
          marginPct: margin === null || entry.revenue === 0 ? null : rate(margin, entry.revenue),
          avgPrice: entry.quantity > 0 ? Math.round(entry.revenue / entry.quantity) : null,
          posSales: entry.posSales,
          onlineSales: entry.onlineSales,
          transactions: entry.orders.size,
          location: entry.location,
        };
      });
  }

  /** Every product line sold in the window, one row each, oldest first. */
  private async productSalesDetail(
    win: ReportWindow,
    s: ReportStrings,
    locationId?: string,
  ): Promise<ReportRow[]> {
    const lines = await this.soldProductLines(win, s, locationId);
    return lines.map((line) => ({
      date: isoDate(line.order.createdAt, win.zone),
      time: clockTime(line.order.createdAt, win.zone),
      product: line.product,
      variant: line.variant,
      quantity: line.item.qty,
      customer: line.order.member
        ? memberName(line.order.member, s.values.unknownMember)
        : (line.order.customerName ?? s.values.guest),
      channel: line.channel === 'POS' ? s.values.channelPos : s.values.channelOnline,
      price: line.item.amount,
      cost: line.cost,
      margin: line.cost === null ? null : line.item.amount - line.cost,
      method: line.order.payment ? paymentLabel(s, line.order.payment) : '',
      location: line.order.location?.name ?? '',
      staff: line.order.soldBy
        ? staffName(line.order.soldBy, s.values.unattributed)
        : s.values.unattributed,
      reference: shortId(line.order.id),
    }));
  }

  /**
   * Every stock position - a product's base count, or each of its variants -
   * with its value and a status against its low-stock threshold. A snapshot:
   * the reporting window does not apply.
   *
   * BRANCH-AWARE through {@link ProductStock}, the per-branch shelf Stage 4 made
   * the source of truth. Inventory AGGREGATES rather than expands - the Stage 4
   * decision the product console already follows: one row per position in both
   * modes, carrying the selected branch's count and its own cushion (branch, then
   * product) when a branch is set, and the gym-wide roll-up `Product.stock` has
   * always meant when not. So there is still no location column.
   *
   * A product with NO row at the selected branch reads "not tracked", never zero:
   * nothing was counted there, which is a different claim from "somebody counted
   * and found none" (`branchPositionStock` in the product service reads it the
   * same way). The product list itself is not narrowed by `Product.locationId`:
   * that column says where a product is OFFERED, not where its units are.
   */
  private async stockInventory(s: ReportStrings, locationId?: string): Promise<ReportRow[]> {
    const rows = await this.prisma.client.product.findMany({
      select: {
        id: true,
        name: true,
        costAmount: true,
        priceAmount: true,
        stock: true,
        lowStockThreshold: true,
        category: { select: { name: true } },
        variants: true,
      },
      orderBy: { name: 'asc' },
      take: DETAIL_ROW_LIMIT,
    });
    const holdings = new Map<
      string,
      { stock: number | null; variants: number[]; lowStockThreshold: number | null }
    >();
    if (locationId !== undefined && rows.length > 0) {
      const held = await this.prisma.client.productStock.findMany({
        where: { locationId, productId: { in: rows.map((row) => row.id) } },
        select: { productId: true, stock: true, variants: true, lowStockThreshold: true },
      });
      for (const entry of held) {
        holdings.set(entry.productId, {
          stock: entry.stock,
          variants: parseBranchCounts(entry.variants),
          lowStockThreshold: entry.lowStockThreshold,
        });
      }
    }
    const out: ReportRow[] = [];
    for (const row of rows) {
      const product = toProductRecord(row);
      const holding = holdings.get(product.id);
      // One position's count: the gym roll-up with no branch; with one, that
      // branch's shelf - `null` when the branch has no row for this product, and
      // a real `0` for a variant slot the branch row has not grown to yet.
      const onHand = (variantIndex: number | null, gymWide: number | null): number | null => {
        if (locationId === undefined) return gymWide;
        if (!holding) return null;
        return variantIndex === null ? holding.stock : (holding.variants[variantIndex] ?? 0);
      };
      const threshold =
        locationId === undefined
          ? product.lowStockThreshold
          : (holding?.lowStockThreshold ?? product.lowStockThreshold);
      const positions: Array<{ variant: string; sku: string; stock: number | null }> =
        product.variants.length > 0
          ? product.variants.map((variant, index) => ({
              variant: variant.name,
              sku: variant.sku,
              stock: onHand(index, variant.stock),
            }))
          : [{ variant: '', sku: '', stock: onHand(null, product.stock) }];
      for (const position of positions) {
        const status =
          position.stock === null
            ? 'notTracked'
            : position.stock === 0
              ? 'outOfStock'
              : threshold !== null && position.stock <= threshold
                ? 'lowStock'
                : 'inStock';
        out.push({
          product: product.name,
          variant: position.variant,
          sku: position.sku,
          stock: position.stock,
          unitCost: product.costAmount,
          stockValue:
            position.stock === null || product.costAmount === null
              ? null
              : position.stock * product.costAmount,
          threshold,
          status: s.values.stockStatuses[status] ?? status,
        });
      }
    }
    return out;
  }

  /**
   * Every stock movement in the window, oldest first - the ledger read forward.
   *
   * The type is the reason in the desk's words, with two refinements the ledger
   * does not store directly: a `RECEIVE` carrying the product form's opening
   * note is the initial stock, and a `SALE` reads as a POS or online sale by the
   * channel of the order behind it. Write-offs are one reason in the ledger
   * (damaged, lost, expired and internal use are told apart only by the note),
   * so they read as one type here.
   *
   * Actors are looked up by their bare user id, as the console's own ledger view
   * does: a movement outlives the staff member who made it.
   */
  private async stockMovements(
    win: ReportWindow,
    s: ReportStrings,
    locationId?: string,
  ): Promise<ReportRow[]> {
    const movements = await this.prisma.client.stockMovement.findMany({
      where: { createdAt: { gte: win.start, lt: win.end }, ...atLocation(locationId) },
      select: {
        createdAt: true,
        variantIndex: true,
        variantLabel: true,
        delta: true,
        resultingStock: true,
        reason: true,
        note: true,
        actorId: true,
        orderId: true,
        product: { select: { id: true, name: true, costAmount: true, variants: true } },
      },
      orderBy: { createdAt: 'asc' },
      take: DETAIL_ROW_LIMIT,
    });
    const orderIds = [...new Set(movements.flatMap((m) => (m.orderId ? [m.orderId] : [])))];
    const actorIds = [...new Set(movements.flatMap((m) => (m.actorId ? [m.actorId] : [])))];
    const [orders, users] = await Promise.all([
      orderIds.length === 0
        ? Promise.resolve([])
        : this.prisma.client.order.findMany({
            where: { id: { in: orderIds } },
            select: { id: true, payment: { select: { provider: true } } },
          }),
      actorIds.length === 0
        ? Promise.resolve([])
        : this.prisma.client.user.findMany({
            where: { id: { in: actorIds } },
            select: { id: true, name: true, email: true },
          }),
    ]);
    const channelByOrder = new Map(
      orders.map((order) => [order.id, deriveOrderChannel(order.payment?.provider)]),
    );
    const nameByActor = new Map(users.map((user) => [user.id, user.name || user.email]));

    return movements.map((movement) => {
      const variants = parseVariants(movement.product.variants);
      const variant =
        movement.variantIndex === null ? null : (variants[movement.variantIndex] ?? null);
      let type: string;
      switch (movement.reason) {
        case StockMovementReason.RECEIVE:
          type = movement.note === OPENING_COUNT_NOTE ? 'initial' : 'received';
          break;
        case StockMovementReason.SALE:
          type =
            movement.orderId && channelByOrder.get(movement.orderId) === 'ONLINE'
              ? 'onlineSale'
              : 'posSale';
          break;
        case StockMovementReason.REFUND_RESTOCK:
          type = 'customerReturn';
          break;
        case StockMovementReason.RECOUNT:
          type = 'recount';
          break;
        case StockMovementReason.WRITE_OFF:
          type = 'writeOff';
          break;
        default:
          type = 'adjustment';
      }
      const cost = movement.product.costAmount;
      return {
        date: isoDate(movement.createdAt, win.zone),
        time: clockTime(movement.createdAt, win.zone),
        product: movement.product.name,
        variant: variant?.name ?? movement.variantLabel,
        sku: variant?.sku ?? '',
        type: s.values.movementTypes[type] ?? type,
        delta: movement.delta,
        before: movement.resultingStock - movement.delta,
        after: movement.resultingStock,
        valueImpact: cost === null ? null : movement.delta * cost,
        reference: movement.orderId ? shortId(movement.orderId) : '',
        staff: movement.actorId
          ? (nameByActor.get(movement.actorId) ?? s.values.unknownMember)
          : '',
        note: movement.note,
      };
    });
  }

  /* ---------------------------------------------------------------------- */
  /*  Revenue / Members / Classes                                            */
  /* ---------------------------------------------------------------------- */

  /* ---------------------------------------------------------------------- */
  /*  Revenue                                                                */
  /* ---------------------------------------------------------------------- */

  /**
   * Net revenue per period beside the recurring base behind it.
   *
   * Three figures of two different KINDS share these rows, and conflating them is
   * the usual way a revenue report starts lying:
   *
   *   • `revenue` is a FLOW — money captured in the period, minus refunds issued
   *     in it. It is summed over the period.
   *   • `mrr` and `activeMembers` are STOCKS — what the recurring base was at the
   *     moment the period closed. They are not summed; a year's MRR is not twelve
   *     months added up.
   *
   * MRR normalises each live subscription to a month: a yearly plan contributes a
   * twelfth of its price, and a `TRIAL` interval contributes nothing, because a
   * trial is not recurring revenue however much it looks like a subscription.
   * `arpm` is that base divided by the members carrying it — the recurring average,
   * not the period's takings per head, which would swing with every retail sale.
   */
  private async revenueSummary(win: ReportWindow, locationId?: string): Promise<ReportRow[]> {
    const [payments, refunds, held] = await Promise.all([
      this.prisma.client.payment.findMany({
        where: {
          status: PaymentStatus.CAPTURED,
          createdAt: { gte: win.start, lt: win.end },
          ...atLocation(locationId),
        },
        select: { amount: true, createdAt: true },
      }),
      this.prisma.client.refund.findMany({
        where: { createdAt: { gte: win.start, lt: win.end }, ...atLocation(locationId) },
        select: { amount: true, createdAt: true },
      }),
      this.prisma.client.subscription.findMany({
        // The recurring STOCK follows the member's home branch, live; the FLOW
        // above follows the till. Two columns, two rules, never summed.
        where: memberAtLocation(locationId),
        select: {
          ...CHAIN_SELECT,
          priceAmount: true,
          interval: true,
          intervalCount: true,
        },
      }),
    ]);
    const subscriptions = joinFollowed(held);

    const revenue = emptyBuckets(win, win.zone);
    for (const payment of payments) {
      const key = bucketKey(payment.createdAt, win.bucket, win.zone);
      if (revenue.has(key)) {
        revenue.set(key, (revenue.get(key) ?? 0) + payment.amount);
      }
    }
    for (const refund of refunds) {
      const key = bucketKey(refund.createdAt, win.bucket, win.zone);
      if (revenue.has(key)) {
        revenue.set(key, (revenue.get(key) ?? 0) - refund.amount);
      }
    }

    return [...revenue.entries()].map(([period, netRevenue]) => {
      const at = bucketEnd(period, win.bucket, win.zone);
      let mrr = 0;
      const members = new Set<string>();
      for (const sub of subscriptions) {
        if (!wasLiveAt(sub, at)) {
          continue;
        }
        const monthly = monthlyValue(sub.interval, sub.priceAmount, sub.intervalCount);
        if (monthly === 0) {
          continue;
        }
        mrr += monthly;
        members.add(sub.memberId);
      }
      return {
        period,
        revenue: netRevenue,
        mrr,
        activeMembers: members.size,
        arpm: members.size === 0 ? null : Math.round(mrr / members.size),
      };
    });
  }

  /**
   * Takings split by branch. Sales that never recorded one are grouped rather than
   * dropped: `Order.locationId` is nullable and the online wizard only fills it
   * when the branch really belongs to the gym, so a silent omission would make the
   * rows fail to add up to the gym's own total.
   */
  private async revenueByLocation(
    win: ReportWindow,
    s: ReportStrings,
    locationId?: string,
  ): Promise<ReportRow[]> {
    const payments = await this.prisma.client.payment.findMany({
      where: {
        status: PaymentStatus.CAPTURED,
        createdAt: { gte: win.start, lt: win.end },
        ...atLocation(locationId),
      },
      select: {
        amount: true,
        refundedAmount: true,
        // The payment's OWN branch, not a hop through the order. Stage 5
        // denormalised `order.locationId` onto the payment row precisely so this
        // aggregate could be one equality on an indexed column; reading it through
        // the relation plans as a join plus a heap filter and cannot use the index.
        // The two answer identically — the copy is stamped from the order at write
        // time and nothing moves a payment between branches afterwards.
        location: { select: { name: true } },
      },
    });

    const byLocation = new Map<string, { orders: number; gross: number; refunded: number }>();
    for (const payment of payments) {
      const name = payment.location?.name ?? s.values.noLocation;
      const entry = byLocation.get(name) ?? { orders: 0, gross: 0, refunded: 0 };
      entry.orders += 1;
      entry.gross += payment.amount;
      entry.refunded += payment.refundedAmount;
      byLocation.set(name, entry);
    }

    return [...byLocation.entries()]
      .map(([location, entry]) => ({
        location,
        orders: entry.orders,
        gross: entry.gross,
        refunded: entry.refunded,
        net: entry.gross - entry.refunded,
      }))
      .sort((a, b) => b.net - a.net);
  }

  /**
   * Invoices still owed, longest overdue first.
   *
   * `InvoiceStatus` has no `OVERDUE` member — an invoice is overdue by the calendar,
   * not by a flag — so this takes everything not yet settled (`PENDING`/`FAILED`)
   * and derives the age from `dueDate`. An invoice with no due date is still owed
   * and still listed; it simply has no age to report, which is `null` rather than a
   * zero that would sort it among the freshly-issued.
   *
   * Ignores the reporting window: a debt from four months ago is exactly the one
   * worth chasing, and windowing it away would hide the worst rows.
   */
  private async outstandingInvoices(
    win: ReportWindow,
    s: ReportStrings,
    locationId?: string,
  ): Promise<ReportRow[]> {
    // Issued in the window, OR still owed whenever it was issued: an obligation
    // does not stop being one because the month rolled over.
    const invoices = await this.prisma.client.invoice.findMany({
      where: {
        // The invoice's OWN branch, frozen at issue from its member's home branch.
        // Never the order: this set mixes subscription invoices (no order) with
        // sales, and one rule has to cover every row or `outstanding` means
        // something different row by row.
        ...atLocation(locationId),
        OR: [
          { issuedAt: { gte: win.start, lt: win.end } },
          { status: { in: [InvoiceStatus.PENDING, InvoiceStatus.FAILED] } },
        ],
      },
      select: {
        number: true,
        issuedAt: true,
        dueDate: true,
        amount: true,
        status: true,
        type: true,
        description: true,
        member: {
          select: { firstName: true, lastName: true, user: { select: { name: true } } },
        },
        subscription: { select: { plan: { select: { name: true } } } },
        order: {
          select: {
            items: { select: { label: true } },
            location: { select: { name: true } },
            payment: {
              select: {
                status: true,
                method: true,
                provider: true,
                createdAt: true,
                gymPaymentMethod: { select: { name: true } },
              },
            },
          },
        },
      },
      orderBy: { issuedAt: 'asc' },
      take: DETAIL_ROW_LIMIT,
    });

    const now = new Date();
    return invoices.map((invoice) => {
      const settled =
        invoice.status === InvoiceStatus.PAID || invoice.status === InvoiceStatus.REFUNDED;
      // Paid is money received: an invoice marked paid with no payment behind it
      // counts as nothing.
      const received =
        invoice.order?.payment?.status === PaymentStatus.CAPTURED ||
        invoice.order?.payment?.status === PaymentStatus.REFUNDED;
      const paid = settled && received ? invoice.amount : 0;
      // The desk's words for the raw states: a failed charge is overdue whatever
      // its date; a pending one is overdue past its due date, upcoming before it,
      // and simply unpaid when it never had one.
      let status: string;
      if (invoice.status === InvoiceStatus.PAID) {
        status = received
          ? (s.values.invoiceStatuses.paid ?? 'Paid')
          : (s.values.invoiceStatuses.noPayment ?? 'No payment');
      } else if (invoice.status === InvoiceStatus.REFUNDED) {
        status = s.values.invoiceStatuses.refunded ?? 'Refunded';
      } else if (invoice.status === InvoiceStatus.CANCELLED) {
        status = s.values.invoiceStatuses.cancelled ?? 'Cancelled';
      } else if (
        invoice.status === InvoiceStatus.FAILED ||
        (invoice.dueDate && invoice.dueDate < now)
      ) {
        status = s.values.invoiceStatuses.overdue ?? 'Overdue';
      } else if (invoice.dueDate) status = s.values.invoiceStatuses.upcoming ?? 'Upcoming';
      else status = s.values.invoiceStatuses.unpaid ?? 'Unpaid';

      const orderItems = invoice.order?.items.map((item) => item.label).join(', ') ?? '';
      const item =
        invoice.subscription?.plan?.name ??
        (orderItems ||
          invoice.description ||
          (s.values.invoiceTypes[invoice.type] ?? invoice.type));
      // How it was paid; a subscription still owed is one to be paid online.
      const method = invoice.order?.payment
        ? paymentLabel(s, invoice.order.payment)
        : invoice.subscription && !settled
          ? s.values.channelOnline
          : '';
      const paidAt = paid > 0 ? (invoice.order?.payment?.createdAt ?? null) : null;
      return {
        invoice: invoice.number,
        member: invoice.member
          ? memberName(invoice.member, s.values.unknownMember)
          : s.values.unknownMember,
        item,
        issuedAt: isoDate(invoice.issuedAt, win.zone),
        dueDate: invoice.dueDate ? isoDate(invoice.dueDate, win.zone) : null,
        amount: invoice.amount,
        paid,
        outstanding: settled || invoice.status === InvoiceStatus.CANCELLED ? 0 : invoice.amount,
        status,
        method,
        paidAt: paidAt ? isoDate(paidAt, win.zone) : null,
        location: invoice.order?.location?.name ?? '',
      };
    });
  }

  /**
   * Every live subscription with what it recurs at, its value per month, the
   * next charge, and what it is scheduled to charge inside the window AHEAD.
   *
   * Two totals the reader wants are the sums of two columns, on purpose: the
   * `monthly` column sums to current recurring revenue (a yearly plan counts a
   * twelfth, a trial nothing), and `expected` sums to the revenue expected in the
   * forward window - so a spreadsheet gets both without a summary row that would
   * break sorting. Forward-looking like the expiry report: the range is read as
   * the next 7 / 31 days, not the last.
   *
   * SCHEDULED, not guaranteed: a renewal can fail, a member can cancel before it,
   * a frozen subscription's date moves when it resumes. A subscription that will
   * not renew (cancelling at period end, or a trial) has no next charge and
   * nothing expected, but still recurs today, so it still counts toward MRR.
   */
  private async projectedRevenue(
    win: ReportWindow,
    s: ReportStrings,
    locationId?: string,
  ): Promise<ReportRow[]> {
    const now = new Date();
    const forward = forwardWindow(win, now);
    const held = await this.prisma.client.subscription.findMany({
      where: { status: { in: [...LIVE_SUB_STATUSES] }, ...memberAtLocation(locationId) },
      select: {
        ...CHAIN_SELECT,
        priceAmount: true,
        interval: true,
        intervalCount: true,
        cancelAtPeriodEnd: true,
        plan: { select: { name: true } },
        member: {
          select: { firstName: true, lastName: true, user: { select: { name: true } } },
        },
      },
      take: DETAIL_ROW_LIMIT,
    });

    const rows = joinFollowed(held).map((sub) => {
      const renews = !sub.cancelAtPeriodEnd && sub.status !== SubscriptionStatus.TRIAL;
      // Every charge scheduled before the window closes, stepping the calendar
      // by the billing interval - a monthly plan renewing on the 5th charges
      // once in the next 31 days, a plan renewing tomorrow with a 12-month
      // window charges twelve times.
      let expected = 0;
      if (renews) {
        let charge = sub.currentPeriodEnd;
        while (charge < forward.end) {
          expected += sub.priceAmount;
          charge = addInterval(charge, sub.interval, sub.intervalCount);
        }
      }
      const status: MembershipStatusKey =
        sub.status === SubscriptionStatus.FROZEN
          ? 'frozen'
          : sub.status === SubscriptionStatus.PAST_DUE
            ? 'renewalDue'
            : sub.cancelAtPeriodEnd
              ? 'expiring'
              : 'active';
      return {
        nextChargeAt: renews ? sub.currentPeriodEnd : null,
        row: {
          member: sub.member
            ? memberName(sub.member, s.values.unknownMember)
            : s.values.unknownMember,
          plan: sub.plan?.name ?? s.values.noPlan,
          recurring: sub.priceAmount,
          interval:
            sub.intervalCount === 1
              ? (s.values.intervals[sub.interval] ?? sub.interval)
              : `${sub.intervalCount} × ${s.values.intervalUnits[sub.interval] ?? sub.interval}`,
          monthly: monthlyValue(sub.interval, sub.priceAmount, sub.intervalCount),
          nextCharge: renews ? isoDate(sub.currentPeriodEnd, win.zone) : null,
          expected,
          status: s.values.membershipStatuses[status] ?? status,
        },
      };
    });
    // Soonest charge first; subscriptions with no charge coming go last.
    return rows
      .sort(
        (a, b) =>
          (a.nextChargeAt?.getTime() ?? Number.POSITIVE_INFINITY) -
          (b.nextChargeAt?.getTime() ?? Number.POSITIVE_INFINITY),
      )
      .map((entry) => entry.row);
  }

  /**
   * How revenue was collected, per branch, net of refunds: cash, card at the
   * till, online, bank transfer, and "other" for whatever is left (a member's
   * account balance today). The same classification the daily reconciliation
   * uses, so the two agree on what "online" and "other" mean.
   */
  private async revenueByPaymentMethod(
    win: ReportWindow,
    s: ReportStrings,
    locationId?: string,
  ): Promise<ReportRow[]> {
    const payments = await this.prisma.client.payment.findMany({
      where: {
        status: PaymentStatus.CAPTURED,
        createdAt: { gte: win.start, lt: win.end },
        ...atLocation(locationId),
      },
      select: {
        amount: true,
        refundedAmount: true,
        method: true,
        provider: true,
        gymPaymentMethod: { select: { name: true } },
        order: { select: { location: { select: { name: true } } } },
      },
    });

    interface Entry {
      method: string;
      kind: string;
      location: string;
      payments: number;
      revenue: number;
    }
    const entries = new Map<string, Entry>();
    for (const payment of payments) {
      // `kind` is the classification this report always used; `method` is the
      // gym's own name for a till method when the payment carries one.
      const kind =
        deriveOrderChannel(payment.provider) !== 'POS'
          ? s.values.channelOnline
          : payment.method === PaymentMethod.CASH
            ? s.values.cash
            : payment.method === PaymentMethod.BANK_TRANSFER
              ? s.values.bankTransfer
              : payment.method === PaymentMethod.CARD
                ? s.values.cardPos
                : s.values.other;
      const method = payment.gymPaymentMethod?.name ?? kind;
      const location = payment.order?.location?.name ?? '';
      const key = `${kind}|${method}|${location}`;
      const entry = entries.get(key) ?? { method, kind, location, payments: 0, revenue: 0 };
      entry.payments += 1;
      entry.revenue += payment.amount - payment.refundedAmount;
      entries.set(key, entry);
    }
    const total = [...entries.values()].reduce((sum, entry) => sum + entry.revenue, 0);
    return [...entries.values()]
      .sort((a, b) => b.revenue - a.revenue || a.method.localeCompare(b.method))
      .map((entry) => ({
        method: entry.method,
        kind: entry.kind,
        payments: entry.payments,
        revenue: entry.revenue,
        share: total > 0 ? rate(entry.revenue, total) : null,
        location: entry.location,
      }));
  }

  /**
   * Refunds per period against the takings they reverse — the accounting view.
   *
   * Deliberately NOT the same report as the Sales segment's line-item
   * `refunds-detail`: this one answers "what did we give back this month, and what
   * share of what we took", which is a books question, where the operational one
   * answers "which sale, why, and who did it".
   *
   * Chargebacks are absent because no dispute data reaches the system — there is no
   * model for one and no provider sending them. Their absence is stated in the
   * report's own description rather than left for a reader to infer from a column
   * that is always zero.
   */
  private async refundsAccounting(win: ReportWindow, locationId?: string): Promise<ReportRow[]> {
    const [payments, refunds] = await Promise.all([
      this.prisma.client.payment.findMany({
        where: {
          status: PaymentStatus.CAPTURED,
          createdAt: { gte: win.start, lt: win.end },
          ...atLocation(locationId),
        },
        select: { amount: true, createdAt: true },
      }),
      this.prisma.client.refund.findMany({
        where: { createdAt: { gte: win.start, lt: win.end }, ...atLocation(locationId) },
        select: { amount: true, createdAt: true },
      }),
    ]);

    const gross = emptyBuckets(win, win.zone);
    for (const payment of payments) {
      const key = bucketKey(payment.createdAt, win.bucket, win.zone);
      if (gross.has(key)) {
        gross.set(key, (gross.get(key) ?? 0) + payment.amount);
      }
    }
    const refunded = emptyBuckets(win, win.zone);
    const counts = emptyBuckets(win, win.zone);
    for (const refund of refunds) {
      const key = bucketKey(refund.createdAt, win.bucket, win.zone);
      if (refunded.has(key)) {
        refunded.set(key, (refunded.get(key) ?? 0) + refund.amount);
        counts.set(key, (counts.get(key) ?? 0) + 1);
      }
    }

    return [...gross.entries()].map(([period, grossAmount]) => {
      const refundedAmount = refunded.get(period) ?? 0;
      return {
        period,
        refunds: counts.get(period) ?? 0,
        refunded: refundedAmount,
        gross: grossAmount,
        // No takings in the period means there is no share to express — a refund
        // against nothing is not "100% of gross", it is undefined.
        shareOfGross: grossAmount === 0 ? null : rate(refundedAmount, grossAmount),
      };
    });
  }

  /**
   * Captured takings in the window split by sales channel. Payments carry no
   * channel column — it is derived from the provider key ({@link deriveOrderChannel}:
   * `"pos"` ⇒ POS, everything else ⇒ ONLINE), matching the order roster's own
   * filter. Each channel's row carries its order count, gross, refunded, and net
   * (gross − refunded, all MINOR units). A channel with no captured rows is omitted
   * rather than shown as a fabricated zero.
   */
  private async revenueByChannel(win: ReportWindow, locationId?: string): Promise<ReportRow[]> {
    const grouped = await this.prisma.client.payment.groupBy({
      by: ['provider'],
      where: {
        status: PaymentStatus.CAPTURED,
        createdAt: { gte: win.start, lt: win.end },
        ...atLocation(locationId),
      },
      _sum: { amount: true, refundedAmount: true },
      _count: { _all: true },
    });

    const totals = new Map<OrderChannel, { orders: number; gross: number; refunded: number }>();
    for (const group of grouped) {
      const channel = deriveOrderChannel(group.provider);
      const acc = totals.get(channel) ?? { orders: 0, gross: 0, refunded: 0 };
      acc.orders += group._count._all;
      acc.gross += group._sum.amount ?? 0;
      acc.refunded += group._sum.refundedAmount ?? 0;
      totals.set(channel, acc);
    }

    return [...totals.entries()]
      .map(([channel, acc]) => ({
        channel,
        orders: acc.orders,
        gross: acc.gross,
        refunded: acc.refunded,
        net: acc.gross - acc.refunded,
      }))
      .sort((a, b) => b.net - a.net);
  }

  /* ---------------------------------------------------------------------- */
  /*  Classes                                                                */
  /* ---------------------------------------------------------------------- */

  /**
   * Seats booked, attended and missed per class, over instances that started in the
   * window.
   *
   * "Booked" counts every seat that was CONFIRMED — including the ones nobody has
   * marked off yet — while the two rates divide only the seats with an outcome. A
   * class whose register was never taken therefore shows its bookings honestly and
   * a `null` rate, instead of a 0% attendance that would read as everyone skipping.
   *
   * Fetches with their template title + trainer name once — Prisma `groupBy` can't
   * reach a relation's scalar, the same reason {@link AnalyticsService.topClasses}
   * uses `findMany` — then tallies in memory.
   */

  /**
   * Seats booked against seats offered per class.
   *
   * Capacity is per SESSION and resolved in the schema's own order of precedence —
   * the instance's `capacityOverride`, else the template's, else the class type's —
   * then summed across the sessions that ran, so a class that added a session
   * offers more seats rather than appearing to have doubled its own room.
   *
   * Cancelled sessions are excluded from both sides: a class that never ran offered
   * no seats, and counting its capacity would report the gym as emptier than it was.
   */
  private async classUtilization(
    win: ReportWindow,
    s: ReportStrings,
    locationId?: string,
  ): Promise<ReportRow[]> {
    const instances = await this.prisma.client.classInstance.findMany({
      where: {
        startsAt: { gte: win.start, lt: win.end },
        ...atLocation(locationId),
        status: { not: InstanceStatus.CANCELED },
      },
      select: {
        capacityOverride: true,
        template: { select: { id: true, title: true, capacity: true } },
        classType: { select: { id: true, name: true, capacity: true } },
        bookings: {
          where: { status: { in: [...CONFIRMED_BOOKING_STATUSES] } },
          select: { id: true },
        },
      },
    });

    const byClass = new Map<
      string,
      { title: string; sessions: number; capacity: number; booked: number }
    >();
    for (const instance of instances) {
      const key = instance.template?.id ?? instance.classType?.id ?? 'unknown';
      const entry = byClass.get(key) ?? {
        title: instance.template?.title ?? instance.classType?.name ?? s.values.classFallback,
        sessions: 0,
        capacity: 0,
        booked: 0,
      };
      entry.sessions += 1;
      entry.capacity +=
        instance.capacityOverride ??
        instance.template?.capacity ??
        instance.classType?.capacity ??
        0;
      entry.booked += instance.bookings.length;
      byClass.set(key, entry);
    }

    return [...byClass.values()]
      .map((entry) => ({
        class: entry.title,
        sessions: entry.sessions,
        capacity: entry.capacity,
        booked: entry.booked,
        utilization: entry.capacity === 0 ? null : rate(entry.booked, entry.capacity),
      }))
      .sort((a, b) => (b.utilization ?? -1) - (a.utilization ?? -1));
  }

  /**
   * Every cancelled or missed seat in the window, line by line — the list a no-show
   * fee or a repeat-offender conversation is built from. Newest first.
   */

  /**
   * How often a class filled up and how many were turned away.
   *
   * A session counts as full when its confirmed bookings reached its capacity, OR
   * when anyone was waitlisted at all — the second test matters because a seat
   * released after a waitlist formed leaves a session under capacity that was
   * nonetheless full at the moment somebody wanted in.
   *
   * `WAITLIST` is a real booking status the booking flow writes, so these are people
   * who actually asked and were refused, not an estimate of demand.
   */
  private async waitlistDemand(
    win: ReportWindow,
    s: ReportStrings,
    locationId?: string,
  ): Promise<ReportRow[]> {
    const instances = await this.prisma.client.classInstance.findMany({
      where: {
        startsAt: { gte: win.start, lt: win.end },
        ...atLocation(locationId),
        status: { not: InstanceStatus.CANCELED },
      },
      select: {
        capacityOverride: true,
        template: { select: { id: true, title: true, capacity: true } },
        classType: { select: { id: true, name: true, capacity: true } },
        bookings: { select: { status: true } },
      },
    });

    const byClass = new Map<
      string,
      { title: string; sessions: number; sessionsFull: number; waitlisted: number }
    >();
    for (const instance of instances) {
      const key = instance.template?.id ?? instance.classType?.id ?? 'unknown';
      const entry = byClass.get(key) ?? {
        title: instance.template?.title ?? instance.classType?.name ?? s.values.classFallback,
        sessions: 0,
        sessionsFull: 0,
        waitlisted: 0,
      };
      const capacity =
        instance.capacityOverride ??
        instance.template?.capacity ??
        instance.classType?.capacity ??
        0;
      const confirmed = instance.bookings.filter((booking) =>
        CONFIRMED_BOOKING_STATUSES.includes(booking.status),
      ).length;
      const waitlisted = instance.bookings.filter(
        (booking) => booking.status === BookingStatus.WAITLIST,
      ).length;

      entry.sessions += 1;
      entry.waitlisted += waitlisted;
      if (waitlisted > 0 || (capacity > 0 && confirmed >= capacity)) {
        entry.sessionsFull += 1;
      }
      byClass.set(key, entry);
    }

    return [...byClass.values()]
      .map((entry) => ({
        class: entry.title,
        sessions: entry.sessions,
        sessionsFull: entry.sessionsFull,
        waitlisted: entry.waitlisted,
        fullRate: entry.sessions === 0 ? null : rate(entry.sessionsFull, entry.sessions),
      }))
      .sort((a, b) => b.waitlisted - a.waitlisted || (b.fullRate ?? 0) - (a.fullRate ?? 0));
  }

  /**
   * Personal-training sessions per trainer over the window.
   *
   * NO revenue column, deliberately. {@link PtSession} carries neither a price nor
   * the member it was for; PT money lives in the {@link CreditPack} or package that
   * paid for it and is never tied back to the session delivered. Inventing a figure
   * from the trainer's session count would be exactly the fabrication this
   * catalogue refuses — the report says so in its own description rather than
   * shipping a column of guesses.
   */

  /**
   * One row per class session in the window: every seat count the desk asks
   * about - held, attended, cancelled, no-shows, waitlisted - and utilisation
   * against the session's capacity. Cancelled sessions are left out: their
   * bookings were cancelled by the gym, not the member, and a utilisation
   * figure for a class that did not run would say the wrong thing.
   */
  private async attendanceByClass(
    win: ReportWindow,
    s: ReportStrings,
    locationId?: string,
  ): Promise<ReportRow[]> {
    const instances = await this.prisma.client.classInstance.findMany({
      where: {
        startsAt: { gte: win.start, lt: win.end },
        ...atLocation(locationId),
        status: { not: InstanceStatus.CANCELED },
      },
      select: {
        startsAt: true,
        capacityOverride: true,
        status: true,
        trainer: { select: { name: true } },
        location: { select: { name: true } },
        template: {
          select: {
            title: true,
            capacity: true,
            trainer: { select: { name: true } },
            location: { select: { name: true } },
          },
        },
        classType: { select: { name: true, capacity: true } },
        bookings: { select: { status: true } },
      },
      orderBy: { startsAt: 'asc' },
      take: DETAIL_ROW_LIMIT,
    });

    return instances.map((inst) => {
      const tally = { booked: 0, attended: 0, cancelled: 0, noShows: 0, waitlist: 0 };
      for (const booking of inst.bookings) {
        switch (booking.status) {
          case BookingStatus.ATTENDED:
            tally.attended += 1;
            tally.booked += 1;
            break;
          case BookingStatus.NO_SHOW:
            tally.noShows += 1;
            tally.booked += 1;
            break;
          case BookingStatus.BOOKED:
            tally.booked += 1;
            break;
          case BookingStatus.CANCELED:
            tally.cancelled += 1;
            break;
          case BookingStatus.WAITLIST:
            tally.waitlist += 1;
            break;
        }
      }
      const capacity =
        inst.capacityOverride ?? inst.template?.capacity ?? inst.classType?.capacity ?? null;
      return {
        date: isoDate(inst.startsAt, win.zone),
        time: clockTime(inst.startsAt, win.zone),
        class: inst.template?.title ?? inst.classType?.name ?? s.values.classFallback,
        trainer: inst.trainer?.name ?? inst.template?.trainer?.name ?? s.values.unassigned,
        location: inst.location?.name ?? inst.template?.location?.name ?? '',
        capacity,
        ...tally,
        utilization: capacity ? rate(tally.booked, capacity) : null,
      };
    });
  }

  /**
   * Every booking on a session in the window, one row each: when it was made,
   * its outcome, whether the member's badge was seen around the class, and the
   * waitlist place.
   *
   * A booking is not linked to a check-in, so "checked in" is derived: a
   * check-in by that member from two hours before the class to its end. The
   * time a booking was cancelled is not recorded - only that it was.
   */
  private async classCancellations(
    win: ReportWindow,
    s: ReportStrings,
    locationId?: string,
  ): Promise<ReportRow[]> {
    const lead = 2 * 60 * 60 * 1000;
    const [bookings, checkIns] = await Promise.all([
      this.prisma.client.booking.findMany({
        where: {
          classInstance: { startsAt: { gte: win.start, lt: win.end }, ...atLocation(locationId) },
        },
        select: {
          status: true,
          createdAt: true,
          waitlistPosition: true,
          memberId: true,
          member: {
            select: { firstName: true, lastName: true, user: { select: { name: true } } },
          },
          classInstance: {
            select: {
              startsAt: true,
              endsAt: true,
              trainer: { select: { name: true } },
              location: { select: { name: true } },
              template: {
                select: {
                  title: true,
                  trainer: { select: { name: true } },
                  location: { select: { name: true } },
                },
              },
              classType: { select: { name: true } },
            },
          },
        },
        orderBy: [{ classInstance: { startsAt: 'asc' } }, { createdAt: 'asc' }],
        take: DETAIL_ROW_LIMIT,
      }),
      // `CheckIn` sits outside the tenant extension, so the gym is pinned by hand.
      // Not narrowed by branch: "checked in" asks whether this member was seen
      // around the class, and the booking already carries the class's branch.
      this.prisma.client.checkIn.findMany({
        where: {
          gymId: this.tenant.gymId,
          checkedInAt: { gte: new Date(win.start.getTime() - lead), lt: win.end },
        },
        select: { gymMemberId: true, checkedInAt: true },
      }),
    ]);
    const visits = new Map<string, Date[]>();
    for (const checkIn of checkIns) {
      const list = visits.get(checkIn.gymMemberId) ?? [];
      list.push(checkIn.checkedInAt);
      visits.set(checkIn.gymMemberId, list);
    }

    return bookings.map((booking) => {
      const inst = booking.classInstance;
      const from = inst.startsAt.getTime() - lead;
      const checkedIn = (visits.get(booking.memberId) ?? []).some(
        (at) => at.getTime() >= from && at <= inst.endsAt,
      );
      return {
        date: isoDate(inst.startsAt, win.zone),
        time: clockTime(inst.startsAt, win.zone),
        class: inst.template?.title ?? inst.classType?.name ?? s.values.classFallback,
        trainer: inst.trainer?.name ?? inst.template?.trainer?.name ?? s.values.unassigned,
        location: inst.location?.name ?? inst.template?.location?.name ?? '',
        member: booking.member
          ? memberName(booking.member, s.values.unknownMember)
          : s.values.unknownMember,
        bookedAt: `${isoDate(booking.createdAt, win.zone)} ${clockTime(booking.createdAt, win.zone)}`,
        status: s.values.bookingStatuses[booking.status] ?? booking.status,
        checkedIn: checkedIn ? s.values.yes : s.values.no,
        waitlistPosition: booking.waitlistPosition,
      };
    });
  }

  /**
   * Every personal-training session in the window, one row each, from BOTH
   * places the product records one: a slot a member booked (a service session
   * of a personal-training service - it carries the member and the invoice it
   * raised) and the trainer calendar's own sessions (which carry the trainer
   * and the time, and nothing about who or how much). Neither is tied to a
   * credit pack, so there is no package column yet.
   *
   * COACHING-BACKED: both sources narrow by the branch the hour was DELIVERED at
   * (`ServiceSession.locationId`, `PtSession.locationId`, Stage 6), never by the
   * coach's base branch - a flagship coach covering a satellite shift delivered
   * that hour at the satellite. The location column prints the same relation.
   */
  private async ptSessions(
    win: ReportWindow,
    s: ReportStrings,
    locationId?: string,
  ): Promise<ReportRow[]> {
    const [booked, scheduled] = await Promise.all([
      this.prisma.client.serviceSession.findMany({
        where: {
          startsAt: { gte: win.start, lt: win.end },
          ...atLocation(locationId),
          service: { type: ServiceType.PERSONAL_TRAINING },
        },
        select: {
          startsAt: true,
          endsAt: true,
          status: true,
          member: {
            select: { firstName: true, lastName: true, user: { select: { name: true } } },
          },
          staff: {
            select: { firstName: true, lastName: true, user: { select: { name: true } } },
          },
          service: { select: { name: true } },
          invoice: { select: { amount: true, status: true } },
          location: { select: { name: true } },
        },
        take: DETAIL_ROW_LIMIT,
      }),
      this.prisma.client.ptSession.findMany({
        where: { startsAt: { gte: win.start, lt: win.end }, ...atLocation(locationId) },
        select: {
          startsAt: true,
          endsAt: true,
          status: true,
          trainer: { select: { name: true } },
          location: { select: { name: true } },
        },
        take: DETAIL_ROW_LIMIT,
      }),
    ]);
    const minutes = (from: Date, to: Date) => Math.round((to.getTime() - from.getTime()) / 60_000);
    const rows = [
      ...booked.map((session) => ({
        at: session.startsAt,
        row: {
          member: session.member ? memberName(session.member, s.values.unknownMember) : '',
          trainer: staffName(session.staff, s.values.unassigned),
          location: session.location?.name ?? '',
          status: s.values.sessionStatuses[session.status] ?? session.status,
          duration: minutes(session.startsAt, session.endsAt),
          value:
            session.invoice && session.invoice.status !== InvoiceStatus.CANCELLED
              ? session.invoice.amount
              : null,
        },
      })),
      ...scheduled.map((session) => ({
        at: session.startsAt,
        row: {
          member: '',
          trainer: session.trainer?.name ?? s.values.unassigned,
          location: session.location?.name ?? '',
          status: s.values.sessionStatuses[session.status] ?? session.status,
          duration: minutes(session.startsAt, session.endsAt),
          value: null,
        },
      })),
    ];
    return rows
      .sort((a, b) => a.at.getTime() - b.at.getTime())
      .map(({ at, row }) => ({
        date: isoDate(at, win.zone),
        time: clockTime(at, win.zone),
        member: row.member,
        trainer: row.trainer,
        location: row.location,
        status: row.status,
        duration: row.duration,
        value: row.value,
      }));
  }

  /**
   * Every credit pack a member holds: what was bought, what has been used, what
   * is left, when it expires, and the last session it paid for. A snapshot -
   * the window does not apply. A pack with nothing left reads "used up" ahead
   * of its own status, because that is the fact the desk acts on.
   */
  private async creditUsage(
    win: ReportWindow,
    s: ReportStrings,
    locationId?: string,
  ): Promise<ReportRow[]> {
    const packs = await this.prisma.client.creditPack.findMany({
      where: memberAtLocation(locationId),
      select: {
        name: true,
        totalCredits: true,
        remainingCredits: true,
        expiresAt: true,
        status: true,
        member: {
          select: { firstName: true, lastName: true, user: { select: { name: true } } },
        },
        plan: { select: { name: true } },
        bookings: {
          orderBy: { classInstance: { startsAt: 'desc' } },
          take: 1,
          select: { classInstance: { select: { startsAt: true } } },
        },
      },
      orderBy: { createdAt: 'desc' },
      take: DETAIL_ROW_LIMIT,
    });
    return packs.map((pack) => {
      const status =
        pack.status === CreditPackStatus.EXPIRED
          ? 'expired'
          : pack.remainingCredits <= 0
            ? 'usedUp'
            : 'active';
      const last = pack.bookings[0]?.classInstance.startsAt ?? null;
      return {
        member: memberName(pack.member, s.values.unknownMember),
        package: pack.plan?.name ?? pack.name,
        purchased: pack.totalCredits,
        used: pack.totalCredits - pack.remainingCredits,
        remaining: pack.remainingCredits,
        expiresOn: pack.expiresAt ? isoDate(pack.expiresAt, win.zone) : null,
        lastSession: last ? isoDate(last, win.zone) : null,
        status: s.values.creditPackStatuses[status] ?? status,
      };
    });
  }

  /* ---------------------------------------------------------------------- */
  /*  Trainers & staff                                                       */
  /* ---------------------------------------------------------------------- */

  /**
   * Every personal-training sale in the window, attributed to a trainer: a
   * session pack sold at the till goes to the staff member who SOLD it (a pack
   * is not tied to a trainer), a booked PT slot to the trainer who DELIVERS it
   * (the service session carries its staff and its invoice).
   *
   * Under a branch filter each line keeps the attribution of its own EVENT: a pack
   * belongs to the till that rang it up (`Order.locationId`), a booked slot to the
   * door it runs at (`ServiceSession.locationId`). Both are places, and each line
   * prints its branch in the location column the summary groups by, so a filtered
   * table never adds a person-attributed figure to a place-attributed one.
   */
  private async ptSales(
    win: ReportWindow,
    s: ReportStrings,
    locationId?: string,
  ): Promise<PtSaleLine[]> {
    const [orders, sessions] = await Promise.all([
      this.prisma.client.order.findMany({
        where: {
          createdAt: { gte: win.start, lt: win.end },
          ...atLocation(locationId),
          soldById: { not: null },
          payment: { is: { status: PaymentStatus.CAPTURED } },
          package: {
            is: { billingInterval: PackageBillingInterval.ONE_TIME, sessionCount: { not: null } },
          },
        },
        select: {
          id: true,
          createdAt: true,
          total: true,
          customerName: true,
          member: {
            select: { firstName: true, lastName: true, user: { select: { name: true } } },
          },
          location: { select: { name: true } },
          soldBy: {
            select: { id: true, firstName: true, lastName: true, user: { select: { name: true } } },
          },
          package: { select: { name: true, billingInterval: true, sessionCount: true } },
        },
        take: DETAIL_ROW_LIMIT,
      }),
      this.prisma.client.serviceSession.findMany({
        where: {
          startsAt: { gte: win.start, lt: win.end },
          ...atLocation(locationId),
          service: { type: ServiceType.PERSONAL_TRAINING },
          // A session called off before it was paid is no sale.
          invoice: { is: { status: { not: InvoiceStatus.CANCELLED } } },
        },
        select: {
          startsAt: true,
          member: {
            select: { firstName: true, lastName: true, user: { select: { name: true } } },
          },
          staff: {
            select: { id: true, firstName: true, lastName: true, user: { select: { name: true } } },
          },
          service: { select: { name: true } },
          invoice: { select: { amount: true } },
          location: { select: { name: true } },
        },
        take: DETAIL_ROW_LIMIT,
      }),
    ]);
    const lines: PtSaleLine[] = [];
    for (const order of orders) {
      if (!order.soldBy || !order.package) continue;
      if (
        order.package.billingInterval !== PackageBillingInterval.ONE_TIME ||
        order.package.sessionCount === null
      ) {
        continue;
      }
      lines.push({
        at: order.createdAt,
        kind: 'package',
        trainerId: order.soldBy.id,
        trainer: staffName(order.soldBy, s.values.unattributed),
        member: order.member
          ? memberName(order.member, s.values.unknownMember)
          : (order.customerName ?? s.values.guest),
        package: order.package.name,
        sessions: order.package.sessionCount,
        amount: order.total,
        location: order.location?.name ?? '',
      });
    }
    for (const session of sessions) {
      lines.push({
        at: session.startsAt,
        kind: 'session',
        trainerId: session.staff.id,
        trainer: staffName(session.staff, s.values.unattributed),
        member: session.member ? memberName(session.member, s.values.unknownMember) : '',
        package: session.service.name,
        sessions: 1,
        amount: session.invoice?.amount ?? 0,
        location: session.location?.name ?? '',
      });
    }
    return lines.sort((a, b) => a.at.getTime() - b.at.getTime());
  }

  /** PT sales per trainer and branch - see {@link ptSales} for the attribution rule. */
  private async trainerSales(
    win: ReportWindow,
    s: ReportStrings,
    locationId?: string,
  ): Promise<ReportRow[]> {
    const lines = await this.ptSales(win, s, locationId);
    interface Entry {
      trainer: string;
      packagesSold: number;
      sessionsSold: number;
      totalValue: number;
      location: string;
    }
    const entries = new Map<string, Entry>();
    for (const line of lines) {
      const key = `${line.trainerId}|${line.location}`;
      const entry = entries.get(key) ?? {
        trainer: line.trainer,
        packagesSold: 0,
        sessionsSold: 0,
        totalValue: 0,
        location: line.location,
      };
      if (line.kind === 'package') entry.packagesSold += 1;
      else entry.sessionsSold += 1;
      entry.totalValue += line.amount;
      entries.set(key, entry);
    }
    return [...entries.values()]
      .sort((a, b) => b.totalValue - a.totalValue || a.trainer.localeCompare(b.trainer))
      .map((entry) => ({ ...entry }));
  }

  /** Every PT sale, one row each, oldest first - see {@link ptSales}. */
  private async trainerSalesDetail(
    win: ReportWindow,
    s: ReportStrings,
    locationId?: string,
  ): Promise<ReportRow[]> {
    const lines = await this.ptSales(win, s, locationId);
    return lines.map((line) => ({
      date: isoDate(line.at, win.zone),
      trainer: line.trainer,
      member: line.member,
      package: line.package,
      sessions: line.sessions,
      amount: line.amount,
      location: line.location,
    }));
  }

  /**
   * Scheduled working time: the weekly shift pattern, projected onto every day
   * of the window it falls on - the only schedule the product keeps.
   *
   * The branch column reads the RELATION first and the legacy free text only as a
   * fallback. Stage 6 turned `ShiftSlot.location` from a typed-in string into a real
   * {@link Location} FK and renamed the string to `locationName`; what survives in
   * that string is exactly the residual class the migration could not resolve — a
   * typo, a room, a closed site — which is still the only record of where the shift
   * was, and so is still worth printing when no branch is attached.
   */
  private async staffSchedule(
    win: ReportWindow,
    s: ReportStrings,
    locationId?: string,
  ): Promise<ReportRow[]> {
    const slots = await this.prisma.client.shiftSlot.findMany({
      where: { staff: { deletedAt: null }, ...atLocation(locationId) },
      select: {
        dayOfWeek: true,
        startTime: true,
        endTime: true,
        locationName: true,
        location: { select: { name: true } },
        staff: {
          select: {
            firstName: true,
            lastName: true,
            role: true,
            user: { select: { name: true } },
          },
        },
      },
      take: DETAIL_ROW_LIMIT,
    });
    const days = [...emptyBuckets({ ...win, bucket: 'day' }, win.zone).keys()];
    const rows: ReportRow[] = [];
    for (const day of days) {
      // Noon, so the weekday cannot be nudged across midnight by the zone.
      const weekday = zonedParts(
        new Date(zonedDayStart(day, win.zone).getTime() + 12 * 60 * 60 * 1000),
        win.zone,
      ).weekday;
      for (const slot of slots) {
        if (slot.dayOfWeek !== weekday) continue;
        rows.push({
          staff: staffName(slot.staff, s.values.unattributed),
          role: s.values.roles[slot.staff.role] ?? slot.staff.role,
          date: day,
          start: slot.startTime,
          end: slot.endTime,
          location: slot.location?.name ?? slot.locationName ?? '',
        });
      }
    }
    return rows.sort(
      (a, b) =>
        String(a.date).localeCompare(String(b.date)) ||
        String(a.start).localeCompare(String(b.start)) ||
        String(a.staff).localeCompare(String(b.staff)),
    );
  }

  /**
   * The audit trail for the window, oldest first: who, the action in words,
   * the record it touched, and the values before and after where the entry
   * recorded them. The trail is written by the platform operator's actions and
   * review moderation today; staff edits to members, prices and roles do not
   * reach it yet, and the report's description says so.
   *
   * GYM-WIDE under every branch filter (`GYM_WIDE_REPORT_KEYS`): an entry names an
   * actor and a target id, never a place.
   */
  private async auditLog(win: ReportWindow, s: ReportStrings): Promise<ReportRow[]> {
    const entries = await this.prisma.client.auditLog.findMany({
      where: { createdAt: { gte: win.start, lt: win.end } },
      select: { createdAt: true, action: true, actorId: true, targetId: true, metadata: true },
      orderBy: { createdAt: 'asc' },
      take: DETAIL_ROW_LIMIT,
    });
    const actorIds = [...new Set(entries.map((entry) => entry.actorId))];
    const users =
      actorIds.length === 0
        ? []
        : await this.prisma.client.user.findMany({
            where: { id: { in: actorIds } },
            select: { id: true, name: true, email: true },
          });
    const nameByActor = new Map(users.map((user) => [user.id, user.name || user.email]));
    const text = (value: unknown): string =>
      value === null || value === undefined
        ? ''
        : typeof value === 'string'
          ? value
          : JSON.stringify(value);
    return entries.map((entry) => {
      const meta = (entry.metadata ?? {}) as Record<string, unknown>;
      return {
        date: isoDate(entry.createdAt, win.zone),
        time: clockTime(entry.createdAt, win.zone),
        staff: nameByActor.get(entry.actorId) ?? s.values.unknownMember,
        action:
          s.values.auditActions[entry.action] ??
          (AUDIT_ACTION_LABELS as Record<string, string>)[entry.action] ??
          entry.action,
        target: entry.targetId ? shortId(entry.targetId) : '',
        previous: text(meta.previousStatus ?? meta.previous ?? meta.from),
        next: text(meta.status ?? meta.next ?? meta.to),
      };
    });
  }

  /* ---------------------------------------------------------------------- */
  /*  Members                                                                */
  /* ---------------------------------------------------------------------- */

  /**
   * Signups, cancellations and the net change per bucket, with the running total.
   *
   * Signups come from `GymMember.joinedAt`; cancellations from a subscription
   * reaching a terminal state ({@link churnMoment}) — the membership row itself is
   * never deleted when someone leaves, so counting rows would report nobody ever
   * leaving. The running total is seeded from everyone who joined BEFORE the window
   * so the last row is the gym's real headcount, not the window's own subtotal.
   *
   * Dense buckets: a period with no movement is a real zero, because the period
   * happened.
   */
  private async membershipMovement(win: ReportWindow, locationId?: string): Promise<ReportRow[]> {
    const [members, subscriptions] = await Promise.all([
      this.prisma.client.gymMember.findMany({
        where: { role: Role.MEMBER, joinedAt: { lt: win.end }, ...atLocation(locationId) },
        select: { joinedAt: true },
      }),
      this.prisma.client.subscription.findMany({
        where: memberAtLocation(locationId),
        select: CHAIN_SELECT,
      }),
    ]);

    const joined = emptyBuckets(win, win.zone);
    let baseline = 0;
    for (const member of members) {
      if (member.joinedAt < win.start) {
        baseline += 1;
        continue;
      }
      const key = bucketKey(member.joinedAt, win.bucket, win.zone);
      if (joined.has(key)) {
        joined.set(key, (joined.get(key) ?? 0) + 1);
      }
    }

    const cancelled = emptyBuckets(win, win.zone);
    for (const sub of joinFollowed(subscriptions)) {
      const at = churnMoment(sub);
      if (!at || at < win.start || at >= win.end) {
        continue;
      }
      const key = bucketKey(at, win.bucket, win.zone);
      if (cancelled.has(key)) {
        cancelled.set(key, (cancelled.get(key) ?? 0) + 1);
      }
    }

    let running = baseline;
    return [...joined.entries()].map(([period, newMembers]) => {
      const cancellations = cancelled.get(period) ?? 0;
      running += newMembers;
      return {
        period,
        newMembers,
        cancellations,
        netChange: newMembers - cancellations,
        totalMembers: running,
      };
    });
  }

  /**
   * Churn over ROLLING windows ending at each period, with retention as the
   * complement.
   *
   * A rolling rate is not the same as a per-bucket one: churn for the 30 days
   * ending on a date answers "how are we doing lately", where a single day's
   * bucket is mostly noise. Each rate is subscriptions that reached a terminal
   * state inside the trailing window, over those that were live when that window
   * opened — a rate with no denominator (nobody was subscribed) is `null`, not a
   * zero, because "0% churn" and "nobody to churn" are different facts.
   *
   * Retention is reported for the 30-day window only. Retention and churn are
   * complements, so printing both for all three windows would be three columns of
   * arithmetic rather than three facts.
   */
  private async retentionAndChurn(win: ReportWindow, locationId?: string): Promise<ReportRow[]> {
    const subscriptions = await this.prisma.client.subscription.findMany({
      where: memberAtLocation(locationId),
      select: CHAIN_SELECT,
    });

    const churnedAt = joinFollowed(subscriptions).map((sub) => ({ sub, at: churnMoment(sub) }));

    /** Churn over the `days` ending at `end`, or null when nobody was live at its start. */
    const rollingChurn = (end: Date, days: number): number | null => {
      const start = new Date(end.getTime() - days * DAY_MS);
      let live = 0;
      let lost = 0;
      for (const { sub, at } of churnedAt) {
        if (sub.createdAt < start && (at === null || at >= start)) {
          live += 1;
        }
        if (at !== null && at >= start && at < end) {
          lost += 1;
        }
      }
      return live === 0 ? null : rate(lost, live);
    };

    const buckets = emptyBuckets(win, win.zone);
    for (const { at } of churnedAt) {
      if (!at || at < win.start || at >= win.end) {
        continue;
      }
      const key = bucketKey(at, win.bucket, win.zone);
      if (buckets.has(key)) {
        buckets.set(key, (buckets.get(key) ?? 0) + 1);
      }
    }

    return [...buckets.entries()].map(([period, churned]) => {
      // The window closes at the END of the bucket's own span, so the rate covers
      // the period rather than stopping at its first instant.
      const end = bucketEnd(period, win.bucket, win.zone);
      const churnRate30 = rollingChurn(end, 30);
      return {
        period,
        churned,
        retentionRate30: churnRate30 === null ? null : Math.round((100 - churnRate30) * 10) / 10,
        churnRate30,
        churnRate60: rollingChurn(end, 60),
        churnRate90: rollingChurn(end, 90),
      };
    });
  }

  /**
   * Members who need retention or renewal attention, each filed under the ONE
   * group that needs acting on first: a renewal falling due, a membership about
   * to expire, one that recently expired or was cancelled, a member who came
   * back, and - last, because the others are dated - members who have stopped
   * turning up. A member in none of them is not on the list; "fine" is not a
   * row anybody works through.
   *
   * The thresholds are named once, beside the roster's status rules they share
   * ({@link assessMembership}), rather than buried in six queries.
   */
  private async membersAtRisk(
    win: ReportWindow,
    s: ReportStrings,
    locationId?: string,
  ): Promise<ReportRow[]> {
    const members = await this.prisma.client.gymMember.findMany({
      where: { role: Role.MEMBER, deletedAt: null, ...atLocation(locationId) },
      select: memberSelect(win),
      take: DETAIL_ROW_LIMIT,
    });
    const now = new Date();
    const rows: Array<{ order: number; name: string; row: ReportRow }> = [];
    for (const member of members) {
      const view = assessMembership(member, now);
      const group = retentionGroup(member, view, now);
      if (group === null) continue;
      const last = member.checkIns[0]?.checkedInAt ?? null;
      const name = memberName(member, s.values.unknownMember);
      rows.push({
        order: RETENTION_GROUP_ORDER.indexOf(group),
        name,
        row: {
          group: (s.values.retentionGroups[group] ?? group).replace('{days}', String(AT_RISK_DAYS)),
          member: name,
          phone: member.user.phone ?? '',
          email: contactEmail(member.user.email),
          plan: view.current?.plan?.name ?? s.values.noPlan,
          status: s.values.membershipStatuses[view.status] ?? view.status,
          lastVisit: last ? isoDate(last, win.zone) : null,
          daysSince: last ? Math.floor((now.getTime() - last.getTime()) / DAY_MS) : null,
          expiresOn: view.expiresAt ? isoDate(view.expiresAt, win.zone) : null,
          renewal: view.nextRenewal
            ? isoDate(view.nextRenewal, win.zone)
            : (s.values.membershipStatuses[view.status] ?? view.status),
          value: view.current?.priceAmount ?? null,
        },
      });
    }
    return rows
      .sort((a, b) => a.order - b.order || a.name.localeCompare(b.name))
      .map((entry) => entry.row);
  }

  /**
   * Memberships running out inside the window.
   *
   * The range reads FORWARD here, unlike every other report in the catalogue: an
   * expiry list is about what is coming, and "the last 30 days" of expiries is a
   * list of people who have already gone. `7d`/`30d` mean the next 7 or 30 days;
   * `12w`/`12m` the next twelve weeks or months.
   */
  private async expiringMemberships(
    win: ReportWindow,
    s: ReportStrings,
    locationId?: string,
  ): Promise<ReportRow[]> {
    const now = new Date();
    const until = new Date(now.getTime() + (win.end.getTime() - win.start.getTime()));
    const subscriptions = await this.prisma.client.subscription.findMany({
      where: {
        status: { in: [...LIVE_SUB_STATUSES] },
        currentPeriodStart: { lte: now },
        currentPeriodEnd: { gte: now, lt: until },
        ...nothingBoughtNextWhere(now),
        ...memberAtLocation(locationId),
      },
      select: {
        currentPeriodEnd: true,
        plan: { select: { name: true } },
        member: {
          select: {
            firstName: true,
            lastName: true,
            user: { select: { name: true, email: true, phone: true } },
          },
        },
      },
      orderBy: { currentPeriodEnd: 'asc' },
      take: DETAIL_ROW_LIMIT,
    });

    return subscriptions.map((sub) => ({
      member: sub.member ? memberName(sub.member, s.values.unknownMember) : s.values.unknownMember,
      plan: sub.plan?.name ?? s.values.noPlan,
      expiresOn: isoDate(sub.currentPeriodEnd, win.zone),
      daysLeft: Math.max(0, Math.ceil((sub.currentPeriodEnd.getTime() - now.getTime()) / DAY_MS)),
      phone: sub.member?.user.phone ?? '',
      email: contactEmail(sub.member?.user.email ?? ''),
    }));
  }

  /**
   * The full member base with current membership information - the "give me
   * everything" list. The base itself ignores the reporting window (a member who
   * joined years ago is still on the books); the window decides one column,
   * visits, which is a filtered relation count rather than a second query per
   * member. Trashed (soft-deleted) memberships are excluded, exactly as the
   * console's own roster excludes them.
   *
   * The status column is the one the front desk uses - active, new, expiring,
   * renewal due, expired, cancelled, frozen - derived in {@link assessMembership}
   * from the current subscription rather than read off the raw enum, so the
   * report and the retention list agree on what every word means.
   */
  private async memberRoster(
    win: ReportWindow,
    s: ReportStrings,
    locationId?: string,
  ): Promise<ReportRow[]> {
    const members = await this.prisma.client.gymMember.findMany({
      where: { role: Role.MEMBER, deletedAt: null, ...atLocation(locationId) },
      select: memberSelect(win),
      orderBy: { joinedAt: 'desc' },
      take: DETAIL_ROW_LIMIT,
    });
    const now = new Date();
    return members.map((member) => {
      const view = assessMembership(member, now);
      const last = member.checkIns[0]?.checkedInAt ?? null;
      return {
        member: memberName(member, s.values.unknownMember),
        phone: member.user.phone ?? '',
        email: contactEmail(member.user.email),
        status: s.values.membershipStatuses[view.status] ?? view.status,
        plan: view.current?.plan?.name ?? s.values.noPlan,
        joined: isoDate(member.joinedAt, win.zone),
        // The day the member said their membership begins, when the gym asked;
        // otherwise the day the current subscription was created.
        startDate: member.startDate
          ? isoDate(member.startDate, win.zone)
          : view.current
            ? isoDate(view.current.createdAt, win.zone)
            : null,
        expiresOn: view.expiresAt ? isoDate(view.expiresAt, win.zone) : null,
        lastVisit: last ? isoDate(last, win.zone) : null,
        visits: member._count.checkIns,
        value: view.current?.priceAmount ?? null,
        nextRenewal: view.nextRenewal ? isoDate(view.nextRenewal, win.zone) : null,
      };
    });
  }

  /**
   * Every visit in the window, newest first.
   *
   * {@link CheckIn} is deliberately NOT in the tenant extension's model set (see
   * `check-in.service.ts`), so this pins `gymId` explicitly from the request's
   * tenant rather than relying on the automatic scoping every other query here
   * gets. Forgetting that would read every gym's visits.
   */
  private async memberCheckInLog(
    win: ReportWindow,
    s: ReportStrings,
    locationId?: string,
  ): Promise<ReportRow[]> {
    // `CheckIn` carries a bare `locationId` with no relation to follow, so the
    // branch names are resolved in one small lookup and joined in memory rather
    // than left as opaque ids in the export.
    const [checkIns, locations] = await Promise.all([
      this.prisma.client.checkIn.findMany({
        where: {
          gymId: this.tenant.gymId,
          checkedInAt: { gte: win.start, lt: win.end },
          ...atLocation(locationId),
        },
        select: {
          checkedInAt: true,
          checkedOutAt: true,
          method: true,
          locationId: true,
          member: {
            select: { firstName: true, lastName: true, user: { select: { name: true } } },
          },
        },
        orderBy: { checkedInAt: 'desc' },
        take: DETAIL_ROW_LIMIT,
      }),
      this.prisma.client.location.findMany({ select: { id: true, name: true } }),
    ]);

    const locationName = new Map(locations.map((location) => [location.id, location.name]));
    return checkIns.map((checkIn) => ({
      date: isoDate(checkIn.checkedInAt, win.zone),
      time: clockTime(checkIn.checkedInAt, win.zone),
      left: checkIn.checkedOutAt ? clockTime(checkIn.checkedOutAt, win.zone) : '',
      member: checkIn.member
        ? memberName(checkIn.member, s.values.unknownMember)
        : s.values.unknownMember,
      method: s.values.checkInMethods[checkIn.method] ?? checkIn.method,
      location: checkIn.locationId ? (locationName.get(checkIn.locationId) ?? '') : '',
    }));
  }

  /**
   * Birthdays and joining anniversaries falling inside the window, soonest first.
   *
   * Forward-looking, like {@link expiringMemberships} — a retention call is made
   * before the day, not after it. Both occasions are recurring, so the comparison
   * is on month-and-day rather than on the stored year, and a window that crosses
   * New Year is handled by projecting each occasion into the coming year and
   * keeping whichever projection lands inside it.
   */
  private async upcomingOccasions(
    win: ReportWindow,
    s: ReportStrings,
    locationId?: string,
  ): Promise<ReportRow[]> {
    const now = new Date();
    const until = new Date(now.getTime() + (win.end.getTime() - win.start.getTime()));
    const members = await this.prisma.client.gymMember.findMany({
      where: { role: Role.MEMBER, deletedAt: null, ...atLocation(locationId) },
      select: {
        joinedAt: true,
        dateOfBirth: true,
        firstName: true,
        lastName: true,
        user: { select: { name: true, phone: true } },
      },
    });

    const rows: Array<{ at: Date; row: ReportRow }> = [];
    for (const member of members) {
      const name = memberName(member, s.values.unknownMember);
      const phone = member.user.phone ?? '';
      const occasions: Array<{ label: string; from: Date }> = [
        { label: s.values.anniversary, from: member.joinedAt },
      ];
      if (member.dateOfBirth) {
        occasions.push({ label: s.values.birthday, from: member.dateOfBirth });
      }
      for (const occasion of occasions) {
        const next = nextAnniversary(occasion.from, now);
        if (next >= now && next < until) {
          rows.push({
            at: next,
            row: {
              member: name,
              occasion: occasion.label,
              date: isoDate(next, win.zone),
              years: next.getUTCFullYear() - occasion.from.getUTCFullYear(),
              phone,
            },
          });
        }
      }
    }

    return rows
      .sort((a, b) => a.at.getTime() - b.at.getTime())
      .slice(0, DETAIL_ROW_LIMIT)
      .map((entry) => entry.row);
  }

  /* ---------------------------------------------------------------------- */
  /*  Trainers & staff                                                       */
  /* ---------------------------------------------------------------------- */

  /**
   * What each trainer did over the window: the classes they ran, the PT sessions
   * they delivered, how many different members they trained, and how their
   * class bookings ended - attended, cancelled, no-show.
   *
   * PT sessions come from BOTH places the product records one: the trainer
   * calendar's own sessions (on the {@link Trainer}) and a personal-training slot
   * a member booked (filed under the STAFF member who took it). A trainer whose
   * staff login is linked (`Trainer.staffId`) gets both on one row; an unlinked
   * one is two people to the data and reads as two rows, which is the honest
   * shape rather than a guess by name.
   *
   * One row per trainer, not per trainer and branch: the header switcher already
   * owns the branch axis. Under a branch filter every source narrows by where the
   * work was DELIVERED - `ClassInstance.locationId`, `PtSession.locationId`,
   * `ServiceSession.locationId` - so the row is one branch's population, never a
   * class count from here beside PT hours from everywhere. The location column
   * lists every branch the counted work happened at.
   *
   * "Members trained" counts distinct members across confirmed class bookings
   * ({@link CONFIRMED_BOOKING_STATUSES} - a no-show still held a seat) and the PT
   * sessions that name a member. A cancelled booking trained nobody.
   */
  private async trainerActivity(
    win: ReportWindow,
    s: ReportStrings,
    locationId?: string,
  ): Promise<ReportRow[]> {
    const [instances, calendar, booked, trainers] = await Promise.all([
      this.prisma.client.classInstance.findMany({
        where: {
          startsAt: { gte: win.start, lt: win.end },
          ...atLocation(locationId),
          status: { not: InstanceStatus.CANCELED },
        },
        select: {
          trainerId: true,
          trainer: { select: { name: true } },
          location: { select: { name: true } },
          template: {
            select: {
              trainerId: true,
              trainer: { select: { name: true } },
              location: { select: { name: true } },
            },
          },
          bookings: { select: { status: true, memberId: true } },
        },
      }),
      this.prisma.client.ptSession.findMany({
        where: {
          startsAt: { gte: win.start, lt: win.end },
          ...atLocation(locationId),
          status: { not: InstanceStatus.CANCELED },
        },
        select: {
          trainerId: true,
          trainer: { select: { name: true } },
          location: { select: { name: true } },
        },
      }),
      this.prisma.client.serviceSession.findMany({
        where: {
          startsAt: { gte: win.start, lt: win.end },
          ...atLocation(locationId),
          service: { type: ServiceType.PERSONAL_TRAINING },
          status: { in: [ServiceSessionStatus.BOOKED, ServiceSessionStatus.COMPLETED] },
        },
        select: {
          staffId: true,
          memberId: true,
          location: { select: { name: true } },
          staff: {
            select: { firstName: true, lastName: true, user: { select: { name: true } } },
          },
        },
      }),
      this.prisma.client.trainer.findMany({
        where: { staffId: { not: null } },
        select: { id: true, staffId: true, name: true },
      }),
    ]);

    interface Entry {
      name: string;
      locations: Set<string>;
      classes: number;
      ptSessions: number;
      members: Set<string>;
      attended: number;
      cancellations: number;
      noShows: number;
    }
    const byTrainer = new Map<string, Entry>();
    const entryFor = (key: string, name: string): Entry => {
      const existing = byTrainer.get(key);
      if (existing) return existing;
      const created: Entry = {
        name,
        locations: new Set(),
        classes: 0,
        ptSessions: 0,
        members: new Set(),
        attended: 0,
        cancellations: 0,
        noShows: 0,
      };
      byTrainer.set(key, created);
      return created;
    };
    // A staff login that is a trainer's, so their booked PT slots join their row.
    const trainerByStaff = new Map(
      trainers.flatMap((trainer) => (trainer.staffId ? [[trainer.staffId, trainer] as const] : [])),
    );

    for (const instance of instances) {
      // The template's trainer (a generated occurrence) or the instance's own
      // (one scheduled straight from a type) - the same precedence the other
      // trainer reports use, so one person's work is not split across two rows.
      const key = instance.template?.trainerId ?? instance.trainerId ?? UNASSIGNED_KEY;
      const entry = entryFor(
        key,
        instance.template?.trainer?.name ?? instance.trainer?.name ?? s.values.unassigned,
      );
      entry.classes += 1;
      const branch = instance.location?.name ?? instance.template?.location?.name;
      if (branch) entry.locations.add(branch);
      for (const booking of instance.bookings) {
        if (CONFIRMED_BOOKING_STATUSES.includes(booking.status)) {
          entry.members.add(booking.memberId);
        }
        if (booking.status === BookingStatus.ATTENDED) entry.attended += 1;
        else if (booking.status === BookingStatus.CANCELED) entry.cancellations += 1;
        else if (booking.status === BookingStatus.NO_SHOW) entry.noShows += 1;
      }
    }
    for (const session of calendar) {
      const key = session.trainerId ?? UNASSIGNED_KEY;
      const entry = entryFor(key, session.trainer?.name ?? s.values.unassigned);
      entry.ptSessions += 1;
      if (session.location) entry.locations.add(session.location.name);
    }
    for (const session of booked) {
      const linked = trainerByStaff.get(session.staffId);
      const entry = linked
        ? entryFor(linked.id, linked.name)
        : entryFor(`staff:${session.staffId}`, staffName(session.staff, s.values.unassigned));
      entry.ptSessions += 1;
      if (session.location) entry.locations.add(session.location.name);
      if (session.memberId) entry.members.add(session.memberId);
    }

    return [...byTrainer.values()]
      .sort(
        (a, b) =>
          b.classes + b.ptSessions - (a.classes + a.ptSessions) || a.name.localeCompare(b.name),
      )
      .map((entry) => ({
        trainer: entry.name,
        location: [...entry.locations].sort((a, b) => a.localeCompare(b)).join(', '),
        classes: entry.classes,
        ptSessions: entry.ptSessions,
        membersTrained: entry.members.size,
        attended: entry.attended,
        cancellations: entry.cancellations,
        noShows: entry.noShows,
      }));
  }

  /**
   * The line-level view behind {@link trainerActivity}: every class booking in
   * the window (one row per member on the class, with how it ended) and every
   * PT session, oldest first, each under the trainer it belongs to.
   *
   * PT sessions come from both sources again: a member-booked slot (with the
   * member; an OPEN slot nobody booked is not an activity and is left out) and
   * the trainer calendar's own sessions (which name no member). A class booking
   * is a row per MEMBER rather than per class because the report's question is
   * who each trainer trained, and a class row alone could not name anyone.
   */
  private async trainerActivityDetail(
    win: ReportWindow,
    s: ReportStrings,
    locationId?: string,
  ): Promise<ReportRow[]> {
    const person = {
      select: { firstName: true, lastName: true, user: { select: { name: true } } },
    } as const;
    const [bookings, booked, calendar] = await Promise.all([
      this.prisma.client.booking.findMany({
        where: {
          classInstance: { startsAt: { gte: win.start, lt: win.end }, ...atLocation(locationId) },
        },
        select: {
          status: true,
          member: person,
          classInstance: {
            select: {
              startsAt: true,
              trainer: { select: { name: true } },
              location: { select: { name: true } },
              template: {
                select: {
                  title: true,
                  trainer: { select: { name: true } },
                  location: { select: { name: true } },
                },
              },
              classType: { select: { name: true } },
            },
          },
        },
        orderBy: [{ classInstance: { startsAt: 'asc' } }, { createdAt: 'asc' }],
        take: DETAIL_ROW_LIMIT,
      }),
      this.prisma.client.serviceSession.findMany({
        where: {
          startsAt: { gte: win.start, lt: win.end },
          ...atLocation(locationId),
          service: { type: ServiceType.PERSONAL_TRAINING },
          status: { not: ServiceSessionStatus.OPEN },
        },
        select: {
          startsAt: true,
          status: true,
          member: person,
          staff: person,
          service: { select: { name: true } },
          location: { select: { name: true } },
        },
        take: DETAIL_ROW_LIMIT,
      }),
      this.prisma.client.ptSession.findMany({
        where: { startsAt: { gte: win.start, lt: win.end }, ...atLocation(locationId) },
        select: {
          startsAt: true,
          status: true,
          trainer: { select: { name: true } },
          classType: { select: { name: true } },
          location: { select: { name: true } },
        },
        take: DETAIL_ROW_LIMIT,
      }),
    ]);

    const rows = [
      ...bookings.map((booking) => {
        const inst = booking.classInstance;
        return {
          at: inst.startsAt,
          trainer: inst.template?.trainer?.name ?? inst.trainer?.name ?? s.values.unassigned,
          type: s.values.activityTypes.class,
          session: inst.template?.title ?? inst.classType?.name ?? s.values.classFallback,
          member: booking.member
            ? memberName(booking.member, s.values.unknownMember)
            : s.values.unknownMember,
          location: inst.location?.name ?? inst.template?.location?.name ?? '',
          status: s.values.bookingStatuses[booking.status] ?? booking.status,
        };
      }),
      ...booked.map((session) => ({
        at: session.startsAt,
        trainer: staffName(session.staff, s.values.unassigned),
        type: s.values.activityTypes.pt,
        session: session.service.name,
        member: session.member ? memberName(session.member, s.values.unknownMember) : '',
        location: session.location?.name ?? '',
        status: s.values.sessionStatuses[session.status] ?? session.status,
      })),
      ...calendar.map((session) => ({
        at: session.startsAt,
        trainer: session.trainer?.name ?? s.values.unassigned,
        type: s.values.activityTypes.pt,
        session: session.classType?.name ?? s.values.activityTypes.pt,
        member: '',
        location: session.location?.name ?? '',
        status: s.values.sessionStatuses[session.status] ?? session.status,
      })),
    ];
    return rows
      .sort((a, b) => a.at.getTime() - b.at.getTime())
      .slice(0, DETAIL_ROW_LIMIT)
      .map(({ at, ...row }) => ({
        date: isoDate(at, win.zone),
        time: clockTime(at, win.zone),
        ...row,
      }));
  }

  /**
   * What each trainer delivered over the window, and how full it ran.
   *
   * Two kinds of session are counted SEPARATELY rather than added together: a group
   * class and a one-to-one PT hour are not interchangeable units of work, and a
   * single "sessions" figure would let a trainer teaching six full classes look
   * identical to one taking six private hours.
   *
   * Utilization divides seats booked by seats offered across the trainer's own
   * classes, so it measures how well their sessions filled — not how busy the gym
   * was. It is `null`, not zero, for a trainer who ran no group classes at all
   * (a PT-only trainer has no class to have filled or failed to fill).
   *
   * Cancelled sessions are excluded from both sides: a class that never ran offered
   * no seats and delivered nothing.
   *
   * There is no pay, commission or hours column, and that is a data limit rather
   * than an omission — {@link Trainer} carries no rate and no clock-in exists. See
   * the Staff segment's other three reports, which cannot be built at all until
   * that changes.
   */
  private async trainerPerformance(
    win: ReportWindow,
    s: ReportStrings,
    locationId?: string,
  ): Promise<ReportRow[]> {
    const [instances, ptSessions] = await Promise.all([
      this.prisma.client.classInstance.findMany({
        where: {
          startsAt: { gte: win.start, lt: win.end },
          ...atLocation(locationId),
          status: { not: InstanceStatus.CANCELED },
        },
        select: {
          capacityOverride: true,
          trainerId: true,
          trainer: { select: { name: true } },
          template: {
            select: { capacity: true, trainerId: true, trainer: { select: { name: true } } },
          },
          classType: { select: { capacity: true } },
          bookings: {
            where: { status: { in: [...CONFIRMED_BOOKING_STATUSES] } },
            select: { id: true },
          },
        },
      }),
      this.prisma.client.ptSession.findMany({
        where: {
          startsAt: { gte: win.start, lt: win.end },
          ...atLocation(locationId),
          status: { not: InstanceStatus.CANCELED },
        },
        select: { trainerId: true, trainer: { select: { name: true } } },
      }),
    ]);

    const byTrainer = new Map<
      string,
      {
        name: string;
        classes: number;
        ptSessions: number;
        seatsOffered: number;
        seatsBooked: number;
      }
    >();
    const entryFor = (key: string, name: string) => {
      const existing = byTrainer.get(key);
      if (existing) {
        return existing;
      }
      const created = { name, classes: 0, ptSessions: 0, seatsOffered: 0, seatsBooked: 0 };
      byTrainer.set(key, created);
      return created;
    };

    for (const instance of instances) {
      // The trainer is the template's (a generated occurrence) or the instance's
      // own (one scheduled straight from a type) — the same precedence the class
      // reports use, so one trainer's work is not split across two rows.
      const key = instance.template?.trainerId ?? instance.trainerId ?? UNASSIGNED_KEY;
      const entry = entryFor(
        key,
        instance.template?.trainer?.name ?? instance.trainer?.name ?? s.values.unassigned,
      );
      entry.classes += 1;
      entry.seatsOffered +=
        instance.capacityOverride ??
        instance.template?.capacity ??
        instance.classType?.capacity ??
        0;
      entry.seatsBooked += instance.bookings.length;
    }

    for (const session of ptSessions) {
      const key = session.trainerId ?? UNASSIGNED_KEY;
      const entry = entryFor(key, session.trainer?.name ?? s.values.unassigned);
      entry.ptSessions += 1;
    }

    return [...byTrainer.values()]
      .map((entry) => ({
        trainer: entry.name,
        classes: entry.classes,
        ptSessions: entry.ptSessions,
        seatsOffered: entry.seatsOffered,
        seatsBooked: entry.seatsBooked,
        utilization: entry.seatsOffered === 0 ? null : rate(entry.seatsBooked, entry.seatsOffered),
      }))
      .sort(
        (a, b) =>
          b.classes + b.ptSessions - (a.classes + a.ptSessions) ||
          a.trainer.localeCompare(b.trainer),
      );
  }

  /**
   * No-show rate per trainer over the window's completed bookings — the same
   * ATTENDED / NO_SHOW bookings as {@link attendanceByClass}, grouped by the class
   * template's trainer instead of the class. `noShowRate` is no-shows / completed
   * as a 0–100 percentage; a class with no assigned trainer rolls up under
   * "Unassigned". Ranked worst-first so the problem trainers surface at the top.
   */
  private async noShowRate(
    win: ReportWindow,
    s: ReportStrings,
    locationId?: string,
  ): Promise<ReportRow[]> {
    const bookings = await this.prisma.client.booking.findMany({
      where: {
        status: { in: [BookingStatus.ATTENDED, BookingStatus.NO_SHOW] },
        classInstance: { startsAt: { gte: win.start, lt: win.end }, ...atLocation(locationId) },
      },
      select: {
        status: true,
        classInstance: {
          select: {
            trainerId: true,
            trainer: { select: { name: true } },
            template: {
              select: { trainerId: true, trainer: { select: { name: true } } },
            },
          },
        },
      },
    });

    const byTrainer = new Map<string, { name: string; completed: number; noShow: number }>();
    for (const booking of bookings) {
      const inst = booking.classInstance;
      // The trainer is the template's (a generated occurrence) or the instance's
      // own (one scheduled from a type).
      const trainerKey = inst.template?.trainerId ?? inst.trainerId ?? UNASSIGNED_KEY;
      const entry = byTrainer.get(trainerKey) ?? {
        name: inst.template?.trainer?.name ?? inst.trainer?.name ?? s.values.unassigned,
        completed: 0,
        noShow: 0,
      };
      entry.completed += 1;
      if (booking.status === BookingStatus.NO_SHOW) {
        entry.noShow += 1;
      }
      byTrainer.set(trainerKey, entry);
    }

    return [...byTrainer.values()]
      .map((entry) => ({
        trainer: entry.name,
        completed: entry.completed,
        noShow: entry.noShow,
        noShowRate: entry.completed === 0 ? null : rate(entry.noShow, entry.completed),
      }))
      .sort((a, b) => (b.noShowRate ?? 0) - (a.noShowRate ?? 0) || b.completed - a.completed);
  }
}

/* -------------------------------------------------------------------------- */
/*  Constants + pure helpers                                                   */
/* -------------------------------------------------------------------------- */

/** Booking outcomes that held a CONFIRMED seat (attended, missed, or still to come). */
const CONFIRMED_BOOKING_STATUSES: readonly BookingStatus[] = [
  BookingStatus.BOOKED,
  BookingStatus.ATTENDED,
  BookingStatus.NO_SHOW,
];

const UNASSIGNED_KEY = '__unassigned__';

const UNATTRIBUTED_KEY = '__unattributed__';

/** The payment provider key the till writes — the same test the order roster filters on. */
const POS_PROVIDER = 'pos';

/**
 * Ceiling on the rows a LINE-ITEM report returns (refunds detail, POS log).
 *
 * The aggregate reports in this catalogue are bounded by their own shape — there
 * are only so many payment methods or promo codes. A detail report is bounded by
 * how busy the gym was, and both the XLSX writer and the CSV stream materialise
 * every row before sending, so an unbounded window would be an unbounded
 * allocation.
 *
 * This is a real limit with a real consequence: a window that produces more than
 * this many refunds or till sales is TRUNCATED to the newest rows. Streaming the
 * detail reports page-by-page (the shape PROJECT_PLAN T10.1 describes) is what
 * removes the cap; until then it is the honest bound, not an invisible one.
 */
const DETAIL_ROW_LIMIT = 5000;

/**
 * The label a payment is reported under: the gym's own method name when the till
 * recorded one (Settings → Payment methods), else the built-in label for its kind.
 */
function paymentLabel(
  s: ReportStrings,
  payment: { method: string; gymPaymentMethod?: { name: string | null } | null },
): string {
  return payment.gymPaymentMethod?.name ?? paymentMethodLabel(s, payment.method);
}

/** Human label for a settlement method the till records, in the report's language. */
function paymentMethodLabel(s: ReportStrings, method: string): string {
  const labels: Record<string, string> = {
    CASH: s.values.cash,
    CARD: s.values.card,
    BANK_TRANSFER: s.values.bankTransfer,
    MEMBER_ACCOUNT: s.values.memberAccount,
  };
  return labels[method] ?? method;
}

/**
 * A staff member's display name. Staff rows carry a split first/last name of their
 * own (the roster's columns); an invited or plain membership has neither, and the
 * cross-gym `User` name is the fallback.
 */
function staffName(
  staff: {
    firstName?: string | null;
    lastName?: string | null;
    user?: { name: string | null } | null;
  },
  fallback: string,
): string {
  const split = [staff.firstName, staff.lastName].filter(Boolean).join(' ').trim();
  return split || staff.user?.name?.trim() || fallback;
}

/**
 * The tail of a cuid, for a human-readable order reference. A full cuid is 25
 * characters of noise in a spreadsheet cell; the last eight are what staff read
 * out and what the order search matches on.
 */
function shortId(id: string): string {
  return id.slice(-8).toUpperCase();
}

/** `HH:MM` in the reporting zone, for the till log's time column. */
function clockTime(at: Date, timeZone = 'UTC'): string {
  return new Intl.DateTimeFormat('en-GB', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    timeZone,
  }).format(at);
}

/**
 * How long a paying member may be absent before the at-risk report calls them out.
 *
 * A threshold, not a fact the data carries — three weeks is long enough that a
 * holiday or a busy fortnight does not flag someone, and short enough to still be
 * a save rather than a post-mortem. Named here so it is one decision to revisit
 * rather than a number buried in a query.
 */
const AT_RISK_DAYS = 21;

/** A member counts as "new" for this long after joining. */
const NEW_MEMBER_DAYS = 30;
/** A membership that will not renew is "expiring" once its end is this close. */
const EXPIRING_DAYS = 30;
/** A membership that will renew is "renewal due" once its end is this close. */
const RENEWAL_DUE_DAYS = 14;
/** An expiry, a cancellation or a return counts as "recent" for this long. */
const RECENT_DAYS = 30;

/** The membership status the front desk uses - see {@link assessMembership}. */
type MembershipStatusKey =
  | 'active'
  | 'new'
  | 'expiring'
  | 'renewalDue'
  | 'expired'
  | 'cancelled'
  | 'frozen'
  | 'none';

type RetentionGroup =
  | 'renewalDue'
  | 'expiringSoon'
  | 'recentlyExpired'
  | 'recentlyCancelled'
  | 'reactivated'
  | 'noVisit';

/** The order the retention list files its groups in - the dated ones first. */
const RETENTION_GROUP_ORDER: readonly RetentionGroup[] = [
  'renewalDue',
  'expiringSoon',
  'recentlyExpired',
  'recentlyCancelled',
  'reactivated',
  'noVisit',
];

/** What {@link joinFollowed} and {@link churnMoment} read of a subscription. */
const CHAIN_SELECT = {
  memberId: true,
  planId: true,
  status: true,
  createdAt: true,
  canceledAt: true,
  updatedAt: true,
  currentPeriodStart: true,
  currentPeriodEnd: true,
} as const;

/** One subscription as the member reports read it. */
interface MemberSubscription {
  status: SubscriptionStatus;
  priceAmount: number;
  currentPeriodStart: Date;
  currentPeriodEnd: Date;
  cancelAtPeriodEnd: boolean;
  canceledAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  plan: { name: string } | null;
}

/** One member as the member reports read them - see {@link memberSelect}. */
interface MemberView {
  firstName: string | null;
  lastName: string | null;
  joinedAt: Date;
  startDate: Date | null;
  user: { name: string | null; email: string; phone: string | null };
  /** Newest first. */
  subscriptions: MemberSubscription[];
  /** The latest visit only. */
  checkIns: { checkedInAt: Date }[];
  _count: { checkIns: number };
}

/** The one `select` both member reports read, so they cannot disagree on a field. */
function memberSelect(win: ReportWindow) {
  return {
    firstName: true,
    lastName: true,
    joinedAt: true,
    startDate: true,
    user: { select: { name: true, email: true, phone: true } },
    subscriptions: {
      orderBy: { createdAt: 'desc' as const },
      select: {
        status: true,
        priceAmount: true,
        currentPeriodStart: true,
        currentPeriodEnd: true,
        cancelAtPeriodEnd: true,
        canceledAt: true,
        createdAt: true,
        updatedAt: true,
        plan: { select: { name: true } },
      },
    },
    // Neither check-in read is narrowed by the branch filter, on purpose (roadmap
    // Stage 3): the last visit and the visit count are facts about the PERSON,
    // read to decide who needs attention. Filtering them would manufacture a churn
    // risk out of a member who trains at the other site.
    checkIns: {
      orderBy: { checkedInAt: 'desc' as const },
      take: 1,
      select: { checkedInAt: true },
    },
    _count: { select: { checkIns: { where: { checkedInAt: { gte: win.start, lt: win.end } } } } },
  };
}

/**
 * What a member's membership IS right now, in the front desk's words.
 *
 * The current subscription is the live one if there is one, else the newest.
 * The raw enum says "active" about a membership that lapses tomorrow and one
 * with a year to run; the desk does not, so: frozen, cancelled and expired read
 * off the enum; a failed payment is a renewal due whatever the date; a live
 * membership that will NOT renew (cancelling at period end, or a trial) is
 * expiring inside {@link EXPIRING_DAYS}; one that will renew is renewal due
 * inside {@link RENEWAL_DUE_DAYS}; a member inside {@link NEW_MEMBER_DAYS} of
 * joining is new; anything else is simply active.
 */
function assessMembership(
  member: Pick<MemberView, 'joinedAt' | 'subscriptions'>,
  now: Date,
): {
  status: MembershipStatusKey;
  current: MemberSubscription | null;
  nextRenewal: Date | null;
  /** When it runs out, what is bought to follow it included. */
  expiresAt: Date | null;
} {
  const held = member.subscriptions.filter((sub) => LIVE_SUB_STATUSES.includes(sub.status));
  // One bought for a later day speaks for the member only when none has begun.
  const live = held.find((sub) => sub.currentPeriodStart <= now) ?? held[0];
  const current = live ?? member.subscriptions[0] ?? null;
  if (!current) return { status: 'none', current: null, nextRenewal: null, expiresAt: null };

  const expiresAt = live ? runsUntil(live, held) : current.currentPeriodEnd;
  /** The one whose end is the end: the last bought to follow, or the current itself. */
  const last =
    held.find((sub) => sub.currentPeriodEnd.getTime() === expiresAt.getTime()) ?? current;

  const renews = !last.cancelAtPeriodEnd && last.status !== SubscriptionStatus.TRIAL;
  const daysLeft = (expiresAt.getTime() - now.getTime()) / DAY_MS;
  const nextRenewal =
    renews &&
    (current.status === SubscriptionStatus.ACTIVE || current.status === SubscriptionStatus.PAST_DUE)
      ? expiresAt
      : null;

  let status: MembershipStatusKey;
  switch (current.status) {
    case SubscriptionStatus.FROZEN:
      status = 'frozen';
      break;
    case SubscriptionStatus.CANCELED:
      status = 'cancelled';
      break;
    case SubscriptionStatus.EXPIRED:
      status = 'expired';
      break;
    case SubscriptionStatus.PAST_DUE:
      status = 'renewalDue';
      break;
    default:
      if (!renews && daysLeft <= EXPIRING_DAYS) status = 'expiring';
      else if (renews && daysLeft <= RENEWAL_DUE_DAYS) status = 'renewalDue';
      else if (now.getTime() - member.joinedAt.getTime() <= NEW_MEMBER_DAYS * DAY_MS)
        status = 'new';
      else status = 'active';
  }
  return { status, current, nextRenewal, expiresAt };
}

/** The retention group a member belongs to, if any - see {@link membersAtRisk}. */
function retentionGroup(
  member: Pick<MemberView, 'subscriptions' | 'checkIns'>,
  view: ReturnType<typeof assessMembership>,
  now: Date,
): RetentionGroup | null {
  const { status, current } = view;
  const recent = new Date(now.getTime() - RECENT_DAYS * DAY_MS);
  if (status === 'renewalDue') return 'renewalDue';
  if (status === 'expiring') return 'expiringSoon';
  if (status === 'expired' && current && current.currentPeriodEnd >= recent)
    return 'recentlyExpired';
  if (status === 'cancelled' && current && (current.canceledAt ?? current.updatedAt) >= recent) {
    return 'recentlyCancelled';
  }
  const isLive = current !== null && LIVE_SUB_STATUSES.includes(current.status);
  if (!isLive || !current) return null;
  const cameBack =
    current.createdAt >= recent &&
    member.subscriptions.some(
      (sub) =>
        sub !== current &&
        (sub.status === SubscriptionStatus.CANCELED || sub.status === SubscriptionStatus.EXPIRED),
    );
  if (cameBack) return 'reactivated';
  const last = member.checkIns[0]?.checkedInAt ?? null;
  if (last === null || last < new Date(now.getTime() - AT_RISK_DAYS * DAY_MS)) return 'noVisit';
  return null;
}

/** Subscription states that count a member as currently subscribed (not churned). */
const LIVE_SUB_STATUSES: readonly SubscriptionStatus[] = [
  SubscriptionStatus.TRIAL,
  SubscriptionStatus.ACTIVE,
  SubscriptionStatus.PAST_DUE,
  SubscriptionStatus.FROZEN,
];

/** A product as the product reports read it, variants parsed from their JSON. */
interface ProductRecord {
  id: string;
  name: string;
  costAmount: number | null;
  priceAmount: number;
  stock: number | null;
  lowStockThreshold: number | null;
  category: string | null;
  variants: ProductVariant[];
}

function parseVariants(value: unknown): ProductVariant[] {
  const parsed = productVariantsSchema.safeParse(value ?? []);
  return parsed.success ? parsed.data : [];
}

function toProductRecord(row: {
  id: string;
  name: string;
  costAmount: number | null;
  priceAmount: number;
  stock: number | null;
  lowStockThreshold: number | null;
  category: { name: string } | null;
  variants: unknown;
}): ProductRecord {
  return {
    id: row.id,
    name: row.name,
    costAmount: row.costAmount,
    priceAmount: row.priceAmount,
    stock: row.stock,
    lowStockThreshold: row.lowStockThreshold,
    category: row.category?.name ?? null,
    variants: parseVariants(row.variants),
  };
}

/** A person as the sold-line rows name them. */
interface NamedParty {
  firstName: string | null;
  lastName: string | null;
  user: { name: string | null } | null;
}

/** One product line of a captured order, resolved - see `soldProductLines`. */
interface SoldLine {
  order: {
    id: string;
    createdAt: Date;
    customerName: string | null;
    member: NamedParty | null;
    location: { name: string } | null;
    soldBy: NamedParty | null;
    payment: {
      method: PaymentMethod;
      provider: string;
      gymPaymentMethod?: { name: string | null } | null;
    } | null;
  };
  item: { label: string; amount: number; qty: number };
  productId: string;
  variantIndex: number | null;
  product: string;
  variant: string;
  sku: string;
  category: string;
  /** The line's cost of goods (unit cost times quantity), or null with no cost on file. */
  cost: number | null;
  channel: 'POS' | 'ONLINE';
}

/** One personal-training sale attributed to a trainer - see `ptSales`. */
interface PtSaleLine {
  at: Date;
  kind: 'package' | 'session';
  trainerId: string;
  trainer: string;
  member: string;
  package: string;
  sessions: number;
  amount: number;
  location: string;
}

/**
 * One subscription's contribution to MRR: its price as a monthly equivalent, in
 * whole minor units (a yearly plan is a twelfth, three months a third, a ten-day
 * plan three times its price).
 *
 * An interval that is not a billing unit contributes NOTHING, as before: a row
 * that only looks like a subscription must not inflate MRR.
 */
function monthlyValue(
  interval: SubscriptionInterval,
  priceAmount: number,
  intervalCount: number,
): number {
  if (!BILLING_UNITS.has(interval)) {
    return 0;
  }
  return Math.round(monthlyEquivalent(priceAmount, interval, intervalCount));
}

const BILLING_UNITS: ReadonlySet<string> = new Set(['DAY', 'WEEK', 'MONTH', 'YEAR']);

/** Whether a subscription was live at `at` — created by then and not yet churned. */
function wasLiveAt(
  sub: { status: SubscriptionStatus; createdAt: Date; canceledAt?: Date | null; updatedAt: Date },
  at: Date,
): boolean {
  if (sub.createdAt > at) {
    return false;
  }
  const churned = churnMoment(sub);
  return churned === null || churned > at;
}

/**
 * The same span as `win`, projected FORWARD from `now`.
 *
 * The range vocabulary is backward-looking everywhere else, but a projection is
 * about what is coming. Keeping the span and the bucket granularity means "the next
 * 30 days, by day" reads at the same resolution as "the last 30 days, by day".
 */
function forwardWindow(win: ReportWindow, now: Date): ReportWindow {
  return {
    start: now,
    end: new Date(now.getTime() + (win.end.getTime() - win.start.getTime())),
    bucket: win.bucket,
    zone: win.zone,
  };
}

/**
 * A member's display name. The gym's own split first/last name wins — it is what
 * the roster shows and what staff edited — with the cross-gym `User` name as the
 * fallback for a membership that never captured one.
 */
function memberName(
  member: {
    firstName?: string | null;
    lastName?: string | null;
    user?: { name: string | null } | null;
  },
  fallback: string,
): string {
  const split = [member.firstName, member.lastName].filter(Boolean).join(' ').trim();
  return split || member.user?.name?.trim() || fallback;
}

/**
 * When a subscription stopped counting as live — its `canceledAt` when recorded,
 * otherwise the moment it was last written into a terminal state. Null while the
 * subscription is still live.
 *
 * Mirrors the drill-down's own `churnMoment`; both exist because a subscription
 * that expired rather than being cancelled has no `canceledAt` to read, and
 * treating that as "never churned" would flatter every retention figure.
 */
function churnMoment(sub: {
  status: SubscriptionStatus;
  canceledAt?: Date | null;
  updatedAt: Date;
}): Date | null {
  if (sub.status === SubscriptionStatus.CANCELED || sub.status === SubscriptionStatus.EXPIRED) {
    return sub.canceledAt ?? sub.updatedAt;
  }
  return null;
}

/** The exclusive end of the bucket a `YYYY-MM-DD` key opens, in `zone`. */
function bucketEnd(key: string, bucket: 'day' | 'week' | 'month', zone: string): Date {
  if (bucket === 'month') {
    const [year, month] = key.split('-').map(Number);
    const next =
      month === 12
        ? `${(year ?? 0) + 1}-01-01`
        : `${year}-${String((month ?? 0) + 1).padStart(2, '0')}-01`;
    return zonedDayStart(next, zone);
  }
  return zonedDayStart(addZonedDays(key, bucket === 'week' ? 7 : 1, zone), zone);
}

/**
 * The next recurrence of a month-and-day on or after `from` — a birthday or a
 * joining anniversary projected into the current year, rolled to the next one when
 * it has already passed.
 *
 * 29 February lands on 1 March in a common year, which is what `Date.UTC`
 * normalisation does on its own and the convention most systems settle on.
 */
function nextAnniversary(original: Date, from: Date): Date {
  const year = from.getUTCFullYear();
  const thisYear = new Date(
    Date.UTC(year, original.getUTCMonth(), original.getUTCDate(), 0, 0, 0, 0),
  );
  if (
    thisYear >= new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), from.getUTCDate()))
  ) {
    return thisYear;
  }
  return new Date(Date.UTC(year + 1, original.getUTCMonth(), original.getUTCDate(), 0, 0, 0, 0));
}

/** Escape one CSV field (RFC 4180) — quote + double embedded quotes when needed. */
function csvCell(value: string): string {
  return /[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}
