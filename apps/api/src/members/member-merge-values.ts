import type { GymLanguage, MergeValues } from '@fit/types';
import { money } from '../common/money';
import { ageAt } from '../automation/automation-facts.service';

/** Milliseconds in a day, for the days-until-expiry count. */
const DAY_MS = 24 * 60 * 60 * 1000;

/** The member columns a merge-field expansion reads. */
export interface MemberMergeSource {
  status: string;
  joinedAt: Date;
  dateOfBirth: Date | null;
  /** Optional so a caller with a narrower select still compiles; absent reads blank. */
  gender?: string | null;
  tags?: string[];
  location?: { name: string; address: string | null; phone: string | null } | null;
  /** Newest first, `take: 1` — the last check-in's instant. */
  checkIns?: { checkedInAt: Date }[];
  user: { name: string | null; email: string; phone: string | null };
  subscriptions: {
    currentPeriodEnd: Date | null;
    currentPeriodStart?: Date | null;
    frozenUntil?: Date | null;
    /** Optional: a caller that does not select them reads blank tokens. */
    frozenAt?: Date | null;
    canceledAt?: Date | null;
    status?: string;
    plan: { name: string; priceAmount: number; currency: string } | null;
  }[];
  /**
   * Prisma's relation count, shaped exactly as `_count: { select: { checkIns:
   * true } }` returns it — the same select `AutomationMergeService` carries, so
   * both resolvers count check-ins the one way.
   */
  _count: { checkIns: number };
}

/** `YYYY-MM-DD`, or an empty string for a null date. */
function isoDate(date: Date | null | undefined): string {
  return date ? date.toISOString().slice(0, 10) : '';
}

/**
 * Every merge value a marketing or automation message can expand, for one member.
 *
 * A free function rather than a service method so the catalogue's "every offered
 * field must be fillable" rule can be checked in a unit test without standing up
 * Nest and Prisma. That test is the whole reason this file exists.
 *
 * EVERY offered token gets a key, even when the underlying datum is missing — an
 * absent key falls through to `interpolateMergeFields`'s blanking pass, which is
 * indistinguishable from the bug this change fixes. A member with no subscription
 * gets `plan_name: ''`, deliberately, not `plan_name: undefined`.
 */
