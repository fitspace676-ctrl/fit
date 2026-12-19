import type { ReactNode } from 'react';
import { View } from 'react-native';
import { Button, Text, spacing } from '@fit/ui-mobile';
import { ApiError } from '../../../lib/http/api-error';
import { useI18n } from '../../../providers/I18nProvider';

export function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <View style={{ gap: spacing[3] }}>
      <Text variant="section" accessibilityRole="header">
        {title}
      </Text>
      {children}
    </View>
  );
}

export function QueryError({ error, retry }: { error: unknown; retry: () => void }) {
  const { t } = useI18n();
  const code = ApiError.is(error) ? error.code : '';
  const noBranch = code === 'BRANCH_SCOPE_UNASSIGNED';
  const forbidden = code === 'FORBIDDEN' || code === 'BRANCH_FORBIDDEN';
  return (
    <View style={{ gap: spacing[3] }} accessibilityLiveRegion="polite">
      <Text>
        {t(
          noBranch
            ? 'coach.common.noBranchTitle'
            : forbidden
              ? 'coach.common.noAccessTitle'
              : 'coach.common.loadError',
        )}
      </Text>
      {noBranch && <Text variant="bodyRegular">{t('coach.common.noBranchBody')}</Text>}
      {forbidden && <Text variant="bodyRegular">{t('coach.common.noAccessBody')}</Text>}
      <Button label={t('coach.common.retry')} onPress={retry} />
    </View>
  );
}

export function Loading() {
  const { t } = useI18n();
  return <Text accessibilityLiveRegion="polite">{t('coach.clients.loading')}</Text>;
}
