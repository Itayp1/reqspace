import { test, expect, API_URL, type Page, registerApi } from '../fixtures';
import { pickOption, startNewRequest, registerUser, expandNode, openEmailForm } from '../helpers';
import { request as pwRequest, type APIRequestContext } from '@playwright/test';

// these tests provoke 4xx/handled failures on purpose; the app records them in fperrors
test.use({ allowFpErrors: [/console\.error: Network Error/] });

/**
 * The auth types `requests.spec.ts` never covered: API key (header and query),
 * OAuth 2.0, and `inherit`.
 *
 * `inherit` needed the feature built first. Only `requests` had an `auth`
 * column, so `resolveInheritedAuth` walked the folder chain and the collection
 * and always found nothing — `inherit` silently behaved like `none`.
 * Migration 015 adds `auth` to `collections` and `folders`, and
 * GroupEditModal has an Authorization tab for it.
 *
 * Every assertion here runs AFTER `page.reload()`, so nothing can pass on
 * client-side state alone: the value has to have reached the server and come
 * back. `requestStore` deliberately strips auth secrets before persisting to
 * localStorage, which makes the reload a genuine round-trip check.
 */
test.describe('Auth types', () => {
  test.describe.configure({ mode: 'serial' });

  const ts = Date.now();
  const EMAIL = `authtypes_${ts}@example.com`;
  const COLLECTION = `Auth Collection ${ts}`;
  const FOLDER = 'Auth Folder';

  async function login(page: Page) {
    await page.goto('/login');
    await openEmailForm(page);
    await page.getByTestId('login-email').fill(EMAIL);
    await page.getByTestId('login-password').fill('password123');
    await page.getByTestId('login-submit').click();
    // Workspace load can take ~8s on a busy machine; the default 5s expect timeout is too tight here.
    await expect(page.getByTestId('workspace-select')).toBeVisible({ timeout: 15000 });
  }

  function container(page: Page, nodeName: string) {
    return page.locator('[data-testid="node-container"]', { has: page.getByTestId(`node-${nodeName}`) });
  }

  async function openMenu(page: Page, nodeName: string) {
    const node = container(page, nodeName);
    await node.hover();
    await node.getByTestId('action-menu-btn').click();
  }

  /** Click Save and wait for the PUT: reloading before it lands drops the change (slow on Electron). */
  async function saveRequest(page: Page) {
    const saved = page.waitForResponse(r => r.request().method() === 'PUT' && /\/requests\/[^/?]+$/.test(r.url()));
    await page.getByTestId('request-save-btn').click();
    await saved;
    await expect(page.getByTestId('dirty-indicator')).toBeHidden();
  }

  /** Reload, re-open the collection, and select the request by name. */
  async function reloadAndOpen(page: Page, requestName: string) {
    await page.reload();
    await expect(page.getByTestId(`node-${COLLECTION}`)).toBeVisible();
    await expandNode(page, COLLECTION);
    const node = page.getByTestId(`node-${requestName}`);
    if (!(await node.isVisible().catch(() => false))) {
      await page.getByTestId(`node-${FOLDER}`).click();
    }
    await node.click();
    await page.getByTestId('req-tab-authorization').click();
  }

  test('set up a collection, a folder and requests', async ({ page }) => {
    await registerUser(page, 'authtypes', 'Auth User', EMAIL);

    await page.getByTestId('new-collection-empty-btn').click();
    await page.getByTestId('prompt-input').fill(COLLECTION);
    await page.getByTestId('prompt-input').press('Enter');
    await expect(page.getByTestId(`node-${COLLECTION}`)).toBeVisible();

    await openMenu(page, COLLECTION);
    await page.getByTestId('action-menu-new-folder').click();
    await page.getByTestId('prompt-input').fill(FOLDER);
    await page.getByTestId('prompt-input').press('Enter');
    await expect(page.getByTestId(`node-${FOLDER}`)).toBeVisible();

    for (const name of ['ApiKey Header Req', 'ApiKey Query Req', 'OAuth Req']) {
      await startNewRequest(page, COLLECTION);
      await page.getByTestId('prompt-input').fill(name);
      await page.getByTestId('prompt-input').press('Enter');
      await expect(page.getByTestId(`node-${name}`)).toBeVisible();
    }

    await startNewRequest(page, FOLDER);
    await page.getByTestId('prompt-input').fill('Inherit Req');
    await page.getByTestId('prompt-input').press('Enter');
    await expect(page.getByTestId('prompt-input')).toBeHidden();
  });

  test('API key in a header persists through a reload and is sent', async ({ page }) => {
    await login(page);
    await page.getByTestId(`node-${COLLECTION}`).click();
    await page.getByTestId('node-ApiKey Header Req').click();

    await page.getByTestId('request-url-input').fill('http://localhost:12345/echo');
    await page.getByTestId('req-tab-authorization').click();
    await page.getByTestId('auth-type-select').selectOption('apikey');
    await page.getByTestId('auth-apikey-key').fill('X-Api-Key');
    await page.getByTestId('auth-apikey-value').fill('secret-key-value');
    await expect(page.getByTestId('auth-apikey-in-header')).toBeChecked();
    await saveRequest(page);

    await reloadAndOpen(page, 'ApiKey Header Req');
    await expect(page.getByTestId('auth-type-select')).toHaveValue('apikey');
    await expect(page.getByTestId('auth-apikey-key')).toHaveValue('X-Api-Key');
    await expect(page.getByTestId('auth-apikey-value')).toHaveValue('secret-key-value');
    // UX-G9: masked until the eye is pressed.
    await expect(page.getByTestId('auth-apikey-value')).toHaveAttribute('type', 'password');
    await page.getByRole('button', { name: 'Show API key value' }).click();
    await expect(page.getByTestId('auth-apikey-value')).toHaveAttribute('type', 'text');

    await page.route('**/echo', (route) => route.fulfill({ status: 200, body: 'ok' }));
    const sent = page.waitForRequest((r) => r.url().includes('/echo'));
    await page.getByTestId('request-send-btn').click();
    expect((await sent).headers()['x-api-key']).toBe('secret-key-value');
  });

  test('API key in the query string persists and lands in the URL', async ({ page }) => {
    await login(page);
    await page.getByTestId(`node-${COLLECTION}`).click();
    await page.getByTestId('node-ApiKey Query Req').click();

    await page.getByTestId('request-url-input').fill('http://localhost:12345/echo');
    await page.getByTestId('req-tab-authorization').click();
    await page.getByTestId('auth-type-select').selectOption('apikey');
    await page.getByTestId('auth-apikey-key').fill('access_token');
    await page.getByTestId('auth-apikey-value').fill('query-token-123');
    await page.getByTestId('auth-apikey-in-query').check();
    await saveRequest(page);

    await reloadAndOpen(page, 'ApiKey Query Req');
    await expect(page.getByTestId('auth-apikey-key')).toHaveValue('access_token');
    // The radio choice has to survive too, not just the key/value pair.
    await expect(page.getByTestId('auth-apikey-in-query')).toBeChecked();

    await page.route('**/echo**', (route) => route.fulfill({ status: 200, body: 'ok' }));
    const sent = page.waitForRequest((r) => r.url().includes('/echo'));
    await page.getByTestId('request-send-btn').click();
    const req = await sent;
    expect(req.url()).toContain('access_token=query-token-123');
    // A query-placed key must not also go out as a header.
    expect(req.headers()['access_token']).toBeUndefined();
  });

  test('OAuth 2.0 token persists and is sent as a bearer header', async ({ page }) => {
    await login(page);
    await page.getByTestId(`node-${COLLECTION}`).click();
    await page.getByTestId('node-OAuth Req').click();

    await page.getByTestId('request-url-input').fill('http://localhost:12345/echo');
    await page.getByTestId('req-tab-authorization').click();
    await page.getByTestId('auth-type-select').selectOption('oauth2');
    await page.getByTestId('auth-oauth2-token').fill('oauth-access-token');
    await saveRequest(page);

    await reloadAndOpen(page, 'OAuth Req');
    await expect(page.getByTestId('auth-type-select')).toHaveValue('oauth2');
    await expect(page.getByTestId('auth-oauth2-token')).toHaveValue('oauth-access-token');
    await expect(page.getByTestId('auth-oauth2-token')).toHaveAttribute('type', 'password');

    await page.route('**/echo', (route) => route.fulfill({ status: 200, body: 'ok' }));
    const sent = page.waitForRequest((r) => r.url().includes('/echo'));
    await page.getByTestId('request-send-btn').click();
    expect((await sent).headers()['authorization']).toBe('Bearer oauth-access-token');
  });

  test('collection auth persists through a reload', async ({ page }) => {
    await login(page);
    await expect(page.getByTestId(`node-${COLLECTION}`)).toBeVisible();

    await openMenu(page, COLLECTION);
    await page.getByTestId('action-menu-edit-settings').click();
    await page.getByTestId('group-edit-auth-tab').click();
    // A collection has no parent, so Inherit isn't offered there.
    await expect(page.getByTestId('group-auth-editor').getByRole('option', { name: /Inherit/ })).toHaveCount(0);

    await page.getByTestId('auth-type-select').selectOption('bearer');
    await page.getByTestId('auth-bearer-token').fill('collection-level-token');
    // Wait for the save to land: reloading mid-request would abort it.
    const saved = page.waitForResponse(r => r.request().method() !== 'GET' && r.url().includes('/collections/'));
    await page.getByTestId('group-edit-save-btn').click();
    await saved;

    // Straight after a reload — this is the half that never existed before
    // migration 015, so the value had nowhere to be stored.
    await page.reload();
    await expect(page.getByTestId(`node-${COLLECTION}`)).toBeVisible();
    await openMenu(page, COLLECTION);
    await page.getByTestId('action-menu-edit-settings').click();
    await page.getByTestId('group-edit-auth-tab').click();
    await expect(page.getByTestId('auth-type-select')).toHaveValue('bearer');
    await expect(page.getByTestId('auth-bearer-token')).toHaveValue('collection-level-token');
    await page.keyboard.press('Escape');
  });

  // EXPLORE-R2-AUTH: a request added in the tree was "No auth", so the collection's Bearer was silently not sent.
  test('a new request starts as Inherit auth from parent, like in Postman', async ({ page }) => {
    await registerUser(page, 'inhdef');
    const ws = await (await page.request.get('/api/workspaces')).json();
    const list = Array.isArray(ws) ? ws : ws.workspaces;
    const wsId = (list.find((w: any) => w.isPersonal) ?? list[0])._id;
    const col = await (await page.request.post(`/api/workspaces/${wsId}/collections`, { data: { name: 'Inh Default' } })).json();
    const created = await page.request.post(`/api/collections/${col._id}/requests`, { data: { name: 'Fresh', method: 'GET', url: '' } });
    expect((await created.json()).auth).toEqual({ type: 'inherit' });
    // An explicit choice is kept.
    const none = await page.request.post(`/api/collections/${col._id}/requests`, { data: { name: 'Bare', method: 'GET', url: '', auth: { type: 'none' } } });
    expect((await none.json()).auth).toEqual({ type: 'none' });
    await page.goto('/');
    await page.getByTestId('new-tab-btn').click();
    await page.getByTestId('req-tab-authorization').click();
    await expect(page.getByTestId('auth-type-select')).toHaveValue('inherit');
  });

  test('a request set to inherit sends the collection auth', async ({ page }) => {
    await login(page);
    await reloadAndOpen(page, 'Inherit Req');

    await page.getByTestId('auth-type-select').selectOption('inherit');
    await expect(page.getByTestId('req-tab-authorization')).toBeVisible();
    await page.getByTestId('request-url-input').fill('http://localhost:12345/echo');
    await saveRequest(page);

    await reloadAndOpen(page, 'Inherit Req');
    await expect(page.getByTestId('auth-type-select')).toHaveValue('inherit');

    await page.route('**/echo', (route) => route.fulfill({ status: 200, body: 'ok' }));
    const sent = page.waitForRequest((r) => r.url().includes('/echo'));
    await page.getByTestId('request-send-btn').click();
    // Inherited from the collection, two levels up through the folder.
    expect((await sent).headers()['authorization']).toBe('Bearer collection-level-token');
  });

  test('a folder auth overrides the collection it sits in', async ({ page }) => {
    await login(page);
    await page.getByTestId(`node-${COLLECTION}`).click();
    await expect(page.getByTestId(`node-${FOLDER}`)).toBeVisible();

    await openMenu(page, FOLDER);
    await page.getByTestId('action-menu-edit-settings').click();
    // Folders have no Variables tab, so Authorization is the first one.
    await expect(page.getByTestId('group-edit-variables-tab')).toBeHidden();
    await page.getByTestId('group-edit-auth-tab').click();
    await page.getByTestId('auth-type-select').selectOption('basic');
    await page.getByTestId('auth-basic-username').fill('folderuser');
    await page.getByTestId('auth-basic-password').fill('folderpass');
    // Wait for the save to land: reloading mid-request would abort it.
    const saved = page.waitForResponse(r => r.request().method() !== 'GET' && r.url().includes('/folders/'));
    await page.getByTestId('group-edit-save-btn').click();
    await saved;

    await reloadAndOpen(page, 'Inherit Req');
    await expect(page.getByTestId('auth-type-select')).toHaveValue('inherit');

    await page.route('**/echo', (route) => route.fulfill({ status: 200, body: 'ok' }));
    const sent = page.waitForRequest((r) => r.url().includes('/echo'));
    await page.getByTestId('request-send-btn').click();
    // The folder is the nearer ancestor, so Basic wins over the collection's
    // Bearer.
    expect((await sent).headers()['authorization'])
      .toBe('Basic ' + Buffer.from('folderuser:folderpass').toString('base64'));
  });
});

