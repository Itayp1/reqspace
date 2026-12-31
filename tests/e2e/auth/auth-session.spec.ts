import { test, expect, API_URL, registerApi } from '../fixtures';
import { request as pwRequest, type APIRequestContext } from '@playwright/test';
import { apiAsAdmin, registerUser, openEmailForm } from '../helpers';
import crypto from 'crypto';


test.describe('Authentication', () => {
  const timestamp = Date.now();
  const testPassword = 'password123';
  // The login tests get their own account instead of relying on the register test above: when a
  // test fails, Playwright starts a new worker, `timestamp` changes and the account the earlier
  // test created no longer matches, so one failure used to take the later login tests down with it.
  const loginEmail = `loginuser_${timestamp}@example.com`;

  test.beforeAll(async () => {
    const api = await pwRequest.newContext({ baseURL: API_URL, extraHTTPHeaders: { 'X-Forwarded-For': `10.55.${timestamp % 250}.${(timestamp >> 3) % 250 + 1}` } });
    const res = await registerApi(api, { name: 'Login User', email: loginEmail, password: testPassword });
    expect([201, 409]).toContain(res.status());
    await api.dispose();
  });

  test('should fail to login with non-existent user', async ({ page }) => {
    await page.goto('/login');
    await openEmailForm(page);
    await page.fill('[data-testid="login-email"]', 'notreal@example.com');
    await page.fill('[data-testid="login-password"]', 'wrongpass');
    await page.click('[data-testid="login-submit"]');
    await expect(page.locator('[data-testid="login-error"]')).toBeVisible();
  });

  // Rarely (about 1 run in 500, Electron only) the app issues one workspace-tree request after the session cookie is
  // already cleared. The cause is not identified; it is declared here rather than hidden for the whole file.
  test.describe('sign-out', () => {
    test.use({ allowFpErrors: [/server-auth|status code 401/] });

    test('should login and logout successfully', async ({ page }) => {
      await page.goto('/login');
      await openEmailForm(page);
      await page.fill('[data-testid="login-email"]', loginEmail);
      await page.fill('[data-testid="login-password"]', testPassword);
      await page.click('[data-testid="login-submit"]');

      // LoginPage does a full window.location.reload() after navigating — give
      // it more than the default 5s so a slow reload isn't flagged as a failure.
      await expect(page).toHaveURL(/.*\/$/, { timeout: 15000 });
      // The reload is over once the workspace has loaded; signing out earlier races the app's own start-up requests.
      await expect(page.getByTestId('workspace-select')).toBeVisible({ timeout: 15000 });
      await page.waitForLoadState('networkidle');

      // [SEC-L7] What must not stay on a shared computer after sign-out.
      await page.evaluate(() => {
        const uid = localStorage.getItem('reqspace-active-user');
        localStorage.setItem(`reqspace_cookies_v1:${uid}`, JSON.stringify([{ id: '1', domain: 'a.test', name: 's', value: 'v', path: '/', httpOnly: false, secure: false }]));
        localStorage.setItem('reqspace.share.abc.token', 'tok');
      });

      // Logout
      await page.click('[data-testid="logout-btn"]');
      await expect(page).toHaveURL(/.*\/login/);
      // Signing out reloads the page: read what stayed once the sign-in page is up.
      await expect(page.getByTestId('login-email').or(page.getByTestId('login-with-email')).first()).toBeVisible();
      const left = await page.evaluate(() => ({
        jars: Object.keys(localStorage).filter((k) => k.startsWith('reqspace_cookies_v1:')).map((k) => localStorage.getItem(k)),
        token: localStorage.getItem('reqspace.share.abc.token'),
      }));
      expect(left).toEqual({ jars: ['[]'], token: null });
    });
  });

  // The mocked session races the app's own start-up fetch: a real /api/workspaces call can answer 401 before the mock is hit.
  test.describe('forced password change', () => {
    test.use({ allowFpErrors: [/\/api\/workspaces responded 401|status code 401/] });
  test('should enforce forced first-login password change', async ({ page }) => {
    // The real /auth/login response nests the id under `id` (not `_id`) and
    // never carries a `token` — the session lives in an httpOnly cookie set
    // by the server, invisible to a page.route mock either way.
    const mockUser = {
      id: 'mock-user',
      email: 'mock@example.com',
      name: 'Mock User',
      mustChangePassword: true,
    };

    // App mounts globally (ForcePasswordChangeModal isn't scoped to the '/'
    // route) and probes /auth/me on every load, including this test's own
    // page.goto('/login') below — so /auth/me must stay "logged out" until
    // the mocked login actually happens, or the modal covers the login form
    // before it's ever submitted.
    let loggedIn = false;

    await page.route('**/api/auth/login', async (route) => {
      loggedIn = true;
      // The real server also sets this script-readable flag; without it the app skips /auth/me on reload.
      await page.context().addCookies([{ name: 'logged_in', value: '1', url: new URL(page.url()).origin }]);
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ user: mockUser }),
      });
    });

    // LoginPage does a full `window.location.reload()` after login (to fetch
    // workspaces), which re-runs the app's bootstrap fetch of /auth/me and
    // /workspaces — both need mocking too, or the reload finds no real
    // session, treats the user as logged out, and bounces back to /login
    // before the force-password-change modal ever gets a chance to render.
    await page.route('**/api/auth/me', async (route) => {
      if (!loggedIn) {
        await route.fulfill({ status: 401, contentType: 'application/json', body: JSON.stringify({ message: 'Not authenticated' }) });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(mockUser),
      });
    });

    await page.route('**/api/workspaces', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify([]),
      });
    });

    await page.route('**/api/auth/change-password', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ message: 'Password changed successfully' })
      });
    });

    await page.goto('/login');
    await openEmailForm(page);
    await page.fill('[data-testid="login-email"]', 'mock@example.com');
    await page.fill('[data-testid="login-password"]', 'anypass');
    await page.click('[data-testid="login-submit"]');

    // Should show force password change modal
    await expect(page.locator('[data-testid="new-password-input"]')).toBeVisible();
    await page.fill('[data-testid="new-password-input"]', 'newpass123');
    await page.fill('[data-testid="confirm-password-input"]', 'newpass123');
    await page.click('[data-testid="change-password-submit"]');
    
    // Should dismiss the modal
    await expect(page.locator('[data-testid="new-password-input"]')).not.toBeVisible();
  });
  });

  test('[QA-Q1] workspaces are loaded right after a forced password change, without a reload', async ({ page }) => {
    const admin = await apiAsAdmin();
    const email = `forced_${Date.now()}_${Math.floor(Math.random() * 1e5)}@example.com`;
    const created = await admin.post('/api/admin/users', { data: { name: 'Forced Pw', email, password: 'created-password-1' } });
    expect(created.ok()).toBeTruthy();

    await page.goto('/login');
    await openEmailForm(page);
    await page.getByTestId('login-email').fill(email);
    await page.getByTestId('login-password').fill('created-password-1');
    await page.getByTestId('login-submit').click();
    await page.getByTestId('new-password-input').fill('changed-password-1');
    await page.getByTestId('confirm-password-input').fill('changed-password-1');
    await page.getByTestId('change-password-submit').click();
    await expect(page.getByTestId('new-password-input')).toBeHidden();

    await expect(page.getByTestId('workspace-select')).toContainText("Forced Pw's Workspace");
  });

  test('should handle expired session gracefully', async ({ page }) => {
    await page.goto('/login');
    await openEmailForm(page);
    await page.fill('[data-testid="login-email"]', loginEmail);
    await page.fill('[data-testid="login-password"]', testPassword);
    await page.click('[data-testid="login-submit"]');

    // LoginPage does a full window.location.reload() after navigating, which
    // re-runs the app bootstrap (auth/me + workspaces fetch) — give it more
    // than the default 5s so a slow reload doesn't get flagged as a failure.
    await expect(page).toHaveURL(/.*\/$/, { timeout: 15000 });
    // The reload lands on "/" before React mounts the session listener.
    // Wait until the app shell is up so the event is not dropped.
    await expect(page.getByTestId('workspace-select')).toBeVisible({ timeout: 15000 });

    // Simulate expired session (Axios interceptor dispatches 'unauthorized')
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('unauthorized')));

    await expect(page).toHaveURL(/.*\/login/, { timeout: 10000 });
  });
});

