// Tests for the frontend API client (client/src/api.js).
//
// Expected contract the implementer must provide (first matching export wins):
//   listRooms() | fetchRooms() | getRooms()  -> GET /api/rooms
//   createRoom(name) | addRoom(name)         -> POST /api/rooms { name }
//   joinRoom(id) | joinChatRoom(id)          -> POST /api/rooms/:id/join
//   login(username) and aliases below        -> POST /api/users { username }
//   listMessages(roomId) and aliases below   -> GET /api/rooms/:id/messages
//   sendMessage(roomId, text, userId) and aliases below
//                                            -> POST /api/rooms/:id/messages
//                                               { text } with X-User-Id header
// Each resolves to the parsed JSON returned by the backend. For the new
// helpers the tests accept the common calling conventions (positional
// strings or an options object) and assert on the actual HTTP request made.
import { describe, test, expect, vi, beforeEach } from 'vitest';
import * as apiModule from './api.js';

function pickFunction(names) {
  for (const name of names) {
    if (typeof apiModule[name] === 'function') return apiModule[name];
  }
  if (apiModule.default) {
    for (const name of names) {
      if (typeof apiModule.default[name] === 'function') return apiModule.default[name];
    }
  }
  return null;
}

const listRooms = pickFunction(['listRooms', 'fetchRooms', 'getRooms', 'loadRooms', 'fetchChatRooms']);
const createRoom = pickFunction(['createRoom', 'addRoom', 'createChatRoom']);
const joinRoom = pickFunction(['joinRoom', 'joinChatRoom']);
const login = pickFunction([
  'login',
  'loginUser',
  'createOrLoginUser',
  'createOrGetUser',
  'getOrCreateUser',
  'createUser',
  'signIn',
  'authenticate',
  'postUser',
  'upsertUser',
]);
const listMessages = pickFunction([
  'listMessages',
  'getMessages',
  'fetchMessages',
  'loadMessages',
  'listRoomMessages',
  'getRoomMessages',
  'fetchRoomMessages',
]);
const sendMessage = pickFunction([
  'sendMessage',
  'postMessage',
  'createMessage',
  'sendRoomMessage',
  'postRoomMessage',
  'addMessage',
]);

function fakeFetchResponse(status, data) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => 'application/json' },
    json: async () => data,
    text: async () => JSON.stringify(data),
  };
}

function lastFetchCall() {
  const calls = globalThis.fetch.mock.calls;
  expect(calls.length).toBeGreaterThan(0);
  const [url, init] = calls[calls.length - 1];
  return { url: String(url), init: init || {} };
}

function methodOf(init) {
  return ((init && init.method) || 'GET').toUpperCase();
}

function bodyOf(init) {
  if (!init || init.body == null) return {};
  if (typeof init.body === 'string') {
    try {
      return JSON.parse(init.body);
    } catch {
      return {};
    }
  }
  return init.body;
}

function headerOf(init, name) {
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

function asRoomList(value) {
  if (Array.isArray(value)) return value;
  if (value && Array.isArray(value.rooms)) return value.rooms;
  if (value && Array.isArray(value.data)) return value.data;
  return value;
}

function asRoom(value) {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value.room ?? value.data ?? value;
  }
  return value;
}

function asUser(value) {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value.user ?? value.data ?? value;
  }
  return value;
}

function asMessageList(value) {
  if (Array.isArray(value)) return value;
  if (value && Array.isArray(value.messages)) return value.messages;
  if (value && Array.isArray(value.data)) return value.data;
  return value;
}

function asMessage(value) {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value.message ?? value.data ?? value;
  }
  return value;
}

beforeEach(() => {
  globalThis.fetch = vi.fn();
});

describe('client api', () => {
  test('listRooms requests GET /api/rooms and resolves to the room list (FR-02)', async () => {
    expect(listRooms, 'client/src/api.js must export a listRooms function').toBeTypeOf('function');
    const rooms = [
      { id: '1', name: 'General' },
      { id: '2', name: 'Random' },
    ];
    globalThis.fetch.mockResolvedValue(fakeFetchResponse(200, rooms));

    const result = await listRooms();

    const { url, init } = lastFetchCall();
    expect(url).toContain('/api/rooms');
    expect(methodOf(init)).toBe('GET');
    expect(asRoomList(result)).toEqual(rooms);
  });

  test('createRoom posts the room name to /api/rooms and resolves to the created room (FR-01)', async () => {
    expect(createRoom, 'client/src/api.js must export a createRoom function').toBeTypeOf('function');
    const created = { id: '99', name: 'General' };
    globalThis.fetch.mockResolvedValue(fakeFetchResponse(201, created));

    const result = await createRoom('General');

    const { url, init } = lastFetchCall();
    expect(url).toContain('/api/rooms');
    expect(methodOf(init)).toBe('POST');
    const body = bodyOf(init);
    expect(body.name ?? body.roomName).toBe('General');
    expect(asRoom(result)).toEqual(expect.objectContaining({ id: '99', name: 'General' }));
  });

  test('joinRoom posts to /api/rooms/:id/join and resolves to the joined room (FR-03)', async () => {
    expect(joinRoom, 'client/src/api.js must export a joinRoom function').toBeTypeOf('function');
    const room = { id: '42', name: 'General' };
    globalThis.fetch.mockResolvedValue(fakeFetchResponse(200, room));

    const result = await joinRoom('42');

    const { url, init } = lastFetchCall();
    expect(url).toContain('/api/rooms/42/join');
    expect(methodOf(init)).toBe('POST');
    expect(asRoom(result)).toEqual(expect.objectContaining({ id: '42', name: 'General' }));
  });
});

