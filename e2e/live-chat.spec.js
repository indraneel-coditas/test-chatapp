import { test, expect } from '@playwright/test';

// Browser (Playwright) tests for username login + live chat, with two
// independent browser contexts (two different people / tabs).
//
// Screen contract (client/src/App.jsx):
//   - first screen: username input + sign-in button ("Sign in"/"Log in");
//     after login the header shows "Signed in as <name>" + "Change user"
//   - lobby: "Room name" input, "Create", "Existing chat rooms" list with
//     Join buttons; a room created elsewhere appears live (no reload)
//   - chat view: role="status" "You have joined <name>", messages showing
//     sender/text, a "Message" input, "Send" button, "Leave room" button
//   - new messages arrive in every tab in the room within ~1s via SSE
//     (GET /api/rooms/:id/events), without a reload
//
// The backend is in-memory and shared for the whole run, so room names are
// unique per test. alice/bob are used literally (the done-when scenario);
// re-entering the name in any case must log in as the same user.

let counter = 0;
function uniqueRoomName(prefix) {
  counter += 1;
  return `${prefix} ${Date.now()} ${counter} ${Math.floor(Math.random() * 1_000_000)}`;
}

function usernameInput(page) {
  return page.getByLabel(/username/i).or(page.getByPlaceholder(/username/i)).first();
}

function loginButton(page) {
  return page.getByRole('button', { name: /sign in|log in|login|^enter$|continue/i }).first();
}

