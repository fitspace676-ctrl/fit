import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  AutomationTriggerType,
  OrderStatus,
  PackagePlanStatus,
  PaymentMethod as DbPaymentMethod,
  PaymentStatus,
  Prisma,
  Role,
  StockMovementReason,
} from '@fit/db';
import {
  Permission,
  buildReconciliationReport,
  deriveOrderChannel,
  encodeVariantRef,
  gymSettingsStoredSchema,
  gymPublicContact,
  ORDER_EXPORT_COLUMNS,
  orderExportCells,
  PROVIDER_REFUND_FAILED_CODE,
  REFUND_EXCEEDS_PAID_CODE,
  type AdminOrderDetail,
  type AdminOrderRow,
  type CashReconciliationQuery,
  type CashReconciliationReport,
  type ListOrdersQuery,
  type ListOrdersResponse,
  type OrderStatusTimelineEntry,
  type PaymentMethod,
  isHostedPaymentProvider,
  type RecordPosSaleInput,
  type RecordPosSaleResponse,
  type ReceiptLine,
  type ReconciliationTally,
  type RefundOrderInput,
  type RefundOrderResponse,
  type SendReceiptInput,
  type SendReceiptResponse,
} from '@fit/types';
import { resolveEmailLocale } from '../mail/email-locale';
import { EmailService } from '../auth/email.service';
import { TenantContext } from '../common/tenant/tenant.context';
import { atLocation } from '../common/location-filter.util';
import { assertPermission } from '../common/rbac/assert-permission';
import { TenantPrismaService } from '../common/prisma/tenant-prisma.service';
import { LoyaltyPointsService } from '../loyalty/loyalty-points.service';
import { applyOrderStockMovements } from '../products/order-stock';
import { SubscriptionEnrollmentService } from '../subscriptions/subscription-enrollment.service';
import { PromoRedemptionService } from '../marketing/promo-redemption.service';
import { AutomationExecutorService } from '../automation/automation-executor.service';
import { dispatchSaleAutomation } from './order-automation';
import { mintCreditPack } from '../payments/order-fulfilment';
import { ProviderRefundService } from '../payments/provider-refund.service';
import { resolveSaleMethod } from '../payment-methods/payment-methods.service';

/**
 * The stock position a till line sold, in the composite form order lines and the
 * ledger both address positions by. `null` for a line that owns no stock — a
 * membership, or a client that does not name the product it rang up.
 */
function soldPosition(line: ReceiptLine): string | null {
  return line.productId ? encodeVariantRef(line.productId, line.variantIndex ?? null) : null;
}

/**
 * What the member paid for the membership on a sale: its line's share of the total
 * once the cart discount and the promo code are off, so products sold with it are not
 * billed as membership. `undefined` (the plan's own price) when no line is one.
 */
export function membershipCharge(
  lines: ReceiptLine[],
  chargedTotal: number,
  packName?: string,
): number | undefined {
  const own = lines.filter((line) => !line.productId && !line.serviceId);
  const line = own.find((candidate) => candidate.name !== packName) ?? own[0];
  if (!line) return undefined;
  const sum = lines.reduce((total, { amount }) => total + amount, 0);
  return sum > 0 ? Math.round((line.amount * chargedTotal) / sum) : 0;
}

/** Map the wire settlement method to the persisted Prisma enum. */
const TO_DB_METHOD: Record<PaymentMethod, DbPaymentMethod> = {
  cash: DbPaymentMethod.CASH,
  card: DbPaymentMethod.CARD,
  bank_transfer: DbPaymentMethod.BANK_TRANSFER,
  member_account: DbPaymentMethod.MEMBER_ACCOUNT,
};

/** Map the persisted Prisma enum back to the wire settlement method. */
const TO_WIRE_METHOD: Record<DbPaymentMethod, PaymentMethod> = {
  [DbPaymentMethod.CASH]: 'cash',
  [DbPaymentMethod.CARD]: 'card',
  [DbPaymentMethod.BANK_TRANSFER]: 'bank_transfer',
  [DbPaymentMethod.MEMBER_ACCOUNT]: 'member_account',
};

/**
 * Orders — the POS sale's server-side concerns (T7.4 email receipts; T7.5 sale
 * persistence + end-of-day reconciliation).
 *
 * A completed in-person sale (settled in the admin POS client, T7.3) is persisted
 * here as a `PAID` {@link Order} with its priced lines and one `CAPTURED`
 * {@link Payment} stamped with the settlement method, so the day's takings exist
 * to reconcile. The reconciliation then aggregates those captured payments for one
 * business day (in the gym's own timezone) grouped by method. The gym name / locale
 * are resolved here from the request's own tenant, never trusted from the client.
 */
@Injectable()
export class OrdersService {
  constructor(
    private readonly email: EmailService,
    private readonly tenant: TenantContext,
    private readonly prisma: TenantPrismaService,
    private readonly loyalty: LoyaltyPointsService,
    private readonly enrollment: SubscriptionEnrollmentService,
    private readonly promos: PromoRedemptionService,
    private readonly automation: AutomationExecutorService,
    // Optional so the hand-built specs keep today's refund path; provided by
    // `PaymentsModule` in the running app.
    @Optional() private readonly providerRefunds?: ProviderRefundService,
  ) {}

