import { test, expect } from '../fixtures';
import { fileVar, mockServer, scene } from '../scene';
import { selectWorkspace, activeWorkspaceId, expectWorkspaceListed, openNewWorkspace, expandNode, openEmailForm } from '../helpers';

test.describe('Request Operations', () => {
  test.describe.configure({ mode: 'serial' });

  // Unique per run: the live server accumulates workspaces/collections across
  // every spec file in the full suite, so a fixed name would collide.
  const WORKSPACE_NAME = `Request Workspace ${Date.now()}`;
  let workspaceId = '';

  test.beforeEach(async ({ page }) => {
    // Each test gets a fresh browser context — there's no session left over
    // from the previous test, so every test has to log in for itself.
    await page.goto('/login');
    await openEmailForm(page);
    await page.getByTestId('login-email').fill('admin');
    await page.getByTestId('login-password').fill('admin123456');
    await page.getByTestId('login-submit').click();
    await expect(page).toHaveURL(/.*\/$/);
  });

  test('Login and create workspace', async ({ page }) => {
    // Custom in-app modal, not a native dialog
    await openNewWorkspace(page);
    await page.getByTestId('prompt-input').fill(WORKSPACE_NAME);
    await page.getByTestId('prompt-submit').click();
    await expectWorkspaceListed(page, WORKSPACE_NAME);
    workspaceId = await activeWorkspaceId(page);

    // Every later test in this file saves a request — create the target
    // collection once, up front, via the sidebar. The Save modal itself
    // can't create one (its list just says "No collections found" when
    // empty and the submit button stays disabled), and it can't be created
    // "inline" during save either since the modal overlay blocks the sidebar.
    await page.getByTestId('new-collection-empty-btn').click();
    await page.getByTestId('prompt-input').fill('Test Collection');
    await page.getByTestId('prompt-input').press('Enter');
    await expect(page.getByTestId('node-Test Collection')).toBeVisible();
  });

  test('Create a GET request, add headers and query params', async ({ page }) => {
    await selectWorkspace(page, workspaceId);
    await expect(page.getByTestId('node-Test Collection')).toBeVisible();
    await page.getByTestId('new-tab-btn').click();

    // Fill URL
    await page.getByTestId('request-url-input').fill('https://httpbin.org/get');

    // Method should be GET by default

    // Add Query Params (it is in the Params tab which is open by default)
    await page.getByTestId('kv-key-0').fill('myparam');
    await page.getByTestId('kv-val-0').fill('myvalue');

    // Add Headers
    await page.getByTestId('req-tab-headers').click();
    await page.getByTestId('kv-key-0').fill('X-My-Header');
    await page.getByTestId('kv-val-0').fill('headerValue');

    // Save. The Test Collection created in the previous test already exists
    // and gets auto-selected by the modal, so this is just name + submit.
    await page.getByTestId('request-save-btn').click();
    await page.getByTestId('save-req-name-input').fill('My GET Request');
    await page.getByTestId('save-req-submit-btn').locator('xpath=ancestor::form').getByRole('button', { name: 'Test Collection', exact: true }).click(); // nothing is preselected (EXPLORE-R3-SAVEPICK)
    await page.getByTestId('save-req-submit-btn').click();
    await expect(page.getByTestId('save-req-name-input')).toBeHidden();
    // Save opens the collection. Clicking the row toggles it shut.
    await expect(page.getByTestId('node-My GET Request')).toBeVisible();
  });

  test('Create a POST request with JSON body, save and send', async ({ page }) => {
    await selectWorkspace(page, workspaceId);
    await expect(page.getByTestId('node-Test Collection')).toBeVisible();

    // Create a new request tab
    await page.getByTestId('new-tab-btn').click();

    // Select Method
    await page.getByTestId('method-select').selectOption('POST');

    // Fill URL
    await page.getByTestId('request-url-input').fill('https://httpbin.org/post');

    // Select Body tab
    await page.getByTestId('req-tab-body').click();

    // Select raw
    await page.getByTestId('body-mode-raw').click();

    // Click inside Monaco editor and type
    await page.getByTestId('monaco-editor-container').locator('.monaco-editor').first().click();
    await page.keyboard.type('{"test": "data"}');

    // Send
    await page.getByTestId('request-send-btn').click();

    // Real HTTP/2 responses (as httpbin.org serves) have no reason phrase.
    await expect(page.getByTestId('response-status')).toContainText('200', { timeout: 10000 });
  });

  test('Bearer auth persists and resolves after save+reload', async ({ page }) => {
    await selectWorkspace(page, workspaceId);
    await expect(page.getByTestId('node-Test Collection')).toBeVisible();
    await page.getByTestId('new-tab-btn').click();
    await page.getByTestId('request-url-input').fill('http://localhost:12345/echo');

    await page.getByTestId('req-tab-authorization').click();
    await page.getByTestId('auth-type-select').selectOption('bearer');
    await page.getByTestId('auth-bearer-token').fill('my-super-secret-token');

    await page.getByTestId('request-save-btn').click();
    await page.getByTestId('save-req-name-input').fill('Bearer Test');
    await page.getByTestId('save-req-submit-btn').locator('xpath=ancestor::form').getByRole('button', { name: 'Test Collection', exact: true }).click(); // nothing is preselected (EXPLORE-R3-SAVEPICK)
    await page.getByTestId('save-req-submit-btn').click();
    await expect(page.getByTestId('dirty-indicator')).not.toBeVisible();

    await page.reload();
    await selectWorkspace(page, workspaceId);
    await expect(page.getByTestId('node-Test Collection')).toBeVisible();
    await expandNode(page, 'Test Collection');
    await page.getByTestId('node-Bearer Test').click();

    await page.getByTestId('req-tab-authorization').click();
    await expect(page.getByTestId('auth-type-select')).toHaveValue('bearer');
    await expect(page.getByTestId('auth-bearer-token')).toHaveValue('my-super-secret-token');

    const requestPromise = page.waitForRequest(req => req.url().includes('/echo'));
    await page.route('**/echo', route => route.fulfill({ status: 200, body: 'ok' }));
    await page.getByTestId('request-send-btn').click();
    const req = await requestPromise;
    expect(req.headers()['authorization']).toBe('Bearer my-super-secret-token');
  });

  test('Basic auth persists and resolves after save+reload', async ({ page }) => {
    await selectWorkspace(page, workspaceId);
    await expect(page.getByTestId('node-Test Collection')).toBeVisible();
    await page.getByTestId('new-tab-btn').click();
    await page.getByTestId('request-url-input').fill('http://localhost:12345/echo');

    await page.getByTestId('req-tab-authorization').click();
    await page.getByTestId('auth-type-select').selectOption('basic');
    await page.getByTestId('auth-basic-username').fill('admin');
    await page.getByTestId('auth-basic-password').fill('password123');

    await page.getByTestId('request-save-btn').click();
    await page.getByTestId('save-req-name-input').fill('Basic Test');
    await page.getByTestId('save-req-submit-btn').locator('xpath=ancestor::form').getByRole('button', { name: 'Test Collection', exact: true }).click(); // nothing is preselected (EXPLORE-R3-SAVEPICK)
    await page.getByTestId('save-req-submit-btn').click();
    await expect(page.getByTestId('dirty-indicator')).not.toBeVisible();

    await page.reload();
    await selectWorkspace(page, workspaceId);
    await expect(page.getByTestId('node-Test Collection')).toBeVisible();
    await expandNode(page, 'Test Collection');
    await page.getByTestId('node-Basic Test').click();

    await page.getByTestId('req-tab-authorization').click();
    await expect(page.getByTestId('auth-type-select')).toHaveValue('basic');
    await expect(page.getByTestId('auth-basic-username')).toHaveValue('admin');
    await expect(page.getByTestId('auth-basic-password')).toHaveValue('password123');

    const requestPromise = page.waitForRequest(req => req.url().includes('/echo'));
    await page.route('**/echo', route => route.fulfill({ status: 200, body: 'ok' }));
    await page.getByTestId('request-send-btn').click();
    const req = await requestPromise;
    const authHeader = req.headers()['authorization'];
    expect(authHeader).toBe('Basic YWRtaW46cGFzc3dvcmQxMjM=');
  });

  test('Auth header and request body are both sent', async ({ page }) => {
    await selectWorkspace(page, workspaceId);
    await expect(page.getByTestId('node-Test Collection')).toBeVisible();
    await page.getByTestId('new-tab-btn').click();
    await page.getByTestId('method-select').selectOption('POST');
    await page.getByTestId('request-url-input').fill('http://localhost:12345/echo');

    await page.getByTestId('req-tab-authorization').click();
    await page.getByTestId('auth-type-select').selectOption('bearer');
    await page.getByTestId('auth-bearer-token').fill('my-super-secret-token');

    await page.getByTestId('req-tab-body').click();
    await page.getByTestId('body-mode-urlencoded').click();
    await page.getByTestId('kv-key-0').fill('urlField');
    await page.getByTestId('kv-val-0').fill('urlValue');

    const urlencodedPromise = page.waitForRequest(req => req.url().includes('/echo') && req.method() === 'POST');
    await page.route('**/echo', route => route.fulfill({ status: 200, body: 'ok' }));
    await page.getByTestId('request-send-btn').click();
    const urlencoded = await urlencodedPromise;
    expect(urlencoded.headers()['authorization']).toBe('Bearer my-super-secret-token');
    expect(urlencoded.headers()['content-type']).toContain('application/x-www-form-urlencoded');
    expect(urlencoded.postData()).toContain('urlField=urlValue');

    await page.getByTestId('new-tab-btn').click();
    await page.getByTestId('method-select').selectOption('POST');
    await page.getByTestId('request-url-input').fill('http://localhost:12345/echo');

    await page.getByTestId('req-tab-authorization').click();
    await page.getByTestId('auth-type-select').selectOption('basic');
    await page.getByTestId('auth-basic-username').fill('admin');
    await page.getByTestId('auth-basic-password').fill('password123');

    await page.getByTestId('req-tab-body').click();
    await page.getByTestId('body-mode-form-data').click();
    await page.getByTestId('kv-key-0').fill('formField');
    await page.getByTestId('kv-val-0').fill('formValue');

    const formPromise = page.waitForRequest(req => req.url().includes('/echo') && (req.headers()['content-type'] || '').includes('multipart/form-data'));
    await page.getByTestId('request-send-btn').click();
    const form = await formPromise;
    expect(form.headers()['authorization']).toBe('Basic YWRtaW46cGFzc3dvcmQxMjM=');
    expect(form.headers()['content-type']).toContain('multipart/form-data');
    expect(form.postData()).toContain('formField');
    expect(form.postData()).toContain('formValue');
  });

  test('Raw JSON body persists after save+reload and is sent as the request body', async ({ page }) => {
    await selectWorkspace(page, workspaceId);
    await expect(page.getByTestId('node-Test Collection')).toBeVisible();
    await page.getByTestId('new-tab-btn').click();
    await page.getByTestId('method-select').selectOption('POST');
    await page.getByTestId('request-url-input').fill('http://localhost:12345/echo');

    await page.getByTestId('req-tab-body').click();
    await page.getByTestId('body-mode-raw').click();
    await page.getByTestId('body-raw-language-select').selectOption('json');
    await page.getByTestId('monaco-editor-container').locator('.monaco-editor').first().click();
    await page.keyboard.type('{"mykey":"myval"}');

    await page.getByTestId('request-save-btn').click();
    await page.getByTestId('save-req-name-input').fill('JSON Test');
    await page.getByTestId('save-req-submit-btn').locator('xpath=ancestor::form').getByRole('button', { name: 'Test Collection', exact: true }).click(); // nothing is preselected (EXPLORE-R3-SAVEPICK)
    await page.getByTestId('save-req-submit-btn').click();
    await expect(page.getByTestId('dirty-indicator')).not.toBeVisible();

    await page.reload();
    await selectWorkspace(page, workspaceId);
    await expect(page.getByTestId('node-Test Collection')).toBeVisible();
    await expandNode(page, 'Test Collection');
    await page.getByTestId('node-JSON Test').click();

    await page.getByTestId('req-tab-body').click();
    await expect(page.getByTestId('body-raw-language-select')).toHaveValue('json');
    await expect(page.getByTestId('monaco-editor-container')).toContainText('"mykey"');

    const requestPromise = page.waitForRequest(req => req.url().includes('/echo'));
    await page.route('**/echo', route => route.fulfill({ status: 200, body: 'ok' }));
    await page.getByTestId('request-send-btn').click();
    const req = await requestPromise;
    expect(req.postData()).toContain('"mykey"');
    expect(req.headers()['content-type']).toContain('application/json');
  });

  test('Form-data body persists and sends multipart fields correctly', async ({ page }) => {
    await selectWorkspace(page, workspaceId);
    await expect(page.getByTestId('node-Test Collection')).toBeVisible();
    await page.getByTestId('new-tab-btn').click();
    await page.getByTestId('method-select').selectOption('POST');
    await page.getByTestId('request-url-input').fill('http://localhost:12345/echo');

    await page.getByTestId('req-tab-body').click();
    await page.getByTestId('body-mode-form-data').click();
    await page.getByTestId('kv-key-0').fill('formField');
    await page.getByTestId('kv-val-0').fill('formValue');

    await page.getByTestId('request-save-btn').click();
    await page.getByTestId('save-req-name-input').fill('Form Test');
    await page.getByTestId('save-req-submit-btn').locator('xpath=ancestor::form').getByRole('button', { name: 'Test Collection', exact: true }).click(); // nothing is preselected (EXPLORE-R3-SAVEPICK)
    await page.getByTestId('save-req-submit-btn').click();
    await expect(page.getByTestId('dirty-indicator')).not.toBeVisible();

    await page.reload();
    await selectWorkspace(page, workspaceId);
    await expect(page.getByTestId('node-Test Collection')).toBeVisible();
    await expandNode(page, 'Test Collection');
    await page.getByTestId('node-Form Test').click();

    await page.getByTestId('req-tab-body').click();
    await expect(page.getByTestId('kv-key-0')).toHaveValue('formField');
    await expect(page.getByTestId('kv-val-0')).toHaveValue('formValue');

    const requestPromise = page.waitForRequest(req => req.url().includes('/echo'));
    await page.route('**/echo', route => route.fulfill({ status: 200, body: 'ok' }));
    await page.getByTestId('request-send-btn').click();
    const req = await requestPromise;
    expect(req.headers()['content-type']).toContain('multipart/form-data');
    expect(req.postData()).toContain('formField');
    expect(req.postData()).toContain('formValue');
  });

  test('URL-encoded body persists and sends as application/x-www-form-urlencoded', async ({ page }) => {
    await selectWorkspace(page, workspaceId);
    await expect(page.getByTestId('node-Test Collection')).toBeVisible();
    await page.getByTestId('new-tab-btn').click();
    await page.getByTestId('method-select').selectOption('POST');
    await page.getByTestId('request-url-input').fill('http://localhost:12345/echo');

    await page.getByTestId('req-tab-body').click();
    await page.getByTestId('body-mode-urlencoded').click();
    await page.getByTestId('kv-key-0').fill('urlField');
    await page.getByTestId('kv-val-0').fill('urlValue');

    await page.getByTestId('request-save-btn').click();
    await page.getByTestId('save-req-name-input').fill('UrlEncoded Test');
    await page.getByTestId('save-req-submit-btn').locator('xpath=ancestor::form').getByRole('button', { name: 'Test Collection', exact: true }).click(); // nothing is preselected (EXPLORE-R3-SAVEPICK)
    await page.getByTestId('save-req-submit-btn').click();
    await expect(page.getByTestId('dirty-indicator')).not.toBeVisible();

    await page.reload();
    await selectWorkspace(page, workspaceId);
    await expect(page.getByTestId('node-Test Collection')).toBeVisible();
    await expandNode(page, 'Test Collection');
    await page.getByTestId('node-UrlEncoded Test').click();

    await page.getByTestId('req-tab-body').click();
    await expect(page.getByTestId('kv-key-0')).toHaveValue('urlField');
    await expect(page.getByTestId('kv-val-0')).toHaveValue('urlValue');

    const requestPromise = page.waitForRequest(req => req.url().includes('/echo'));
    await page.route('**/echo', route => route.fulfill({ status: 200, body: 'ok' }));
    await page.getByTestId('request-send-btn').click();
    const req = await requestPromise;
    expect(req.headers()['content-type']).toContain('application/x-www-form-urlencoded');
    expect(req.postData()).toContain('urlField=urlValue');
  });

  test('Dirty state indicators and undo/redo', async ({ page }) => {
    await selectWorkspace(page, workspaceId);
    await expect(page.getByTestId('node-Test Collection')).toBeVisible();
    await page.getByTestId('new-tab-btn').click();

    // Fill URL to trigger dirty state
    await page.getByTestId('request-url-input').fill('https://httpbin.org/get');

    // Check dirty indicator is visible
    await expect(page.getByTestId('dirty-indicator')).toBeVisible();

    // Save request to clear dirty state
    await page.getByTestId('request-save-btn').click();
    await page.getByTestId('save-req-name-input').fill('Dirty Test Request');
    await page.getByTestId('save-req-submit-btn').locator('xpath=ancestor::form').getByRole('button', { name: 'Test Collection', exact: true }).click(); // nothing is preselected (EXPLORE-R3-SAVEPICK)
    await page.getByTestId('save-req-submit-btn').click();

    // Dirty indicator should be gone after save
    await expect(page.getByTestId('dirty-indicator')).not.toBeVisible();

    // Make another change to test undo/redo. Edits within 500ms of each
    // other are coalesced (deliberately, so continuous typing doesn't spam
    // the undo stack) — wait past that window so this edit's pre-change
    // state ("/get") actually gets pushed and is there to undo back to.
    await page.waitForTimeout(600);
    await page.getByTestId('request-url-input').fill('https://httpbin.org/post');
    await expect(page.getByTestId('dirty-indicator')).toBeVisible();

    // Test Undo
    const modifier = process.platform === 'darwin' ? 'Meta' : 'Control';
    await page.keyboard.press(`${modifier}+Z`);
    await expect(page.getByTestId('request-url-input')).toHaveValue('https://httpbin.org/get');

    // Test Redo
    await page.keyboard.press(`${modifier}+Shift+Z`);
    await expect(page.getByTestId('request-url-input')).toHaveValue('https://httpbin.org/post');
  });

  test('Ctrl+Z undoes typing in the URL and a param edit made from the Params table', async ({ page }) => {
    await selectWorkspace(page, workspaceId);
    await page.getByTestId('new-tab-btn').click();
    const url = page.getByTestId('request-url-input');
    const modifier = process.platform === 'darwin' ? 'Meta' : 'Control';

    await url.click();
    await url.pressSequentially('https://httpbin.org/get?a=1', { delay: 30 });
    await page.waitForTimeout(600);
    await url.pressSequentially('&b=2', { delay: 30 });
    await expect(url).toHaveValue('https://httpbin.org/get?a=1&b=2');

    // focus stays in the URL field: undo must revert the typing
    await page.keyboard.press(`${modifier}+Z`);
    await expect(url).toHaveValue('https://httpbin.org/get?a=1');

    // edit a param value in the table, then undo from inside the table
    await page.waitForTimeout(600);
    await page.getByTestId('kv-val-0').fill('9');
    await expect(url).toHaveValue('https://httpbin.org/get?a=9');
    await page.keyboard.press(`${modifier}+Z`);
    await expect(url).toHaveValue('https://httpbin.org/get?a=1');
  });

  test('Ctrl+Z right after saving still undoes the last URL edit (saving is not an undo step)', async ({ page }) => {
    await selectWorkspace(page, workspaceId);
    await page.getByTestId('new-tab-btn').click();
    const url = page.getByTestId('request-url-input');
    const modifier = process.platform === 'darwin' ? 'Meta' : 'Control';

    await url.fill('https://httpbin.org/get');
    await page.waitForTimeout(600);
    await url.fill('https://httpbin.org/post');
    await page.waitForTimeout(600);
    await page.getByTestId('request-save-btn').click();
    await page.getByTestId('save-req-name-input').fill('Undo After Save');
    await page.getByTestId('save-req-submit-btn').locator('xpath=ancestor::form').getByRole('button', { name: 'Test Collection', exact: true }).click(); // nothing is preselected (EXPLORE-R3-SAVEPICK)
    await page.getByTestId('save-req-submit-btn').click();
    await expect(page.getByTestId('dirty-indicator')).not.toBeVisible();
    await page.waitForTimeout(600);

    await url.click();
    await page.keyboard.press(`${modifier}+Z`);
    await expect(url).toHaveValue('https://httpbin.org/get');
  });
});

