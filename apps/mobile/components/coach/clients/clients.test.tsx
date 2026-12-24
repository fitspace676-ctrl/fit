import { fireEvent, waitFor } from '@testing-library/react-native';
import { Linking, RefreshControl } from 'react-native';
import { onlineManager } from '@tanstack/react-query';
import type { GetMemberResponse } from '@fit/types';
import ClientsScreen from '../../../app/coach/clients/index';
import MemberScreen from '../../../app/coach/clients/[id]';
import { renderApp } from '../../../test-support/render';
import { ApiError } from '../../../lib/http/api-error';

jest.setTimeout(30_000);
const mockPush = jest.fn();
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: mockPush, replace: jest.fn(), back: jest.fn(), canGoBack: () => true }),
  useLocalSearchParams: () => ({ id: 'member_1' }),
}));
jest.mock('../../../hooks/useActiveGym', () => ({ useGymId: () => 'gym_1' }));
const mockIdentity = jest.fn();
const mockClients = jest.fn();
const mockSearch = jest.fn();
const mockMember = jest.fn();
const mockNote = jest.fn();
const mockOwn = jest.fn();
const mockOwnSessions = jest.fn();
jest.mock('../../../lib/api/coach', () => ({
  getMyCoach: () => mockIdentity() as unknown,
  listCoachClients: (input: unknown) => mockClients(input) as unknown,
  listOwnClients: () => mockOwn() as unknown,
  getOwnClientSessions: (input: unknown) => mockOwnSessions(input) as unknown,
  searchMembers: (input: unknown) => mockSearch(input) as unknown,
  getMember: (input: unknown) => mockMember(input) as unknown,
  addMemberNote: (input: unknown) => mockNote(input) as unknown,
}));

// Invented data. Monetary values are deliberately distinctive, including nested
// plan fields and the merged activity timeline that could otherwise leak them.
const MEMBER = {
  id: 'member_1',
  name: 'Ana Example',
  photoUrl: null,
  email: 'ana@example.test',
  phone: '+995 555 00 00 01',
  status: 'ACTIVE',
  kind: 'MEMBER',
  currentPlans: [],
  currentPlan: {
    subscriptionId: 'sub_1',
    name: 'Training plan',
    status: 'ACTIVE',
    currentPeriodStart: '2026-01-01T00:00:00Z',
    currentPeriodEnd: '2099-12-31T00:00:00Z',
    periodEnded: false,
    upcoming: false,
    priceAmount: 87654321,
    currency: 'SECRET_CURRENCY',
  },
  bookings: [
    { id: 'future', title: 'Future yoga', startsAt: '2099-06-01T10:00:00Z', status: 'CONFIRMED' },
    { id: 'past', title: 'Past pilates', startsAt: '2020-06-01T10:00:00Z', status: 'ATTENDED' },
  ],
  medicalNotes: 'Avoid high-impact movements',
  notes: [
    {
      id: 'note_1',
      body: 'Prefers mornings',
      author: 'Coach Example',
      createdAt: '2026-01-01T10:00:00Z',
      authorRole: 'TRAINER',
    },
  ],
  payments: [{ id: 'pay_1', amount: 76543210, status: 'PAYMENT_SECRET', paidAt: '2026-01-01' }],
  invoices: [{ number: 'INVOICE_SECRET', amount: 65432109, currency: 'SECRET_CURRENCY' }],
  purchases: [{ items: [{ label: 'PURCHASE_SECRET', qty: 1 }], total: 54321098 }],
  lifetimeValue: 43210987,
  outstanding: { amount: 32109876, currency: 'SECRET_CURRENCY' },
  nextBillingAt: 'NEXT_BILLING_SECRET',
  billingState: 'BILLING_SECRET',
  recentActivity: [{ kind: 'payment', title: 'ACTIVITY_MONEY_SECRET', detail: '21098765' }],
  plan: { priceAmount: 10987654 },
} as unknown as GetMemberResponse;

