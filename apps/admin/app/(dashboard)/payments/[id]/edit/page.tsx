import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { Permission, roleHasPermission } from '@fit/types';
import { getServerSession } from '@/lib/session';
import { ApiError, fetchSubscriptionPlan } from '@/lib/api';
import { Icon } from '@/components/ui';
import { Badge } from '@fit/ui-kit';
import { SubscriptionPlanForm } from '../../subscription-plan-form';
import { PlanActions } from '../plan-actions';
import { fetchPlanClassTypeOptions } from '../../class-type-options';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('admin.billingPlans.meta');
  return {
    title: t('editPlanTitle'),
  };
}

// Reflects the staff session and writes live plan state — never cached.
export const dynamic = 'force-dynamic';

/**
 * Edit-a-subscription-plan page (T8.2). Like {@link NewSubscriptionPlanPage} it
 * gates on the `BillingManage` capability before rendering, and reuses the shared
 * {@link SubscriptionPlanForm} prefilled from `GET /admin/subscriptions/:id`. A
 * `404` from the API — unknown or cross-tenant id — becomes Next's `notFound()`.
 */
export default async function EditSubscriptionPlanPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const t = await getTranslations('admin.billingPlans');

  const session = await getServerSession();
  if (!session || !roleHasPermission(session.role, Permission.BillingManage)) {
    redirect('/403');
  }

  // Loaded before the plan so a class-catalogue hiccup can't mask a 404 on the plan
  // itself; it swallows its own errors and degrades to an empty picker.
  const classTypes = await fetchPlanClassTypeOptions();

  let plan;
  try {
    plan = await fetchSubscriptionPlan(id);
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) {
      notFound();
    }
    const message =
      error instanceof ApiError
        ? t('errors.loadPlanFailed', { status: error.status, message: error.message })
        : t('apiUnreachable');
    return (
      <div className="flex flex-col gap-4">
        <Link
          href="/payments"
          className="inline-flex items-center gap-1 text-sm font-medium text-brand-600 hover:text-brand-700 dark:text-brand-300 dark:hover:text-brand-200"
        >
          <Icon name="arrowLeft" className="h-4 w-4" /> {t('detail.back')}
        </Link>
        <p
          role="alert"
          className="rounded-card border border-danger-500/30 bg-danger-500/10 px-3 py-2 text-sm text-danger-700 dark:text-danger-300"
        >
          {message}
        </p>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-6">
      <Link
        href="/payments"
        className="inline-flex items-center gap-1 text-sm font-medium text-brand-600 hover:text-brand-700 dark:text-brand-300 dark:hover:text-brand-200"
      >
        <Icon name="arrowLeft" className="h-4 w-4" /> {t('detail.back')}
      </Link>

      {/* The plan card's "Edit" lands here directly, so this page also carries what
          the old detail page offered: the status, and deactivate / reactivate. */}
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex flex-col gap-1">
          <div className="flex flex-wrap items-center gap-3">
            <h1 className="font-display text-2xl font-extrabold tracking-tight text-ink-900 dark:text-white sm:text-3xl">
              {t('editPage.title')}
            </h1>
            <Badge
              tone={plan.status === 'ACTIVE' ? 'positive' : 'neutral'}
              label={t(`status.${plan.status === 'ACTIVE' ? 'ACTIVE' : 'INACTIVE'}`)}
            />
          </div>
          <p className="text-sm text-ink-500 dark:text-ink-400">
            {t('editPage.subtitle', { name: plan.name })}
          </p>
        </div>
        <PlanActions planId={id} status={plan.status} showEdit={false} />
      </header>

      <SubscriptionPlanForm
        mode="edit"
        planId={id}
        classTypes={classTypes}
        initial={{
          name: plan.name,
          description: plan.description,
          priceAmount: plan.priceAmount,
          currency: plan.currency,
          interval: plan.interval,
          intervalCount: plan.intervalCount,
          oneTime: plan.oneTime,
          features: plan.features,
          popular: plan.popular,
          visibleMobile: plan.visibleMobile,
          visibleMember: plan.visibleMember,
          visiblePos: plan.visiblePos,
          freezeDaysPerPeriod: plan.freezeDaysPerPeriod,
          includedCredits: plan.includedCredits,
          trialDays: plan.trialDays,
          locationId: plan.locationId,
        }}
      />
    </div>
  );
}
