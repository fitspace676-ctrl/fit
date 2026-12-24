import { coveringPack } from '@fit/types';
import { act, fireEvent } from '@testing-library/react-native';
import { ToastProvider } from '@fit/ui-mobile';
import type { ReactElement } from 'react';
import type { AdminClassInstanceDetail, AdminServiceSession, OwnClient } from '@fit/types';
import { renderScreen } from '../../../test-support/render-screen';
import Schedule from '../../../app/coach/schedule/index';
import ClassDetail from '../../../app/coach/schedule/class/[id]';
import SlotDetail from '../../../app/coach/schedule/slot/[id]';
import NewSlot from '../../../app/coach/schedule/new-slot';
import { classFixture, slotFixture } from './fixtures';
import {
  canMarkAttendance,
  scheduleAgenda,
  scheduleErrorKey,
  slotWindow,
  validateSlot,
} from './model';

const mockPush = jest.fn();
const mockReplace = jest.fn();
let mockParams: { id: string; startsAt?: string } = { id: 'class-a' };
jest.mock('expo-router', () => ({
  useRouter: () => ({
    push: mockPush,
    replace: mockReplace,
    back: jest.fn(),
    canGoBack: () => true,
  }),
  useLocalSearchParams: () => mockParams,
}));
let mockNow = Date.parse('2027-01-11T12:00:00Z');
jest.mock('../../../hooks/useBookingClock', () => ({ useBookingClock: () => mockNow }));
let mockOnline = true;
jest.mock('../../auth/use-online', () => ({ useIsOnline: () => mockOnline }));
const mockRefetch = jest.fn().mockResolvedValue(undefined);
let mockClass: AdminClassInstanceDetail = classFixture;
let mockSlot: AdminServiceSession = slotFixture;
let mockIdentity = { trainerId: 'trainer-a', staffId: 'staff-a' };
let mockError: Error | null = null;
let mockPending = false;
let mockMutationPending = false;
let mockEmpty = false;
let mockGrants: string[] = [];
let mockOwnClients: OwnClient[] = [];
function mockQuery<T>(data: T) {
  return {
    data,
    isPending: mockPending,
    isFetching: false,
    isError: mockError !== null,
    error: mockError,
    refetch: mockRefetch,
  };
}
jest.mock('../../../hooks/queries/useCoach', () => ({
  useCoachIdentity: () => mockQuery(mockIdentity),
  useCoachPermissions: () => mockQuery({ grants: mockGrants }),
  useCoachClass: () => mockQuery(mockClass),
  useCoachClasses: () =>
    mockQuery({
      instances: mockEmpty
        ? []
        : [
            mockClass,
            { ...mockClass, id: 'class-b', title: 'Other coach class', trainerId: 'trainer-b' },
          ],
    }),
  useCoachSlots: () =>
    mockQuery({
      sessions: mockEmpty
        ? []
        : [
            mockSlot,
            { ...mockSlot, id: 'slot-b', serviceName: 'Other coach slot', staffId: 'staff-b' },
          ],
    }),
  useOwnServices: () =>
    mockQuery({
      services: mockEmpty
        ? []
        : [{ id: 'service-a', name: 'Personal training', durationMinutes: 60 }],
    }),
  useOwnClients: () => mockQuery({ clients: mockOwnClients }),
  useMemberSearch: () =>
    mockQuery({ data: [{ id: 'member-a', name: 'Sam Example', email: 'sam@example.test' }] }),
}));
const mockAttendance = jest.fn();
const mockChange = jest.fn();
const mockBook = jest.fn();
const mockOpen = jest.fn();
jest.mock('../../../hooks/mutations/useCoachMutations', () => ({
  useMarkAttendance: () => ({ mutate: mockAttendance, isPending: mockMutationPending }),
  useChangeSlot: () => ({ mutate: mockChange, isPending: mockMutationPending }),
  useBookSlot: () => ({ mutate: mockBook, isPending: mockMutationPending }),
  useOpenSlot: () => ({ mutate: mockOpen, isPending: mockMutationPending }),
}));
function render(ui: ReactElement) {
  return renderScreen(<ToastProvider>{ui}</ToastProvider>);
}
beforeEach(() => {
  jest.useFakeTimers();
  jest.setSystemTime(new Date('2027-01-11T12:00:00Z'));
  jest.clearAllMocks();
  mockNow = Date.now();
  mockParams = { id: 'class-a' };
  mockClass = { ...classFixture };
  mockSlot = { ...slotFixture };
  mockIdentity = { trainerId: 'trainer-a', staffId: 'staff-a' };
  mockError = null;
  mockPending = false;
  mockMutationPending = false;
  mockEmpty = false;
  mockGrants = [];
  mockOwnClients = [];
  mockOnline = true;
});
afterEach(() => {
  jest.useRealTimers();
});