test('[FILE-VARS] "Keep it as a variable" on save turns a temporary file into a stored variable, and the request then names it', async ({ page }) => {
  await mockServer(page);
  const { wsId, reqId } = await scene(page, { method: 'POST', body: { mode: 'form-data', formData: [{ key: 'doc', value: '', type: 'file', enabled: true }] } });
  await page.getByTestId('req-tab-body').click();
  await page.getByTestId('kv-file-0').setInputFiles({ name: 'big.txt', mimeType: 'text/plain', buffer: Buffer.alloc(1024 * 1024 + 5, 'b') });
  await expect(page.getByTestId('file-var-chip')).toHaveText('{{temp.big}}');
  await page.getByTestId('request-save-btn').click();
  // One temporary file: the same list dialog, with one row.
  const dialog = page.getByTestId('save-temps-dialog');
  await expect(dialog.getByTestId('save-temps-text')).toContainText('It uses 1 temporary file of this window.');
  await expect(dialog.getByTestId('save-temps-name-0')).toHaveValue('big');
  await expect(dialog.getByTestId('save-temps-without')).toHaveText('Save the request without the file');
  await expect(dialog.getByTestId('save-temps-keep')).toHaveText('Keep 1 as variable and save');
  await dialog.getByTestId('save-temps-keep').click();
  await expect(dialog).toBeHidden({ timeout: 20_000 });
  await expect(page.getByTestId('toast-success').filter({ hasText: 'Req. Kept as variables: {{big}}.' })).toContainText('Saved');
  // The open tab now names the stored variable, and that is what is saved.
  await expect(page.getByTestId('file-var-chip')).toHaveText('{{big}}');
  await expect.poll(async () => (await (await page.request.get(`/api/workspaces/${wsId}/global-environment`)).json()).variables.map((v: any) => [v.key, v.type, v.file?.name])).toEqual([['big', 'file', 'big.txt']]);
  await expect.poll(async () => (await (await page.request.get(`/api/requests/${reqId}`)).json()).body?.formData?.[0]?.var).toBe('big');
  await page.reload();
  await expandNode(page, 'Col');
  await page.getByTestId('node-Req').click();
  await page.getByTestId('req-tab-body').click();
  await expect(page.getByTestId('file-var-from')).toHaveText('From the variable, in Global');
});

