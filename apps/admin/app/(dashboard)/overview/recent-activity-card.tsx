'use client';

import { useTranslations } from 'next-intl';
import type { DashboardOverviewResponse } from '@fit/types';
import { DashboardCard } from '../work-area';
import { CardHead } from '../card-title';
import { RecentMembersBody } from './recent-cards';

export function RecentActivityCard({ data }: { data: DashboardOverviewResponse }) {
  const t = useTranslations('admin.dashboard');
  return (
    <DashboardCard>
      <CardHead icon="users" title={t('recentMembers.title')} art="c-wristband" />
      <RecentMembersBody data={data} />
    </DashboardCard>
  );
}