describe('combined coach schedule', () => {
  it('renders classes and PT in time order; Mine/All includes the other coach only when requested', () => {
    const screen = render(<Schedule />);
    expect(screen.getByText('Morning mobility')).toBeTruthy();
    expect(screen.getByText('Personal training')).toBeTruthy();
    expect(screen.queryByText('Other coach class')).toBeNull();
    expect(screen.queryByText('Other coach slot')).toBeNull();
    fireEvent.press(screen.getByText('Everyone'));
    expect(screen.getByText('Other coach class')).toBeTruthy();
    expect(screen.getByText('Other coach slot')).toBeTruthy();
    fireEvent.press(screen.getByText('Mine'));
    expect(screen.queryByText('Other coach class')).toBeNull();
    expect(
      scheduleAgenda([classFixture], [slotFixture], true, mockIdentity, new Date(mockNow)).map(
        (row) => row.kind,
      ),
    ).toEqual(['class', 'slot']);
    fireEvent.press(screen.getByText('Personal training'));
    expect(mockPush).toHaveBeenCalledWith({
      pathname: '/coach/schedule/slot/[id]',
      params: { id: 'slot-a', startsAt: slotFixture.startsAt },
    });
  });
  it('shows loading and empty states', () => {
    mockPending = true;
    const screen = render(<Schedule />);
    expect(screen.getByLabelText('Loading…')).toBeTruthy();
    mockPending = false;
    mockEmpty = true;
    screen.rerender(
      <ToastProvider>
        <Schedule />
      </ToastProvider>,
    );
    expect(screen.getByText('You have nothing on this day.')).toBeTruthy();
  });
  it('explains an unassigned branch and allows retry', () => {
    mockError = Object.assign(new Error('Forbidden'), { code: 'BRANCH_SCOPE_UNASSIGNED' });
    const screen = render(<Schedule />);
    expect(screen.getByText(/Ask the owner or a manager to assign you to a branch/)).toBeTruthy();
    fireEvent.press(screen.getByText('Try again'));
    expect(mockRefetch).toHaveBeenCalled();
  });
});

