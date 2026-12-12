// Screen tests for client/src/App.jsx (login gate + chat rooms + live chat).
//
// Expected contract the implementer must provide:
//   client/src/App.jsx  default-exports the App component.
//   Session: the signed-in user is stored in sessionStorage under the key
//     'user' as JSON { id, username }, e.g. sessionStorage.setItem('user',
//     JSON.stringify({ id, username })). Reloading the tab must keep the user.
//     The header shows "Signed in as <name>" and a "Change user" button;
//     Change user clears sessionStorage 'user' and returns to the login form.
//   Login screen (no stored user): only a username input (label or
//     placeholder mentioning "username") and a sign-in button labelled
//     e.g. "Sign in" / "Log in" / "Login". No room/chat controls.
//   client/src/api.js exports (aliases accepted, first match wins):
//       listRooms()    -> Promise<Array<{ id, name }>>(GET /api/rooms)
//       createRoom(name) -> Promise<{ id, name }>
//       joinRoom(id)   -> Promise<{ id, name }>
//       login(username) | loginUser | createOrLoginUser | createUser | signIn
//                    -> Promise<{ id, username }> (POST /api/users)
//       listMessages(roomId) | getMessages | fetchMessages | loadMessages
//                    -> Promise<Array<message>> (GET .../messages)
//       sendMessage(roomId, text, userId) | postMessage | createMessage
//                    -> Promise<message> (POST .../messages, X-User-Id header)
//       a subscribe helper (subscribeToRoomEvents / subscribeToMessages /
//       onRoomMessages / connectToRoomEvents / ...) OR direct use of the
//       global EventSource against GET /api/rooms/:id/events.
//   Lobby (unchanged from FR-01..04): room-name input + Create button, list
//     of existing rooms each with Join, "Room name is required" alert for
//     empty names, list refreshed live (~1s polling is fine).
//   Chat view (after Join): keeps the role="status" "You have joined <room>"
//     element, shows messages (sender, text, time; own messages styled
//     differently), a message input (label/placeholder mentioning "message"),
//     a "Send" button (Enter also sends) and a "Leave room" button.
//     Leaving closes the SSE stream and returns to the lobby.
//
// The default (beforeEach) state seeds a signed-in "alice" in sessionStorage
// so the original FR-01..FR-04 tests exercise the lobby exactly as before.
// New tests clear/seed sessionStorage explicitly. The api module is mocked
// with a stateful fake backend and global fetch/EventSource are stubbed with
// the same fake, so api-module, direct-fetch, subscribe-helper and direct-
// EventSource implementations all exercise the same behaviour. The fake
// send path also broadcasts the new message to subscribed fake EventSources
// (as the real server does), so duplicate optimistic+SSE rendering fails.
import { describe, test, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, within, cleanup, waitFor, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import * as AppModule from './App.jsx';

const AppComponent =
  AppModule.default || AppModule.App || AppModule.ChatRoomScreen || AppModule.ChatRoom || AppModule.Home;

const USERNAME_RE = /^[A-Za-z0-9_-]{1,20}$/;
const SESSION_KEY = 'user';

const {
  mockListRooms,
  mockCreateRoom,
  mockJoinRoom,
  mockLogin,
  mockListMessages,
  mockSendMessage,
  mockSubscribe,
} = vi.hoisted(() => ({
  mockListRooms: vi.fn(),
  mockCreateRoom: vi.fn(),
  mockJoinRoom: vi.fn(),
  mockLogin: vi.fn(),
  mockListMessages: vi.fn(),
  mockSendMessage: vi.fn(),
  mockSubscribe: vi.fn(),
}));

vi.mock('./api', () => {
  const api = {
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
    login: mockLogin,
    loginUser: mockLogin,
    createOrLoginUser: mockLogin,
    createOrGetUser: mockLogin,
    getOrCreateUser: mockLogin,
    createUser: mockLogin,
    signIn: mockLogin,
    authenticate: mockLogin,
    postUser: mockLogin,
    upsertUser: mockLogin,
    listMessages: mockListMessages,
    getMessages: mockListMessages,
    fetchMessages: mockListMessages,
    loadMessages: mockListMessages,
    listRoomMessages: mockListMessages,
    getRoomMessages: mockListMessages,
    fetchRoomMessages: mockListMessages,
    sendMessage: mockSendMessage,
    postMessage: mockSendMessage,
    createMessage: mockSendMessage,
    sendRoomMessage: mockSendMessage,
    postRoomMessage: mockSendMessage,
    addMessage: mockSendMessage,
    subscribeToRoomEvents: mockSubscribe,
    subscribeToMessages: mockSubscribe,
    subscribeToRoomMessages: mockSubscribe,
    onRoomMessages: mockSubscribe,
    onMessages: mockSubscribe,
    connectToRoomEvents: mockSubscribe,
    openEventStream: mockSubscribe,
    subscribe: mockSubscribe,
    roomEvents: mockSubscribe,
    events: mockSubscribe,
  };
  return { ...api, default: api };
});

// --- Stateful fake backend shared by the api mock, fetch stub and SSE stub ---
let serverRooms = [];
let serverUsers = new Map(); // lowercased username -> { id, username }
let serverMessages = {}; // roomId (string) -> [message]
let nextId = 1000;
let nextUserId = 0;
let nextMessageId = 0;
let fetchStub = null;
let eventSources = [];
let subscribeHandles = [];
let defaultAlice = null;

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

function headerValue(init, name) {
  const headers = init?.headers;
  if (!headers) return undefined;
  if (typeof headers.get === 'function') return headers.get(name) ?? undefined;
  if (Array.isArray(headers)) {
    const entry = headers.find(([key]) => String(key).toLowerCase() === name.toLowerCase());
    return entry ? entry[1] : undefined;
  }
  for (const key of Object.keys(headers)) {
    if (key.toLowerCase() === name.toLowerCase()) return headers[key];
  }
  return undefined;
}

function loginFake(rawUsername) {
  if (typeof rawUsername !== 'string') {
    const error = new Error('Invalid username');
    error.status = 400;
    throw error;
  }
  const username = rawUsername.trim();
  if (!USERNAME_RE.test(username)) {
    const error = new Error('Invalid username');
    error.status = 400;
    throw error;
  }
  const key = username.toLowerCase();
  const existing = serverUsers.get(key);
  if (existing) return { user: { ...existing }, isNew: false };
  nextUserId += 1;
  const user = { id: `user-${nextUserId}`, username };
  serverUsers.set(key, user);
  return { user: { ...user }, isNew: true };
}

function findUserById(id) {
  if (id === undefined || id === null) return null;
  for (const user of serverUsers.values()) {
    if (String(user.id) === String(id)) return user;
  }
  return null;
}

class FakeEventSource {
  constructor(url) {
    this.url = String(url);
    this.onmessage = null;
    this.onerror = null;
    this.listeners = {};
    this.closed = false;
    this.readyState = 1;
    eventSources.push(this);
  }

  addEventListener(type, callback) {
    if (!this.listeners[type]) this.listeners[type] = [];
    this.listeners[type].push(callback);
  }

  removeEventListener(type, callback) {
    if (this.listeners[type]) {
      this.listeners[type] = this.listeners[type].filter((cb) => cb !== callback);
    }
  }

  close() {
    this.closed = true;
    this.readyState = 2;
  }

  emit(message) {
    const event = { data: JSON.stringify(message), type: 'message' };
    if (typeof this.onmessage === 'function') this.onmessage(event);
    for (const callback of [...(this.listeners.message || [])]) callback(event);
  }
}

function broadcastMessage(roomId, message) {
  const needle = `/rooms/${roomId}/events`;
  const encodedNeedle = `/rooms/${encodeURIComponent(roomId)}/events`;
  for (const source of [...eventSources]) {
    if (source.closed) continue;
    if (source.url.includes(needle) || source.url.includes(encodedNeedle)) {
      source.emit(message);
    }
  }
}

function roomIdFromArgs(args) {
  for (const arg of args) {
    if (typeof arg === 'string' && arg) return arg;
    if (arg && typeof arg === 'object') {
      const id = arg.roomId ?? arg.room_id ?? arg.id;
      if (id !== undefined && id !== null) return String(id);
    }
  }
  return null;
}

function parseSendArgs(args) {
  let roomId = null;
  let text = null;
  let userId = null;
  const strings = [];
  for (const arg of args) {
    if (typeof arg === 'string') {
      strings.push(arg);
    } else if (arg && typeof arg === 'object') {
      if (arg.roomId !== undefined) roomId = String(arg.roomId);
      if (arg.room_id !== undefined) roomId = String(arg.room_id);
      if (arg.text !== undefined) text = arg.text;
      if (arg.message !== undefined && typeof arg.message === 'string') text = arg.message;
      if (arg.content !== undefined) text = arg.content;
      if (arg.userId !== undefined) userId = String(arg.userId);
      if (arg.user_id !== undefined) userId = String(arg.user_id);
      if (arg.user && typeof arg.user === 'object' && arg.user.id !== undefined) {
        userId = String(arg.user.id);
      }
    }
  }
  const knownRoom = strings.find((s) => serverRooms.some((r) => String(r.id) === s));
  const knownUser = strings.find((s) => findUserById(s));
  if (knownRoom !== undefined && roomId === null) roomId = knownRoom;
  if (knownUser !== undefined && userId === null) userId = knownUser;
  const rest = strings.filter((s) => s !== roomId && s !== userId);
  if (text === null && rest.length > 0) {
    // Canonical (roomId, text, userId) leaves just [text]; the swapped
    // (roomId, userId, text) shape is handled by knownUser above.
    text = rest[rest.length - 1];
    if (userId === null && strings.length >= 3) {
      const maybeUser = strings.find((s) => s !== roomId && s !== text);
      if (maybeUser !== undefined) userId = maybeUser;
    }
  }
  return { roomId, text, userId };
}

function createMessageFake(roomId, text, userId) {
  const room = serverRooms.find((r) => String(r.id) === String(roomId));
  if (!room) {
    const error = new Error('Room not found');
    error.status = 404;
    throw error;
  }
  const user = findUserById(userId);
  if (!user) {
    const error = new Error('Unauthorized');
    error.status = 401;
    throw error;
  }
  if (typeof text !== 'string' || !text.trim() || text.length > 500) {
    const error = new Error('Invalid message');
    error.status = 400;
    throw error;
  }
  nextMessageId += 1;
  const message = {
    id: `msg-${nextMessageId}`,
    roomId: String(room.id),
    userId: String(user.id),
    username: user.username,
    text,
    createdAt: new Date().toISOString(),
  };
  const key = String(room.id);
  serverMessages[key] = [...(serverMessages[key] || []), message];
  // Mimic the server: every subscriber in the room (sender included) gets
  // an SSE copy of the stored message, with the same id we return below.
  broadcastMessage(room.id, message);
  return message;
}

function installFetchStub() {
  fetchStub = vi.fn(async (url, init = {}) => {
    const path = String(url);
    const method = (init.method || 'GET').toUpperCase();

    if (method === 'POST' && /\/api\/users(?:[/?#]|$)/.test(path)) {
      const body = parseBody(init);
      try {
        const { user, isNew } = loginFake(body.username);
        return fakeResponse(isNew ? 201 : 200, user);
      } catch {
        return fakeResponse(400, { error: 'Invalid username' });
      }
    }

    const messagesMatch = path.match(/\/api\/rooms\/([^/?#]+)\/messages/);
    if (messagesMatch) {
      const roomId = decodeURIComponent(messagesMatch[1]);
      const room = serverRooms.find((r) => String(r.id) === roomId);
      if (!room) return fakeResponse(404, { error: 'Room not found' });
      if (method === 'GET') {
        return fakeResponse(200, [...(serverMessages[String(room.id)] || [])]);
      }
      if (method === 'POST') {
        const body = parseBody(init);
        try {
          const message = createMessageFake(room.id, body.text, headerValue(init, 'X-User-Id'));
          return fakeResponse(201, message);
        } catch (error) {
          return fakeResponse(error.status || 400, { error: error.message });
        }
      }
    }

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
    (url, init) => methodOf(init) === 'POST' && /\/api\/rooms(?:[/?#]|$)/.test(url) && !/\/join/.test(url) && !/\/messages/.test(url),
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
    (url, init) => methodOf(init) === 'POST' && /\/api\/rooms(?:[/?#]|$)/.test(url) && !/\/join/.test(url) && !/\/messages/.test(url),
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

function messagePostCallCount() {
  const posts = fetchCalls(
    (url, init) => methodOf(init) === 'POST' && /\/messages/.test(url),
  );
  return mockSendMessage.mock.calls.length + posts.length;
}

function loginWasCalled() {
  if (mockLogin.mock.calls.length > 0) return true;
  return fetchCalls((url, init) => methodOf(init) === 'POST' && /\/api\/users/.test(url)).length > 0;
}

// --- Session helpers ---
function seedSessionUser(user) {
  window.sessionStorage.setItem(SESSION_KEY, JSON.stringify({ id: user.id, username: user.username }));
}

function clearSessionUser() {
  window.sessionStorage.clear();
}

function storedUser() {
  const raw = window.sessionStorage.getItem(SESSION_KEY);
  if (raw) {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') return parsed;
    } catch {
      return { username: raw };
    }
  }
  for (let i = 0; i < window.sessionStorage.length; i += 1) {
    const key = window.sessionStorage.key(i);
    try {
      const parsed = JSON.parse(window.sessionStorage.getItem(key));
      if (parsed && typeof parsed === 'object' && parsed.username) return parsed;
    } catch {
      /* ignore */
    }
  }
  return null;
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

function getUsernameInput() {
  const queries = [
    () => screen.getByLabelText(/username/i),
    () => screen.getByPlaceholderText(/username/i),
    () => screen.getByLabelText(/user name/i),
    () => screen.getByPlaceholderText(/user name/i),
  ];
  let lastError;
  for (const query of queries) {
    try {
      return query();
    } catch (error) {
      lastError = error;
    }
  }
  // Fallback: the only textbox on the login screen.
  return screen.getByRole('textbox');
}

function queryUsernameInput() {
  return (
    screen.queryByLabelText(/username/i) ||
    screen.queryByPlaceholderText(/username/i) ||
    screen.queryByLabelText(/user name/i) ||
    screen.queryByPlaceholderText(/user name/i)
  );
}

function getLoginButton() {
  const patterns = [/sign in/i, /log in/i, /^login$/i, /login/i, /^enter$/i, /continue/i];
  const buttons = screen.getAllByRole('button');
  for (const pattern of patterns) {
    const found = buttons.find((b) => pattern.test(b.textContent || ''));
    if (found) return found;
  }
  if (buttons.length === 1) return buttons[0];
  throw new Error('Could not find a login/sign-in button on the login screen');
}

function getCreateButton() {
  return screen.getByRole('button', { name: /create/i });
}

function getJoinButtonFor(roomName) {
  const nameElements = screen.getAllByText(roomName);
  for (const element of nameElements) {
    let node = element;
    for (let depth = 0; node && depth < 6; depth += 1) {
      const buttons = within(node).queryAllByRole('button', { name: /^join$/i });
      const anyJoin = buttons.length ? buttons : within(node).queryAllByRole('button', { name: /join/i });
      if (anyJoin.length === 1) return anyJoin[0];
      node = node.parentElement;
    }
  }
  const allJoinButtons = screen.getAllByRole('button', { name: /join/i });
  if (allJoinButtons.length === 1) return allJoinButtons[0];
  throw new Error(`Could not find a Join button next to room "${roomName}"`);
}

function getMessageInput() {
  const queries = [
    () => screen.getByLabelText(/message/i),
    () => screen.getByPlaceholderText(/message/i),
    () => screen.getByLabelText(/type/i),
    () => screen.getByPlaceholderText(/type/i),
  ];
  let lastError;
  for (const query of queries) {
    try {
      return query();
    } catch (error) {
      lastError = error;
    }
  }
  const textboxes = screen.getAllByRole('textbox');
  if (textboxes.length > 0) return textboxes[textboxes.length - 1];
  throw lastError;
}

function queryMessageInput() {
  try {
    return getMessageInput();
  } catch {
    return null;
  }
}

function getSendButton() {
  return screen.getByRole('button', { name: /send/i });
}

function getLeaveRoomButton() {
  return screen.getByRole('button', { name: /leave room/i });
}

function getChangeUserButton() {
  return screen.getByRole('button', { name: /change user/i });
}

async function expectJoinedStateNaming(roomName) {
  const joinedElement = await screen.findByText(/joined/i, undefined, { timeout: 3000 });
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

function escapeRegExp(text) {
  return String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function textOccurrences(fragment) {
  const matches = document.body.textContent.match(new RegExp(escapeRegExp(fragment), 'g'));
  return matches ? matches.length : 0;
}

// Smallest element that contains the fragment (and sender, when given).
// A message bubble shows sender, text AND time, so require the time
// pattern too: the message text itself is a leaf <span> (matched exactly
// by Playwright's getByText in e2e), and when the text contains the
// sender's name that leaf would otherwise be picked over the bubble.
function findMessageElement(fragment, sender) {
  const candidates = Array.from(document.querySelectorAll('body *')).filter((el) => {
    if (!el.textContent || !el.textContent.includes(fragment)) return false;
    if (sender && !el.textContent.includes(sender)) return false;
    if (!/\d{1,2}:\d{2}/.test(el.textContent)) return false;
    return true;
  });
  candidates.sort((a, b) => a.textContent.length - b.textContent.length);
  return candidates[0] || null;
}

function bubbleSignatures(element) {
  const signatures = [];
  let node = element;
  for (let i = 0; node && i < 4; i += 1) {
    const cs = window.getComputedStyle(node);
    signatures.push(
      [
        node.tagName,
        typeof node.className === 'string' ? node.className : '',
        node.getAttribute?.('style') || '',
        JSON.stringify(node.dataset || {}),
        cs.backgroundColor,
        cs.color,
        cs.textAlign,
        cs.alignSelf,
        cs.justifyContent,
      ].join('|'),
    );
    node = node.parentElement;
  }
  return signatures;
}

function ownMessagesStyledDifferently(ownText, ownSender, otherText, otherSender) {
  const ownEl = findMessageElement(ownText, ownSender);
  const otherEl = findMessageElement(otherText, otherSender);
  if (!ownEl || !otherEl) return false;
  const ownSigs = bubbleSignatures(ownEl);
  const otherSigs = bubbleSignatures(otherEl);
  return ownSigs.some((sig, i) => sig !== otherSigs[i]);
}

async function expectLoginError() {
  try {
    return await screen.findByRole('alert', undefined, { timeout: 2500 });
  } catch {
    const matches = screen.queryAllByText(/invalid|must be|only letters|letters|characters long|1\s*-\s*20|required/i);
    if (matches.length > 0) return matches[0];
    throw new Error('Expected a login error message (role="alert" or descriptive text) to be shown');
  }
}

async function signInViaUI(user, usernameToType, expectedDisplayName) {
  const input = getUsernameInput();
  await user.type(input, usernameToType);
  await user.click(getLoginButton());
  const display = expectedDisplayName ?? usernameToType;
  await screen.findByText(new RegExp(`Signed in as ${escapeRegExp(display)}`, 'i'), undefined, { timeout: 3000 });
}

async function waitForSubscription() {
  await waitFor(
    () => {
      expect(
        eventSources.length + subscribeHandles.length,
        'chat view must subscribe to the SSE event stream',
      ).toBeGreaterThan(0);
    },
    { timeout: 3000 },
  );
}

beforeEach(() => {
  vi.resetAllMocks();
  window.sessionStorage.clear();
  serverRooms = [];
  serverUsers = new Map();
  serverMessages = {};
  nextId = 1000;
  nextUserId = 0;
  nextMessageId = 0;
  eventSources = [];
  subscribeHandles = [];

  globalThis.EventSource = FakeEventSource;
  window.EventSource = FakeEventSource;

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
  mockLogin.mockImplementation(async (arg) => {
    const raw = typeof arg === 'string' ? arg : arg?.username ?? arg?.name ?? '';
    return loginFake(raw).user;
  });
  mockListMessages.mockImplementation(async (...args) => {
    const roomId = roomIdFromArgs(args);
    const room = serverRooms.find((r) => String(r.id) === String(roomId));
    if (!room) throw new Error('Room not found');
    return [...(serverMessages[String(room.id)] || [])];
  });
  mockSendMessage.mockImplementation(async (...args) => {
    const { roomId, text, userId } = parseSendArgs(args);
    return { ...createMessageFake(roomId, text, userId) };
  });
  mockSubscribe.mockImplementation((...args) => {
    const roomId = roomIdFromArgs(args);
    let callback = null;
    for (const arg of args) {
      if (typeof arg === 'function') callback = arg;
      if (arg && typeof arg === 'object') {
        callback =
          arg.onMessage || arg.onmessage || arg.handleMessage || arg.onEvent || arg.callback || callback;
      }
    }
    const source = new FakeEventSource(`/api/rooms/${encodeURIComponent(roomId)}/events`);
    if (typeof callback === 'function') {
      source.addEventListener('message', (event) => {
        let parsed = null;
        try {
          parsed = JSON.parse(event.data);
        } catch {
          parsed = null;
        }
        if (parsed && typeof parsed === 'object') {
          // Works for both message-object and raw-event style callbacks.
          callback({ ...parsed, data: event.data });
        } else {
          callback(event);
        }
      });
    }
    const originalClose = source.close.bind(source);
    source.close = vi.fn(() => originalClose());
    source.unsubscribe = source.close;
    // Return a callable handle that is also EventSource-shaped, so callers
    // expecting any of: an unsubscribe function, an EventSource, or an
    // object with close()/unsubscribe() all work against this mock.
    const handle = function () {
      source.close();
    };
    handle.close = source.close;
    handle.unsubscribe = source.close;
    handle.addEventListener = source.addEventListener.bind(source);
    handle.removeEventListener = source.removeEventListener.bind(source);
    handle.url = source.url;
    Object.defineProperty(handle, 'onmessage', {
      get: () => source.onmessage,
      set: (fn) => {
        source.onmessage = fn;
      },
    });
    Object.defineProperty(handle, 'onerror', {
      get: () => source.onerror,
      set: (fn) => {
        source.onerror = fn;
      },
    });
    Object.defineProperty(handle, 'readyState', {
      get: () => source.readyState,
    });
    subscribeHandles.push({ source, close: source.close, args });
    return handle;
  });

  installFetchStub();

  // Default signed-in user so the legacy FR-01..FR-04 tests land in the lobby.
  defaultAlice = loginFake('alice').user;
  seedSessionUser(defaultAlice);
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

describe('username login', () => {
  test('with no stored user the first screen asks only for a username', async () => {
    clearSessionUser();
    serverRooms = [{ id: '1', name: 'General' }];
    renderApp();

    expect(getUsernameInput()).toBeInTheDocument();

    // No room create/list/chat controls on the login screen.
    expect(screen.queryByLabelText(/room name/i)).toBeNull();
    expect(screen.queryByPlaceholderText(/room name/i)).toBeNull();
    expect(screen.queryByRole('button', { name: /create/i })).toBeNull();
    expect(screen.queryAllByRole('button', { name: /^join$/i })).toHaveLength(0);
    expect(screen.queryByText(/existing chat rooms/i)).toBeNull();
    expect(screen.queryByRole('button', { name: /send/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /leave room/i })).toBeNull();
    expect(screen.queryByText(/signed in as/i)).toBeNull();
    expect(screen.queryByPlaceholderText(/message/i)).toBeNull();
  });

  test('an invalid username shows an error, stores nothing and does not sign in', async () => {
    clearSessionUser();
    serverRooms = [];
    const user = userEvent.setup();
    renderApp();

    const input = getUsernameInput();
    await user.type(input, 'bad name!');
    await user.click(getLoginButton());

    await expectLoginError();
    expect(getUsernameInput()).toBeInTheDocument();
    expect(screen.queryByText(/signed in as/i)).toBeNull();
    expect(storedUser()).toBeNull();
    expect(window.sessionStorage.getItem(SESSION_KEY)).toBeNull();

    // Too long (>20 chars) is also rejected and stores nothing.
    const inputAgain = getUsernameInput();
    fireEvent.change(inputAgain, { target: { value: 'a'.repeat(21) } });
    await user.click(getLoginButton());
    await waitFor(() => {
      expect(screen.queryByText(/signed in as/i)).toBeNull();
      expect(storedUser()).toBeNull();
    });
    expect(getUsernameInput()).toBeInTheDocument();

    // Empty submission does not sign in either.
    fireEvent.change(getUsernameInput(), { target: { value: '' } });
    await user.click(getLoginButton()).catch(() => {});
    expect(screen.queryByText(/signed in as/i)).toBeNull();
    expect(storedUser()).toBeNull();
    expect(getUsernameInput()).toBeInTheDocument();
  });

  test('a valid login shows "Signed in as <name>", a Change user button, and persists to sessionStorage', async () => {
    clearSessionUser();
    serverRooms = [{ id: '1', name: 'General' }];
    const user = userEvent.setup();
    renderApp();

    await signInViaUI(user, 'alice', 'alice');

    expect(screen.getByText(/signed in as alice/i)).toBeInTheDocument();
    expect(getChangeUserButton()).toBeInTheDocument();
    expect(loginWasCalled()).toBe(true);

    const stored = storedUser();
    expect(stored, 'login must persist the user in sessionStorage').toBeTruthy();
    expect(stored.username).toBe('alice');
    expect(String(stored.id)).toBe(String(defaultAlice.id));

    // Lobby is now available.
    expect(await screen.findByText('General', undefined, { timeout: 3000 })).toBeInTheDocument();
    expect(getRoomNameInput()).toBeInTheDocument();
  });

  test('entering an existing username in a different case in a new tab logs in as the same user', async () => {
    // "alice" was created (and seeded) beforeEach; a fresh tab has empty
    // sessionStorage but the server returns the same user for "ALICE".
    clearSessionUser();
    const user = userEvent.setup();
    renderApp();

    await signInViaUI(user, 'ALICE', 'alice');

    const stored = storedUser();
    expect(stored).toBeTruthy();
    expect(String(stored.id)).toBe(String(defaultAlice.id));
    expect(stored.username.toLowerCase()).toBe('alice');
  });

  test('a pre-seeded stored user renders the lobby without asking for a username again (reload keeps the user)', async () => {
    // beforeEach seeds { id, username: 'alice' } in sessionStorage, as a
    // previous tab visit would have left it.
    expect(storedUser()).toBeTruthy();
    serverRooms = [{ id: '1', name: 'General' }];
    renderApp();

    expect(await screen.findByText(/signed in as alice/i, undefined, { timeout: 3000 })).toBeInTheDocument();
    expect(getChangeUserButton()).toBeInTheDocument();
    expect(queryUsernameInput()).toBeNull();
    expect(await screen.findByText('General', undefined, { timeout: 3000 })).toBeInTheDocument();
    expect(getRoomNameInput()).toBeInTheDocument();
  });

  test('Change user clears sessionStorage, returns to the login screen, and allows signing in as someone else', async () => {
    serverRooms = [{ id: '1', name: 'General' }];
    const user = userEvent.setup();
    renderApp();

    expect(await screen.findByText(/signed in as alice/i, undefined, { timeout: 3000 })).toBeInTheDocument();
    await user.click(getChangeUserButton());

    // Back at login, storage cleared.
    await waitFor(() => {
      expect(getUsernameInput()).toBeInTheDocument();
    });
    expect(screen.queryByText(/signed in as/i)).toBeNull();
    expect(window.sessionStorage.getItem(SESSION_KEY)).toBeNull();
    expect(storedUser()).toBeNull();

    await signInViaUI(user, 'bob', 'bob');
    expect(screen.getByText(/signed in as bob/i)).toBeInTheDocument();
    const stored = storedUser();
    expect(stored?.username).toBe('bob');
    expect(String(stored?.id)).not.toBe(String(defaultAlice.id));
  });

  test('a room created in another tab appears in the lobby list live, without a manual reload', async () => {
    serverRooms = [{ id: '1', name: 'General' }];
    renderApp();

    expect(await screen.findByText('General', undefined, { timeout: 3000 })).toBeInTheDocument();

    // Another tab creates a room; the (fake) backend now returns it.
    serverRooms = [...serverRooms, { id: '77', name: 'Live New Room' }];

    expect(
      await screen.findByText('Live New Room', undefined, { timeout: 4000 }),
      'lobby must refresh live (about 1s) so other tabs see new rooms without reload',
    ).toBeInTheDocument();
  }, 10000);
});

describe('chat view', () => {
  async function joinRoom(user, roomName) {
    await user.click(getJoinButtonFor(roomName));
    await expectJoinedStateNaming(roomName);
    // Chat controls appear.
    await waitFor(() => {
      expect(getLeaveRoomButton()).toBeInTheDocument();
      expect(getMessageInput()).toBeInTheDocument();
      expect(getSendButton()).toBeInTheDocument();
    });
  }

  test('joining loads the last messages showing sender, text and time, with own messages styled differently', async () => {
    const bob = loginFake('bob').user;
    serverRooms = [{ id: '1', name: 'General' }];
    serverMessages = {
      '1': [
        {
          id: 'm-alice-1',
          roomId: '1',
          userId: String(defaultAlice.id),
          username: 'alice',
          text: 'hello from alice',
          createdAt: '2026-01-01T10:15:00.000Z',
        },
        {
          id: 'm-bob-1',
          roomId: '1',
          userId: String(bob.id),
          username: 'bob',
          text: 'hi from bob',
          createdAt: '2026-01-01T10:16:00.000Z',
        },
      ],
    };
    const user = userEvent.setup();
    renderApp();

    expect(await screen.findByText('General', undefined, { timeout: 3000 })).toBeInTheDocument();
    await joinRoom(user, 'General');

    await waitFor(() => {
      expect(textOccurrences('hello from alice')).toBe(1);
      expect(textOccurrences('hi from bob')).toBe(1);
    });

    const aliceEl = findMessageElement('hello from alice', 'alice');
    const bobEl = findMessageElement('hi from bob', 'bob');
    expect(aliceEl, 'alice message must show sender "alice" with its text').toBeTruthy();
    expect(bobEl, 'bob message must show sender "bob" with its text').toBeTruthy();
    expect(aliceEl.textContent).toMatch(/\d{1,2}:\d{2}/);
    expect(bobEl.textContent).toMatch(/\d{1,2}:\d{2}/);

    expect(
      ownMessagesStyledDifferently('hello from alice', 'alice', 'hi from bob', 'bob'),
      'messages from the signed-in user must be styled differently from other users\' messages',
    ).toBe(true);
  });

  test('clicking Send sends the message, clears the input and shows it once', async () => {
    serverRooms = [{ id: '1', name: 'General' }];
    serverMessages = { '1': [] };
    const user = userEvent.setup();
    renderApp();

    expect(await screen.findByText('General', undefined, { timeout: 3000 })).toBeInTheDocument();
    await joinRoom(user, 'General');

    const input = getMessageInput();
    await user.type(input, 'hello via send');
    await user.click(getSendButton());

    await waitFor(() => {
      expect(messagePostCallCount(), 'Send must post the message').toBeGreaterThan(0);
      expect(textOccurrences('hello via send')).toBe(1);
    });
    expect(getMessageInput().value).toBe('');
  });

  test('pressing Enter in the message input sends the message', async () => {
    serverRooms = [{ id: '1', name: 'General' }];
    serverMessages = { '1': [] };
    const user = userEvent.setup();
    renderApp();

    expect(await screen.findByText('General', undefined, { timeout: 3000 })).toBeInTheDocument();
    await joinRoom(user, 'General');

    const input = getMessageInput();
    await user.type(input, 'hello via enter{enter}');

    await waitFor(() => {
      expect(messagePostCallCount(), 'Enter must post the message').toBeGreaterThan(0);
      expect(textOccurrences('hello via enter')).toBe(1);
    });
  });

  test('empty, whitespace-only and over-500-character messages are blocked with no send', async () => {
    serverRooms = [{ id: '1', name: 'General' }];
    serverMessages = { '1': [] };
    const user = userEvent.setup();
    renderApp();

    expect(await screen.findByText('General', undefined, { timeout: 3000 })).toBeInTheDocument();
    await joinRoom(user, 'General');

    const sendsBefore = messagePostCallCount();
    const input = getMessageInput();

    fireEvent.change(input, { target: { value: '' } });
    await user.click(getSendButton());
    expect(messagePostCallCount()).toBe(sendsBefore);

    fireEvent.change(input, { target: { value: '   ' } });
    await user.click(getSendButton());
    expect(messagePostCallCount()).toBe(sendsBefore);

    const longText = 'x'.repeat(501);
    fireEvent.change(input, { target: { value: longText } });
    await user.click(getSendButton());
    expect(messagePostCallCount()).toBe(sendsBefore);
    expect(textOccurrences(longText)).toBe(0);
  });

  test('a message of exactly 500 characters is sent', async () => {
    serverRooms = [{ id: '1', name: 'General' }];
    serverMessages = { '1': [] };
    const user = userEvent.setup();
    renderApp();

    expect(await screen.findByText('General', undefined, { timeout: 3000 })).toBeInTheDocument();
    await joinRoom(user, 'General');

    const text = 'y'.repeat(500);
    fireEvent.change(getMessageInput(), { target: { value: text } });
    await user.click(getSendButton());

    await waitFor(() => {
      expect(messagePostCallCount()).toBeGreaterThan(0);
      expect(textOccurrences(text)).toBe(1);
    });
  });

  test('a message pushed over SSE appears without reload, and a duplicate push is not shown twice', async () => {
    const bob = loginFake('bob').user;
    serverRooms = [{ id: '1', name: 'General' }];
    serverMessages = { '1': [] };
    const user = userEvent.setup();
    renderApp();

    expect(await screen.findByText('General', undefined, { timeout: 3000 })).toBeInTheDocument();
    await joinRoom(user, 'General');
    await waitForSubscription();

    const pushed = {
      id: 'm-pushed-1',
      roomId: '1',
      userId: String(bob.id),
      username: 'bob',
      text: 'pushed live message',
      createdAt: '2026-01-01T10:20:00.000Z',
    };
    broadcastMessage('1', pushed);

    await screen.findByText(/pushed live message/, undefined, { timeout: 3000 });
    await waitFor(() => {
      expect(textOccurrences('pushed live message')).toBe(1);
    });

    // Same message id again (e.g. optimistic + SSE echo): still shown once.
    broadcastMessage('1', pushed);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(textOccurrences('pushed live message')).toBe(1);
  });

  test('Leave room closes the event stream, returns to the lobby, and another room can be joined', async () => {
    serverRooms = [
      { id: '1', name: 'General' },
      { id: '2', name: 'Random' },
    ];
    serverMessages = { '1': [], '2': [] };
    const user = userEvent.setup();
    renderApp();

    expect(await screen.findByText('General', undefined, { timeout: 3000 })).toBeInTheDocument();
    await joinRoom(user, 'General');
    await waitForSubscription();

    await user.click(getLeaveRoomButton());

    // Back in the lobby: chat controls gone, room list usable again.
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: /leave room/i })).toBeNull();
      expect(screen.queryByRole('button', { name: /^send$/i })).toBeNull();
      expect(getRoomNameInput()).toBeInTheDocument();
    });
    expect(queryMessageInput()).toBeNull();
    expect(screen.getByText('General')).toBeInTheDocument();

    // The SSE subscription was closed.
    const allClosed =
      eventSources.length > 0 &&
      eventSources.every((source) => source.closed || source.close?.mock?.calls?.length > 0);
    const handleClosed = subscribeHandles.some((h) => h.close?.mock?.calls?.length > 0);
    expect(
      allClosed || handleClosed,
      'leaving the room must close the SSE event stream',
    ).toBe(true);

    // Another room can be joined from the lobby.
    await joinRoom(user, 'Random');
    expect(await screen.findByText(/you have joined/i)).toBeInTheDocument();
  });
});