  /**
   * Email the receipt for a completed POS sale. Resolves the gym name for the copy,
   * then delegates delivery to {@link EmailService.sendReceiptEmail}. Returns
   * `{ delivered: false }` (rather than throwing) when email delivery is
   * unconfigured, so an unconfigured dev / CI environment still completes the call.
   *
   * A gym that has switched emailed receipts off in Settings → Receipts is refused
   * outright: the till hides the control, but the screen is not the boundary, and
   * "we do not email customers" is a decision a stale tab must not overrule.
   */
  async sendReceipt(input: SendReceiptInput): Promise<SendReceiptResponse> {
    const gym = await this.prisma.client.gym.findUnique({
      where: { id: this.tenant.gymId },
      select: { name: true, settings: true },
    });

    const { receipt, locale } = gymSettingsStoredSchema.parse(gym?.settings ?? {});
    if (!receipt.emailEnabled) {
      throw new BadRequestException('This gym does not email receipts — check Settings → Receipts');
    }

    // The till types an address, not a member: it is theirs if it is on their account.
    const member = await this.prisma.client.gymMember.findFirst({
      where: {
        role: Role.MEMBER,
        deletedAt: null,
        user: { email: { equals: input.email, mode: 'insensitive' } },
      },
      select: { userId: true },
    });

    const delivered = await this.email.sendReceiptEmail(
      input.email,
      input.receipt,
      gym?.name ?? undefined,
      // Settings → Business info: the seller's own address / phone / email / site,
      // printed under the sale so the buyer can reach the gym about it.
      gymPublicContact(gym?.settings),
      resolveEmailLocale(locale.language),
      member ? { gymId: this.tenant.gymId, userId: member.userId } : undefined,
    );

    return { delivered };
  }

