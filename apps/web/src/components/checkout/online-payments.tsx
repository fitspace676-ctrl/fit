'use client';

import * as stylex from '@stylexjs/stylex';
import { redirectToHostedPayment } from '@/lib/online-payment';
import { createContext, useContext, useMemo, useState, type ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import {
  isHostedPaymentProvider,
  type HostedPaymentProvider,
  type OnlinePaymentsConfig,
  type PaymentAction,
} from '@fit/types';
import { SegmentedControl } from '@/src/components/ui/kit';

interface PaymentCapability extends OnlinePaymentsConfig {
  /** The provider the member picked; only ever set where there is a choice. */
  choice?: HostedPaymentProvider;
  choose: (provider: HostedPaymentProvider) => void;
}

const Capability = createContext<PaymentCapability>({
  enabled: false,
  provider: null,
  choose: () => undefined,
});

const styles = stylex.create({
  choice: { display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: '0.5rem' },
  label: {
    margin: 0,
    fontSize: '0.8125rem',
    fontWeight: 600,
    color: 'var(--color-text-secondary)',
  },
});

/**
 * A real client component, not `Capability.Provider` re-exported: a server
 * layout cannot render a context object handed across the client boundary. The
 * member's choice of provider lives here, so it holds from one screen to the next.
 */
export function OnlinePaymentsProvider({
  value,
  children,
}: {
  value: OnlinePaymentsConfig;
  children: ReactNode;
}) {
  const [picked, choose] = useState<HostedPaymentProvider>();
  const capability = useMemo<PaymentCapability>(() => {
    const providers = value.providers ?? [];
    if (providers.length < 2) return { ...value, choose };
    const choice = picked && providers.includes(picked) ? picked : providers[0];
    return { ...value, provider: choice ?? value.provider, choice, choose };
  }, [value, picked]);
  return <Capability.Provider value={capability}>{children}</Capability.Provider>;
}

export function paymentErrorKey(code?: string) {
  if (code === 'ONLINE_PAYMENTS_UNAVAILABLE') return 'unavailable';
  if (code === 'PAYMENT_PROVIDER_UNAVAILABLE') return 'providerUnavailable';
  if (code === 'PAYMENT_IN_PROGRESS') return 'inProgress';
  return 'error';
}

export function useOnlinePayment() {
  const capability = useContext(Capability);
  const t = useTranslations('checkout.online');
  const [redirecting, setRedirecting] = useState(false);
  function redirect(payment?: PaymentAction): boolean {
    return redirectToHostedPayment(payment, () => setRedirecting(true));
  }
  /** Whose secure page the card is entered on. */
  const secureNote = capability.provider === 'bog' ? t('secureBog') : t('secure');
  return { ...capability, t, redirecting, redirect, secureNote };
}

/** Which bank to pay through — shown only where the gym takes payment by more than one. */
export function PaymentProviderChoice({ disabled = false }: { disabled?: boolean }) {
  const { providers, choice, choose } = useContext(Capability);
  const t = useTranslations('checkout.online');
  if (!choice || !providers) return null;
  return (
    <div {...stylex.props(styles.choice)}>
      <p {...stylex.props(styles.label)}>{t('payThrough')}</p>
      <SegmentedControl
        label={t('payThrough')}
        value={choice}
        onChange={(next) => {
          if (!disabled && isHostedPaymentProvider(next)) choose(next);
        }}
        options={providers.map((provider) => ({
          value: provider,
          label: t(`provider.${provider}`),
        }))}
      />
    </div>
  );
}
