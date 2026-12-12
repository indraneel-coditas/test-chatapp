// Screen tests for client/src/App.jsx (the single chat-room screen).
//
// Expected contract the implementer must provide:
//   client/src/App.jsx  default-exports the App component.
//   client/src/api.js   exports async functions:
//       listRooms()    -> Promise<Array<{ id, name }>>
//       createRoom(name) -> Promise<{ id, name }>
//       joinRoom(id)   -> Promise<{ id, name }>
//   The screen (one page, no routing) must provide:
//       - a text input for the room name (label or placeholder mentioning the room name)
//       - a "Create" button
//       - the list of existing rooms on load, each with its name and a "Join" button
//       - after creation, the new room in the list without a manual refresh
//       - after joining, a joined state naming the joined room
//       - no create submission for empty/whitespace-only names
//
// The api module is mocked with a stateful fake backend, and global fetch
// is stubbed with the same fake, so both api-module and direct-fetch
// implementations exercise the same behaviour.
import { describe, test, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, within, cleanup, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import * as AppModule from './App.jsx';

const AppComponent =
  AppModule.default || AppModule.App || AppModule.ChatRoomScreen || AppModule.ChatRoom || AppModule.Home;

const { mockListRooms, mockCreateRoom, mockJoinRoom } = vi.hoisted(() => ({
  mockListRooms: vi.fn(),
  mockCreateRoom: vi.fn(),
  mockJoinRoom: vi.fn(),
}));

vi.mock('./api', () => ({
  listRooms: mockListRooms,
  fetchRooms: mockListRooms,
  getRooms: mockListRooms,
  loadRooms: mockListRooms,
  fetchChatRooms: mockListRooms,
  createRoom: mockCreateRoom,
  addRoom: mockCreateRoom,
  createChatRoom: mockCreateRoom,
  joinRoom: mockJoinRoom,
  joinChatRoom: mockJoinRoom,
  default: {
    listRooms: mockListRooms,
    fetchRooms: mockListRooms,
    getRooms: mockListRooms,
    createRoom: mockCreateRoom,
    addRoom: mockCreateRoom,
    createChatRoom: mockCreateRoom,
    joinRoom: mockJoinRoom,
    joinChatRoom: mockJoinRoom,
  },
}));

// --- Stateful fake backend shared by the api mock and the fetch stub ---
let serverRooms = [];
let nextId = 1000;
let fetchStub = null;

function fakeResponse(status, data) {
  const bodyText = JSON.stringify(data);
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => 'application/json' },
    json: async () => data,
    text: async () => bodyText,
  };
}

function parseBody(init) {
  if (!init || init.body == null) return {};
  if (typeof init.body === 'string') {
    try {
      return JSON.parse(init.body);
    } catch {
      return {};
    }
  }
  return {};
}