  /**
   * Persist a completed POS sale as a `PAID` order (with its priced lines) and a
   * single `CAPTURED` payment carrying the settlement method. The order + its lines
   * + the payment are written in one nested create (a single transaction), so a
   * partial sale can never land. A `member_account` sale must name the member whose
   * account is charged. Tenant scoping stamps the order's `gymId` automatically;
   * the nested payment's `gymId` is set explicitly from the request's tenant, since
   * the extension does not reach into nested writes.
   *
   * When the sale carries a `planId` — the operator sold a membership — the member is
   * enrolled on that plan **before** the money is recorded. That ordering is
   * deliberate: enrolment is the step that can legitimately refuse (a member who
   * already holds a live subscription is a `409`), and refusing before the drawer
   * opens is far better than taking payment for a membership that cannot be created.
   * Enrolment mints the membership's own invoice, for the amount really paid (after
   * the discounts); the order's transaction then links it to the order, which is what
   * keeps the reports from counting the payment and the invoice as two sums.
   *
   * The sold units also leave on-hand stock here, in the same transaction as the
   * money — a sale at the counter is no less a sale than one through the online
   * shop, and inventory that only moved for one of them would be wrong by the end
   * of any trading day. See {@link applyOrderStockMovements} for what a line has to
   * carry to be drawn down, and why an oversell lands at zero rather than refusing.
   */
  async recordSale(input: RecordPosSaleInput): Promise<RecordPosSaleResponse> {
    const gymId = this.tenant.gymId;
    if (!gymId) {
      throw new ForbiddenException('Tenant scope is required to record a sale');
    }

    const { memberId, planId, packId, locationId } = input;
    // Ringing up a discount is its own capability (`discount:apply`), checked here
    // because it depends on the body, not the route.
    if (input.promoCode) {
      assertPermission(this.tenant.role, Permission.DiscountApply);
    }
    if (planId && !memberId) {
      // The schema already refuses this; re-asserted so a direct API caller can't
      // reach the enrolment below without a member to enrol.
      throw new BadRequestException('A membership sale must be attached to a member');
    }

    if (packId) {
      assertPermission(this.tenant.role, Permission.PtPackageSell);
      if (!memberId) {
        throw new BadRequestException('A pack sale must be attached to a member');
      }
    }

    // Settings → Payment methods decides what the gym accepts. The till only
    // renders the active methods, but the screen is not the boundary: a stale tab
    // left open across the settings change, a replayed request, or a direct API
    // call would all otherwise settle a sale by a method the gym has switched off.
    // A named method must be this gym's and switched on, and the sale settles as
    // ITS kind; without one, the client's kind must still be accepted. `Gym` is
    // the tenant root (keyed by `id`, outside the tenant extension's scoped set),
    // so the row is pinned explicitly to the caller's own gym.
    const gym = await this.prisma.client.gym.findFirst({
      where: { id: gymId },
      select: { settings: true },
    });
    const { payments } = gymSettingsStoredSchema.parse(gym?.settings ?? {});
    const settled = await resolveSaleMethod(this.prisma.client, gymId, payments, {
      kind: input.receipt.paymentMethod,
      gymPaymentMethodId: input.gymPaymentMethodId,
    });
    const receipt = { ...input.receipt, paymentMethod: settled.kind };

    // Checked on the DERIVED kind, so a gym's own member-account method ("Gift
    // balance") keeps every rule the built-in one has.
    if (receipt.paymentMethod === 'member_account' && !memberId) {
      throw new BadRequestException('A member-account sale must be attached to a member');
    }

    // Resolved before anything is written: a pack taken off sale refuses the sale.
    const pack = packId
      ? await this.prisma.client.packagePlan.findFirst({
          where: { id: packId, status: PackagePlanStatus.ACTIVE, sessionCount: { gt: 0 } },
          select: {
            id: true,
            name: true,
            sessionCount: true,
            creditValidityDays: true,
            serviceId: true,
          },
        })
      : null;
    if (packId && !pack) {
      throw new ConflictException({
        message: 'This pack is no longer on sale',
        code: 'PACK_UNAVAILABLE',
      });
    }

    // A service line must name an ACTIVE service of this gym. Resolved once for
    // every distinct id on the receipt; the tenant-scoped client makes another
    // gym's service simply not found.
    const serviceIds = [
      ...new Set(receipt.items.flatMap((line) => (line.serviceId ? [line.serviceId] : []))),
    ];
    if (serviceIds.length > 0) {
      const found = await this.prisma.client.service.findMany({
        where: { id: { in: serviceIds } },
        select: { id: true, status: true },
      });
      for (const id of serviceIds) {
        const match = found.find((row) => row.id === id);
        if (!match) {
          throw new NotFoundException({ message: 'Service not found', code: 'SERVICE_NOT_FOUND' });
        }
        if (match.status !== 'ACTIVE') {
          throw new ConflictException({
            message: 'That service is archived',
            code: 'SERVICE_ARCHIVED',
          });
        }
      }
    }

    // A till sale mixes catalogues: memberships when a plan was rung up, retail
    // otherwise. The code is checked against whichever it is, so a products-only
    // code cannot discount a membership sold at the desk.
    const promo = await this.promos.resolve({
      gymId,
      code: input.promoCode,
      amount: receipt.total,
      scope: planId ? 'subscriptions' : pack ? 'packages' : 'products',
      memberId: memberId ?? null,
      // The till's branch, so a code exclusive to another branch is refused here
      // rather than honoured at every desk. A till that sends no branch — a
      // single-site gym — can still spend every gym-wide code, which is all of
      // them until someone writes an exclusive one.
      locationId: locationId ?? undefined,
    });
    const promoDiscount = promo?.discount ?? 0;
    const chargedTotal = receipt.total - promoDiscount;

    // Enrol before the money is recorded, once nothing else can refuse the sale — see
    // the note above. The invoice carries what the member pays, not the plan's price.
    let invoice: { id: string } | null = null;
    if (planId && memberId) {
      const sold = await this.enrollment.sellToMember(memberId, planId, {
        renewFrom: input.renewFrom,
        startDate: input.startDate,
        charged: membershipCharge(receipt.items, chargedTotal, pack?.name),
      });
      invoice = sold.invoice;
      if (input.renewFrom) {
        void this.automation.dispatchForGym(gymId, AutomationTriggerType.membership_renewed, {
          entityId: sold.subscription.id,
          entityType: 'subscription',
        });
      }
    }

    // Who rang this sale, resolved before the transaction opens so the lookup does
    // not hold a write transaction open (same reason the promo is resolved above).
    const soldById = await this.currentStaffId();
    const actor = this.tenant.userId ?? null;

    // The order, its lines, and the payment are written in one transaction so a
    // partial sale can never land. `gymId` is stamped by the tenant extension at
    // runtime and passed explicitly here to satisfy the create input's static type
    // (mirroring the other tenant-scoped writes).
    const sale = await this.prisma.client.$transaction(async (tx) => {
      const order = await tx.order.create({
        data: {
          gymId,
          total: chargedTotal,
          currency: receipt.currency,
          status: OrderStatus.PAID,
          memberId: memberId ?? null,
          packageId: pack?.id ?? null,
          // The branch the till belongs to, when the gym runs more than one.
          locationId: locationId ?? null,
          // The operator behind the till, for the sales-by-staff report. Null when
          // the caller is unauthenticated or holds no staff row at this gym — an
          // unattributed sale, never a guessed one.
          soldById,
          customerName: receipt.memberName ?? null,
          items: {
            create: [
              ...(promoDiscount > 0
                ? [{ label: `Promo ${input.promoCode}`, amount: -promoDiscount, qty: 1 }]
                : []),
            ].concat(
              receipt.items.map((line) => ({
                label: line.quantity > 1 ? `${line.name} ×${line.quantity}` : line.name,
                amount: line.amount,
                // The stock position the line sold, in the same composite form the
                // online cart records — so the draw-down below and a later refund's
                // restock both address the exact position that left the shelf. Null
                // for a line that owns no stock (a membership) or a till that does
                // not send one yet. `qty` is recorded so the line's quantity
                // survives onto the order detail and onto both stock moves.
                productVariantId: soldPosition(line),
                qty: line.quantity,
                // The catalogue service the line sold, when it is a service line.
                serviceId: line.serviceId ?? null,
              })),
            ),
          },
          // Record the opening transition so the order's status timeline (T7.9) is
          // generated from the same append-only log every other transition writes to.
          // The actor was previously omitted here, which left the till's opening
          // entry as the one transition in the timeline with no operator on it.
          statusEvents: { create: { status: OrderStatus.PAID, actor } },
        },
        select: { id: true },
      });

      // The membership's invoice belongs to this sale: without the link its money
      // would be counted twice, once as the payment and once as the invoice.
      if (invoice) {
        await tx.invoice.updateMany({ where: { id: invoice.id }, data: { orderId: order.id } });
      }

      if (pack && memberId) {
        await mintCreditPack(tx, {
          gymId,
          memberId,
          orderId: order.id,
          planId: pack.id,
          name: pack.name,
          credits: pack.sessionCount ?? 0,
          validityDays: pack.creditValidityDays,
          serviceId: pack.serviceId,
        });
      }

      if (promo) {
        await this.promos.consume(tx, {
          ...promo,
          gymId,
          memberId: memberId ?? null,
          orderId: order.id,
        });
      }

      // A sale across the counter is a sale: the units leave the shelf here exactly
      // as they do at the online checkout, in this same transaction, each position
      // writing its own `SALE` ledger row. Anything the till rang up that owns no
      // stock position — a membership, the promo adjustment — is skipped inside.
      await applyOrderStockMovements(tx, {
        gymId,
        orderId: order.id,
        reason: StockMovementReason.SALE,
        items: receipt.items.map((line) => ({
          productVariantId: soldPosition(line),
          qty: line.quantity,
        })),
      });

      const payment = await tx.payment.create({
        data: {
          gymId,
          orderId: order.id,
          amount: chargedTotal,
          currency: receipt.currency,
          status: PaymentStatus.CAPTURED,
          // The till's branch, denormalised from the order this settles (Stage 5).
          // Read from the same `locationId` the order above was stamped with rather
          // than re-derived, so the two can never disagree — a payment attributed
          // to a different branch than its own order would break the netting the
          // sales reports do against it.
          //
          // `null` when the till sent no branch, and that is left as null rather
          // than defaulted: the order is unattributed too, so the payment is
          // faithfully just as unattributed. Defaulting here would credit the main
          // branch with takings its own order does not claim.
          locationId: locationId ?? null,
          method: TO_DB_METHOD[receipt.paymentMethod],
          // The gym's own method the operator picked, when there was one — its kind
          // is what `method` above was derived from.
          gymPaymentMethodId: settled.gymPaymentMethodId,
          // Cash / card-at-desk / member-account settlements never flow through a
          // payment provider; mark the channel so it is distinct from the online
          // wizard's `"stub"` charges (T8.8 replaces stub with a real gateway).
          provider: 'pos',
        },
        select: { id: true },
      });

      return { orderId: order.id, paymentId: payment.id };
    });

    // Announced only now that the invoice is tied to its payment, so the message can
    // say how the member paid.
    if (invoice) {
      void this.automation.dispatchForGym(gymId, AutomationTriggerType.payment_received, {
        entityId: invoice.id,
        entityType: 'invoice',
      });
    }

    // Award loyalty points for a member's paid sale (T12.10) once the sale has
    // durably committed. Best-effort and out-of-band: the service no-ops when the
    // program is disabled and swallows its own errors, so it can never fail or
    // delay the sale the POS just recorded.
    if (memberId) {
      void this.loyalty
        .awardForPurchase(gymId, memberId, sale.orderId, receipt.total)
        .catch(() => undefined);
    }

    // Automation, also after commit and never awaited: `purchase_completed` for a
    // member's sale, `product_stock_low` when a line took its shelf to the cushion.
    dispatchSaleAutomation(this.automation, this.prisma.client, {
      gymId,
      orderId: sale.orderId,
      memberId: memberId ?? null,
      paid: true,
    });

    return sale;
  }

