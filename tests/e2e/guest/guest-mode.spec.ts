import { test, expect, type BrowserContext } from '../fixtures';
import { createCollectionUi, addViaMenu, treeNode, registerUser } from '../helpers';

// Phase 1 of guest mode: the server says guestMode=true, the visitor works in the browser (ReqSpaceLocalDB), no account.
// /api calls that may still reach the server in guest mode.
const NETWORK_OK = /\/api\/(health|errors|auth\/(config|me|login|logout|setup|state|register|google|github|microsoft|custom))(\/|\?|$)/;

async function guestServer(context: BrowserContext, guestMode = true) {
  await context.route('**/api/auth/config', async (route) => {
    const res = await route.fetch();
    await route.fulfill({ response: res, json: { ...(await res.json()), guestMode } });
  });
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
