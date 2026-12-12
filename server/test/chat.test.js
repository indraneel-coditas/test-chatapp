// Tests for username login + live chat endpoints.
//
// Contract (change request):
//   POST /api/users { username }
//     -> 201 { id, username } for a new user
//     -> 200 { id, username } (same id, first-created display name) if the
//        username already exists, matched case-insensitively
//     -> 400 for an invalid name: after trimming it must match
//        /^[A-Za-z0-9_-]{1,20}$/ (missing / non-string also 400)
//   GET  /api/rooms/:id/messages   -> 200 last 100 messages, chronological,
//        each { id, roomId, userId, username, text, createdAt }; 404 unknown room
//   POST /api/rooms/:id/messages   header X-User-Id, body { text }
//     -> 201 created message (sender resolved server-side from X-User-Id)
//     -> 400 empty/whitespace text or text over 500 chars
//     -> 401 missing or unknown X-User-Id
//     -> 404 unknown room
//   GET  /api/rooms/:id/events     -> SSE (text/event-stream), one
//        `data: <JSON message>` per new message in that room; 404 unknown room
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import * as appModule from '../src/app.js';

function makeFreshStore() {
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
  if (typeof candidate === 'function') return candidate;
  if (typeof candidate.listen === 'function') return candidate;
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
      try {
        const produced = def(store);
        const handler = resolveHandler(produced);
        if (handler && produced !== undefined) return handler;
      } catch {
        /* fall through */
      }
      return def;
    }
    if (def && typeof def === 'object') return resolveHandler(def);
  }
  assert.fail('server/src/app.js must export createApp(roomStore?)');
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

async function parseJsonResponse(res) {
  const text = await res.text();
  let parsed;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = text;
  }
  return { status: res.status, body: parsed, headers: res.headers, rawText: text };
}

async function postJson(base, path, body, extraHeaders = {}) {
  const res = await fetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...extraHeaders },
    body: JSON.stringify(body ?? {}),
  });
  return parseJsonResponse(res);
}

async function getJson(base, path) {
  const res = await fetch(`${base}${path}`, { method: 'GET' });
  return parseJsonResponse(res);
}

function asUser(body) {
  assert.ok(body && typeof body === 'object', `expected a JSON user object, got: ${JSON.stringify(body)}`);
  return body.user ?? body.data ?? body;
}

function asRoom(body) {
  assert.ok(body && typeof body === 'object', `expected a JSON room object, got: ${JSON.stringify(body)}`);
  return body.room ?? body.data ?? body;
}

function asMessageList(body) {
  if (Array.isArray(body)) return body;
  if (body && Array.isArray(body.messages)) return body.messages;
  if (body && Array.isArray(body.data)) return body.data;
  assert.fail(`expected a JSON array of messages (or { messages: [...] }), got: ${JSON.stringify(body)}`);
}

async function createUser(base, username) {
  return postJson(base, '/api/users', { username });
}

async function createRoom(base, name) {
  const res = await postJson(base, '/api/rooms', { name });
  assert.equal(res.status, 201, `creating room "${name}": ${JSON.stringify(res.body)}`);
  return asRoom(res.body);
}

async function postMessage(base, roomId, text, userId) {
  const headers = {};
  if (userId !== undefined && userId !== null) headers['X-User-Id'] = String(userId);
  return postJson(base, `/api/rooms/${encodeURIComponent(roomId)}/messages`, { text }, headers);
}

