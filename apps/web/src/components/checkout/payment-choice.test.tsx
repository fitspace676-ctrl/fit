import { expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import type { OnlinePaymentsConfig } from '@fit/types';
import { OnlinePaymentsProvider, PaymentProviderChoice, useOnlinePayment } from './online-payments';

vi.mock('next-intl', () => ({ useTranslations: () => (key: string) => key }));

function Probe() {
  const online = useOnlinePayment();
  return (
    <p>
      {online.choice ?? 'none'} {online.secureNote}
    </p>
  );
}
function show(value: OnlinePaymentsConfig) {
  render(
    <OnlinePaymentsProvider value={value}>
      <PaymentProviderChoice />
      <Probe />
    </OnlinePaymentsProvider>,
  );
}

it('offers the banks only where there are two, and remembers the pick', () => {
  show({ enabled: true, provider: 'flitt', providers: ['flitt', 'bog'] });
  expect(screen.getByText('flitt secure')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('radio', { name: 'provider.bog' }));
  expect(screen.getByText('bog secureBog')).toBeInTheDocument();
});

it('asks nothing at a gym with one bank, and names that bank’s page', () => {
  show({ enabled: true, provider: 'bog', providers: ['bog'] });
  expect(screen.queryByRole('radiogroup')).toBeNull();
  expect(screen.getByText('none secureBog')).toBeInTheDocument();
});
