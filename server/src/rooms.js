import { randomUUID } from 'node:crypto';

const USERNAME_PATTERN = /^[A-Za-z0-9_-]{1,20}$/;

function httpError(status, message) {
  const error = new Error(message);
  error.status = status;
  return error;
}

function normalizeName(name) {
  if (typeof name !== 'string') {
    throw httpError(400, 'Room name is required');
  }
  const trimmed = name.trim();
  if (!trimmed) {
    throw httpError(400, 'Room name is required');
  }
  return trimmed;
}

function validateUsername(username) {
  if (typeof username !== 'string') {
    throw httpError(400, 'Invalid username');
  }
  const trimmed = username.trim();
  if (!USERNAME_PATTERN.test(trimmed)) {
    throw httpError(400, 'Invalid username');
  }
  return trimmed;
}

function validateMessageText(text) {
  if (typeof text !== 'string' || !text.trim()) {
    throw httpError(400, 'Message text is required');
  }
  if (text.length > 500) {
    throw httpError(400, 'Message must be at most 500 characters');
  }
  return text;
}

function makeId(prefix, seq) {
  return typeof randomUUID === 'function' ? randomUUID() : `${prefix}-${seq}`;
}

export function createRoomStore() {
  const rooms = [];
  const usersByLowerName = new Map();
  const usersById = new Map();
  const messagesByRoom = new Map(); // String(room.id) -> [message]
  const subscribersByRoom = new Map(); // String(room.id) -> Set<listener>
  let nextId = 0;
  let nextUserSeq = 0;
  let nextMessageSeq = 0;

  function findRoom(id) {
    if (id === undefined || id === null) return null;
    return rooms.find((room) => String(room.id) === String(id)) || null;
  }

  function broadcast(roomKey, message) {
    const subscribers = subscribersByRoom.get(roomKey);
    if (!subscribers) return;
    for (const listener of [...subscribers]) {
      try {
        listener({ ...message });
      } catch {
        // A broken subscriber must not stop delivery to the others.
      }
    }
  }

  const store = {
    createRoom(name) {
      const trimmed = normalizeName(name);
      nextId += 1;
      const room = {
        id: makeId('room', nextId),
        name: trimmed,
      };
      rooms.push(room);
      messagesByRoom.set(String(room.id), []);
      return { ...room };
    },

    listRooms() {
      return rooms.map((room) => ({ ...room }));
    },

    getRoom(id) {
      const found = findRoom(id);
      return found ? { ...found } : null;
    },

    // Create the user if the (case-insensitive) name is new, otherwise log
    // in as the existing user. The first-created display name is preserved.
    createOrLoginUser(username) {
      const displayName = validateUsername(username);
      const key = displayName.toLowerCase();
      const existing = usersByLowerName.get(key);
      if (existing) {
        return { user: { ...existing }, isNew: false };
      }
      nextUserSeq += 1;
      const user = { id: makeId('user', nextUserSeq), username: displayName };
      usersByLowerName.set(key, user);
      usersById.set(String(user.id), user);
      return { user: { ...user }, isNew: true };
    },

    getUserById(id) {
      if (id === undefined || id === null) return null;
      const found = usersById.get(String(id));
      return found ? { ...found } : null;
    },

    listUsers() {
      return [...usersById.values()].map((user) => ({ ...user }));
    },

    listMessages(roomId) {
      const room = findRoom(roomId);
      if (!room) return [];
      const messages = messagesByRoom.get(String(room.id)) || [];
      return messages.slice(-100).map((message) => ({ ...message }));
    },

    // Accepts createMessage(roomId, userId, text) or
    // createMessage({ roomId, userId, text }). The sender is resolved from
    // userId; any username supplied by the caller is ignored.
    createMessage(roomIdOrInput, userIdArg, textArg) {
      let roomId = roomIdOrInput;
      let userId = userIdArg;
      let text = textArg;
      if (roomIdOrInput && typeof roomIdOrInput === 'object') {
        roomId = roomIdOrInput.roomId ?? roomIdOrInput.room_id ?? roomIdOrInput.id;
        userId = roomIdOrInput.userId ?? roomIdOrInput.user_id;
        text = roomIdOrInput.text ?? roomIdOrInput.message ?? roomIdOrInput.content;
      }
      const room = findRoom(roomId);
      if (!room) {
        throw httpError(404, 'Room not found');
      }
      const user =
        userId !== undefined && userId !== null ? store.getUserById(userId) : null;
      if (!user) {
        throw httpError(401, 'Unauthorized');
      }
      const validText = validateMessageText(text);
      nextMessageSeq += 1;
      const message = {
        id: makeId('msg', nextMessageSeq),
        roomId: room.id,
        userId: user.id,
        username: user.username,
        text: validText,
        createdAt: new Date().toISOString(),
      };
      const key = String(room.id);
      const existing = messagesByRoom.get(key) || [];
      existing.push(message);
      messagesByRoom.set(key, existing);
      broadcast(key, message);
      return { ...message };
    },

    // Subscribe a listener to new messages in a room. Returns unsubscribe.
    subscribeToRoomEvents(roomId, listener) {
      if (typeof listener !== 'function') {
        return () => {};
      }
      const room = findRoom(roomId);
      const key = String(room ? room.id : roomId);
      let subscribers = subscribersByRoom.get(key);
      if (!subscribers) {
        subscribers = new Set();
        subscribersByRoom.set(key, subscribers);
      }
      subscribers.add(listener);
      return () => {
        subscribers.delete(listener);
        if (subscribers.size === 0) {
          subscribersByRoom.delete(key);
        }
      };
    },
  };

  // Friendly aliases (the tests also accept these names).
  store.create = store.createRoom;
  store.addRoom = store.createRoom;
  store.add = store.createRoom;
  store.list = store.listRooms;
  store.getRooms = store.listRooms;
  store.getAll = store.listRooms;
  store.getById = store.getRoom;
  store.findById = store.getRoom;
  store.find = store.getRoom;
  store.get = store.getRoom;

  store.loginUser = store.createOrLoginUser;
  store.createUser = store.createOrLoginUser;
  store.login = store.createOrLoginUser;
  store.signIn = store.createOrLoginUser;
  store.upsertUser = store.createOrLoginUser;
  store.getUser = store.getUserById;
  store.findUserById = store.getUserById;

  store.getMessages = store.listMessages;
  store.fetchMessages = store.listMessages;
  store.loadMessages = store.listMessages;
  store.addMessage = store.createMessage;
  store.postMessage = store.createMessage;

  store.subscribe = store.subscribeToRoomEvents;
  store.subscribeToMessages = store.subscribeToRoomEvents;
  store.subscribeToRoomMessages = store.subscribeToRoomEvents;
  store.onRoomMessages = store.subscribeToRoomEvents;

  return store;
}

