'use client';

import { useTranslations } from 'next-intl';
import * as stylex from '@stylexjs/stylex';
import { HStack } from '@astryxdesign/core/HStack';
import { Stack } from '@astryxdesign/core/Stack';
import { Text } from '@astryxdesign/core/Text';
import { ProgressBar } from '@astryxdesign/core/ProgressBar';
import type { DashboardOverviewResponse } from '@fit/types';
import { Card, CountUp } from '@fit/ui-kit';
import { CardTitle } from '../card-title';

const pulse = stylex.keyframes({
  '0%': { opacity: 1 },
  '50%': { opacity: 0.35 },
  '100%': { opacity: 1 },
});

const styles = stylex.create({
  occupancyCard: {
    height: '100%',
  },
  livePill: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: '0.375rem',
    borderRadius: 'var(--radius-full)',
    backgroundColor: 'var(--color-accent-muted)',
    paddingInline: '0.5rem',
    paddingBlock: '0.125rem',
    fontSize: '0.625rem',
    fontWeight: 700,
    textTransform: 'uppercase',
    letterSpacing: '0.08em',
    color: 'var(--color-text-accent)',
  },
  liveDot: {
    display: 'inline-block',
    height: '0.375rem',
    width: '0.375rem',
    borderRadius: 'var(--radius-full)',
    backgroundColor: 'currentColor',
    animationName: pulse,
    animationDuration: '1.6s',
    animationIterationCount: 'infinite',
  },
  count: {
    fontFamily: 'var(--font-family-heading)',
    fontSize: '2.5rem',
    fontWeight: 800,
    lineHeight: 1,
    fontVariantNumeric: 'tabular-nums',
    color: 'var(--color-text-primary)',
  },
  inGymCopy: {
    minWidth: 0,
    flex: 1,
    margin: 0,
    fontSize: '0.875rem',
    color: 'var(--color-text-secondary)',
  },
  areaList: {
    listStyle: 'none',
    margin: 0,
    marginTop: '1.25rem',
    padding: 0,
    display: 'flex',
    flexDirection: 'column',
    gap: '0.75rem',
  },
  areaValue: {
    whiteSpace: 'nowrap',
  },
});

/* -------------------------------------------------------------------------- */
/*  In the gym now                                                             */
/* -------------------------------------------------------------------------- */

export function InGymNow({ data }: { data: DashboardOverviewResponse }) {
  const t = useTranslations('admin.dashboard');
  const { current, areas } = data.inGymNow;
  // No capacity exists to measure against, so a bar shows a branch's share of the
  // people inside. With one branch that share is always everyone: no list.
  const showAreas = areas.length > 1;

  return (
    <Card padding="card" xstyle={styles.occupancyCard}>
      <Stack gap={4} height="100%">
        <HStack justify="between" align="center">
          <CardTitle icon="users">{t('inGymNow.title')}</CardTitle>
          <span {...stylex.props(styles.livePill)}>
            <span {...stylex.props(styles.liveDot)} />
            {t('inGymNow.live')}
          </span>
        </HStack>

        <HStack gap={4} align="center">
          <span {...stylex.props(styles.count)}>
            <CountUp to={current} />
          </span>
          <p {...stylex.props(styles.inGymCopy)}>
            {current === 0 ? t('inGymNow.quiet') : t('inGymNow.caption', { count: current })}
          </p>
        </HStack>

        {showAreas && (
          <ul {...stylex.props(styles.areaList)}>
            {areas.map((area) => (
              <li key={area.name}>
                <Stack gap={1}>
                  <HStack justify="between" align="center">
                    <Text type="supporting" color="secondary" weight="medium">
                      {area.name}
                    </Text>
                    <Text
                      type="supporting"
                      color="secondary"
                      hasTabularNumbers
                      xstyle={styles.areaValue}
                    >
                      {area.occupancy}
                    </Text>
                  </HStack>
                  <ProgressBar
                    value={area.occupancy}
                    max={Math.max(current, 1)}
                    label={area.name}
                    isLabelHidden
                    variant="success"
                  />
                </Stack>
              </li>
            ))}
          </ul>
        )}
      </Stack>
    </Card>
  );
}