/**
 * LOGIN1: when the browser drops the session cookie (e.g. a Secure cookie over plain HTTP), sign-in
 * "succeeded" and every later call answered 401 with nothing on screen explaining why.
 */
test.describe('session cookie dropped by the browser', () => {
  test.use({ allowFpErrors: [/server-auth|status code 401/] });

  test('the login page explains it instead of entering a broken app', async ({ page }) => {
    // The browser dropped the cookie: the very next authenticated call is anonymous.
    await page.route('**/api/auth/me', (route) => route.fulfill({ status: 401, contentType: 'application/json', body: '{"message":"Unauthorized"}' }));
    await page.goto('/login');
    await openEmailForm(page);
    await page.getByTestId('login-email').fill('admin');
    await page.getByTestId('login-password').fill('admin123456');
    await page.getByTestId('login-submit').click();
    await expect(page.getByTestId('login-error')).toContainText('did not keep the session cookie');
    await expect(page).toHaveURL(/\/login/);
  });
});

/**
 * (Admin-created users are always flagged mustChangePassword; the create schema rejects the field.)
 * A5.6 � while a user is flagged mustChangePassword, direct API calls (with a
 * valid session cookie) must be refused server-side with 403, except the few
 * endpoints the password-change flow itself needs.
 */
let seq = 0;
const uniq = (p: string) => `${p}_${Date.now()}_${seq++}_${Math.floor(Math.random() * 1e5)}`;
const ip = () => `10.${200 + (seq % 50)}.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250) + 1}`;

async function anon(): Promise<APIRequestContext> {
  return pwRequest.newContext({ baseURL: API_URL, extraHTTPHeaders: { 'X-Forwarded-For': ip() } });
}

async function newUser(prefix: string) {
  const email = `${uniq(prefix)}@example.com`;
  const ctx = await anon();
  const res = await registerApi(ctx, { name: 'QA User', email, password: 'password123' });
  expect(res.status(), 'register').toBe(201);
  const body = await res.json();
  return { ctx, email, id: (body.user?.id ?? body.user?._id) as string };
}