  /**
   * End-of-day cash reconciliation for one business day. Resolves the day's UTC
   * window from the date and the gym's configured timezone, aggregates the gym's
   * `CAPTURED` payments in that window grouped by settlement method, and folds the
   * tallies into the report (every method present, `expectedCash` = the cash
   * total). The report currency comes from the gym's locale settings.
   *
   * An optional `locationId` scopes the count to one branch's till. Branches are
   * separate operating units and each counts its own drawer, so a pooled gym-wide
   * `expectedCash` is a figure no one can reconcile against a physical drawer;
   * omitted, the report keeps the previous gym-wide behaviour.
   */
  async reconcile(query: CashReconciliationQuery): Promise<CashReconciliationReport> {
    const gym = await this.prisma.client.gym.findUnique({
      where: { id: this.tenant.gymId },
      select: { settings: true },
    });
    const { locale } = gymSettingsStoredSchema.parse(gym?.settings ?? {});
    const { gte, lt } = utcDayRange(query.date, locale.timezone);

    // Stage 5 turned this from a relation hop into a scalar equality:
    // `Payment.locationId` is denormalised from the order at sale time, so it is
    // the same attribution this read always applied — money taken at this branch —
    // now served by `(gymId, locationId, createdAt)`, which is exactly this
    // grouping's shape.
    //
    // A payment with a NULL branch is EXCLUDED when a branch is named, and that is
    // right for this report specifically: an operator counting one drawer must not
    // be handed money nothing can place at their till. Omit the filter and it
    // returns to the gym-wide pool, where it still counts.
    const grouped = await this.prisma.client.payment.groupBy({
      by: ['method'],
      where: {
        status: PaymentStatus.CAPTURED,
        createdAt: { gte, lt },
        ...atLocation(query.locationId),
      },
      _sum: { amount: true },
      _count: { _all: true },
    });

    const tallies: ReconciliationTally[] = grouped.map((row) => ({
      method: TO_WIRE_METHOD[row.method],
      count: row._count._all,
      total: row._sum.amount ?? 0,
    }));

    return buildReconciliationReport(tallies, {
      date: query.date,
      currency: locale.currency,
      generatedAt: new Date().toISOString(),
    });
  }

