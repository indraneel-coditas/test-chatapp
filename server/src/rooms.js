import { randomUUID } from 'node:crypto';

function normalizeName(name) {
  if (typeof name !== 'string') {
    const error = new Error('Room name is required');
    error.status = 400;
    throw error;
  }
  const trimmed = name.trim();
  if (!trimmed) {
    const error = new Error('Room name is required');
    error.status = 400;
    throw error;
  }
  return trimmed;
}

export function createRoomStore() {
  const rooms = [];
  let nextId = 0;

  const store = {
    createRoom(name) {
      const trimmed = normalizeName(name);
      nextId += 1;
      const room = {
        id: typeof randomUUID === 'function' ? randomUUID() : `room-${nextId}`,
        name: trimmed,
      };
      rooms.push(room);
      return { ...room };
    },

    listRooms() {
      return rooms.map((room) => ({ ...room }));
    },

    getRoom(id) {
      if (id === undefined || id === null) return null;
      const found = rooms.find((room) => String(room.id) === String(id));
      return found ? { ...found } : null;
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
export const addRoom = createRoom;
export const getRooms = listRooms;
export const getById = getRoom;

export default createRoomStore;
