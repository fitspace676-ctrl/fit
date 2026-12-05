import { fireEvent } from '@testing-library/react-native';
import { Linking } from 'react-native';
import { DoorSheet } from './door-sheet';
import { renderScreen } from '../../test-support/render-screen';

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
it('requires deliberate activation; opening and closing the sheet never opens the door', () => {
  const screen = renderScreen(<DoorSheet gymId="gym_test" available open onClose={jest.fn()} />);
  expect(mockOpen).not.toHaveBeenCalled();
  fireEvent(screen.getByTestId('door-swipe'), 'accessibilityAction', {
    nativeEvent: { actionName: 'activate' },
  });
  expect(mockOpen).toHaveBeenCalledTimes(1);
  mockDoor.phase = 'opening';
  screen.rerender(<DoorSheet gymId="gym_test" available open={false} onClose={jest.fn()} />);
  screen.rerender(<DoorSheet gymId="gym_test" available open onClose={jest.fn()} />);
  expect(mockOpen).toHaveBeenCalledTimes(1);
});
it.each(['permissionDenied', 'servicesDisabled'])('offers settings for %s', (error) => {
  mockDoor.error = error;
  const settings = jest.spyOn(Linking, 'openSettings').mockResolvedValue();
  const screen = renderScreen(<DoorSheet gymId="gym_test" available open onClose={jest.fn()} />);
  fireEvent.press(screen.getByRole('button', { name: 'Open settings' }));
  expect(settings).toHaveBeenCalledTimes(1);
  settings.mockRestore();
});
it('shows a recorded visit and countdown only after success, in Georgian', () => {
  mockDoor.phase = 'opened';
  mockDoor.remaining = 3;
  const screen = renderScreen(<DoorSheet gymId="gym_test" available open onClose={jest.fn()} />, {
    locale: 'ka',
  });
  expect(screen.getByText('თქვენი ვიზიტი აღირიცხა.')).toBeTruthy();
  expect(screen.getByTestId('door-swipe').props.accessibilityState).toMatchObject({
    disabled: true,
  });
});
it('says the door is not available yet and keeps the control locked', () => {
  const screen = renderScreen(
    <DoorSheet gymId="gym_test" available={false} open onClose={jest.fn()} />,
  );
  expect(screen.getByText('Door opening is not available at this gym yet.')).toBeTruthy();
  fireEvent(screen.getByTestId('door-swipe'), 'accessibilityAction', {
    nativeEvent: { actionName: 'activate' },
  });
  expect(mockOpen).not.toHaveBeenCalled();
});
