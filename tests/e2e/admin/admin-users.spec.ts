import { test, expect, request as pwRequest, API_URL, registerApi } from '../fixtures';
import { type APIRequestContext } from '@playwright/test';
import { loginAdminUi, apiAs, apiAsAdmin, expectToast, openEmailForm, registerUser } from '../helpers';

/**
 * The Super Admin Users tab and Add User modal (workspaces/logs, errors and settings live in sibling specs):
 * Make / Remove super admin / Suspend / Reactivate / Delete. None of these routes existed, so every button 404'd.
 */
async function openAdmin(page: import('@playwright/test').Page, tab: string) {
  await loginAdminUi(page);
  await page.getByTestId('admin-dashboard-link').click();
  await expect(page.getByTestId('admin-dashboard-title')).toBeVisible();
  await page.getByTestId(`admin-tab-${tab}`).click();
}

// User lifecycle: each step needs the user created by the first one, and the delete must stay last.
test.describe('Admin management', () => {
  test.describe.configure({ mode: 'serial' });

  const ts = Date.now();
  const NAME = `Managed ${ts}`;
  const EMAIL = `managed_${ts}@example.com`;

  test('set up a user to manage', async () => {
    const ctx = await pwRequest.newContext({ baseURL: API_URL, extraHTTPHeaders: { 'X-Forwarded-For': '10.251.0.9' } });
    const res = await registerApi(ctx, { name: NAME, email: EMAIL, password: 'password123' });
    expect(res.status()).toBe(201);
    await ctx.dispose();
  });

  test('[UX-O1] Make and Remove super admin ask first, then flip the super admin flag', async ({ page }) => {
    await openAdmin(page, 'users');
    const flag = page.getByTestId(`user-superadmin-${NAME}`);
    await expect(flag).toHaveAttribute('data-superadmin', 'false');

    await page.getByTestId(`user-promote-${NAME}`).click();
    const dialog = page.getByRole('alertdialog');
    await expect(dialog).toContainText(`Make ${NAME} (${EMAIL}) a super admin? They get full access to this dashboard and every workspace.`);
    await dialog.getByTestId('confirm-cancel-btn').click();
    await expect(flag).toHaveAttribute('data-superadmin', 'false');
    await page.getByTestId(`user-promote-${NAME}`).click();
    await dialog.getByTestId('confirm-btn').click();
    await expectToast(page, 'success', 'super admin');
    await expect(flag).toHaveAttribute('data-superadmin', 'true');

    await page.getByTestId(`user-revoke-${NAME}`).click();
    await dialog.getByTestId('confirm-btn').click();
    await expect(flag).toHaveAttribute('data-superadmin', 'false');
  });

  test('Suspend locks the account out at once; Reactivate lets it back in', async ({ page }) => {
    const userApi = await apiAs(EMAIL);
    expect((await userApi.get('/api/auth/me')).status()).toBe(200);

    await openAdmin(page, 'users');
    await page.getByTestId(`user-suspend-${NAME}`).click();
    await page.getByTestId('confirm-btn').click(); // Suspend asks first (UX-066); Reactivate below does not
    await expect(page.getByTestId(`user-status-${NAME}`)).toHaveText('Suspended');
    expect((await userApi.get('/api/auth/me')).status()).toBe(401);
    expect((await userApi.post('/api/auth/login', { data: { email: EMAIL, password: 'password123' } })).status()).toBe(403);

    await page.getByTestId(`user-suspend-${NAME}`).click();
    await expect(page.getByTestId(`user-status-${NAME}`)).toHaveText('Active');
    expect((await userApi.post('/api/auth/login', { data: { email: EMAIL, password: 'password123' } })).status()).toBe(200);
    await userApi.dispose();
  });

  test('the admin cannot revoke or suspend their own account', async ({ page }) => {
    await openAdmin(page, 'users');
    // The list is paginated (50), so on a database shared with the whole suite the admin may not be on page 1.
    await page.getByTestId('admin-user-search').fill('admin');
    await page.getByTestId('admin-user-search-btn').click();
    // The seeded admin's row, found by its email rather than its (non-unique) name.
    const me = page.locator('tr[data-testid^="user-row-"]').filter({ has: page.getByRole('cell', { name: 'admin', exact: true }) });
    // QA-30: Remove super admin is not offered on the own row (the server would refuse it anyway).
    await expect(me).toBeVisible();
    await expect(me.getByRole('button', { name: /Remove super admin/ })).toHaveCount(0);
    // UX-067: Suspend and Delete are not offered on the own row either (the server refuses them anyway).
    await expect(me.getByRole('button', { name: /^Suspend / })).toHaveCount(0);
    await expect(me.getByRole('button', { name: /^Delete / })).toHaveCount(0);
    // [UX-O7] the super admin state is readable, not an icon only
    await expect(me.locator('[data-superadmin]')).toContainText('Super admin');
    await expect(me.locator('[data-superadmin]')).toHaveAttribute('data-superadmin', 'true');
  });

  test('Delete removes the user and their personal workspace', async ({ page }) => {
    await openAdmin(page, 'users');
    await expect(page.getByTestId(`user-row-${NAME}`)).toBeVisible();
    await page.getByTestId(`user-delete-${NAME}`).click();
    await page.getByTestId('confirm-btn').click();
    await expectToast(page, 'success', 'User deleted');
    await expect(page.getByTestId(`user-row-${NAME}`)).toHaveCount(0);

    const ctx = await pwRequest.newContext({ baseURL: API_URL, extraHTTPHeaders: { 'X-Forwarded-For': '10.251.0.10' } });
    expect((await ctx.post('/api/auth/login', { data: { email: EMAIL, password: 'password123' } })).status()).toBe(401);
    await ctx.dispose();
  });
});