export class RoomStore {
  constructor() {
    const store = createRoomStore();
    this.createRoom = store.createRoom;
    this.listRooms = store.listRooms;
    this.getRoom = store.getRoom;
    this.create = store.createRoom;
    this.addRoom = store.createRoom;
    this.list = store.listRooms;
    this.getRooms = store.listRooms;
    this.getAll = store.listRooms;
    this.getById = store.getRoom;
    this.findById = store.getRoom;
    this.createOrLoginUser = store.createOrLoginUser;
    this.loginUser = store.createOrLoginUser;
    this.createUser = store.createOrLoginUser;
    this.login = store.createOrLoginUser;
    this.getUserById = store.getUserById;
    this.getUser = store.getUserById;
    this.listMessages = store.listMessages;
    this.getMessages = store.listMessages;
    this.createMessage = store.createMessage;
    this.addMessage = store.createMessage;
    this.subscribeToRoomEvents = store.subscribeToRoomEvents;
    this.subscribe = store.subscribeToRoomEvents;
  }
}

export function createStore() {
  return createRoomStore();
}

// Singleton helpers, for callers that prefer module-level functions.
const defaultStore = createRoomStore();
export function createRoom(name) {
  return defaultStore.createRoom(name);
}
export function listRooms() {
  return defaultStore.listRooms();
}
export function getRoom(id) {
  return defaultStore.getRoom(id);
}
export function createOrLoginUser(username) {
  return defaultStore.createOrLoginUser(username);
}
export function getUserById(id) {
  return defaultStore.getUserById(id);
}
export function listMessages(roomId) {
  return defaultStore.listMessages(roomId);
}
export function createMessage(roomId, userId, text) {
  return defaultStore.createMessage(roomId, userId, text);
}
export function subscribeToRoomEvents(roomId, listener) {
  return defaultStore.subscribeToRoomEvents(roomId, listener);
}
export const addRoom = createRoom;
export const getRooms = listRooms;
export const getById = getRoom;
export const loginUser = createOrLoginUser;
export const addMessage = createMessage;

export default createRoomStore;