describe('class roster', () => {
  it('disables attendance before start', () => {
    mockNow = Date.parse('2027-01-11T08:00:00Z');
    const screen = render(<ClassDetail />);
    const attended = screen.getByRole('button', { name: 'Mark Sam Example as came' });
    expect(attended).toBeDisabled();
    fireEvent.press(attended);
    expect(mockAttendance).not.toHaveBeenCalled();
    expect(screen.getByText('You can mark who came once the class has started.')).toBeTruthy();
  });
  it('shows another coach’s roster read-only', () => {
    mockIdentity.trainerId = 'trainer-b';
    const screen = render(<ClassDetail />);
    expect(screen.queryByRole('button', { name: 'Mark Sam Example as came' })).toBeNull();
    expect(screen.getByText('Only the coach of this class marks who came.')).toBeTruthy();
  });
  it('lets a trainer the gym allows to mark every class mark another coach’s class', () => {
    mockIdentity.trainerId = 'trainer-b';
    mockGrants = ['class:attendance'];
    const screen = render(<ClassDetail />);
    fireEvent.press(screen.getByRole('button', { name: 'Mark Sam Example as came' }));
    expect(mockAttendance).toHaveBeenLastCalledWith(
      { id: 'class-a', entries: [{ bookingId: 'booking-a', status: 'ATTENDED' }] },
      expect.any(Object),
    );
    expect(canMarkAttendance(mockClass, 'trainer-b', mockNow, true)).toBe(true);
  });
  it('marks everyone not yet marked as came in one request', () => {
    mockClass = {
      ...classFixture,
      roster: [
        classFixture.roster[0]!,
        { ...classFixture.roster[0]!, bookingId: 'booking-b', memberName: 'Ana Example' },
        {
          ...classFixture.roster[0]!,
          bookingId: 'booking-c',
          memberName: 'Gio Example',
          status: 'NO_SHOW',
        },
      ],
    };
    const screen = render(<ClassDetail />);
    fireEvent.press(screen.getByRole('button', { name: 'Everyone else came (2)' }));
    expect(mockAttendance).toHaveBeenLastCalledWith(
      {
        id: 'class-a',
        entries: [
          { bookingId: 'booking-a', status: 'ATTENDED' },
          { bookingId: 'booking-b', status: 'ATTENDED' },
        ],
      },
      expect.any(Object),
    );
  });
  it('marks each outcome and blocks writes while pending', () => {
    const screen = render(<ClassDetail />);
    fireEvent.press(screen.getByRole('button', { name: 'Mark Sam Example as came' }));
    expect(mockAttendance).toHaveBeenLastCalledWith(
      { id: 'class-a', entries: [{ bookingId: 'booking-a', status: 'ATTENDED' }] },
      expect.any(Object),
    );
    fireEvent.press(screen.getByRole('button', { name: 'Mark Sam Example as no show' }));
    expect(mockAttendance).toHaveBeenLastCalledWith(
      { id: 'class-a', entries: [{ bookingId: 'booking-a', status: 'NO_SHOW' }] },
      expect.any(Object),
    );
    mockMutationPending = true;
    screen.rerender(
      <ToastProvider>
        <ClassDetail />
      </ToastProvider>,
    );
    expect(screen.getByRole('button', { name: 'Mark Sam Example as came' })).toBeDisabled();
  });
  it('never marks a waitlisted member or a cancelled class', () => {
    mockClass = {
      ...classFixture,
      status: 'CANCELED',
      roster: [{ ...classFixture.roster[0]!, status: 'WAITLIST', waitlistPosition: 1 }],
    };
    const screen = render(<ClassDetail />);
    expect(screen.queryByRole('button', { name: 'Mark Sam Example as came' })).toBeNull();
    expect(canMarkAttendance(mockClass, 'trainer-a', mockNow)).toBe(false);
  });
});