test('deleting a user with content asks what to do with each workspace', async ({ page }) => {
  const tag = `del${Date.now()}`;
  const name = `Owner ${tag}`;
  const email = `${tag}@example.com`;
  const ctx = await pwRequest.newContext({ baseURL: API_URL, extraHTTPHeaders: { 'X-Forwarded-For': '10.251.0.11' } });
  expect((await registerApi(ctx, { name, email, password: 'password123' })).status()).toBe(201);
  const ids: Record<string, string> = {};
  for (const ws of [`Keep ${tag}`, `Drop ${tag}`]) {
    const created = await (await ctx.post('/api/workspaces', { data: { name: ws } })).json();
    ids[ws] = created._id;
    expect((await ctx.post(`/api/workspaces/${created._id}/collections`, { data: { name: 'Content' } })).status()).toBe(201);
  }
  await ctx.dispose();

  await openAdmin(page, 'users');
  await page.getByTestId('admin-user-search').fill(email);
  await page.getByTestId('admin-user-search-btn').click();
  await page.getByTestId(`user-delete-${name}`).click();

  const keep = page.getByTestId(`delete-user-transfer-Keep ${tag}`);
  await expect(keep).not.toBeChecked();
  await expect(page.getByTestId(`delete-user-transfer-Drop ${tag}`)).not.toBeChecked();
  await keep.check();
  await expect(page.getByTestId('delete-user-summary')).toContainText(`Drop ${tag}`);
  await expect(page.getByTestId('delete-user-summary')).not.toContainText(`Keep ${tag}`);
  await page.getByTestId('confirm-btn').click();
  await expectToast(page, 'success', 'User deleted');

  const admin = await apiAsAdmin();
  expect((await admin.get(`/api/workspaces/${ids[`Keep ${tag}`]}`)).status()).toBe(200);
  expect((await admin.get(`/api/workspaces/${ids[`Drop ${tag}`]}`)).status()).toBe(404);
});

test('[USER-DEL-WS-STALE] deleting a user drops their public workspace from open workspace lists without a reload', async ({ page, context }) => {
  const tag = `stale${Date.now()}`;
  const name = `Owner ${tag}`;
  const email = `${tag}@example.com`;
  const ctx = await pwRequest.newContext({ baseURL: API_URL, extraHTTPHeaders: { 'X-Forwarded-For': '10.251.0.12' } });
  expect((await registerApi(ctx, { name, email, password: 'password123' })).status()).toBe(201);
  const wsId = (await (await ctx.post('/api/workspaces', { data: { name: `Pub ${tag}`, isPublic: true } })).json())._id;
  await ctx.dispose();

  // A second admin tab, parked in the app with the workspace list loaded.
  await loginAdminUi(page);
  // The desktop shell has one window and cannot open a second page; the same-tab checks still run there.
  const other = process.env.REQSPACE_TARGET === 'electron' ? null : await context.newPage();
  if (other) {
    await other.goto('/');
    await expect(other.getByTestId('workspace-select')).toBeVisible();
    await other.getByTestId('workspace-select').click();
    await expect(other.getByTestId(`workspace-option-${wsId}`)).toBeVisible();
    await other.keyboard.press('Escape');
  }

  await page.getByTestId('admin-dashboard-link').click();
  await page.getByTestId('admin-tab-users').click();
  await page.getByTestId('admin-user-search').fill(email);
  await page.getByTestId('admin-user-search-btn').click();
  await page.getByTestId(`user-delete-${name}`).click();
  await page.getByTestId('confirm-btn').click();
  await expectToast(page, 'success', 'User deleted');

  // Same tab: back in the app the picker no longer offers it.
  await page.getByTestId('admin-close').click();
  await page.getByTestId('workspace-select').click();
  await expect(page.getByTestId('workspace-search')).toBeVisible();
  await expect(page.getByTestId(`workspace-option-${wsId}`)).toHaveCount(0);

  // Other tab: no reload.
  if (other) {
    await other.getByTestId('workspace-select').click();
    await expect(other.getByTestId('workspace-search')).toBeVisible();
    await expect(other.getByTestId(`workspace-option-${wsId}`)).toHaveCount(0);
  }
});

