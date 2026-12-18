import { SmsService } from '../sms/sms.service';
import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { contactEmail } from '../common/directory-identity';
import { BookingStatus, OrderStatus, Prisma, Role, SubscriptionStatus } from '@fit/db';
import {
  gymSettingsStoredSchema,
  interpolateMarketingMessage,
  AUDIENCE_PREVIEW_SAMPLE_SIZE,
  MARKETING_CHANNEL_CATALOG,
  MARKETING_MERGE_FIELD_DEFS,
  audienceCriteriaSchema,
  type AudienceCriteria,
  type AudienceMemberSample,
  type AudiencePreviewResponse,
  type AudienceSegmentRow,
  type CampaignRow,
  type CreateAudienceSegmentInput,
  type CreateCampaignInput,
  type CreateMessageTemplateInput,
  type CreatePromoCodeInput,
  type GetCampaignResponse,
  type ListAudienceSegmentsResponse,
  type ListCampaignsQuery,
  type ListCampaignsResponse,
  type ListMessageTemplatesResponse,
  type ListPromoCodesQuery,
  type ListPromoCodesResponse,
  type MarketingCatalogResponse,
  type MarketingRef,
  type MessageTemplateRow,
  type PreviewAudienceInput,
  type PromoCodeRow,
  type PromoRedeemResult,
  promoRejectionReason,
  computePromoDiscount,
  type PromoRejectionReason,
  type PromoRuleFacts,
  type PromoScope,
  type PromoValidationResult,
  type SaveCampaignAsTemplateInput,
  type ScheduleCampaignInput,
  type TogglePromoCodeInput,
  type UpdateAudienceSegmentInput,
  type UpdateCampaignInput,
  type UpdateMessageTemplateInput,
  type UpdatePromoCodeInput,
  type ValidatePromoCodeInput,
} from '@fit/types';
import { emailFrom, MailerService } from '../mail/mailer.service';
import { renderBrandedEmail, escapeHtml, renderEmailParagraphs } from '../mail/branded-email';
import { resolveEmailLocale } from '../mail/email-locale';
import { buildMemberMergeValues } from '../members/member-merge-values';
import { TenantPrismaService } from '../common/prisma/tenant-prisma.service';
import { TenantContext } from '../common/tenant/tenant.context';
import { availableAtLocation } from '../common/location-filter.util';

/** Milliseconds in a day, for the last-visit recency windows. */
const DAY_MS = 24 * 60 * 60 * 1000;

/** The `(id, name, email)` slice of a `User` a campaign author ref resolves from. */
const USER_REF_SELECT = { id: true, name: true, email: true } satisfies Prisma.UserSelect;

/** Shape the campaign queries select — its own columns plus the author ref. */
const CAMPAIGN_SELECT = {
  id: true,
  name: true,
  channel: true,
  audienceSegmentId: true,
  inlineCriteria: true,
  subject: true,
  body: true,
  scheduleType: true,
  scheduledAt: true,
  status: true,
  audienceSize: true,
  sentCount: true,
  sentAt: true,
  createdAt: true,
  updatedAt: true,
  createdBy: { select: USER_REF_SELECT },
} satisfies Prisma.CampaignSelect;

type CampaignRecord = Prisma.CampaignGetPayload<{ select: typeof CAMPAIGN_SELECT }>;

/**
 * Marketing backend (T12.7) — CRUD for campaigns, promo codes, audience segments,
 * and message templates, plus the segment-preview resolver and the promo
 * validate/redeem path POS/checkout consumes. Ported from the gym-admin
 * prototype's mock-array `/marketing` page into real gym-scoped tables.
 *
 * Every query runs on the tenant-scoped Prisma client (all four models are in
 * `TENANT_SCOPED_MODELS`), so no method passes or trusts a `gymId` — another
 * gym's marketing data is unreachable by construction. The campaign author is
 * resolved from the session, never from the body.
 */
/**
 * The branch a promo code is EXCLUSIVE to, joined for its name only — every promo
 * read includes it so the console can label the code and the form can bind its
 * select. `null` (almost every row) means the code is redeemable at every branch.
 */
const PROMO_BRANCH_INCLUDE = { location: { select: { name: true } } } as const;

function marketingMemberInclude(gymId: string) {
  return {
    user: true,
    location: true,
    loyaltyLedger: {
      where: { gymId },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 1,
      select: { balanceAfter: true },
    },
    checkIns: { orderBy: { checkedInAt: 'desc' }, take: 1 },
    subscriptions: {
      where: {
        status: {
          in: [
            SubscriptionStatus.ACTIVE,
            SubscriptionStatus.TRIAL,
            SubscriptionStatus.PAST_DUE,
            SubscriptionStatus.FROZEN,
          ],
        },
      },
      orderBy: { currentPeriodEnd: 'desc' },
      include: { plan: true },
    },
    _count: { select: { checkIns: true } },
  } satisfies Prisma.GymMemberInclude;
}

@Injectable()
export class MarketingService {
  private readonly logger = new Logger(MarketingService.name);
  @Inject(SmsService) private readonly sms!: SmsService;
  @Inject(MailerService) private readonly mailer!: MailerService;
  constructor(
    private readonly prisma: TenantPrismaService,
    private readonly tenant: TenantContext,
  ) {}

