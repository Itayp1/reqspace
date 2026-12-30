import { test, expect, API_URL, registerApi } from '../fixtures';
import { selectWorkspace, activeWorkspaceId, expectWorkspaceListed, registerUser, openNodeMenu, openNewWorkspace, apiAsAdmin, openEmailForm } from '../helpers';
import { request as pwRequest, type APIRequestContext, type Page } from '@playwright/test';
import http from 'node:http';
import { seedRequest } from '../requests/seed';
import { fileVar } from '../scene';
test.describe("History Logging", () => {
  test.describe.configure({ mode: "serial" });
  const timestamp = Date.now();
  const testEmail = `history_${timestamp}@example.com`;
  const testPassword = "password123";
  let workspaceId = "";

  test.beforeAll(async ({ request }) => {
    // Fast API-based account creation (admin API), ahead of every test's UI login below.
    await registerApi(request, { name: "History User", email: testEmail, password: testPassword });
  });

  test.beforeEach(async ({ page }) => {
    // Each test gets a fresh browser context — there's no session left over
    // from the previous test, so every test has to log in for itself.
    await page.goto("/login");
    await openEmailForm(page);
    await page.getByTestId("login-email").fill(testEmail);
    await page.getByTestId("login-password").fill(testPassword);
    await page.getByTestId("login-submit").click();
    await expect(page).toHaveURL(/.*\/$/);
  });

  test("Request history is logged and replayable", async ({ page }) => {
    // Create Workspace (custom in-app modal, not a native dialog)
    const wsName = `Hist WS ${timestamp}`;
    await openNewWorkspace(page);
    await page.getByTestId("prompt-input").fill(wsName);
    await page.getByTestId("prompt-submit").click();
    await expectWorkspaceListed(page, wsName);
    workspaceId = await activeWorkspaceId(page);

    // Create a request and send
    await page.getByTestId("new-tab-btn").click();
    await page.getByTestId("request-url-input").fill("https://httpbin.org/get");
    await page.getByTestId("request-send-btn").click();
    // Real HTTP/2 responses (as httpbin.org serves) have no reason phrase.
    await expect(page.getByTestId("response-status")).toContainText("200", { timeout: 15000 });

    // Change URL and send again to verify state
    await page.getByTestId("request-url-input").fill("https://httpbin.org/status/201");
    await page.getByTestId("request-send-btn").click();
    await expect(page.getByTestId("response-status")).toContainText("201", { timeout: 15000 });

    // Open History sidebar
    await page.getByTestId("tab-history").click();

    // Verify first request is in history
    const historyItems = page.locator('[data-testid="history-item"]');
    await expect(historyItems.first()).toBeVisible();
    await expect(
      page.locator('[data-testid="history-item"][title*="httpbin.org/get"], [data-testid="history-item"]:has([title*="httpbin.org/get"])'),
    ).toBeVisible();

    // Click the history item to restore it
    await page.click(
      '[data-testid="history-item"][title*="httpbin.org/get"], [data-testid="history-item"]:has([title*="httpbin.org/get"])',
    );

    // Verify the URL input now has the restored URL
    await expect(page.getByTestId("request-url-input")).toHaveValue(
      "https://httpbin.org/get",
    );
  });

  test("Search history", async ({ page }) => {
    await selectWorkspace(page, workspaceId);
    await page.getByTestId("new-tab-btn").click();

    // Send a couple of requests
    await page.getByTestId("request-url-input").fill("https://httpbin.org/get?q=search1");
    await page.getByTestId("request-send-btn").click();
    await expect(page.getByTestId("response-status")).toContainText("200", { timeout: 15000 });

    await page.getByTestId("request-url-input").fill("https://httpbin.org/get?q=search2");
    await page.getByTestId("request-send-btn").click();
    await expect(page.getByTestId("response-status")).toContainText("200", { timeout: 15000 });

    // Open History sidebar
    await page.getByTestId("tab-history").click();

    // Search for search1
    await page.getByPlaceholder("Search history…").fill("search1");

    // Expect search1 to be visible
    await expect(
      page.locator('[data-testid="history-item"]:has-text("search1")'),
    ).toBeVisible();
    // Expect search2 to not be visible
    await expect(
      page.locator('[data-testid="history-item"]:has-text("search2")'),
    ).not.toBeVisible();
  });

  test("Save to collection from History", async ({ page }) => {
    await selectWorkspace(page, workspaceId);

    // Ensure we have a collection (custom in-app modal, not a native dialog)
    const newBtn = page.getByTestId("new-collection-empty-btn");
    if (await newBtn.isVisible()) {
      await newBtn.click();
    } else {
      await page.getByTestId("new-collection-btn").click();
    }
    await page.getByTestId("prompt-input").fill("History Collection");
    await page.getByTestId("prompt-input").press("Enter");
    await expect(page.getByTestId("node-History Collection")).toBeVisible();

    // Open history
    await page.getByTestId("tab-history").click();

    // Clear search if any
    await page.getByPlaceholder("Search history…").fill("");

    // Hover and click Save on the first item
    const firstItem = page.locator('[data-testid="history-item"]').first();
    await firstItem.hover();
    await firstItem.locator('button[title="Save to collection"]').click();

    await page.getByTestId("save-req-name-input").fill("Saved from History");
    const saveModal = page
      .getByTestId("save-req-name-input")
      .locator("xpath=ancestor::form");
    await saveModal.getByText("History Collection", { exact: true }).click();
    const saveSubmit = page.getByTestId("save-req-submit-btn");
    await expect(saveSubmit).toBeEnabled();
    await saveSubmit.click();

    // Verify it is saved in the collection sidebar. A fresh page load starts
    // every collection collapsed, so it has to be expanded first.
    await expect(page.getByTestId("save-req-name-input")).toBeHidden();
    await page.getByTestId("tab-collections").click();
    await expect(page.getByTestId("node-History Collection")).toBeVisible();
    // Save already opens the target collection. Clicking the row toggles it
    // shut, which hides the request that was just saved.
    await expect(page.getByTestId("node-Saved from History")).toBeVisible();
  });

  test("Quota behavior - large response bodies are truncated, not excluded", async ({ page }) => {
    // The server's history quota (server/src/routes/history.ts) truncates an
    // oversized response body to maxRequestBodyKB (default 10KB) and evicts
    // the OLDEST entries once the user's total exceeds maxTotalPerUserMB —
    // it never excludes the triggering request itself, so the history entry
    // for this URL is still expected to show up.
    await selectWorkspace(page, workspaceId);
    await page.getByTestId("new-tab-btn").click();

    // Send a request that returns > 500KB (e.g. 600000 bytes)
    await page.getByTestId("request-url-input").fill("https://httpbin.org/bytes/600000");
    await page.getByTestId("request-send-btn").click();
    await expect(page.getByTestId("response-status")).toContainText("200", {
      timeout: 15000,
    });

    // Open history
    await page.getByTestId("tab-history").click();

    await expect(
      page.locator('[data-testid="history-item"]:has-text("600000")'),
    ).toBeVisible();
  });
});