test('[Q7.7] concurrent /api/admin/users reads never answer 5xx (SQLITE_BUSY)', async () => {
  const admin = await apiAsAdmin();
  const rs = await Promise.all(Array.from({ length: 40 }, () => admin.get('/api/admin/users')));
  for (const r of rs) expect(r.status()).toBe(200);
});

test('admin screen has a Close button that returns to the app', async ({ page }) => {
  await loginAdminUi(page);
  await page.goto('/admin');
  await page.getByTestId('admin-close').click();
  await expect(page).toHaveURL(/\/$/);
});

test('Add User fields are reachable by their visible labels', async ({ page }) => {
  await loginAdminUi(page);
  await page.getByTestId('admin-dashboard-link').click();
  await page.getByTestId('admin-add-user-btn').click();
  await expect(page.getByLabel('Name', { exact: true })).toBeVisible();
  await expect(page.getByLabel('Email', { exact: true })).toBeVisible();
  await expect(page.getByLabel('Temporary password')).toBeVisible();
});

// UI-2: an error raised by a request that finishes after its modal has already closed must still
// surface (every modal held its error in local state, gone once the component unmounts). This drives
// the race: submit, close the modal before the delayed, failing response arrives, assert the toast.
test('a failed save after its modal is closed still shows a toast', async ({ page }) => {
  await loginAdminUi(page);
  await page.goto('/admin');
  await expect(page.getByTestId('admin-dashboard-title')).toBeVisible();

  // Delay and fail the create-user call so we have a window to close the modal before it settles.
  await page.route('**/api/admin/users', async (route) => {
    await new Promise((r) => setTimeout(r, 1000));
    await route.fulfill({
      status: 400,
      contentType: 'application/json',
      body: JSON.stringify({ message: 'Email already in use' }),
    });
  });

  await page.getByTestId('admin-add-user-btn').click();
  await expect(page.getByTestId('add-user-modal')).toBeVisible();

  await page.getByTestId('add-user-name').fill('Race Condition User');
  await page.getByTestId('add-user-email').fill(`race-${Date.now()}@example.com`);
  await page.getByTestId('add-user-password').fill('whatever-password');
  await page.getByTestId('add-user-submit-btn').click();

  // Close the modal immediately, well before the mocked 1s response lands.
  await page.getByTestId('add-user-close-btn').click();
  await expect(page.getByTestId('add-user-modal')).not.toBeVisible();

  // The modal (and its local error state) is gone, but the toast store is independent of it.
  await expect(page.getByTestId('toast-error')).toBeVisible({ timeout: 3000 });
  await expect(page.getByTestId('toast-error')).toContainText('Email already in use');
});

test('[Q1.1] admin users list: search combined with cursor paging only returns matching users', async () => {
  const admin = await apiAsAdmin();
  const tag = `q11x${Date.now()}`;
  const created: string[] = [];
  for (let i = 0; i < 3; i++) {
    const email = `${tag}_${i}@example.com`;
    const r = await admin.post('/api/admin/users', { data: { name: `Q11 ${i}`, email, password: 'password123' } });
    expect(r.status(), 'create user').toBe(201);
    created.push(email);
  }
  const seen: string[] = [];
  let cursor = '';
  for (let page = 0; page < 10; page++) {
    const r = await admin.get(`/api/admin/users?search=${tag}&limit=1${cursor ? `&cursor=${cursor}` : ''}`);
    expect(r.status()).toBe(200);
    const body = await r.json();
    for (const u of body.users) seen.push(u.email);
    if (!body.nextCursor) break;
    cursor = body.nextCursor;
  }
  expect(seen.sort()).toEqual([...created].sort());
});

