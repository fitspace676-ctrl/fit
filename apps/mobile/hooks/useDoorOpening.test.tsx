import type { ReactNode } from 'react';
import { AppState } from 'react-native';
import { act, renderHook } from '@testing-library/react-native';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import * as Location from 'expo-location';
import { openMyDoor } from '../lib/api/door';
import { ApiError } from '../lib/http/api-error';
import { useDoorOpening } from './useDoorOpening';

jest.mock('expo-location', () => ({
  Accuracy: { High: 4 },
  getForegroundPermissionsAsync: jest.fn(),
  requestForegroundPermissionsAsync: jest.fn(),
  hasServicesEnabledAsync: jest.fn(),
  getCurrentPositionAsync: jest.fn(),
}));
jest.mock('../lib/api/door', () => ({ openMyDoor: jest.fn() }));
const permission = {
  granted: true,
  canAskAgain: true,
  status: 'granted',
  expires: 'never',
} as const;
const position = {
  coords: {
    latitude: 41,
    longitude: 44,
    accuracy: 10,
    altitude: null,
    altitudeAccuracy: null,
    heading: null,
    speed: null,
  },
  timestamp: 1,
};
function setup() {
  const client = new QueryClient({ defaultOptions: { mutations: { retry: 3 } } });
  const invalidate = jest.spyOn(client, 'invalidateQueries');
  function wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  }
  return { ...renderHook(() => useDoorOpening('gym_test'), { wrapper }), invalidate };
}
beforeEach(() => {
  jest.clearAllMocks();
  Object.defineProperty(AppState, 'currentState', { configurable: true, value: 'active' });
  jest
    .mocked(Location.getForegroundPermissionsAsync)
    .mockResolvedValue(permission as Location.LocationPermissionResponse);
  jest
    .mocked(Location.requestForegroundPermissionsAsync)
    .mockResolvedValue(permission as Location.LocationPermissionResponse);
  jest.mocked(Location.hasServicesEnabledAsync).mockResolvedValue(true);
  jest.mocked(Location.getCurrentPositionAsync).mockResolvedValue(position);
  jest.mocked(openMyDoor).mockResolvedValue({ opened: true, checkInId: 'visit_test' });
});
it('asks only on tap and sends one fresh fix despite simultaneous taps', async () => {
  jest
    .mocked(Location.getForegroundPermissionsAsync)
    .mockResolvedValue({ ...permission, granted: false } as Location.LocationPermissionResponse);
  const { result, invalidate } = setup();
  expect(Location.getForegroundPermissionsAsync).not.toHaveBeenCalled();
  await act(async () => {
    await Promise.all([result.current.open(), result.current.open()]);
  });
  expect(Location.requestForegroundPermissionsAsync).toHaveBeenCalledTimes(1);
  expect(openMyDoor).toHaveBeenCalledTimes(1);
  expect(openMyDoor).toHaveBeenCalledWith({ latitude: 41, longitude: 44, accuracy: 10 });
  expect(result.current.phase).toBe('opened');
  expect(invalidate).toHaveBeenCalledWith({ queryKey: ['membership', 'gym_test'] });
});
it('offers denied permission recovery without reading location or opening', async () => {
  jest.mocked(Location.getForegroundPermissionsAsync).mockResolvedValue({
    ...permission,
    granted: false,
    canAskAgain: false,
  } as Location.LocationPermissionResponse);
  const { result } = setup();
  await act(async () => {
    await result.current.open();
  });
  expect(result.current.error).toBe('permissionDenied');
  expect(Location.requestForegroundPermissionsAsync).not.toHaveBeenCalled();
  expect(Location.getCurrentPositionAsync).not.toHaveBeenCalled();
  expect(openMyDoor).not.toHaveBeenCalled();
});
it.each([
  'DOOR_TOO_FAR',
  'DOOR_LOCATION_INACCURATE',
  'DOOR_UNREACHABLE',
  'DOOR_UNAVAILABLE',
  'DOOR_MEMBERSHIP_INACTIVE',
])('shows %s without an automatic retry', async (code) => {
  jest.mocked(openMyDoor).mockRejectedValue(new ApiError({ status: 403, code }));
  const { result } = setup();
  await act(async () => {
    await result.current.open();
  });
  expect(result.current.error).toBe(code);
  expect(openMyDoor).toHaveBeenCalledTimes(1);
});
it('blocks another opening after the door opened but check-in failed', async () => {
  jest
    .mocked(openMyDoor)
    .mockRejectedValue(new ApiError({ status: 500, code: 'DOOR_CHECK_IN_FAILED' }));
  const { result } = setup();
  await act(async () => {
    await result.current.open();
  });
  await act(async () => {
    await result.current.open();
  });
  expect(result.current.blocked).toBe(true);
  expect(result.current.error).toBe('DOOR_CHECK_IN_FAILED');
  expect(openMyDoor).toHaveBeenCalledTimes(1);
});
it('honours the server cooldown', async () => {
  jest
    .mocked(openMyDoor)
    .mockRejectedValue(new ApiError({ status: 429, code: 'DOOR_RATE_LIMITED', retryAfterSec: 25 }));
  const { result } = setup();
  await act(async () => {
    await result.current.open();
  });
  await act(async () => {
    await result.current.open();
  });
  expect(result.current.remaining).toBeGreaterThan(0);
  expect(openMyDoor).toHaveBeenCalledTimes(1);
});
it('does not open after leaving the foreground while locating', async () => {
  Object.defineProperty(AppState, 'currentState', { configurable: true, value: 'background' });
  const { result } = setup();
  await act(async () => {
    await result.current.open();
  });
  expect(openMyDoor).not.toHaveBeenCalled();
  expect(result.current.phase).toBe('idle');
});
it('discards a late GPS fix after timeout', async () => {
  jest.useFakeTimers();
  let resolve!: (value: Location.LocationObject) => void;
  jest.mocked(Location.getCurrentPositionAsync).mockReturnValue(
    new Promise((done) => {
      resolve = done;
    }),
  );
  const { result } = setup();
  let opening!: Promise<void>;
  await act(async () => {
    opening = result.current.open();
    await Promise.resolve();
  });
  await act(async () => {
    jest.advanceTimersByTime(15000);
    await opening;
  });
  await act(async () => {
    resolve(position);
    await Promise.resolve();
  });
  expect(result.current.error).toBe('locationFailed');
  expect(openMyDoor).not.toHaveBeenCalled();
  jest.useRealTimers();
});
it('rejects a fix with unknown accuracy', async () => {
  jest
    .mocked(Location.getCurrentPositionAsync)
    .mockResolvedValue({ ...position, coords: { ...position.coords, accuracy: null } });
  const { result } = setup();
  await act(async () => {
    await result.current.open();
  });
  expect(result.current.error).toBe('DOOR_INVALID_LOCATION');
  expect(openMyDoor).not.toHaveBeenCalled();
});
it('does not open when the control unmounts while locating', async () => {
  let resolve!: (value: Location.LocationObject) => void;
  jest.mocked(Location.getCurrentPositionAsync).mockReturnValue(
    new Promise((done) => {
      resolve = done;
    }),
  );
  const { result, unmount } = setup();
  let opening!: Promise<void>;
  await act(async () => {
    opening = result.current.open();
    await Promise.resolve();
  });
  unmount();
  await act(async () => {
    resolve(position);
    await opening;
  });
  expect(openMyDoor).not.toHaveBeenCalled();
});
