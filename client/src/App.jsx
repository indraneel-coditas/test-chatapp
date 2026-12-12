import { useEffect, useState } from 'react';
import {
  listRooms,
  createRoom,
  joinRoom,
  login,
  listMessages,
  sendMessage,
  subscribeToRoomEvents,
} from './api.js';

const SESSION_KEY = 'user';
const USERNAME_PATTERN = /^[A-Za-z0-9_-]{1,20}$/;
const USERNAME_ERROR =
  'Invalid username: use 1-20 characters (letters, digits, _ or -)';

function asRoomList(value) {
  if (Array.isArray(value)) return value;
  if (value && Array.isArray(value.rooms)) return value.rooms;
  if (value && Array.isArray(value.data)) return value.data;
  return [];
}

function asRoom(value, fallback) {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value.room ?? value.data ?? value;
  }
  return fallback ?? value;
}

function asUser(value) {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value.user ?? value.data ?? value;
  }
  return value;
}

function asMessageList(value) {
  if (Array.isArray(value)) return value;
  if (value && Array.isArray(value.messages)) return value.messages;
  if (value && Array.isArray(value.data)) return value.data;
  return [];
}

function loadStoredUser() {
  try {
    const raw = window.sessionStorage.getItem(SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (
      parsed &&
      typeof parsed === 'object' &&
      parsed.id !== undefined &&
      parsed.id !== null &&
      typeof parsed.username === 'string' &&
      parsed.username
    ) {
      return { id: parsed.id, username: parsed.username };
    }
  } catch {
    // Corrupt/absent storage: show the login screen.
  }
  return null;
}

// Normalise a message coming from the REST response, an SSE payload or an
// SSE-style event object into one shape. Returns null for non-messages.
function normalizeMessage(raw) {
  let candidate = raw;
  if (typeof candidate === 'string') {
    try {
      candidate = JSON.parse(candidate);
    } catch {
      return null;
    }
  }
  if (!candidate || typeof candidate !== 'object') return null;
  if (
    candidate.text === undefined &&
    typeof candidate.data === 'string'
  ) {
    try {
      const parsed = JSON.parse(candidate.data);
      if (parsed && typeof parsed === 'object' && parsed.text !== undefined) {
        candidate = parsed;
      }
    } catch {
      // keep candidate as-is; it will fail the text check below
    }
  }
  if (candidate.message && typeof candidate.message === 'object') {
    candidate = candidate.message;
  }
  const text = candidate.text ?? candidate.message ?? candidate.content;
  if (text === undefined || text === null) return null;
  const createdAt =
    candidate.createdAt ??
    candidate.timestamp ??
    candidate.time ??
    candidate.created_at ??
    new Date().toISOString();
  const userId = candidate.userId ?? candidate.user_id ?? candidate.senderId;
  const username =
    candidate.username ??
    candidate.userName ??
    candidate.sender ??
    candidate.author ??
    candidate.user?.username;
  const roomId = candidate.roomId ?? candidate.room_id;
  let id = candidate.id ?? candidate._id;
  if (id === undefined || id === null) {
    id = `local-${roomId ?? ''}|${userId ?? ''}|${username ?? ''}|${String(text)}|${String(createdAt)}`;
  }
  return {
    id,
    roomId,
    userId,
    username,
    text: String(text),
    createdAt,
  };
}

function messageKey(message) {
  if (!message) return '';
  if (message.id !== undefined && message.id !== null && message.id !== '') {
    return `id:${String(message.id)}`;
  }
  return `composite:${message.roomId ?? ''}|${message.userId ?? ''}|${message.username ?? ''}|${message.text}|${message.createdAt}`;
}

function addMessage(previous, message) {
  if (!message) return previous;
  const key = messageKey(message);
  if (previous.some((existing) => messageKey(existing) === key)) {
    return previous;
  }
  return [...previous, message];
}

function formatTime(createdAt) {
  if (!createdAt) return '';
  const date = new Date(createdAt);
  if (Number.isNaN(date.getTime())) return String(createdAt);
  const hours = String(date.getHours()).padStart(2, '0');
  const minutes = String(date.getMinutes()).padStart(2, '0');
  return `${hours}:${minutes}`;
}

function closeSubscription(handle) {
  if (!handle) return;
  try {
    if (typeof handle === 'function') {
      if (typeof handle.close === 'function') handle.close();
      else handle();
    } else if (typeof handle.close === 'function') {
      handle.close();
    } else if (typeof handle.unsubscribe === 'function') {
      handle.unsubscribe();
    }
  } catch {
    // already closed
  }
}

export default function App() {
  const [user, setUser] = useState(loadStoredUser);
  const [usernameInput, setUsernameInput] = useState('');
  const [loginError, setLoginError] = useState('');
  const [rooms, setRooms] = useState([]);
  const [roomName, setRoomName] = useState('');
  const [joinedRoom, setJoinedRoom] = useState(null);
  const [messages, setMessages] = useState([]);
  const [messageText, setMessageText] = useState('');
  const [error, setError] = useState('');
  const [chatError, setChatError] = useState('');
  const [loading, setLoading] = useState(true);

  // Lobby: load rooms on entering it and keep the list live (~1s polling).
  useEffect(() => {
    if (!user || joinedRoom) return undefined;
    let cancelled = false;

    async function loadRooms() {
      try {
        const result = await listRooms();
        if (cancelled) return;
        const serverRooms = asRoomList(result);
        setRooms((previous) => {
          // Keep optimistically added rooms that a stale snapshot missed.
          const extras = previous.filter(
            (room) =>
              !serverRooms.some(
                (serverRoom) => String(serverRoom.id) === String(room.id),
              ),
          );
          return [...serverRooms, ...extras];
        });
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Could not load chat rooms');
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    }

    loadRooms();
    const timer = setInterval(loadRooms, 1000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [user, joinedRoom]);

  // Chat: on join, subscribe to live messages and load recent history.
  const joinedRoomId = joinedRoom?.id;
  useEffect(() => {
    if (!joinedRoomId || !user) return undefined;
    let cancelled = false;

    const handleIncoming = (raw) => {
      const message = normalizeMessage(raw);
      if (message) {
        setMessages((previous) => addMessage(previous, message));
      }
    };

    let subscription = null;
    try {
      if (typeof subscribeToRoomEvents === 'function') {
        subscription = subscribeToRoomEvents(joinedRoomId, handleIncoming);
      } else if (typeof EventSource !== 'undefined') {
        const source = new EventSource(
          `/api/rooms/${encodeURIComponent(joinedRoomId)}/events`,
        );
        source.onmessage = handleIncoming;
        subscription = source;
      }
    } catch {
      subscription = null;
    }

    (async () => {
      try {
        if (typeof listMessages !== 'function') return;
        const result = await listMessages(joinedRoomId);
        if (cancelled) return;
        const loaded = asMessageList(result)
          .map(normalizeMessage)
          .filter(Boolean);
        setMessages((previous) => {
          let merged = [...loaded];
          // Keep anything that arrived over SSE while history was loading.
          for (const message of previous) {
            merged = addMessage(merged, message);
          }
          return merged;
        });
      } catch (err) {
        if (!cancelled) {
          setChatError(
            err instanceof Error ? err.message : 'Could not load messages',
          );
        }
      }
    })();

    return () => {
      cancelled = true;
      closeSubscription(subscription);
    };
  }, [joinedRoomId, user]);

  async function handleLogin(event) {
    if (event && typeof event.preventDefault === 'function') {
      event.preventDefault();
    }
    const candidate = usernameInput.trim();
    if (!USERNAME_PATTERN.test(candidate)) {
      setLoginError(USERNAME_ERROR);
      return;
    }
    setLoginError('');
    try {
      const result = asUser(await login(candidate));
      if (!result || typeof result !== 'object' || result.id == null || !result.username) {
        throw new Error(USERNAME_ERROR);
      }
      const signedInUser = { id: result.id, username: result.username };
      try {
        window.sessionStorage.setItem(SESSION_KEY, JSON.stringify(signedInUser));
      } catch {
        // Storage unavailable: still sign in for this tab.
      }
      setUser(signedInUser);
      setUsernameInput('');
      setError('');
    } catch (err) {
      const message = err instanceof Error ? err.message : USERNAME_ERROR;
      setLoginError(/invalid/i.test(message) ? message : USERNAME_ERROR);
      try {
        window.sessionStorage.removeItem(SESSION_KEY);
      } catch {
        // ignore
      }
    }
  }

  function handleChangeUser() {
    try {
      window.sessionStorage.removeItem(SESSION_KEY);
    } catch {
      // ignore
    }
    setUser(null);
    setJoinedRoom(null);
    setMessages([]);
    setMessageText('');
    setUsernameInput('');
    setLoginError('');
    setError('');
    setChatError('');
  }

  async function handleCreate(event) {
    if (event && typeof event.preventDefault === 'function') {
      event.preventDefault();
    }
    const name = roomName.trim();
    if (!name) {
      setError('Room name is required');
      return;
    }
    setError('');
    try {
      const created = asRoom(await createRoom(name));
      if (created && typeof created === 'object') {
        const room = {
          id: created.id ?? created.name,
          name: created.name ?? name,
        };
        setRooms((previous) => {
          if (previous.some((existing) => String(existing.id) === String(room.id))) {
            return previous;
          }
          return [...previous, room];
        });
      } else {
        const room = { id: name, name };
        setRooms((previous) => [...previous, room]);
      }
      setRoomName('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create chat room');
    }
  }

  async function handleJoin(room) {
    setError('');
    setChatError('');
    try {
      const joined = asRoom(await joinRoom(room.id), room);
      setMessages([]);
      setMessageText('');
      setJoinedRoom({
        id: joined?.id ?? room.id,
        name: joined?.name ?? room.name,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not join chat room');
    }
  }

  function handleLeave() {
    // The chat effect cleanup closes the SSE subscription.
    setJoinedRoom(null);
    setMessages([]);
    setMessageText('');
    setChatError('');
  }

  async function handleSend(event) {
    if (event && typeof event.preventDefault === 'function') {
      event.preventDefault();
    }
    if (!joinedRoom || !user) return;
    const original = messageText;
    const text = original.trim();
    if (!text || original.length > 500 || text.length > 500) {
      return;
    }
    setChatError('');
    setMessageText('');
    try {
      const created = normalizeMessage(
        await sendMessage(joinedRoom.id, text, user.id),
      );
      if (created) {
        setMessages((previous) => addMessage(previous, created));
      }
    } catch (err) {
      setChatError(err instanceof Error ? err.message : 'Could not send message');
      setMessageText(original);
    }
  }

  function handleMessageKeyDown(event) {
    if (event && event.key === 'Enter') {
      if (typeof event.preventDefault === 'function') event.preventDefault();
      handleSend(event);
    }
  }

  const pageStyle = {
    fontFamily: 'system-ui, sans-serif',
    maxWidth: 640,
    margin: '2rem auto',
    padding: '0 1rem',
  };

  if (!user) {
    return (
      <main style={pageStyle}>
        <h1>Chat rooms</h1>
        <form onSubmit={handleLogin}>
          <label htmlFor="username">Username</label>{' '}
          <input
            id="username"
            type="text"
            placeholder="Username"
            value={usernameInput}
            onChange={(event) => {
              setUsernameInput(event.target.value);
              if (loginError) setLoginError('');
            }}
          />{' '}
          <button type="button" onClick={handleLogin}>
            Sign in
          </button>
        </form>
        {loginError ? (
          <p role="alert" style={{ color: 'crimson' }}>
            {loginError}
          </p>
        ) : null}
      </main>
    );
  }

  function isOwnMessage(message) {
    if (message.userId !== undefined && message.userId !== null && user.id != null) {
      return String(message.userId) === String(user.id);
    }
    return (
      typeof message.username === 'string' &&
      message.username.toLowerCase() === String(user.username).toLowerCase()
    );
  }

  return (
    <main style={pageStyle}>
      <h1>Chat rooms</h1>
      <p>
        <span>Signed in as {user.username}</span>{' '}
        <button type="button" onClick={handleChangeUser}>
          Change user
        </button>
      </p>

      {joinedRoom ? (
        <>
          <p role="status">You have joined {joinedRoom.name}</p>

          {chatError ? (
            <p role="alert" style={{ color: 'crimson' }}>
              {chatError}
            </p>
          ) : null}

          <ul
            style={{
              listStyle: 'none',
              padding: 0,
              margin: '1rem 0',
              display: 'flex',
              flexDirection: 'column',
              gap: '0.5rem',
              maxHeight: 400,
              overflowY: 'auto',
            }}
          >
            {messages.map((message, index) => {
              const own = isOwnMessage(message);
              return (
                <li
                  key={messageKey(message) || index}
                  className={own ? 'message own-message' : 'message other-message'}
                  style={{
                    alignSelf: own ? 'flex-end' : 'flex-start',
                    backgroundColor: own ? '#dbeafe' : '#f3f4f6',
                    color: own ? '#1e3a5f' : '#111827',
                    textAlign: own ? 'right' : 'left',
                    padding: '0.4rem 0.7rem',
                    borderRadius: 10,
                    maxWidth: '80%',
                    listStyle: 'none',
                  }}
                >
                  <strong>{message.username || 'Unknown'}</strong>{' '}
                  <span>{message.text}</span>{' '}
                  <time dateTime={message.createdAt}>
                    {formatTime(message.createdAt)}
                  </time>
                </li>
              );
            })}
          </ul>

          <form onSubmit={handleSend}>
            <label htmlFor="message">Message</label>{' '}
            <input
              id="message"
              type="text"
              placeholder="Type a message"
              value={messageText}
              onChange={(event) => setMessageText(event.target.value)}
              onKeyDown={handleMessageKeyDown}
            />{' '}
            <button type="button" onClick={handleSend}>
              Send
            </button>
          </form>

          <p>
            <button type="button" onClick={handleLeave}>
              Leave room
            </button>
          </p>
        </>
      ) : (
        <>
          <form onSubmit={handleCreate}>
            <label htmlFor="room-name">Room name</label>{' '}
            <input
              id="room-name"
              type="search"
              placeholder="Room name"
              value={roomName}
              onChange={(event) => {
                setRoomName(event.target.value);
                if (error) setError('');
              }}
            />{' '}
            <button type="button" onClick={handleCreate}>
              Create
            </button>
          </form>

          {error ? (
            <p role="alert" style={{ color: 'crimson' }}>
              {error}
            </p>
          ) : null}

          <h2>Existing chat rooms</h2>
          {loading ? <p>Loading chat rooms…</p> : null}
          {rooms.length === 0 && !loading ? <p>No chat rooms yet.</p> : null}
          <ul>
            {rooms.map((room) => (
              <li key={String(room.id)}>
                <span>{room.name}</span>{' '}
                <button type="button" onClick={() => handleJoin(room)}>
                  Join
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
    </main>
  );
}

export { App };
