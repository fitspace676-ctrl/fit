import { PanResponder } from 'react-native';
import { fireEvent } from '@testing-library/react-native';
import { SwipeToOpen } from './swipe-to-open';
import { renderScreen } from '../../test-support/render-screen';

function setup(disabled = false) {
  const onComplete = jest.fn();
  const screen = renderScreen(
    <SwipeToOpen
      label="Swipe to open"
      busyLabel="Opening"
      state="idle"
      disabled={disabled}
      onComplete={onComplete}
      testID="swipe"
    />,
  );
  fireEvent(screen.getByTestId('swipe'), 'layout', { nativeEvent: { layout: { width: 300 } } });
  const swipe = (dx: number) => {
    const thumb = screen.getByTestId('swipe-thumb');
    const event = { nativeEvent: { touches: [], changedTouches: [], timestamp: 0 } };
    // PanResponder's responder callbacks translate native touches, so drive its
    // gesture callbacks through a mock below with an explicit displacement.
    fireEvent(thumb, 'responderGrant', event, { dx: 0, dy: 0 });
    fireEvent(thumb, 'responderMove', event, { dx, dy: 0 });
    fireEvent(thumb, 'responderRelease', event, { dx, dy: 0 });
  };
  return { ...screen, onComplete, swipe };
}

jest.spyOn(PanResponder, 'create').mockImplementation(
  (config) =>
    ({
      panHandlers: {
        onResponderGrant: config.onPanResponderGrant,
        onResponderMove: config.onPanResponderMove,
        onResponderRelease: config.onPanResponderRelease,
        onResponderTerminate: config.onPanResponderTerminate,
      },
    }) as unknown as ReturnType<typeof PanResponder.create>,
);

it('returns without opening below the threshold', () => {
  const screen = setup();
  screen.swipe(150);
  expect(screen.onComplete).not.toHaveBeenCalled();
});
it('opens once past 85%, including repeated release events', () => {
  const screen = setup();
  screen.swipe(220);
  screen.swipe(240);
  expect(screen.onComplete).toHaveBeenCalledTimes(1);
});
it('supports accessibility activation and deduplicates a double tap', () => {
  const screen = setup();
  fireEvent(screen.getByTestId('swipe'), 'accessibilityAction', {
    nativeEvent: { actionName: 'activate' },
  });
  fireEvent(screen.getByTestId('swipe'), 'accessibilityTap');
  expect(screen.onComplete).toHaveBeenCalledTimes(1);
});
it('cannot open while disabled', () => {
  const screen = setup(true);
  screen.swipe(240);
  fireEvent(screen.getByTestId('swipe'), 'accessibilityAction', {
    nativeEvent: { actionName: 'activate' },
  });
  expect(screen.onComplete).not.toHaveBeenCalled();
});