test.describe('A5.6 forced password change enforced server-side', () => {
  // these tests provoke 4xx/handled failures on purpose; the app records them in fperrors
  test.use({ allowFpErrors: [/server-auth|status code 40[013]/] });

  test('[A5.6] mustChangePassword session gets 403 on data APIs, can still change password, then regains access', async () => {
    const admin = await apiAsAdmin();
    const email = `${uniq('fa56')}@example.com`;
    const created = await admin.post('/api/admin/users', {
      data: { name: 'Forced', email, password: 'password123' },
    });
    expect(created.ok(), `admin create user: ${created.status()}`).toBeTruthy();

    const ctx = await anon();
    const login = await ctx.post('/api/auth/login', { data: { email, password: 'password123' } });
    expect(login.ok(), 'login').toBeTruthy();

    // The flag is visible to the client and the modal flow endpoints stay open.
    const me = await ctx.get('/api/auth/me');
    expect(me.status()).toBe(200);
    expect(JSON.stringify(await me.json())).toContain('mustChangePassword');

    // Direct API calls are blocked, for reads and writes alike.
    for (const p of ['/api/workspaces', '/api/requests', '/api/admin/users', '/api/workspaces/?x=1']) {
      const r = await ctx.get(p);
      expect(r.status(), `GET ${p}`).toBe(403);
    }
    const write = await ctx.post('/api/workspaces', { data: { name: uniq('bypass') } });
    expect(write.status(), 'POST /api/workspaces').toBe(403);
    expect((await write.json()).code).toBe('PASSWORD_CHANGE_REQUIRED');

    // Changing the password is allowed and lifts the block.
    const change = await ctx.post('/api/auth/change-password', {
      data: { currentPassword: 'password123', newPassword: 'password456' },
    });
    expect(change.status(), 'change-password').toBe(200);
    expect((await ctx.get('/api/workspaces')).status(), 'after change').toBe(200);
  });
});

test.describe('FORCEPW1 first login with a forced password change', () => {
  // The server refuses data calls with 403 until the password is changed; those refusals are expected here.
  test.use({ allowFpErrors: [/server-auth|status code 403/] });

  test('shows only the change-password dialog, no wall of "Password change required" toasts', async ({ page }) => {
    const admin = await apiAsAdmin();
    const email = `${uniq('fpw1')}@example.com`;
    const created = await admin.post('/api/admin/users', { data: { name: 'Forced UI', email, password: 'password123' } });
    expect(created.ok(), `admin create user: ${created.status()}`).toBeTruthy();

    // A toast lives only 5 s, so record every one that ever shows up instead of looking once at the end.
    await page.addInitScript(() => {
      (window as any).__errorToasts = 0;
      new MutationObserver(() => {
        document.querySelectorAll('[data-testid="toast-error"]:not([data-seen])').forEach((el) => { el.setAttribute('data-seen', '1'); (window as any).__errorToasts++; });
      }).observe(document, { childList: true, subtree: true });
    });
    await page.goto('/login');
    await openEmailForm(page);
    await page.getByTestId('login-email').fill(email);
    await page.getByTestId('login-password').fill('password123');
    await page.getByTestId('login-submit').click();
    await expect(page.getByTestId('new-password-input')).toBeVisible({ timeout: 15000 });
    await page.waitForLoadState('networkidle');
    expect(await page.evaluate(() => (window as any).__errorToasts)).toBe(0);
  });
});

