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

function unwrapUser(data) {
  if (data && typeof data === 'object' && !Array.isArray(data)) {
    return data.user ?? data.data ?? data;
  }
  return data;
}

function unwrapMessage(data) {
  if (data && typeof data === 'object' && !Array.isArray(data)) {
    return data.message ?? data.data ?? data;
  }
  return data;
}

function unwrapMessageList(data) {
  if (Array.isArray(data)) return data;
  if (data && Array.isArray(data.messages)) return data.messages;
  if (data && Array.isArray(data.data)) return data.data;
  return [];
}

function roomNameFrom(arg) {
  if (typeof arg === 'string') return arg;
  if (arg && typeof arg === 'object') return arg.name ?? arg.roomName ?? '';
  return arg == null ? '' : String(arg);
}

function roomIdFrom(arg) {
  if (arg && typeof arg === 'object') {
    return arg.roomId ?? arg.room_id ?? arg.id ?? arg.name;
  }
  return arg;
}

function usernameFrom(arg) {
  if (typeof arg === 'string') return arg;
  if (arg && typeof arg === 'object') {
    return arg.username ?? arg.userName ?? arg.name ?? '';
  }
  return arg == null ? '' : String(arg);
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

export async function login(usernameOrInput) {
  const username = usernameFrom(usernameOrInput);
  const response = await fetch('/api/users', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({ username }),
  });
  const data = await parseResponse(response);
  return unwrapUser(data);
}

export async function listMessages(roomIdOrInput) {
  const roomId = roomIdFrom(roomIdOrInput);
  const response = await fetch(`/api/rooms/${encodeURIComponent(roomId)}/messages`, {
    method: 'GET',
    headers: { Accept: 'application/json' },
  });
  const data = await parseResponse(response);
  return unwrapMessageList(data);
}

// Canonical call: sendMessage(roomId, text, userId). Also accepts an
// options object: sendMessage(roomId, { text, userId }) or
// sendMessage({ roomId, text, userId }).
export async function sendMessage(roomIdOrInput, textOrInput, userIdArg) {
  let roomId;
  let text;
  let userId;

  if (roomIdOrInput && typeof roomIdOrInput === 'object') {
    roomId = roomIdFrom(roomIdOrInput);
    text = roomIdOrInput.text ?? roomIdOrInput.message ?? roomIdOrInput.content;
    userId =
      roomIdOrInput.userId ?? roomIdOrInput.user_id ?? roomIdOrInput.user?.id ?? userIdArg;
  } else {
    roomId = roomIdOrInput;
    if (textOrInput && typeof textOrInput === 'object') {
      text = textOrInput.text ?? textOrInput.message ?? textOrInput.content;
      userId =
        textOrInput.userId ?? textOrInput.user_id ?? textOrInput.user?.id ?? userIdArg;
    } else {
      text = textOrInput;
      userId = userIdArg;
    }
  }
  if (userId && typeof userId === 'object') {
    userId = userId.id ?? userId.userId;
  }

  const headers = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
  };
  if (userId !== undefined && userId !== null && userId !== '') {
    headers['X-User-Id'] = String(userId);
  }
  const response = await fetch(`/api/rooms/${encodeURIComponent(roomId)}/messages`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ text }),
  });
  const data = await parseResponse(response);
  return unwrapMessage(data);
}

// Subscribe to a room's SSE stream. Calls onMessage with the parsed JSON
// message for every new message. Returns the EventSource (call .close()
// to unsubscribe), or a no-op handle where EventSource is unavailable.
export function subscribeToRoomEvents(roomIdOrInput, onMessageOrOptions) {
  const roomId = roomIdFrom(roomIdOrInput);
  const onMessage =
    typeof onMessageOrOptions === 'function'
      ? onMessageOrOptions
      : onMessageOrOptions?.onMessage ||
        onMessageOrOptions?.onmessage ||
        onMessageOrOptions?.handleMessage ||
        onMessageOrOptions?.callback ||
        null;

  const noopHandle = {
    close() {},
    unsubscribe() {},
  };
  if (typeof EventSource === 'undefined') {
    return noopHandle;
  }

  let source;
  try {
    source = new EventSource(`/api/rooms/${encodeURIComponent(roomId)}/events`);
  } catch {
    return noopHandle;
  }

  const listener = (event) => {
    let data = event;
    if (event && typeof event.data === 'string') {
      try {
        data = JSON.parse(event.data);
      } catch {
        data = event.data;
      }
    }
    if (typeof onMessage === 'function') {
      try {
        onMessage(data);
      } catch {
        // ignore handler errors
      }
    }
  };

  if (typeof source.addEventListener === 'function') {
    source.addEventListener('message', listener);
  } else {
    source.onmessage = listener;
  }
  return source;
}

// Aliases, for convenience.
export const fetchRooms = listRooms;
export const getRooms = listRooms;
export const loadRooms = listRooms;
export const fetchChatRooms = listRooms;
export const addRoom = createRoom;
export const createChatRoom = createRoom;
export const joinChatRoom = joinRoom;
export const loginUser = login;
export const createOrLoginUser = login;
export const createOrGetUser = login;
export const getOrCreateUser = login;
export const createUser = login;
export const signIn = login;
export const authenticate = login;
export const getMessages = listMessages;
export const fetchMessages = listMessages;
export const loadMessages = listMessages;
export const postMessage = sendMessage;
export const createMessage = sendMessage;
export const subscribeToMessages = subscribeToRoomEvents;
export const subscribeToRoomMessages = subscribeToRoomEvents;
export const onRoomMessages = subscribeToRoomEvents;
export const connectToRoomEvents = subscribeToRoomEvents;
export const openEventStream = subscribeToRoomEvents;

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
  login,
  loginUser,
  createOrLoginUser,
  createUser,
  signIn,
  listMessages,
  getMessages,
  fetchMessages,
  loadMessages,
  sendMessage,
  postMessage,
  createMessage,
  subscribeToRoomEvents,
  subscribeToMessages,
  subscribeToRoomMessages,
  onRoomMessages,
  connectToRoomEvents,
  openEventStream,
};
