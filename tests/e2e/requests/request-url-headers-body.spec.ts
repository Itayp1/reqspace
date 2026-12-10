import { test, expect, API_URL, registerApi } from '../fixtures';
import { type Page, request as pwRequest, type APIRequestContext } from '@playwright/test';
import http from 'http';
import { type AddressInfo } from 'net';
import { registerUser } from '../helpers';
import { mockServer, scene } from '../scene';

test.describe('URL, headers and body of a sent request', () => {
  interface Seen { method: string; url: string; headers: Record<string, string | string[] | undefined>; body: string }
  let server: http.Server;
  let PORT = 0;
  let seen: Seen[] = [];
  const base = () => `http://localhost:${PORT}`;
  const hitsOn = (prefix: string) => seen.filter((s) => s.url.startsWith(prefix));

  test.beforeAll(async () => {
    server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        const cors: Record<string, string> = {
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Methods': '*',
          'Access-Control-Allow-Headers': String(req.headers['access-control-request-headers'] || '*'),
        };
        if (req.method === 'OPTIONS') { res.writeHead(204, cors); res.end(); return; }
        const rec: Seen = { method: req.method || '', url: req.url || '', headers: req.headers, body: Buffer.concat(chunks).toString('utf8') };
        seen.push(rec);
        const m = /^\/status\/(\d+)/.exec(rec.url);
        res.writeHead(m ? Number(m[1]) : 200, { ...cors, 'Content-Type': 'application/json' });
        res.end(JSON.stringify(rec));
      });
    });
    await new Promise<void>((r) => server.listen(0, r));
    PORT = (server.address() as AddressInfo).port;
  });
  test.afterAll(async () => { await new Promise((r) => server.close(r)); });
  test.beforeEach(() => { seen = []; });

  /** Fresh account, landed on a new empty request tab. */
  async function newRequestPage(page: Page, prefix = 'dfail') {
    const email = await registerUser(page, prefix);
    // Sending jar cookies is off by default; the cookie tests below need it on.
    await page.request.put('/api/auth/settings', { data: { sendCookies: true } });
    await page.reload();
    await page.getByTestId('create-request-btn').click();
    await expect(page.getByTestId('request-url-input')).toBeVisible();
    return email;
  }

  async function send(page: Page) {
    await page.getByTestId('request-send-btn').click();
    await expect(page.getByTestId('response-status')).toBeVisible({ timeout: 15000 });
  }

  async function setUrl(page: Page, url: string) {
    await page.getByTestId('request-url-input').fill(url);
  }

  async function addHeader(page: Page, idx: number, key: string, value: string) {
    await page.getByTestId('req-tab-headers').click();
    await page.getByTestId(`kv-key-${idx}`).fill(key);
    await page.getByTestId(`kv-val-${idx}`).fill(value);
  }

  async function openConsole(page: Page) {
    if (!(await page.getByTestId('console-drawer').isVisible().catch(() => false))) {
      await page.getByTestId('console-toggle-btn').click();
    }
    await expect(page.getByTestId('console-drawer')).toBeVisible();
  }

  /** Text of the newest request log's expanded details in the Console (secrets revealed). */
  async function consoleRequestDetails(page: Page): Promise<string> {
    await openConsole(page);
    const reveal = page.getByTestId('console-reveal-btn');
    await page.getByTestId('console-log-request').first().click();
    let text = await page.getByTestId('console-log-details').first().innerText();
    if (text.includes('••••') && (await reveal.isVisible().catch(() => false))) {
      await reveal.click();
      text = await page.getByTestId('console-log-details').first().innerText();
    }
    return text;
  }

  async function personalWorkspaceId(page: Page): Promise<string> {
    const wss = await (await page.request.get('/api/workspaces')).json();
    const list = Array.isArray(wss) ? wss : wss.workspaces;
    const ws = list.find((w: any) => w.isPersonal) ?? list[0];
    return ws.id ?? ws._id;
  }

  /** After a reload: make sure an empty request tab is open. */
  async function ensureRequestTab(page: Page) {
    const url = page.getByTestId('request-url-input');
    await page.waitForTimeout(1500);
    if (!(await url.isVisible().catch(() => false))) {
      const cr = page.getByTestId('create-request-btn');
      if (await cr.isVisible().catch(() => false)) await cr.click();
      else await page.getByTestId('new-tab-btn').click();
    }
    await expect(url).toBeVisible();
  }

  test('[D1.3] a #fragment is not leaked into the last query-param value', async ({ page }) => {
    await newRequestPage(page);
    await setUrl(page, `${base()}/echo?flag&empty=&eq=x=y#section`);
    await expect(page.getByTestId('kv-key-2')).toHaveValue('eq');
    await expect(page.getByTestId('kv-val-2')).toHaveValue('x=y');
  });

  test('[D1.5] URL without scheme gets http://; javascript: gets a clear "unsupported protocol" error', async ({ page }) => {
    await newRequestPage(page);
    await setUrl(page, `localhost:${PORT}/noscheme`);
    await send(page);
    await expect(page.getByTestId('response-status')).toContainText('200');
    expect(hitsOn('/noscheme').length).toBe(1);

    await setUrl(page, 'javascript:alert(1)');
    await send(page);
    const body = page.getByTestId('response-body-viewer');
    await expect(body).toContainText(/unsupported.protocol/i, { timeout: 20000 });
    await expect(body).not.toContainText('http://javascript');
  });

  test('[D1.6] an empty URL shows a client-side validation message, not a "500 Error" status', async ({ page }) => {
    await newRequestPage(page);
    await setUrl(page, '');
    await page.getByTestId('request-send-btn').click();
    await expect(page.getByTestId('response-status')).toBeVisible();
    await expect(page.getByTestId('response-body-viewer')).toContainText('Enter a request URL');
    await expect(page.getByTestId('response-status')).not.toContainText('500');
  });

  test('[D1.10] user:pass@host in the URL is sent as a Basic Authorization header', async ({ page }) => {
    await newRequestPage(page);
    await setUrl(page, `http://admin:secret@localhost:${PORT}/basicauth`);
    await send(page);
    await expect(page.getByTestId('response-status')).toContainText('200');
    const hit = hitsOn('/basicauth')[0];
    expect(hit?.headers.authorization).toBe(`Basic ${Buffer.from('admin:secret').toString('base64')}`);
  });

  test('[D2.3] duplicate header names are all sent (folded per RFC 7230), not only the last', async ({ page }) => {
    await newRequestPage(page);
    await setUrl(page, `${base()}/dup`);
    await addHeader(page, 0, 'X-Dup', 'value1');
    await addHeader(page, 1, 'x-dup', 'value2');
    await send(page);
    const v = String(hitsOn('/dup')[0]?.headers['x-dup']);
    expect(v).toContain('value1');
    expect(v).toContain('value2');
  });

  test('[D2.5] a forbidden browser header (Host) triggers a visible warning instead of being dropped silently', async ({ page }) => {
    await newRequestPage(page);
    await setUrl(page, `${base()}/forbidden`);
    await addHeader(page, 0, 'Host', 'custom-host.example.com');
    await send(page);
    await openConsole(page);
    await expect(page.getByTestId('console-log-warn').filter({ hasText: /Host/ }).first()).toBeVisible();
  });

  test('[D2.6] a header value with Hebrew/Unicode does not crash the send', async ({ page }) => {
    await newRequestPage(page);
    await setUrl(page, `${base()}/unicode`);
    await addHeader(page, 0, 'X-Lang', 'עברית');
    await send(page);
    await expect(page.getByTestId('response-status')).toContainText('200');
    expect(hitsOn('/unicode')[0]?.headers['x-lang']).toBeTruthy();
  });

  test('[D2.8] the Console shows the auto Content-Length of a sent body', async ({ page }) => {
    await newRequestPage(page);
    await page.getByTestId('method-select').selectOption('POST');
    await setUrl(page, `${base()}/clen`);
    await page.getByTestId('req-tab-body').click();
    await page.getByTestId('body-mode-raw').click();
    await page.locator('.monaco-editor').first().waitFor({ state: 'visible', timeout: 60000 });
    await page.getByTestId('monaco-editor-container').click();
    await page.keyboard.type('{"a":1}');
    await send(page);
    const details = await consoleRequestDetails(page);
    expect(details.toLowerCase()).toContain('content-length');
  });

  test('[D3.1] JSON comments in a raw body are stripped before sending (default language)', async ({ page }) => {
    await newRequestPage(page);
    await page.getByTestId('method-select').selectOption('POST');
    await setUrl(page, `${base()}/jsoncomments`);
    await page.getByTestId('req-tab-body').click();
    await page.getByTestId('body-mode-raw').click();
    await page.locator('.monaco-editor').first().waitFor({ state: 'visible', timeout: 60000 });
    await page.getByTestId('monaco-editor-container').click();
    await page.keyboard.type('{');
    await page.keyboard.press('Enter');
    await page.keyboard.type('// note');
    await page.keyboard.press('Enter');
    await page.keyboard.type('"name":"test"');
    await send(page);
    const body = hitsOn('/jsoncomments')[0]?.body ?? '';
    expect(body).not.toContain('note');
    expect(JSON.parse(body)).toEqual({ name: 'test' });
  });

  test('[D3.4] form-data file field: after save + reload it shows "not saved, re-select" and a send without the file does not crash', async ({ page }) => {
    await newRequestPage(page);
    const id = await personalWorkspaceId(page);
    const col = await page.request.post(`/api/workspaces/${id}/collections`, { data: { name: 'FormCol' } });
    expect(col.ok()).toBeTruthy();
    await page.reload();
    await ensureRequestTab(page);
    await page.getByTestId('method-select').selectOption('POST');
    await setUrl(page, `${base()}/formfile`);
    await page.getByTestId('req-tab-body').click();
    await page.getByTestId('body-mode-form-data').click();
    await page.getByTestId('kv-key-0').fill('doc');
    await page.getByTestId('kv-key-0').locator('xpath=..').locator('select').selectOption('file');
    await page.locator('input[type=file]').first().setInputFiles({ name: 'a.txt', mimeType: 'text/plain', buffer: Buffer.from('hello') });
    await page.getByTestId('request-save-btn').click();
    await page.getByTestId('save-req-name-input').fill('FormFileReq');
    await page.getByTestId('save-req-submit-btn').click();
    await expect(page.getByTestId('save-req-name-input')).toBeHidden();
    await page.reload();
    await page.getByTestId('node-FormCol').click();
    await page.getByTestId('node-FormFileReq').click();
    await page.getByTestId('req-tab-body').click();
    await expect(page.getByTestId('kv-file-missing-0')).toBeVisible();
    await send(page);
    await expect(page.getByTestId('response-status')).toContainText('200');
  });

});