// FILE-VARS round 6.2: saving a request that uses several temporary files.
const MB1 = 1024 * 1024;
const threeRows = { mode: 'form-data', formData: ['a', 'b', 'c'].map((key) => ({ key, value: '', type: 'file', enabled: true })) };
const globalsOf = async (page: any, wsId: string) => (await (await page.request.get(`/api/workspaces/${wsId}/global-environment`)).json()).variables.map((v: any) => [v.key, v.file?.name]);
const rowVars = async (page: any, reqId: string) => ((await (await page.request.get(`/api/requests/${reqId}`)).json()).body?.formData ?? []).map((r: any) => r.var);

test('[FILE-VARS] saving with several temporary files lists them all: a bumped name, one left out, one over 6 MB; the kept one becomes a variable', async ({ page }) => {
  await mockServer(page);
  const { wsId, reqId } = await scene(page, { method: 'POST', body: threeRows });
  await fileVar(page, wsId, 'big', Buffer.from('already-there'), { name: 'old.bin' });
  await page.reload();
  await expandNode(page, 'Col');
  await page.getByTestId('node-Req').click();
  await page.getByTestId('req-tab-body').click();
  await page.getByTestId('kv-file-0').setInputFiles({ name: 'big.txt', mimeType: 'text/plain', buffer: Buffer.alloc(MB1 + 5, 'b') });
  await page.getByTestId('kv-file-1').setInputFiles({ name: 'logo.png', mimeType: 'image/png', buffer: Buffer.alloc(MB1 + 7, 'l') });
  await page.getByTestId('kv-file-2').setInputFiles({ name: 'huge.bin', mimeType: 'application/octet-stream', buffer: Buffer.alloc(6 * MB1 + 10, 'h') });
  await expect(page.getByTestId('file-var-chip')).toHaveText(['{{temp.big}}', '{{temp.logo}}', '{{temp.huge}}']);

  await page.getByTestId('request-save-btn').click();
  const dialog = page.getByTestId('save-temps-dialog');
  await expect(dialog).toContainText('Save "Req"?');
  await expect(dialog.getByTestId('save-temps-text')).toHaveText('It uses 3 temporary files of this window. The request keeps their names only: after you close or reload this window the files are gone, and sending shows them as not set.');
  await expect(dialog.getByTestId('save-temps-intro')).toHaveText('Keep the ones you need as variables. They are stored in the workspace (up to 6 MB each), and every request that uses them switches to the new name.');
  // Row 0: Global already has {{big}}, so the name is bumped and the row says why.
  await expect(dialog.getByTestId('save-temps-row-0')).toContainText('{{temp.big}}');
  await expect(dialog.getByTestId('save-temps-row-0')).toContainText('big.txt · 1.0 MB');
  await expect(dialog.getByTestId('save-temps-keep-0')).toBeChecked();
  await expect(dialog.getByTestId('save-temps-name-0')).toHaveValue('big2');
  await expect(dialog.getByTestId('save-temps-scope-0')).toHaveValue('global');
  await expect(dialog.getByTestId('save-temps-bumped-0')).toHaveText('Global already has {{big}}, so this one is named {{big2}}. Type another name if you like.');
  await expect(dialog.getByTestId('save-temps-name-1')).toHaveValue('logo');
  // Row 2 is over 6 MB: it cannot be kept.
  await expect(dialog.getByTestId('save-temps-keep-2')).toBeDisabled();
  await expect(dialog.getByTestId('save-temps-keep-2')).not.toBeChecked();
  await expect(dialog.getByTestId('save-temps-big-2')).toHaveText('Over 6 MB, so it cannot be a variable. Choose the file again each time you open the request.');
  await expect(dialog.getByTestId('save-temps-keep')).toHaveText('Keep 2 as variables and save');
  await expect(dialog.getByTestId('save-temps-without')).toHaveText('Save the request without the files');

  // Two rows with one name: nothing is stored.
  await dialog.getByTestId('save-temps-name-1').fill('big2');
  await dialog.getByTestId('save-temps-keep').click();
  await expect(dialog.getByTestId('save-temps-error-0')).toHaveText('Two files here are named {{big2}} in Global. Choose another name for one of them.');
  await expect(dialog.getByTestId('save-temps-error-1')).toHaveText('Two files here are named {{big2}} in Global. Choose another name for one of them.');
  expect(await globalsOf(page, wsId)).toEqual([['big', 'old.bin']]);

  // Leave the second one out.
  await dialog.getByTestId('save-temps-keep-1').uncheck();
  await expect(dialog.getByTestId('save-temps-left-1')).toHaveText('Not kept: the request keeps the name {{temp.logo}} only.');
  await expect(dialog.getByTestId('save-temps-left-note')).toHaveText('The ones you do not keep stay {{temp.…}}: after a reload the request shows them as not set.');
  await expect(dialog.getByTestId('save-temps-keep')).toHaveText('Keep 1 as variable and save');
  await dialog.getByTestId('save-temps-keep').click();
  await expect(dialog).toBeHidden({ timeout: 20_000 });
  const toast = page.getByTestId('toast-success').filter({ hasText: 'Kept as variables' });
  await expect(toast).toContainText('Saved');
  await expect(toast).toContainText('Req. Kept as variables: {{big2}}. {{temp.logo}}, {{temp.huge}} are saved as names only.');
  await expect(page.getByTestId('file-var-chip')).toHaveText(['{{big2}}', '{{temp.logo}}', '{{temp.huge}}']);
  await expect.poll(() => globalsOf(page, wsId)).toEqual([['big', 'old.bin'], ['big2', 'big.txt']]);
  await expect.poll(() => rowVars(page, reqId)).toEqual(['big2', 'temp.logo', 'temp.huge']);
});