  /**
   * The channel + merge-field catalogs the composer (T12.8) renders from.
   *
   * The merge-field half is the built-in catalogue, whole. It was once filtered by
   * a per-gym switch list in Settings; that screen is gone, and with it the only
   * way to change the list — a filter no one can reach is not configuration, it is
   * a way for fields to go missing with no explanation on screen.
   */
  catalog(): Promise<MarketingCatalogResponse> {
    const builtIns = MARKETING_MERGE_FIELD_DEFS.map((field) => ({
      token: field.token,
      label: field.label,
    }));

    // Still a promise: it used to read the gym's settings row, the controller
    // awaits it, and the shape of the call is not what changed here.
    return Promise.resolve({ channels: MARKETING_CHANNEL_CATALOG, mergeFields: builtIns });
  }

  /** Preview uses the same scoped facts and interpolation as delivery; sends nothing. */
  async previewMessage(input: { subject: string; body: string }) {
    const member = await this.prisma.client.gymMember.findFirst({
      where: { gymId: this.tenant.gymId, deletedAt: null },
      orderBy: { id: 'asc' },
      include: marketingMemberInclude(this.tenant.gymId),
    });
    if (!member) throw new BadRequestException({ code: 'CAMPAIGN_NO_RECIPIENTS' });
    const gym = await this.prisma.client.gym.findUnique({
      where: { id: this.tenant.gymId },
      select: { name: true, settings: true },
    });
    const settings = gymSettingsStoredSchema.parse(gym?.settings ?? {});
    const values = buildMemberMergeValues({
      member,
      gymName: gym?.name ?? 'FormaCore',
      language: settings.locale.language,
      business: {
        phone: settings.business.phone ?? '',
        email: settings.business.email ?? '',
        address: settings.business.address ?? '',
        website: settings.business.website ?? '',
      },
      pointsBalance: member.loyaltyLedger[0]?.balanceAfter ?? 0,
      today: new Date(),
    });
    return {
      recipient: contactEmail(member.user.email),
      subject: interpolateMarketingMessage(input.subject, values),
      body: interpolateMarketingMessage(input.body, values),
    };
  }

  // -------------------------------------------------------------------------
  // Audience segments
  // -------------------------------------------------------------------------

  /** Every saved segment, newest first. */
  async listSegments(): Promise<ListAudienceSegmentsResponse> {
    const rows = await this.prisma.client.audienceSegment.findMany({
      orderBy: { createdAt: 'desc' },
    });
    return { data: rows.map((r) => this.toSegmentRow(r)) };
  }

  /** Create a segment from a name + criteria. */
  async createSegment(input: CreateAudienceSegmentInput): Promise<AudienceSegmentRow> {
    const created = await this.prisma.client.audienceSegment.create({
      data: {
        gymId: this.tenant.gymId,
        name: input.name,
        criteria: input.criteria satisfies AudienceCriteria as Prisma.InputJsonValue,
      },
    });
    return this.toSegmentRow(created);
  }