beforeEach(() => {
  jest.clearAllMocks();
  for (const mock of [
    mockIdentity,
    mockClients,
    mockSearch,
    mockMember,
    mockNote,
    mockOwn,
    mockOwnSessions,
  ])
    mock.mockReset();
  mockOwn.mockResolvedValue({ clients: [] });
  mockOwnSessions.mockResolvedValue({ packs: [], sessions: [] });
  onlineManager.setOnline(true);
  mockIdentity.mockResolvedValue({ trainerId: 'trainer_1', staffId: 'staff_1' });
  mockClients.mockResolvedValue({
    clients: [
      {
        memberId: 'member_1',
        name: 'Ana Example',
        sessionCount: 3,
        nextSessionAt: '2099-06-01T10:00:00Z',
      },
    ],
    totalSessions: 3,
  });
  mockSearch.mockResolvedValue({ data: [], total: 0, page: 1, limit: 20 });
  mockMember.mockResolvedValue(MEMBER);
  mockNote.mockResolvedValue({
    ...MEMBER,
    notes: [
      ...MEMBER.notes,
      {
        id: 'note_2',
        body: 'New coaching note',
        author: 'Coach Example',
        createdAt: '2026-01-02T10:00:00Z',
      },
    ],
  });
});
afterEach(() => {
  jest.restoreAllMocks();
});

type Rendered = string | { children?: Rendered[] | null } | Rendered[] | null;

/** Every text node under `node`, in order. */
function visibleText(node: Rendered): string[] {
  if (node === null) return [];
  if (typeof node === 'string') return [node];
  if (Array.isArray(node)) return node.flatMap(visibleText);
  return (node.children ?? []).flatMap(visibleText);
}

/** The note box's text. The test id sits on the field's wrapper, so find the input itself. */
function noteValue(screen: {
  getByPlaceholderText: (text: string) => { props: { value?: string } };
}) {
  return screen.getByPlaceholderText('What should the team know?').props.value;
}

it('lists PT clients, counts, next session and opens the member in this stack', async () => {
  const screen = renderApp(<ClientsScreen />, { locale: 'en' });
  expect(await screen.findByText('3 sessions')).toBeTruthy();
  expect(screen.getByText(/^Next /)).toBeTruthy();
  fireEvent.press(screen.getByLabelText('Open Ana Example'));
  expect(mockPush).toHaveBeenCalledWith({
    pathname: '/coach/clients/[id]',
    params: { id: 'member_1' },
  });
  expect(mockClients).toHaveBeenCalledWith({ trainerId: 'trainer_1' });
});

const PACK = {
  id: 'pack_1',
  serviceId: 'service_1',
  name: '10 sessions with Coach',
  totalCredits: 10,
  remainingCredits: 8,
  freeCredits: 7,
  expiresAt: null,
};

it('lists a pack holder who has not booked yet as a client', async () => {
  mockOwn.mockResolvedValue({
    clients: [
      { memberId: 'member_1', name: 'Ana Example', packs: [PACK] },
      { memberId: 'member_2', name: 'Beka Example', packs: [PACK] },
      { memberId: 'member_3', name: 'Gio Example', packs: [] },
    ],
  });
  const screen = renderApp(<ClientsScreen />, { locale: 'en' });
  expect(await screen.findByLabelText('Open Beka Example')).toBeTruthy();
  expect(screen.getAllByLabelText('Open Ana Example')).toHaveLength(1);
  expect(screen.queryByLabelText('Open Gio Example')).toBeNull();
});

it('shows a client’s packs and sessions with the coach, and opens one to mark it', async () => {
  const session = { serviceName: 'Personal training', invoice: { amount: 76543210 } };
  mockOwnSessions.mockResolvedValue({
    packs: [PACK],
    sessions: [
      {
        ...session,
        id: 'ahead',
        startsAt: '2099-06-01T10:00:00Z',
        endsAt: '2099-06-01T11:00:00Z',
        status: 'BOOKED',
      },
      {
        ...session,
        id: 'late',
        startsAt: '2020-06-01T10:00:00Z',
        endsAt: '2020-06-01T11:00:00Z',
        status: 'BOOKED',
      },
    ],
  });
  const screen = renderApp(<MemberScreen />, { locale: 'en' });
  expect(await screen.findByText('8 of 10 left')).toBeTruthy();
  expect(mockOwnSessions).toHaveBeenCalledWith({ memberId: 'member_1' });
  expect(screen.getByLabelText(/Personal training, To mark$/)).toBeTruthy();
  expect(screen.queryByText(/76543210/)).toBeNull();
  fireEvent.press(screen.getByTestId('coach-client-session-late'));
  expect(mockPush).toHaveBeenCalledWith({
    pathname: '/coach/schedule/slot/[id]',
    params: { id: 'late', startsAt: '2020-06-01T10:00:00Z' },
  });
});

it('shows the empty PT roster and a search hint without fetching a blank search', async () => {
  mockClients.mockResolvedValue({ clients: [], totalSessions: 0 });
  const screen = renderApp(<ClientsScreen />, { locale: 'en' });
  expect(await screen.findByText('Members who book a session with you appear here.')).toBeTruthy();
  expect(screen.getByText("Type at least 2 letters to search the gym's members.")).toBeTruthy();
  expect(mockSearch).not.toHaveBeenCalled();
});

