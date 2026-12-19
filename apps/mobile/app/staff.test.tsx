import { fireEvent, waitFor } from '@testing-library/react-native';
import { memberMessages } from '@fit/i18n/member';
import { renderApp } from '../test-support/render';
import StaffNotice from './staff';

const mockSignOut = jest.fn().mockResolvedValue(undefined);
jest.mock('../lib/auth/session', () => ({ signOut: () => mockSignOut() }));

beforeEach(() => mockSignOut.mockClear());
it.each(['en', 'ka'] as const)('explains the console-only account in %s', async (locale) => {
  const screen = renderApp(<StaffNotice />, { locale });
  expect(await screen.findByText(memberMessages[locale].coach.staffNotice.title)).toBeTruthy();
  expect(screen.getByText(memberMessages[locale].coach.staffNotice.bodyNoRole)).toBeTruthy();
  expect(screen.queryByTestId('coach-today')).toBeNull();
});
it('confirms sign-out, then calls the revoking session API', async () => {
  const screen = renderApp(<StaffNotice />);
  fireEvent.press(screen.getByTestId('staff-sign-out'));
  expect(mockSignOut).not.toHaveBeenCalled();
  fireEvent.press(await screen.findByTestId('staff-sign-out-confirm-confirm'));
  await waitFor(() => expect(mockSignOut).toHaveBeenCalledTimes(1));
});