test('[FILE-VARS] the temporary files dialog: name errors per row, replace an existing name, a file that is already a variable; and saving without the files', async ({ page }) => {
  await mockServer(page);
  const { wsId, reqId } = await scene(page, { method: 'POST', body: { ...threeRows, formData: threeRows.formData.slice(0, 2) } });
  const stamp = Buffer.alloc(MB1 + 9, 's');
  await fileVar(page, wsId, 'stamp', stamp, { name: 'stamp.png', contentType: 'image/png' });
  await page.reload();
  await expandNode(page, 'Col');
  await page.getByTestId('node-Req').click();
  await page.getByTestId('req-tab-body').click();
  await page.getByTestId('kv-file-0').setInputFiles({ name: 'big.txt', mimeType: 'text/plain', buffer: Buffer.alloc(MB1 + 5, 'b') });
  await page.getByTestId('kv-file-1').setInputFiles({ name: 'copy.png', mimeType: 'image/png', buffer: stamp });
  await expect(page.getByTestId('file-var-chip')).toHaveText(['{{temp.big}}', '{{temp.copy}}']);

  await page.getByTestId('request-save-btn').click();
  const dialog = page.getByTestId('save-temps-dialog');
  // The same bytes are already a variable: no fields, the request will use it.
  await expect(dialog.getByTestId('save-temps-dup-1')).toHaveText('Same file as {{stamp}} in Global. The request will use {{stamp}}; nothing new is stored.');
  await expect(dialog.getByTestId('save-temps-name-1')).toHaveCount(0);

  const name = dialog.getByTestId('save-temps-name-0');
  const error = dialog.getByTestId('save-temps-error-0');
  const keep = dialog.getByTestId('save-temps-keep');
  await name.fill('');
  await keep.click();
  await expect(error).toHaveText('Enter a name.');
  await name.fill('my big');
  await keep.click();
  await expect(error).toHaveText('Use letters, digits, and _ - . only.');
  await name.fill('temp.big');
  await keep.click();
  await expect(error).toHaveText('Names starting with temp. are for temporary files. Choose another name.');
  await name.fill('stamp');
  await keep.click();
  await expect(error).toHaveText('{{stamp}} is already in Global (stamp.png, 1.0 MB). Choose another name, or replace it.');
  await dialog.getByTestId('save-temps-replace-0').click();
  await expect(dialog.getByTestId('save-temps-replaces-0')).toContainText('Replaces {{stamp}} in Global.');
  await dialog.getByTestId('save-temps-undo-replace-0').click();
  await expect(dialog.getByTestId('save-temps-replaces-0')).toHaveCount(0);
  // Nothing was stored or saved while the dialog had errors.
  expect(await globalsOf(page, wsId)).toEqual([['stamp', 'stamp.png']]);

  // Cancel changes nothing; Save without the files keeps the names only.
  await dialog.getByTestId('save-temps-cancel').click();
  await expect(dialog).toBeHidden();
  await expect(page.getByTestId('file-var-chip')).toHaveText(['{{temp.big}}', '{{temp.copy}}']);
  await page.getByTestId('request-save-btn').click();
  await dialog.getByTestId('save-temps-without').click();
  const toast = page.getByTestId('toast-success').filter({ hasText: 'saved as names only' });
  await expect(toast).toContainText('Saved');
  await expect(toast).toContainText('Req. {{temp.big}}, {{temp.copy}} are saved as names only.');
  await expect.poll(() => rowVars(page, reqId)).toEqual(['temp.big', 'temp.copy']);

  // Saved once more, now keeping both: the copy uses the variable that already holds it.
  await page.getByTestId('kv-key-0').fill('a2');
  await page.getByTestId('request-save-btn').click();
  await name.fill('bigfile');
  await keep.click();
  await expect(dialog).toBeHidden({ timeout: 20_000 });
  await expect(page.getByTestId('toast-success').filter({ hasText: 'Req. Kept as variables: {{bigfile}}, {{stamp}}.' })).toBeVisible();
  await expect(page.getByTestId('file-var-chip')).toHaveText(['{{bigfile}}', '{{stamp}}']);
  await expect.poll(() => globalsOf(page, wsId)).toEqual([['stamp', 'stamp.png'], ['bigfile', 'big.txt']]);
  await expect.poll(() => rowVars(page, reqId)).toEqual(['bigfile', 'stamp']);
});
