# Chat Rooms

A one-screen web application where a user can create a chat room or join an
existing one.

- **Front end:** React (Vite) in `client/`
- **Back end:** Node.js (built-in HTTP server, no runtime dependencies) in
  `server/`
- **Storage:** in-memory room store on the server (rooms are lost when the
  server restarts)

## Requirements

| ID | Requirement |
| --- | --- |
| FR-01 | The user can create a chat room by entering a room name and selecting **Create** |
| FR-02 | The screen shows a list of existing chat rooms |
| FR-03 | The user can join a room from the list by selecting **Join** |
| FR-04 | A newly created room appears in the list of existing rooms |

Empty or whitespace-only room names are rejected by the front end (no request
is sent) and by the back end with HTTP 400. Joining an unknown room id returns
HTTP 404.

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

Then open http://localhost:5173, type a room name, select **Create**, and use
**Join** next to any room in the list.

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

## API

| Method | Path | Description | Response |
| --- | --- | --- | --- |
| `POST` | `/api/rooms` | Create a room, body `{ "name": "General" }` | `201 { id, name }`, or `400` for an empty/missing name |
| `GET` | `/api/rooms` | List existing rooms | `200 [ { id, name }, ... ]` |
| `POST` | `/api/rooms/:id/join` | Join a room | `200 { id, name }`, or `404` for an unknown id |
| `GET` | `/api/health` | Health check | `200 { ok: true }` |

Example:

```bash
curl -X POST http://localhost:3001/api/rooms \
  -H 'Content-Type: application/json' \
  -d '{"name":"General"}'

curl http://localhost:3001/api/rooms
```

## Project structure

```
client/                 React front end (Vite)
  src/App.jsx           The single chat-room screen (create, list, join)
  src/api.js            Client for the /api/rooms endpoints
  src/main.jsx          Front-end entry point
server/
  src/rooms.js          In-memory room store
  src/app.js            HTTP API (createApp handler)
  src/index.js          Server entry point (listens on PORT, default 3001)
  test/                 Backend unit and API tests
```

All of create, list, and join happen on the one screen — there is no routing
to separate pages.
