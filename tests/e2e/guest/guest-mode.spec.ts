import { test, expect, type BrowserContext, type Page } from '../fixtures';
import { createCollectionUi, addViaMenu, treeNode, registerUser } from '../helpers';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

// Phase 1 of guest mode: the server says guestMode=true, the visitor works in the browser (ReqSpaceLocalDB), no account.
// /api calls that may still reach the server in guest mode.
const NETWORK_OK = /\/api\/(health|errors|auth\/(config|me|login|logout|setup|state|register|google|github|microsoft|custom))(\/|\?|$)/;

async function guestServer(context: BrowserContext, guestMode = true) {
  await context.route('**/api/auth/config', async (route) => {
    // The page may navigate while this runs: the response is read at once, and a route that is gone is not a test failure.
    try {
      const res = await route.fetch();
      const config = await res.json();
      await route.fulfill({ response: res, json: { ...config, guestMode } });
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
    await treeNode(page, 'Kept').click();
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
    page.on('request', (r) => { const u = r.url(); if (u.includes('/api/') && !NETWORK_OK.test(u)) leaked.push(`${r.method()} ${u}`); });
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
    await treeNode(page, 'Snaps').click();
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
    await expect(page.getByTestId('import-detected-format')).toHaveText('reqSpace collection');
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
    page.on('request', (r) => { const u = r.url(); if (u.includes('/api/') && !NETWORK_OK.test(u)) leaked.push(`${r.method()} ${u}`); });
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

  test('an invite link treats a guest as signed out and sends them to the sign-in page', async ({ page, context }) => {
    await guestServer(context);
    await page.goto('/');
    await expect(page.getByTestId('guest-identity')).toBeVisible();
    await page.goto('/invite/sometoken');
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
});