it('debounces search, pages results, and resets the page for a changed term', async () => {
  mockSearch.mockImplementation((input: { search: string; page: number }) =>
    Promise.resolve({
      data: [{ id: `result_${input.page}`, name: `${input.search} result ${input.page}` }],
      total: 21,
      page: input.page,
      limit: 20,
    }),
  );
  const screen = renderApp(<ClientsScreen />, { locale: 'en' });
  await screen.findByText('3 sessions');
  fireEvent.changeText(screen.getByTestId('coach-member-search'), 'An');
  fireEvent.changeText(screen.getByTestId('coach-member-search'), 'Ana');
  expect(mockSearch).not.toHaveBeenCalled();
  expect(await screen.findByText('Ana result 1')).toBeTruthy();
  expect(mockSearch).toHaveBeenCalledTimes(1);
  fireEvent.press(screen.getByText('Next results'));
  expect(await screen.findByText('Ana result 2')).toBeTruthy();
  expect(mockSearch).toHaveBeenLastCalledWith({ search: 'Ana', limit: 20, page: 2 });
  fireEvent.changeText(screen.getByTestId('coach-member-search'), 'Nino');
  expect(screen.queryByText('Ana result 2')).toBeNull();
  expect(await screen.findByText('Nino result 1')).toBeTruthy();
  fireEvent.changeText(screen.getByTestId('coach-member-search'), '');
  expect(screen.queryByText('Nino result 1')).toBeNull();
});

it('shows no matches', async () => {
  const screen = renderApp(<ClientsScreen />, { locale: 'en' });
  fireEvent.changeText(screen.getByTestId('coach-member-search'), 'Nobody');
  expect(await screen.findByText('No members match.')).toBeTruthy();
});

it('explains a branch refusal and retries the failed client request', async () => {
  mockClients.mockRejectedValueOnce(new ApiError({ status: 403, code: 'BRANCH_SCOPE_UNASSIGNED' }));
  const screen = renderApp(<ClientsScreen />, { locale: 'en' });
  expect(await screen.findByText('No branch assigned yet')).toBeTruthy();
  fireEvent.press(screen.getByText('Try again'));
  expect(await screen.findByText('3 sessions')).toBeTruthy();
});

it('renders contact, plan period, upcoming/recent classes, medical and staff notes', async () => {
  const screen = renderApp(<MemberScreen />, { locale: 'en' });
  expect(await screen.findByText('Ana Example')).toBeTruthy();
  for (const text of [
    'Training plan',
    'Upcoming classes',
    'Recent classes',
    'Future yoga',
    'Past pilates',
    'Avoid high-impact movements',
    'Prefers mornings',
  ])
    expect(screen.getByText(text)).toBeTruthy();
  expect(screen.getByText(/^Until /)).toBeTruthy();
  const link = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
  fireEvent.press(screen.getByTestId('coach-member-call'));
  expect(link).toHaveBeenCalledWith('tel:+995555000001');
  fireEvent.press(screen.getByTestId('coach-member-email'));
  expect(link).toHaveBeenCalledWith('mailto:ana%40example.test');
});

it('never renders financial fields, including nested plan and activity data', async () => {
  const screen = renderApp(<MemberScreen />, { locale: 'en' });
  await screen.findByText('Ana Example');
  // What the trainer can read: every text node on the screen. Props are left out,
  // because a context prop carries the query cache, and with it the raw response.
  const rendered = visibleText(screen.toJSON()).join('\n');
  for (const secret of [
    '87654321',
    '76543210',
    '65432109',
    '54321098',
    '43210987',
    '32109876',
    '21098765',
    '10987654',
    'SECRET_CURRENCY',
    'PAYMENT_SECRET',
    'INVOICE_SECRET',
    'PURCHASE_SECRET',
    'NEXT_BILLING_SECRET',
    'BILLING_SECRET',
    'ACTIVITY_MONEY_SECRET',
  ]) {
    expect(rendered).not.toContain(secret);
  }
  for (const label of [
    'Payments',
    'Invoices',
    'Purchases',
    'Lifetime value',
    'Outstanding',
    'Price',
  ]) {
    expect(screen.queryByText(label)).toBeNull();
  }
});