  // ── Admin order management (T7.9) ────────────────────────────────────────

  /**
   * One filtered, server-paginated page of the gym's orders for the admin roster.
   * Every filter is optional (a bare call lists the whole history, newest first):
   * `channel` keys off the payment provider (`pos` → POS, else ONLINE — see
   * {@link buildOrderWhere}), `status` / `memberId` narrow directly, and `from`/`to`
   * bound `createdAt`. `total` is the filtered count so the pager stays accurate.
   * Runs on the tenant-scoped client, so the gym constraint is automatic.
   */
  async listOrders(query: ListOrdersQuery): Promise<ListOrdersResponse> {
    const where = buildOrderWhere(query);
    const skip = (query.page - 1) * query.limit;

    // The roster page, the filtered count, and the summary totals in one round
    // trip. `grossTotal` sums the orders' `total`; `refundedTotal` sums the
    // running `refundedAmount` off the matching orders' payments (an unpaid order
    // has no payment and so contributes nothing); `currency` is read off the
    // newest matching order so the tiles format in the roster's own currency.
    const [rows, total, grossAgg, refundAgg, currencyRow] = await Promise.all([
      this.prisma.client.order.findMany({
        where,
        select: ORDER_ROW_SELECT,
        orderBy: { createdAt: 'desc' },
        skip,
        take: query.limit,
      }),
      this.prisma.client.order.count({ where }),
      this.prisma.client.order.aggregate({ where, _sum: { total: true } }),
      this.prisma.client.payment.aggregate({
        where: { order: where },
        _sum: { refundedAmount: true },
      }),
      this.prisma.client.order.findFirst({
        where,
        select: { currency: true },
        orderBy: { createdAt: 'desc' },
      }),
    ]);

    const grossTotal = grossAgg._sum.total ?? 0;
    const refundedTotal = refundAgg._sum.refundedAmount ?? 0;

    return {
      data: rows.map((row) => toOrderRow(row)),
      total,
      page: query.page,
      limit: query.limit,
      summary: {
        orderCount: total,
        grossTotal,
        refundedTotal,
        netTotal: grossTotal - refundedTotal,
        currency: currencyRow?.currency ?? DEFAULT_ROSTER_CURRENCY,
      },
    };
  }

  /**
   * One order's full detail for the admin detail page — the roster row plus its
   * priced `items`, the `payments` (0 or 1, an array to match the contract), the
   * `refunds` issued against it, and the generated `statusTimeline`. The timeline
   * comes from the append-only {@link OrderStatusEvent} log; an order that predates
   * the log (no events) falls back to a single synthesised entry from its current
   * status + creation time, so the section always renders. A missing id — or one
   * in another tenant (the scoped `where` constrains `gymId`) — is a `404`.
   */
  async getOrder(id: string): Promise<AdminOrderDetail> {
    const order = await this.prisma.client.order.findFirst({
      where: { id },
      select: {
        ...ORDER_ROW_SELECT,
        fulfillment: true,
        deliveryAddress: true,
        items: {
          orderBy: { createdAt: 'asc' },
          select: { id: true, label: true, amount: true, productVariantId: true, qty: true },
        },
        payment: {
          select: {
            id: true,
            amount: true,
            currency: true,
            status: true,
            method: true,
            gymPaymentMethod: { select: { name: true } },
            provider: true,
            refundedAmount: true,
            createdAt: true,
          },
        },
        refunds: {
          orderBy: { createdAt: 'asc' },
          select: { id: true, amount: true, reason: true, restockItems: true, createdAt: true },
        },
        statusEvents: { orderBy: { at: 'asc' }, select: { status: true, at: true } },
      },
    });
    if (!order) {
      throw new NotFoundException({ message: 'Order not found', code: 'ORDER_NOT_FOUND' });
    }

    const timeline: OrderStatusTimelineEntry[] =
      order.statusEvents.length > 0
        ? order.statusEvents.map((event) => ({ status: event.status, at: event.at.toISOString() }))
        : [{ status: order.status, at: order.createdAt.toISOString() }];

    return {
      ...toOrderRow(order),
      fulfillment: order.fulfillment,
      deliveryAddress: order.deliveryAddress,
      items: order.items.map((item) => ({
        id: item.id,
        label: item.label,
        amount: item.amount,
        productVariantId: item.productVariantId,
        qty: item.qty,
      })),
      payments: order.payment
        ? [
            {
              id: order.payment.id,
              amount: order.payment.amount,
              currency: order.payment.currency,
              status: order.payment.status,
              method: TO_WIRE_METHOD[order.payment.method],
              methodLabel: order.payment.gymPaymentMethod?.name ?? null,
              provider: order.payment.provider,
              refundedAmount: order.payment.refundedAmount,
              createdAt: order.payment.createdAt.toISOString(),
            },
          ]
        : [],
      refunds: order.refunds.map((refund) => ({
        id: refund.id,
        amount: refund.amount,
        reason: refund.reason,
        restockItems: refund.restockItems,
        createdAt: refund.createdAt.toISOString(),
      })),
      statusTimeline: timeline,
    };
  }