/**
 * QA-64/QA-40/QA-99: a history entry stored only the resolved URL, so restoring it (or "Save to
 * Collection" from history) persisted `http://host/...` instead of `{{baseUrl}}/...`.
 * QA-68: the restored tab was named by the URL.
 */
test('history restore keeps {{baseUrl}} and names the tab after the request', async ({ page }) => {
  await registerUser(page, 'hist_raw');
  await page.route('http://qa-host.example.test/**', (route) => route.fulfill({ status: 200, body: 'ok' }));

  const ws = (await (await page.request.get('/api/workspaces')).json()).find((w: any) => w.isPersonal)._id;
  const col = await (await page.request.post(`/api/workspaces/${ws}/collections`, {
    data: { name: 'Raw Col', variables: [{ key: 'baseUrl', value: 'http://qa-host.example.test', enabled: true }] },
  })).json();
  await page.request.post(`/api/collections/${col._id}/requests`, {
    data: { name: 'List Users', method: 'GET', url: '{{baseUrl}}/users' },
  });
  await page.reload();

  await page.getByTestId('node-Raw Col').click();
  await page.getByTestId('node-List Users').click();
  const saved = page.waitForResponse((r) => /\/history$/.test(r.url()) && r.request().method() === 'POST');
  await page.getByTestId('request-send-btn').click();
  await saved;

  await page.getByTestId('tab-history').click();
  await page.getByTestId('history-item').first().click();

  await expect(page.getByTestId('request-url-input')).toHaveValue('{{baseUrl}}/users');
  await expect(page.locator('[data-testid^="tab-"]').filter({ hasText: 'List Users' }).last()).toBeVisible();
  await expect(page.locator('[data-testid^="tab-"]').filter({ hasText: 'qa-host.example.test' })).toHaveCount(0);
});


test('[SEC-L12] history shows a mask for a credential written in the URL, and reopens {{variables}} as typed', async ({ page }) => {
  await registerUser(page, 'hist_mask');
  await page.route('http://mask.example.test/**', (route) => route.fulfill({ status: 200, body: 'ok', headers: { 'access-control-allow-origin': '*' } }));
  await page.getByTestId('create-request-btn').click();
  await page.getByTestId('request-url-input').fill('http://mask.example.test/a?access_token=LITERALSECRET&q=1');
  const saved = page.waitForResponse((r) => /\/history$/.test(r.url()) && r.request().method() === 'POST');
  await page.getByTestId('request-send-btn').click();
  await saved;

  await page.getByTestId('tab-history').click();
  await page.getByTestId('history-item').first().click();
  await expect(page.getByTestId('request-url-input')).toHaveValue('http://mask.example.test/a?access_token=••••••&q=1');
});