async function signIn(page, username, expectedDisplayName) {
  await page.goto('/');
  const signedIn = page.getByText(/signed in as/i).first();
  if (await signedIn.isVisible().catch(() => false)) {
    await expect(signedIn).toContainText(new RegExp(expectedDisplayName ?? username, 'i'));
    return;
  }
  await expect(usernameInput(page)).toBeVisible();
  await usernameInput(page).fill(username);
  await loginButton(page).click();
  await expect(
    page.getByText(new RegExp(`signed in as ${expectedDisplayName ?? username}`, 'i')),
  ).toBeVisible();
  await expect(page.getByRole('button', { name: /change user/i })).toBeVisible();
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

function messageInput(page) {
  return page.getByLabel(/message/i).or(page.getByPlaceholder(/message/i)).first();
}

function sendButton(page) {
  return page.getByRole('button', { name: /^send$/i });
}

function leaveRoomButton(page) {
  return page.getByRole('button', { name: /leave room/i });
}

async function expectLobby(page) {
  await expect(page.getByRole('heading', { name: 'Chat rooms', exact: true })).toBeVisible();
  await expect(roomNameInput(page)).toBeVisible();
  await expect(createButton(page)).toBeVisible();
  await expect(page.getByRole('heading', { name: /existing chat rooms/i })).toBeVisible();
  await expect(page.getByText(/loading chat rooms/i)).toBeHidden();
}

async function joinRoom(page, name) {
  await expect(joinButtonFor(page, name)).toBeVisible();
  await joinButtonFor(page, name).click();
  const status = page.getByRole('status');
  await expect(status).toBeVisible();
  await expect(status).toContainText(/joined/i);
  await expect(status).toContainText(name);
  await expect(messageInput(page)).toBeVisible();
  await expect(sendButton(page)).toBeVisible();
  await expect(leaveRoomButton(page)).toBeVisible();
}

test.describe('live chat with usernames', () => {
  test('alice creates a room, bob sees it live, both join and chat in both directions', async ({ browser }) => {
    const roomName = uniqueRoomName('LiveGeneralRoom');
    const aliceSays = `hello from alice ${Date.now()}`;
    const bobSays = `hi alice from bob ${Date.now()}`;
    const afterLeaveSays = `after alice left ${Date.now()}`;

    const aliceContext = await browser.newContext();
    const bobContext = await browser.newContext();
    try {
      const alicePage = await aliceContext.newPage();
      const bobPage = await bobContext.newPage();

      // Alice signs in and creates the room through the UI.
      await signIn(alicePage, 'alice');
      await expectLobby(alicePage);
      await roomNameInput(alicePage).fill(roomName);
      await createButton(alicePage).click();
      await expect(roomItem(alicePage, roomName)).toBeVisible();

      // Bob signs in in a second context and sees the new room appear in
      // his lobby without any manual reload.
      await signIn(bobPage, 'bob');
      await expectLobby(bobPage);
      await expect(roomItem(bobPage, roomName)).toBeVisible({ timeout: 5000 });

      // Both join the same room.
      await joinRoom(alicePage, roomName);
      await joinRoom(bobPage, roomName);

      // Alice -> Bob, live (no reload, within ~1s; 3s allowance for CI slack).
      await messageInput(alicePage).fill(aliceSays);
      await sendButton(alicePage).click();
      await expect(alicePage.getByText(aliceSays, { exact: true })).toHaveCount(1);
      await expect(bobPage.getByText(aliceSays, { exact: true })).toBeVisible({ timeout: 3000 });
      // Bob sees who sent it (and his own tab says "Signed in as bob").
      await expect(bobPage.getByText(/alice/).first()).toBeVisible();
      await expect(bobPage.getByText(/signed in as bob/i)).toBeVisible();

      // Bob -> Alice, via Enter, live in Alice's tab.
      await messageInput(bobPage).fill(bobSays);
      await messageInput(bobPage).press('Enter');
      await expect(bobPage.getByText(bobSays, { exact: true })).toHaveCount(1);
      await expect(alicePage.getByText(bobSays, { exact: true })).toBeVisible({ timeout: 3000 });
      await expect(alicePage.getByText(/bob/).first()).toBeVisible();

      // Empty / whitespace / over-500 messages are blocked in the UI.
      // NOTE: getByText('   ', { exact: true }) cannot be used here: it
      // normalizes to '', which always matches the empty-text message
      // <input> itself. Assert the intent instead: attempting to send a
      // whitespace-only message adds no bubble in either tab (still the
      // two messages exchanged above) and sends nothing to Bob.
      await messageInput(alicePage).fill('   ');
      await sendButton(alicePage).click();
      await alicePage.waitForTimeout(400);
      await expect(alicePage.locator('li.message')).toHaveCount(2);
      await expect(bobPage.locator('li.message')).toHaveCount(2);

      const tooLong = 'x'.repeat(501);
      await messageInput(alicePage).fill(tooLong);
      await sendButton(alicePage).click();
      await alicePage.waitForTimeout(400);
      await expect(alicePage.getByText(tooLong, { exact: true })).toHaveCount(0);
      await expect(bobPage.getByText(tooLong, { exact: true })).toHaveCount(0);

      // Leaving closes the chat view and returns to the lobby; Alice no
      // longer receives that room's messages, Bob still can send his own.
      await leaveRoomButton(alicePage).click();
      await expect(messageInput(alicePage)).toBeHidden();
      await expect(sendButton(alicePage)).toBeHidden();
      await expectLobby(alicePage);

      await messageInput(bobPage).fill(afterLeaveSays);
      await sendButton(bobPage).click();
      await expect(bobPage.getByText(afterLeaveSays, { exact: true })).toBeVisible({ timeout: 3000 });
      await alicePage.waitForTimeout(600);
      await expect(alicePage.getByText(afterLeaveSays, { exact: true })).toHaveCount(0);
    } finally {
      await aliceContext.close().catch(() => {});
      await bobContext.close().catch(() => {});
    }
  });

  test('re-entering "alice" in any case in a fresh context logs in as the same alice', async ({ browser }) => {
    const firstContext = await browser.newContext();
    const secondContext = await browser.newContext();
    try {
      const firstPage = await firstContext.newPage();
      await signIn(firstPage, 'alice', 'alice');

      // A brand-new context/tab has its own sessionStorage: the login
      // screen is shown again, and "ALICE" resolves to the same user
      // (displayed with the first-created name, case-insensitively).
      const secondPage = await secondContext.newPage();
      await signIn(secondPage, 'ALICE', 'alice');
      await expect(secondPage.getByText(/signed in as alice/i)).toBeVisible();
      await expectLobby(secondPage);
    } finally {
      await firstContext.close().catch(() => {});
      await secondContext.close().catch(() => {});
    }
  });

  test('two tabs in the same browser can be two different users (per-tab session)', async ({ browser }) => {
    const context = await browser.newContext();
    try {
      const pageA = await context.newPage();
      const pageB = await context.newPage();

      await signIn(pageA, 'tabusera', 'tabusera');
      await expect(pageA.getByText(/signed in as tabusera/i)).toBeVisible();

      // The second tab starts from its own (empty) sessionStorage.
      await pageB.goto('/');
      await expect(usernameInput(pageB)).toBeVisible();
      await signIn(pageB, 'tabuserb', 'tabuserb');
      await expect(pageB.getByText(/signed in as tabuserb/i)).toBeVisible();

      // The first tab is unaffected.
      await expect(pageA.getByText(/signed in as tabusera/i)).toBeVisible();

      // Reloading a tab keeps its user (sessionStorage survives reload).
      await pageA.reload();
      await expect(pageA.getByText(/signed in as tabusera/i)).toBeVisible();
      await expectLobby(pageA);
    } finally {
      await context.close().catch(() => {});
    }
  });
});