  /**
   * Refund (part or all of) an order's captured payment (T7.9). The amount is
   * validated against the payment's **net** captured figure
   * (`amount - refundedAmount`); a request exceeding it — or an order with no
   * captured payment to refund — is a `422 EXCEEDS_PAID_AMOUNT`. Otherwise, in one
   * transaction: a {@link Refund} row is written (the audit record), the payment's
   * running `refundedAmount` is advanced (flipping its `status` to `REFUNDED` once
   * the capture is fully reversed), and a full refund also flips the order to
   * `REFUNDED` and logs the transition. When `restockItems` is set, the sold
   * variants are returned to on-hand stock in the same transaction, so a refund and
   * its restock can never partially apply. Returns the new refund's id.
   */
  async refundOrder(orderId: string, input: RefundOrderInput): Promise<RefundOrderResponse> {
    const gymId = this.tenant.gymId;
    const actor = this.tenant.userId ?? null;
    // Resolved outside the transaction, as in `recordSale`.
    const processedById = await this.currentStaffId();

    // A payment captured by the gym's provider is refunded THROUGH the provider —
    // the money goes back on the card before a refund is recorded. Ordering and
    // idempotency live in `ProviderRefundService`; stub / pos refunds stay below.
    if (this.providerRefunds) {
      const captured = await this.prisma.client.payment.findFirst({
        where: { orderId },
        select: { provider: true },
      });
      if (isHostedPaymentProvider(captured?.provider)) {
        const refunded = await this.providerRefunds.refund({
          gymId,
          orderId,
          amount: input.amount,
          reason: input.reason,
          restockItems: input.restockItems,
          processedById,
          actor,
        });
        if (refunded.memberId) {
          void this.dispatchRefundIssued(gymId, orderId);
        }
        return { refundId: refunded.refundId };
      }
    }

    const result = await this.prisma.client.$transaction(async (tx) => {
      const order = await tx.order.findFirst({
        where: { id: orderId },
        select: {
          id: true,
          status: true,
          memberId: true,
          // The branch this order was rung up at — copied onto the refund below so
          // a reversal nets against the takings it reverses (Stage 5).
          locationId: true,
          payment: { select: { id: true, amount: true, refundedAmount: true, provider: true } },
          items: { select: { productVariantId: true, qty: true } },
        },
      });
      if (!order) {
        throw new NotFoundException({ message: 'Order not found', code: 'ORDER_NOT_FOUND' });
      }
      if (isHostedPaymentProvider(order.payment?.provider)) {
        // Never record a provider refund without reversing it (see above).
        throw new BadGatewayException({
          code: PROVIDER_REFUND_FAILED_CODE,
          message: 'This payment can only be refunded through its payment provider',
        });
      }

      const payment = order.payment;
      const netPaid = payment ? payment.amount - payment.refundedAmount : 0;
      if (!payment || input.amount > netPaid) {
        throw new UnprocessableEntityException({
          message: 'Refund amount exceeds the order’s net paid amount',
          code: REFUND_EXCEEDS_PAID_CODE,
        });
      }

      // Claim the headroom before writing anything that depends on holding it.
      // The addition is resolved by the database against the live row and the
      // bound rides in the same statement, so a concurrent refund cannot land
      // between the two: Postgres re-evaluates the predicate against the row as
      // it stands once that refund commits, and the second claimant is measured
      // against the total it actually left behind. Reading `payment.amount` off
      // the snapshot is safe — a capture's amount never moves, only what has been
      // refunded against it does.
      const claimed = await tx.payment.updateMany({
        where: { id: payment.id, refundedAmount: { lte: payment.amount - input.amount } },
        data: { refundedAmount: { increment: input.amount } },
      });
      if (claimed.count === 0) {
        // Another refund spent the remaining net between the check above and this
        // write. That is the same situation the pre-check reports, so it gets the
        // same answer — the caller simply learned of it a moment later.
        throw new UnprocessableEntityException({
          message: 'Refund amount exceeds the order’s net paid amount',
          code: REFUND_EXCEEDS_PAID_CODE,
        });
      }

      const refund = await tx.refund.create({
        data: {
          gymId,
          orderId: order.id,
          paymentId: payment.id,
          // The ORDER's branch, not the desk that keyed the reversal — which
          // nothing records anyway (Stage 5). Netting takings against refunds is
          // the whole point of the figure, so both halves must land in the same
          // bucket: attributing a reversal to where it was processed would leave
          // the selling branch showing revenue it no longer holds and the
          // refunding branch a negative it never earned. Keeping the pair together
          // is also what preserves the partition the attribution rule rests on.
          locationId: order.locationId,
          amount: input.amount,
          reason: input.reason,
          restockItems: input.restockItems,
          // Per refund, not per order: a payment can accrue several partial refunds
          // and only the last one writes a status event, so the order-level `actor`
          // cannot name who issued each of them.
          processedById,
        },
        select: { id: true },
      });

      // Read the settled figure rather than compute it: the claim advanced the
      // column from whatever it actually held, which is not necessarily what this
      // transaction read a moment ago. The claim holds the row lock until commit,
      // so what comes back here is final.
      const settled = await tx.payment.findFirst({
        where: { id: payment.id },
        select: { refundedAmount: true },
      });
      const fullyRefunded = (settled?.refundedAmount ?? 0) >= payment.amount;
      if (fullyRefunded) {
        await tx.payment.update({
          where: { id: payment.id },
          data: { status: PaymentStatus.REFUNDED },
        });
      }

      // A full refund retires the order and logs the transition; a partial one
      // leaves it `PAID` (the refund itself is the record), so the timeline only
      // ever carries genuine status changes.
      if (fullyRefunded && order.status !== OrderStatus.REFUNDED) {
        await tx.order.update({ where: { id: order.id }, data: { status: OrderStatus.REFUNDED } });
        await tx.orderStatusEvent.create({
          data: { orderId: order.id, status: OrderStatus.REFUNDED, actor },
        });
      }

      if (input.restockItems) {
        // The mirror of the sale's draw-down, through the same helper: the units
        // return to the exact positions they left, each writing a `REFUND_RESTOCK`
        // row tied to this order, so the ledger shows the round trip.
        await applyOrderStockMovements(tx, {
          gymId,
          orderId: order.id,
          reason: StockMovementReason.REFUND_RESTOCK,
          items: order.items,
        });
      }

      return { refundId: refund.id, memberId: order.memberId };
    });

    if (result.memberId) {
      void this.dispatchRefundIssued(gymId, orderId);
    }
    return { refundId: result.refundId };
  }