test.describe("request-body-wire", () => {
// Bug: a raw body whose language is JSON (the editor's default, shown as "json")
// was sent with no Content-Type header, so fetch() defaulted it to text/plain.
// The language dropdown only sets the header when it is changed explicitly.
test('a raw JSON body is sent with Content-Type application/json by default', async ({ page }) => {
  await registerUser(page, 'rawjson');
  await page.getByTestId('new-tab-btn').click();

  await page.getByTestId('method-select').selectOption('POST');
  await page.getByTestId('request-url-input').fill('http://localhost:12345/echo');
  await page.getByTestId('req-tab-body').click();
  await page.getByTestId('body-mode-raw').click();
  await page.getByTestId('monaco-editor-container').locator('.monaco-editor').first().click();
  await page.keyboard.type('{"test": "data"}');

  await page.route('**/echo', (route) => route.fulfill({ status: 200, body: 'ok' }));
  const sent = page.waitForRequest((r) => r.url().includes('/echo'));
  await page.getByTestId('request-send-btn').click();
  expect((await sent).headers()['content-type']).toBe('application/json');
});


const formBody = (rows: unknown[]) => ({
  method: 'POST',
  headers: [{ key: 'Content-Type', value: 'application/json', enabled: true }],
  body: { mode: 'form-data', formData: rows },
});

// QA-50: a manual Content-Type header overrode the form-data mode, and empty form-data sent a boundary-only body.
test('QA-50: form-data is sent as multipart even with a manual Content-Type header', async ({ page }) => {
  const seen = await mockServer(page);
  await scene(page, formBody([{ key: 'a', value: '1', enabled: true, type: 'text' }]));
  await page.getByTestId('request-send-btn').click();
  await expect(page.getByTestId('response-status')).toContainText('200');
  expect(seen.at(-1)!.headers['content-type']).toMatch(/^multipart\/form-data; boundary=/);
});

test('QA-50: form-data with no rows sends no body', async ({ page }) => {
  const seen = await mockServer(page);
  await scene(page, formBody([]));
  await page.getByTestId('request-send-btn').click();
  await expect(page.getByTestId('response-status')).toContainText('200');
  expect(seen.at(-1)!.body).toBeNull();
});


// QA-41: params saved on a request were not sent when the stored URL has no query string.
test('QA-41: saved enabled params are sent when the URL has no query', async ({ page }) => {
  const seen = await mockServer(page);
  await scene(page, {
    url: 'https://mock.test/params-only',
    params: [{ key: 'p1', value: 'a', enabled: true }, { key: 'p2', value: 'b', enabled: true }, { key: 'off', value: 'x', enabled: false }],
  });
  await page.getByTestId('request-send-btn').click();
  await expect(page.getByTestId('response-status')).toContainText('200');
  expect(seen.at(-1)!.url).toBe('https://mock.test/params-only?p1=a&p2=b');
});


test.describe('Edge Cases', () => {
  test('Strip JSON comments from request body', async ({ page }) => {
    // Register and login
    await registerUser(page, 'edge', 'Edge User');

    // Mock the actual target — there is no server-side proxy relay, the
    // browser transport does a direct fetch(url).
    let requestBodyReceived: string | null = null;
    await page.route('**/api', async (route) => {
      requestBodyReceived = route.request().postData();
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true }),
      });
    });

    // Create Request
    await page.getByTestId('create-request-btn').click();
    await page.getByTestId('method-select').selectOption('POST');
    await page.getByTestId('request-url-input').fill('https://example.com/api');
    
    // Select Body tab
    await page.getByTestId('req-tab-body').click();
    await page.getByTestId('body-mode-raw').click();
    
    // Make sure JSON is selected
    await page.getByTestId('body-raw-language-select').selectOption('json');

    // Type JSON with comments in Monaco. Pasting (rather than typing
    // character-by-character) avoids Monaco's auto-closing-bracket and
    // auto-indent features mangling the text — typing a literal "{" or
    // Enter triggers those and produces extra braces/indentation.
    const jsonWithComments = `{
      // This is a comment
      "key": "value",
      /* Block comment */
      "number": 42
    }`;
    await page.getByTestId('monaco-editor-container').locator('.monaco-editor').first().click();
    await page.keyboard.press('ControlOrMeta+A');
    await page.evaluate((text) => navigator.clipboard.writeText(text), jsonWithComments);
    await page.keyboard.press('ControlOrMeta+V');

    // Send request
    await page.getByTestId('request-send-btn').click();

    // Verify response arrives
    await expect(page.getByTestId('response-body-viewer')).toContainText('success');

    // Verify the stripped request body
    expect(requestBodyReceived).not.toBeNull();
    const parsedBody = JSON.parse(requestBodyReceived);
    expect(parsedBody.key).toBe('value');
    expect(parsedBody.number).toBe(42);
    expect(requestBodyReceived).not.toContain('// This is a comment');
    expect(requestBodyReceived).not.toContain('/* Block comment */');
  });
});
});

