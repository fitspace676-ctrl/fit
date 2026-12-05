import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { NextIntlClientProvider } from 'next-intl';
import { en } from '@fit/i18n';
import { locationHoursSchema } from '@fit/types';
import { navigationMock } from '@/test/next-navigation-mock';
import { LocationForm } from './location-form';

const actions = vi.hoisted(() => ({
  createLocationAction: vi.fn(() => Promise.resolve({ ok: true, data: { id: 'loc-test' } })),
  updateLocationAction: vi.fn(() => Promise.resolve({ ok: true, data: { id: 'loc-test' } })),
  requestLocationPhotoUploadAction: vi.fn(),
}));
vi.mock('next/navigation', () => navigationMock.factory());
vi.mock('./actions', () => actions);

beforeEach(() => {
  vi.clearAllMocks();
  navigationMock.reset();
});

function renderForm(edit = false) {
  return render(
    <NextIntlClientProvider locale="en" messages={en}>
      {edit ? (
        <LocationForm
          mode="edit"
          locationId="loc-test"
          initial={{
            name: 'Test branch',
            address: '',
            phone: null,
            photoUrl: null,
            amenities: [],
            hours: locationHoursSchema.parse({}),
            latitude: 41.5,
            longitude: 44.5,
            appDoorRadiusMeters: 125,
          }}
        />
      ) : (
        <LocationForm mode="create" />
      )}
    </NextIntlClientProvider>,
  );
}

describe('LocationForm app door settings', () => {
  it('creates a location with entered coordinates and the default 100 m radius', async () => {
    renderForm();
    const user = userEvent.setup();
    await user.type(screen.getByLabelText('Name'), 'Test branch');
    await user.type(screen.getByLabelText('Latitude (optional)'), '41.5');
    await user.type(screen.getByLabelText('Longitude (optional)'), '44.5');
    expect(screen.getByLabelText('Allowed distance (meters)')).toHaveValue(100);
    await user.click(screen.getByRole('button', { name: 'Create location' }));
    await waitFor(() =>
      expect(actions.createLocationAction).toHaveBeenCalledWith(
        expect.objectContaining({ latitude: 41.5, longitude: 44.5, appDoorRadiusMeters: 100 }),
      ),
    );
  });

  it('prefills coordinates and lets an editor clear them and change the radius', async () => {
    renderForm(true);
    const user = userEvent.setup();
    expect(screen.getByLabelText('Latitude (optional)')).toHaveValue(41.5);
    expect(screen.getByLabelText('Longitude (optional)')).toHaveValue(44.5);
    expect(screen.getByLabelText('Allowed distance (meters)')).toHaveValue(125);
    await user.clear(screen.getByLabelText('Latitude (optional)'));
    await user.clear(screen.getByLabelText('Longitude (optional)'));
    await user.clear(screen.getByLabelText('Allowed distance (meters)'));
    await user.type(screen.getByLabelText('Allowed distance (meters)'), '200');
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() =>
      expect(actions.updateLocationAction).toHaveBeenCalledWith(
        'loc-test',
        expect.objectContaining({ latitude: null, longitude: null, appDoorRadiusMeters: 200 }),
      ),
    );
  });

  it('applies browser bounds for coordinates and requires an integer radius', () => {
    renderForm();
    const latitude = screen.getByLabelText('Latitude (optional)');
    const longitude = screen.getByLabelText('Longitude (optional)');
    const radius = screen.getByLabelText('Allowed distance (meters)');
    fireEvent.change(latitude, { target: { value: '91' } });
    fireEvent.change(longitude, { target: { value: '-181' } });
    expect(latitude).toBeInvalid();
    expect(longitude).toBeInvalid();
    for (const value of ['9', '501', '100.5', '']) {
      fireEvent.change(radius, { target: { value } });
      expect(radius).toBeInvalid();
    }
    expect(actions.createLocationAction).not.toHaveBeenCalled();
  });
});
