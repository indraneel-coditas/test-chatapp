async function parseResponse(response) {
  let data = null;
  if (typeof response.json === 'function') {
    data = await response.json().catch(() => null);
  }
  if (!response.ok) {
    const message =
      (data && typeof data === 'object' && (data.error || data.message)) ||
      `Request failed with status ${response.status}`;
    const error = new Error(message);
    error.status = response.status;
    error.data = data;
    throw error;
  }
  return data;
}

function unwrapRoom(data) {
  if (data && typeof data === 'object' && !Array.isArray(data)) {
    return data.room ?? data.data ?? data;
  }
  return data;
}

function unwrapRoomList(data) {
  if (Array.isArray(data)) return data;
  if (data && Array.isArray(data.rooms)) return data.rooms;
  if (data && Array.isArray(data.data)) return data.data;
  return data;
}

function roomNameFrom(arg) {
  if (typeof arg === 'string') return arg;
  if (arg && typeof arg === 'object') return arg.name ?? arg.roomName ?? '';
  return arg == null ? '' : String(arg);
}

function roomIdFrom(arg) {
  if (arg && typeof arg === 'object') return arg.id ?? arg.name;
  return arg;
}

export async function listRooms() {
  const response = await fetch('/api/rooms', {
    method: 'GET',
    headers: { Accept: 'application/json' },
  });
  const data = await parseResponse(response);
  return unwrapRoomList(data);
}

export async function createRoom(name) {
  const roomName = roomNameFrom(name);
  const response = await fetch('/api/rooms', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({ name: roomName }),
  });
  const data = await parseResponse(response);
  return unwrapRoom(data);
}

export async function joinRoom(id) {
  const roomId = roomIdFrom(id);
  const response = await fetch(`/api/rooms/${encodeURIComponent(roomId)}/join`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({}),
  });
  const data = await parseResponse(response);
  return unwrapRoom(data);
}

// Aliases, for convenience.
export const fetchRooms = listRooms;
export const getRooms = listRooms;
export const loadRooms = listRooms;
export const fetchChatRooms = listRooms;
export const addRoom = createRoom;
export const createChatRoom = createRoom;
export const joinChatRoom = joinRoom;

export default {
  listRooms,
  fetchRooms,
  getRooms,
  loadRooms,
  fetchChatRooms,
  createRoom,
  addRoom,
  createChatRoom,
  joinRoom,
  joinChatRoom,
};
