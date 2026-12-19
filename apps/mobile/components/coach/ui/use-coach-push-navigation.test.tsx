import { act, renderHook, waitFor } from '@testing-library/react-native';
import type { NotificationResponse } from 'expo-notifications';
import { useCoachPushNavigation } from './use-coach-push-navigation';

const mockPush = jest.fn();
const mockRouter = { push: mockPush };
const mockRemove = jest.fn();
const mockClear = jest.fn().mockResolvedValue(undefined);
const mockLast = jest.fn();
let mockListener: (response: NotificationResponse) => void;
jest.mock('expo-router', () => ({ useRouter: () => mockRouter }));
jest.mock('expo-notifications', () => ({
  addNotificationResponseReceivedListener: (listener: typeof mockListener) => {
    mockListener = listener;
    return { remove: mockRemove };
  },
  clearLastNotificationResponseAsync: () => mockClear() as unknown,
  getLastNotificationResponseAsync: () => mockLast() as unknown,
}));
function response(href: string, id = 'notice-1'): NotificationResponse {
  return {
    notification: { request: { identifier: id, content: { data: { href } } } },
  } as unknown as NotificationResponse;
}
beforeEach(() => {
  mockPush.mockClear();
  mockRemove.mockClear();
  mockClear.mockClear();
  mockLast.mockReset().mockResolvedValue(null);
});
it('opens a cold-start coach notification and clears the consumed response', async () => {
  mockLast.mockResolvedValue(response('/coach/schedule'));
  const hook = renderHook(useCoachPushNavigation);
  await waitFor(() => expect(mockPush).toHaveBeenCalledWith('/coach/schedule'));
  expect(mockClear).toHaveBeenCalledTimes(1);
  hook.unmount();
  expect(mockRemove).toHaveBeenCalledTimes(1);
});
it('handles a live tap once, and ignores foreign paths', async () => {
  renderHook(useCoachPushNavigation);
  await waitFor(() => expect(mockLast).toHaveBeenCalled());
  act(() => {
    mockListener(response('/member/billing', 'foreign'));
    mockListener(response('https://example.test', 'external'));
    mockListener(response('/coach/schedule'));
    mockListener(response('/coach/schedule'));
  });
  expect(mockPush.mock.calls).toEqual([['/coach/schedule']]);
});
it('does not navigate if the cold response resolves after unmount', async () => {
  let resolve: (value: NotificationResponse) => void = () => undefined;
  mockLast.mockReturnValue(
    new Promise<NotificationResponse>((done) => {
      resolve = done;
    }),
  );
  const hook = renderHook(useCoachPushNavigation);
  hook.unmount();
  await act(async () => {
    resolve(response('/coach/schedule'));
    await Promise.resolve();
  });
  expect(mockPush).not.toHaveBeenCalled();
});