describe('client chat api', () => {
  test('login helper posts { username } to /api/users and resolves to { id, username }', async () => {
    expect(
      login,
      'client/src/api.js must export a login helper (login/loginUser/createOrLoginUser/createUser/signIn/...)',
    ).toBeTypeOf('function');

    const user = { id: 'user-1', username: 'alice' };
    const attempts = [['alice'], [{ username: 'alice' }]];
    let matched = null;

    for (const args of attempts) {
      globalThis.fetch.mockClear();
      globalThis.fetch.mockResolvedValue(fakeFetchResponse(201, user));
      let result;
      try {
        result = await login(...args);
      } catch {
        continue;
      }
      const { url, init } = lastFetchCall();
      if (
        url.includes('/api/users') &&
        methodOf(init) === 'POST' &&
        (bodyOf(init).username === 'alice')
      ) {
        matched = { result, url, init };
        break;
      }
    }

    expect(matched, 'login helper must POST { username: "alice" } to /api/users').toBeTruthy();
    expect(matched.url).toContain('/api/users');
    expect(methodOf(matched.init)).toBe('POST');
    expect(asUser(matched.result)).toEqual(expect.objectContaining({ id: 'user-1', username: 'alice' }));
  });

  test('list-messages helper GETs /api/rooms/:id/messages and resolves to the message list', async () => {
    expect(
      listMessages,
      'client/src/api.js must export a list-messages helper (listMessages/getMessages/fetchMessages/loadMessages/...)',
    ).toBeTypeOf('function');

    const messages = [
      { id: 'm1', roomId: 'room-42', userId: 'user-1', username: 'alice', text: 'hi', createdAt: '2026-01-01T10:00:00.000Z' },
      { id: 'm2', roomId: 'room-42', userId: 'user-2', username: 'bob', text: 'hello', createdAt: '2026-01-01T10:01:00.000Z' },
    ];
    const attempts = [['room-42'], [{ roomId: 'room-42' }], [{ id: 'room-42' }]];
    let matched = null;

    for (const args of attempts) {
      globalThis.fetch.mockClear();
      globalThis.fetch.mockResolvedValue(fakeFetchResponse(200, messages));
      let result;
      try {
        result = await listMessages(...args);
      } catch {
        continue;
      }
      const { url, init } = lastFetchCall();
      if (url.includes('/api/rooms/room-42/messages') && methodOf(init) === 'GET') {
        matched = { result, url, init };
        break;
      }
    }

    expect(matched, 'list-messages helper must GET /api/rooms/room-42/messages').toBeTruthy();
    expect(asMessageList(matched.result)).toEqual(messages);
  });

  test('send-message helper posts { text } to /api/rooms/:id/messages with the X-User-Id header', async () => {
    expect(
      sendMessage,
      'client/src/api.js must export a send-message helper (sendMessage/postMessage/createMessage/...)',
    ).toBeTypeOf('function');

    const created = {
      id: 'm9',
      roomId: 'room-42',
      userId: 'user-7',
      username: 'alice',
      text: 'hello there',
      createdAt: '2026-01-01T10:02:00.000Z',
    };
    // Canonical: sendMessage(roomId, text, userId). Other common shapes accepted.
    const attempts = [
      ['room-42', 'hello there', 'user-7'],
      ['room-42', 'user-7', 'hello there'],
      ['room-42', { text: 'hello there', userId: 'user-7' }],
      ['room-42', { text: 'hello there' }, 'user-7'],
      [{ roomId: 'room-42', text: 'hello there', userId: 'user-7' }],
      [{ roomId: 'room-42', text: 'hello there' }, 'user-7'],
    ];
    let matched = null;

    for (const args of attempts) {
      globalThis.fetch.mockClear();
      globalThis.fetch.mockResolvedValue(fakeFetchResponse(201, created));
      let result;
      try {
        result = await sendMessage(...args);
      } catch {
        continue;
      }
      if (globalThis.fetch.mock.calls.length === 0) continue;
      const { url, init } = lastFetchCall();
      const body = bodyOf(init);
      const userIdHeader = headerOf(init, 'X-User-Id');
      if (
        url.includes('/api/rooms/room-42/messages') &&
        methodOf(init) === 'POST' &&
        body.text === 'hello there' &&
        String(userIdHeader) === 'user-7'
      ) {
        matched = { result, url, init };
        break;
      }
    }

    expect(
      matched,
      'send-message helper must POST { text: "hello there" } to /api/rooms/room-42/messages with header X-User-Id: user-7',
    ).toBeTruthy();
    expect(asMessage(matched.result)).toEqual(expect.objectContaining({ id: 'm9', text: 'hello there', username: 'alice' }));
  });
});
