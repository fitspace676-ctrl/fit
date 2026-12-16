import { z } from 'zod';
import { adminEnrollSubscriptionSchema, changeSubscriptionStartSchema } from '@fit/types';
import { defineTools } from './shared';

/** Tenant-scoped endpoints in apps/api/src/subscriptions/admin-subscription-enrollment.controller.ts. */
export const adminSubscriptionEnrollmentTools = defineTools('plans', [
  {
    name: 'enroll_subscription',
    title: 'Enroll subscription',
    titleKa: 'წევრის გამოწერაზე ჩაწერა',
    description:
      'Put a member on a subscription plan without a POS payment record and return the subscription; planId from list_subscription_plans. To sell and take payment use record_pos_sale.',
    method: 'post',
    path: '/admin/subscriptions/enroll',
    destructive: false,
    body: adminEnrollSubscriptionSchema,
  },
  {
    name: 'change_subscription_start',
    title: 'Change subscription start date',
    titleKa: 'გამოწერის დაწყების თარიღის შეცვლა',
    description:
      "Move the start of a member's subscription that was bought for a later day, and return its new dates. Only one that has not started yet; pass the member's subscription id from get_member.",
    method: 'patch',
    path: '/admin/subscriptions/:id/start-date',
    destructive: false,
    body: changeSubscriptionStartSchema,
    params: { id: z.string().min(1) },
  },
]);
