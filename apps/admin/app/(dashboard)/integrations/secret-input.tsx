'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import * as stylex from '@stylexjs/stylex';
import { RevealButton } from '@fit/ui-kit';
import { Input, type InputProps } from '@/components/ui';

const secretStyles = stylex.create({
  wrap: { position: 'relative' },
});

/** A secret-key input with the shared show/hide toggle — keys are long and easy to mistype. */
export function SecretInput(props: Omit<InputProps, 'type'>) {
  const tAuth = useTranslations('auth');
  const [revealed, setRevealed] = useState(false);
  return (
    <div {...stylex.props(secretStyles.wrap)}>
      <Input
        {...props}
        type={revealed ? 'text' : 'password'}
        style={{ paddingInlineEnd: '3rem' }}
      />
      <RevealButton
        revealed={revealed}
        onToggle={() => setRevealed((prev) => !prev)}
        labels={{ show: tAuth('showPassword'), hide: tAuth('hidePassword') }}
        disabled={props.disabled}
      />
    </div>
  );
}
