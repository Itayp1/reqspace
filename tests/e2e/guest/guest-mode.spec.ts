import { test, expect, request as pwRequest, API_URL, registerApi, type BrowserContext, type Page } from '../fixtures';
import { createCollectionUi, addViaMenu, treeNode, registerUser, expandNode, openEmailForm } from '../helpers';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

// Phase 1 of guest mode: the server says guestMode=true, the visitor works in the browser (ReqSpaceLocalDB), no account.
// /api calls that may still reach the server in guest mode.
const NETWORK_OK = /\/api\/(health|errors|auth\/(config|me|login|logout|setup|state|register|google|github|microsoft|custom))(\/|\?|$)/;

async function guestServer(context: BrowserContext, guestMode = true, extra: Record<string, unknown> = {}) {
  await context.route('**/api/auth/config', async (route) => {
    // The page may navigate while this runs: the response is read at once, and a route that is gone is not a test failure.
    try {
      const res = await route.fetch();
      const config = await res.json();
      await route.fulfill({ response: res, json: { ...config, guestMode, ...extra } });
    } catch { /* the page moved on */ }
  });
}

/** Sends a request from a new tab to a stubbed host, so it lands in the history. */
async function sendNewTab(page: Page, context: BrowserContext, url: string) {
  await context.route('https://guest.example.test/**', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}' }));
  await page.getByTestId('new-tab-btn').click();
  await page.getByTestId('request-url-input').fill(url);
  await page.getByTestId('request-send-btn').click();
}

/** Clicks a control that downloads a file and returns where the file was saved. */
async function download(page: Page, click: () => Promise<void>) {
  const waiting = page.waitForEvent('download');
  await click();
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'reqspace-guest-')), (await (await waiting).suggestedFilename()));
  await (await waiting).saveAs(file);
  return file;
}

async function openLocalData(page: Page) {
  await page.getByTestId('settings-btn').click();
  await page.getByTestId('settings-tab-local').click();
  await expect(page.getByTestId('local-data-panel')).toBeVisible();
}

/** An account made through the API on its own context, so the guest page stays signed out. Returns its email. */
async function makeAccount(prefix: string): Promise<string> {
  const email = `${prefix}_${Date.now()}_${Math.floor(Math.random() * 1e6)}@example.com`;
  const ctx = await pwRequest.newContext({ baseURL: API_URL });
  try { expect((await registerApi(ctx, { name: 'Mover', email, password: 'password123' })).ok()).toBeTruthy(); } finally { await ctx.dispose(); }
  return email;
}

/** A guest with one collection holding one saved request. */
async function guestWithWork(page: Page, context: BrowserContext, col = 'Moving', req = 'Moving Request') {
  await guestServer(context);
  await page.goto('/');
  await createCollectionUi(page, col);
  await addViaMenu(page, col, 'new-request', req);
}

async function signInUi(page: Page, email: string) {
  await page.getByTestId('header-signin').click();
  await openEmailForm(page);
  await page.getByTestId('login-email').fill(email);
  await page.getByTestId('login-password').fill('password123');
  await page.getByTestId('login-submit').click();
}

async function accountCollections(page: Page): Promise<string[]> {
  const list = await (await page.request.get('/api/workspaces')).json();
  const out: string[] = [];
  for (const w of (Array.isArray(list) ? list : list.workspaces)) {
    const tree = await (await page.request.get(`/api/workspaces/${w._id ?? w.id}/tree`)).json();
    out.push(...(tree.collections ?? []).map((c: any) => c.name));
  }
  return out;
}

async function localCollectionCount(page: Page): Promise<number> {
  return page.evaluate(() => new Promise<number>((resolve) => {
    const open = indexedDB.open('ReqSpaceLocalDB');
    open.onerror = () => resolve(0);
    open.onsuccess = () => {
      const db = open.result;
      if (!db.objectStoreNames.contains('collections')) { db.close(); resolve(0); return; }
      const c = db.transaction('collections').objectStore('collections').count();
      c.onsuccess = () => { db.close(); resolve(c.result); };
      c.onerror = () => { db.close(); resolve(0); };
    };
  }));
}

