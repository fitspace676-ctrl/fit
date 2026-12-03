'use client';

// @fit/admin — billing-plans board (formacore `billing-plans` artboard, T5.1).
//
// The Billing → Plans screen: the gym's recurring membership plans laid out as
// cards, split into Active / Archived, above a KPI strip (active plans, live
// subscribers, MRR, average revenue per member). Each card shows the price + a
// per-interval suffix, the freeze allowance, the perk (feature) list, and the
// plan's live subscriber count + its monthly-recurring contribution. Staff who
// hold `BillingManage` can archive/restore a plan inline with the footer switch
// and jump to its editor; a read-only (`BillingRead`) role gets the same board
// without those affordances.
//
// The plan catalogue is server-rendered (props); this component owns only the
// Active/Archived view toggle and the archive mutation. Toggling calls the
// `setSubscriptionPlanActiveAction` server action and `router.refresh()`es to pull
// the authoritative catalogue back — mirroring how the locations board mutates —
// so the cards, segment counts and KPIs all re-derive from one source of truth.

import { useMemo, useState, useTransition } from 'react';
import { ButtonLink } from '@/components/ui/button-link';
import * as stylex from '@stylexjs/stylex';
import { DEFAULT_CURRENCY, PLAN_CHANNELS, planMonthlyEquivalent } from '@fit/types';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import type { AdminSubscriptionPlanRow } from '@fit/types';
import { Badge, Card, Switch, type BadgeTone } from '@fit/ui-kit';
import { Icon, useToast, type IconName } from '@/components/ui';
import { setSubscriptionPlanActiveAction } from './actions';
import { asPeriodT, formatPrice, periodSuffix } from './format';
import { NewPlanDrawer } from './new-plan-drawer';
import type { PlanClassTypeOption } from './subscription-plan-form';
import { createNumberFormat } from '@fit/i18n';

type Segment = 'active' | 'archived';

/** An archived plan reads as receded — the one rule this file needs in StyleX. */
const cardStyles = stylex.create({
  archived: { opacity: 0.75 },
  // The plan the gym marked popular carries a brand hairline, so the one it is
  // steering members toward stands out in the grid without a louder fill.
  popular: { boxShadow: 'inset 0 0 0 1.5px var(--chart-series-1)' },
});

const TONE_DOT: Record<BadgeTone, string> = {
  neutral: 'bg-ink-400',
  positive: 'bg-brand-500',
  pending: 'bg-ink-500',
  danger: 'bg-danger-500',
  accent: 'bg-brand-500',
};

/**
 * The KPI tiles' icon colour.
 *
 * One class, not four. This was a colour per tile — brand, accent, success and
 * `iris`, the last surviving trace of the retired Aurora indigo — which encoded
 * nothing: the four numbers are not four kinds of thing, and the icons already
 * differ by glyph. The direction gives every icon the same ink and spends the
 * accent on state.
 */
/** The dashboard's glyph tile: brand ink on its own tint (see `--brand-*` in globals.css). */
const KPI_ICON_CLASS = 'bg-[var(--brand-tint)] text-[var(--brand-ink)]';

/** The monthly-normalised price of a plan in the currency's minor units. */
function monthlyMinor(plan: AdminSubscriptionPlanRow): number {
  return planMonthlyEquivalent(plan.priceAmount, plan.interval, plan.intervalCount);
}

/** A plan's monthly-recurring contribution: its normalised price × live subscribers. */
function planMonthlyRevenue(plan: AdminSubscriptionPlanRow): number {
  return monthlyMinor(plan) * plan.subscriberCount;
}

/**
 * The tone for a plan card.
 *
 * Plan cards no longer cycle a rainbow. This was five hues dealt out by card
 * INDEX (`['iris', 'accent', 'brand', 'success', 'warning']`) with a matching dot
 * and a soft glow — decoration that looked like information: the colour encoded a
 * plan's position in the list, so it changed when a plan was added and told a
 * reader nothing either way.
 *
 * The direction spends its one chromatic voice on state, so the accent marks the
 * ACTIVE plan and every other card is ink.
 */
function toneFor(isActive: boolean): BadgeTone {
  return isActive ? 'accent' : 'neutral';
}

/**
 * The billing-plans board. `plans` is the gym's full catalogue (active + archived);
 * `canWrite` gates the archive switch and the new/edit links behind `BillingManage`.
 */
