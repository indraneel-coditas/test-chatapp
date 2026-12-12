// Unit tests for the in-memory room store (server/src/rooms.js).
//
// Expected module contract the implementer must provide:
//   export function createRoomStore()          (preferred)
//   // or: export class RoomStore { ... } with zero-arg construction
//   // or named singleton functions createRoom/listRooms/getRoom
// A store instance must expose (first matching name wins):
//   createRoom(name) | create(name) | addRoom(name)
//       -> { id, name } with `name` trimmed; throws on empty/whitespace/missing name
//   listRooms() | list() | getRooms() | getAll()
//       -> array of rooms in creation order
//   getRoom(id) | getById(id) | findById(id)
//       -> the room, or null/undefined for an unknown id
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import * as roomsModule from '../src/rooms.js';

function pick(obj, names) {
  for (const name of names) {
    if (obj && typeof obj[name] === 'function') return obj[name].bind(obj);
  }
  return null;
}

function makeStore() {
  let store = null;
  if (typeof roomsModule.createRoomStore === 'function') {
    store = roomsModule.createRoomStore();
  } else if (typeof roomsModule.createStore === 'function') {
    store = roomsModule.createStore();
  } else if (typeof roomsModule.RoomStore === 'function') {
    store = new roomsModule.RoomStore();
  } else if (typeof roomsModule.createRoom === 'function') {
    // Singleton-style module: use the module itself as the store.
    store = roomsModule;
  } else if (typeof roomsModule.default === 'function') {
    try {
      store = roomsModule.default();
    } catch {
      store = new roomsModule.default();
    }
  } else if (roomsModule.default && typeof roomsModule.default === 'object') {
    store = roomsModule.default;
  }

  assert.ok(store, 'server/src/rooms.js must export createRoomStore() or a RoomStore class (or createRoom/listRooms/getRoom functions)');

  const createRoom = pick(store, ['createRoom', 'create', 'addRoom', 'add']);
  const listRooms = pick(store, ['listRooms', 'list', 'getRooms', 'getAll', 'all']);
  const getRoom = pick(store, ['getRoom', 'getById', 'findById', 'find', 'get']);

  assert.equal(typeof createRoom, 'function', 'room store must expose a createRoom(name) method');
  assert.equal(typeof listRooms, 'function', 'room store must expose a listRooms() method');
  assert.equal(typeof getRoom, 'function', 'room store must expose a getRoom(id) method');

  return { createRoom, listRooms, getRoom };
}

function assertUsableId(id, context) {
  assert.ok(id !== undefined && id !== null && id !== '', `${context}: room id must be present`);
  assert.ok(
    typeof id === 'string' || typeof id === 'number',
    `${context}: room id must be a string or number, got ${typeof id}`,
  );
}

describe('room store', () => {
  test('a fresh store lists no rooms', () => {
    const { listRooms } = makeStore();
    assert.deepEqual(listRooms(), []);
  });

  test('creating a room returns it with a unique id and the given name (FR-01)', () => {
    const { createRoom } = makeStore();
    const room = createRoom('General');
    assert.ok(room && typeof room === 'object', 'createRoom must return the created room object');
    assertUsableId(room.id, 'createRoom("General")');
    assert.equal(room.name, 'General');
  });

  test('creating a room trims surrounding whitespace from the name', () => {
    const { createRoom } = makeStore();
    const room = createRoom('  Random  ');
    assert.equal(room.name, 'Random');
  });

  test('successive creations get distinct ids', () => {
    const { createRoom } = makeStore();
    const a = createRoom('Alpha');
    const b = createRoom('Beta');
    const c = createRoom('Gamma');
    const ids = [a.id, b.id, c.id].map(String);
    assert.equal(new Set(ids).size, 3, `expected 3 distinct ids, got ${ids.join(', ')}`);
  });

  test('listing returns all created rooms in creation order (FR-02, FR-04)', () => {
    const { createRoom, listRooms } = makeStore();
    const first = createRoom('Alpha');
    const second = createRoom('Beta');
    const third = createRoom('Gamma');

    const listed = listRooms();
    assert.ok(Array.isArray(listed), 'listRooms must return an array');
    assert.deepEqual(
      listed.map((room) => room.name),
      ['Alpha', 'Beta', 'Gamma'],
    );
    assert.deepEqual(
      listed.map((room) => String(room.id)),
      [first.id, second.id, third.id].map(String),
    );
  });

  test('a newly created room appears in subsequent listings (FR-04)', () => {
    const { createRoom, listRooms } = makeStore();
    createRoom('First');
    assert.deepEqual(listRooms().map((r) => r.name), ['First']);
    createRoom('Second');
    assert.deepEqual(listRooms().map((r) => r.name), ['First', 'Second']);
  });

  test('lookup by id finds a created room', () => {
    const { createRoom, getRoom } = makeStore();
    const created = createRoom('General');
    const found = getRoom(created.id);
    assert.ok(found, 'getRoom(created.id) must return the room');
    assert.equal(String(found.id), String(created.id));
    assert.equal(found.name, 'General');
  });

  test('lookup by an unknown id returns not-found (null or undefined)', () => {
    const { createRoom, getRoom } = makeStore();
    createRoom('General');
    const missing = getRoom('no-such-room-id-99999');
    assert.ok(missing == null, `getRoom(unknown id) must return null/undefined, got ${JSON.stringify(missing)}`);
  });

  test('empty room names are rejected and add no room', () => {
    const { createRoom, listRooms } = makeStore();
    assert.throws(() => createRoom(''));
    assert.deepEqual(listRooms(), []);
  });

  test('whitespace-only room names are rejected and add no room', () => {
    const { createRoom, listRooms } = makeStore();
    createRoom('Kept');
    assert.throws(() => createRoom('   '));
    assert.throws(() => createRoom('\t\n '));
    assert.deepEqual(listRooms().map((r) => r.name), ['Kept']);
  });

  test('missing room names are rejected and add no room', () => {
    const { createRoom, listRooms } = makeStore();
    assert.throws(() => createRoom());
    assert.throws(() => createRoom(undefined));
    assert.throws(() => createRoom(null));
    assert.deepEqual(listRooms(), []);
  });
});