export function buildMemberMergeValues(input: {
  member: MemberMergeSource;
  gymName: string;
  business: { phone: string; email: string; address: string; website: string };
  /** The gym's interface language — what `{{payment_amount}}` is formatted in. */
  language: GymLanguage;
  /**
   * The member's live loyalty balance — the `balanceAfter` of the newest ledger
   * entry, or `0` for a member who has never earned any. Passed in rather than
   * queried here so this builder stays pure and its catalogue test can run
   * without Nest or Prisma; the caller (`MembersService.sendMemberEmail`) reads
   * it exactly as `AutomationMergeService.pointsBalance` does.
   */
  pointsBalance: number;
  today: Date;
}): MergeValues {
  const { member, gymName, business, language, pointsBalance, today } = input;

  const fullName = (member.user.name ?? '').trim();
  const [firstName, ...rest] = fullName.length > 0 ? fullName.split(/\s+/) : [''];
  const first = firstName ?? '';
  const last = rest.join(' ');
  const phone = member.user.phone ?? '';

  // One bought for a later day speaks for the member only when none has begun.
  const sub =
    member.subscriptions.find((s) => !s.currentPeriodStart || s.currentPeriodStart <= today) ??
    member.subscriptions[0];
  const planName = sub?.plan?.name ?? '';
  const expiry = sub?.currentPeriodEnd ?? null;
  const price = sub?.plan?.priceAmount;
  const currency = sub?.plan?.currency ?? '';

  // Floor, so "1 day left" holds for the whole of the day before expiry rather
  // than rounding up to 2 in the morning and down to 0 after lunch. Matches
  // `AutomationMergeService.mergeValues`, which counts the same days for the same
  // member — the two must not disagree by one.
  const paymentAmount = price === undefined ? '' : money(price, language, currency);

  // Days since the last check-in, or since joining for a member who never came.
  const lastSeen = member.checkIns?.[0]?.checkedInAt ?? member.joinedAt;
  const daysInactive = String(
    Math.max(0, Math.floor((today.getTime() - lastSeen.getTime()) / DAY_MS)),
  );

  const daysLeft = expiry
    ? String(Math.max(0, Math.floor((expiry.getTime() - today.getTime()) / DAY_MS)))
    : '';

  const values: MergeValues = {
    // -- Marketing vocabulary --
    first_name: first,
    last_name: last,
    full_name: fullName,
    email: member.user.email,
    phone,
    join_date: isoDate(member.joinedAt),
    birthday: isoDate(member.dateOfBirth),
    member_status: member.status,
    plan_name: planName,
    expiry_date: isoDate(expiry),
    days_until_expiry: daysLeft,
    // Through the shared `money()`, so the automation pipeline and this one quote
    // the same plan the same way — gym language, currency symbol, one answer.
    payment_amount: paymentAmount,
    // The renewal date IS the period end — the day the current term stops is the
    // day the next one is charged. Two tokens for one date because gyms word it
    // both ways ("expires on" / "renews on") and a template should not have to
    // pick the wrong noun.
    renewal_date: isoDate(expiry),
    business_name: gymName,
    business_phone: business.phone,
    business_email: business.email,
    business_address: business.address,
    business_website: business.website,
    // -- Automation aliases --
    //
    // The drawer's template picker lists automation rule bodies alongside
    // marketing templates, so a body sent from here can carry `{{member_*}}`
    // tokens. Every automation token is covered below — nothing an automation
    // rule body can quote reaches a member blank from this path.
    //
    // The two that need facts outside the member row — `member_checkin_count`
    // and `member_points_balance` — are handed to this builder by its caller
    // (`_count.checkIns` on the select, `pointsBalance` as an argument) rather
    // than queried here, so it stays pure and its catalogue test can run without
    // Nest or Prisma. They matter because both are *known* keys:
    // `interpolateMergeFields` blanks a known token with no value, so a missing
    // one is an empty string in a member's inbox, not visible braces anyone
    // would notice.
    //
    // Against `AutomationMergeService.mergeValues` the two are now token-for-
    // token equal on the automation vocabulary.
    member_first_name: first,
    member_last_name: last,
    member_full_name: fullName,
    member_email: member.user.email,
    member_phone: phone,
    member_join_date: isoDate(member.joinedAt),
    member_birthday: isoDate(member.dateOfBirth),
    member_plan_name: planName,
    member_expiry_date: isoDate(expiry),
    member_days_until_expiry: daysLeft,
    member_checkin_count: String(member._count.checkIns),
    member_points_balance: String(pointsBalance),
    payment_due_date: isoDate(expiry),
    member_gender: member.gender ?? '',
    member_age: String(ageAt(member.dateOfBirth, today) ?? ''),
    member_tags: (member.tags ?? []).join(', '),
    member_branch_name: member.location?.name ?? '',
    member_branch_address: member.location?.address ?? '',
    member_branch_phone: member.location?.phone ?? '',
    member_last_checkin_date: isoDate(member.checkIns?.[0]?.checkedInAt),
    member_plan_price: paymentAmount,
    member_subscription_status: sub?.status ?? '',
    member_period_start: isoDate(sub?.currentPeriodStart),
    member_frozen_until: isoDate(sub?.frozenUntil),
    // Context tokens: a one-off member email has no class, invoice, order or
    // session behind it. Known keys still get a value so nothing reads undefined.
    class_name: '',
    class_date: '',
    class_time: '',
    class_trainer_name: '',
    class_location: '',
    invoice_number: '',
    invoice_amount: '',
    invoice_date: '',
    order_total: '',
    order_items: '',
    session_name: '',
    session_date: '',
    session_time: '',
    session_trainer_name: '',
    // -- Automation vocabulary (current names) --
    //
    // The automation catalogue now offers short tokens; the `member_*` names
    // above are kept as aliases. Member and membership tokens are filled from
    // this member; the context-only ones (class, session, invoice, order, offer)
    // have nothing behind a one-off email and read blank.
    member_since: isoDate(member.joinedAt),
    branch_name: member.location?.name ?? '',
    last_checkin_date: isoDate(member.checkIns?.[0]?.checkedInAt),
    days_inactive: daysInactive,
    membership_plan: planName,
    days_remaining: daysLeft,
    plan_price: paymentAmount,
    freeze_end_date: isoDate(sub?.frozenUntil),
    freeze_start_date: isoDate(sub?.frozenAt),
    cancellation_date: isoDate(sub?.canceledAt),
    // Not stored anywhere yet.
    cancellation_reason: '',
    access_end_date: isoDate(expiry),
    trainer_name: '',
    location: '',
    waitlist_position: '',
    spots_filled: '',
    spots_total: '',
    missed_class_name: '',
    missed_class_date: '',
    session_type: '',
    cancelled_by: '',
    amount: '',
    payment_date: '',
    due_date: '',
    payment_method: '',
    failure_reason: '',
    refund_amount: '',
    refund_date: '',
    product_name: '',
    order_number: '',
    purchase_date: '',
    discount_percent: '',
    bonus_points: '',
    offer_code: '',
    offer_expiry: '',
    // A one-off member email goes to the member it is about.
    recipient_name: fullName,
    related_member_name: fullName,
  };

  return values;
}