  /**
   * Fire `refund_issued` once the refund has committed. Logged against the
   * order's invoice when it has one (an invoice merge field then resolves), and
   * against the order otherwise; the merge resolver finds the member through
   * either. Never throws, and the caller does not wait for it.
   */
  private async dispatchRefundIssued(gymId: string, orderId: string): Promise<void> {
    try {
      const invoice = await this.prisma.client.invoice.findFirst({
        where: { orderId },
        select: { id: true },
        orderBy: { issuedAt: 'desc' },
      });
      await this.automation.dispatchForGym(
        gymId,
        AutomationTriggerType.refund_issued,
        invoice
          ? { entityId: invoice.id, entityType: 'invoice' }
          : { entityId: orderId, entityType: 'order' },
      );
    } catch {
      // Automation never fails the refund it reacts to.
    }
  }

  /**
   * The caller's staff row at the current gym, for the columns that record who did
   * something (`Order.soldById`, `Refund.processedById`). Null when the request has
   * no authenticated user — a subdomain-resolved public request — or when the
   * authenticated user holds no membership at this gym.
   *
   * It returns a {@link GymMember} id rather than the JWT's user id because those
   * columns are gym-scoped staff references: one person may be staff at several
   * gyms, and "sales by staff member" is a question about this gym's roster. A user
   * id would also not join to anything the report can put a name to.
   *
   * `findFirst`, not `findUnique` on the `(userId, gymId)` unique: the tenant
   * extension scopes reads by injecting `gymId` into the `where`, and `findUnique`
   * is deliberately NOT one of the operations it scopes. Looking the row up by
   * `userId` alone therefore resolves within this gym by construction, where a
   * compound-unique lookup would run across every gym and rely on this method
   * passing the right one.
   */
  private async currentStaffId(): Promise<string | null> {
    const userId = this.tenant.userId ?? null;
    if (!userId) {
      return null;
    }
    const staff = await this.prisma.client.gymMember.findFirst({
      where: { userId },
      select: { id: true },
    });
    return staff?.id ?? null;
  }

  /**
   * Stream the filtered orders as CSV rows, page by page, for `GET /orders/export`.
   * Yields the header line first, then one line per order, fetching a bounded page
   * at a time (ordered by `createdAt`, stable for a keyset-free scan) so a 5k+ row
   * export never loads the whole result set into memory. The controller pipes each
   * yielded chunk straight to the response. Reuses {@link buildOrderWhere} so the
   * export and the roster agree on every filter.
   */
  async *streamOrdersCsv(query: ListOrdersQuery): AsyncGenerator<string> {
    const where = buildOrderWhere(query);
    yield `${ORDER_EXPORT_COLUMNS.map(csvCell).join(',')}\r\n`;

    const pageSize = 500;
    for (let skip = 0; ; skip += pageSize) {
      const rows = await this.prisma.client.order.findMany({
        where,
        select: ORDER_ROW_SELECT,
        orderBy: { createdAt: 'desc' },
        skip,
        take: pageSize,
      });
      if (rows.length === 0) {
        break;
      }
      for (const row of rows) {
        yield `${orderExportCells(toOrderRow(row)).map(csvCell).join(',')}\r\n`;
      }
      if (rows.length < pageSize) {
        break;
      }
    }
  }
}

/**
 * The currency the roster summary falls back to when the filtered set is empty
 * (no order to read a currency off). The gym trades in a single currency this
 * milestone — Georgian lari — so an empty roster still formats its zeroed tiles.
 */
const DEFAULT_ROSTER_CURRENCY = 'GEL';

/**
 * The columns the admin roster / export queries select off an order.
 *
 * `location` is a one-hop relation select on the same `findMany`, not a second
 * round trip: Prisma resolves it in the one query, so the roster names the branch
 * a sale was rung up at for the same cost as the row itself. Selecting only
 * `name` keeps it that way — pulling the whole `Location` would drag the address,
 * hours and settings JSON across for a single string.
 */
const ORDER_ROW_SELECT = {
  id: true,
  status: true,
  total: true,
  currency: true,
  memberId: true,
  customerName: true,
  createdAt: true,
  location: { select: { name: true } },
  payment: {
    select: {
      provider: true,
      method: true,
      refundedAmount: true,
      gymPaymentMethod: { select: { name: true } },
    },
  },
  _count: { select: { items: true } },
} satisfies Prisma.OrderSelect;

