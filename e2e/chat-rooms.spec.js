import { test, expect } from '@playwright/test';

// Browser (Playwright) tests for the one-screen chat room app.
//
// Screen contract (client/src/App.jsx):
//   - heading "Chat rooms", a "Room name" text input, a "Create" button
//   - heading "Existing chat rooms" and a list of rooms, each row showing
//     the room name and a "Join" button
//   - joining shows a status "You have joined <name>"
//   - empty/whitespace names show an alert "Room name is required"
//
// The backend is an in-memory store shared by all tests in this run, so
// every test uses a unique room name and never assumes the list is empty.

let counter = 0;
function uniqueRoomName(prefix) {
  counter += 1;
  return `${prefix} ${Date.now()} ${counter} ${Math.floor(Math.random() * 1_000_000)}`;
}

function roomNameInput(page) {
  return page.getByLabel(/room name/i);
}

function createButton(page) {
  return page.getByRole('button', { name: /^create$/i });
}

// The <li> row that contains a room with exactly this name.
function roomItem(page, name) {
  return page.locator('li').filter({ has: page.getByText(name, { exact: true }) });
}

function joinButtonFor(page, name) {
  return roomItem(page, name).getByRole('button', { name: /^join$/i });
}

async function openApp(page) {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Chat rooms', exact: true })).toBeVisible();
  await expect(roomNameInput(page)).toBeVisible();
  await expect(createButton(page)).toBeVisible();
  await expect(page.getByRole('heading', { name: /existing chat rooms/i })).toBeVisible();
  // Initial GET /api/rooms must have finished before we interact.
  await expect(page.getByText(/loading chat rooms/i)).toBeHidden();
}

async function createRoomViaApi(request, name) {
  const response = await request.post('/api/rooms', { data: { name } });
  expect(response.status(), `creating room "${name}" via API`).toBe(201);
  const room = await response.json();
  expect(room.name).toBe(name);
  expect(room.id).toBeTruthy();
  return room;
}

test.describe('chat room screen', () => {
  test('FR-02: on load the screen shows the list of existing chat rooms', async ({ page, request }) => {
    const first = uniqueRoomName('AlphaRoom');
    const second = uniqueRoomName('BetaRoom');
    await createRoomViaApi(request, first);
    await createRoomViaApi(request, second);

    await openApp(page);

    // Both pre-existing rooms are listed on load, each with a Join button.
    await expect(roomItem(page, first)).toBeVisible();
    await expect(roomItem(page, second)).toBeVisible();
    await expect(joinButtonFor(page, first)).toBeVisible();
    await expect(joinButtonFor(page, second)).toBeVisible();
  });

  test('FR-01 + FR-04: entering a name and selecting Create adds the room to the list without a refresh, and it persists', async ({ page }) => {
    const name = uniqueRoomName('CreatedRoom');

    await openApp(page);
    await expect(roomItem(page, name)).toHaveCount(0);

    await roomNameInput(page).fill(name);
    await createButton(page).click();

    // FR-04 (on screen): appears immediately, no manual refresh / reload.
    await expect(roomItem(page, name)).toBeVisible();
    await expect(joinButtonFor(page, name)).toBeVisible();
    // The input is cleared after a successful creation.
    await expect(roomNameInput(page)).toHaveValue('');

    // Still on the one screen — create/list/join need no other page.
    expect(new URL(page.url()).pathname).toBe('/');

    // FR-04 (persisted): after a full reload the room is still listed,
    // i.e. it really reached the backend (GET /api/rooms on load).
    await page.reload();
    await expect(page.getByText(/loading chat rooms/i)).toBeHidden();
    await expect(roomItem(page, name)).toBeVisible();
  });

  test('FR-03: selecting Join for a listed room shows the joined state naming that room', async ({ page, request }) => {
    const name = uniqueRoomName('JoinRoomViaApi');
    const other = uniqueRoomName('NotJoinedRoom');
    await createRoomViaApi(request, name);
    await createRoomViaApi(request, other);

    await openApp(page);
    await expect(roomItem(page, name)).toBeVisible();

    await joinButtonFor(page, name).click();

    const status = page.getByRole('status');
    await expect(status).toBeVisible();
    await expect(status).toContainText(/joined/i);
    await expect(status).toContainText(name);
    // Joining happens on the same screen.
    expect(new URL(page.url()).pathname).toBe('/');
  });

  test('FR-03: a room created through the UI can then be joined from its list row', async ({ page }) => {
    const name = uniqueRoomName('CreateThenJoinRoom');

    await openApp(page);
    await roomNameInput(page).fill(name);
    await createButton(page).click();
    await expect(roomItem(page, name)).toBeVisible();

    await joinButtonFor(page, name).click();

    const status = page.getByRole('status');
    await expect(status).toBeVisible();
    await expect(status).toContainText(/joined/i);
    await expect(status).toContainText(name);
  });

  test('empty and whitespace-only names are rejected on screen and not added to the list', async ({ page, request }) => {
    await openApp(page);

    const listItems = page.getByRole('listitem');
    const countBefore = await listItems.count();

    // Empty name: clicking Create gives feedback and adds nothing.
    await roomNameInput(page).fill('');
    await createButton(page).click();
    const alert = page.getByRole('alert');
    await expect(alert).toBeVisible();
    await expect(alert).toContainText(/room name is required/i);
    await expect(listItems).toHaveCount(countBefore);

    // Whitespace-only name: same rejection.
    await roomNameInput(page).fill('   ');
    await createButton(page).click();
    await expect(alert).toBeVisible();
    await expect(alert).toContainText(/room name is required/i);
    await expect(listItems).toHaveCount(countBefore);

    // And the backend holds no blank-named room either.
    const response = await request.get('/api/rooms');
    expect(response.status()).toBe(200);
    const rooms = await response.json();
    const list = Array.isArray(rooms) ? rooms : rooms.rooms || rooms.data || [];
    for (const room of list) {
      expect(typeof room.name).toBe('string');
      expect(room.name.trim().length).toBeGreaterThan(0);
    }
  });

  test('backend rejects an empty room name with HTTP 400', async ({ request }) => {
    const empty = await request.post('/api/rooms', { data: { name: '   ' } });
    expect(empty.status()).toBe(400);

    const missing = await request.post('/api/rooms', { data: {} });
    expect(missing.status()).toBe(400);
  });

  test('joining a room id that does not exist returns HTTP 404', async ({ request }) => {
    const unknownId = `no-such-room-${Date.now()}-${Math.floor(Math.random() * 1_000_000)}`;
    const response = await request.post(`/api/rooms/${unknownId}/join`, { data: {} });
    expect(response.status()).toBe(404);
  });
});