// Bug: GET /api/admin/users?search= escapes `_` and `%` with a backslash but sends no ESCAPE clause,
// and SQLite has no default escape character, so searching for an email containing `_` found nothing.
test('admin user search finds an email that contains an underscore', async () => {
  const admin = await apiAsAdmin();
  const tag = `us_${Date.now()}`;
  const email = `${tag}@example.com`;
  const created = await admin.post('/api/admin/users', { data: { name: 'Search Me', email, password: 'password123' } });
  expect(created.ok()).toBeTruthy();

  const res = await admin.get(`/api/admin/users?search=${encodeURIComponent(tag)}`);
  const { users } = await res.json();
  expect(users.map((u: any) => u.email)).toContain(email);

  // A literal wildcard must not widen the match: `%` alone matches no email here.
  const wild = await (await admin.get(`/api/admin/users?search=${encodeURIComponent('%' + tag)}`)).json();
  expect(wild.users).toHaveLength(0);
});

let seq2 = 0;
const uniq = (p: string) => `${p}_${Date.now()}_${seq2++}_${Math.floor(Math.random() * 1e5)}`;
const ip2 = () => `10.${150 + (seq2 % 50)}.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250) + 1}`;
async function anon(): Promise<APIRequestContext> {
  return pwRequest.newContext({ baseURL: API_URL, extraHTTPHeaders: { 'X-Forwarded-For': ip2() } });
}
async function newUser(prefix: string) {
  const email = `${uniq(prefix)}@example.com`;
  const ctx = await anon();
  const res = await registerApi(ctx, { name: 'QA User', email, password: 'password123' });
  expect(res.status(), 'register').toBe(201);
  const body = await res.json();
  return { ctx, email, id: (body.user?.id ?? body.user?._id) as string };
}

test.describe('Admin users (API, never leaks secrets)', () => {
  test.use({ allowFpErrors: [/probe d+/] });

  test('[Q1.5] GET /api/admin/users never exposes passwordHash', async () => {
    const admin = await apiAsAdmin();
    const text = await (await admin.get('/api/admin/users')).text();
    expect(text).not.toContain('passwordHash');
    expect(text).not.toMatch(/\$2[aby]\$/);
  });
});

test.describe('Admin users (API, concurrent revoke)', () => {
  test.use({ allowFpErrors: [/q74 dedupe probe/] });

  test('[Q2.5] two admins revoking each other concurrently leave at least one super admin', async () => {
    const admin = await apiAsAdmin();
    const a = await newUser('q25a');
    const b = await newUser('q25b');
    expect((await admin.post(`/api/admin/users/${a.id}/promote`, { data: {} })).ok()).toBeTruthy();
    expect((await admin.post(`/api/admin/users/${b.id}/promote`, { data: {} })).ok()).toBeTruthy();
    const [r1, r2] = await Promise.all([
      a.ctx.post(`/api/admin/users/${b.id}/revoke`, { data: {} }),
      b.ctx.post(`/api/admin/users/${a.id}/revoke`, { data: {} }),
    ]);
    expect([r1.status(), r2.status()].every((s) => s < 500)).toBe(true);
    // The list is cursor-paginated; the seeded admin is found by search so the check does not depend on page 1.
    const users = await (await admin.get('/api/admin/users?search=admin&limit=200')).json();
    const list: any[] = Array.isArray(users) ? users : users.users ?? users.items;
    expect(list.filter((u) => u.isSuperAdmin).length).toBeGreaterThanOrEqual(1);
    for (const id of [a.id, b.id]) await admin.post(`/api/admin/users/${id}/revoke`, { data: {} });
  });
});

