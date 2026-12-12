// Integration tests for the HTTP API (server/src/app.js) over real HTTP
// on an ephemeral port, using the global fetch client.
//
// Expected module contract the implementer must provide:
//   export function createApp(roomStore?)   (preferred)
//       -> a Node http request handler, an Express app, or an http.Server
//   // also accepted: createServer/buildApp factory, an `app` handler, or a
//   // default-exported factory/handler.
// Endpoints (JSON):
//   POST /api/rooms        { "name": "General" } -> 201 { id, name }
//   GET  /api/rooms                             -> 200 [ { id, name }, ... ]
//   POST /api/rooms/:id/join                    -> 200 { id, name } | 404 unknown id
// Empty/whitespace/missing names on POST /api/rooms -> 400 and no room added.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import * as appModule from '../src/app.js';

function makeFreshStore() {
  // Best effort: pass a fresh store to the app factory when the rooms
  // module offers one, so each test starts from an empty store. If the
  // store module shape differs, the app factory's own default store is
  // used and each test still starts its own server.
  return import('../src/rooms.js')
    .then((roomsModule) => {
      if (typeof roomsModule.createRoomStore === 'function') return roomsModule.createRoomStore();
      if (typeof roomsModule.createStore === 'function') return roomsModule.createStore();
      if (typeof roomsModule.RoomStore === 'function') return new roomsModule.RoomStore();
      return undefined;
    })
    .catch(() => undefined);
}

function isHttpServer(value) {
  return value instanceof http.Server;
}

function resolveHandler(candidate) {
  if (!candidate) return null;
  if (isHttpServer(candidate)) return candidate;
  if (typeof candidate === 'function') return candidate; // handler or Express app
  if (typeof candidate.listen === 'function') return candidate; // server-like
  return null;
}

async function buildAppHandler() {
  const store = await makeFreshStore();
  const factory =
    appModule.createApp || appModule.buildApp || appModule.createServer || appModule.makeApp;
  if (typeof factory === 'function') {
    let produced;
    try {
      produced = factory(store);
    } catch {
      produced = factory();
    }
    const handler = resolveHandler(produced);
    assert.ok(handler, 'createApp() must return an http handler, Express app, or http.Server');
    return handler;
  }
  if (appModule.app) return resolveHandler(appModule.app);
  if (appModule.default) {
    const def = appModule.default;
    if (isHttpServer(def) || (def && typeof def.listen === 'function')) return def;
    if (typeof def === 'function') {
      // Could be a factory or a bare handler. Try calling it with the store;
      // only accept the result if it looks like an app/server.
      try {
        const produced = def(store);
        const handler = resolveHandler(produced);
        if (handler && produced !== undefined) return handler;
      } catch {
        /* fall through to treating default as a handler */
      }
      return def;
    }
    if (def && typeof def === 'object') return resolveHandler(def);
  }
  assert.fail(
    'server/src/app.js must export createApp(roomStore?) returning an http handler, Express app, or http.Server',
  );
}

async function withServer(run) {
  const candidate = await buildAppHandler();
  const server =
    isHttpServer(candidate) || (typeof candidate.listen === 'function' && candidate instanceof http.Server)
      ? candidate
      : http.createServer(candidate);

  if (!server.listening) {
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
  }
  const address = server.address();
  assert.ok(address && typeof address === 'object', 'server must have a bound address');
  const base = `http://127.0.0.1:${address.port}`;
  try {
    await run(base);
  } finally {
    await new Promise((resolve) => {
      server.close(() => resolve());
      if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
    });
  }
}

async function postJson(base, path, body) {
  const res = await fetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body ?? {}),
  });
  const text = await res.text();
  let parsed;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = text;
  }
  return { status: res.status, body: parsed };
}

async function getJson(base, path) {
  const res = await fetch(`${base}${path}`, { method: 'GET' });
  const text = await res.text();
  let parsed;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = text;
  }
  return { status: res.status, body: parsed };
}

// Accept either a bare room/array or an envelope such as { room } / { rooms }.
function asRoom(body) {
  assert.ok(body && typeof body === 'object', `expected a JSON room object, got: ${JSON.stringify(body)}`);
  return body.room ?? body.data ?? body;
}

function asRoomList(body) {
  if (Array.isArray(body)) return body;
  if (body && Array.isArray(body.rooms)) return body.rooms;
  if (body && Array.isArray(body.data)) return body.data;
  assert.fail(`expected a JSON array of rooms (or { rooms: [...] }), got: ${JSON.stringify(body)}`);
}

function assertUsableId(id, context) {
  assert.ok(id !== undefined && id !== null && id !== '', `${context}: room id must be present`);
}

