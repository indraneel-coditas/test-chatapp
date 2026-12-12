import http from 'node:http';
import { createRoomStore } from './rooms.js';

function sendJson(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Content-Length': Buffer.byteLength(payload),
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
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
      return { createRoom, listRooms, getRoom };
    }
  }
  const store = createRoomStore();
  return {
    createRoom: store.createRoom,
    listRooms: store.listRooms,
    getRoom: store.getRoom,
  };
}

export function createApp(roomStore) {
  const store = resolveStore(roomStore);

  return async function app(req, res) {
    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type',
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