// these tests provoke 4xx/handled failures on purpose; the app records them in fperrors
test.describe('Admin add-user modal', () => {
  test.use({ allowFpErrors: [/server-auth|status code 40[013]/] });
  test.describe.configure({ mode: 'serial' });

  const ts = Date.now();

  test('an admin can create a user who can then log in', async ({ page, browser }) => {
    const newEmail = `created_${ts}@example.com`;

    await page.goto('/login');
    await openEmailForm(page);
    await page.getByTestId('login-email').fill('admin');
    await page.getByTestId('login-password').fill('admin123456');
    await page.getByTestId('login-submit').click();
    await expect(page).toHaveURL(/.*\/$/);

    await page.getByTestId('admin-dashboard-link').click();
    await expect(page.getByTestId('admin-dashboard-title')).toBeVisible();

    await page.getByTestId("admin-add-user-btn").click();
    const modal = page.getByTestId('add-user-modal');
    await expect(modal).toBeVisible();
    await page.getByTestId('add-user-name').fill('Created User');
    await page.getByTestId('add-user-email').fill(newEmail);
    await page.getByTestId('add-user-password').fill('created-password-1');
    await page.getByTestId('add-user-submit-btn').click();
    await expect(modal).toBeHidden();

    await expect(page.locator('tr[data-testid^="user-row-"]').filter({ hasText: newEmail })).toBeVisible();

    // Still there after a reload, i.e. actually created rather than appended
    // to the table in memory.
    await page.reload();
    await expect(page.getByTestId('admin-dashboard-title')).toBeVisible();
    await expect(page.locator('tr[data-testid^="user-row-"]').filter({ hasText: newEmail })).toBeVisible();

    // The strongest proof the user exists: they can sign in.
    const ctx = await browser.newContext();
    const fresh = await ctx.newPage();
    await fresh.goto('/login');
    await openEmailForm(fresh);
    await fresh.getByTestId('login-email').fill(newEmail);
    await fresh.getByTestId('login-password').fill('created-password-1');
    await fresh.getByTestId('login-submit').click();
    // Admin-created accounts are forced to change their password on first use.
    const forced = fresh.getByTestId('new-password-input');
    if (await forced.isVisible({ timeout: 8000 }).catch(() => false)) {
      await forced.fill('changed-password-1');
      await fresh.getByTestId('confirm-password-input').fill('changed-password-1');
      await fresh.getByTestId('change-password-submit').click();
      await expect(forced).toBeHidden();
    }
    await expect(fresh.getByTestId('workspace-select')).toBeVisible();
    await ctx.close();
  });

  test('a duplicate email is rejected with a message, not silently', async ({ page }) => {
    await page.goto('/login');
    await openEmailForm(page);
    await page.getByTestId('login-email').fill('admin');
    await page.getByTestId('login-password').fill('admin123456');
    await page.getByTestId('login-submit').click();
    await page.getByTestId('admin-dashboard-link').click();
    await expect(page.getByTestId('admin-dashboard-title')).toBeVisible();

    await page.getByTestId("admin-add-user-btn").click();
    await page.getByTestId('add-user-name').fill('Duplicate');
    await page.getByTestId('add-user-email').fill(`created_${ts}@example.com`);
    await page.getByTestId('add-user-password').fill('another-password-1');
    await page.getByTestId('add-user-submit-btn').click();

    // The modal stays open and says why.
    await expect(page.getByTestId('add-user-modal')).toBeVisible();
    await expect(page.getByTestId('add-user-modal').getByRole('alert')).toBeVisible();
  });
});