function installFetchStub() {
  fetchStub = vi.fn(async (url, init = {}) => {
    const path = String(url);
    const method = (init.method || 'GET').toUpperCase();
    const joinMatch = path.match(/\/api\/rooms\/([^/?#]+)\/join/);
    if (method === 'POST' && joinMatch) {
      const id = decodeURIComponent(joinMatch[1]);
      const found = serverRooms.find((room) => String(room.id) === id);
      if (!found) return fakeResponse(404, { error: 'Room not found' });
      return fakeResponse(200, found);
    }
    if (method === 'POST' && /\/api\/rooms(?:[/?#]|$)/.test(path)) {
      const body = parseBody(init);
      const rawName = body.name ?? body.roomName ?? '';
      const name = typeof rawName === 'string' ? rawName.trim() : rawName;
      if (!name) return fakeResponse(400, { error: 'Room name is required' });
      const room = { id: `room-${nextId++}`, name };
      serverRooms = [...serverRooms, room];
      return fakeResponse(201, room);
    }
    if (method === 'GET' && /\/api\/rooms(?:[/?#]|$)/.test(path)) {
      return fakeResponse(200, [...serverRooms]);
    }
    return fakeResponse(404, { error: 'Not found' });
  });
  globalThis.fetch = fetchStub;
}

function fetchCalls(predicate) {
  if (!fetchStub) return [];
  return fetchStub.mock.calls.filter(([url, init]) => predicate(String(url), init || {}));
}

function methodOf(init) {
  return ((init && init.method) || 'GET').toUpperCase();
}

function listingWasRequested() {
  if (mockListRooms.mock.calls.length > 0) return true;
  return fetchCalls((url, init) => methodOf(init) === 'GET' && /\/api\/rooms/.test(url)).length > 0;
}

function createWasCalledWithName(expectedName) {
  for (const [arg] of mockCreateRoom.mock.calls) {
    const raw = typeof arg === 'string' ? arg : arg?.name ?? arg?.roomName ?? '';
    if (typeof raw === 'string' && raw.trim() === expectedName) return true;
  }
  const posts = fetchCalls(
    (url, init) => methodOf(init) === 'POST' && /\/api\/rooms(?:[/?#]|$)/.test(url) && !/\/join/.test(url),
  );
  for (const [, init] of posts) {
    const body = parseBody(init);
    const raw = body.name ?? body.roomName ?? '';
    if (typeof raw === 'string' && raw.trim() === expectedName) return true;
  }
  return false;
}

function createCallCount() {
  const posts = fetchCalls(
    (url, init) => methodOf(init) === 'POST' && /\/api\/rooms(?:[/?#]|$)/.test(url) && !/\/join/.test(url),
  );
  return mockCreateRoom.mock.calls.length + posts.length;
}

function joinWasCalledWithId(expectedId) {
  for (const [arg] of mockJoinRoom.mock.calls) {
    if (String(arg) === String(expectedId)) return true;
    if (arg && typeof arg === 'object' && String(arg.id) === String(expectedId)) return true;
  }
  return (
    fetchCalls(
      (url, init) =>
        methodOf(init) === 'POST' && url.includes(`/api/rooms/${expectedId}/join`),
    ).length > 0
  );
}

// --- Screen queries ---
function getRoomNameInput() {
  const queries = [
    () => screen.getByLabelText(/room name/i),
    () => screen.getByPlaceholderText(/room name/i),
    () => screen.getByPlaceholderText(/room/i),
    () => screen.getByRole('textbox'),
  ];
  let lastError;
  for (const query of queries) {
    try {
      return query();
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError;
}

function getCreateButton() {
  return screen.getByRole('button', { name: /create/i });
}

function getJoinButtonFor(roomName) {
  const nameElements = screen.getAllByText(roomName);
  for (const element of nameElements) {
    let node = element;
    for (let depth = 0; node && depth < 6; depth += 1) {
      const buttons = within(node).queryAllByRole('button', { name: /join/i });
      if (buttons.length === 1) return buttons[0];
      node = node.parentElement;
    }
  }
  // Fallback: a single Join button anywhere on the screen.
  const allJoinButtons = screen.getAllByRole('button', { name: /join/i });
  if (allJoinButtons.length === 1) return allJoinButtons[0];
  throw new Error(`Could not find a Join button next to room "${roomName}"`);
}

async function expectJoinedStateNaming(roomName) {
  const joinedElement = await screen.findByText(/joined/i, undefined, { timeout: 3000 });
  // The joined indication should be associated with the room name: either the
  // joined element (or a nearby ancestor) contains the name, or the name now
  // appears both in the list and in the joined state.
  let node = joinedElement;
  let attachedToName = false;
  for (let depth = 0; node && depth < 3; depth += 1) {
    if (node.textContent && node.textContent.includes(roomName)) {
      attachedToName = true;
      break;
    }
    node = node.parentElement;
  }
  const nameOccurrences = screen.queryAllByText(new RegExp(roomName)).length;
  expect(
    attachedToName || nameOccurrences >= 2,
    `joined state must name the joined room "${roomName}"`,
  ).toBe(true);
}

beforeEach(() => {
  vi.resetAllMocks();
  serverRooms = [];
  nextId = 1000;

  mockListRooms.mockImplementation(async () => [...serverRooms]);
  mockCreateRoom.mockImplementation(async (arg) => {
    const raw = typeof arg === 'string' ? arg : arg?.name ?? arg?.roomName ?? '';
    const name = typeof raw === 'string' ? raw.trim() : raw;
    const room = { id: `room-${nextId++}`, name };
    serverRooms = [...serverRooms, room];
    return room;
  });
  mockJoinRoom.mockImplementation(async (arg) => {
    const id = arg && typeof arg === 'object' ? arg.id : arg;
    const found = serverRooms.find(
      (room) => String(room.id) === String(id) || room.name === String(id),
    );
    if (!found) throw new Error(`Room not found: ${String(id)}`);
    return found;
  });

  installFetchStub();
});

afterEach(() => {
  cleanup();
});

function renderApp() {
  expect(AppComponent, 'client/src/App.jsx must export the App component (default or named)').toBeTruthy();
  return render(<AppComponent />);
}

describe('chat room screen', () => {
  test('shows the list of existing chat rooms on load (FR-02)', async () => {
    serverRooms = [
      { id: '1', name: 'General' },
      { id: '2', name: 'Random' },
    ];
    renderApp();

    expect(await screen.findByText('General', undefined, { timeout: 3000 })).toBeInTheDocument();
    expect(screen.getByText('Random')).toBeInTheDocument();
    expect(listingWasRequested(), 'screen must request the room list on load').toBe(true);

    const joinButtons = screen.getAllByRole('button', { name: /join/i });
    expect(joinButtons.length).toBe(2);
  });

  test('entering a name and selecting Create adds the room to the list without a refresh (FR-01, FR-04)', async () => {
    serverRooms = [{ id: '1', name: 'General' }];
    const user = userEvent.setup();
    renderApp();

    expect(await screen.findByText('General', undefined, { timeout: 3000 })).toBeInTheDocument();

    const input = getRoomNameInput();
    await user.type(input, '  New Room  ');

    await user.click(getCreateButton());

    // The new room appears on screen straight away (no manual refresh).
    expect(await screen.findByText('New Room', undefined, { timeout: 3000 })).toBeInTheDocument();
    expect(
      createWasCalledWithName('New Room'),
      'Create must send the entered room name to the backend',
    ).toBe(true);
    expect(screen.getByText('General')).toBeInTheDocument();

    // It also has a Join button, like every room in the list.
    expect(getJoinButtonFor('New Room')).toBeInTheDocument();
  });

  test('selecting Join for a room calls the join API and shows the joined room (FR-03)', async () => {
    serverRooms = [
      { id: '1', name: 'General' },
      { id: '2', name: 'Random' },
    ];
    const user = userEvent.setup();
    renderApp();

    expect(await screen.findByText('Random', undefined, { timeout: 3000 })).toBeInTheDocument();

    await user.click(getJoinButtonFor('Random'));

    await waitFor(() => {
      expect(joinWasCalledWithId('2'), 'Join must call the join endpoint for that room').toBe(true);
    });
    await expectJoinedStateNaming('Random');
  });

  test('selecting Create with an empty name does not call the create API', async () => {
    serverRooms = [];
    const user = userEvent.setup();
    renderApp();

    // Wait for the initial load so the screen is interactive.
    await waitFor(() => {
      expect(listingWasRequested()).toBe(true);
    });

    await user.click(getCreateButton());
    expect(createCallCount()).toBe(0);

    const input = getRoomNameInput();
    await user.type(input, '   ');
    await user.click(getCreateButton());
    expect(createCallCount()).toBe(0);
  });
});