describe('PT actions', () => {
  it.each([
    ['complete', 'BOOKED', 'Completed'],
    ['noShow', 'BOOKED', 'No show'],
    ['cancel', 'BOOKED', 'Cancel session'],
    ['reopen', 'COMPLETED', 'Undo'],
    ['reopen', 'NO_SHOW', 'Undo'],
  ] as const)('%s calls its mutation on %s', (action, status, label) => {
    mockParams = { id: 'slot-a', startsAt: slotFixture.startsAt };
    mockSlot.status = status;
    const screen = render(<SlotDetail />);
    fireEvent.press(screen.getByRole('button', { name: label }));
    if (action === 'cancel') {
      expect(mockChange).not.toHaveBeenCalled();
      // Select the confirmation control if the renderer also exposes the underlying screen.
      const buttons = screen.getAllByRole('button', { name: 'Cancel session' });
      fireEvent.press(buttons[buttons.length - 1]!);
    }
    expect(mockChange).toHaveBeenCalledWith({ id: 'slot-a', action }, expect.any(Object));
  });
  it('searches and books a member into a future open slot', () => {
    mockParams = { id: 'slot-a', startsAt: slotFixture.startsAt };
    mockSlot.status = 'OPEN';
    mockNow = Date.parse('2027-01-11T08:00:00Z');
    const screen = render(<SlotDetail />);
    fireEvent.press(screen.getByRole('button', { name: 'Book a member' }));
    fireEvent.changeText(screen.getByLabelText('Search members'), 'Sam');
    act(() => {
      jest.advanceTimersByTime(350);
    });
    fireEvent.press(screen.getByRole('button', { name: 'Book Sam Example' }));
    expect(mockBook).toHaveBeenCalledWith(
      { id: 'slot-a', memberId: 'member-a' },
      expect.any(Object),
    );
  });
  const PACK = {
    id: 'pack-a',
    serviceId: 'service-a',
    name: '10 sessions with Alex',
    totalCredits: 10,
    remainingCredits: 8,
    freeCredits: 7,
    expiresAt: null,
  };
  const openPicker = () => {
    mockParams = { id: 'slot-a', startsAt: slotFixture.startsAt };
    mockSlot.status = 'OPEN';
    mockNow = Date.parse('2027-01-11T08:00:00Z');
    const screen = render(<SlotDetail />);
    fireEvent.press(screen.getByRole('button', { name: 'Book a member' }));
    return screen;
  };
  it('offers the coach’s own clients before anything is typed, whatever their branch', () => {
    mockOwnClients = [{ memberId: 'member-far', name: 'Ana Far', packs: [] }];
    const screen = openPicker();
    fireEvent.press(screen.getByRole('button', { name: 'Book Ana Far' }));
    expect(mockBook).toHaveBeenCalledWith(
      { id: 'slot-a', memberId: 'member-far' },
      expect.any(Object),
    );
  });
  it('lists only members whose pack covers a pack slot, with the balance', () => {
    mockSlot.packOnly = true;
    mockOwnClients = [
      { memberId: 'holder', name: 'Ana Holder', packs: [PACK] },
      { memberId: 'none', name: 'Beka None', packs: [] },
      { memberId: 'held', name: 'Gio Held', packs: [{ ...PACK, freeCredits: 0 }] },
    ];
    const screen = openPicker();
    expect(screen.getByRole('button', { name: 'Book Ana Holder' })).toBeTruthy();
    expect(screen.getByText('8 of 10 left')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Book Beka None' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Book Gio Held' })).toBeNull();
    fireEvent.changeText(screen.getByLabelText('Search members'), 'Sam');
    act(() => {
      jest.advanceTimersByTime(350);
    });
    // The search would only offer members the API refuses.
    expect(screen.queryByRole('button', { name: 'Book Sam Example' })).toBeNull();
    expect(screen.getByText('No members match.')).toBeTruthy();
  });
  it('titles a personal-training slot from its trainer, not its stored name', () => {
    mockParams = { id: 'slot-a', startsAt: slotFixture.startsAt };
    mockSlot = { ...slotFixture, serviceType: 'PERSONAL_TRAINING', serviceName: 'Stored name' };
    const screen = render(<SlotDetail />);
    expect(screen.getByText(/Personal session.*Alex Coach/)).toBeTruthy();
    expect(screen.queryByText('Stored name')).toBeNull();
  });
  it('says so when nobody has a pack for the slot', () => {
    mockSlot.packOnly = true;
    expect(openPicker().getByText(/Nobody has a pack for this session yet/)).toBeTruthy();
  });
  it('takes a pack only for its service, with a free session, not lapsed by the start', () => {
    const slot = { serviceId: 'service-a', startsAt: slotFixture.startsAt, packOnly: true };
    expect(coveringPack([PACK], slot)).toBe(PACK);
    expect(coveringPack([{ ...PACK, serviceId: 'service-b' }], slot)).toBeNull();
    expect(coveringPack([{ ...PACK, expiresAt: '2027-01-11T10:00:00.000Z' }], slot)).toBeNull();
  });
  it('shows the pack and what is left on it as separate facts', () => {
    mockParams = { id: 'slot-a', startsAt: slotFixture.startsAt };
    mockSlot.pack = PACK;
    const screen = render(<SlotDetail />);
    expect(screen.getByText('10 sessions with Alex')).toBeTruthy();
    expect(screen.getByText('8 of 10')).toBeTruthy();
  });
  it('keeps another coach’s slot read-only', () => {
    mockParams = { id: 'slot-a', startsAt: slotFixture.startsAt };
    mockIdentity.staffId = 'staff-b';
    const screen = render(<SlotDetail />);
    expect(screen.getByText('This session belongs to another coach.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Completed' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Cancel session' })).toBeNull();
  });
  it('disallows complete and no-show before the slot starts', () => {
    mockParams = { id: 'slot-a', startsAt: slotFixture.startsAt };
    mockNow = Date.parse('2027-01-11T08:00:00Z');
    const screen = render(<SlotDetail />);
    expect(screen.queryByRole('button', { name: 'Completed' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'No show' })).toBeNull();
    expect(screen.getByText('You can mark it completed once it has started.')).toBeTruthy();
  });
});