// Connect to an SSE stream; collects raw chunks and lets tests wait for content.
async function connectEvents(base, roomId) {
  const controller = new AbortController();
  const res = await fetch(`${base}/api/rooms/${encodeURIComponent(roomId)}/events`, {
    method: 'GET',
    headers: { Accept: 'text/event-stream' },
    signal: controller.signal,
  });
  const received = [];
  let notifyWaiters = [];
  const waiters = [];
  const loop = (async () => {
    if (!res.body) return;
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        const chunk = decoder.decode(value, { stream: true });
        received.push(chunk);
        const pending = waiters.splice(0);
        for (const resolve of pending) resolve();
        notifyWaiters = notifyWaiters.filter((fn) => !fn(chunk));
      }
    } catch {
      // Aborted / closed by server shutdown.
    }
  })();

  async function waitForText(needle, timeoutMs = 3000) {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const all = received.join('');
      if (all.includes(needle)) return all;
      if (Date.now() >= deadline) return all;
      await Promise.race([
        new Promise((resolve) => waiters.push(resolve)),
        new Promise((resolve) => setTimeout(resolve, Math.min(100, Math.max(0, deadline - Date.now())))),
      ]);
    }
  }

  function messages() {
    const out = [];
    for (const line of received.join('').split('\n')) {
      const trimmed = line.trim();
      if (trimmed.startsWith('data:')) {
        try {
          out.push(JSON.parse(trimmed.slice('data:'.length).trim()));
        } catch {
          // ignore non-JSON data lines (heartbeats etc.)
        }
      }
    }
    return out;
  }

  return {
    response: res,
    status: res.status,
    headers: res.headers,
    text: () => received.join(''),
    messages,
    waitForText,
    async settle(ms) {
      await new Promise((resolve) => setTimeout(resolve, ms));
    },
    close() {
      controller.abort();
    },
    done: loop,
  };
}

describe('username login (POST /api/users)', () => {
  test('a new username returns 201 with id and username', async () => {
    await withServer(async (base) => {
      const res = await createUser(base, 'alice');
      assert.equal(res.status, 201, `expected 201, got ${res.status}: ${JSON.stringify(res.body)}`);
      const user = asUser(res.body);
      assert.ok(user.id !== undefined && user.id !== null && user.id !== '', 'user id must be present');
      assert.equal(user.username, 'alice');
    });
  });

  test('the same username again in any case returns 200 with the same id and stored username', async () => {
    await withServer(async (base) => {
      const first = asUser((await createUser(base, 'Alice')).body);
      assert.ok(first.id, 'first login must return an id');

      for (const variant of ['ALICE', 'alice', 'AlIcE']) {
        const res = await createUser(base, variant);
        assert.equal(res.status, 200, `${variant}: expected 200, got ${res.status}: ${JSON.stringify(res.body)}`);
        const again = asUser(res.body);
        assert.equal(String(again.id), String(first.id), `${variant} must log in as the same user`);
        assert.equal(again.username, 'Alice', 'the first-created display name is preserved');
      }
    });
  });

  test('different usernames get different ids', async () => {
    await withServer(async (base) => {
      const alice = asUser((await createUser(base, 'alice')).body);
      const bob = asUser((await createUser(base, 'bob')).body);
      assert.ok(alice.id && bob.id);
      assert.notEqual(String(alice.id), String(bob.id));
    });
  });

  test('surrounding whitespace is trimmed before validation/storage', async () => {
    await withServer(async (base) => {
      const res = await createUser(base, '  carol  ');
      assert.equal(res.status, 201, `expected 201, got ${res.status}: ${JSON.stringify(res.body)}`);
      assert.equal(asUser(res.body).username, 'carol');

      const again = await createUser(base, 'CAROL');
      assert.equal(again.status, 200);
      assert.equal(String(asUser(again.body).id), String(asUser(res.body).id));
    });
  });

  test('boundary-valid names are accepted (1 char, 20 chars, digits, underscore, hyphen)', async () => {
    await withServer(async (base) => {
      for (const name of ['a', 'a'.repeat(20), 'user_1', 'user-2', 'A9_-x']) {
        const res = await createUser(base, name);
        assert.equal(res.status, 201, `"${name}": expected 201, got ${res.status}: ${JSON.stringify(res.body)}`);
        assert.equal(asUser(res.body).username, name);
      }
    });
  });

  test('invalid usernames return 400', async () => {
    await withServer(async (base) => {
      const invalidBodies = [
        { username: '' },
        { username: '   ' },
        { username: 'a'.repeat(21) },
        { username: 'bad name' },
        { username: 'bad!' },
        { username: 'bad.name' },
        { username: 'bad/name' },
        { username: 'héllo' },
        {},
        { username: undefined },
        { username: null },
        { username: 123 },
        { username: true },
        { username: ['alice'] },
        { username: { name: 'alice' } },
      ];
      // JSON.stringify drops undefined; that case still exercises "missing".
      for (const body of invalidBodies) {
        const res = await postJson(base, '/api/users', body);
        assert.equal(
          res.status,
          400,
          `body ${JSON.stringify(body)}: expected 400, got ${res.status}: ${JSON.stringify(res.body)}`,
        );
      }
    });
  });

  test('an invalid attempt does not create a user that a later valid login collides with', async () => {
    await withServer(async (base) => {
      const bad = await createUser(base, 'bad name!');
      assert.equal(bad.status, 400);
      const good = await createUser(base, 'good_name');
      assert.equal(good.status, 201);
      assert.equal(asUser(good.body).username, 'good_name');
    });
  });
});