// UX-1230-6: the entry reopened with the secret filled in, in plain text, one Save away from a shared collection.
test('[UX-1230-6] a request reopened from History has its {{variables}} back, not the secret', async ({ page }) => {
  await registerUser(page, 'hist_secret');
  let sent: Record<string, string> = {};
  await page.route('http://qa-secret.example.test/**', (route) => { sent = route.request().headers(); return route.fulfill({ status: 200, body: 'ok', headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' } }); });
  const ws = (await (await page.request.get('/api/workspaces')).json()).find((w: any) => w.isPersonal)._id;
  await page.request.put(`/api/workspaces/${ws}/global-environment`, { data: { variables: [{ key: 'token', initialValue: 'S3CRET-VALUE', currentValue: '', isSecret: true, type: 'secret', enabled: true }] } });
  const col = await (await page.request.post(`/api/workspaces/${ws}/collections`, { data: { name: 'SecCol' } })).json();
  expect((await page.request.post(`/api/collections/${col._id}/requests`, { data: {
    name: 'SecReq', method: 'GET', url: 'http://qa-secret.example.test/a', auth: { type: 'bearer', bearer: { token: '{{token}}' } }, headers: [{ key: 'X-Copy', value: '{{token}}', enabled: true }],
  } })).ok()).toBeTruthy();
  await page.reload();
  await page.getByTestId('node-SecCol').click();
  await page.getByTestId('node-SecReq').click();
  await expect(page.getByTestId('request-url-input')).toHaveValue('http://qa-secret.example.test/a');
  const saved = page.waitForResponse((r) => /\/history$/.test(r.url()) && r.request().method() === 'POST');
  await page.getByTestId('request-send-btn').click();
  await saved;
  expect(sent.authorization).toBe('Bearer S3CRET-VALUE');

  await page.getByTestId('tab-history').click();
  await page.getByTestId('history-item').first().click();
  await expect(page.getByTestId('request-breadcrumb')).toHaveCount(0); // a tab of its own, in no collection
  await page.getByTestId('req-tab-authorization').click();
  await expect(page.getByTestId('auth-bearer-token')).toHaveValue('{{token}}');
  await page.getByTestId('req-tab-headers').click();
  await expect(page.getByTestId('kv-key-0')).toHaveValue('X-Copy');
  await expect(page.locator('input[value*="S3CRET-VALUE"]')).toHaveCount(0);
});

test('[FILE-VARS] history keeps {{name}} of a file variable as written, never the file content or its base64', async ({ page }) => {
  await registerUser(page, 'hist_file');
  let sent = '';
  await page.route('http://qa-host.example.test/**', (route) => { sent = route.request().postData() ?? ''; return route.fulfill({ status: 200, body: 'ok' }); });
  const ws = (await (await page.request.get('/api/workspaces')).json()).find((w: any) => w.isPersonal)._id;
  const bytes = Buffer.from('FILE-CONTENT-'.repeat(40));
  await fileVar(page, ws, 'doc', bytes, { name: 'doc.bin' });
  const col = await (await page.request.post(`/api/workspaces/${ws}/collections`, { data: { name: 'File Col' } })).json();
  await page.request.post(`/api/collections/${col._id}/requests`, {
    data: { name: 'Upload', method: 'POST', url: 'http://qa-host.example.test/up', headers: [{ key: 'X-Doc', value: '{{doc}}', enabled: true }], body: { mode: 'raw', raw: '{"file":"{{doc}}"}', rawLanguage: 'json' } },
  });
  await page.reload();
  await page.getByTestId('node-File Col').click();
  await page.getByTestId('node-Upload').click();
  const saved = page.waitForResponse((r) => /\/history$/.test(r.url()) && r.request().method() === 'POST');
  await page.getByTestId('request-send-btn').click();
  const posted = (await saved).request().postData() ?? '';
  await expect(page.getByTestId('response-status')).toContainText('200');

  const b64 = bytes.toString('base64');
  expect(sent).toBe(`{"file":"${b64}"}`); // the server got the file
  // What is stored is the request as written.
  expect(posted).toContain('{{doc}}');
  expect(posted).not.toContain(b64.slice(0, 40));
  const list = await (await page.request.get(`/api/workspaces/${ws}/history`)).json();
  const entry = await (await page.request.get(`/api/history/${(list.items ?? list)[0]._id}`)).text();
  expect(entry).toContain('{{doc}}');
  expect(entry).not.toContain(b64.slice(0, 40));

  // Restoring it gives the name back, and the Console shows the name too.
  await page.getByTestId('tab-history').click();
  await page.getByTestId('history-item').first().click();
  await expect(page.locator('body')).not.toContainText(b64.slice(0, 40));
});

test('history Save/Delete buttons become visible when keyboard focus lands in the row', async ({ page }) => {
  await registerUser(page, 'hist_kbd');
  await page.route('https://hist.example.test/**', (route) => route.fulfill({ status: 200, body: 'ok' }));
  await page.getByTestId('new-tab-btn').click();
  await page.getByTestId('request-url-input').fill('https://hist.example.test/kbd');
  const saved = page.waitForResponse(r => /\/history$/.test(r.url()) && r.request().method() === 'POST');
  await page.getByTestId('request-send-btn').click();
  await saved;
  await page.getByTestId('tab-history').click();
  const del = page.getByTestId('history-item').first().getByTitle('Delete');
  await expect(del).toHaveCSS('opacity', '0');
  await del.focus();
  await expect(del).toHaveCSS('opacity', '1');
});

test.describe('a failed history action says so (UX-A9)', () => {
  test.use({ allowFpErrors: [/status code 500/] });
  test('[UX-A9] deleting an entry that the server refuses shows why', async ({ page }) => {
    await registerUser(page, 'a9hist');
    await page.route('https://hist.example.test/**', (route) => route.fulfill({ status: 200, body: 'ok' }));
    await page.getByTestId('new-tab-btn').click();
    await page.getByTestId('request-url-input').fill('https://hist.example.test/a9');
    const saved = page.waitForResponse(r => /\/history$/.test(r.url()) && r.request().method() === 'POST');
    await page.getByTestId('request-send-btn').click();
    await saved;
    await page.route(/\/api\/history\/[^/?]+$/, (r) => (r.request().method() === 'DELETE' ? r.fulfill({ status: 500, json: { message: 'Database is busy' } }) : r.fallback()));
    await page.getByTestId('tab-history').click();
    await page.getByTestId('history-item').first().getByTitle('Delete').focus();
    await page.keyboard.press('Enter');
    await expect(page.getByText('No requests sent yet')).toBeVisible();
    await page.getByTestId('history-undo').click();
    await expect(page.getByTestId('history-item')).toHaveCount(1);
    await page.getByTestId('history-item').first().getByTitle('Delete').click();
    await page.getByTestId('toast-info').filter({ hasText: 'Deleted' }).getByRole('button', { name: 'Close notification' }).click();
    const toast = page.getByTestId('toast-error');
    await expect(toast).toContainText('Could not delete the history entry');
    await expect(toast).toContainText('Database is busy');
  });
});

test.describe('History recording and storage', () => {
  // these tests provoke 4xx/handled failures on purpose; the app records them in fperrors
  test.use({ allowFpErrors: [/server-auth|status code 40[013]|Error parsing data file/] });

  let seq = 0;
  const uniq = (p: string) => `${p}_${Date.now()}_${seq++}_${Math.floor(Math.random() * 1e5)}`;
  const ip = () => `10.${150 + (seq % 50)}.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250) + 1}`;
  const idOf = (o: any) => (o.id ?? o._id) as string;

  async function anon(): Promise<APIRequestContext> {
    return pwRequest.newContext({ baseURL: API_URL, extraHTTPHeaders: { 'X-Forwarded-For': ip() } });
  }
  async function newUser(prefix: string) {
    const email = `${uniq(prefix)}@example.com`;
    const ctx = await anon();
    const res = await registerApi(ctx, { name: 'QA User', email, password: 'password123' });
    expect(res.status(), 'register').toBe(201);
    const wsList = await (await ctx.get('/api/workspaces')).json();
    const ws = wsList.find((w: any) => w.isPersonal) ?? wsList[0];
    const user = { ctx, email, wsId: idOf(ws) };
    userByEmail.set(email, user);
    return user;
  }
  type U = Awaited<ReturnType<typeof newUser>>;

  /** Login rate limit (15/15min per IP) makes UI logins unusable here: reuse the API session cookie instead. */
  const sessions = new Map<string, any[]>();
  async function loginUi(page: Page, email: string) {
    const u = userByEmail.get(email)!;
    if (!sessions.has(email)) sessions.set(email, (await u.ctx.storageState()).cookies);
    await page.context().addCookies(sessions.get(email)!);
    await page.goto('/');
    await expect(page.getByTestId('workspace-select')).toBeVisible();
  }
  const userByEmail = new Map<string, any>();

  async function mkCollection(ctx: APIRequestContext, wsId: string, name: string, reqs: Array<Record<string, any>> = []) {
    const col = await (await ctx.post(`/api/workspaces/${wsId}/collections`, { data: { name } })).json();
    const out: any[] = [];
    for (const r of reqs) {
      const res = await ctx.post(`/api/collections/${idOf(col)}/requests`, { data: { method: 'GET', ...r } });
      expect(res.ok(), 'create request ' + (await res.text())).toBeTruthy();
      out.push(await res.json());
    }
    return { colId: idOf(col), reqs: out };
  }
  async function openRunner(page: Page, name: string) {
    await openNodeMenu(page, name);
    await page.getByTestId('action-menu-run-collection').click();
    await expect(page.getByTestId('collection-runner-modal')).toBeVisible();
  }
  async function loginAndOpenRunner(page: Page, email: string, colName: string) {
    await loginUi(page, email);
    await openRunner(page, colName);
  }
  async function historyCount(ctx: APIRequestContext, wsId: string) {
    const b = await (await ctx.get(`/api/workspaces/${wsId}/history?limit=200`)).json();
    return (b.total ?? b.items.length) as number;
  }
  const hist = (status = 200, extra: Record<string, any> = {}) => ({
    requestSnapshot: { method: 'GET', url: 'http://h.test/x', headers: [], body: { mode: 'none' } },
    responseBody: 'ok', responseStatus: status, responseStatusText: 'OK', responseHeaders: {}, responseTime: 5, responseSize: 2, ...extra,
  });

  test('[J1.12] a collection run is recorded in History', async ({ page }) => {
    const u = await newUser('j112');
    await mkCollection(u.ctx, u.wsId, 'RunCol', [{ name: 'A', url: 'http://runner-test.local/a' }, { name: 'B', url: 'http://runner-test.local/b' }]);
    await page.route('http://runner-test.local/*', (r) => r.fulfill({ status: 200, body: 'ok' }));
    await loginAndOpenRunner(page, u.email, 'RunCol');
    const before = await historyCount(u.ctx, u.wsId);
    await page.getByTestId('collection-runner-run-btn').click();
    await expect(page.getByTestId('collection-runner-export-btn')).toBeVisible();
    await page.waitForTimeout(500);
    expect(await historyCount(u.ctx, u.wsId)).toBe(before + 2);
    // UI-HISTORY-NAME: a run records which request each row was.
    const rows = (await (await u.ctx.get(`/api/workspaces/${u.wsId}/history`)).json()).items;
    expect(rows.slice(0, 2).map((r: any) => r.requestSnapshot.name).sort()).toEqual(['A', 'B']);
    expect(rows[0].requestSnapshot.requestId).toBeTruthy();
  });

  // UI-HISTORY-NAME: rows showed only the path, so requests to the same path could not be told apart.
  test('[UI-HISTORY-NAME] a named request shows its name instead of the path and is found by name', async ({ page }) => {
    const u = await newUser('uihn');
    for (const [name, path] of [['בדיקת לקוח', 'named'], ['New request', 'unnamed']]) {
      await u.ctx.post(`/api/workspaces/${u.wsId}/history`, { data: hist(200, { requestSnapshot: { method: 'GET', url: `http://h.test/${path}`, name, headers: [], body: { mode: 'none' } } }) });
    }
    await loginUi(page, u.email);
    await page.getByTestId('tab-history').click();
    const named = page.getByTestId('history-item').filter({ has: page.getByTitle('http://h.test/named') });
    await expect(named.getByTestId('history-name')).toHaveText('בדיקת לקוח');
    await expect(named.getByTestId('history-name')).toHaveAttribute('dir', 'auto');
    await expect(page.getByTestId('history-item').filter({ hasText: '/unnamed' }).getByTestId('history-name')).toHaveCount(0);
    await page.getByLabel('Search history').fill('לקוח');
    await expect(page.getByTestId('history-item')).toHaveCount(1);
  });

  test('[UI-P1-3] a request with no response shows a red ERR chip, 4xx amber, 2xx green', async ({ page }) => {
    const u = await newUser('p13');
    for (const [i, st] of [0, 404, 200].entries()) {
      await u.ctx.post(`/api/workspaces/${u.wsId}/history`, { data: hist(st, { requestSnapshot: { method: 'GET', url: `http://h.test/chip${i}`, headers: [], body: { mode: 'none' } } }) });
    }
    await loginUi(page, u.email);
    await page.getByTestId('tab-history').click();
    const chip = (path: string) => page.getByTestId('history-item').filter({ hasText: path }).getByTestId('history-status');
    await expect(chip('/chip0')).toHaveText('ERR');
    await expect(chip('/chip0')).toHaveClass(/text-danger/);
    await expect(chip('/chip1')).toHaveText('404');
    await expect(chip('/chip1')).toHaveClass(/text-warning/);
    await expect(chip('/chip2')).toHaveText('200');
  });

  test('[K1.4] history UI pages through >50 entries (Load more) instead of loading only page 1', async ({ page }) => {
    const u = await newUser('k14');
    for (let i = 0; i < 60; i++) {
      await u.ctx.post(`/api/workspaces/${u.wsId}/history`, { data: hist(200, { requestSnapshot: { method: 'GET', url: `http://h.test/${i}`, headers: [], body: { mode: 'none' } } }) });
    }
    await loginUi(page, u.email);
    await page.getByTestId('tab-history').click();
    await expect(page.getByTestId('history-item').first()).toBeVisible();
    expect(await page.getByTestId('history-item').count()).toBeLessThanOrEqual(50);
    await page.getByTestId('history-load-more').click();
    await expect(page.getByTestId('history-item')).toHaveCount(60);
  });

  test('[K1.7] a request that fails on the network is recorded in History', async ({ page }) => {
    const u = await newUser('k17');
    await page.route('http://down.test/**', (r) => r.abort('connectionrefused'));
    await loginUi(page, u.email);
    await page.getByTestId('new-tab-btn').click();
    await page.getByTestId('request-url-input').fill('http://down.test/x');
    await page.getByTestId('request-send-btn').click();
    await expect.poll(() => historyCount(u.ctx, u.wsId), { timeout: 8000 }).toBe(1);
  });

  test('[K1.9] a request sent in one tab appears in the History panel of another open tab', async ({ page, context }) => {
    test.skip(process.env.REQSPACE_TARGET === 'electron', 'needs a second page in one context; an Electron app context cannot create pages via CDP');
    const u = await newUser('k19');
    await context.route('http://sync.test/**', (r) => r.fulfill({ status: 200, body: 'ok' }));
    await loginUi(page, u.email);
    const other = await context.newPage();
    await other.goto('/');
    await expect(other.getByTestId('workspace-select')).toBeVisible();
    await other.getByTestId('tab-history').click();
    await expect(other.getByTestId('history-item')).toHaveCount(0);
    await page.getByTestId('new-tab-btn').click();
    await page.getByTestId('request-url-input').fill('http://sync.test/ping');
    await page.getByTestId('request-send-btn').click();
    await expect(other.getByTestId('history-item').first()).toBeVisible({ timeout: 8000 });
  });

  test('[K2.4] two simultaneous saves of one history row do not create two requests', async () => {
    const u = await newUser('k24');
    const { colId } = await mkCollection(u.ctx, u.wsId, 'C');
    await u.ctx.post(`/api/workspaces/${u.wsId}/history`, { data: hist() });
    const item = (await (await u.ctx.get(`/api/workspaces/${u.wsId}/history`)).json()).items[0];
    const body = { collectionId: colId, name: 'Saved once' };
    const [a, b] = await Promise.all([u.ctx.post(`/api/history/${idOf(item)}/save`, { data: body }), u.ctx.post(`/api/history/${idOf(item)}/save`, { data: body })]);
    expect(a.status(), await a.text()).toBeLessThan(300);
    const reqs = await (await u.ctx.get(`/api/collections/${colId}/requests`)).json();
    expect(reqs.filter((r: any) => r.name === 'Saved once').length, `${a.status()}/${b.status()}`).toBe(1);
  });

  test('[K3.2] a huge response body is truncated in history', async () => {
    const u = await newUser('k32');
    await u.ctx.post(`/api/workspaces/${u.wsId}/history`, { data: hist(200, { responseBody: 'x'.repeat(3 * 1024 * 1024), responseSize: 3 * 1024 * 1024 }) });
    const item = (await (await u.ctx.get(`/api/workspaces/${u.wsId}/history`)).json()).items[0];
    const full = await (await u.ctx.get(`/api/history/${idOf(item)}`)).json();
    // The configured cap is 1 MB.
    expect(JSON.stringify(full.responseSnapshot).length).toBeLessThan(1.2 * 1024 * 1024);
    expect(JSON.stringify(full.responseSnapshot)).toContain('[truncated]');
  });

  test('[QP-8] history entries carry each payload once; the list is metadata only', async () => {
    const u = await newUser('qp8');
    await u.ctx.post(`/api/workspaces/${u.wsId}/history`, { data: hist(200, { responseBody: 'payload-qp8' }) });
    const list = (await (await u.ctx.get(`/api/workspaces/${u.wsId}/history`)).json()).items;
    const full = await (await u.ctx.get(`/api/history/${idOf(list[0])}`)).json();
    for (const item of [list[0], full]) {
      expect(item).not.toHaveProperty('requestData');
      expect(item).not.toHaveProperty('responseData');
      expect(item.requestSnapshot.url).toBeTruthy();
      expect(item.responseSnapshot.status).toBe(200);
    }
    expect(JSON.stringify(full.responseSnapshot)).toContain('payload-qp8');
    expect(JSON.stringify(list)).not.toContain('payload-qp8');
  });

  test('[K3.3] a 1 MB file in form-data is not stored as full base64 in history', async () => {
    const u = await newUser('k33');
    const b64 = Buffer.alloc(1024 * 1024, 7).toString('base64');
    const snap = { method: 'POST', url: 'http://h.test/up', headers: [], body: { mode: 'form-data', formData: [{ key: 'f', type: 'file', fileName: 'a.bin', value: b64, enabled: true }] } };
    await u.ctx.post(`/api/workspaces/${u.wsId}/history`, { data: hist(200, { requestSnapshot: snap }) });
    const item = (await (await u.ctx.get(`/api/workspaces/${u.wsId}/history`)).json()).items[0];
    const full = await (await u.ctx.get(`/api/history/${idOf(item)}`)).json();
    expect(JSON.stringify(full).length).toBeLessThan(200 * 1024);
  });

  test('[K4.3] saving history can be switched off in Global settings', async ({ page }) => {
    const u = await newUser('k43');
    await page.route('http://off.test/**', (r) => r.fulfill({ status: 200, body: 'ok' }));
    await loginUi(page, u.email);
    await page.getByTestId('settings-btn').click();
    const toggle = page.locator('#saveHistory');
    await expect(toggle).toBeVisible();
    await toggle.uncheck();
    await expect(toggle).not.toBeChecked();
    await page.getByTestId('global-settings-close-btn').click();
    await page.getByTestId('new-tab-btn').click();
    await page.getByTestId('request-url-input').fill('http://off.test/x');
    await page.getByTestId('request-send-btn').click();
    await expect(page.getByTestId('response-status')).toContainText('200');
    await page.waitForTimeout(800);
    expect(await historyCount(u.ctx, u.wsId)).toBe(0);
  });
});

test.describe("history-api", () => {
/** HIST1: saving history for a binary response (its text contains NUL) was refused with 400 by the global NUL guard. */
test('history accepts a response body that contains NUL characters', async () => {
  const admin = await apiAsAdmin();
  const workspaces = await (await admin.get('/api/workspaces')).json();
  const wsId = workspaces[0]._id;
  const res = await admin.post(`/api/workspaces/${wsId}/history`, {
    data: {
      requestSnapshot: { method: 'GET', url: 'https://example.test/file.zip' },
      responseBody: 'PK\u0003\u0004\u0000ÿþ\u0000\u0001\u0002',
      responseStatus: 200, responseStatusText: 'OK', responseHeaders: {}, responseTime: 5, responseSize: 10,
    },
  });
  expect(res.status(), await res.text()).toBe(201);
});


/** History is capped per user in each workspace (default 10 MB); the oldest entries are deleted first. */
test('history over the per-workspace cap drops the oldest entries', async ({ page }) => {
  const admin = await apiAsAdmin();
  await admin.put('/api/admin/config', { data: { history: { maxTotalPerWorkspaceMB: 1 } } });
  try {
    await registerUser(page, 'histcap');
    const list = await (await page.request.get('/api/workspaces')).json();
    const wsId = (Array.isArray(list) ? list : list.workspaces)[0]._id;
    const body = 'x'.repeat(400 * 1024);
    for (let i = 0; i < 5; i++) {
      const res = await page.request.post(`/api/workspaces/${wsId}/history`, {
        data: {
          requestSnapshot: { method: 'GET', url: `https://cap.example.com/${i}`, headers: {}, params: [], body: '' },
          responseBody: body, responseStatus: 200, responseStatusText: 'OK', responseHeaders: {}, responseTime: 1, responseSize: body.length,
        },
      });
      expect(res.status(), await res.text()).toBe(201);
    }
    const { items, total } = await (await page.request.get(`/api/workspaces/${wsId}/history?limit=50`)).json();
    expect(total).toBeLessThanOrEqual(2);
    expect(items[0].url).toBe('https://cap.example.com/4');

    // A burst of concurrent saves must not overshoot the cap either (the prune is serialised per user + workspace).
    const save = (i: number) => page.request.post(`/api/workspaces/${wsId}/history`, {
      data: { requestSnapshot: { method: 'GET', url: `https://burst.example.com/${i}`, headers: {}, params: [], body: '' }, responseBody: body, responseStatus: 200, responseStatusText: 'OK', responseHeaders: {}, responseTime: 1, responseSize: body.length },
    });
    for (const r of await Promise.all(Array.from({ length: 8 }, (_, i) => save(i)))) expect(r.status()).toBe(201);
    const after = await (await page.request.get(`/api/workspaces/${wsId}/history?limit=50`)).json();
    expect(after.total).toBeLessThanOrEqual(3);
  } finally {
    await admin.put('/api/admin/config', { data: { history: { maxTotalPerWorkspaceMB: 10 } } });
  }
});

let seq = 0;
const uniq = (p: string) => `${p}_${Date.now()}_${seq++}_${Math.floor(Math.random() * 1e5)}`;
const ip = () => `10.${200 + (seq % 50)}.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250) + 1}`;
async function newUser(prefix: string): Promise<APIRequestContext> {
  const ctx = await pwRequest.newContext({ baseURL: API_URL, extraHTTPHeaders: { 'X-Forwarded-For': ip() } });
  const res = await registerApi(ctx, { name: 'QA User', email: `${uniq(prefix)}@example.com`, password: 'password123' });
  expect(res.status(), 'register').toBe(201);
  return ctx;
}

async function newWorkspace(ctx: APIRequestContext) {
  const res = await ctx.post('/api/workspaces', { data: { name: uniq('ws') } });
  expect(res.ok(), 'create workspace').toBeTruthy();
  const ws = await res.json();
  return (ws.id ?? ws._id) as string;
}

const entry = {
  requestSnapshot: { method: 'GET', url: 'http://example.test/x', headers: [], params: [] },
  responseBody: 'ok', responseStatus: 200, responseStatusText: 'OK', responseHeaders: {}, responseTime: 5, responseSize: 2,
};

const count = async (ctx: APIRequestContext, ws: string) =>
  (await (await ctx.get(`/api/workspaces/${ws}/history`)).json()).items.length as number;

test('[K4.6] DELETE /api/history requires a workspaceId and never wipes other workspaces', async () => {
  const ctx = await newUser('fixk46');
  const wsA = await newWorkspace(ctx);
  const wsB = await newWorkspace(ctx);
  expect((await ctx.post(`/api/workspaces/${wsA}/history`, { data: entry })).status()).toBe(201);
  expect((await ctx.post(`/api/workspaces/${wsB}/history`, { data: entry })).status()).toBe(201);

  // No workspaceId -> rejected, nothing deleted.
  expect((await ctx.delete('/api/history')).status()).toBe(400);
  expect(await count(ctx, wsA)).toBe(1);
  expect(await count(ctx, wsB)).toBe(1);

  // With workspaceId -> only that workspace is cleared.
  expect((await ctx.delete(`/api/history?workspaceId=${wsA}`)).status()).toBe(200);
  expect(await count(ctx, wsA)).toBe(0);
  expect(await count(ctx, wsB)).toBe(1);
});

test('a 1MB response is not stored in history; history keeps only a size note', async ({ page }) => {
  const item = JSON.stringify({ id: 1, name: 'x'.repeat(90) });
  const body = '[' + Array(Math.ceil(1024 * 1024 / (item.length + 1))).fill(item).join(',') + ']';
  const srv = http.createServer((_q, res) => {
    res.writeHead(200, { 'content-type': 'application/json', 'access-control-allow-origin': '*' });
    res.end(body);
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${(srv.address() as any).port}/mid`;
  try {
    await seedRequest(page, 'midresp', url);
    await page.getByTestId('request-send-btn').click();
    await expect(page.getByTestId('response-status')).toContainText('200');

    await page.getByTestId('tab-history').click();
    await expect(page.getByTestId('history-item')).toHaveCount(1);
    const wsList = await (await page.request.get('/api/workspaces')).json();
    const list = Array.isArray(wsList) ? wsList : wsList.workspaces;
    const ws = list.find((w: any) => w.isPersonal) ?? list[0];
    const wsId = ws.id ?? ws._id;
    const hist = await (await page.request.get(`/api/workspaces/${wsId}/history`)).json();
    expect(hist.items).toHaveLength(1);
    const stored = (await (await page.request.get(`/api/history/${hist.items[0]._id}`)).json()).responseSnapshot;
    expect(stored.status).toBe(200);
    expect(stored.body).toMatch(/not saved to history: 1\.0 MB, over the 512 KB limit/);
  } finally {
    srv.close();
  }
});

test.describe('History filtering and clearing (API)', () => {
  // these tests provoke 4xx/handled failures on purpose; the app records them in fperrors
  test.use({ allowFpErrors: [/server-auth|status code 40[013]/] });

  test('[K1.3] history can be filtered by status code', async () => {
    const ctx = await newUser('k13');
    const wsId = await newWorkspace(ctx);
    await ctx.post(`/api/workspaces/${wsId}/history`, { data: entry });
    await ctx.post(`/api/workspaces/${wsId}/history`, { data: { ...entry, responseStatus: 404 } });
    const body = await (await ctx.get(`/api/workspaces/${wsId}/history?status=404`)).json();
    expect(body.items.length).toBeGreaterThan(0);
    expect(body.items.every((i: any) => i.statusCode === 404)).toBe(true);
  });

  test('[K4.4] clearing history is scoped to one workspace', async () => {
    const ctx = await newUser('k44');
    const wsA = await newWorkspace(ctx);
    const wsB = await newWorkspace(ctx);
    await ctx.post(`/api/workspaces/${wsA}/history`, { data: entry });
    await ctx.post(`/api/workspaces/${wsB}/history`, { data: entry });
    await ctx.delete(`/api/workspaces/${wsA}/history`);
    expect((await (await ctx.get(`/api/workspaces/${wsB}/history`)).json()).items).toHaveLength(1);
  });
});

// ── SEC04 (moved from sec-sec04.spec.ts) ──
{
  // SEC04: POST /api/history/:id/save accepted any folderId, so a request could be written into a folder of another collection.

  let seq = 0;
  const uniq = (p: string) => `${p}_${Date.now()}_${seq++}_${Math.floor(Math.random() * 1e5)}`;
  const ip = () => `10.${200 + (seq % 50)}.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250) + 1}`;
  const idOf = (o: any) => (o.id ?? o._id) as string;

  async function newUser(prefix: string) {
    const ctx = await pwRequest.newContext({ baseURL: API_URL, extraHTTPHeaders: { 'X-Forwarded-For': ip() } });
    const res = await registerApi(ctx, { name: 'QA User', email: `${uniq(prefix)}@example.com`, password: 'password123' });
    expect(res.status(), 'register').toBe(201);
    const wsList = await (await ctx.get('/api/workspaces')).json();
    const list = Array.isArray(wsList) ? wsList : wsList.workspaces;
    const ws = list.find((w: any) => w.isPersonal) ?? list[0];
    return { ctx: ctx as APIRequestContext, wsId: idOf(ws) };
  }

  const entry = {
    requestSnapshot: { method: 'GET', url: 'http://sec04.test/x', headers: [], params: [], body: { mode: 'none' } },
    responseBody: 'ok', responseStatus: 200, responseStatusText: 'OK', responseHeaders: {}, responseTime: 5, responseSize: 2,
  };

  test.describe('SEC04 history save into a folder', () => {
    // the 404 below is a deliberate, handled refusal; the app records 4xx on the client as fperrors
    test.use({ allowFpErrors: [/server-auth|status code 40[013]/] });

    test('SEC04: saving history into another collection\'s folder is refused and writes nothing', async () => {
      const a = await newUser('sec04a');
      const b = await newUser('sec04b');

      // B owns a collection with a folder holding one request
      const colB = idOf(await (await b.ctx.post(`/api/workspaces/${b.wsId}/collections`, { data: { name: 'B col' } })).json());
      const folderB = idOf(await (await b.ctx.post(`/api/collections/${colB}/folders`, { data: { name: 'B folder' } })).json());
      expect((await b.ctx.post(`/api/collections/${colB}/requests`, { data: { name: 'B own', method: 'GET', url: 'http://b.test/own', folderId: folderB } })).ok()).toBeTruthy();

      // A owns its own collection and history entry
      const colA = idOf(await (await a.ctx.post(`/api/workspaces/${a.wsId}/collections`, { data: { name: 'A col' } })).json());
      await a.ctx.post(`/api/workspaces/${a.wsId}/history`, { data: entry });
      const historyId = idOf((await (await a.ctx.get(`/api/workspaces/${a.wsId}/history`)).json()).items[0]);

      // A's history saved into A's collection but with B's folder id: must be refused
      const attack = await a.ctx.post(`/api/history/${historyId}/save`, { data: { collectionId: colA, folderId: folderB, name: 'SEC04 intruder' } });
      expect(attack.status(), await attack.text()).toBe(404);

      // B's folder listing is unchanged
      const bList = await (await b.ctx.get(`/api/collections/${colB}/requests?folderId=${folderB}`)).json();
      expect(bList.map((r: any) => r.name)).toEqual(['B own']);
      // and nothing was created in A's collection
      const aList = await (await a.ctx.get(`/api/collections/${colA}/requests`)).json();
      expect(aList.map((r: any) => r.name)).not.toContain('SEC04 intruder');

      // Legit: saving into A's own folder still works
      const folderA = idOf(await (await a.ctx.post(`/api/collections/${colA}/folders`, { data: { name: 'A folder' } })).json());
      const ok = await a.ctx.post(`/api/history/${historyId}/save`, { data: { collectionId: colA, folderId: folderA, name: 'SEC04 ok' } });
      expect(ok.status(), await ok.text()).toBe(201);
      const aFolder = await (await a.ctx.get(`/api/collections/${colA}/requests?folderId=${folderA}`)).json();
      expect(aFolder.map((r: any) => r.name)).toEqual(['SEC04 ok']);

      await a.ctx.dispose();
      await b.ctx.dispose();
    });
  });
}
});

test.describe("history-search-and-clear", () => {
/** K1.3 (finding 146): the History search box must also match the response status code.
 *  K4.4: "Clear All" in History must only remove the filtered entries while a search is active. */

let seq = 0;
const uniq = (p: string) => `${p}_${Date.now()}_${seq++}_${Math.floor(Math.random() * 1e5)}`;
// Distinct base ranges per test (K1.3 uses 120-149, K4.4 uses 200-249) so their X-Forwarded-For never collide.
const ip = (base: number, span: number) => `10.${base + (seq % span)}.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250) + 1}`;
const idOf = (o: any) => (o.id ?? o._id) as string;

const hist = (url: string, status = 200) => ({
  requestSnapshot: { method: 'GET', url, headers: [], params: [], body: { mode: 'none' } },
  responseBody: 'ok', responseStatus: status, responseStatusText: 'S', responseHeaders: {}, responseTime: 5, responseSize: 2,
});

async function newUser(prefix: string, base: number, span: number) {
  const email = `${uniq(prefix)}@example.com`;
  const ctx: APIRequestContext = await pwRequest.newContext({ baseURL: API_URL, extraHTTPHeaders: { 'X-Forwarded-For': ip(base, span) } });
  const res = await registerApi(ctx, { name: 'QA User', email, password: 'password123' });
  expect(res.status(), 'register').toBe(201);
  const wsList = await (await ctx.get('/api/workspaces')).json();
  const ws = wsList.find((w: any) => w.isPersonal) ?? wsList[0];
  return { ctx, email, wsId: idOf(ws) };
}

// Reuse the API session (UI login is rate limited) and satisfy the CSRF origin check.
async function loginUi(page: Page, ctx: APIRequestContext) {
  await page.context().addCookies((await ctx.storageState()).cookies);
  await page.goto('/');
  await expect(page.getByTestId('workspace-select')).toBeVisible();
}

test('[K1.3] history search filters by response status code', async ({ page }) => {
  const u = await newUser('k13ui', 120, 30);
  await u.ctx.post(`/api/workspaces/${u.wsId}/history`, { data: hist('http://h.test/okpath', 200) });
  await u.ctx.post(`/api/workspaces/${u.wsId}/history`, { data: hist('http://h.test/missingpath', 404) });

  await loginUi(page, u.ctx);
  await page.getByTestId('tab-history').click();
  await expect(page.getByTestId('history-item')).toHaveCount(2);

  await page.getByPlaceholder('Search history…').fill('404');
  await expect(page.getByTestId('history-item')).toHaveCount(1);
  await expect(page.getByTestId('history-item').first()).toContainText('missingpath');
});

test.describe('K — history', () => {
  test('[K4.4] Clear with an active search removes only the filtered history entries', async ({ page }) => {
    const u = await newUser('k44ui', 200, 50);
    await u.ctx.post(`/api/workspaces/${u.wsId}/history`, { data: hist('http://keep.test/one') });
    await u.ctx.post(`/api/workspaces/${u.wsId}/history`, { data: hist('http://keep.test/two') });
    await u.ctx.post(`/api/workspaces/${u.wsId}/history`, { data: hist('http://drop.test/a') });
    await u.ctx.post(`/api/workspaces/${u.wsId}/history`, { data: hist('http://drop.test/b') });

    await loginUi(page, u.ctx);
    await page.getByTestId('tab-history').click();
    await expect(page.getByTestId('history-item')).toHaveCount(4);

    await page.getByPlaceholder('Search history…').fill('drop.test');
    await expect(page.getByTestId('history-item')).toHaveCount(2);

    await page.getByRole('button', { name: /^Clear/ }).first().click();
    await page.getByTestId('confirm-btn').click();
    await expect(page.getByTestId('history-item')).toHaveCount(0);

    const body = await (await u.ctx.get(`/api/workspaces/${u.wsId}/history?limit=200`)).json();
    const urls = body.items.map((i: any) => i.requestSnapshot.url).sort();
    expect(urls).toEqual(['http://keep.test/one', 'http://keep.test/two']);
  });
});
});

test('[HISTORY-FILE-413] a send with a 5 MB form-data file is still recorded, with the file name and size only', async ({ page }) => {
  const srv = http.createServer((req, res) => {
    const cors = { 'access-control-allow-origin': '*' };
    req.resume();
    req.on('end', () => { res.writeHead(200, cors); res.end('ok'); });
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  try {
    await seedRequest(page, 'hist413', `http://127.0.0.1:${(srv.address() as any).port}/up`);
    await page.getByTestId('method-select').selectOption('POST');
    await page.getByTestId('req-tab-body').click();
    await page.getByTestId('body-mode-form-data').click();
    await page.getByTestId('kv-key-0').fill('doc');
    await page.getByTestId('kv-key-0').locator('xpath=..').locator('select').selectOption('file');
    await page.locator('input[type=file]').first().setInputFiles({ name: 'big.bin', mimeType: 'application/octet-stream', buffer: Buffer.alloc(5 * 1024 * 1024, 7) });
    const saved = page.waitForResponse((r) => r.request().method() === 'POST' && /\/workspaces\/[^/]+\/history$/.test(r.url()));
    await page.getByTestId('request-send-btn').click();
    expect((await saved).status()).toBe(201);

    const wsList = await (await page.request.get('/api/workspaces')).json();
    const ws = (Array.isArray(wsList) ? wsList : wsList.workspaces)[0];
    const items = (await (await page.request.get(`/api/workspaces/${ws.id ?? ws._id}/history`)).json()).items;
    expect(items).toHaveLength(1);
    const entry = await (await page.request.get(`/api/history/${items[0]._id}`)).json();
    // FILE-VARS: a picked file over 1 MB is a temporary file of the window, and history keeps the name as written ({{temp.big}}); still no content.
    expect(entry.requestSnapshot.body.items[0]).toEqual({ type: 'file', key: 'doc', filename: 'big.bin', size: 5 * 1024 * 1024, var: 'temp.big' });
  } finally {
    srv.close();
  }
});

// UX-E8: the confirm names what is deleted, and the control is a switch.
test('[UX-E8] turning off history asks in plain words', async ({ page }) => {
  await registerUser(page, 'e8hist');
  await page.getByTestId('tab-history').click();
  const toggle = page.getByRole('switch', { name: 'Save request history' });
  await toggle.click();
  const dialog = page.getByRole('alertdialog');
  await expect(dialog).toContainText('Stop saving history?');
  await expect(dialog).toContainText("This also deletes the history saved so far. It can't be undone.");
  await expect(dialog.getByTestId('confirm-btn')).toHaveText('Stop and delete');
  await dialog.getByTestId('confirm-btn').click();
  await expect(toggle).not.toBeChecked();
});