  /** Edit a segment. Only provided keys change. 404s on a miss. */
  async updateSegment(id: string, input: UpdateAudienceSegmentInput): Promise<AudienceSegmentRow> {
    await this.requireSegment(id);
    const updated = await this.prisma.client.audienceSegment.update({
      where: { id },
      data: {
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.criteria !== undefined
          ? { criteria: input.criteria as Prisma.InputJsonValue }
          : {}),
      },
    });
    return this.toSegmentRow(updated);
  }

  /** Delete a segment (campaigns referencing it keep working, segment id nulled). */
  async deleteSegment(id: string): Promise<void> {
    await this.requireSegment(id);
    await this.prisma.client.audienceSegment.delete({ where: { id } });
  }

  /** Resolve a saved segment's criteria to a live match count + sample. 404s on a miss. */
  async previewSegment(id: string): Promise<AudiencePreviewResponse> {
    const segment = await this.requireSegment(id);
    return this.resolveAudience(parseCriteria(segment.criteria));
  }

  /** Resolve ad-hoc criteria to a live match count + sample (the builder's live preview). */
  async previewCriteria(input: PreviewAudienceInput): Promise<AudiencePreviewResponse> {
    return this.resolveAudience(input.criteria);
  }

  // -------------------------------------------------------------------------
  // Message templates
  // -------------------------------------------------------------------------

  /** Every template, newest first. */
  async listTemplates(): Promise<ListMessageTemplatesResponse> {
    const rows = await this.prisma.client.messageTemplate.findMany({
      orderBy: { createdAt: 'desc' },
    });
    return { data: rows.map((r) => this.toTemplateRow(r)) };
  }

  /** Create a message template. */
  async createTemplate(input: CreateMessageTemplateInput): Promise<MessageTemplateRow> {
    const created = await this.prisma.client.messageTemplate.create({
      data: {
        gymId: this.tenant.gymId,
        name: input.name,
        channel: input.channel,
        subject: input.subject ?? null,
        body: input.body,
        category: input.category,
      },
    });
    return this.toTemplateRow(created);
  }

  /** Edit a template. Only provided keys change. 404s on a miss. */
  async updateTemplate(id: string, input: UpdateMessageTemplateInput): Promise<MessageTemplateRow> {
    await this.requireTemplate(id);
    const updated = await this.prisma.client.messageTemplate.update({
      where: { id },
      data: {
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.channel !== undefined ? { channel: input.channel } : {}),
        ...(input.subject !== undefined ? { subject: input.subject } : {}),
        ...(input.body !== undefined ? { body: input.body } : {}),
        ...(input.category !== undefined ? { category: input.category } : {}),
      },
    });
    return this.toTemplateRow(updated);
  }

  /** Delete a template. 404s on a miss. */
  async deleteTemplate(id: string): Promise<void> {
    await this.requireTemplate(id);
    await this.prisma.client.messageTemplate.delete({ where: { id } });
  }

  // -------------------------------------------------------------------------
  // Promo codes
  // -------------------------------------------------------------------------

  /**
   * Every promo code, newest first — or, given a branch, the codes redeemable
   * there. {@link availableAtLocation}, NOT `atLocation`: a NULL
   * `PromoCode.locationId` means "honoured at every branch", so plain equality
   * would hide the gym-wide codes — nearly all of them — from every branch's view.
   */
  async listPromoCodes(query: ListPromoCodesQuery = {}): Promise<ListPromoCodesResponse> {
    const rows = await this.prisma.client.promoCode.findMany({
      where: { ...availableAtLocation(query.locationId) },
      orderBy: { createdAt: 'desc' },
      include: PROMO_BRANCH_INCLUDE,
    });
    return { data: rows.map((r) => this.toPromoRow(r)) };
  }

  /** Create a promo code. A duplicate code (case-insensitive) for the gym is a `409`. */
  async createPromoCode(input: CreatePromoCodeInput): Promise<PromoCodeRow> {
    await this.assertPromoCodeFree(input.code, null);
    try {
      const created = await this.prisma.client.promoCode.create({
        data: {
          gymId: this.tenant.gymId,
          code: input.code,
          description: input.description,
          discountType: input.discountType,
          discountValue: input.discountValue,
          minPurchase: input.minPurchase ?? null,
          usageLimit: input.usageLimit ?? null,
          appliesTo: input.appliesTo,
          startsAt: input.startsAt ? new Date(input.startsAt) : null,
          expiryDate: input.expiryDate ? new Date(input.expiryDate) : null,
          oncePerMember: input.oncePerMember,
          status: input.status,
          // The branch this code is EXCLUSIVE to. `null` — and an omitted key,
          // which means the same — leaves it redeemable at every branch. It is
          // deliberately NOT seeded from the console's active branch: doing so
          // would silently make every new code unusable at every other till.
          locationId: input.locationId ?? null,
        },
        include: PROMO_BRANCH_INCLUDE,
      });
      return this.toPromoRow(created);
    } catch (error) {
      throw this.mapPromoConflict(error);
    }
  }

  /** Edit a promo code. Only provided keys change. 404s on a miss; `409` on a code clash. */
  async updatePromoCode(id: string, input: UpdatePromoCodeInput): Promise<PromoCodeRow> {
    await this.requirePromo(id);
    if (input.code !== undefined) {
      await this.assertPromoCodeFree(input.code, id);
    }
    try {
      const updated = await this.prisma.client.promoCode.update({
        where: { id },
        data: {
          ...(input.code !== undefined ? { code: input.code } : {}),
          ...(input.description !== undefined ? { description: input.description } : {}),
          ...(input.discountType !== undefined ? { discountType: input.discountType } : {}),
          ...(input.discountValue !== undefined ? { discountValue: input.discountValue } : {}),
          ...(input.minPurchase !== undefined ? { minPurchase: input.minPurchase } : {}),
          ...(input.usageLimit !== undefined ? { usageLimit: input.usageLimit } : {}),
          ...(input.appliesTo !== undefined ? { appliesTo: input.appliesTo } : {}),
          ...(input.startsAt !== undefined
            ? { startsAt: input.startsAt ? new Date(input.startsAt) : null }
            : {}),
          ...(input.expiryDate !== undefined
            ? { expiryDate: input.expiryDate ? new Date(input.expiryDate) : null }
            : {}),
          ...(input.oncePerMember !== undefined ? { oncePerMember: input.oncePerMember } : {}),
          ...(input.status !== undefined ? { status: input.status } : {}),
          // An absent key leaves the code's branch alone; an explicit `null`
          // widens it back to every till.
          ...(input.locationId !== undefined ? { locationId: input.locationId } : {}),
        },
        include: PROMO_BRANCH_INCLUDE,
      });
      return this.toPromoRow(updated);
    } catch (error) {
      throw this.mapPromoConflict(error);
    }
  }

  /** Flip a promo code active/inactive. 404s on a miss. */
  async togglePromoCode(id: string, input: TogglePromoCodeInput): Promise<PromoCodeRow> {
    await this.requirePromo(id);
    const updated = await this.prisma.client.promoCode.update({
      where: { id },
      data: { status: input.status },
      include: PROMO_BRANCH_INCLUDE,
    });
    return this.toPromoRow(updated);
  }

  /** Delete a promo code. 404s on a miss. */
  async deletePromoCode(id: string): Promise<void> {
    await this.requirePromo(id);
    await this.prisma.client.promoCode.delete({ where: { id } });
  }

  /**
   * Check a code without consuming it — the read POS/checkout call before
   * applying a discount. Always `200`: `valid` says whether it applies, `reason`
   * why not, and (when an `amount` was given) `discountAmount` the MINOR-unit cut.
   */
  async validatePromoCode(input: ValidatePromoCodeInput): Promise<PromoValidationResult> {
    const promo = await this.findPromoByCode(input.code);
    if (!promo) {
      return { valid: false, reason: 'not_found' };
    }
    const reason = this.rejectionReason(promo, input.amount, {
      scope: input.scope,
      // WHERE the purchase is happening — the till's branch, not a filter. An
      // exclusive code checked from a branch it is not for, or from a caller that
      // sends no branch at all, is `wrong_location`.
      locationId: input.locationId,
      alreadyRedeemed: promo.oncePerMember
        ? await this.hasRedeemed(promo.id, input.memberId)
        : false,
    });
    if (reason) {
      return { valid: false, reason };
    }
    return {
      valid: true,
      promo: this.toPromoRow(promo),
      ...(input.amount !== undefined
        ? { discountAmount: computePromoDiscount(promo, input.amount) }
        : {}),
    };
  }

  /**
   * Consume one use of a code — the write POS/checkout call once a sale commits.
   * Enforces status / expiry / usage-limit / min-purchase and atomically bumps
   * `usedCount` only while it is still under the limit (so a race can't oversell
   * the last redemption). An invalid code is a `409` carrying the reason.
   */
  async redeemPromoCode(input: ValidatePromoCodeInput): Promise<PromoRedeemResult> {
    const promo = await this.findPromoByCode(input.code);
    if (!promo) {
      throw new ConflictException({
        message: 'Promo code cannot be redeemed',
        code: 'PROMO_CODE_INVALID',
        details: ['not_found' satisfies PromoRejectionReason],
      });
    }
    const reason = this.rejectionReason(promo, input.amount, {
      scope: input.scope,
      locationId: input.locationId,
      alreadyRedeemed: promo.oncePerMember
        ? await this.hasRedeemed(promo.id, input.memberId)
        : false,
    });
    if (reason) {
      throw new ConflictException({
        message: 'Promo code cannot be redeemed',
        code: 'PROMO_CODE_INVALID',
        details: [reason],
      });
    }

    const discountAmount = computePromoDiscount(promo, input.amount ?? 0);
    const gymId = this.tenant.gymId;

    // Atomic guard against the usage limit: only increment while still under it,
    // so two concurrent redemptions of the final use can't both succeed. The
    // ledger row is written in the same transaction as that increment, so the
    // running total and the record of who spent it can never disagree.
    const redeemed = await this.prisma.client.$transaction(async (tx) => {
      const result = await tx.promoCode.updateMany({
        where: {
          id: promo.id,
          ...(promo.usageLimit !== null ? { usedCount: { lt: promo.usageLimit } } : {}),
        },
        data: { usedCount: { increment: 1 } },
      });
      if (result.count === 0) {
        return false;
      }
      await tx.promoRedemption.create({
        data: {
          gymId,
          promoCodeId: promo.id,
          memberId: input.memberId ?? null,
          discountAmount,
        },
      });
      return true;
    });

    if (!redeemed) {
      throw new ConflictException({
        message: 'Promo code cannot be redeemed',
        code: 'PROMO_CODE_INVALID',
        details: ['usage_limit_reached' satisfies PromoRejectionReason],
      });
    }

    const updated = await this.requirePromo(promo.id);
    return { promo: this.toPromoRow(updated), discountAmount };
  }

  // -------------------------------------------------------------------------
  // Campaigns
  // -------------------------------------------------------------------------

  /** One filtered, paginated page of the gym's campaigns. */
  async listCampaigns(query: ListCampaignsQuery): Promise<ListCampaignsResponse> {
    const where: Prisma.CampaignWhereInput = {
      ...(query.channel ? { channel: query.channel } : {}),
      ...(query.status ? { status: query.status } : {}),
      ...(query.search ? { name: { contains: query.search, mode: 'insensitive' } } : {}),
    };

    const [rows, total] = await Promise.all([
      this.prisma.client.campaign.findMany({
        where,
        orderBy: { [query.sort]: query.dir },
        skip: (query.page - 1) * query.limit,
        take: query.limit,
        select: CAMPAIGN_SELECT,
      }),
      this.prisma.client.campaign.count({ where }),
    ]);

    return {
      data: rows.map((r) => this.toCampaignRow(r)),
      total,
      page: query.page,
      limit: query.limit,
    };
  }

  /** One campaign's detail. 404s on a miss. */
  async getCampaign(id: string): Promise<GetCampaignResponse> {
    const campaign = await this.requireCampaign(id);
    return this.toCampaignRow(campaign);
  }

  /** Create a campaign (draft). A named segment must exist in the gym. */
  async createCampaign(input: CreateCampaignInput): Promise<GetCampaignResponse> {
    if (input.audienceSegmentId) {
      await this.requireSegment(input.audienceSegmentId);
    }
    const created = await this.prisma.client.campaign.create({
      data: {
        gymId: this.tenant.gymId,
        name: input.name,
        channel: input.channel,
        audienceSegmentId: input.audienceSegmentId ?? null,
        inlineCriteria: toCriteriaJson(input.inlineCriteria),
        subject: input.subject ?? null,
        body: input.body,
        scheduleType: input.scheduleType,
        scheduledAt: input.scheduledAt ? new Date(input.scheduledAt) : null,
        status: 'draft',
        createdById: this.tenant.userId ?? null,
      },
      select: CAMPAIGN_SELECT,
    });
    return this.toCampaignRow(created);
  }

  /** Edit a campaign. Only provided keys change. A sent campaign is immutable (`409`). */
  async updateCampaign(id: string, input: UpdateCampaignInput): Promise<GetCampaignResponse> {
    const existing = await this.requireCampaign(id);
    if (existing.status === 'sent') {
      throw new ConflictException({
        message: 'A sent campaign cannot be edited',
        code: 'CAMPAIGN_ALREADY_SENT',
      });
    }
    if (input.audienceSegmentId) {
      await this.requireSegment(input.audienceSegmentId);
    }
    const updated = await this.prisma.client.campaign.update({
      where: { id },
      data: {
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.channel !== undefined ? { channel: input.channel } : {}),
        ...(input.audienceSegmentId !== undefined
          ? { audienceSegmentId: input.audienceSegmentId }
          : {}),
        ...(input.inlineCriteria !== undefined
          ? { inlineCriteria: toCriteriaJson(input.inlineCriteria) }
          : {}),
        ...(input.subject !== undefined ? { subject: input.subject } : {}),
        ...(input.body !== undefined ? { body: input.body } : {}),
        ...(input.scheduleType !== undefined ? { scheduleType: input.scheduleType } : {}),
        ...(input.scheduledAt !== undefined
          ? { scheduledAt: input.scheduledAt ? new Date(input.scheduledAt) : null }
          : {}),
      },
      select: CAMPAIGN_SELECT,
    });
    return this.toCampaignRow(updated);
  }

  /** Delete a campaign. 404s on a miss. */
  async deleteCampaign(id: string): Promise<void> {
    await this.requireCampaign(id);
    await this.prisma.client.campaign.delete({ where: { id } });
  }

  /** Send to the resolved audience and count provider-accepted messages only. */
  async sendCampaign(id: string): Promise<GetCampaignResponse> {
    const existing = await this.requireCampaign(id);
    if (existing.status === 'sent' || existing.status === 'active') {
      throw new ConflictException({
        message: 'Campaign has already been sent or is sending',
        code: 'CAMPAIGN_ALREADY_SENT',
      });
    }
    if (existing.channel !== 'email' && existing.channel !== 'sms') {
      throw new BadRequestException({
        message: 'This channel does not support campaign delivery yet',
        code: 'CAMPAIGN_CHANNEL_UNSUPPORTED',
      });
    }
    if (existing.channel === 'sms' && !(await this.sms.isEnabled(this.tenant.gymId))) {
      throw new ServiceUnavailableException({
        message: 'SMS delivery is not configured',
        code: 'SMS_NOT_CONFIGURED',
      });
    }
    if (existing.channel === 'email' && !this.mailer.isConfigured) {
      throw new ServiceUnavailableException({
        message: 'Email delivery is not configured',
        code: 'EMAIL_NOT_CONFIGURED',
      });
    }
    const where = await this.buildMemberWhere(await this.campaignCriteria(existing));
    const members = await this.prisma.client.gymMember.findMany({
      where: { AND: [where, { gymId: this.tenant.gymId, deletedAt: null }] },
      include: marketingMemberInclude(this.tenant.gymId),
    });
    if (!members.length) {
      throw new BadRequestException({
        message: 'No recipients match this campaign',
        code: 'CAMPAIGN_NO_RECIPIENTS',
      });
    }
    const gym = await this.prisma.client.gym.findUnique({
      where: { id: this.tenant.gymId },
      select: { name: true, settings: true },
    });
    const settings = gymSettingsStoredSchema.parse(gym?.settings ?? {});
    const gymName = gym?.name ?? 'FormaCore';
    const locale = resolveEmailLocale(settings.locale.language);
    // An atomic claim prevents two clicks from mailing the same campaign twice.
    // A process crash leaves it active for operator review, never auto-resending.
    const claim = await this.prisma.client.campaign.updateMany({
      where: { id, status: existing.status, updatedAt: existing.updatedAt },
      data: { status: 'active', audienceSize: members.length, sentCount: 0 },
    });
    if (!claim.count)
      throw new ConflictException({
        message: 'Campaign changed; refresh before sending',
        code: 'CAMPAIGN_ALREADY_SENT',
      });
    let sentCount = 0;
    let failedCount = 0;
    // SMS only: members with no usable mobile number are outside the audience,
    // not failed deliveries.
    let skippedCount = 0;
    for (const member of members) {
      try {
        const values = buildMemberMergeValues({
          member,
          gymName,
          language: settings.locale.language,
          business: {
            phone: settings.business.phone ?? '',
            email: settings.business.email ?? '',
            address: settings.business.address ?? '',
            website: settings.business.website ?? '',
          },
          pointsBalance: member.loyaltyLedger[0]?.balanceAfter ?? 0,
          today: new Date(),
        });
        const subject = interpolateMarketingMessage(existing.subject ?? existing.name, values);
        const body = interpolateMarketingMessage(existing.body, values);
        if (existing.channel === 'sms') {
          const result = await this.sms.send(this.tenant.gymId, {
            to: member.user.phone,
            content: body,
            kind: 'advertising',
            log: { userId: member.userId, kind: 'CAMPAIGN' },
          });
          if (result.status === 'sent') sentCount += 1;
          else if (result.status === 'skipped' && result.reason === 'invalid_phone')
            skippedCount += 1;
          // Includes the integration being switched off mid-send.
          else failedCount += 1;
          continue;
        }
        const result = await this.mailer.send({
          to: member.user.email,
          from: emailFrom(gymName),
          subject,
          text: body,
          html: renderBrandedEmail({
            locale,
            senderName: escapeHtml(gymName),
            heading: escapeHtml(subject),
            contentHtml: renderEmailParagraphs(body),
          }),
          log: { gymId: this.tenant.gymId, userId: member.userId, kind: 'CAMPAIGN' },
        });
        if (result.sent) sentCount += 1;
        else failedCount += 1;
      } catch (error) {
        if (existing.channel === 'sms') this.logger.error(`Campaign ${id} SMS delivery failed`);
        else
          this.logger.error(
            `Campaign ${id} email to ${member.user.email} failed: ${error instanceof Error ? error.message : String(error)}`,
          );
        // The transport logs recipient + provider reason; retain accurate totals.
        failedCount += 1;
      }
    }
    const updated = await this.prisma.client.campaign.update({
      where: { id },
      data: {
        // A partly delivered campaign cannot be blindly retried: that would
        // duplicate mail for recipients already accepted by the provider.
        status: sentCount > 0 ? 'sent' : existing.status,
        scheduleType: 'now',
        audienceSize: members.length - skippedCount,
        sentCount,
        sentAt: sentCount > 0 ? new Date() : null,
      },
      select: CAMPAIGN_SELECT,
    });
    if (existing.channel === 'sms' && !sentCount && !failedCount) {
      throw new BadRequestException({
        message: 'No recipients have a valid mobile number',
        code: 'CAMPAIGN_NO_RECIPIENTS',
      });
    }
    if (failedCount) {
      throw new ServiceUnavailableException({
        message: `Campaign delivery incomplete: ${sentCount} accepted, ${failedCount} failed`,
        code: existing.channel === 'sms' ? 'SMS_SEND_FAILED' : 'EMAIL_SEND_FAILED',
        sentCount,
        failedCount,
      });
    }
    return this.toCampaignRow(updated);
  }

  /**
   * Schedule a campaign for a future `scheduledAt`: snapshot its audience size and
   * mark it `scheduled`. An already-sent campaign is a `409`.
   */
  async scheduleCampaign(id: string, input: ScheduleCampaignInput): Promise<GetCampaignResponse> {
    const existing = await this.requireCampaign(id);
    if (existing.status === 'sent') {
      throw new ConflictException({
        message: 'A sent campaign cannot be rescheduled',
        code: 'CAMPAIGN_ALREADY_SENT',
      });
    }
    const audienceSize = await this.resolveCampaignAudienceSize(existing);
    const updated = await this.prisma.client.campaign.update({
      where: { id },
      data: {
        status: 'scheduled',
        scheduleType: 'scheduled',
        scheduledAt: new Date(input.scheduledAt),
        audienceSize,
      },
      select: CAMPAIGN_SELECT,
    });
    return this.toCampaignRow(updated);
  }

  /** Save a campaign's message as a reusable {@link MessageTemplateRow}. 404s on a miss. */
  async saveCampaignAsTemplate(
    id: string,
    input: SaveCampaignAsTemplateInput,
  ): Promise<MessageTemplateRow> {
    const campaign = await this.requireCampaign(id);
    const created = await this.prisma.client.messageTemplate.create({
      data: {
        gymId: this.tenant.gymId,
        name: input.name ?? campaign.name,
        channel: campaign.channel,
        subject: campaign.subject,
        body: campaign.body,
        category: input.category,
      },
    });
    return this.toTemplateRow(created);
  }

  // -------------------------------------------------------------------------
  // Audience resolution
  // -------------------------------------------------------------------------

  /** A campaign's audience count from its segment, inline criteria, or the whole roster. */
  private async resolveCampaignAudienceSize(campaign: CampaignRecord): Promise<number> {
    const criteria = await this.campaignCriteria(campaign);
    const where = await this.buildMemberWhere(criteria);
    return this.prisma.client.gymMember.count({ where });
  }

  /** The criteria a campaign targets — its saved segment's, its inline bag, or empty. */
  private async campaignCriteria(campaign: CampaignRecord): Promise<AudienceCriteria> {
    if (campaign.audienceSegmentId) {
      const segment = await this.prisma.client.audienceSegment.findFirst({
        where: { id: campaign.audienceSegmentId },
      });
      if (segment) return parseCriteria(segment.criteria);
    }
    if (campaign.inlineCriteria) return parseCriteria(campaign.inlineCriteria);
    return {};
  }

  /** Resolve criteria to a match count + a small sample of matching members. */
  private async resolveAudience(criteria: AudienceCriteria): Promise<AudiencePreviewResponse> {
    const where = await this.buildMemberWhere(criteria);
    const [count, members] = await Promise.all([
      this.prisma.client.gymMember.count({ where }),
      this.prisma.client.gymMember.findMany({
        where,
        orderBy: { joinedAt: 'desc' },
        take: AUDIENCE_PREVIEW_SAMPLE_SIZE,
        select: { id: true, user: { select: { name: true, email: true } } },
      }),
    ]);
    return { count, sample: members.map((m) => toMemberSample(m)) };
  }

  /**
   * Translate audience criteria into a `GymMember` `where`. The gym scope is added
   * by the tenant extension; this only narrows within the gym's `MEMBER` roster.
   * Count/sum thresholds (`minClassAttendance`, `minSpent`) that a relational
   * `where` can't express are resolved by a per-member aggregate and intersected
   * back in as an id filter.
   */
  private async buildMemberWhere(criteria: AudienceCriteria): Promise<Prisma.GymMemberWhereInput> {
    const where: Prisma.GymMemberWhereInput = { role: Role.MEMBER };

    if (criteria.status?.length) {
      where.status = { in: criteria.status };
    }
    if (criteria.membershipPlanIds?.length) {
      where.subscriptions = {
        some: {
          planId: { in: criteria.membershipPlanIds },
          status: { in: [SubscriptionStatus.ACTIVE, SubscriptionStatus.TRIAL] },
        },
      };
    }
    if (criteria.joinedAfter || criteria.joinedBefore) {
      where.joinedAt = {
        ...(criteria.joinedAfter ? { gte: new Date(criteria.joinedAfter) } : {}),
        ...(criteria.joinedBefore ? { lte: new Date(criteria.joinedBefore) } : {}),
      };
    }

    const now = Date.now();
    const and: Prisma.GymMemberWhereInput[] = [];
    if (criteria.visitedWithinDays !== undefined) {
      const since = new Date(now - criteria.visitedWithinDays * DAY_MS);
      and.push({ checkIns: { some: { checkedInAt: { gte: since } } } });
    }
    if (criteria.notVisitedForDays !== undefined) {
      const since = new Date(now - criteria.notVisitedForDays * DAY_MS);
      and.push({ checkIns: { none: { checkedInAt: { gte: since } } } });
    }
    if (and.length) where.AND = and;

    const idSets = await Promise.all([
      criteria.minClassAttendance !== undefined && criteria.minClassAttendance > 0
        ? this.membersWithAttendance(criteria.minClassAttendance)
        : null,
      criteria.minSpent !== undefined && criteria.minSpent > 0
        ? this.membersWithSpend(criteria.minSpent)
        : null,
    ]);
    const eligible = intersectIdSets(idSets.filter((s): s is string[] => s !== null));
    if (eligible !== null) {
      where.id = { in: eligible };
    }

    return where;
  }

  /** Member ids with at least `min` `ATTENDED` bookings (gym-scoped by the extension). */
  private async membersWithAttendance(min: number): Promise<string[]> {
    const groups = await this.prisma.client.booking.groupBy({
      by: ['memberId'],
      where: { status: BookingStatus.ATTENDED },
      _count: { id: true },
    });
    return groups.filter((g) => g._count.id >= min).map((g) => g.memberId);
  }

  /** Member ids whose `PAID` order total sums to at least `min` MINOR units. */
  private async membersWithSpend(min: number): Promise<string[]> {
    const groups = await this.prisma.client.order.groupBy({
      by: ['memberId'],
      where: { status: OrderStatus.PAID, memberId: { not: null } },
      _sum: { total: true },
    });
    return groups
      .filter((g) => (g._sum.total ?? 0) >= min)
      .map((g) => g.memberId)
      .filter((id): id is string => id !== null);
  }

  // -------------------------------------------------------------------------
  // Internals
  // -------------------------------------------------------------------------

  /** The segment, or a `404 SEGMENT_NOT_FOUND` for an unknown/cross-tenant id. */
  private async requireSegment(id: string) {
    const segment = await this.prisma.client.audienceSegment.findFirst({ where: { id } });
    if (!segment) {
      throw new NotFoundException({
        message: 'Audience segment not found',
        code: 'SEGMENT_NOT_FOUND',
      });
    }
    return segment;
  }

  /** The template, or a `404 TEMPLATE_NOT_FOUND`. */
  private async requireTemplate(id: string) {
    const template = await this.prisma.client.messageTemplate.findFirst({ where: { id } });
    if (!template) {
      throw new NotFoundException({
        message: 'Message template not found',
        code: 'TEMPLATE_NOT_FOUND',
      });
    }
    return template;
  }

  /** The promo code, or a `404 PROMO_CODE_NOT_FOUND`. */
  private async requirePromo(id: string) {
    const promo = await this.prisma.client.promoCode.findFirst({
      where: { id },
      include: PROMO_BRANCH_INCLUDE,
    });
    if (!promo) {
      throw new NotFoundException({
        message: 'Promo code not found',
        code: 'PROMO_CODE_NOT_FOUND',
      });
    }
    return promo;
  }

  /** The campaign, or a `404 CAMPAIGN_NOT_FOUND`. */
  private async requireCampaign(id: string): Promise<CampaignRecord> {
    const campaign = await this.prisma.client.campaign.findFirst({
      where: { id },
      select: CAMPAIGN_SELECT,
    });
    if (!campaign) {
      throw new NotFoundException({
        message: 'Campaign not found',
        code: 'CAMPAIGN_NOT_FOUND',
      });
    }
    return campaign;
  }

  /** Find a promo by code, matched case-insensitively within the gym. */
  private async findPromoByCode(code: string) {
    return this.prisma.client.promoCode.findFirst({
      where: { code: { equals: code.trim(), mode: 'insensitive' } },
      include: PROMO_BRANCH_INCLUDE,
    });
  }

  /**
   * Throw a `409` when a code (case-insensitive) already belongs to another promo
   * in the gym — the friendly guard before the DB unique constraint would fire.
   */
  private async assertPromoCodeFree(code: string, exceptId: string | null): Promise<void> {
    const clash = await this.findPromoByCode(code);
    if (clash && clash.id !== exceptId) {
      throw new ConflictException({
        message: 'A promo code with this code already exists',
        code: 'PROMO_CODE_TAKEN',
      });
    }
  }

  /** Map a promo unique-constraint race (`P2002`) to the friendly `409`. */
  private mapPromoConflict(error: unknown): unknown {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      return new ConflictException({
        message: 'A promo code with this code already exists',
        code: 'PROMO_CODE_TAKEN',
      });
    }
    return error;
  }

  /**
   * Why a code can't apply right now, or `null` when it can. Checked in order:
   * inactive → expired → usage limit reached → below the minimum purchase.
   */
  /**
   * Why a code cannot be used here, or `null` when it can. Delegates to the
   * shared rule in `@fit/types` so the console and the shop checkout can never
   * disagree about which codes are honoured.
   */
  private rejectionReason(
    promo: PromoRuleFacts,
    amount: number | undefined,
    context: { scope?: PromoScope; locationId?: string; alreadyRedeemed?: boolean } = {},
  ): PromoRejectionReason | null {
    return promoRejectionReason(promo, { ...context, amount });
  }

  /**
   * Whether this member has already spent this code. Answered from the redemption
   * ledger rather than `usedCount`, which counts everyone's uses together and so
   * cannot tell one customer's second attempt from another's first.
   *
   * A caller with no member — an anonymous walk-in at the till — is treated as
   * having redeemed it. That refuses a one-per-customer code to someone the gym
   * cannot identify, which is the safe direction to be wrong in: a code that can
   * be spent repeatedly by anonymous buyers is not one-per-customer at all.
   */
  private async hasRedeemed(promoId: string, memberId: string | undefined): Promise<boolean> {
    if (!memberId) {
      return true;
    }
    const existing = await this.prisma.client.promoRedemption.findFirst({
      where: { promoCodeId: promoId, memberId },
      select: { id: true },
    });
    return existing !== null;
  }

  private toSegmentRow(row: {
    id: string;
    name: string;
    criteria: Prisma.JsonValue;
    createdAt: Date;
    updatedAt: Date;
  }): AudienceSegmentRow {
    return {
      id: row.id,
      name: row.name,
      criteria: parseCriteria(row.criteria),
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  private toTemplateRow(row: {
    id: string;
    name: string;
    channel: MessageTemplateRow['channel'];
    subject: string | null;
    body: string;
    category: string;
    createdAt: Date;
    updatedAt: Date;
  }): MessageTemplateRow {
    return {
      id: row.id,
      name: row.name,
      channel: row.channel,
      subject: row.subject,
      body: row.body,
      category: row.category,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  private toPromoRow(row: {
    id: string;
    code: string;
    description: string;
    discountType: PromoCodeRow['discountType'];
    discountValue: number;
    minPurchase: number | null;
    usageLimit: number | null;
    usedCount: number;
    appliesTo: PromoCodeRow['appliesTo'];
    startsAt: Date | null;
    expiryDate: Date | null;
    oncePerMember: boolean;
    status: PromoCodeRow['status'];
    locationId: string | null;
    location?: { name: string } | null;
    createdAt: Date;
    updatedAt: Date;
  }): PromoCodeRow {
    return {
      id: row.id,
      code: row.code,
      description: row.description,
      discountType: row.discountType,
      discountValue: row.discountValue,
      minPurchase: row.minPurchase,
      usageLimit: row.usageLimit,
      usedCount: row.usedCount,
      appliesTo: row.appliesTo,
      startsAt: row.startsAt ? row.startsAt.toISOString() : null,
      expiryDate: row.expiryDate ? row.expiryDate.toISOString() : null,
      oncePerMember: row.oncePerMember,
      status: row.status,
      locationId: row.locationId,
      locationName: row.location?.name ?? null,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  private toCampaignRow(row: CampaignRecord): CampaignRow {
    return {
      id: row.id,
      name: row.name,
      channel: row.channel,
      audienceSegmentId: row.audienceSegmentId,
      inlineCriteria: row.inlineCriteria ? parseCriteria(row.inlineCriteria) : null,
      subject: row.subject,
      body: row.body,
      scheduleType: row.scheduleType,
      scheduledAt: row.scheduledAt ? row.scheduledAt.toISOString() : null,
      status: row.status,
      audienceSize: row.audienceSize,
      sentCount: row.sentCount,
      sentAt: row.sentAt ? row.sentAt.toISOString() : null,
      createdBy: toRef(row.createdBy),
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }
}

/** A person ref from a nullable joined row — name falls back to email. */
function toRef(
  row: { id: string; name: string | null; email: string } | null,
): MarketingRef | null {
  if (!row) return null;
  return { id: row.id, name: row.name ?? row.email };
}

/** A member sample from the preview select — name falls back to email. */
function toMemberSample(member: {
  id: string;
  user: { name: string | null; email: string };
}): AudienceMemberSample {
  return {
    id: member.id,
    name: member.user.name ?? contactEmail(member.user.email),
    email: contactEmail(member.user.email),
  };
}

/**
 * Coerce a stored `criteria` / `inlineCriteria` JSON to the wire shape, tolerating
 * a legacy/invalid bag by defaulting it empty so a bad row can't crash a read.
 * Writes always go through the zod-validated schema.
 */
function parseCriteria(value: Prisma.JsonValue): AudienceCriteria {
  const parsed = audienceCriteriaSchema.safeParse(value ?? {});
  return parsed.success ? parsed.data : {};
}

/** A campaign's inline criteria as JSON for a write, or `Prisma.DbNull` to clear it. */
function toCriteriaJson(
  criteria: AudienceCriteria | null | undefined,
): Prisma.InputJsonValue | typeof Prisma.DbNull {
  if (!criteria) return Prisma.DbNull;
  return criteria satisfies AudienceCriteria;
}

/** The MINOR-unit discount a promo applies to `amount`, never more than the amount. */

/**
 * Intersect the non-empty id lists, or `null` when there were none (no aggregate
 * threshold applied, so the base `where` stands unrestricted). An empty result is
 * a real `[]` — the thresholds matched nobody.
 */
function intersectIdSets(sets: string[][]): string[] | null {
  if (sets.length === 0) return null;
  return sets.reduce((acc, ids) => {
    const set = new Set(ids);
    return acc.filter((id) => set.has(id));
  });
}
