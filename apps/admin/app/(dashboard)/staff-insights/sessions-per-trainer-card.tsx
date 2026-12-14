'use client';

// Who delivered what.
//
// The bars rank by total sessions, but a session count alone flattens two very
// different weeks: twelve half-hour PT slots and twelve ninety-minute classes are
// not the same job. So each row repeats underneath with its class/PT split and the
// hours behind it.
//
// Capped at eight rows, and the caption says so rather than letting a ninth
// trainer vanish silently.

import * as stylex from '@stylexjs/stylex';
import { DashboardCard } from '../work-area';
import { BarRows, Dot } from '../charts';
import { useTranslations } from 'next-intl';
import { TOP_TRAINERS } from '@fit/types';
import type { TrainerDelivery } from '@fit/types';
import { EmptyState } from '../overview/format';
import { CardHead } from '../card-title';

const styles = stylex.create({
  legend: {
    display: 'flex',
    gap: '1rem',
    marginTop: '1rem',
    fontSize: '0.75rem',
    color: 'var(--color-text-secondary)',
  },
  legendItem: { display: 'flex', alignItems: 'center', gap: '0.375rem' },
});

export function SessionsPerTrainerCard({ trainers }: { trainers: TrainerDelivery[] }) {
  const t = useTranslations('admin.dashboard.staff');
  // Every bar against the busiest trainer, split into the two kinds of session.
  const best = Math.max(1, ...trainers.map((trainer) => trainer.sessions));

  return (
    <DashboardCard>
      <CardHead
        icon="users"
        art="c-medal"
        title={t('perTrainer.title')}
        caption={t('perTrainer.caption', { count: TOP_TRAINERS })}
      />

      {trainers.length === 0 ? (
        <EmptyState>{t('perTrainer.empty')}</EmptyState>
      ) : (
        <>
          <div {...stylex.props(styles.legend)}>
            <span {...stylex.props(styles.legendItem)}>
              <Dot tone="a" />
              {t('sessions.classes')}
            </span>
            <span {...stylex.props(styles.legendItem)}>
              <Dot tone="b" />
              {t('sessions.pt')}
            </span>
          </div>
          <BarRows
            rows={trainers.map((trainer) => ({
              name: trainer.name,
              value: trainer.sessions,
              meta: t('perTrainer.row', {
                classes: trainer.classes,
                pt: trainer.pt,
                hours: trainer.hours,
              }),
              parts: [
                { pct: (trainer.classes / best) * 100, tone: 'a' },
                { pct: (trainer.pt / best) * 100, tone: 'b' },
              ],
            }))}
          />
        </>
      )}
    </DashboardCard>
  );
}
