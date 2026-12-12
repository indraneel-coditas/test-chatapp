# Chat Rooms

A web application where users sign in with a username, create or join chat
rooms, and chat live with everyone else in the room.

- **Front end:** React (Vite) in `client/`
- **Back end:** Node.js (built-in HTTP server, no runtime dependencies) in
  `server/`
- **Storage:** in-memory store on the server (users, rooms and messages are
  lost when the server restarts)

## Requirements

| ID | Requirement |
| --- | --- |
| FR-01 | The user can create a chat room by entering a room name and selecting **Create** |
| FR-02 | The screen shows a list of existing chat rooms |
| FR-03 | The user can join a room from the list by selecting **Join** |
| FR-04 | A newly created room appears in the list of existing rooms |
| FR-05 | The user signs in with a username (created on first use, matched case-insensitively); the session is kept per tab in `sessionStorage`, with **Signed in as \<name\>** shown and a **Change user** button to switch |
| FR-06 | After joining, the user sees the last 100 messages and can send messages (Send button or Enter); empty and over-500-character messages are blocked |
| FR-07 | New messages and new rooms appear live in every tab (messages via Server-Sent Events, room list via ~1s polling) |

Empty or whitespace-only room names are rejected by the front end (no request
is sent) and by the back end with HTTP 400. Joining an unknown room id returns
HTTP 404. Usernames must be 1–20 characters of letters, digits, `_` or `-`
(after trimming); anything else returns HTTP 400. Sending a message requires
the `X-User-Id` header of a known user (otherwise HTTP 401).

## Prerequisites

Node.js 18 or newer and npm.

## Install

From the repository root:

```bash
npm install
```

This also installs the `server/` and `client/` dependencies (via the root
`postinstall` script). The equivalent explicit command is:

```bash
npm run install:all
```

## Run (development)

Start the server and the client. Either use a single command from the root:

```bash
npm run dev
```

or use two terminals:

```bash
# terminal 1 — backend on http://localhost:3001
npm run dev:server

# terminal 2 — frontend on http://localhost:5173 (proxies /api to the backend)
npm run dev:client
```

Then open http://localhost:5173, enter a username and select **Sign in**
(the user is created on first use), type a room name and select **Create**,
and use **Join** next to any room in the list to chat in it. Open a second
tab (or browser) and sign in as a different user — rooms and messages appear
live in both tabs. **Change user** signs the current tab out, and **Leave
room** returns from a chat to the room list.

The server port can be changed with the `PORT` environment variable
(default `3001`); the Vite proxy target can be changed with
`VITE_API_PROXY_TARGET`.

## Build and run in production mode

```bash
npm run build   # builds the React app into client/dist/
npm start       # runs the Node.js API server (src/index.js)
```

## Test

From the repository root:

```bash
npm test
```

This runs the backend tests (`server/test/`, Node's built-in test runner) and
then the frontend tests (`client/src/*.test.jsx`, Vitest + Testing Library).
Browser tests live in `e2e/` (Playwright) and are run with `npx playwright test`.

## API

| Method | Path | Description | Response |
| --- | --- | --- | --- |
| `POST` | `/api/users` | Create-or-login a user, body `{ "username": "alice" }` | `201 { id, username }` if new, `200 { id, username }` if the name already exists (case-insensitive), or `400` for an invalid name |
| `POST` | `/api/rooms` | Create a room, body `{ "name": "General" }` | `201 { id, name }`, or `400` for an empty/missing name |
| `GET` | `/api/rooms` | List existing rooms | `200 [ { id, name }, ... ]` |
| `POST` | `/api/rooms/:id/join` | Join a room | `200 { id, name }`, or `404` for an unknown id |
| `GET` | `/api/rooms/:id/messages` | Last 100 messages in a room, chronological | `200 [ { id, roomId, userId, username, text, createdAt }, ... ]`, or `404` for an unknown room |
| `POST` | `/api/rooms/:id/messages` | Send a message, body `{ "text": "hi" }`, header `X-User-Id` | `201` created message (sender resolved server-side), `400` for empty/over-500 text, `401` for a missing/unknown user, `404` for an unknown room |
| `GET` | `/api/rooms/:id/events` | Server-Sent Events stream of new messages in the room | `200 text/event-stream` with one `data: <JSON message>` per message, or `404` for an unknown room |
| `GET` | `/api/health` | Health check | `200 { ok: true }` |

Example:

```bash
curl -X POST http://localhost:3001/api/users \
  -H 'Content-Type: application/json' \
  -d '{"username":"alice"}'

curl -X POST http://localhost:3001/api/rooms \
  -H 'Content-Type: application/json' \
  -d '{"name":"General"}'

curl http://localhost:3001/api/rooms

# Send a message as alice (use the id returned by POST /api/users):
curl -X POST http://localhost:3001/api/rooms/<room-id>/messages \
  -H 'Content-Type: application/json' \
  -H 'X-User-Id: <user-id>' \
  -d '{"text":"hello room"}'

# Follow live messages in the room (Server-Sent Events):
curl http://localhost:3001/api/rooms/<room-id>/events
```

## Project structure

```
client/                 React front end (Vite)
  src/App.jsx           Login, lobby (create/list/join) and live chat screens
  src/api.js            Client for the /api endpoints and the room SSE stream
  src/main.jsx          Front-end entry point
server/
  src/rooms.js          In-memory store (rooms, users, messages, SSE subscribers)
  src/app.js            HTTP API (createApp handler, incl. the SSE events endpoint)
  src/index.js          Server entry point (listens on PORT, default 3001)
  test/                 Backend unit and API tests
e2e/                    Playwright browser tests (rooms + two-user live chat)
```

Signing in, the lobby and the chat all live on the one screen — joining a
room swaps the lobby for the chat view on the same page, and **Leave room**
returns to the lobby. There is no routing to separate pages.