describe('opening a slot', () => {
  it('takes the only service as chosen and validates date/time before posting', () => {
    const screen = render(<NewSlot />);
    fireEvent.press(screen.getByRole('button', { name: 'Open slot' }));
    // No time yet, so nothing is posted; the single service needs no tap.
    expect(mockOpen).not.toHaveBeenCalled();
    expect(screen.queryByText('Pick one of your services.')).toBeNull();
    fireEvent.press(screen.getByTestId('coach-new-slot-day-2027-01-12'));
    fireEvent.changeText(screen.getByLabelText('Start time'), '18:30');
    fireEvent.press(screen.getByRole('button', { name: 'Open slot' }));
    expect(mockOpen).toHaveBeenCalledWith(
      {
        serviceId: 'service-a',
        startsAt: new Date('2027-01-12T18:30:00').toISOString(),
        notes: '',
        packOnly: false,
      },
      expect.any(Object),
    );
  });
  it.each([
    ['2027-02-30', '10:00', 'coach.newSlot.dayInvalid'],
    ['2027-01-12', '24:00', 'coach.newSlot.timeInvalid'],
    ['2026-01-12', '18:30', 'coach.newSlot.timePast'],
  ])('rejects %s %s', (day, time, error) => {
    expect(validateSlot('service-a', day, time, mockNow).error).toBe(error);
  });
  it('asks for a service when none is chosen', () => {
    expect(validateSlot('', '2027-01-12', '18:30', mockNow).error).not.toBeNull();
  });
  it('explains no assigned services', () => {
    mockEmpty = true;
    const screen = render(<NewSlot />);
    expect(screen.getByText('No services yet')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Open slot' })).toBeNull();
  });
});

it('maps API class message refusals and slot codes to translated keys', () => {
  expect(scheduleErrorKey({ code: 'FORBIDDEN', message: 'NOT_YOUR_CLASS' })).toBe(
    'coach.class.attendance.notYoursError',
  );
  expect(scheduleErrorKey({ code: 'TRAINER_HAS_CLASS' })).toBe('coach.newSlot.errors.hasClass');
  expect(scheduleErrorKey({ code: 'PACK_REQUIRED' })).toBe('coach.slot.errors.packRequired');
});
it('uses a bounded day query for deep-linked slots', () => {
  const window = slotWindow(slotFixture.startsAt);
  expect(Date.parse(window.from)).toBeLessThanOrEqual(Date.parse(slotFixture.startsAt));
  expect(Date.parse(window.to)).toBeGreaterThan(Date.parse(slotFixture.startsAt));
});
