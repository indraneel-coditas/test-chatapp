import { useEffect, useState } from 'react';
import { listRooms, createRoom, joinRoom } from './api.js';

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

export default function App() {
  const [rooms, setRooms] = useState([]);
  const [roomName, setRoomName] = useState('');
  const [joinedRoom, setJoinedRoom] = useState(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const result = await listRooms();
        if (!cancelled) {
          setRooms(asRoomList(result));
        }
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Could not load chat rooms');
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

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
    try {
      const joined = asRoom(await joinRoom(room.id), room);
      setJoinedRoom({
        id: joined?.id ?? room.id,
        name: joined?.name ?? room.name,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not join chat room');
    }
  }

  return (
    <main style={{ fontFamily: 'system-ui, sans-serif', maxWidth: 640, margin: '2rem auto', padding: '0 1rem' }}>
      <h1>Chat rooms</h1>

      <form onSubmit={handleCreate}>
        <label htmlFor="room-name">Room name</label>{' '}
        <input
          id="room-name"
          type="text"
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

      {joinedRoom ? (
        <p role="status">You have joined {joinedRoom.name}</p>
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
    </main>
  );
}

export { App };