describe('messages (POST/GET /api/rooms/:id/messages)', () => {
  test('POST with a valid X-User-Id returns 201 with server-resolved sender, text and timestamp', async () => {
    await withServer(async (base) => {
      const alice = asUser((await createUser(base, 'alice')).body);
      const room = await createRoom(base, 'General');

      // Client attempts to spoof sender fields; server must resolve from header.
      const spoofed = await postJson(
        base,
        `/api/rooms/${encodeURIComponent(room.id)}/messages`,
        { text: 'hello room', username: 'mallory', userId: 'fake-id' },
        { 'X-User-Id': String(alice.id) },
      );
      assert.equal(spoofed.status, 201, `expected 201, got ${spoofed.status}: ${JSON.stringify(spoofed.body)}`);
      const msg = spoofed.body?.message ?? spoofed.body;
      assert.ok(msg.id !== undefined && msg.id !== null && msg.id !== '', 'message id must be present');
      assert.equal(String(msg.roomId), String(room.id));
      assert.equal(String(msg.userId), String(alice.id));
      assert.equal(msg.username, 'alice', 'sender username is resolved server-side from X-User-Id');
      assert.equal(msg.text, 'hello room');
      assert.ok(msg.createdAt, 'createdAt must be present');
      assert.ok(!Number.isNaN(Date.parse(msg.createdAt)), `createdAt must be a parseable timestamp, got ${msg.createdAt}`);
    });
  });

  test('POST with a missing X-User-Id returns 401 and adds no message', async () => {
    await withServer(async (base) => {
      const room = await createRoom(base, 'General');
      const res = await postMessage(base, room.id, 'no header', undefined);
      assert.equal(res.status, 401, `expected 401, got ${res.status}: ${JSON.stringify(res.body)}`);

      const listed = await getJson(base, `/api/rooms/${encodeURIComponent(room.id)}/messages`);
      assert.deepEqual(asMessageList(listed.body), []);
    });
  });

  test('POST with an unknown X-User-Id returns 401 and adds no message', async () => {
    await withServer(async (base) => {
      asUser((await createUser(base, 'alice')).body);
      const room = await createRoom(base, 'General');
      const res = await postMessage(base, room.id, 'unknown sender', 'no-such-user-id-99999');
      assert.equal(res.status, 401, `expected 401, got ${res.status}: ${JSON.stringify(res.body)}`);

      const listed = await getJson(base, `/api/rooms/${encodeURIComponent(room.id)}/messages`);
      assert.deepEqual(asMessageList(listed.body), []);
    });
  });

  test('POST with empty, whitespace-only or over-500-char text returns 400; exactly 500 is accepted', async () => {
    await withServer(async (base) => {
      const alice = asUser((await createUser(base, 'alice')).body);
      const room = await createRoom(base, 'General');

      for (const [label, text] of [
        ['empty', ''],
        ['whitespace only', '   \t\n '],
        ['501 chars', 'x'.repeat(501)],
      ]) {
        const res = await postMessage(base, room.id, text, alice.id);
        assert.equal(res.status, 400, `${label}: expected 400, got ${res.status}: ${JSON.stringify(res.body)}`);
      }

      const okRes = await postMessage(base, room.id, 'y'.repeat(500), alice.id);
      assert.equal(okRes.status, 201, `500 chars: expected 201, got ${okRes.status}`);

      const listed = await getJson(base, `/api/rooms/${encodeURIComponent(room.id)}/messages`);
      const messages = asMessageList(listed.body);
      assert.equal(messages.length, 1, 'only the valid 500-char message was stored');
      assert.equal(messages[0].text.length, 500);
    });
  });

  test('POST to an unknown room returns 404', async () => {
    await withServer(async (base) => {
      const alice = asUser((await createUser(base, 'alice')).body);
      const res = await postMessage(base, 'no-such-room-id-99999', 'hello?', alice.id);
      assert.equal(res.status, 404, `expected 404, got ${res.status}: ${JSON.stringify(res.body)}`);
    });
  });

  test('GET messages for an unknown room returns 404', async () => {
    await withServer(async (base) => {
      const res = await getJson(base, '/api/rooms/no-such-room-id-99999/messages');
      assert.equal(res.status, 404, `expected 404, got ${res.status}: ${JSON.stringify(res.body)}`);
    });
  });

  test('GET messages of an empty room returns 200 with an empty list', async () => {
    await withServer(async (base) => {
      const room = await createRoom(base, 'General');
      const res = await getJson(base, `/api/rooms/${encodeURIComponent(room.id)}/messages`);
      assert.equal(res.status, 200);
      assert.deepEqual(asMessageList(res.body), []);
    });
  });

  test('GET messages returns messages in chronological order with sender and text', async () => {
    await withServer(async (base) => {
      const alice = asUser((await createUser(base, 'alice')).body);
      const bob = asUser((await createUser(base, 'bob')).body);
      const room = await createRoom(base, 'General');

      await postMessage(base, room.id, 'first from alice', alice.id);
      await postMessage(base, room.id, 'second from bob', bob.id);
      await postMessage(base, room.id, 'third from alice', alice.id);

      const res = await getJson(base, `/api/rooms/${encodeURIComponent(room.id)}/messages`);
      assert.equal(res.status, 200);
      const messages = asMessageList(res.body);
      assert.deepEqual(
        messages.map((m) => m.text),
        ['first from alice', 'second from bob', 'third from alice'],
      );
      assert.deepEqual(
        messages.map((m) => m.username),
        ['alice', 'bob', 'alice'],
      );
      for (const m of messages) {
        assert.equal(String(m.roomId), String(room.id));
        assert.ok(m.id !== undefined && m.id !== null && m.id !== '');
        assert.ok(m.createdAt && !Number.isNaN(Date.parse(m.createdAt)));
      }
    });
  });

  test('GET messages returns only the last 100 messages when more were posted', async () => {
    await withServer(async (base) => {
      const alice = asUser((await createUser(base, 'alice')).body);
      const room = await createRoom(base, 'General');

      for (let i = 0; i < 105; i += 1) {
        const res = await postMessage(base, room.id, `msg-${i}`, alice.id);
        assert.equal(res.status, 201, `posting msg-${i}: ${JSON.stringify(res.body)}`);
      }

      const res = await getJson(base, `/api/rooms/${encodeURIComponent(room.id)}/messages`);
      assert.equal(res.status, 200);
      const messages = asMessageList(res.body);
      assert.equal(messages.length, 100, `expected the last 100 messages, got ${messages.length}`);
      assert.equal(messages[0].text, 'msg-5', 'the oldest returned message is the 6th posted (105 - 100)');
      assert.equal(messages[messages.length - 1].text, 'msg-104');
      // Chronological order.
      const numbers = messages.map((m) => Number(m.text.slice('msg-'.length)));
      const sorted = [...numbers].sort((a, b) => a - b);
      assert.deepEqual(numbers, sorted);
    });
  });

  test('messages are scoped to their room', async () => {
    await withServer(async (base) => {
      const alice = asUser((await createUser(base, 'alice')).body);
      const roomA = await createRoom(base, 'Room A');
      const roomB = await createRoom(base, 'Room B');

      await postMessage(base, roomA.id, 'only in A', alice.id);
      await postMessage(base, roomB.id, 'only in B', alice.id);

      const listA = asMessageList(
        (await getJson(base, `/api/rooms/${encodeURIComponent(roomA.id)}/messages`)).body,
      );
      const listB = asMessageList(
        (await getJson(base, `/api/rooms/${encodeURIComponent(roomB.id)}/messages`)).body,
      );
      assert.deepEqual(listA.map((m) => m.text), ['only in A']);
      assert.deepEqual(listB.map((m) => m.text), ['only in B']);
    });
  });
});

