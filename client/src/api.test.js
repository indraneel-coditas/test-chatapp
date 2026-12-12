// Tests for the frontend API client (client/src/api.js).
//
// Expected contract the implementer must provide (first matching export wins):
//   listRooms() | fetchRooms() | getRooms()  -> GET /api/rooms
//   createRoom(name) | addRoom(name)         -> POST /api/rooms { name }
//   joinRoom(id) | joinChatRoom(id)          -> POST /api/rooms/:id/join
// Each resolves to the parsed JSON room / room list returned by the backend.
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