it('saves a trimmed note and renders the mutation response from the member cache', async () => {
  const screen = renderApp(<MemberScreen />, { locale: 'en' });
  await screen.findByText('Ana Example');
  fireEvent.changeText(screen.getByTestId('coach-member-note'), '  New coaching note  ');
  fireEvent.press(screen.getByTestId('coach-member-save-note'));
  await waitFor(() =>
    expect(mockNote).toHaveBeenCalledWith({ id: 'member_1', body: 'New coaching note' }),
  );
  expect(await screen.findByText('New coaching note')).toBeTruthy();
  expect(screen.getByText('Note saved')).toBeTruthy();
  expect(noteValue(screen)).toBe('');
});

it('keeps an unsuccessful note draft for retry and never submits whitespace', async () => {
  mockNote.mockRejectedValueOnce(new Error('offline'));
  const screen = renderApp(<MemberScreen />, { locale: 'en' });
  await screen.findByText('Ana Example');
  fireEvent.changeText(screen.getByTestId('coach-member-note'), '   ');
  fireEvent.press(screen.getByTestId('coach-member-save-note'));
  expect(mockNote).not.toHaveBeenCalled();
  fireEvent.changeText(screen.getByTestId('coach-member-note'), 'New coaching note');
  fireEvent.press(screen.getByTestId('coach-member-save-note'));
  expect(await screen.findByText('Could not save the note. Try again.')).toBeTruthy();
  expect(noteValue(screen)).toBe('New coaching note');
  fireEvent.press(screen.getByTestId('coach-member-save-note'));
  expect(await screen.findByText('Note saved')).toBeTruthy();
});

it('shows member not found separately from a branch refusal', async () => {
  mockMember.mockRejectedValue(new ApiError({ status: 404 }));
  const screen = renderApp(<MemberScreen />, { locale: 'en' });
  expect(await screen.findByText('Member not found')).toBeTruthy();
  expect(screen.queryByTestId('coach-member-note')).toBeNull();
});

it('shows member not found for the code the members API actually sends', async () => {
  mockMember.mockRejectedValue(new ApiError({ status: 404, code: 'MEMBER_NOT_FOUND' }));
  const screen = renderApp(<MemberScreen />, { locale: 'en' });
  expect(await screen.findByText('Member not found')).toBeTruthy();
  expect(screen.queryByText('Could not load this. Try again.')).toBeNull();
});

it('explains a member-page branch refusal', async () => {
  mockMember.mockRejectedValue(new ApiError({ status: 403, code: 'BRANCH_SCOPE_UNASSIGNED' }));
  const screen = renderApp(<MemberScreen />, { locale: 'en' });
  expect(await screen.findByText('No branch assigned yet')).toBeTruthy();
  expect(screen.queryByTestId('coach-member-note')).toBeNull();
});

it('renders Georgian copy and empty member sections', async () => {
  mockMember.mockResolvedValue({
    ...MEMBER,
    currentPlan: null,
    bookings: [],
    notes: [],
    medicalNotes: null,
  });
  const screen = renderApp(<MemberScreen />, { locale: 'ka' });
  await screen.findByText('Ana Example');
  expect(screen.getByText('ბოლო კლასები')).toBeTruthy();
  expect(screen.queryByText('Recent classes')).toBeNull();
  expect(screen.queryByText('Avoid high-impact movements')).toBeNull();
});

it('keeps loading visible while a member request is pending', () => {
  mockMember.mockReturnValue(new Promise(() => undefined));
  const screen = renderApp(<MemberScreen />, { locale: 'en' });
  expect(screen.getByLabelText('Loading…')).toBeTruthy();
  expect(screen.queryByTestId('coach-member-note')).toBeNull();
});

it('retries a failed search without changing the search text', async () => {
  mockSearch.mockRejectedValueOnce(new Error('offline'));
  const screen = renderApp(<ClientsScreen />, { locale: 'en' });
  fireEvent.changeText(screen.getByTestId('coach-member-search'), 'Ana');
  expect(await screen.findByText('Could not load this. Try again.')).toBeTruthy();
  fireEvent.press(screen.getByText('Try again'));
  expect(await screen.findByText('No members match.')).toBeTruthy();
  expect(mockSearch).toHaveBeenLastCalledWith({ search: 'Ana', limit: 20, page: 1 });
});

it('refreshes member data on pull-to-refresh', async () => {
  const screen = renderApp(<MemberScreen />, { locale: 'en' });
  await screen.findByText('Ana Example');
  mockMember.mockResolvedValue({ ...MEMBER, medicalNotes: 'Updated exercise guidance' });
  fireEvent(screen.UNSAFE_getByType(RefreshControl), 'refresh');
  expect(await screen.findByText('Updated exercise guidance')).toBeTruthy();
});
