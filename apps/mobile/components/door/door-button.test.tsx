import { fireEvent, waitFor } from '@testing-library/react-native';
import { Linking } from 'react-native';
import { DoorButton } from './door-button';
import { renderApp } from '../../test-support/render';
import { getMyDoor } from '../../lib/api/door';

jest.mock('expo-router', () => ({ useFocusEffect: jest.fn() }));
jest.mock('../../hooks/useActiveGym', () => ({ useGymId: () => 'gym_test' }));
jest.mock('../../lib/api/door', () => ({
  doorQueryKey: (gym: string) => ['door', gym],
  getMyDoor: jest.fn(),
}));
const mockOpen = jest.fn();
const mockDoor = {
  phase: 'idle',
  error: null as string | null,
  remaining: 0,
  blocked: false,
  open: mockOpen,
};
jest.mock('../../hooks/useDoorOpening', () => ({ useDoorOpening: () => mockDoor }));
beforeEach(() => {
  jest.clearAllMocks();
  Object.assign(mockDoor, { phase: 'idle', error: null, remaining: 0, blocked: false });
});
it('shows no control until visibility is confirmed', async () => {
  let resolve!: (value: { visible: boolean }) => void;
  jest.mocked(getMyDoor).mockReturnValue(
    new Promise((done) => {
      resolve = done;
    }),
  );
  const screen = renderApp(<DoorButton />);
  expect(screen.queryByTestId('door-open')).toBeNull();
  resolve({ visible: true });
  await waitFor(() => expect(screen.getByTestId('door-open')).toBeTruthy());
  fireEvent.press(screen.getByTestId('door-open'));
  expect(mockOpen).toHaveBeenCalledTimes(1);
});
it('hides the control when the API says it is unavailable', async () => {
  jest.mocked(getMyDoor).mockResolvedValue({ visible: false });
  const screen = renderApp(<DoorButton />);
  await waitFor(() => expect(getMyDoor).toHaveBeenCalled());
  expect(screen.queryByTestId('door-open')).toBeNull();
});
it('opens Settings after denied permission', async () => {
  jest.mocked(getMyDoor).mockResolvedValue({ visible: true });
  mockDoor.error = 'permissionDenied';
  const settings = jest.spyOn(Linking, 'openSettings').mockResolvedValue();
  const screen = renderApp(<DoorButton />);
  fireEvent.press(await screen.findByRole('button', { name: 'Open settings' }));
  expect(settings).toHaveBeenCalledTimes(1);
  settings.mockRestore();
});
it('renders the recorded visit only after a successful opening, in Georgian', async () => {
  jest.mocked(getMyDoor).mockResolvedValue({ visible: true });
  mockDoor.phase = 'opened';
  const screen = renderApp(<DoorButton />, { locale: 'ka' });
  expect(await screen.findByText('თქვენი ვიზიტი აღირიცხა.')).toBeTruthy();
});