describe('SSE events (GET /api/rooms/:id/events)', () => {
  test('GET events for an unknown room returns 404', async () => {
    await withServer(async (base) => {
      const res = await fetch(`${base}/api/rooms/no-such-room-id-99999/events`, {
        headers: { Accept: 'text/event-stream' },
      });
      assert.equal(res.status, 404, `expected 404, got ${res.status}`);
      // Drain so the socket can close cleanly.
      await res.text().catch(() => '');
    });
  });

  test('a posted message arrives promptly on the events stream as data: JSON', async () => {
    await withServer(async (base) => {
      const alice = asUser((await createUser(base, 'alice')).body);
      const room = await createRoom(base, 'General');

      const stream = await connectEvents(base, room.id);
      try {
        assert.equal(stream.status, 200, `expected 200, got ${stream.status}`);
        const contentType = stream.headers.get('content-type') || '';
        assert.match(
          contentType,
          /text\/event-stream/i,
          `events Content-Type must be text/event-stream, got "${contentType}"`,
        );

        const posted = await postMessage(base, room.id, 'live hello', alice.id);
        assert.equal(posted.status, 201);

        const received = await stream.waitForText('live hello', 3000);
        assert.ok(received.includes('live hello'), `expected the posted message on the stream, got:\n${received}`);
        assert.match(received, /data:/, 'SSE payloads are sent as data: lines');

        const parsed = stream.messages();
        const match = parsed.find((m) => m.text === 'live hello');
        assert.ok(match, `stream data must be JSON parseable to the message: ${JSON.stringify(parsed)}`);
        assert.equal(match.username, 'alice');
        assert.equal(String(match.roomId), String(room.id));
        assert.equal(String(match.userId), String(alice.id));
        assert.ok(match.id !== undefined && match.id !== null && match.id !== '');
        assert.ok(match.createdAt && !Number.isNaN(Date.parse(match.createdAt)));
      } finally {
        stream.close();
      }
    });
  });

  test('events are room-scoped: messages for other rooms are not delivered', async () => {
    await withServer(async (base) => {
      const alice = asUser((await createUser(base, 'alice')).body);
      const roomA = await createRoom(base, 'Room A');
      const roomB = await createRoom(base, 'Room B');

      const stream = await connectEvents(base, roomA.id);
      try {
        assert.equal(stream.status, 200);

        const other = await postMessage(base, roomB.id, 'secret for room B only', alice.id);
        assert.equal(other.status, 201);

        await stream.settle(800);
        assert.ok(
          !stream.text().includes('secret for room B only'),
          `room A stream must not receive room B messages, got:\n${stream.text()}`,
        );

        const own = await postMessage(base, roomA.id, 'for room A', alice.id);
        assert.equal(own.status, 201);
        const received = await stream.waitForText('for room A', 3000);
        assert.ok(received.includes('for room A'), `room A message must arrive on its stream, got:\n${received}`);
        assert.ok(!received.includes('secret for room B only'));
      } finally {
        stream.close();
      }
    });
  });
});