test.describe('A — auth & accounts (UI / sockets)', () => {
  test.use({ allowFpErrors: [/Network Error/] });

  test('[A1.10] double-clicking Sign In sends a single login request', async ({ page }) => {
    const { email } = await newUser('a110');
    let logins = 0;
    await page.route('**/api/auth/login', async route => {
      logins++;
      await new Promise(r => setTimeout(r, 400));
      await route.continue();
    });
    await page.goto('/login');
    await openEmailForm(page);
    await page.getByTestId('login-email').fill(email);
    await page.getByTestId('login-password').fill('password123');
    await page.getByTestId('login-submit').dblclick();
    await expect(page.getByTestId('workspace-select')).toBeVisible();
    expect(logins).toBe(1);
  });

  test('[A1.11] a signed-in user opening /login is sent to the app', async ({ page }) => {
    await registerUser(page, 'a111');
    await page.goto('/login');
    await expect(page.getByTestId('workspace-select')).toBeVisible();
    await expect(page).toHaveURL(/\/$/);
  });

  test('[LOGOUT-OFFLINE-DESKTOP] in the desktop app\'s offline mode, logout returns to the start screen instead of signing straight back in', async ({ page }) => {
    await registerUser(page, 'lo1');
    await page.evaluate(() => { (window as any).electron = { changeConnection: () => { (window as any).__changed = true; } }; });
    await page.route('**/api/auth/config', async (route) => {
      const res = await route.fetch();
      await route.fulfill({ response: res, json: { ...(await res.json()), mode: 'offline' } });
    });
    let loggedOut = false;
    await page.route('**/api/auth/logout', (route) => { loggedOut = true; return route.continue(); });
    await page.getByTestId('logout-btn').click();
    await expect.poll(() => page.evaluate(() => (window as any).__changed)).toBe(true);
    expect(loggedOut).toBe(false);
  });

  test('[A4.6] logging out while offline still clears the session and lands on /login', async ({ page }) => {
    await registerUser(page, 'a46');
    // The logout request fails at the network level (server unreachable).
    await page.route('**/api/auth/logout', route => route.abort('internetdisconnected'));
    await page.getByTestId('logout-btn').click();
    await expect(page).toHaveURL(/\/login/);
  });

  test('[MY-ACCOUNT] the name at the bottom of the sidebar opens My account; the new name shows at once', async ({ page }) => {
    const email = await registerUser(page, 'acc_name');
    const me = page.getByTestId('my-account-btn');
    await me.focus();
    await me.press('Enter');
    const dialog = page.getByTestId('my-account');
    await expect(dialog.getByTestId('account-email')).toHaveText(email);
    await expect(dialog.getByTestId('account-name-save')).toBeDisabled();
    await dialog.getByTestId('account-name').fill('<b>');
    await dialog.getByTestId('account-name-save').click();
    await expect(dialog.getByTestId('account-name-error')).toHaveText('Name cannot contain < or > characters.');
    await dialog.getByTestId('account-name').fill('Dana Renamed');
    await dialog.getByTestId('account-name-save').click();
    await expect(page.getByTestId('me-name')).toHaveText('Dana Renamed');
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(me).toBeFocused();
    await page.reload();
    await expect(page.getByTestId('me-name')).toHaveText('Dana Renamed');
  });

  test('[MY-ACCOUNT] a wrong then the right current password; this session stays, the old password is refused', async ({ page }) => {
    const email = await registerUser(page, 'acc_pw');
    await page.getByTestId('my-account-btn').click();
    await page.getByTestId('account-change-password').click();
    await page.getByTestId('account-current-password').fill('not-my-password');
    await page.getByTestId('account-new-password').fill('a-new-password');
    await page.getByTestId('account-confirm-password').fill('a-new-password');
    await page.getByTestId('account-password-submit').click();
    await expect(page.getByTestId('account-password-error')).toHaveText('Current password is incorrect.');
    await expect(page.getByTestId('account-current-password')).toBeFocused();
    await expect(page.getByTestId('account-current-password')).toHaveAttribute('aria-invalid', 'true');
    await expect(page.getByTestId('account-new-password')).toHaveValue('a-new-password');
    await page.getByTestId('account-current-password').fill('password123');
    await page.getByTestId('account-password-submit').click();
    await expect(page.getByTestId('account-password-saved')).toBeVisible();
    await page.reload();
    await expect(page.getByTestId('workspace-select')).toBeVisible();
    const api = await anon();
    expect((await api.post('/api/auth/login', { data: { email, password: 'password123' } })).status()).toBe(401);
    expect((await api.post('/api/auth/login', { data: { email, password: 'a-new-password' } })).status()).toBe(200);
    await api.dispose();
  });

  test('[MY-ACCOUNT] on a phone My account opens from the menu and fits the screen', async ({ page }) => {
    await registerUser(page, 'acc_phone');
    await page.setViewportSize({ width: 390, height: 800 });
    const menu = page.getByRole('button', { name: 'Open navigation menu' });
    await menu.click();
    await page.getByTestId('my-account-btn').click();
    const box = (await page.getByTestId('my-account').boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(390);
    await page.getByTestId('account-close').click();
    await expect(page.getByTestId('my-account')).toBeHidden();
    await expect(menu).toBeFocused();
  });
});

test.describe("auth-forms", () => {
// The register screen depends on whether the server can mail a sign-up link; mock that answer.
const mockEmailRegistration = (page: any, emailRegistration: boolean) =>
  page.route('**/api/auth/config', async (route: any) => {
    const res = await route.fetch();
    await route.fulfill({ response: res, json: { ...(await res.json()), needsSetup: false, emailRegistration } });
  });

// Signed-out context: the register and login pages must state the password rule up front
// (QA-65) and the error banner must have a dark-mode variant.
test.describe('signed-out forms', () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test('register error banner has a dark variant', async ({ page }) => {
    await mockEmailRegistration(page, true);
    await page.goto('/register');
    await page.getByTestId('register-submit').click();
    await expect(page.getByTestId('register-error')).toHaveClass(/bg-danger-subtle/);
  });

  test('without a mail server the register page says sign-up is by invite link, and login has no Create account link', async ({ page }) => {
    await mockEmailRegistration(page, false);
    await page.goto('/register');
    // UX-B4: no email sign-up and no provider: invite only.
    await expect(page.getByRole('heading', { name: 'You need an invite link' })).toBeVisible();
    await expect(page.getByTestId('register-email')).toHaveCount(0);
    await page.goto('/login');
    await expect(page.getByTestId('login-submit')).toBeVisible();
    await expect(page.getByTestId('login-register')).toHaveCount(0);
    await expect(page.getByTestId('login-no-signup-hint')).toHaveText('Need an account? Open your invite link, or ask a workspace owner for one.');
  });

  test('with a mail server the login page offers Create account', async ({ page }) => {
    await mockEmailRegistration(page, true);
    await page.goto('/login');
    await expect(page.getByRole('link', { name: 'Create account' })).toBeVisible();
    await expect(page.getByTestId('login-no-signup-hint')).toHaveCount(0);
  });

  // UX-B5: one frame for every page before the app; in a short window its top is reachable, not cut off.
  test('the entry pages scroll in a short window instead of cutting off', async ({ page }) => {
    await page.setViewportSize({ width: 800, height: 320 });
    for (const path of ['/login', '/forgot-password', '/reset-password?token=bad', '/register/complete?token=bad']) {
      await page.goto(path);
      const logo = page.getByAltText('reqSpace logo');
      await expect(logo).toBeVisible();
      await logo.scrollIntoViewIfNeeded();
      expect((await logo.boundingBox())!.y, path).toBeGreaterThanOrEqual(0);
    }
  });

  // UX-B1: a server that can't be reached is said, with a way to try again (no blank card).
  test.describe('server unreachable', () => {
    test.use({ allowFpErrors: [/status code 503|Network Error|Request failed/] });
    for (const path of ['/login', '/register']) {
      test(`${path} says it can't reach the server and recovers on Try again`, async ({ page }) => {
        let down = true;
        await page.route('**/api/auth/config', (route) => (down ? route.fulfill({ status: 503, json: {} }) : route.fallback()));
        await page.goto(path);
        await expect(page.getByTestId('login-unreachable')).toContainText("Can't reach the server. Check your connection and try again.");
        down = false;
        await page.getByTestId('login-retry').click();
        await expect(page.getByTestId('login-unreachable')).toHaveCount(0);
      });
    }
  });

  // UX-B9: in the desktop app's blocks, focus follows the next step and comes back.
  test('the offline confirm and Change on the desktop sign-in page move focus and can be cancelled', async ({ page }) => {
    await page.addInitScript(() => {
      (window as any).electron = { workOffline: () => {} };
      (window as any).reqspaceSetup = { hostedUrl: async () => 'https://online.example.test', defaultDbDir: async () => '/home/dana/reqspace', pickDbFolder: async () => null, checkServer: async () => ({ error: 'no' }), choose: () => {} };
    });
    await page.goto('/login');
    await page.getByTestId('login-work-offline').click();
    await expect(page.getByTestId('offline-start')).toBeFocused();
    // UX-C6: the path reads left to right inside the box that cuts its start.
    await expect(page.getByTestId('offline-folder').locator('bdi[dir="ltr"]')).toHaveText(process.env.REQSPACE_TARGET === 'electron' ? /\/reqspace$/ : '/home/dana/reqspace'); // the real app names its own folder
    await page.getByTestId('offline-cancel').click();
    await expect(page.getByTestId('login-work-offline')).toBeFocused();
    await page.getByTestId('self-change').click();
    await expect(page.getByTestId('self-url')).toBeFocused();
    await page.getByTestId('self-cancel').click();
    await expect(page.getByTestId('self-connected')).toBeVisible();
    await expect(page.getByTestId('self-change')).toBeFocused();
  });

  test('login error banner has a dark variant', async ({ page }) => {
    await page.goto('/login');
    await page.getByTestId('login-submit').click();
    await expect(page.getByTestId('login-error')).toHaveClass(/bg-danger-subtle/);
  });
});

// QA-54/67: empty submits showed the browser's own (Hebrew) validation bubble.
// QA-65: register showed only "Invalid request body" instead of the field issues.
test.describe('validation messages', () => {
  test.use({ allowFpErrors: [/status code 40[0139]/] });

  test('login: an empty submit shows an in-app message, not the browser bubble', async ({ page }) => {
    await page.goto('/login');
    await page.getByTestId('login-submit').click();
    await expect(page.getByTestId('login-error')).toHaveText('Enter your email and your password.');
  });

  test('register: an empty submit shows an in-app message', async ({ page }) => {
    await mockEmailRegistration(page, true);
    await page.goto('/register');
    await page.getByTestId('register-submit').click();
    await expect(page.getByTestId('register-error')).toHaveText('Enter your email.');
  });
});

// QA-75: the register form had no submitting state, so a double click sent the request twice.
test.describe('register double submit', () => {
  test.use({ allowFpErrors: [/status code 400/] });

  test('double-clicking the sign-up link button sends one request', async ({ page }) => {
    await mockEmailRegistration(page, true);
    let calls = 0;
    await page.route('**/api/auth/register/request', async (route) => {
      calls++;
      await new Promise((r) => setTimeout(r, 500));
      await route.fulfill({ status: 400, json: { message: 'Registration blocked' } });
    });
    await page.goto('/register');
    await page.getByTestId('register-email').fill('dbl@example.com');
    await page.getByTestId('register-submit').dblclick();
    await expect(page.getByTestId('register-error')).toBeVisible();
    expect(calls).toBe(1);
  });
});

const lum = (rgb: number[]) => {
  const [r, g, b] = rgb.map(v => { const c = v / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

test('primary submit button has >= 4.5:1 contrast for white text', async ({ page }) => {
  await page.goto('/login');
  const btn = page.getByTestId('login-submit');
  const bg = await btn.evaluate(el => getComputedStyle(el).backgroundColor);
  // Computed colour may be rgb() or oklab()/srgb; draw it on a canvas to normalise.
  const rgb = await page.evaluate((c) => {
    const ctx = document.createElement('canvas').getContext('2d')!;
    ctx.fillStyle = c; ctx.fillRect(0, 0, 1, 1);
    return Array.from(ctx.getImageData(0, 0, 1, 1).data).slice(0, 3);
  }, bg);
  expect((1.05) / (lum(rgb) + 0.05)).toBeGreaterThanOrEqual(4.5);
});

// Admin password login off: other users (admin-created or signed up by email link) still have passwords,
// so the "Sign in with a password" fallback stays available next to the SSO button.
test.describe('login password fallback', () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test('shown when admin login is disabled and SSO is on', async ({ page }) => {
    await page.route('**/api/auth/config', async (route: any) => {
      const res = await route.fetch();
      const body = await res.json();
      await route.fulfill({ response: res, json: { ...body, needsSetup: false, adminLoginDisabled: true, customOAuth: { enabled: true, clientId: 'x', authorizeUrl: 'http://idp.test/auth', name: 'SSO' } } });
    });
    await page.goto('/login');
    await expect(page.getByTestId('oauth-custom')).toBeVisible();
    await expect(page.getByTestId('login-show-password')).toBeVisible();
    await expect(page.getByTestId('block-signin')).toContainText('Administrators sign in with SSO. Everyone else can also use a password.'); // [UX-B13]
  });
});

// Email-first sign-up screens, with the server answers mocked (the real flow is covered in auth-api-security.spec.ts).
test.describe('email sign-up screens', () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test('the register page asks only for an email, then says to check the inbox', async ({ page }) => {
    await page.route('**/api/auth/config', async (route) => {
      const res = await route.fetch();
      await route.fulfill({ response: res, json: { ...(await res.json()), needsSetup: false, emailRegistration: true } });
    });
    await page.route('**/api/auth/register/request', (route) => route.fulfill({ status: 202, json: { message: 'sent' } }));
    await page.goto('/register');
    await expect(page.getByTestId('register-password')).toHaveCount(0);
    await page.getByTestId('register-email').fill('new.person@example.com');
    await page.getByTestId('register-submit').click();
    await expect(page.getByTestId('register-sent')).toContainText('new.person@example.com');
    await expect(page.getByTestId('register-resend')).toBeDisabled();
  });

  test('the link page shows the proven email read-only and asks for a name and password; a bad link offers a new one', async ({ page }) => {
    await page.route('**/api/auth/register/verify**', (route) => route.fulfill({ json: { email: 'new.person@example.com' } }));
    await page.goto('/register/complete?token=abc');
    await expect(page.getByTestId('complete-email')).toHaveValue('new.person@example.com');
    await expect(page.getByTestId('complete-email')).toHaveAttribute('readonly', '');
    await expect(page.getByTestId('complete-name')).toBeVisible();
    await expect(page.getByTestId('complete-password')).toBeVisible();

    await page.unroute('**/api/auth/register/verify**');
    await page.route('**/api/auth/register/verify**', (route) => route.fulfill({ status: 400, json: { message: 'This link is invalid or has expired' } }));
    await page.goto('/register/complete?token=bad');
    await expect(page.getByTestId('register-new-link')).toBeVisible();
  });
});

// New start screen (docs/plans/login-screen-spec.md): wording, Forgot password and the reset pages. Server answers mocked.
test.describe('login screen and password reset', () => {
  test.use({ storageState: { cookies: [], origins: [] }, allowFpErrors: [/status code 40[0139]/] });

  const mockConfig = (page: any, extra: Record<string, unknown>) =>
    page.route('**/api/auth/config', async (route: any) => {
      const res = await route.fetch();
      await route.fulfill({ response: res, json: { ...(await res.json()), needsSetup: false, googleOAuth: { enabled: false }, githubOAuth: { enabled: false }, microsoftOAuth: { enabled: false }, customOAuth: { enabled: false }, ...extra } });
    });

  test('the field says Email and a wrong password gets the plain message', async ({ page }) => {
    await mockConfig(page, {});
    await page.route('**/api/auth/login', (route) => route.fulfill({ status: 401, json: { message: 'Invalid credentials' } }));
    await page.goto('/login');
    await expect(page.getByLabel('Email')).toBeVisible();
    await page.getByTestId('login-email').fill('dana@acme.test');
    await page.getByTestId('login-password').fill('nope');
    await page.getByTestId('login-submit').click();
    await expect(page.getByTestId('login-error')).toHaveText('The email or password is wrong.');
    await expect(page.getByTestId('login-password')).toBeFocused();
  });

  test('with a sign-in provider the email form opens on click and /login?email= fills Email and focuses Password', async ({ page }) => {
    await mockConfig(page, { customOAuth: { enabled: true, clientId: 'x', authorizeUrl: 'http://idp.test/auth', name: 'SSO' } });
    await page.goto('/login');
    await expect(page.getByTestId('login-email')).toHaveCount(0);
    await page.getByTestId('login-with-email').click();
    await expect(page.getByTestId('login-email')).toBeVisible();
    await page.getByTestId('login-email-back').click();
    await expect(page.getByTestId('login-email')).toHaveCount(0);
    await page.goto('/login?email=dana%40acme.test');
    await expect(page.getByTestId('login-email')).toHaveValue('dana@acme.test');
    await expect(page.getByTestId('login-password')).toBeFocused();
  });

  test('Forgot password says so when the server cannot send email', async ({ page }) => {
    await mockConfig(page, { passwordReset: false });
    await page.goto('/login');
    await page.getByTestId('login-forgot').click();
    await expect(page.getByTestId('login-forgot-hint')).toHaveText("This server can't send email. Ask your server administrator to reset your password.");
    await expect(page).toHaveURL(/\/login/);
  });

  test('Forgot password opens the request page; a known and an unknown address get the same inbox page', async ({ page }) => {
    await mockConfig(page, { passwordReset: true });
    const sent: string[] = [];
    await page.route('**/api/auth/password/forgot', (route) => { sent.push(route.request().postDataJSON().email); return route.fulfill({ status: 202, json: { message: 'If this address has an account, an email is on its way.' } }); });
    await page.goto('/login');
    await page.getByTestId('login-email').fill('dana@acme.test');
    await page.getByTestId('login-forgot').click();
    await expect(page).toHaveURL(/\/forgot-password/);
    await expect(page.getByTestId('reset-email')).toHaveValue('dana@acme.test');
    await page.getByTestId('reset-email').fill('abc');
    await page.getByTestId('reset-send').click();
    await expect(page.getByTestId('reset-error')).toHaveText('Enter a valid email address.');
    const texts: string[] = [];
    for (const email of ['dana@acme.test', 'nobody@acme.test']) {
      await page.goto('/forgot-password');
      await page.getByTestId('reset-email').fill(email);
      await page.getByTestId('reset-send').click();
      await expect(page.getByTestId('reset-sent-text')).toContainText(email);
      texts.push((await page.getByTestId('reset-sent-text').innerText()).replace(email, '<email>'));
    }
    expect(texts[0]).toBe(texts[1]);
    expect(sent).toEqual(['dana@acme.test', 'nobody@acme.test']);
    await page.getByTestId('reset-resend').click();
    await expect(page.getByTestId('reset-resent')).toBeVisible();
  });

  // UX-B6: a check that didn't reach the server is not a bad link.
  test.describe('reset link check fails to reach the server', () => {
    test.use({ allowFpErrors: [/status code 503|Request failed/] });
    test('it says so and checks again', async ({ page }) => {
      let down = true;
      await page.route('**/api/auth/password/verify**', (route) => route.fulfill(down ? { status: 503, json: {} } : { json: { email: 'dana@acme.test' } }));
      await page.goto('/reset-password?token=abc');
      await expect(page.getByTestId('reset-check-error')).toHaveText("Couldn't check your link. Check your connection and try again.");
      down = false;
      await page.getByTestId('reset-check-retry').click();
      await expect(page.getByTestId('reset-for')).toHaveText('dana@acme.test');
    });
    // UX-F-i: the sign-up link page does the same.
    test('the sign-up link page too', async ({ page }) => {
      let down = true;
      await page.route('**/api/auth/register/verify**', (route) => route.fulfill(down ? { status: 503, json: {} } : { json: { email: 'new.person@example.com' } }));
      await page.goto('/register/complete?token=abc');
      await expect(page.getByTestId('register-check-error')).toHaveText("Couldn't check your link. Check your connection and try again.");
      down = false;
      await page.getByTestId('register-check-retry').click();
      await expect(page.getByTestId('complete-email')).toHaveValue('new.person@example.com');
    });
  });

  test('the reset link page checks the passwords, saves, and Sign in returns to the form with Email filled', async ({ page }) => {
    await page.route('**/api/auth/password/verify**', (route) => route.fulfill({ json: { email: 'dana@acme.test' } }));
    await page.route('**/api/auth/password/reset', (route) => route.fulfill({ json: { message: 'Password changed', email: 'dana@acme.test' } }));
    await page.goto('/reset-password?token=abc');
    await expect(page.getByTestId('reset-for')).toHaveText('dana@acme.test');
    await page.getByTestId('reset-save').click();
    await expect(page.getByTestId('reset-error')).toHaveText('Enter a new password and confirm it.');
    await page.getByTestId('reset-new').fill('short');
    await page.getByTestId('reset-confirm').fill('short');
    await page.getByTestId('reset-save').click();
    await expect(page.getByTestId('reset-error')).toHaveText('Password must be at least 8 characters long.');
    await page.getByTestId('reset-new').fill('longenough1');
    await page.getByTestId('reset-confirm').fill('different1');
    await page.getByTestId('reset-save').click();
    await expect(page.getByTestId('reset-error')).toHaveText('Passwords do not match.');
    await expect(page.getByTestId('reset-confirm')).toHaveValue('');
    await page.getByTestId('reset-confirm').fill('longenough1');
    await page.getByTestId('reset-save').click();
    await expect(page.getByTestId('reset-done-text')).toBeVisible();
    await page.getByTestId('reset-signin').click();
    await expect(page).toHaveURL(/\/login\?email=/);
    await expect(page.getByTestId('login-email')).toHaveValue('dana@acme.test');
    await expect(page.getByTestId('login-password')).toBeFocused();
  });

  test('a bad reset link says so and offers a new one', async ({ page }) => {
    await page.route('**/api/auth/password/verify**', (route) => route.fulfill({ status: 400, json: { message: 'This link is invalid or has expired' } }));
    await page.goto('/reset-password?token=bad');
    await expect(page.getByTestId('reset-bad-text')).toHaveText('This link is invalid or has expired. A reset link works for one hour, and only once.');
    await page.getByTestId('reset-new-link').click();
    await expect(page).toHaveURL(/\/forgot-password/);
  });
});
});

test.describe("client-certificates", () => {
test.describe('Client certificates (API)', () => {
  // these tests provoke 4xx/handled failures on purpose; the app records them in fperrors
  test.use({ allowFpErrors: [/server-auth|status code 40[013]/] });

  let seq = 0;
  const uniq = (p: string) => `${p}_${Date.now()}_${seq++}_${Math.floor(Math.random() * 1e5)}`;

  const CERT_PEM = "-----BEGIN CERTIFICATE-----\r\nMIIBhzCCAS2gAwIBAgIUSC01PKBBLEzZ4okJFaSgUTfq454wCgYIKoZIzj0EAwIw\r\nGDEWMBQGA1UEAwwNcmVxc3BhY2UtdGVzdDAgFw0yNjEwMTYwOTM4NTBaGA8yMTI2\r\nMDkyMjA5Mzg1MFowGDEWMBQGA1UEAwwNcmVxc3BhY2UtdGVzdDBZMBMGByqGSM49\r\nAgEGCCqGSM49AwEHA0IABKTR0pLsVVpt/H4g2XcyGnYR4CKehPYxaTxALWy32T15\r\nQN2AGDqLgMknFCgGu1Z6Hvp5YQtlz6ZUYow90cP910CjUzBRMB0GA1UdDgQWBBRa\r\nFZjWtRBOs5BKsYxKZZZQhFcYsTAfBgNVHSMEGDAWgBRaFZjWtRBOs5BKsYxKZZZQ\r\nhFcYsTAPBgNVHRMBAf8EBTADAQH/MAoGCCqGSM49BAMCA0gAMEUCIQC8VVrIpLt0\r\nG1bGJQSqK8SoqGJqrjYyLhhqX+8/drKmqQIgETNqoXOhtRdIH8ec/vv9o4hIC5bg\r\nzPI4mEPRkPc4dw8=\r\n-----END CERTIFICATE-----";
  const KEY_PEM = "-----BEGIN PRIVATE KEY-----\r\nMIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQgnrQB7AqhdPqXamWJ\r\nv+LJM+oqmHIRWaB7Iylu9LrMLkChRANCAASk0dKS7FVabfx+INl3Mhp2EeAinoT2\r\nMWk8QC1st9k9eUDdgBg6i4DJJxQoBrtWeh76eWELZc+mVGKMPdHD/ddA\r\n-----END PRIVATE KEY-----";

  async function newUserCtx(prefix: string) {
    const email = `${uniq(prefix)}@example.com`;
    const ctx = await pwRequest.newContext({ baseURL: API_URL, extraHTTPHeaders: { 'X-Forwarded-For': `10.${180 + (seq % 40)}.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250) + 1}` } });
    const res = await registerApi(ctx, { name: 'QA', email, password: 'password123' });
    expect(res.status()).toBe(201);
    return { ctx, email };
  }





  test('[P4.4] invalid certificate files are rejected with a clear 400 message', async () => {
    const { ctx } = await newUserCtx('p44');
    const post = (data: object) => ctx.post('/api/auth/certificates', { data: { hostname: 'h.test', ...data } });
    let r = await post({ cert: 'just some text', key: 'more text' });
    expect(r.status()).toBe(400);
    expect((await r.json()).message).toMatch(/certificate/i);
    r = await post({ cert: KEY_PEM, key: KEY_PEM });
    expect(r.status()).toBe(400);
    const enc = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1', privateKeyEncoding: { type: 'pkcs8', format: 'pem', cipher: 'aes-256-cbc', passphrase: 'right' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
    r = await post({ cert: CERT_PEM, key: enc.privateKey });
    expect(r.status()).toBe(400);
    expect((await r.json()).message).toMatch(/passphrase/i);
    r = await post({ cert: CERT_PEM, key: enc.privateKey, passphrase: 'wrong' });
    expect(r.status()).toBe(400);
    expect((await r.json()).message).toMatch(/passphrase/i);
    r = await post({ cert: CERT_PEM, key: enc.privateKey, passphrase: 'right' });
    expect(r.status()).toBe(400); // valid key, but does not match the certificate
    expect((await r.json()).message).toMatch(/match/i);
  });

  test('[P4.8] a second certificate for the same hostname (any case) replaces the first', async () => {
    const { ctx } = await newUserCtx('p48');
    expect((await ctx.post('/api/auth/certificates', { data: { hostname: 'Dup.Example.com', cert: CERT_PEM, key: KEY_PEM } })).status()).toBe(201);
    const r = await ctx.post('/api/auth/certificates', { data: { hostname: 'dup.example.com', cert: CERT_PEM, key: KEY_PEM } });
    expect(r.status()).toBe(201);
    expect((await r.json())).toHaveLength(1);
  });
});
});
