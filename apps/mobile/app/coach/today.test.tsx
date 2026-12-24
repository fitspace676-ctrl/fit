import { act, fireEvent, waitFor } from '@testing-library/react-native';
import { onlineManager } from '@tanstack/react-query';
import { memberMessages } from '@fit/i18n/member';
import { renderApp } from '../../test-support/render';
import { ApiError } from '../../lib/http/api-error';
import CoachToday from './today';

const mockPush = jest.fn();
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: mockPush, back: jest.fn() }),
  useFocusEffect: jest.fn(),
}));
jest.mock('../../hooks/useActiveGym', () => ({ useGymId: () => 'gym-test' }));
const mockIdentity = jest.fn();
const mockClasses = jest.fn();
const mockSlots = jest.fn();
const mockClients = jest.fn();
jest.mock('../../lib/api/coach', () => ({
  getMyCoach: (...args: unknown[]) => mockIdentity(...args) as unknown,
  listSchedule: (...args: unknown[]) => mockClasses(...args) as unknown,
  listSlots: (...args: unknown[]) => mockSlots(...args) as unknown,
  listCoachClients: (...args: unknown[]) => mockClients(...args) as unknown,
}));
jest.mock('../../lib/api/me', () => ({
  getMyProfile: () =>
    Promise.resolve({
      profile: {
        userId: 'coach-test',
        name: 'Nino Example',
        phone: null,
        email: 'nino@example.test',
      },
    }),
}));

function at(hour: number, days = 0) {
  const date = new Date();
  date.setDate(date.getDate() + days);
  date.setHours(hour, 0, 0, 0);
  return date.toISOString();
}
const CLASS = {
  id: 'class-test',
  title: 'Morning mobility',
  startsAt: at(9),
  endsAt: at(10),
  durationMinutes: 60,
  status: 'SCHEDULED',
  locationName: 'Test branch',
  room: null,
  bookedCount: 3,
  capacity: 8,
  trainerId: 'trainer-test',
  trainerName: 'Nino Example',
};
const SLOT = {
  id: 'slot-test',
  serviceName: 'Personal training',
  startsAt: at(11),
  endsAt: at(12),
  durationMinutes: 60,
  status: 'BOOKED',
  locationName: 'Test branch',
  memberName: 'Ana Example',
  staffId: 'staff-test',
  staffName: 'Nino Example',
  packOnly: false,
};

beforeEach(() => {
  onlineManager.setOnline(true);
  mockPush.mockClear();
  mockIdentity.mockReset().mockResolvedValue({ trainerId: 'trainer-test', staffId: 'staff-test' });
  mockClasses.mockReset().mockResolvedValue({ instances: [CLASS] });
  mockSlots.mockReset().mockResolvedValue({ sessions: [SLOT] });
  mockClients.mockReset().mockResolvedValue({ clients: [] });
});
afterEach(() => onlineManager.setOnline(true));

it('renders the named coach, four figures and merged agenda from API data', async () => {
  const screen = renderApp(<CoachToday />);
  const classRow = await screen.findByTestId('coach-agenda-class-class-test');
  const slotRow = await screen.findByTestId('coach-agenda-slot-slot-test');
  // Greeted by first name.
  expect(screen.getByText('Hello, Nino')).toBeTruthy();
  for (const label of ['Classes today', 'Sessions today', 'Next 7 days', 'Clients']) {
    expect(screen.getByText(label, { includeHiddenElements: true })).toBeTruthy();
  }
  fireEvent.press(classRow);
  fireEvent.press(slotRow);
  expect(mockPush.mock.calls).toEqual([
    [{ pathname: '/coach/schedule/class/[id]', params: { id: 'class-test' } }],
    [
      {
        pathname: '/coach/schedule/slot/[id]',
        params: { id: 'slot-test', startsAt: SLOT.startsAt },
      },
    ],
  ]);
  expect(mockClasses).toHaveBeenCalledWith(
    expect.objectContaining({ trainerId: 'trainer-test' }),
    expect.anything(),
  );
  expect(mockSlots).toHaveBeenCalledWith(
    expect.objectContaining({ staffId: 'staff-test' }),
    expect.anything(),
  );
});