test.describe("admin-errors", () => {
async function openAdminTab(page: import('@playwright/test').Page, tab: string) {
  await loginAdminUi(page);
  await page.getByTestId('admin-dashboard-link').click();
  await expect(page.getByTestId('admin-dashboard-title')).toBeVisible();
  await page.getByTestId(`admin-tab-${tab}`).click();
}

/** The fperrors review screen: list, details, "Fixed". */
test.describe('errors panel', () => {
  // This test reports a client fault on purpose to review it on screen.
  test.use({ allowFpErrors: [/admin-errors-panel-probe/] });

  test('lists a recorded fault, shows its details, and Fixed removes it', async ({ page, request }) => {
    const marker = `admin-errors-panel-probe-${Date.now()}`;
    const res = await request.post(`${API_URL}/api/errors`, {
      data: { kind: 'window.error', message: marker, stack: `Error: ${marker}\n    at probe (probe.js:1:1)` },
    });
    expect(res.status()).toBe(204);

    await openAdminTab(page, 'errors');
    await page.getByTestId('errors-search').fill(marker);
    await page.getByTestId('errors-search-btn').click();
    const row = page.getByTestId('error-row').filter({ hasText: marker });
    await expect(row).toHaveCount(1);
    await row.getByTestId('error-details-btn').click();
    await expect(page.getByTestId('error-occurrence').first()).toContainText('probe.js:1:1');

    // [UX-O10] the button and the question say what really happens
    await expect(row.getByTestId('error-fixed-btn')).toHaveText('Remove');
    await row.getByTestId('error-fixed-btn').click();
    await expect(page.getByText('It comes back if it happens again.')).toBeVisible();
    await page.getByTestId('confirm-btn').click();
    await expectToast(page, 'success', 'Error removed');
    await expect(page.getByTestId('error-row').filter({ hasText: marker })).toHaveCount(0);
  });
});

/** Q7.2 (finding 183): the Admin Errors dashboard needs date-range filtering and column sorting. */
test.describe('Q7.2 errors dashboard', () => {
  test.use({ allowFpErrors: [/q72-probe/] });

  test('[Q7.2] errors can be sorted by count and bounded by a date range in the UI', async ({ page, request }) => {
    const marker = `q72-probe-${Date.now()}`;
    const few = `${marker}-few`;
    const many = `${marker}-many`;
    const post = (message: string) =>
      request.post(`${API_URL}/api/errors`, { headers: { 'X-Forwarded-For': '10.252.7.2' }, data: { kind: 'window.error', message } });
    expect((await post(few)).status()).toBe(204);
    for (let i = 0; i < 3; i++) expect((await post(many)).status()).toBe(204);

    await openAdminTab(page, 'errors');
    await page.getByTestId('errors-search').fill(marker);
    await page.getByTestId('errors-search-btn').click();
    const rows = page.getByTestId('error-row');
    await expect(rows).toHaveCount(2);

    // Sort by count (descending): the 3x group comes first.
    await page.getByTestId('errors-sort').selectOption('count');
    await expect(rows.first()).toContainText(many);

    // A date range entirely in the future hides everything; an open range containing today shows both.
    const day = (offset: number) => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);
    await page.getByTestId('errors-from').fill(day(2));
    await expect(rows).toHaveCount(0);
    await page.getByTestId('errors-from').fill(day(-1));
    await page.getByTestId('errors-to').fill(day(1));
    await expect(rows).toHaveCount(2);
  });
});

/**
 * ERR1: console.error / console.warn in the browser and 401/403 responses (client and server) were
 * never stored in fperrors, so failures like "401 after sign-in" left no trace to investigate.
 */
test.describe('error capture', () => {
test.use({ allowFpErrors: [/err1-console-probe|responded 40[13]|status code 40[13]/] });

async function errorsSince(since: Date, q: string) {
  const admin = await apiAsAdmin();
  const res = await admin.get(`/api/admin/errors?since=${encodeURIComponent(since.toISOString())}&q=${encodeURIComponent(q)}&limit=50`);
  return (await res.json()) as any;
}

test('a console.error / console.warn in the page is stored as a client "console" fault', async ({ page }) => {
  const since = new Date(Date.now() - 1000);
  await page.goto('/login');
  await page.evaluate(() => { console.error('err1-console-probe error'); console.warn('err1-console-probe warn'); });
  await expect(async () => {
    const data = await errorsSince(since, 'err1-console-probe');
    const msgs = JSON.stringify(data);
    expect(msgs).toContain('console.error: err1-console-probe error');
    expect(msgs).toContain('console.warn: err1-console-probe warn');
  }).toPass();
});

test('a 401 on a normal API call is stored on both the server and the client', async ({ page }) => {
  const since = new Date(Date.now() - 1000);
  await page.goto('/login');
  await page.evaluate(async () => { await fetch('/api/workspaces'); }); // anonymous -> 401
  await expect(async () => {
    const data = JSON.stringify(await errorsSince(since, '/api/workspaces'));
    expect(data).toContain('server-auth');
  }).toPass();
});
});

/**
 * FPERR-AUDIT: "Fixed" on an error group (DELETE /api/admin/errors/:fingerprint) wrote the
 * 64-char fingerprint into audit_logs.targetId, which is VARCHAR(36). Postgres and MySQL
 * reject the row, so the audit log failed and the fault was recorded. SQLite does not enforce
 * lengths, so this only shows up on the server-DB backends.
 */
test('resolving an error group with a 64-char fingerprint succeeds and writes its audit row', async () => {
  const admin = await apiAsAdmin();
  const fingerprint = 'a'.repeat(64);
  const res = await admin.delete(`/api/admin/errors/${fingerprint}`);
  expect(res.status(), await res.text()).toBe(200);
});

let seq2 = 0;
const uniq = (p: string) => `${p}_${Date.now()}_${seq2++}_${Math.floor(Math.random() * 1e5)}`;
const ip2 = () => `10.${150 + (seq2 % 50)}.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250) + 1}`;
async function anon(): Promise<APIRequestContext> {
  return pwRequest.newContext({ baseURL: API_URL, extraHTTPHeaders: { 'X-Forwarded-For': ip2() } });
}

test.describe('Admin errors (API, rate limit)', () => {
  test.use({ allowFpErrors: [/probe \d+/] });

  test('[Q7.5] POST /api/errors is rate limited when unauthenticated @ratelimit', async () => {
    test.skip(process.env.DISABLE_RATE_LIMIT === 'true', 'needs the limiters on: DISABLE_RATE_LIMIT=false npx playwright test -g @ratelimit');
    const ctx = await anon();
    let limited = false;
    for (let i = 0; i < 60 && !limited; i++) {
      const res = await ctx.post('/api/errors', { data: { kind: 'window.error', message: `probe ${i}`, route: '/qa' } });
      if (res.status() === 429) limited = true;
    }
    expect(limited).toBe(true);
  });
});

test.describe('Admin errors (API, sort and dedupe)', () => {
  test.use({ allowFpErrors: [/q74 dedupe probe/] });

  test('[Q7.2] the errors list can be sorted and bounded by date', async () => {
    const admin = await apiAsAdmin();
    for (const q of ['sort=count&dir=desc', 'sort=firstSeen&dir=asc', `since=${encodeURIComponent(new Date(Date.now() - 3600_000).toISOString())}`, `until=${encodeURIComponent(new Date().toISOString())}`]) {
      const res = await admin.get(`/api/admin/errors?${q}`);
      expect(res.status(), q).toBe(200);
    }
  });

  test.describe('Q7.4 dedupe', () => {
    test('[Q7.4] the same client error reported repeatedly is one group with a total count', async () => {
      const ctx = await anon();
      const msg = `q74 dedupe probe ${uniq('m')}`;
      const since = new Date(Date.now() - 1000).toISOString();
      for (let i = 0; i < 5; i++) {
        await ctx.post('/api/errors', { data: { kind: 'window.error', message: msg, route: '/qa-q74' } });
      }
      await new Promise((r) => setTimeout(r, 1000));
      const admin = await apiAsAdmin();
      const body = await (await admin.get(`/api/admin/errors?since=${encodeURIComponent(since)}`)).json();
      const groups: any[] = Array.isArray(body) ? body : body.groups ?? body.errors ?? body.items;
      const mine = groups.filter((g) => String(g.message).includes(msg));
      expect(mine).toHaveLength(1);
      expect(mine[0].count).toBe(5);
    });
  });
});
});

