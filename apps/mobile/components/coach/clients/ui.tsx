import type { ReactNode } from 'react';
import { View } from 'react-native';
import { Text, spacing } from '@fit/ui-mobile';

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