describe('HTTP API', () => {
  test('POST /api/rooms creates a room and returns 201 with id and name (FR-01)', async () => {
    await withServer(async (base) => {
      const res = await postJson(base, '/api/rooms', { name: 'General' });
      assert.equal(res.status, 201, `expected 201, got ${res.status}: ${JSON.stringify(res.body)}`);
      const room = asRoom(res.body);
      assertUsableId(room.id, 'POST /api/rooms response');
      assert.equal(room.name, 'General');
    });
  });

  test('POST /api/rooms trims the room name', async () => {
    await withServer(async (base) => {
      const res = await postJson(base, '/api/rooms', { name: '  Random  ' });
      assert.equal(res.status, 201);
      assert.equal(asRoom(res.body).name, 'Random');
    });
  });

  test('GET /api/rooms lists existing rooms (FR-02)', async () => {
    await withServer(async (base) => {
      const empty = await getJson(base, '/api/rooms');
      assert.equal(empty.status, 200);
      assert.deepEqual(asRoomList(empty.body), []);

      await postJson(base, '/api/rooms', { name: 'Alpha' });
      await postJson(base, '/api/rooms', { name: 'Beta' });

      const listed = await getJson(base, '/api/rooms');
      assert.equal(listed.status, 200);
      assert.deepEqual(
        asRoomList(listed.body).map((room) => room.name),
        ['Alpha', 'Beta'],
      );
    });
  });

  test('a newly created room appears in a subsequent GET /api/rooms (FR-04)', async () => {
    await withServer(async (base) => {
      const createdRes = await postJson(base, '/api/rooms', { name: 'New Room' });
      assert.equal(createdRes.status, 201);
      const created = asRoom(createdRes.body);

      const listed = await getJson(base, '/api/rooms');
      assert.equal(listed.status, 200);
      const rooms = asRoomList(listed.body);
      const match = rooms.find((room) => String(room.id) === String(created.id));
      assert.ok(match, `created room ${JSON.stringify(created)} must appear in GET /api/rooms: ${JSON.stringify(rooms)}`);
      assert.equal(match.name, 'New Room');
    });
  });

  test('POST /api/rooms/:id/join returns 200 with the room for an existing room (FR-03)', async () => {
    await withServer(async (base) => {
      const createdRes = await postJson(base, '/api/rooms', { name: 'General' });
      assert.equal(createdRes.status, 201);
      const created = asRoom(createdRes.body);

      const joinRes = await postJson(base, `/api/rooms/${encodeURIComponent(created.id)}/join`, {});
      assert.equal(joinRes.status, 200, `expected 200, got ${joinRes.status}: ${JSON.stringify(joinRes.body)}`);
      const joined = asRoom(joinRes.body);
      assert.equal(String(joined.id), String(created.id));
      assert.equal(joined.name, 'General');
    });
  });

  test('joining a room id that does not exist returns 404', async () => {
    await withServer(async (base) => {
      const res = await postJson(base, '/api/rooms/no-such-room-id-99999/join', {});
      assert.equal(res.status, 404, `expected 404, got ${res.status}: ${JSON.stringify(res.body)}`);
    });
  });

  test('POST /api/rooms with an empty name returns 400 and adds no room', async () => {
    await withServer(async (base) => {
      const res = await postJson(base, '/api/rooms', { name: '' });
      assert.equal(res.status, 400, `expected 400, got ${res.status}: ${JSON.stringify(res.body)}`);

      const listed = await getJson(base, '/api/rooms');
      assert.deepEqual(asRoomList(listed.body), []);
    });
  });

  test('POST /api/rooms with a whitespace-only name returns 400 and adds no room', async () => {
    await withServer(async (base) => {
      await postJson(base, '/api/rooms', { name: 'Kept' });
      const res = await postJson(base, '/api/rooms', { name: '   ' });
      assert.equal(res.status, 400, `expected 400, got ${res.status}: ${JSON.stringify(res.body)}`);

      const listed = await getJson(base, '/api/rooms');
      assert.deepEqual(
        asRoomList(listed.body).map((room) => room.name),
        ['Kept'],
      );
    });
  });

  test('POST /api/rooms with a missing name returns 400 and adds no room', async () => {
    await withServer(async (base) => {
      const res = await postJson(base, '/api/rooms', {});
      assert.equal(res.status, 400, `expected 400, got ${res.status}: ${JSON.stringify(res.body)}`);

      const listed = await getJson(base, '/api/rooms');
      assert.deepEqual(asRoomList(listed.body), []);
    });
  });
});