export function BillingPlansView({
  plans,
  classTypes,
  canWrite,
}: {
  plans: AdminSubscriptionPlanRow[];
  classTypes: PlanClassTypeOption[];
  canWrite: boolean;
}) {
  const t = useTranslations('admin.billingPlans');
  const locale = useLocale();
  const router = useRouter();
  const { toast } = useToast();
  const [view, setView] = useState<Segment>('active');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  const activePlans = useMemo(() => plans.filter((p) => p.status === 'ACTIVE'), [plans]);
  const archivedPlans = useMemo(() => plans.filter((p) => p.status !== 'ACTIVE'), [plans]);
  const shown = view === 'active' ? activePlans : archivedPlans;

  // KPIs describe the whole catalogue, not the current segment. MRR + subscribers
  // count every live subscriber, even on an archived plan (deactivating a plan
  // never cancels its live subscriptions).
  const currency = plans[0]?.currency ?? DEFAULT_CURRENCY;
  const totalSubscribers = plans.reduce((sum, p) => sum + p.subscriberCount, 0);
  const totalMrrMinor = plans.reduce((sum, p) => sum + planMonthlyRevenue(p), 0);
  const avgPerMemberMinor = totalSubscribers > 0 ? Math.round(totalMrrMinor / totalSubscribers) : 0;

  const kpis: ReadonlyArray<{
    key: 'activePlans' | 'subscribers' | 'mrr' | 'avgPerMember';
    icon: IconName;
    value: string;
  }> = [
    {
      key: 'activePlans',
      icon: 'ticket',
      value: createNumberFormat(locale).format(activePlans.length),
    },
    {
      key: 'subscribers',
      icon: 'users',
      value: createNumberFormat(locale).format(totalSubscribers),
    },
    { key: 'mrr', icon: 'card', value: formatPrice(Math.round(totalMrrMinor), currency, locale) },
    {
      key: 'avgPerMember',
      icon: 'chart',
      value: formatPrice(avgPerMemberMinor, currency, locale),
    },
  ];

  function toggleActive(plan: AdminSubscriptionPlanRow): void {
    const nextActive = plan.status !== 'ACTIVE';
    setBusyId(plan.id);
    startTransition(async () => {
      const result = await setSubscriptionPlanActiveAction(plan.id, nextActive);
      setBusyId(null);
      if (result.ok) {
        toast(
          nextActive
            ? t('toastRestored', { name: plan.name })
            : t('toastArchived', { name: plan.name }),
          { tone: nextActive ? 'success' : 'ink', icon: nextActive ? 'check' : 'x' },
        );
        router.refresh();
      } else {
        toast(result.error || t('toastError'), { tone: 'danger', icon: 'info' });
      }
    });
  }

  return (
    <div className="flex flex-col gap-5">
      {/* KPI strip. */}
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        {kpis.map((kpi) => (
          <Card key={kpi.key}>
            <span className={`grid h-8 w-8 place-items-center rounded-[10px] ${KPI_ICON_CLASS}`}>
              <Icon name={kpi.icon} className="h-4 w-4" />
            </span>
            <div className="mt-3 font-display text-2xl font-extrabold tabular-nums tracking-tight text-ink-900 dark:text-white">
              {kpi.value}
            </div>
            <div className="mt-1 text-[11px] font-semibold uppercase tracking-[0.12em] text-ink-500 dark:text-ink-400">
              {t(`kpi.${kpi.key}`)}
            </div>
          </Card>
        ))}
      </div>

      {/* Segment + count, and the New plan action. */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex rounded-btn p-1 ring-1 ring-inset ring-ink-200 dark:bg-white/[0.06] dark:ring-white/10">
          {(['active', 'archived'] as const).map((segment) => (
            <button
              key={segment}
              type="button"
              onClick={() => setView(segment)}
              className={[
                'inline-flex h-9 items-center gap-1.5 rounded-[7px] px-3.5 text-sm font-semibold transition',
                view === segment
                  ? 'bg-white text-ink-900 shadow-sm dark:text-ink-900'
                  : 'text-ink-500 hover:text-ink-900 dark:text-ink-400 dark:hover:text-white',
              ].join(' ')}
            >
              {t(`segment.${segment}`)}
              <span className="font-mono text-[11px] tabular-nums text-ink-400">
                {createNumberFormat(locale).format(
                  segment === 'active' ? activePlans.length : archivedPlans.length,
                )}
              </span>
            </button>
          ))}
        </div>
        <div className="flex items-center gap-3">
          <span className="font-mono text-xs text-ink-500 dark:text-ink-400">
            {t('planCount', { count: shown.length })}
          </span>
          {canWrite ? <NewPlanDrawer classTypes={classTypes} /> : null}
        </div>
      </div>

      {/* Plan cards, or the segment's empty state. */}
      {shown.length === 0 ? (
        <Card>
          <Icon name="ticket" className="mx-auto h-9 w-9 text-ink-300 dark:text-ink-600" sw={1.8} />
          <p className="mt-3 font-display text-lg font-bold text-ink-900 dark:text-white">
            {view === 'active' ? t('emptyActiveTitle') : t('emptyArchivedTitle')}
          </p>
          <p className="mt-1 text-sm text-ink-500 dark:text-ink-400">
            {view === 'active' ? t('emptyActiveBody') : t('emptyArchivedBody')}
          </p>
        </Card>
      ) : (
        <div
          className={`grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3 ${
            isPending ? 'opacity-70 transition-opacity' : ''
          }`}
        >
          {shown.map((plan) => (
            <PlanCard
              key={plan.id}
              plan={plan}
              canWrite={canWrite}
              busy={busyId === plan.id}
              onToggle={() => toggleActive(plan)}
              t={t}
              locale={locale}
            />
          ))}
        </div>
      )}
    </div>
  );
}

/** One membership plan rendered as a formacore billing card. */
function PlanCard({
  plan,
  canWrite,
  busy,
  onToggle,
  t,
  locale,
}: {
  plan: AdminSubscriptionPlanRow;
  canWrite: boolean;
  busy: boolean;
  onToggle: () => void;
  t: ReturnType<typeof useTranslations>;
  locale: string;
}) {
  const isActive = plan.status === 'ACTIVE';
  const tone = toneFor(isActive);
  const features = plan.features;
  const nf = createNumberFormat(locale);
  const tPeriod = asPeriodT(useTranslations('common.planPeriod'));
  const hiddenChannels = PLAN_CHANNELS.filter(
    (channel) =>
      !(channel === 'mobile'
        ? plan.visibleMobile
        : channel === 'member'
          ? plan.visibleMember
          : plan.visiblePos),
  );

  return (
    <Card
      padding="lg"
      xstyle={[!isActive && cardStyles.archived, plan.popular && isActive && cardStyles.popular]}
    >
      {/* header */}
      <div className="flex items-start justify-between gap-3">
        {/* The name owns the row's free width; the dot stays on its first line. */}
        <div className="flex min-w-0 flex-1 flex-col gap-1.5">
          <div className="flex min-w-0 items-start gap-2">
            <span className={`mt-[0.55rem] h-2.5 w-2.5 shrink-0 rounded-sm ${TONE_DOT[tone]}`} />
            <h3 className="min-w-0 break-words font-display text-lg font-bold leading-snug tracking-tight text-ink-900 dark:text-white">
              {plan.name}
            </h3>
          </div>
          {plan.popular ? (
            <div className="pl-[1.125rem]">
              <Badge
                tone="neutral"
                icon={<Icon name="star" className="h-3 w-3" />}
                label={t('popular')}
              />
            </div>
          ) : null}
        </div>
        {/* Straight to the editor: the read-only detail page in between was an
            extra click that only offered this same button again. */}
        {canWrite ? (
          <ButtonLink
            href={`/payments/${plan.id}/edit`}
            variant="secondary"
            size="inline"
            icon={<Icon name="pencil" className="h-3.5 w-3.5" />}
            label={t('edit')}
          />
        ) : null}
      </div>

      {/* price */}
      <div className="mt-4 flex items-end gap-1.5">
        <span className="font-display text-[2rem] font-black leading-none tabular-nums tracking-tight text-ink-900 dark:text-white">
          {formatPrice(plan.priceAmount, plan.currency, locale)}
        </span>
        <span className="mb-0.5 text-sm font-semibold text-ink-500 dark:text-ink-400">
          {periodSuffix(plan, tPeriod)}
        </span>
      </div>

      {/* trial + credits + freeze allowance */}
      {plan.trialDays > 0 || plan.includedCredits > 0 || plan.freezeDaysPerPeriod > 0 ? (
        <div className="mt-3.5 flex flex-wrap gap-1.5">
          {plan.trialDays > 0 ? (
            <span className="inline-flex h-6 items-center gap-1 rounded-pill bg-brand-500/10 px-2 text-[11px] font-semibold text-brand-700 ring-1 ring-inset ring-brand-500/20 dark:text-brand-300">
              <Icon name="spark" className="h-3 w-3" sw={2} />
              {t('trial', { days: nf.format(plan.trialDays) })}
            </span>
          ) : null}
          {plan.includedCredits > 0 ? (
            <span className="inline-flex h-6 items-center gap-1 rounded-pill px-2 text-[11px] font-semibold text-ink-600 ring-1 ring-inset ring-ink-200 dark:text-ink-300 dark:ring-white/10">
              <Icon name="ticket" className="h-3 w-3" sw={2} />
              {t('credits', { count: nf.format(plan.includedCredits) })}
            </span>
          ) : null}
          {plan.freezeDaysPerPeriod > 0 ? (
            <span className="inline-flex h-6 items-center gap-1 rounded-pill px-2 text-[11px] font-semibold text-ink-600 ring-1 ring-inset ring-ink-200 dark:text-ink-300 dark:ring-white/10">
              <Icon name="clock" className="h-3 w-3" sw={2} />
              {t('freeze', { days: nf.format(plan.freezeDaysPerPeriod) })}
            </span>
          ) : null}
        </div>
      ) : null}

      {/* Channels the plan is hidden from; nothing to say when it is listed everywhere. */}
      {hiddenChannels.length > 0 ? (
        <p className="mt-3 inline-flex items-center gap-1.5 text-xs font-semibold text-ink-500 dark:text-ink-400">
          <Icon name="eyeOff" className="h-3.5 w-3.5" />
          {t('hiddenIn', {
            channels: hiddenChannels.map((c) => t(`form.channel.${c}`)).join(', '),
          })}
        </p>
      ) : null}

      {/* perks */}
      <div className="mt-3.5 flex-1 space-y-1.5">
        {features.length === 0 ? (
          <p className="text-sm text-ink-400 dark:text-ink-500">{t('perksNone')}</p>
        ) : (
          features.slice(0, 4).map((feature) => (
            <div
              key={feature}
              className="flex items-center gap-2 text-sm text-ink-600 dark:text-ink-300"
            >
              <Icon
                name="check"
                className="h-4 w-4 shrink-0 text-success-600 dark:text-success-300"
                sw={2.6}
              />
              {feature}
            </div>
          ))
        )}
      </div>

      {/* footer — subscribers, monthly contribution, live toggle */}
      <div className="mt-5 flex items-center gap-2.5 rounded-[12px] bg-ink-50 py-3 pl-3.5 pr-3 ring-1 ring-inset ring-ink-200/70 dark:bg-white/[0.04] dark:ring-white/[0.06]">
        <div>
          <div className="font-display text-base font-extrabold tabular-nums text-ink-900 dark:text-white">
            {nf.format(plan.subscriberCount)}
          </div>
          <div className="text-[10px] font-semibold uppercase tracking-[0.1em] text-ink-500 dark:text-ink-400">
            {t('subscribersLabel')}
          </div>
        </div>
        <div className="border-l border-ink-200 pl-2.5 dark:border-white/[0.08]">
          <div className="font-display text-base font-extrabold tabular-nums text-ink-900 dark:text-white">
            {formatPrice(Math.round(planMonthlyRevenue(plan)), plan.currency, locale)}
          </div>
          <div className="text-[10px] font-semibold uppercase tracking-[0.1em] text-ink-500 dark:text-ink-400">
            {t('monthlyLabel')}
          </div>
        </div>
        <div className="ml-auto flex shrink-0 items-center gap-1.5">
          <span
            className={`text-xs font-semibold ${
              isActive ? 'text-success-700 dark:text-success-300' : 'text-ink-400 dark:text-ink-500'
            }`}
          >
            {isActive ? t('live') : t('off')}
          </span>
          {canWrite ? (
            <Switch
              checked={isActive}
              onChange={busy ? () => undefined : onToggle}
              label={isActive ? t('off') : t('live')}
              // The live/off caption already sits beside the track.
              hideLabel
            />
          ) : null}
        </div>
      </div>
    </Card>
  );
}