test.describe('guest mode', () => {
  // Guest mode is web only: the desktop app has its own start screen (Continue offline) and never enters it.
  test.skip(process.env.REQSPACE_TARGET === 'electron', 'guest mode does not exist in the desktop app');
  test('first visit lands in the app as a guest, with the guest chrome', async ({ page, context }) => {
    await guestServer(context);
    await page.goto('/');
    await expect(page.getByTestId('guest-identity')).toBeVisible();
    await expect(page.getByTestId('header-signin')).toBeVisible();
    await expect(page.getByTestId('header-save-account')).toBeVisible();
    await expect(page.getByText('Local workspace').first()).toBeVisible();
    await expect(page).not.toHaveURL(/\/login/);
  });

  test('a collection and a request survive a reload and a new page of the same browser', async ({ page, context }) => {
    await guestServer(context);
    await page.goto('/');
    await createCollectionUi(page, 'Kept');
    await addViaMenu(page, 'Kept', 'new-request', 'Kept Request');

    await page.reload();
    await expect(page.getByTestId('node-Kept')).toBeVisible();
    await expandNode(page, 'Kept');
    await expect(page.getByTestId('node-Kept Request')).toBeVisible();

    await page.close();
    const second = await context.newPage();
    await second.goto('/');
    await expect(second.getByTestId('node-Kept')).toBeVisible();
  });

  test('the first Save with no collection creates "My requests" and names the request from its URL', async ({ page, context }) => {
    await guestServer(context);
    await page.goto('/');
    await page.getByTestId('create-request-btn').click();
    await page.getByTestId('request-url-input').fill('https://example.com/users/1');
    await page.getByTestId('request-save-btn').click();

    await expect(page.getByTestId('toast-success').filter({ hasText: 'We made this collection for your requests.' })).toBeVisible();
    await expect(page.getByTestId('node-My requests')).toBeVisible();
    await expect(page.getByTestId('node-GET /users/1')).toBeVisible();

    await page.getByTestId('toast-rename-col').click();
    await expect(page.getByTestId('inline-rename-input')).toBeVisible();
  });

  test('[SKILL-GET-APP] Get app shows the agent skill with a sign-in hint instead of a download for a guest', async ({ page, context }) => {
    await guestServer(context, true, { emailRegistration: true });
    await page.goto('/');
    await page.getByTestId('get-app-btn').click();
    const skill = page.getByTestId('gx-skill');
    await expect(page.getByTestId('gx-skill-guest')).toHaveText('Sign in to use the agent skill. The agent works through your account, so it needs one.');
    await expect(skill.getByTestId('gx-skill-download')).toHaveCount(0);
    await expect(skill.getByTestId('gx-skill-signin')).toHaveText('Sign in');
    await expect(skill.getByTestId('gx-skill-register')).toHaveText('Create account');
  });

  // UX-B4: with no way to register, nothing offers "Create account" and the register page says it is by invite.
  test('with registration closed a guest is offered Sign in and told about invite links', async ({ page, context }) => {
    const closed = { emailRegistration: false, googleOAuth: { enabled: false }, githubOAuth: { enabled: false }, microsoftOAuth: { enabled: false }, customOAuth: { enabled: false } };
    await guestServer(context, true, closed);
    await page.goto('/');
    await page.getByTestId('get-app-btn').click();
    await expect(page.getByTestId('gx-skill-signin')).toBeVisible();
    await expect(page.getByTestId('gx-skill-register')).toHaveCount(0);
    await expect(page.getByTestId('gx-skill')).toContainText('Need an account? Open your invite link, or ask a workspace owner for one.');
    await page.goto('/register');
    await expect(page.getByTestId('register-closed')).toContainText('New accounts on this server are made with an invite link.');
    await expect(page.getByTestId('auth-continue-guest')).toBeVisible();
  });

  // UX-B12: on the web nobody is "offline": a guest uses reqSpace without an account, and can go back to the work.
  test('the sign-in page says "without an account", and offers the way back once there is work', async ({ page, context }) => {
    await guestServer(context);
    await page.goto('/login');
    await expect(page.getByTestId('block-offline')).toContainText('Use without an account');
    await page.getByTestId('login-work-offline').click();
    await createCollectionUi(page, 'Kept');
    await addViaMenu(page, 'Kept', 'new-request', 'Kept request');
    await page.goto('/login');
    await expect(page.getByTestId('login-work-offline')).toHaveText('Back to my work in this browser');
    await expect(page.getByTestId('block-offline')).toContainText('Your work is saved in this browser.');
  });

  test('a locked feature opens the "Sign in to use this" dialog', async ({ page, context }) => {
    await guestServer(context);
    await page.goto('/');
    await page.getByTestId('invite-btn').click();
    await expect(page.getByTestId('lock-dialog')).toBeVisible();
    await expect(page.getByTestId('lock-dialog-feature')).toHaveText('Inviting people');
    await page.getByTestId('lock-not-now').click();
    await expect(page.getByTestId('lock-dialog')).toBeHidden();
  });

  test('no data call to /api leaves the browser', async ({ page, context }) => {
    await guestServer(context);
    const leaked: string[] = [];
    page.on('request', (r) => { const u = r.url(); if (new URL(u).pathname.startsWith('/api/') && !NETWORK_OK.test(u)) leaked.push(`${r.method()} ${u}`); });
    await page.goto('/');
    await createCollectionUi(page, 'Offline');
    await addViaMenu(page, 'Offline', 'new-request', 'Offline Req');
    await page.getByTestId('tab-environments').click();
    await page.reload();
    await expect(page.getByTestId('node-Offline')).toBeVisible();
    expect(leaked).toEqual([]);
  });

  test('history is recorded in the browser and survives a reload', async ({ page, context }) => {
    await guestServer(context);
    await page.goto('/');
    await sendNewTab(page, context, 'https://guest.example.test/first');
    await page.getByTestId('tab-history').click();
    await expect(page.getByTestId('history-guest-note')).toContainText('last 500 requests');
    await expect(page.getByTestId('history-item').filter({ hasText: '/first' })).toBeVisible();
    await page.reload();
    await page.getByTestId('tab-history').click();
    await expect(page.getByTestId('history-item').filter({ hasText: '/first' })).toBeVisible();
  });

  test('a saved response survives a reload', async ({ page, context }) => {
    await guestServer(context);
    await page.goto('/');
    await createCollectionUi(page, 'Snaps');
    await addViaMenu(page, 'Snaps', 'new-request', 'Snap Req');
    await context.route('https://guest.example.test/**', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}' }));
    await page.getByTestId('request-url-input').fill('https://guest.example.test/snap');
    await page.getByTestId('request-send-btn').click();
    await page.getByTestId('response-save-snapshot').click();
    await page.getByTestId('snapshot-name').fill('Kept answer');
    await page.getByTestId('snapshot-save').click();
    await page.getByTestId('request-save-btn').click();

    await page.reload();
    await expandNode(page, 'Snaps');
    await treeNode(page, 'Snap Req').click();
    await page.getByTestId('response-tab-saved').click();
    await expect(page.getByTestId('snapshot-node').filter({ hasText: 'Kept answer' })).toBeVisible();
  });

  test('a collection exports to a file and imports back, with no server', async ({ page, context }) => {
    await guestServer(context);
    await page.goto('/');
    await createCollectionUi(page, 'Exp');
    await addViaMenu(page, 'Exp', 'new-request', 'Exp Req');
    const file = await download(page, async () => {
      await treeNode(page, 'Exp').hover();
      await treeNode(page, 'Exp').getByTestId('action-menu-btn').click();
      await page.getByTestId('action-menu-export').click();
    });
    await page.getByTestId('import-btn').click();
    await page.getByTestId('import-file-input').setInputFiles(file);
    await expect(page.getByTestId('import-detected-format')).toHaveText('Postman / reqSpace collection');
    await page.getByTestId('import-submit').click();
    await expect(page.getByTestId(/^node-Exp( \(\d+\))?$/)).toHaveCount(2);
  });

  test('Export everything, Delete local data, then Import a backup brings the work back', async ({ page, context }) => {
    await guestServer(context);
    await page.goto('/');
    await createCollectionUi(page, 'Backed up');
    await addViaMenu(page, 'Backed up', 'new-request', 'Backed Req');
    await openLocalData(page);
    const backup = await download(page, () => page.getByTestId('export-everything').click());

    await page.getByTestId('delete-local').click();
    await expect(page.getByTestId('delete-local-confirm')).toBeVisible();
    await page.getByTestId('delete-local-yes').click();
    await expect(page.getByTestId('node-Backed up')).toHaveCount(0);

    await openLocalData(page);
    await page.getByTestId('import-backup-file').setInputFiles(backup);
    await expect(page.getByTestId('toast-success').filter({ hasText: 'Backup imported' })).toBeVisible();
    await page.reload();
    await expect(page.getByTestId('node-Backed up')).toBeVisible();
  });

  test('Delete local data empties the workspace, and Cancel keeps it', async ({ page, context }) => {
    await guestServer(context);
    await page.goto('/');
    await createCollectionUi(page, 'Doomed');
    await openLocalData(page);
    await page.getByTestId('delete-local').click();
    await page.getByTestId('delete-local-cancel').click();
    await expect(page.getByTestId('delete-local-confirm')).toBeHidden();
    await expect(page.getByTestId('node-Doomed')).toBeVisible();
    await page.getByTestId('delete-local').click();
    await page.getByTestId('delete-local-yes').click();
    await expect(page.getByTestId('node-Doomed')).toHaveCount(0);
    await page.reload();
    await expect(page.getByTestId('node-Doomed')).toHaveCount(0);
  });

  test('the notice bar can be dismissed and stays dismissed after a reload', async ({ page, context }) => {
    await guestServer(context);
    await page.goto('/');
    const bar = page.locator('[role="status"][data-testid^="notice-"]');
    await expect(bar).toBeVisible();
    // One notice at a time: a browser that looks private or full shows its own first.
    while (await bar.count()) await page.getByTestId('notice-dismiss').click();
    await page.reload();
    await expect(page.getByTestId('guest-identity')).toBeVisible();
    await expect(bar).toHaveCount(0);
  });

  test('two pages of one browser: a collection made in one appears in the other', async ({ page, context }) => {
    await guestServer(context);
    await page.goto('/');
    const second = await context.newPage();
    await second.goto('/');
    await expect(second.getByTestId('guest-identity')).toBeVisible();
    await createCollectionUi(page, 'Shared tab');
    await expect(second.getByTestId('node-Shared tab')).toBeVisible();
  });

  test('history, saved responses, export and backup send no data call to /api', async ({ page, context }) => {
    await guestServer(context);
    const leaked: string[] = [];
    page.on('request', (r) => { const u = r.url(); if (new URL(u).pathname.startsWith('/api/') && !NETWORK_OK.test(u)) leaked.push(`${r.method()} ${u}`); });
    await page.goto('/');
    await createCollectionUi(page, 'Quiet');
    await sendNewTab(page, context, 'https://guest.example.test/quiet');
    await page.getByTestId('tab-history').click();
    await expect(page.getByTestId('history-item').first()).toBeVisible();
    await page.getByTestId('tab-collections').click(); // back to the tree: the History tab hides it
    await download(page, async () => {
      await treeNode(page, 'Quiet').hover();
      await treeNode(page, 'Quiet').getByTestId('action-menu-btn').click();
      await page.getByTestId('action-menu-export').click();
    });
    await openLocalData(page);
    await download(page, () => page.getByTestId('export-everything').click());
    expect(leaked).toEqual([]);
  });

  test('login still works when guestMode is off', async ({ page, context }) => {
    await guestServer(context, false);
    await registerUser(page, 'noguest');
    await expect(page.getByTestId('guest-identity')).toHaveCount(0);
    await expect(page.getByTestId('logout-btn')).toBeVisible();
  });

  test('a share link opens for a guest: the public share endpoints reach the server, not the local backend', async ({ page, context }) => {
    await guestServer(context);
    const answered = page.waitForResponse((r) => r.url().includes('/api/share/nosuchlink'));
    await page.goto('/share/nosuchlink');
    // The real server answers (404), not the local backend (501 GUEST_UNAVAILABLE).
    expect((await answered).status()).toBe(404);
  });

  test('an invite link treats a guest as signed out: the server answers, and Sign in goes to the sign-in page', async ({ page, context }) => {
    await guestServer(context);
    await page.goto('/');
    await expect(page.getByTestId('guest-identity')).toBeVisible();
    await page.goto('/invite/sometoken');
    await expect(page.getByTestId('invite-error')).toContainText('Invite not found');
    await page.getByTestId('invite-signin-btn').click();
    await expect(page).toHaveURL(/\/login/);
  });

  test('a guest who signs in from the header lands in the account workspace, without the guest collections', async ({ page, context }) => {
    const email = await registerUser(page, 'guestsignin');
    await page.getByTestId('logout-btn').click();
    await expect(page.getByTestId('login-email')).toBeVisible();

    await guestServer(context);
    const local: string[] = [];
    page.on('request', (r) => { if (/\/api\/workspaces\/local\b/.test(r.url())) local.push(r.url()); });
    await page.goto('/');
    await createCollectionUi(page, 'Guest Only');
    await page.getByTestId('header-signin').click();
    await expect(page).toHaveURL(/\/login/);
    await openEmailForm(page);
    await page.getByTestId('login-email').fill(email);
    await page.getByTestId('login-password').fill('password123');
    await page.getByTestId('login-submit').click();
    await expect(page.getByTestId('workspace-select')).toBeVisible();

    await expect(page.getByTestId('logout-btn')).toBeVisible();
    await expect(page.getByTestId('guest-identity')).toHaveCount(0);
    await expect(page.getByText('Local workspace')).toHaveCount(0);
    await expect(page.getByTestId('node-Guest Only')).toHaveCount(0);
    expect(local).toEqual([]);
  });

  test('[GUEST-3] after sign-up the move dialog offers the work, Move puts it in the account and empties the browser', async ({ page, context }) => {
    const email = await makeAccount('signup');
    await guestWithWork(page, context);
    // The e-mail sign-up page reloads after it signs in; it leaves this marker for the next load.
    await page.request.post('/api/auth/login', { data: { email, password: 'password123' } });
    await page.evaluate(() => sessionStorage.setItem('reqspace-signed-in', 'signup'));
    await page.goto('/');
    await expect(page.getByTestId('move-choice')).toBeVisible();
    await expect(page.getByTestId('move-counts')).toContainText('1 collection');
    await expect(page.getByTestId('move-ws')).toHaveCount(0);
    await page.getByTestId('move-continue').click();
    await expect(page.getByTestId('move-done')).toBeVisible();
    await page.getByTestId('move-done-ok').click();
    await expect(page.getByTestId('node-Moving')).toBeVisible();
    expect(await accountCollections(page)).toContain('Moving');
    expect(await localCollectionCount(page)).toBe(0);
  });

  test('[GUEST-3] after sign-in Move goes to the workspace the user picks', async ({ page, context }) => {
    const email = await makeAccount('signin');
    await guestWithWork(page, context);
    await signInUi(page, email);
    await expect(page.getByTestId('move-choice')).toBeVisible();
    await expect(page.getByTestId('move-ws')).toBeVisible();
    await page.getByTestId('move-continue').click();
    await expect(page.getByTestId('move-done')).toBeVisible();
    await page.getByTestId('move-done-ok').click();
    expect(await accountCollections(page)).toContain('Moving');
    expect(await localCollectionCount(page)).toBe(0);
  });

  test('[GUEST-3] Keep it shows the reminder bar, and Move to a workspace works later', async ({ page, context }) => {
    const email = await makeAccount('keep');
    await guestWithWork(page, context);
    await signInUi(page, email);
    await page.getByTestId('move-opt-keep').click();
    await page.getByTestId('move-continue').click();
    await expect(page.getByTestId('move-choice')).toHaveCount(0);
    await expect(page.getByTestId('notice-kept')).toBeVisible();
    expect(await localCollectionCount(page)).toBe(1);
    expect(await accountCollections(page)).not.toContain('Moving');

    await page.getByTestId('notice-kept-openMoveDialog').click();
    await page.getByTestId('move-continue').click();
    await expect(page.getByTestId('move-done')).toBeVisible();
    await page.getByTestId('move-done-ok').click();
    await expect(page.getByTestId('notice-kept')).toHaveCount(0);
    expect(await accountCollections(page)).toContain('Moving');
    expect(await localCollectionCount(page)).toBe(0);
  });

  test('[GUEST-3] with no saved request there is no dialog, and the local collection is still there after sign-out', async ({ page, context }) => {
    const email = await makeAccount('empty');
    await guestServer(context);
    await page.goto('/');
    await createCollectionUi(page, 'Only A Collection');
    await signInUi(page, email);
    await expect(page.getByTestId('workspace-select')).toBeVisible();
    await expect(page.getByTestId('move-choice')).toHaveCount(0);

    await page.getByTestId('logout-btn').click();
    await expect(page.getByTestId('guest-identity')).toBeVisible();
    await expect(page.getByTestId('node-Only A Collection')).toBeVisible();
  });

  test.describe('a move the server refuses', () => {
    // The test makes the move fail once on purpose; the client reports that 500.
    test.use({ allowFpErrors: [/import-local/] });
    test('[GUEST-3] a failed move keeps the local work, and Try again succeeds without duplicates', async ({ page, context }) => {
      const email = await makeAccount('retry');
      await guestWithWork(page, context);
      let failed = false;
      await page.route('**/api/workspaces/*/import-local', async (route) => {
        try {
          if (!failed) { failed = true; await route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"boom"}' }); }
          else await route.continue();
        } catch { /* the page moved on */ }
      });
      await signInUi(page, email);
      await page.getByTestId('move-continue').click();
      await expect(page.getByTestId('move-failed')).toBeVisible();
      expect(await localCollectionCount(page)).toBe(1);

      await page.getByTestId('move-retry').click();
      await expect(page.getByTestId('move-done')).toBeVisible();
      await page.getByTestId('move-done-ok').click();
      expect((await accountCollections(page)).filter((n) => n === 'Moving')).toHaveLength(1);
      expect(await localCollectionCount(page)).toBe(0);
    });
  });

  test('[GUEST-3] signing out returns to the local workspace', async ({ page, context }) => {
    const email = await makeAccount('signout');
    await guestServer(context);
    await page.goto('/');
    await signInUi(page, email);
    await expect(page.getByTestId('workspace-select')).toBeVisible();
    await page.getByTestId('logout-btn').click();
    await expect(page.getByTestId('guest-identity')).toBeVisible();
    await expect(page.getByText('Local workspace').first()).toBeVisible();
  });

  test('[GUEST-3] a guest saves a copy of a shared collection to the Local workspace', async ({ page, context }) => {
    const email = await makeAccount('sharer');
    const owner = await pwRequest.newContext({ baseURL: API_URL });
    await owner.post('/api/auth/login', { data: { email, password: 'password123' } });
    const list = await (await owner.get('/api/workspaces')).json();
    const ws = (Array.isArray(list) ? list : list.workspaces)[0];
    const col = await (await owner.post(`/api/workspaces/${ws._id ?? ws.id}/collections`, { data: { name: 'Shared Copy' } })).json();
    await owner.post(`/api/collections/${col._id ?? col.id}/requests`, { data: { name: 'Shared Req', method: 'GET', url: 'https://guest.example.test/x' } });
    const link = await (await owner.post(`/api/share/collection/${col._id ?? col.id}`, { data: { expiresInDays: 7, accessCode: { enabled: false } } })).json();
    await owner.dispose();

    await guestServer(context);
    await page.goto('/');
    await expect(page.getByTestId('guest-identity')).toBeVisible();
    await page.goto(`/share/${link.shortId}`);
    // Option B (public-link-clarity §3): the copy follows the link, and the page says so before the click.
    await expect(page.getByTestId('share-page-save-local')).toHaveText(/Save a synced copy/);
    await expect(page.getByTestId('share-copy-help')).toContainText('Saved in this browser. It gets');
    await expect(page.getByTestId('share-copy-help')).toContainText('updates when you choose. Your own edits to it are kept.');
    await page.getByTestId('share-page-save-local').click();
    await expect(page.getByText(/is in your Local workspace and will get .+ when you choose/)).toBeVisible();
    await expect(page.getByTestId('node-Shared Copy')).toBeVisible();
    await treeNode(page, 'Shared Copy').click();
    await expect(page.getByTestId('node-Shared Req')).toBeVisible();
    await expect(page.getByTestId('copy-follow-icon')).toBeVisible();
    await expect(page.getByTestId('copy-follow-icon')).toHaveAttribute('aria-label', /^Synced copy of .+ link$/);
    await page.getByTestId('node-Shared Req').click();
    await expect(page.getByTestId('copy-info')).toContainText('Synced copy of');
    await expect(page.getByTestId('copy-info')).toContainText('Updated just now');
  });

  test('[GUEST-3] [SHARE-SERVERS] a copy of a link with servers brings them as environments, the server chosen on the page active', async ({ page, context }) => {
    const email = await makeAccount('servers');
    const owner = await pwRequest.newContext({ baseURL: API_URL });
    await owner.post('/api/auth/login', { data: { email, password: 'password123' } });
    const list = await (await owner.get('/api/workspaces')).json();
    const ws = (Array.isArray(list) ? list : list.workspaces)[0];
    const col = await (await owner.post(`/api/workspaces/${ws._id ?? ws.id}/collections`, { data: { name: 'Orders API' } })).json();
    await owner.post(`/api/collections/${col._id ?? col.id}/requests`, { data: { name: 'Get order', method: 'GET', url: '{{baseUrl}}/orders/7' } });
    const servers = { items: [{ name: 'Test', address: 'https://test.guest.example.test' }, { name: 'Production', address: 'https://guest.example.test', live: true }] };
    const link = await (await owner.post(`/api/share/collection/${col._id ?? col.id}`, { data: { expiresInDays: 7, accessCode: { enabled: false }, servers } })).json();
    await owner.dispose();

    await guestServer(context);
    await page.goto('/');
    await expect(page.getByTestId('guest-identity')).toBeVisible();
    await page.goto(`/share/${link.shortId}`);
    await expect(page.getByTestId('share-copy-help')).toContainText('Your own edits to it are kept. Test and Production come with it as environments.');
    await page.getByTestId('share-server-Production').click();
    await page.getByTestId('share-page-save-local').click();
    await expect(page.getByText(/Orders API is in your Local workspace, with 2 environments: Test and Production, and will get/)).toBeVisible();
    await expect(page.getByTestId('env-select')).toHaveText('Production');
    await expandNode(page, 'Orders API');
    await page.getByTestId('node-Get order').click();
    await expect(page.getByTestId('env-select')).toHaveText('Production');
  });

  test('[EXPLORE-R3-NOSRVVARS] a copy of a link without servers keeps the values the link shares, in an environment named after the link', async ({ page, context }) => {
    const email = await makeAccount('nosrv');
    const owner = await pwRequest.newContext({ baseURL: API_URL });
    await owner.post('/api/auth/login', { data: { email, password: 'password123' } });
    const list = await (await owner.get('/api/workspaces')).json();
    const ws = (Array.isArray(list) ? list : list.workspaces)[0];
    const col = await (await owner.post(`/api/workspaces/${ws._id ?? ws.id}/collections`, { data: { name: 'No Servers' } })).json();
    await owner.post(`/api/collections/${col._id ?? col.id}/requests`, { data: { name: 'Get item', method: 'GET', url: '{{baseUrl}}/items/7' } });
    const link = await (await owner.post(`/api/share/collection/${col._id ?? col.id}`, { data: { expiresInDays: 7, accessCode: { enabled: false }, label: 'Partner link',
      variables: { mode: 'custom', items: [{ key: 'baseUrl', value: 'https://nosrv.guest.example.test' }] } } })).json();
    await owner.dispose();

    await guestServer(context);
    await page.goto('/');
    await expect(page.getByTestId('guest-identity')).toBeVisible();
    await page.goto(`/share/${link.shortId}`);
    await page.getByTestId('share-page-save-local').click();
    await expect(page.getByText(/No Servers is in your Local workspace, with 1 environment: Partner link, and will get/)).toBeVisible();
    await expect(page.getByTestId('env-select')).toHaveText('Partner link');
  });

  test('[GUEST-3] [SHARE-COPY] the saved copy offers the sharer\'s changes, applies them only on Get updates, and says when the link is off', async ({ page, context }) => {
    const email = await makeAccount('follow');
    const owner = await pwRequest.newContext({ baseURL: API_URL });
    await owner.post('/api/auth/login', { data: { email, password: 'password123' } });
    const list = await (await owner.get('/api/workspaces')).json();
    const ws = (Array.isArray(list) ? list : list.workspaces)[0];
    const col = await (await owner.post(`/api/workspaces/${ws._id ?? ws.id}/collections`, { data: { name: 'Follow Copy' } })).json();
    const colId = col._id ?? col.id;
    const kept = await (await owner.post(`/api/collections/${colId}/requests`, { data: { name: 'Kept Req', method: 'GET', url: 'https://guest.example.test/kept' } })).json();
    const plain = await (await owner.post(`/api/collections/${colId}/requests`, { data: { name: 'Plain Req', method: 'GET', url: 'https://guest.example.test/plain' } })).json();
    const link = await (await owner.post(`/api/share/collection/${colId}`, { data: { expiresInDays: 7, accessCode: { enabled: false } } })).json();

    await guestServer(context);
    await page.goto('/');
    await expect(page.getByTestId('guest-identity')).toBeVisible();
    await page.goto(`/share/${link.shortId}`);
    await page.getByTestId('share-page-save-local').click();
    await expandNode(page, 'Follow Copy');
    // The guest edits one request of the copy and saves it.
    await page.getByTestId('node-Kept Req').click();
    await page.getByTestId('request-url-input').fill('https://guest.example.test/mine');
    await page.getByTestId('request-save-btn').click();
    await expect(page.getByTestId('dirty-indicator')).toHaveCount(0);
    await expect(page.getByTestId('copy-info')).toContainText('Synced copy of');

    // The sharer changes both requests and adds one.
    await owner.put(`/api/requests/${kept._id ?? kept.id}`, { data: { url: 'https://guest.example.test/kept-v2' } });
    await owner.put(`/api/requests/${plain._id ?? plain.id}`, { data: { url: 'https://guest.example.test/plain-v2' } });
    await owner.post(`/api/collections/${colId}/requests`, { data: { name: 'New Req', method: 'GET', url: 'https://guest.example.test/new' } });

    // The link's page lists the changes and says the saved copy gets them too.
    await page.goto(`/share/${link.shortId}`);
    await expect(page.getByTestId('share-update-summary')).toContainText('1 request added, 2 changed.');
    await expect(page.getByTestId('share-copy-line')).toHaveText('Your synced copy in Local workspace offers these changes too: open it and choose Get updates.');
    await page.goto('/');
    await expandNode(page, 'Follow Copy');
    await expect(page.getByTestId('copy-follow-dot')).toBeVisible();
    await page.getByTestId('node-Plain Req').click();
    const bar = page.getByTestId('copy-update-bar');
    await expect(bar).toContainText('updated the shared Follow Copy: 1 request added, 2 changed.');
    // [R4-GETUPDATES-MERGE] both changed the URL of Kept Req: the shared version wins, and it is named.
    await expect(bar).toContainText('You and the sharer both changed the same part of Kept Req: Get updates takes the shared version there.');
    // Nothing is applied before the click.
    await expect(page.getByTestId('node-New Req')).toHaveCount(0);

    await page.getByTestId('copy-later').click();
    await expect(bar).toHaveCount(0);
    await page.getByTestId('copy-follow-icon').click();
    await expect(bar).toBeVisible();

    await page.getByTestId('copy-get-updates').click();
    await expect(page.getByText("Follow Copy got the shared link's updates. Kept Req: you and the sharer changed the same part, so the shared version was taken.")).toBeVisible();
    await expect(page.getByTestId('node-New Req')).toBeVisible();
    await expect(page.getByTestId('copy-info')).toContainText('Synced copy of');
    await expect(page.getByTestId('request-url-input')).toHaveValue('https://guest.example.test/plain-v2');
    await page.getByTestId('node-Kept Req').click();
    await expect(page.getByTestId('request-url-input')).toHaveValue('https://guest.example.test/kept-v2');

    // The sharer turns the link off: the copy stays and says so.
    await owner.delete(`/api/share/${link.shortId}`);
    await owner.dispose();
    await page.reload();
    await expandNode(page, 'Follow Copy');
    await page.getByTestId('node-Plain Req').click();
    await expect(page.getByTestId('copy-link-off')).toContainText('turned off the shared link. This copy stays as it is and won’t get updates.');
    await expect(page.getByTestId('node-New Req')).toBeVisible();
  });
});

// UX-D5: on a phone, sign-in moves into the ⋯ menu and the notice keeps its X on the first line.
test('[UX-D5] the phone top bar keeps the environment picker wide and the notice on one row', async ({ page, context }) => {
  await guestServer(context);
  await page.setViewportSize({ width: 375, height: 800 });
  await page.goto('/');
  await expect(page.getByTestId('header-signin')).toBeHidden();
  expect((await page.getByTestId('env-select').boundingBox())!.width).toBeGreaterThan(90);
  const notice = (await page.getByTestId('notice-first').boundingBox())!;
  const x = (await page.getByTestId('notice-dismiss').boundingBox())!;
  expect(x.y - notice.y).toBeLessThan(12);
  await page.getByTestId('more-actions').click();
  await expect(page.getByTestId('header-signin-phone')).toBeVisible();
});
