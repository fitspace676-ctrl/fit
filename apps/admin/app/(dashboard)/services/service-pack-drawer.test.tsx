import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { en } from '@fit/i18n';
import type { AdminPackagePlanRow } from '@fit/types';
import { ServicePackForm } from './service-pack-drawer';
import { saveServicePackAction } from './actions';

vi.mock('./actions', () => ({
  saveServicePackAction: vi.fn(() => Promise.resolve({ ok: true, data: { id: 'p-1' } })),
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

const services = [{ id: 's-1', label: 'PT with Dato', priceMinor: 5000, currency: 'GEL' }];

function renderForm(pack?: Partial<AdminPackagePlanRow>) {
  const { container } = render(
    <NextIntlClientProvider locale="en" messages={en}>
      <ServicePackForm
        pack={pack as AdminPackagePlanRow | undefined}
        services={services}
        onDone={() => {}}
      />
    </NextIntlClientProvider>,
  );
  return () => fireEvent.submit(container.querySelector('form')!);
}

const saved = {
  id: 'p-1',
  name: '10 sessions',
  serviceId: 's-1',
  sessionCount: 10,
  priceAmount: 40000,
};

describe('ServicePackForm validity', () => {
  afterEach(() => vi.clearAllMocks());

  it('will not create a pack until a validity is chosen', async () => {
    const submit = renderForm();
    fireEvent.change(screen.getByLabelText('Service'), { target: { value: 's-1' } });
    fireEvent.change(screen.getByLabelText('Pack name'), { target: { value: 'Ten' } });
    fireEvent.change(screen.getByLabelText('Pack price'), { target: { value: '400' } });
    submit();
    expect(screen.getByRole('alert').textContent).toContain('how many days');
    expect(saveServicePackAction).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText('Valid for'), { target: { value: '90' } });
    submit();
    await waitFor(() =>
      expect(saveServicePackAction).toHaveBeenCalledWith(
        null,
        expect.objectContaining({ creditValidityDays: 90 }),
      ),
    );
  });

  it('takes any other number of days', async () => {
    const submit = renderForm({ ...saved, creditValidityDays: 45 });
    const input = screen.getByLabelText<HTMLInputElement>('Number of days');
    expect(input.value).toBe('45');
    fireEvent.change(input, { target: { value: '75' } });
    submit();
    await waitFor(() =>
      expect(saveServicePackAction).toHaveBeenCalledWith(
        'p-1',
        expect.objectContaining({ creditValidityDays: 75 }),
      ),
    );
  });

  it('asks for a validity when editing a pack that never expired', () => {
    const submit = renderForm({ ...saved, creditValidityDays: null });
    submit();
    expect(screen.getByRole('alert')).toBeTruthy();
    expect(saveServicePackAction).not.toHaveBeenCalled();
  });
});