test.describe('Admin load failures', () => {
  test.use({ allowFpErrors: [/admin\/users|status code 500/] });

  test('[UX-O3] a failed load says so and offers a retry, not an empty list', async ({ page }) => {
    await loginAdminUi(page);
    await page.route('**/api/admin/users**', (r) => r.fulfill({ status: 500, json: { message: 'boom' } }));
    await page.goto('/admin');
    await expect(page.getByTestId('admin-load-error')).toContainText('Could not load users.');
    await page.unroute('**/api/admin/users**');
    await page.getByTestId('admin-load-retry').click();
    await expect(page.locator('[data-testid^="user-row-"]').first()).toBeVisible();
    await expect(page.getByTestId('admin-load-error')).toHaveCount(0);
  });
});

test('[UX-O6] searching keeps the search box; only the list waits', async ({ page }) => {
  await loginAdminUi(page);
  await page.goto('/admin');
  const search = page.getByTestId('admin-user-search');
  await expect(page.locator('[data-testid^="user-row-"]').first()).toBeVisible();
  let release!: () => void;
  const held = new Promise<void>((r) => { release = r; });
  await page.route('**/api/admin/users?**', async (route) => { await held; await route.continue(); });
  await search.fill('admin');
  await search.press('Enter');
  await expect(page.getByTestId('admin-users-list')).toHaveAttribute('aria-busy', 'true');
  await expect(search).toBeFocused();
  release();
  await expect(page.getByTestId('admin-users-list')).toHaveAttribute('aria-busy', 'false');
});