it('reminds the coach of past booked sessions nobody marked, newest first', async () => {
  const old = (id: string, days: number, status = 'BOOKED') => ({
    ...SLOT,
    id,
    status,
    startsAt: at(11, -days),
    endsAt: at(12, -days),
  });
  mockSlots.mockResolvedValue({
    sessions: [old('a', 5), old('b', 4), old('c', 3), old('d', 2), old('done', 1, 'COMPLETED')],
  });
  const screen = renderApp(<CoachToday />);
  expect(await screen.findByText('To mark (4)')).toBeTruthy();
  expect(screen.queryByTestId('coach-unmarked-done')).toBeNull();
  // The three most recent; the rest on request.
  expect(screen.queryByTestId('coach-unmarked-a')).toBeNull();
  fireEvent.press(screen.getByTestId('coach-unmarked-all'));
  fireEvent.press(screen.getByTestId('coach-unmarked-a'));
  expect(mockPush).toHaveBeenLastCalledWith({
    pathname: '/coach/schedule/slot/[id]',
    params: { id: 'a', startsAt: at(11, -5) },
  });
});

it('shows no reminder when every past session is marked', async () => {
  mockSlots.mockResolvedValue({ sessions: [] });
  const screen = renderApp(<CoachToday />);
  await screen.findByTestId('coach-agenda-class-class-test');
  expect(screen.queryByTestId('coach-today-unmarked')).toBeNull();
});

it('shows empty-day and upcoming states in Georgian', async () => {
  mockClasses.mockResolvedValue({ instances: [] });
  mockSlots.mockResolvedValue({ sessions: [] });
  const screen = renderApp(<CoachToday />, { locale: 'ka' });
  expect(await screen.findByText(memberMessages.ka.coach.today.agenda.empty)).toBeTruthy();
  expect(screen.getByText(memberMessages.ka.coach.today.upcoming.empty)).toBeTruthy();
});

it('shows the no-branch refusal and retries identity', async () => {
  mockIdentity.mockRejectedValue(new ApiError({ status: 403, code: 'BRANCH_SCOPE_UNASSIGNED' }));
  const screen = renderApp(<CoachToday />);
  expect(await screen.findByTestId('coach-no-branch')).toBeTruthy();
  expect(mockClasses).not.toHaveBeenCalled();
  mockIdentity.mockResolvedValue({ trainerId: 'trainer-test', staffId: 'staff-test' });
  fireEvent.press(screen.getByText('Try again'));
  await screen.findByTestId('coach-agenda-class-class-test');
});

it('does not request every coach when the identity has no linked profile', async () => {
  mockIdentity.mockResolvedValue({ trainerId: null, staffId: null });
  const screen = renderApp(<CoachToday />);
  expect(await screen.findByText('No coach profile yet')).toBeTruthy();
  expect(mockClasses).not.toHaveBeenCalled();
  expect(mockSlots).not.toHaveBeenCalled();
});

it('groups future items and excludes cancelled items', async () => {
  mockClasses.mockResolvedValue({
    instances: [
      { ...CLASS, id: 'tomorrow', startsAt: at(9, 1), endsAt: at(10, 1) },
      { ...CLASS, id: 'cancelled', status: 'CANCELED' },
    ],
  });
  const screen = renderApp(<CoachToday />);
  await screen.findByTestId('coach-agenda-class-tomorrow');
  expect(screen.queryByTestId('coach-agenda-class-cancelled')).toBeNull();
});

it('keeps content pending while its requests load', async () => {
  mockIdentity.mockReturnValue(new Promise(() => undefined));
  const screen = renderApp(<CoachToday />);
  await waitFor(() => expect(mockIdentity).toHaveBeenCalled());
  expect(screen.queryByTestId('coach-agenda-class-class-test')).toBeNull();
});

it('offers pull-to-refresh for the agenda', async () => {
  const screen = renderApp(<CoachToday />);
  await screen.findByTestId('coach-agenda-class-class-test');
  const before = mockClasses.mock.calls.length;
  act(() => {
    const scroll = screen.getByTestId('coach-today-scroll') as unknown as {
      props: { refreshControl: { props: { onRefresh: () => void } } };
    };
    scroll.props.refreshControl.props.onRefresh();
  });
  await waitFor(() => expect(mockClasses.mock.calls.length).toBeGreaterThan(before));
});

it('explains an offline pending request in Georgian', async () => {
  onlineManager.setOnline(false);
  const screen = renderApp(<CoachToday />, { locale: 'ka' });
  expect(await screen.findByText(memberMessages.ka.coach.common.offlineTitle)).toBeTruthy();
  expect(mockIdentity).not.toHaveBeenCalled();
});