type OrderRowRecord = Prisma.OrderGetPayload<{ select: typeof ORDER_ROW_SELECT }>;

/**
 * The tenant-scoped `where` for the admin roster / export (the extension adds
 * `gymId`), narrowed by the optional filters. `channel` keys off the payment
 * provider: `POS` is an order with a `pos` payment; `ONLINE` is everything else,
 * expressed as the negation so an unpaid (`PENDING`, no payment) order counts as
 * online. `from`/`to` bound `createdAt` inclusively.
 */
function buildOrderWhere(query: ListOrdersQuery): Prisma.OrderWhereInput {
  const where: Prisma.OrderWhereInput = {};

  if (query.status) {
    where.status = query.status;
  }
  if (query.memberId) {
    where.memberId = query.memberId;
  }
  // Narrow to the branch the sale was rung up at. `Order.locationId` is the
  // order's own column — the sale is attributed at the till, so this is the
  // authoritative branch, not something inferred through a relation. Plain
  // equality: the Stage 0 backfill left no NULL `locationId` behind, so there is
  // no unattributed bucket to rescue with an `OR locationId IS NULL`. Served by
  // the `(gymId, locationId, createdAt)` / `(gymId, locationId, status)` indexes.
  if (query.locationId) {
    where.locationId = query.locationId;
  }
  if (query.channel === 'POS') {
    where.payment = { is: { provider: 'pos' } };
  } else if (query.channel === 'ONLINE') {
    where.NOT = { payment: { is: { provider: 'pos' } } };
  }
  if (query.from || query.to) {
    where.createdAt = {
      ...(query.from ? { gte: query.from } : {}),
      ...(query.to ? { lte: query.to } : {}),
    };
  }

  return where;
}

/** Project a queried order row to the denormalised roster {@link AdminOrderRow}. */
function toOrderRow(row: OrderRowRecord): AdminOrderRow {
  return {
    id: row.id,
    channel: deriveOrderChannel(row.payment?.provider),
    status: row.status,
    total: row.total,
    currency: row.currency,
    refundedAmount: row.payment?.refundedAmount ?? 0,
    memberId: row.memberId,
    customerName: row.customerName,
    paymentMethod: row.payment ? TO_WIRE_METHOD[row.payment.method] : null,
    paymentMethodLabel: row.payment?.gymPaymentMethod?.name ?? null,
    itemCount: row._count.items,
    // Null when the order has no branch — the column is nullable and the relation
    // is `onDelete: SetNull`, so a retired branch un-attributes its past sales.
    locationName: row.location?.name ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

/**
 * Escape one cell for a CSV field (RFC 4180): wrap in double quotes and double any
 * embedded quote when the value contains a comma, quote, or newline; pass simple
 * values through untouched. Keeps the streamed export valid for spreadsheet import.
 */
function csvCell(value: string): string {
  return /[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

/**
 * The `[start, end)` UTC instants bounding the calendar day `date` (`YYYY-MM-DD`)
 * in IANA `timeZone`. Pure and dependency-free (no date library): the day starts
 * at local midnight and ends at the next day's local midnight, each resolved to an
 * absolute UTC instant via the zone's offset — so a query for a gym in
 * `Asia/Tbilisi` covers that gym's actual business day, not a UTC one. DST-correct
 * at the boundary because the offset is recomputed once at the resolved instant.
 */
export function utcDayRange(date: string, timeZone: string): { gte: Date; lt: Date } {
  const [year, month, day] = date.split('-').map(Number) as [number, number, number];
  const gte = zonedMidnightUtc(year, month, day, timeZone);
  // Date.UTC normalises a month/year rollover (e.g. day 31 + 1 → the 1st).
  const next = new Date(Date.UTC(year, month - 1, day + 1));
  const lt = zonedMidnightUtc(
    next.getUTCFullYear(),
    next.getUTCMonth() + 1,
    next.getUTCDate(),
    timeZone,
  );
  return { gte, lt };
}

/** The UTC instant of local midnight for `year-month-day` in `timeZone`. */
function zonedMidnightUtc(year: number, month: number, day: number, timeZone: string): Date {
  const wallAsUtc = Date.UTC(year, month - 1, day, 0, 0, 0);
  const offset = timeZoneOffsetMs(wallAsUtc, timeZone);
  let utc = wallAsUtc - offset;
  // Re-resolve once: across a DST transition the offset at the guessed instant can
  // differ from the offset at midnight itself.
  const corrected = timeZoneOffsetMs(utc, timeZone);
  if (corrected !== offset) {
    utc = wallAsUtc - corrected;
  }
  return new Date(utc);
}

/**
 * Offset (ms) of `timeZone` at the instant `epochMs`, such that
 * `wallClockAsUtc - epochMs = offset`. Read from `Intl.DateTimeFormat` parts so no
 * timezone database is bundled.
 */
function timeZoneOffsetMs(epochMs: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(new Date(epochMs));
  const field = new Map<string, number>();
  for (const part of parts) {
    if (part.type !== 'literal') {
      field.set(part.type, Number(part.value));
    }
  }
  const at = (key: string): number => field.get(key) ?? 0;
  const wallAsUtc = Date.UTC(
    at('year'),
    at('month') - 1,
    at('day'),
    at('hour'),
    at('minute'),
    at('second'),
  );
  return wallAsUtc - epochMs;
}