test.describe("request-api-validation", () => {
test.describe('saving a request that was deleted', () => {
  // these tests provoke 4xx/handled failures on purpose; the app records them in fperrors
  test.use({ allowFpErrors: [/server-auth|status code 40[013]/] });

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

  async function newWorkspace(ctx: APIRequestContext, name = uniq('ws')) {
    const res = await ctx.post('/api/workspaces', { data: { name } });
    expect(res.ok(), 'create workspace').toBeTruthy();
    const ws = await res.json();
    return (ws.id ?? ws._id) as string;
  }

  test('[D6.3] saving a request that someone else deleted answers a clean 404', async () => {
    const { ctx } = await newUser('d63');
    const wsId = await newWorkspace(ctx);
    const col = await (await ctx.post(`/api/workspaces/${wsId}/collections`, { data: { name: 'C' } })).json();
    const colId = col.id ?? col._id;
    const r = await (await ctx.post(`/api/collections/${colId}/requests`, { data: { name: 'R', method: 'GET', url: 'http://x' } })).json();
    const rid = r.id ?? r._id;
    await ctx.delete(`/api/requests/${rid}`);
    expect((await ctx.put(`/api/requests/${rid}`, { data: { name: 'again' } })).status()).toBe(404);
  });
});

/**
 * Q7.7: malformed ids (NUL byte) in the path used to reach the DB layer and be
 * logged as internal 500s in Admin -> Errors. They must be rejected with a 4xx.
 * The fperrors guard in fixtures.ts additionally fails the test if any 5xx
 * group is recorded during it.
 */
test.describe('Q7.7 no internal 500s from malformed input', () => {
  test('[Q7.7] NUL-byte ids on share/fork routes return 4xx, not 500', async () => {
    const ctx = await pwRequest.newContext({
      baseURL: API_URL,
      extraHTTPHeaders: { 'X-Forwarded-For': `10.${240 + Math.floor(Math.random() * 10)}.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250) + 1}` },
    });
    const share = await ctx.get('/api/share/%00');
    expect(share.status()).toBeGreaterThanOrEqual(400);
    expect(share.status()).toBeLessThan(500);
    const fork = await ctx.post('/api/collections/%00/fork', { data: { targetWorkspaceId: 'x' } });
    expect(fork.status()).toBeGreaterThanOrEqual(400);
    expect(fork.status()).toBeLessThan(500);
  });
});

/**
 * Embedded NUL characters inside JSON string values (ids in the body) used to
 * reach raw SQL and surface as 500s (SQLITE_ERROR unrecognized token) on
 * POST /collections/:id/fork and PUT /requests/:id. Every case below must be a 4xx.
 */
test.describe('Q7.7 fork / request update-delete never answer 5xx', () => {
  test('[Q7.7] fork, PUT and DELETE request reject bad input with 4xx', async () => {
    test.setTimeout(120000);
    const idOf = (o: any) => (o.id ?? o._id) as string;
    const ctx = await pwRequest.newContext({
      baseURL: API_URL,
      extraHTTPHeaders: { 'X-Forwarded-For': `10.${200 + Math.floor(Math.random() * 40)}.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250) + 1}` },
    });
    const email = `q77_${Date.now()}_${Math.floor(Math.random() * 1e5)}@example.com`;
    expect((await registerApi(ctx, { name: 'Q77', email, password: 'password123' })).status()).toBe(201);
    const personal = idOf((await (await ctx.get('/api/workspaces')).json()).find((w: any) => w.isPersonal));
    const shared = idOf(await (await ctx.post('/api/workspaces', { data: { name: `q77sh${Date.now()}` } })).json());
    const col = idOf(await (await ctx.post(`/api/workspaces/${shared}/collections`, { data: { name: 'c' } })).json());
    const pcol = idOf(await (await ctx.post(`/api/workspaces/${personal}/collections`, { data: { name: 'pc' } })).json());
    const req1 = idOf(await (await ctx.post(`/api/collections/${col}/requests`, { data: { name: 'r', method: 'GET', url: 'http://x' } })).json());

    const NUL = String.fromCharCode(0);
    const results: Array<[string, number]> = [];
    const rec = async (label: string, p: Promise<{ status(): number }>) => { results.push([label, (await p).status()]); };
    const fork = (b: any, id = col) => ctx.post(`/api/collections/${id}/fork`, { data: b });
    const put = (id: string, b: any) => ctx.put(`/api/requests/${id}`, { data: b });

    await rec('fork targetWorkspaceId NUL', fork({ targetWorkspaceId: NUL }));
    await rec('fork copyEnvironmentId NUL', fork({ targetWorkspaceId: personal, copyEnvironmentId: NUL }));
    await rec('fork name NUL', fork({ targetWorkspaceId: personal, name: `a${NUL}b` }));
    await rec('fork empty body', fork({}));
    await rec('fork wrong type', fork({ targetWorkspaceId: 5 }));
    await rec('fork unknown workspace', fork({ targetWorkspaceId: 'nope' }));
    await rec('fork unknown collection', fork({ targetWorkspaceId: personal }, 'nope'));
    await rec('fork personal source', fork({ targetWorkspaceId: personal }, pcol));
    await rec('put collectionId NUL', put(req1, { collectionId: NUL }));
    await rec('put folderId NUL', put(req1, { folderId: NUL }));
    await rec('put name NUL', put(req1, { name: `a${NUL}b` }));
    await rec('put unknown collection', put(req1, { collectionId: 'nope' }));
    await rec('put foreign-workspace collection', put(req1, { collectionId: pcol }));
    await rec('put unknown folder', put(req1, { folderId: 'nope' }));
    await rec('put unknown request', put('nope', { name: 'x' }));
    await rec('put wrong type', put(req1, { params: 'x' }));
    await rec('delete unknown request', ctx.delete('/api/requests/nope'));
    await rec('delete NUL id', ctx.delete('/api/requests/a%00b'));
    await rec('delete ok', ctx.delete(`/api/requests/${req1}`));
    await rec('delete twice', ctx.delete(`/api/requests/${req1}`));

    for (const [label, status] of results) {
      expect(status, `${label} -> ${status}`).toBeLessThan(500);
    }
    // the NUL-bearing ones must be rejected outright
    const byLabel = Object.fromEntries(results);
    for (const l of ['fork targetWorkspaceId NUL', 'fork copyEnvironmentId NUL', 'put collectionId NUL', 'put folderId NUL']) {
      expect(byLabel[l], l).toBe(400);
    }
  });
});
});