test.describe('[PASSWORD-RESET] an admin resets a password', () => {
  // The person's open tab is signed out (401) by the reset, and the old password is tried once.
  test.use({ allowFpErrors: [/server-auth|status code 40[13]|responded 40[13]/] });

  test('the whole flow: ask, show once, sign in with the temporary password, choose an own one; unsaved tabs stay', async ({ page, browser }) => {
    const name = `Reset Me ${Date.now()}`;
    const ctx = await browser.newContext();
    const person = await ctx.newPage();
    const email = await registerUser(person, 'pwreset', name);
    await person.getByTestId('new-tab-btn').click();
    await person.getByTestId('request-url-input').fill('http://unsaved.example/keep-me');

    await openAdmin(page, 'users');
    await page.getByTestId('admin-user-search').fill(email);
    await page.getByTestId('admin-user-search-btn').click();
    const dialog = page.getByTestId('reset-password-dialog');
    await page.getByTestId(`user-reset-password-${name}`).click();
    await expect(dialog).toContainText(`Reset the password of ${name} (${email})?`);
    await expect(page.getByTestId('reset-password-cancel')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);

    await page.getByTestId(`user-reset-password-${name}`).click();
    await page.getByTestId('reset-password-confirm').click();
    const field = page.getByTestId('temp-password');
    await expect(field).toHaveValue(/^\w{4}-\w{4}-\w{4}-\w{4}$/);
    const temp = await field.inputValue();
    // Closing before copying only warns; copying the selected text by hand counts.
    await page.getByTestId('temp-password-done').click();
    await expect(page.getByTestId('temp-password-warning')).toBeVisible();
    await expect(page.getByTestId('temp-password-done')).toHaveText('Close without copying');
    await field.focus();
    await page.keyboard.press('ControlOrMeta+c');
    await expect(page.getByTestId('temp-password-done')).toHaveText('Done');
    await page.getByTestId('temp-password-done').click();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByTestId(`user-temp-${name}`)).toContainText('Temporary password until');

    await person.reload();
    await expect(person).toHaveURL(/\/login/);
    await openEmailForm(person);
    await person.getByTestId('login-email').fill(email);
    await person.getByTestId('login-password').fill('password123');
    await person.getByTestId('login-submit').click();
    await expect(person.getByTestId('login-error')).toHaveText('The email or password is wrong.');
    await person.getByTestId('login-password').fill(temp);
    await person.getByTestId('login-submit').click();
    await expect(person.getByRole('heading', { name: 'Choose your own password' })).toBeVisible();
    await person.getByTestId('new-password-input').fill('my-own-password-1');
    await person.getByTestId('confirm-password-input').fill('my-own-password-1');
    await person.getByTestId('change-password-submit').click();
    await expect(person.getByTestId('new-password-input')).toHaveCount(0);
    await expect(person.getByTestId('request-url-input')).toHaveValue('http://unsaved.example/keep-me');
    await ctx.close();
  });

  test('no button on the own row, a reason for an SSO account, it fits a phone and a 1280px window', async ({ page }) => {
    const sso = `Sso Person ${Date.now()}`;
    await loginAdminUi(page);
    const signedIn = await (await page.request.get('/api/auth/me')).json();
    const me = { _id: signedIn.id ?? signedIn._id, name: signedIn.name, email: signedIn.email, isSuperAdmin: true, status: 'active', passwordReset: 'ok' };
    const other = { _id: 'sso-row', name: sso, email: 'sso@example.com', isSuperAdmin: false, status: 'active', passwordReset: 'sso' };
    const plain = { ...other, _id: 'plain-row', name: `${sso} 2`, passwordReset: 'ok' };
    const off = { ...other, _id: 'off-row', name: `${sso} 3`, isSuperAdmin: true, passwordReset: 'admin_login_off', mustChangePassword: true, tempPasswordExpiresAt: new Date(Date.now() + 86_400_000).toISOString() };
    await page.route('**/api/admin/users?**', (route) => route.fulfill({ json: { users: [me, other, plain, off], nextCursor: null } }));
    await page.setViewportSize({ width: 375, height: 700 });
    await page.goto('/admin');
    await expect(page.getByTestId(`user-no-reset-${sso}`)).toHaveText('Signs in with SSO, no password');
    await expect(page.getByTestId(`user-reset-password-${sso}`)).toHaveCount(0);
    await expect(page.getByTestId(`user-row-${me.name}`).locator('[data-testid^="user-reset-password-"]')).toHaveCount(0);
    await page.getByTestId(`user-reset-password-${sso} 2`).click();
    const box = (await page.getByTestId('reset-password-dialog').boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(375);
    await page.getByTestId('reset-password-cancel').click();

    // With the sidebar open, every row's last action is on screen without scrolling the table sideways.
    await page.setViewportSize({ width: 1280, height: 800 });
    const table = page.getByTestId('admin-users-list').locator('table');
    await expect(table).toBeVisible();
    const area = (await table.locator('..').boundingBox())!;
    for (const name of [sso, `${sso} 2`, `${sso} 3`]) {
      const last = (await page.getByTestId(`user-delete-${name}`).boundingBox())!;
      expect(last.x + last.width, name).toBeLessThanOrEqual(area.x + area.width);
    }
  });
});
