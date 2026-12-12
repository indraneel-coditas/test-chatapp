import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { createRoomStore } from './rooms.js';

const USERNAME_PATTERN = /^[A-Za-z0-9_-]{1,20}$/;

function sendJson(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Content-Length': Buffer.byteLength(payload),
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, X-User-Id, Accept',
  });
  res.end(payload);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8').trim();
      if (!text) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(text));
      } catch (error) {
        reject(error);
      }
    });
    req.on('error', reject);
  });
}

function pickMethod(obj, names) {
  for (const name of names) {
    if (obj && typeof obj[name] === 'function') return obj[name].bind(obj);
  }
  return null;
}

function resolveStore(roomStore) {
  if (roomStore) {
    const createRoom = pickMethod(roomStore, ['createRoom', 'create', 'addRoom', 'add']);
    const listRooms = pickMethod(roomStore, ['listRooms', 'list', 'getRooms', 'getAll', 'all']);
    const getRoom = pickMethod(roomStore, ['getRoom', 'getById', 'findById', 'find', 'get']);
    if (createRoom && listRooms && getRoom) {
      return {
        createRoom,
        listRooms,
        getRoom,
        createOrLoginUser: pickMethod(roomStore, [
          'createOrLoginUser',
          'loginUser',
          'createOrLogin',
          'upsertUser',
          'login',
          'createUser',
          'signIn',
        ]),
        getUserById: pickMethod(roomStore, ['getUserById', 'getUser', 'findUserById']),
        listMessages: pickMethod(roomStore, [
          'listMessages',
          'getMessages',
          'fetchMessages',
          'loadMessages',
        ]),
        createMessage: pickMethod(roomStore, ['createMessage', 'addMessage', 'postMessage']),
        subscribeToRoomEvents: pickMethod(roomStore, [
          'subscribeToRoomEvents',
          'subscribeToMessages',
          'subscribeToRoomMessages',
          'onRoomMessages',
          'subscribe',
        ]),
      };
    }
  }
  const store = createRoomStore();
  return {
    createRoom: store.createRoom,
    listRooms: store.listRooms,
    getRoom: store.getRoom,
    createOrLoginUser: store.createOrLoginUser,
    getUserById: store.getUserById,
    listMessages: store.listMessages,
    createMessage: store.createMessage,
    subscribeToRoomEvents: store.subscribeToRoomEvents,
  };
}

function httpStatusError(status, message) {
  const error = new Error(message);
  error.status = status;
  return error;
}