test.describe('Auth tokens (mock server)', () => {
  // the file-level allow list is for the other describes; these tests run strict
  test.use({ allowFpErrors: [] });

  let seq = 0;
  const uniq = (p: string) => `${p}_${Date.now()}_${seq++}_${Math.floor(Math.random() * 1e5)}`;
  const ip = () => `10.${150 + (seq % 50)}.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250) + 1}`;

  type Seen = { url: string; method: string; headers: Record<string, string>; body: string | null };

  /** Routes https://mock.test/** (answers CORS too) and records what the browser actually sent. */
  async function mockServer(page: Page, respond?: (url: URL) => { status?: number; contentType?: string; body: string | Buffer; headers?: Record<string, string> }) {
    const seen: Seen[] = [];
    const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*', 'access-control-expose-headers': '*' };
    await page.route('https://mock.test/**', async (route) => {
      const r = route.request();
      if (r.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
      seen.push({ url: r.url(), method: r.method(), headers: r.headers(), body: r.postData() });
      const out = respond ? respond(new URL(r.url())) : { body: '{"ok":true}' };
      return route.fulfill({ status: out.status ?? 200, contentType: out.contentType ?? 'application/json', body: out.body, headers: { ...cors, ...(out.headers || {}) } });
    });
    return seen;
  }

  async function scene(page: Page, opts: { request: Record<string, unknown>; env?: Array<Record<string, unknown>>; reqName?: string }) {
    await registerUser(page, 'efgi');
    const wsList = await (await page.request.get('/api/workspaces')).json();
    const list = Array.isArray(wsList) ? wsList : wsList.workspaces;
    const ws = list.find((w: any) => w.isPersonal) ?? list[0];
    const wsId = ws.id ?? ws._id;
    const col = await (await page.request.post(`/api/workspaces/${wsId}/collections`, { data: { name: 'Col' } })).json();
    const colId = col.id ?? col._id;
    const reqName = opts.reqName ?? 'Req';
    const r = await page.request.post(`/api/collections/${colId}/requests`, { data: { name: reqName, method: 'GET', url: 'https://mock.test/x', ...opts.request } });
    expect(r.ok(), 'create request ' + (await r.text())).toBeTruthy();
    if (opts.env) {
      const e = await page.request.post(`/api/workspaces/${wsId}/environments`, { data: { name: 'EnvA', variables: opts.env } });
      expect(e.ok()).toBeTruthy();
    }
    await page.reload();
    await expect(page.getByTestId('workspace-select')).toBeVisible();
    await page.getByTestId('node-Col').click();
    await page.getByTestId(`node-${reqName}`).click();
    if (opts.env) await pickOption(page, 'env-select', 'EnvA');
    return { wsId, colId };
  }

  const v = (key: string, val: string, extra: Record<string, unknown> = {}) => ({ key, value: val, initialValue: val, currentValue: val, enabled: true, ...extra });
  const send = async (page: Page) => { await page.getByTestId('request-send-btn').click(); };
  const status = (page: Page) => page.getByTestId('response-status');

  async function anon(): Promise<APIRequestContext> {
    return pwRequest.newContext({ baseURL: API_URL, extraHTTPHeaders: { 'X-Forwarded-For': ip() } });
  }
  async function newUser(prefix: string) {
    const email = `${uniq(prefix)}@example.com`;
    const ctx = await anon();
    const res = await registerApi(ctx, { name: 'QA', email, password: 'password123' });
    expect(res.status()).toBe(201);
    return { ctx, email };
  }

  test.describe('E — auth tokens', () => {
    test('[E1.1] bearer token resolves {{token}} from the environment; an empty token sends no header', async ({ page }) => {
      const seen = await mockServer(page);
      await scene(page, { request: { auth: { type: 'bearer', bearer: { token: '{{tok}}' } } }, env: [v('tok', 'abc123')] });
      await send(page);
      await expect(status(page)).toContainText('200');
      expect(seen.at(-1)!.headers['authorization']).toBe('Bearer abc123');
      await page.getByTestId('req-tab-authorization').click();
      await page.getByTestId('auth-bearer-token').fill('');
      await send(page);
      await expect.poll(() => seen.length).toBe(2);
      expect(seen.at(-1)!.headers['authorization']).toBeUndefined();
    });

    test('[E4.2] a custom bearer prefix is sent in the Authorization header', async ({ page }) => {
      const seen = await mockServer(page);
      await scene(page, { request: { auth: { type: 'bearer', bearer: { token: 'tk', prefix: 'Token' } } } });
      await send(page);
      await expect(status(page)).toContainText('200');
      expect(seen.at(-1)!.headers['authorization']).toBe('Token tk');
    });

    test('[UX-1230-14] a {{variable}} token is readable, offers variables, and switching keeps the caret; [UX-1230-34] dot', async ({ page }) => {
      await scene(page, { request: { auth: { type: 'inherit' } }, env: [v('tok', 'abc123')] });
      // Nothing above sets auth: no dot.
      await expect(page.getByTestId('req-tab-authorization').getByRole('img')).toHaveCount(0);
      await page.getByTestId('req-tab-authorization').click();
      await page.getByTestId('auth-type-select').selectOption('bearer');
      await expect(page.getByTestId('req-tab-authorization').getByRole('img')).toHaveCount(1);
      const token = page.getByTestId('auth-bearer-token');
      await expect(token).toHaveAttribute('type', 'password');
      await token.pressSequentially('a{{to');
      await expect(token).toHaveAttribute('type', 'text');
      await expect(page.getByRole('option', { name: '{{tok}}' })).toBeVisible();
      await page.keyboard.press('Enter');
      await page.keyboard.type('z');
      await expect(token).toHaveValue('a{{tok}}z');
    });

    test('[UX-1230-12] a {{variable}} token of an unsaved tab is still there in another window', async ({ page }) => {
      test.skip(process.env.REQSPACE_TARGET === 'electron', 'Playwright cannot open a second page in the desktop app');
      await scene(page, { request: {} });
      await page.getByTestId('new-tab-btn').click();
      await page.getByTestId('req-tab-authorization').click();
      await page.getByTestId('auth-type-select').selectOption('bearer');
      await page.getByTestId('auth-bearer-token').fill('{{token}}');
      const other = await page.context().newPage();
      // The first window writes its tabs after a short pause.
      await page.waitForTimeout(1500);
      await other.goto('/');
      await other.getByTestId('req-tab-authorization').click();
      await expect(other.getByTestId('auth-bearer-token')).toHaveValue('{{token}}');
      await other.close();
    });

    test('NTLM is not offered as an auth type (it is not implemented)', async ({ page }) => {
      await scene(page, { request: { auth: { type: 'none' } } });
      await page.getByTestId('req-tab-authorization').click();
      const values = await page.getByTestId('auth-type-select').locator('option').evaluateAll(opts => opts.map(o => (o as HTMLOptionElement).value));
      expect(values).not.toContain('ntlm');
    });

    test('a saved NTLM auth shows an unsupported note and keeps its type', async ({ page }) => {
      await scene(page, { request: { auth: { type: 'ntlm', ntlm: { username: 'alice', domain: 'CORP' } } } });
      await page.getByTestId('req-tab-authorization').click();
      await expect(page.getByTestId('auth-ntlm-unsupported')).toContainText('NTLM authentication is not supported. Choose another auth type.');
      await expect(page.getByTestId('auth-type-select')).toHaveValue('ntlm');
    });

    test('[WS-SECURITY] the header is added to the SOAP message on send, the body stays, and the sent message can be seen', async ({ page }) => {
      const fault = '<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"><s:Body><s:Fault><faultcode>wsse:FailedAuthentication</faultcode></s:Fault></s:Body></s:Envelope>';
      const seen = await mockServer(page, () => ({ status: 500, contentType: 'text/xml', body: fault }));
      const raw = '<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"><s:Body><a/></s:Body></s:Envelope>';
      await scene(page, { request: { method: 'POST', auth: { type: 'none' }, body: { mode: 'raw', rawLanguage: 'xml', raw } } });
      await page.getByTestId('req-tab-authorization').click();
      await page.getByTestId('auth-type-select').selectOption('wsse');
      await expect(page.getByTestId('wsse-cannot')).toContainText('no username is set');
      await page.getByTestId('auth-wsse-username').fill('acme');
      await page.getByTestId('auth-wsse-password').fill('topsecret');
      await expect(page.getByTestId('wsse-preview')).toContainText('Example of what will be added');
      await expect(page.getByTestId('wsse-preview-xml')).not.toContainText('topsecret');
      await send(page);
      await expect(status(page)).toContainText('500');
      expect(seen.at(-1)!.body).toContain('<wsse:Username>acme</wsse:Username>');
      expect(seen.at(-1)!.body).toContain('topsecret</wsse:Password>');
      expect(seen.at(-1)!.body).toContain('<s:Body><a/></s:Body>');
      await expect(page.getByTestId('wsse-fault-hint')).toContainText('did not accept the WS-Security sign-in');
      await expect(page.getByTestId('wsse-preview')).toContainText('Sent at');
      await page.getByTestId('response-sent-message').click();
      await expect(page.getByTestId('wsse-full-message')).toContainText('wsse:UsernameToken');
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('wsse-message-dialog')).toHaveCount(0);
      await page.getByTestId('req-tab-body').click();
      await expect(page.getByTestId('body-wsse-note')).toContainText('A WS-Security header is added to this message when you send.');
    });

    test('the browser never fills or offers to save logins in auth fields; the sign-in page still lets it', async ({ page }) => {
      await scene(page, { request: { auth: { type: 'basic', basic: { username: 'u', password: 'p' } } } });
      await page.getByTestId('req-tab-authorization').click();
      // Browsers ignore autocomplete="off" on password fields; one-time-code keeps the password manager out.
      await expect(page.getByTestId('auth-basic-username')).toHaveAttribute('autocomplete', 'off');
      await expect(page.getByTestId('auth-basic-password')).toHaveAttribute('autocomplete', 'one-time-code');
      await page.getByRole('button', { name: 'Show password' }).click();
      // Still a password field to Chrome: with "off" here it offers to save what is typed while the value shows.
      await expect(page.getByTestId('auth-basic-password')).toHaveAttribute('type', 'text');
      await expect(page.getByTestId('auth-basic-password')).toHaveAttribute('autocomplete', 'one-time-code');
      await page.getByRole('button', { name: 'Hide password' }).click();
      await expect(page.getByTestId('auth-basic-password')).toHaveAttribute('autocomplete', 'one-time-code');

      await page.context().clearCookies();
      await page.goto('/login');
      await expect(page.getByTestId('login-password')).toHaveAttribute('autocomplete', /current-password|new-password/);
    });
  });

});