export function createApp(roomStore) {
  const store = resolveStore(roomStore);

  // Fallback chat state, used only if a custom room store without chat
  // methods was supplied. The bundled store provides all of these.
  const fallbackUsersByLower = new Map();
  const fallbackUsersById = new Map();
  const fallbackMessages = new Map();
  const fallbackSubscribers = new Map();
  let fallbackSeq = 0;

  function fallbackBroadcast(roomKey, message) {
    const subscribers = fallbackSubscribers.get(roomKey);
    if (!subscribers) return;
    for (const listener of [...subscribers]) {
      try {
        listener({ ...message });
      } catch {
        // ignore broken subscribers
      }
    }
  }

  function createOrLoginFallback(username) {
    if (typeof username !== 'string' || !USERNAME_PATTERN.test(username.trim())) {
      throw httpStatusError(400, 'Invalid username');
    }
    const displayName = username.trim();
    const key = displayName.toLowerCase();
    const existing = fallbackUsersByLower.get(key);
    if (existing) return { user: { ...existing }, isNew: false };
    fallbackSeq += 1;
    const user = {
      id: typeof randomUUID === 'function' ? randomUUID() : `user-${fallbackSeq}`,
      username: displayName,
    };
    fallbackUsersByLower.set(key, user);
    fallbackUsersById.set(String(user.id), user);
    return { user: { ...user }, isNew: true };
  }

  function getUserByIdFallback(id) {
    if (id === undefined || id === null) return null;
    const found = fallbackUsersById.get(String(id));
    return found ? { ...found } : null;
  }

  function createOrLoginUser(username) {
    if (store.createOrLoginUser) return store.createOrLoginUser(username);
    return createOrLoginFallback(username);
  }

  function getUserById(id) {
    if (store.getUserById) return store.getUserById(id);
    return getUserByIdFallback(id);
  }

  function listMessages(roomId) {
    if (store.listMessages) return store.listMessages(roomId);
    return [...(fallbackMessages.get(String(roomId)) || [])].slice(-100);
  }

  function createMessage(input) {
    if (store.createMessage) {
      // Our store accepts (roomId, userId, text) positionally.
      try {
        return store.createMessage(input.roomId, input.userId, input.text);
      } catch (error) {
        // Stores expecting a single object argument re-throw status errors
        // themselves; only fall through on a shape mismatch.
        if (error && typeof error.status === 'number') throw error;
        return store.createMessage(input);
      }
    }
    const room = store.getRoom(input.roomId);
    if (!room) throw httpStatusError(404, 'Room not found');
    const user = getUserByIdFallback(input.userId);
    if (!user) throw httpStatusError(401, 'Unauthorized');
    if (typeof input.text !== 'string' || !input.text.trim() || input.text.length > 500) {
      throw httpStatusError(400, 'Invalid message');
    }
    fallbackSeq += 1;
    const message = {
      id: typeof randomUUID === 'function' ? randomUUID() : `msg-${fallbackSeq}`,
      roomId: room.id,
      userId: user.id,
      username: user.username,
      text: input.text,
      createdAt: new Date().toISOString(),
    };
    const key = String(room.id);
    fallbackMessages.set(key, [...(fallbackMessages.get(key) || []), message]);
    fallbackBroadcast(key, message);
    return { ...message };
  }

  function subscribeToRoomEvents(roomId, listener) {
    if (store.subscribeToRoomEvents) {
      return store.subscribeToRoomEvents(roomId, listener);
    }
    const key = String(roomId);
    let subscribers = fallbackSubscribers.get(key);
    if (!subscribers) {
      subscribers = new Set();
      fallbackSubscribers.set(key, subscribers);
    }
    subscribers.add(listener);
    return () => {
      subscribers.delete(listener);
      if (subscribers.size === 0) fallbackSubscribers.delete(key);
    };
  }

  function closeSubscription(handle) {
    if (!handle) return;
    try {
      if (typeof handle === 'function') handle();
      else if (typeof handle.close === 'function') handle.close();
      else if (typeof handle.unsubscribe === 'function') handle.unsubscribe();
    } catch {
      // ignore
    }
  }

  return async function app(req, res) {
    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, X-User-Id, Accept',
      });
      res.end();
      return;
    }

    let pathname;
    try {
      pathname = new URL(req.url || '/', 'http://localhost').pathname;
    } catch {
      pathname = req.url || '/';
    }
    // Tolerate a trailing slash.
    if (pathname.length > 1 && pathname.endsWith('/')) {
      pathname = pathname.slice(0, -1);
    }

    try {
      if (req.method === 'GET' && pathname === '/api/health') {
        sendJson(res, 200, { ok: true });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/users') {
        let body;
        try {
          body = await readBody(req);
        } catch {
          sendJson(res, 400, { error: 'Invalid JSON body' });
          return;
        }
        // The contract field is `username`; accept `name` as a fallback
        // only when username is absent (a non-string username still 400s).
        const rawUsername =
          body && typeof body === 'object' && 'username' in body
            ? body.username
            : body?.name;
        try {
          const result = createOrLoginUser(rawUsername);
          const user = result?.user ?? result;
          const isNew = result && typeof result === 'object' && 'isNew' in result ? result.isNew : true;
          if (!user || typeof user !== 'object' || user.id == null || typeof user.username !== 'string') {
            throw httpStatusError(400, 'Invalid username');
          }
          sendJson(res, isNew ? 201 : 200, { id: user.id, username: user.username });
        } catch (error) {
          const status = error && typeof error.status === 'number' ? error.status : 400;
          sendJson(res, status === 400 ? 400 : 400, {
            error: error?.message || 'Invalid username',
          });
        }
        return;
      }

      if (req.method === 'GET' && pathname === '/api/rooms') {
        sendJson(res, 200, store.listRooms());
        return;
      }

      if (req.method === 'POST' && pathname === '/api/rooms') {
        let body;
        try {
          body = await readBody(req);
        } catch {
          sendJson(res, 400, { error: 'Invalid JSON body' });
          return;
        }
        const rawName = body?.name ?? body?.roomName;
        if (typeof rawName !== 'string' || !rawName.trim()) {
          sendJson(res, 400, { error: 'Room name is required' });
          return;
        }
        let room;
        try {
          room = store.createRoom(rawName);
        } catch {
          sendJson(res, 400, { error: 'Room name is required' });
          return;
        }
        sendJson(res, 201, room);
        return;
      }

      const joinMatch = pathname.match(/^\/api\/rooms\/([^/]+)\/join$/);
      if (req.method === 'POST' && joinMatch) {
        // Drain any request body (join is usually sent with `{}` or no body).
        try {
          await readBody(req);
        } catch {
          // An unparseable join body does not change the outcome; the room
          // lookup below decides between 200 and 404.
        }
        const id = decodeURIComponent(joinMatch[1]);
        const room = store.getRoom(id);
        if (!room) {
          sendJson(res, 404, { error: 'Room not found' });
          return;
        }
        sendJson(res, 200, room);
        return;
      }

      const messagesMatch = pathname.match(/^\/api\/rooms\/([^/]+)\/messages$/);
      if (messagesMatch && (req.method === 'GET' || req.method === 'POST')) {
        const id = decodeURIComponent(messagesMatch[1]);
        if (req.method === 'GET') {
          const room = store.getRoom(id);
          if (!room) {
            sendJson(res, 404, { error: 'Room not found' });
            return;
          }
          sendJson(res, 200, listMessages(room.id));
          return;
        }

        // POST a message.
        let body;
        try {
          body = await readBody(req);
        } catch {
          sendJson(res, 400, { error: 'Invalid JSON body' });
          return;
        }
        const room = store.getRoom(id);
        if (!room) {
          sendJson(res, 404, { error: 'Room not found' });
          return;
        }
        const headerUserId = req.headers['x-user-id'];
        const userId = Array.isArray(headerUserId) ? headerUserId[0] : headerUserId;
        if (!userId || !getUserById(userId)) {
          sendJson(res, 401, { error: 'Unauthorized' });
          return;
        }
        const text = body?.text ?? body?.message ?? body?.content;
        try {
          const message = createMessage({ roomId: room.id, userId, text });
          sendJson(res, 201, message);
        } catch (error) {
          const status = error && typeof error.status === 'number' ? error.status : 400;
          sendJson(res, status, { error: error?.message || 'Invalid message' });
        }
        return;
      }

      const eventsMatch = pathname.match(/^\/api\/rooms\/([^/]+)\/events$/);
      if (req.method === 'GET' && eventsMatch) {
        const id = decodeURIComponent(eventsMatch[1]);
        const room = store.getRoom(id);
        if (!room) {
          sendJson(res, 404, { error: 'Room not found' });
          return;
        }

        res.writeHead(200, {
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'no-cache',
          Connection: 'keep-alive',
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Headers': 'Content-Type, X-User-Id, Accept',
        });
        if (typeof res.flushHeaders === 'function') res.flushHeaders();
        // Initial comment flushes the headers and tells proxies this is a stream.
        try {
          res.write(': connected\n\n');
        } catch {
          // client already gone
        }

        const listener = (message) => {
          try {
            res.write(`data: ${JSON.stringify(message)}\n\n`);
          } catch {
            // client went away; cleanup runs on close
          }
        };
        const subscription = subscribeToRoomEvents(room.id, listener);

        let heartbeat = null;
        if (typeof setInterval === 'function') {
          heartbeat = setInterval(() => {
            try {
              res.write(': ping\n\n');
            } catch {
              // ignore
            }
          }, 25000);
          if (heartbeat && typeof heartbeat.unref === 'function') heartbeat.unref();
        }

        let cleanedUp = false;
        const cleanup = () => {
          if (cleanedUp) return;
          cleanedUp = true;
          if (heartbeat) clearInterval(heartbeat);
          closeSubscription(subscription);
        };
        req.on('close', cleanup);
        res.on('close', cleanup);
        res.on('error', cleanup);
        return;
      }

      sendJson(res, 404, { error: 'Not found' });
    } catch (error) {
      if (!res.headersSent) {
        sendJson(res, 500, { error: 'Internal server error' });
      } else {
        res.end();
      }
    }
  };
}

export function createServer(roomStore) {
  return http.createServer(createApp(roomStore));
}

export const buildApp = createApp;
export const makeApp = createApp;

export default createApp;
