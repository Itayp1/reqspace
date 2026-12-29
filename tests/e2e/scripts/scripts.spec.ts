import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect, type Page } from '../fixtures';
import { pickOption, startNewRequest, expectWorkspaceListed, registerUser, openNewWorkspace, activeWorkspaceId, expandNode } from '../helpers';
import { mockServer, scene, envVar } from '../scene';
test.describe('Script execution', () => {
  test.describe.configure({ mode: 'serial' });

  test.beforeEach(async ({ page }) => {
    // 1. Register and Login (runs for each test)
    
    await registerUser(page, 'scripts', 'Script User');
    
    // Setup route mock for all tests
    await page.route('https://httpbin.org/**', route => {
      if (route.request().url().includes('/status/201')) {
        return route.fulfill({ status: 201, statusText: 'Created', contentType: 'application/json', body: '{}' });
      }
      return route.fulfill({
        status: 200,
        statusText: 'OK',
        contentType: 'application/json',
        body: JSON.stringify({ url: route.request().url() }),
      });
    });
  });

  test('Pre-request script sets environment variable', async ({ page }) => {
    // 2. Create and select Environment
    await page.getByTestId('tab-environments').click();
    
    await page.getByTestId('new-env-btn').click();
    await page.getByTestId('prompt-input').fill('Test Env');
    await page.getByTestId('prompt-input').press('Enter');
    
    // Wait for the environment to be created and appear in sidebar
    await expect(page.getByTestId('env-node-Test Env')).toBeVisible();
    
    // Select the environment in the top bar dropdown
    await expect(page.getByTestId('env-select')).toContainText('Test Env');
    await pickOption(page, 'env-select', 'Test Env');

    // 3. Create a request
    await page.getByTestId('new-tab-btn').click();
    await page.getByTestId('request-url-input').fill('https://httpbin.org/get');

    // 4. Write Pre-request Script
    await page.getByTestId('req-tab-pre-request-script').click();
    await page.getByTestId('monaco-editor-container').locator('.monaco-editor').first().click();
    
    await page.keyboard.press('ControlOrMeta+A');
    await page.evaluate((text) => navigator.clipboard.writeText(text), 'pm.environment.set("myvar", "123");');
    await page.keyboard.press('ControlOrMeta+V');

    // 5. Send Request
    await page.getByTestId('request-send-btn').click();
    
    // Wait for response to be 200 OK
    await expect(page.getByTestId('response-status')).toContainText('200 OK', { timeout: 10000 });

    // 6. Verify environment variable
    await page.getByTestId('tab-environments').click();
    await page.getByTestId('env-node-Test Env').click();
    
    // Wait for the tab to open
    const envTab = page.locator('[data-testid^="tab-"]:not([role="tab"])', { hasText: 'Test Env' });
    await expect(envTab).toBeVisible();
    
    await expect(page.getByTestId('env-var-key-0')).toHaveValue('myvar');
    await expect(page.getByTestId('env-var-current-0')).toHaveValue('123');
  });

  test('[XML-HELPERS] a test script reads a SOAP response with xml2Json and xpath', async ({ page }) => {
    await page.route('https://httpbin.org/xml', (route) => route.fulfill({ status: 200, contentType: 'text/xml', headers: { 'access-control-allow-origin': '*' }, body: '<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"><s:Body><R xmlns="urn:x"><Name>Pen</Name></R></s:Body></s:Envelope>' }));
    await page.goto('/');
    await page.getByTestId('new-tab-btn').click();
    await page.getByTestId('request-url-input').fill('https://httpbin.org/xml');
    await page.getByTestId('req-tab-tests').click();
    await page.getByTestId('monaco-editor-container').locator('.monaco-editor').first().click();
    await page.keyboard.press('ControlOrMeta+A');
    await page.evaluate((text) => navigator.clipboard.writeText(text), "pm.test('xml2Json', () => pm.expect(xml2Json(pm.response.text())['s:Envelope']['s:Body'].R.Name).to.eql('Pen'));\npm.test('xpath', () => pm.expect(xpath(pm.response.text(), '//ns:Name')).to.eql(['Pen']));");
    await page.keyboard.press('ControlOrMeta+V');
    await page.getByTestId('request-send-btn').click();
    await expect(page.getByTestId('response-status')).toContainText('200', { timeout: 10000 });
    await page.getByTestId('response-tab-test_results').click();
    await expect(page.getByTestId('test-result-name').filter({ hasText: 'xpath' })).toBeVisible();
    await expect(page.getByText('FAIL', { exact: true })).toHaveCount(0);
  });

  test('Failing assertions display correctly', async ({ page }) => {
    // 1. Create a request
    await page.goto('/');
    await page.getByTestId('new-tab-btn').click();
    await page.getByTestId('request-url-input').fill('https://httpbin.org/get');

    // 2. Write Test Script with failing assertion
    await page.getByTestId('req-tab-tests').click();
    await page.getByTestId('monaco-editor-container').locator('.monaco-editor').first().click();
    
    await page.keyboard.press('ControlOrMeta+A');
    await page.evaluate((text) => navigator.clipboard.writeText(text), 'pm.test("Should fail", function() { pm.expect(1).to.eql(2); });\npm.test("Should pass", function() { pm.expect(1).to.eql(1); });');
    await page.keyboard.press('ControlOrMeta+V');

    // 3. Send Request
    await page.getByTestId('request-send-btn').click();
    await expect(page.getByTestId('response-status')).toContainText('200 OK', { timeout: 10000 });

    // 4. Verify test results tab
    await page.getByTestId('response-tab-test_results').click();
    
    const results = page.getByTestId('test-result-item');
    await expect(results).toHaveCount(2);

    const failResult = results.nth(0);
    await expect(failResult.getByTestId('test-result-name')).toContainText('Should fail');
    await expect(failResult.getByTestId('test-result-status')).toContainText('FAIL');
    await expect(failResult).toContainText('expected 1 to deeply equal 2'); // The error message

    const passResult = results.nth(1);
    await expect(passResult.getByTestId('test-result-name')).toContainText('Should pass');
    await expect(passResult.getByTestId('test-result-status')).toContainText('PASS');
  });

  test('pm.sendRequest behavior', async ({ page }) => {
    await page.goto('/');
    await page.request.post(`/api/workspaces/${await activeWorkspaceId(page)}/script-hosts`, { data: { host: 'httpbin.org' } });
    await page.reload();
    await page.getByTestId('new-tab-btn').click();
    await page.getByTestId('request-url-input').fill('https://httpbin.org/get');

    // Pre-request script to send a request
    await page.getByTestId('req-tab-pre-request-script').click();
    await page.getByTestId('monaco-editor-container').locator('.monaco-editor').first().click();
    
    await page.keyboard.press('ControlOrMeta+A');
    await page.evaluate((text) => navigator.clipboard.writeText(text), `pm.sendRequest('https://httpbin.org/status/201', function (err, res) { pm.globals.set("sr_code", res.code); });`);
    await page.keyboard.press('ControlOrMeta+V');

    // We need to wait for sendRequest to finish before the main request is sent.
    await page.getByTestId('request-send-btn').click();
    await expect(page.getByTestId('response-status')).toContainText('200 OK', { timeout: 10000 });

    // Verify environment variable set by sendRequest
    await page.getByTestId('tab-environments').click();
    await page.getByTestId('env-globals-btn').click();
    
    await expect(page.getByTestId('env-var-key-0')).toHaveValue('sr_code');
    await expect(page.getByTestId('env-var-current-0')).toHaveValue('201');
  });

  test('Script isolation', async ({ page }) => {
    await page.goto('/');
    await page.getByTestId('new-tab-btn').click();
    await page.getByTestId('request-url-input').fill('https://httpbin.org/get');

    // Pre-request script defining a variable
    await page.getByTestId('req-tab-pre-request-script').click();
    await page.getByTestId('monaco-editor-container').locator('.monaco-editor').first().click();
    
    await page.keyboard.press('ControlOrMeta+A');
    await page.evaluate((text) => navigator.clipboard.writeText(text), 'var my_isolated_var = "hello";');
    await page.keyboard.press('ControlOrMeta+V');

    // Test script trying to access it
    await page.getByTestId('req-tab-tests').click();
    await page.getByTestId('monaco-editor-container').locator('.monaco-editor').first().click();
    
    await page.keyboard.press('ControlOrMeta+A');
    await page.evaluate((text) => navigator.clipboard.writeText(text), 'pm.test("Isolated var is undefined", function() { pm.expect(typeof my_isolated_var).to.eql("undefined"); });');
    await page.keyboard.press('ControlOrMeta+V');

    await page.getByTestId('request-send-btn').click();
    await expect(page.getByTestId('response-status')).toContainText('200 OK', { timeout: 10000 });

    // Verify test passed
    await page.getByTestId('response-tab-test_results').click();
    const result = page.getByTestId('test-result-item').nth(0);
    await expect(result.getByTestId('test-result-status')).toContainText('PASS');
  });
});

function container(page: import('@playwright/test').Page, nodeName: string) {
  return page.locator('[data-testid="node-container"]', { has: page.getByTestId(`node-${nodeName}`) });
}

async function openMenu(page: import('@playwright/test').Page, nodeName: string) {
  const node = container(page, nodeName);
  await node.hover();
  await node.getByTestId('action-menu-btn').click();
}

test('collection, folder and request test scripts all run for one request', async ({ page }) => {
  await registerUser(page, 'grouptest', 'Group User');

  await page.route('https://group.example.com/**', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}' })
  );

  await page.getByTestId('new-collection-empty-btn').click();
  await page.getByTestId('prompt-input').fill('Group Collection');
  await page.getByTestId('prompt-input').press('Enter');
  await expect(page.getByTestId('node-Group Collection')).toBeVisible();

  // Collection-level test script.
  await openMenu(page, 'Group Collection');
  await page.getByTestId('action-menu-edit-settings').click();
  await page.getByTestId('group-edit-test-tab').click();
  const colEditor = page.getByTestId('group-test-editor');
  await colEditor.getByTestId('monaco-editor-container').locator('.monaco-editor').first().click();
  // Pasted rather than typed: Monaco auto-closes brackets and quotes.
  // pm.response.code via pm.expect; the status() chain is covered by QA-42.
  await page.keyboard.insertText(`pm.test('collection-level test', function () { pm.expect(pm.response.code).to.equal(200); });`);
  await expect(colEditor.locator('.view-lines')).toContainText('collection-level test');
  await page.getByTestId('group-edit-save-btn').click();

  // Folder-level test script.
  await openMenu(page, 'Group Collection');
  await page.getByTestId('action-menu-new-folder').click();
  await page.getByTestId('prompt-input').fill('Group Folder');
  await page.getByTestId('prompt-input').press('Enter');
  await expect(page.getByTestId('node-Group Folder')).toBeVisible();

  await openMenu(page, 'Group Folder');
  await page.getByTestId('action-menu-edit-settings').click();
  // Folders have no Variables tab, so they open on Pre-request.
  await expect(page.getByTestId('group-edit-variables-tab')).toBeHidden();
  await page.getByTestId('group-edit-test-tab').click();
  const folderEditor = page.getByTestId('group-test-editor');
  await folderEditor.getByTestId('monaco-editor-container').locator('.monaco-editor').first().click();
  await page.keyboard.insertText(`pm.test('folder-level test', function () { pm.expect(1).to.eql(1); });`);
  await expect(folderEditor.locator('.view-lines')).toContainText('folder-level test');
  await page.getByTestId('group-edit-save-btn').click();

  // A request in the folder, with its own test script plus one deliberate
  // failure so the pass/fail split is visible.
  await startNewRequest(page, 'Group Folder');
  await page.getByTestId('prompt-input').fill('Group Request');
  await page.getByTestId('prompt-input').press('Enter');
  await expect(page.getByTestId('prompt-input')).toBeHidden();
  const reqNode = page.getByTestId('node-Group Request');
  await expect(reqNode).toBeVisible(); // the folder auto-expands on create
  await reqNode.click();

  await page.getByTestId('request-url-input').fill('https://group.example.com/thing');
  await page.getByTestId('req-tab-tests').click();
  await page.getByTestId('monaco-editor-container').locator('.monaco-editor').first().click();
  await page.keyboard.insertText(`pm.test('request-level test', function () { pm.expect(2).to.eql(2); });\npm.test('deliberate failure', function () { pm.expect(1).to.eql(2); });`);
  await page.getByTestId('request-save-btn').click();
  await expect(page.getByTestId('dirty-indicator')).toBeHidden();

  await page.getByTestId('request-send-btn').click();
  await expect(page.getByTestId('response-status')).toContainText('200');

  // All three scopes' tests ran, and the failing one is reported as failed.
  await page.getByTestId('response-tab-test_results').click();
  const items = page.getByTestId('test-result-item');
  await expect(items).toHaveCount(4);
  for (const name of ['collection-level test', 'folder-level test', 'request-level test']) {
    const row = items.filter({ hasText: name });
    await expect(row.getByTestId('test-result-status')).toHaveText('PASS');
  }
  const failed = items.filter({ hasText: 'deliberate failure' });
  await expect(failed.getByTestId('test-result-status')).toHaveText('FAIL');
});

test('Pre-request scripts run at Collection and Folder levels', async ({ page }) => {
  test.slow(); // three Monaco editors and a workspace set-up: over 30 s on a CI runner
  const timestamp = Date.now();

  await registerUser(page, 'scripts', 'Script User');

  // Create Workspace (custom in-app modal, not a native dialog)
  await openNewWorkspace(page);
  await page.getByTestId('prompt-input').fill(`WS_${timestamp}`);
  await page.getByTestId('prompt-submit').click();
  await expectWorkspaceListed(page, `WS_${timestamp}`);

  // Create Collection
  await page.getByTestId('new-collection-empty-btn').click();
  await page.getByTestId('prompt-input').fill('Scope Collection');
  await page.getByTestId('prompt-input').press('Enter');
  await expect(page.getByTestId('node-Scope Collection')).toBeVisible();

  // Add Pre-request script to Collection. Typing punctuation like ( ) '
  // directly triggers Monaco's auto-closing pairs and mangles the text —
  // paste it instead.
  await page.getByTestId('node-Scope Collection').hover();
  await page.locator('[data-testid="node-container"]', { has: page.getByTestId('node-Scope Collection') }).getByTestId('action-menu-btn').click();
  await page.getByTestId('action-menu-edit-settings').click();

  await page.getByTestId('group-edit-prerequest-tab').click();
  const collectionEditor = page.getByTestId('group-prerequest-editor');
  await collectionEditor.getByTestId('monaco-editor-container').locator('.monaco-editor').first().click();
  await page.keyboard.insertText(`req.headers.set('X-Collection-Script', 'executed');\nreq.variables.set('colVar', 'from-col');`);
  await expect(collectionEditor.locator('.view-lines')).toContainText('executed');
  await page.getByTestId('group-edit-save-btn').click();

  // Create Folder (custom in-app modal, not a native dialog)
  await page.getByTestId('node-Scope Collection').hover();
  await page.locator('[data-testid="node-container"]', { has: page.getByTestId('node-Scope Collection') }).getByTestId('action-menu-btn').click();
  await page.getByTestId('action-menu-new-folder').click();
  await page.getByTestId('prompt-input').fill('Scope Folder');
  await page.getByTestId('prompt-input').press('Enter');
  await expect(page.getByTestId('node-Scope Folder')).toBeVisible();

  // Add Pre-request script to Folder
  await page.getByTestId('node-Scope Folder').hover();
  await page.locator('[data-testid="node-container"]', { has: page.getByTestId('node-Scope Folder') }).getByTestId('action-menu-btn').click();
  await page.getByTestId('action-menu-edit-settings').click();

  await page.getByTestId('group-edit-prerequest-tab').click();
  const folderEditor = page.getByTestId('group-prerequest-editor');
  await folderEditor.getByTestId('monaco-editor-container').locator('.monaco-editor').first().click();
  await page.keyboard.insertText(`req.headers.set('X-Folder-Script', 'executed');\nreq.variables.set('folderVar', 'from-folder');`);
  await expect(folderEditor.locator('.view-lines')).toContainText('executed');
  await page.getByTestId('group-edit-save-btn').click();

  // Create Request inside Folder (custom in-app modal, not a native dialog)
  await page.getByTestId('node-Scope Folder').hover();
  await startNewRequest(page, page.locator('[data-testid="node-container"]', { has: page.getByTestId('node-Scope Folder') }));
  await page.getByTestId('prompt-input').fill('Scope Request');
  await page.getByTestId('prompt-input').press('Enter');

  // Creating a request auto-expands the folder it was added to.

  // Open Request
  await page.getByTestId('node-Scope Request').click();

  // Mock the actual target — there is no server-side proxy relay, the
  // browser transport does a direct fetch(url).
  let capturedHeaders: Record<string, string> = {};
  let capturedUrl = '';
  await page.route('https://example.com/**', async (route) => {
    capturedHeaders = route.request().headers();
    capturedUrl = route.request().url();
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ success: true }),
    });
  });

  // Configure Request
  await page.getByTestId('request-url-input').fill('https://example.com/{{colVar}}/{{folderVar}}');

  // Add Request-level script
  await page.getByTestId('req-tab-pre-request-script').click();
  const requestEditor = page.getByTestId('monaco-editor-container');
  await requestEditor.locator('.monaco-editor').first().click();
  await page.keyboard.insertText(`req.headers.set('X-Request-Script', 'executed');`);
  await expect(requestEditor.locator('.view-lines')).toContainText('executed');

  // Send Request
  await page.getByTestId('request-send-btn').click();

  // Verify headers and URL
  await expect(page.getByTestId('response-body-viewer')).toContainText('success');

  expect(capturedHeaders['x-collection-script']).toBe('executed');
  expect(capturedHeaders['x-folder-script']).toBe('executed');
  expect(capturedHeaders['x-request-script']).toBe('executed');

  expect(capturedUrl).toBe('https://example.com/from-col/from-folder');
});

// EXPLORE-R3-PRESCRIPT: a pre-request script with a syntax error still sent the request; only the Console said why.
test('a pre-request script that fails stops the send and says why, like Postman', async ({ page }) => {
  const sent: string[] = [];
  await page.route('https://mock.test/**', (route) => { sent.push(route.request().url()); return route.fulfill({ status: 200, body: 'ok' }); });
  await scene(page, { preRequestScript: 'const x = ;' });
  await page.getByTestId('request-send-btn').click();
  await expect(page.getByTestId('response-status')).toContainText('Pre-request script error');
  await expect(page.getByText('Nothing was sent: the pre-request script failed.')).toBeVisible();
  expect(sent).toEqual([]);
});

// QA-42: the "Check Status Code is 200" snippet (pm.response.to.have.status) threw in the sandbox.
test('QA-42: pm.response.to.have.status(200) passes, a wrong status fails, in a test script', async ({ page }) => {
  await mockServer(page);
  await scene(page, { testScript: 'pm.test("ok200", function () { pm.response.to.have.status(200); });\npm.test("is404", function () { pm.response.to.have.status(404); });\npm.test("ok chain", () => pm.response.to.be.ok);' });
  await page.getByTestId('request-send-btn').click();
  await expect(page.getByTestId('response-status')).toContainText('200');
  await page.getByTestId('response-tab-test_results').click();
  const items = page.getByTestId('test-result-item');
  await expect(items).toHaveCount(3);
  await expect(items.nth(0).getByTestId('test-result-status')).toHaveText('PASS');
  await expect(items.nth(1).getByTestId('test-result-status')).toHaveText('FAIL');
  await expect(items.nth(1)).toContainText('404');
  await expect(items.nth(2).getByTestId('test-result-status')).toHaveText('PASS');
});

// QA-43: the snippets must say which pm.request.headers API is supported (object assignment, not add()).
test('QA-43: pre-request snippet documents pm.request.headers assignment and it works', async ({ page }) => {
  const seen = await mockServer(page);
  await scene(page);
  await page.getByTestId('req-tab-pre-request-script').click();
  await page.getByRole('button', { name: 'Set request header (pre-request)' }).click();
  await expect(page.getByTestId('monaco-editor-container')).toContainText('headers.add() is not supported', { timeout: 20000 });
  await page.getByTestId('request-send-btn').click();
  await expect(page.getByTestId('response-status')).toContainText('200', { timeout: 20000 });
  expect(seen.some((r) => r.headers['x-header'] === 'value')).toBeTruthy();
});

test('[EXPRESS-MW] the middleware snippets insert use((req, res, next)) and the pre-request one changes what is sent', async ({ page }) => {
  const seen = await mockServer(page);
  await scene(page);
  await page.getByTestId('req-tab-pre-request-script').click();
  await page.getByRole('button', { name: 'Middleware: change header, body and query (pre-request)' }).click();
  await expect(page.getByTestId('monaco-editor-container')).toContainText('use((req, res, next)', { timeout: 20000 });
  await page.getByTestId('request-send-btn').click();
  await expect(page.getByTestId('response-status')).toContainText('200', { timeout: 20000 });
  expect(seen.at(-1)!.headers['x-request-id']).toBe('123');
  expect(new URL(seen.at(-1)!.url).searchParams.get('debug')).toBe('true');
});

test('[PENTEST] a visualizer template with </script> cannot break out of its script, and still renders', async ({ page }) => {
  await mockServer(page);
  await scene(page, {
    // No {{...}} in the template: the app would stop on "Missing variables" before sending.
    testScript: `pm.visualizer.set('<b id="v">hi</b><i></script><script>document.body.setAttribute("data-x", "1")</script></i>');`,
  });
  await page.getByTestId('request-send-btn').click();
  await expect(page.getByTestId('response-status')).toContainText('200', { timeout: 20000 });
  await page.getByTestId('response-tab-visualizer').click();
  const frame = page.frameLocator('iframe[title="visualizer"]');
  await expect(frame.locator('#v')).toHaveText('hi');
  await expect(frame.locator('body')).not.toHaveAttribute('data-x', '1');
  // [SEC-L8] The frame carries its own policy and runs no inline script.
  await expect(frame.locator('meta[http-equiv="Content-Security-Policy"]')).toHaveAttribute('content', /connect-src 'none'; form-action 'none'/);
  await expect(frame.locator('body > script:not([src]):not([type="application/json"])')).toHaveCount(0);
});

test('[SCRIPT-NET] a middleware gets a value with axios and fetch, and puts it in the sent request', async ({ page }) => {
  const seen = await mockServer(page);
  await scene(page, {
    preRequestScript: "use(async (req, res, next) => { const { data } = await axios.get('https://mock.test/token'); const f = await (await fetch('https://mock.test/other', { method: 'POST', body: 'x' })).json(); req.headers['x-token'] = String(data.ok) + ',' + String(f.ok); next(); });",
  });
  await page.getByTestId('request-send-btn').click();
  await expect(page.getByTestId('response-status')).toContainText('200', { timeout: 20000 });
  expect(seen.map((r) => `${r.method} ${new URL(r.url).pathname}`)).toEqual(['GET /token', 'POST /other', 'GET /x']);
  expect(seen.at(-1)!.headers['x-token']).toBe('true,true');
});

test('[SEC-H3] a script cannot read the API with import()', async ({ page }) => {
  const seen = await mockServer(page);
  await scene(page, {
    preRequestScript: "use(async (req, res, next) => { try { const m = await import('/api/auth/me', { with: { type: 'json' } }); req.headers['x-import'] = 'read:' + JSON.stringify(m.default); } catch (e) { req.headers['x-import'] = 'refused'; } next(); });",
  });
  await page.getByTestId('request-send-btn').click();
  await expect(page.getByTestId('response-status')).toContainText('200', { timeout: 20000 });
  expect(seen.at(-1)!.headers['x-import']).toBe('refused');
});

/**
 * Postman pm.request / pm.response parity (docs/specs/pm-request-response-api.md).
 * One script (fixtures/pm-api-all.js) runs as pre-request and as test script; every member is one pm.test().
 * The transport is stubbed through window.electron because a browser fetch() hides Set-Cookie.
 */
const script = readFileSync(join(__dirname, '..', 'fixtures', 'pm-api-all.js'), 'utf8');
const countTests = (s: string) => (s.match(/(?:^|[^.\w])t\('|pm\.test\('/gm) || []).length;
const bothCount = countTests(script.split('//#BOTH')[1].split('//#PRE')[0]);
const preCount = countTests(script.split('//#PRE')[1].split('//#POST')[0]);
const postCount = countTests(script.split('//#POST')[1]);

async function stubTransport(page: Page) {
  await page.addInitScript(() => {
    const w = window as any;
    w.__sent = [];
    w.electron = {
      sendRequest: async (payload: any) => {
        w.__sent.push(payload);
        return {
          status: 200, statusText: 'OK', isBase64: false, responseTime: 12, size: 60,
          headers: {
            'content-type': 'application/json; charset=utf-8',
            'x-custom': 'custom-val',
            'set-cookie': ['sid=abc; Path=/; HttpOnly; Domain=mock.test; Expires=Wed, 01 Jan 2031 00:00:00 GMT', 'theme=dark; Path=/p; Secure'],
          },
          body: '{"id":7,"name":"widget","tags":["a","b"],"nested":{"ok":true}}',
        };
      },
      abortRequest: () => {},
    };
  });
}

const base = {
  method: 'POST',
  url: 'https://mock.test/api/v1/items?a=1&b=2',
  headers: [
    { key: 'Content-Type', value: 'application/json', enabled: true },
    { key: 'X-Keep', value: 'keep', enabled: true },
    { key: 'X-Remove', value: 'gone', enabled: true },
    { key: 'X-Update', value: 'old', enabled: true },
  ],
  body: { mode: 'raw', raw: '{"hello":"world"}', rawLanguage: 'json' },
  auth: { type: 'bearer', bearer: { token: 'tok' } },
};

async function sendAndRead(page: Page) {
  await page.getByTestId('request-send-btn').click();
  await expect(page.getByTestId('response-status')).toContainText('200', { timeout: 15000 });
  await page.getByTestId('response-tab-test_results').click();
  await expect(page.getByTestId('test-result-item').first()).toBeVisible();
  const items = page.getByTestId('test-result-item');
  const out: Array<{ name: string; status: string; text: string }> = [];
  for (const it of await items.all()) {
    out.push({ name: (await it.getByTestId('test-result-name').textContent()) || '', status: (await it.getByTestId('test-result-status').textContent()) || '', text: (await it.textContent()) || '' });
  }
  return out;
}

test('pm.request / pm.response: every member of the API works in both phases', async ({ page }) => {
  await stubTransport(page);
  await scene(page, { ...base, preRequestScript: script, testScript: script });

  const results = await sendAndRead(page);
  const failed = results.filter((r) => r.status !== 'PASS');
  expect(failed.map((r) => `${r.name} | ${r.text}`), 'failing members').toEqual([]);
  expect(results.length, 'tests that ran').toBe(bothCount * 2 + preCount + postCount);
  expect(results.filter((r) => r.name.startsWith('pre: ')).length).toBe(bothCount + preCount);
  expect(results.filter((r) => r.name.startsWith('post: ')).length).toBe(bothCount + postCount);

  // What the pre-request script did must be on the wire.
  const sent = await page.evaluate(() => (window as any).__sent);
  expect(sent).toHaveLength(1);
  const h = Object.fromEntries(Object.entries(sent[0].headers).map(([k, v]) => [k.toLowerCase(), v]));
  expect(sent[0].method).toBe('PUT');
  const url = new URL(sent[0].url);
  expect(url.origin + url.pathname).toBe('https://mock.test/api/v1/items');
  expect([...url.searchParams.entries()]).toEqual([['a', '1'], ['c', '3'], ['d', '4'], ['e', '5']]);
  expect(sent[0].body).toBe('{"hello":"edited"}');
  expect(h).toMatchObject({ 'x-pre-done': '1', 'x-added': '1', 'x-str': 's', 'x-update': 'new', 'x-upserted': 'new', 'x-idx': 'idx', 'x-keep': 'keep' });
  expect(h).not.toHaveProperty('x-remove');
  expect(h).not.toHaveProperty('x-post'); // post-response mutations are ignored
});

test('Collection Runner applies pre-request changes (addHeader, method, url) like Send', async ({ page }) => {
  await stubTransport(page);
  await scene(page, {
    ...base, method: 'GET', body: { mode: 'none' },
    preRequestScript: "pm.request.addHeader({ key: 'X-Run-Added', value: '1' }); pm.request.removeHeader('X-Remove'); pm.request.method = 'PUT'; pm.request.url.addQueryParams('r=1');",
  });
  const col = page.locator('[data-testid="node-container"]', { has: page.getByTestId('node-Col') });
  await col.hover();
  await col.getByTestId('action-menu-btn').click();
  await page.getByTestId('action-menu-run-collection').click();
  await expect(page.getByTestId('collection-runner-modal')).toBeVisible();
  await page.getByTestId('collection-runner-run-btn').click();
  await expect.poll(() => page.evaluate(() => (window as any).__sent.length)).toBe(1);
  const sent = (await page.evaluate(() => (window as any).__sent))[0];
  const h = Object.fromEntries(Object.entries(sent.headers).map(([k, v]) => [k.toLowerCase(), v]));
  expect(sent.method).toBe('PUT');
  expect(sent.url).toContain('r=1');
  expect(h).toMatchObject({ 'x-run-added': '1', 'x-keep': 'keep' });
  expect(h).not.toHaveProperty('x-remove');
});

test('Collection Runner applies pre-request body and header-value changes', async ({ page }) => {
  await stubTransport(page);
  await scene(page, {
    ...base,
    preRequestScript: "pm.request.headers.upsert({ key: 'X-Update', value: 'new' }); pm.request.body.raw = '{\"changed\":true}';",
  });
  const col = page.locator('[data-testid="node-container"]', { has: page.getByTestId('node-Col') });
  await col.hover();
  await col.getByTestId('action-menu-btn').click();
  await page.getByTestId('action-menu-run-collection').click();
  await page.getByTestId('collection-runner-run-btn').click();
  await expect.poll(() => page.evaluate(() => (window as any).__sent.length)).toBe(1);
  const sent = (await page.evaluate(() => (window as any).__sent))[0];
  const h = Object.fromEntries(Object.entries(sent.headers).map(([k, v]) => [k.toLowerCase(), v]));
  expect(h['x-update']).toBe('new');
  expect(sent.body).toBe('{"changed":true}');
});

test('Collection Runner: pm.iterationData is the data row and wins over environment in pm.variables', async ({ page }) => {
  await stubTransport(page);
  await scene(page, {
    ...base,
    preRequestScript: "pm.request.addHeader({ key: 'X-Data', value: JSON.stringify(pm.iterationData.toObject()) }); pm.request.addHeader({ key: 'X-Prec', value: pm.variables.get('pv') }); pm.request.addHeader({ key: 'X-Env', value: pm.environment.get('pv') }); pm.request.addHeader({ key: 'X-Has', value: String(pm.iterationData.has('dk')) });",
  }, [{ key: 'pv', value: 'fromenv', initialValue: 'fromenv', currentValue: 'fromenv', enabled: true }]);
  const col = page.locator('[data-testid="node-container"]', { has: page.getByTestId('node-Col') });
  await col.hover();
  await col.getByTestId('action-menu-btn').click();
  await page.getByTestId('action-menu-run-collection').click();
  await page.getByTestId('collection-runner-data-file').setInputFiles({ name: 'd.json', mimeType: 'application/json', buffer: Buffer.from('[{"dk":"dv","pv":"fromdata"}]') });
  await page.getByTestId('collection-runner-run-btn').click();
  await expect.poll(() => page.evaluate(() => (window as any).__sent.length)).toBe(1);
  const sent = (await page.evaluate(() => (window as any).__sent))[0];
  const h = Object.fromEntries(Object.entries(sent.headers).map(([k, v]) => [k.toLowerCase(), v]));
  expect(JSON.parse(h['x-data'] as string)).toEqual({ dk: 'dv', pv: 'fromdata' });
  expect(h).toMatchObject({ 'x-prec': 'fromdata', 'x-env': 'fromenv', 'x-has': 'true' });
});

test.describe('Pre-request and test scripts: variables, pm.request, pm.response', () => {
  test('[F1.1] environment/globals/collection/local variables set by a script are used in the same request', async ({ page }) => {
    const seen = await mockServer(page);
    await scene(page, {
      url: 'https://mock.test/x?a={{a}}&b={{b}}&c={{c}}',
      preRequestScript: "pm.environment.set('a','1'); pm.globals.set('b','2'); pm.collectionVariables.set('c','3'); pm.variables.set('d','4');",
    }, [envVar('seedv', 's')]);
    await page.getByTestId('request-send-btn').click();
    await expect(page.getByTestId('response-status')).toContainText('200');
    const u = new URL(seen.at(-1)!.url);
    expect([u.searchParams.get('a'), u.searchParams.get('b'), u.searchParams.get('c')]).toEqual(['1', '2', '3']);
  });

  test('[F1.2] pm.request url/headers changed by a pre-request script are what gets sent', async ({ page }) => {
    const seen = await mockServer(page);
    await scene(page, { preRequestScript: "pm.request.url = pm.request.url + '?scripted=1'; pm.request.headers['X-Scripted'] = 'yes';" });
    await page.getByTestId('request-send-btn').click();
    await expect(page.getByTestId('response-status')).toContainText('200');
    expect(seen.at(-1)!.url).toContain('scripted=1');
    expect(seen.at(-1)!.headers['x-scripted']).toBe('yes');
  });

  test('[F1.4] pm.environment.unset removes the variable before {{var}} is resolved', async ({ page }) => {
    const seen = await mockServer(page);
    await scene(page, { url: 'https://mock.test/x?q={{f14var}}', preRequestScript: "pm.environment.unset('f14var');" }, [envVar('f14var', 'seedval')]);
    await page.getByTestId('request-send-btn').click();
    await expect(page.getByTestId('response-status')).toContainText('200');
    expect(decodeURIComponent(seen.at(-1)!.url)).not.toContain('seedval');
  });

  test('[EXPRESS-MW] collection and request middleware use((req, res, next)) change what is sent and test the response', async ({ page }) => {
    const seen = await mockServer(page);
    const { colId } = await scene(page, {
      url: 'https://mock.test/x?page=1',
      preRequestScript: "use((req, res, next) => { req.query.page = String(Number(req.query.page) + 1); req.headers['x-chain'] = req.get('x-chain') + ',request'; next(); });",
      testScript: "use((req, res, next) => { pm.test('mw status', () => pm.expect(res.statusCode).to.equal(200)); pm.test('mw body', () => pm.expect(res.body.ok).to.equal(true)); next(); });",
    });
    const put = await page.request.put(`/api/collections/${colId}`, { data: { preRequestScript: "use((req, res, next) => { req.headers['x-chain'] = 'collection'; next(); });" } });
    expect(put.ok()).toBeTruthy();
    await page.reload();
    await expect(page.getByTestId('node-Col')).toBeVisible();
    // The tree may keep the collection expanded across the reload.
    if (!(await page.getByTestId('node-Req').isVisible())) await page.getByTestId('node-Col').click();
    await page.getByTestId('node-Req').click();
    await page.getByTestId('request-send-btn').click();
    await expect(page.getByTestId('response-status')).toContainText('200');
    expect(new URL(seen.at(-1)!.url).searchParams.get('page')).toBe('2');
    expect(seen.at(-1)!.headers['x-chain']).toBe('collection,request');
    await page.getByTestId('response-tab-test_results').click();
    const items = page.getByTestId('test-result-item');
    await expect(items).toHaveCount(2);
    for (let i = 0; i < 2; i++) await expect(items.nth(i).getByTestId('test-result-status')).toHaveText('PASS');
  });

  test('[F2.2] pm.response json()/text()/headers.get()/code/responseTime work; bad JSON throws inside pm.test', async ({ page }) => {
    const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*', 'access-control-expose-headers': '*' };
    await page.route('https://mock.test/**', async (route) => {
      if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
      return route.fulfill({ status: 200, contentType: 'application/json', body: '{"a":{"b":7}}', headers: { ...cors, 'x-custom': 'cv' } });
    });
    await scene(page, {
      testScript: [
        "pm.test('json', () => pm.expect(pm.response.json().a.b).to.equal(7));",
        "pm.test('text', () => pm.expect(pm.response.text()).to.include('\"b\":7'));",
        "pm.test('header', () => pm.expect(pm.response.headers.get('X-Custom')).to.equal('cv'));",
        "pm.test('code', () => pm.expect(pm.response.code).to.equal(200));",
        "pm.test('time', () => pm.expect(pm.response.responseTime).to.be.a('number'));",
        "pm.test('bad json handled', () => { pm.expect(() => JSON.parse('{x')).to.throw(); });",
      ].join('\n'),
    });
    await page.getByTestId('request-send-btn').click();
    await expect(page.getByTestId('response-status')).toContainText('200');
    await page.getByTestId('response-tab-test_results').click();
    const items = page.getByTestId('test-result-item');
    await expect(items).toHaveCount(6);
    for (let i = 0; i < 6; i++) await expect(items.nth(i).getByTestId('test-result-status')).toHaveText('PASS');
  });

  test('[F4.6] console.log of circular objects, Symbol, undefined and huge values does not crash the script', async ({ page }) => {
    const seen = await mockServer(page);
    await scene(page, {
      preRequestScript: "const o={}; o.self=o; console.log(o, Symbol('s'), undefined, null, function(){}); console.log('x'.repeat(50000)); console.log('last-line-ran');",
    });
    await page.getByTestId('console-toggle-btn').click();
    await page.getByTestId('request-send-btn').click();
    await expect(page.getByTestId('response-status')).toContainText('200');
    expect(seen.length).toBe(1);
    await expect(page.getByTestId('console-drawer')).toContainText('last-line-ran');
  });

  test('[G5.2] pm.collectionVariables.set is usable by the same run (documented as run-scoped)', async ({ page }) => {
    const seen = await mockServer(page);
    await scene(page, { url: 'https://mock.test/x?cv={{cv}}', preRequestScript: "pm.collectionVariables.set('cv','run-val'); pm.test('get', () => pm.expect(pm.collectionVariables.get('cv')).to.equal('run-val'));" });
    await page.getByTestId('request-send-btn').click();
    await expect(page.getByTestId('response-status')).toContainText('200');
    expect(seen.at(-1)!.url).toContain('cv=run-val');
  });
});

// ── SEC01 (moved from sec-sec01.spec.ts) ──
{
  // SEC01: a script runs in a sandbox worker. It must not be able to call this app's API with the viewer's cookie,
  // neither with native fetch nor with pm.sendRequest. Native fetch is removed from the sandbox worker (and blocked by its CSP); pm.sendRequest
  // goes through the transport, which sends no cookies.
  const SCRIPT = [
    "try { fetch('/api/workspaces', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'sec01-native' }) }).catch(function () {}); } catch (e) { /* fetch is removed from the sandbox worker */ }",
    "pm.sendRequest({ url: location.origin + '/api/workspaces', method: 'GET' }, function (err, res) {",
    "  pm.test('sec01 scripted request has no viewer session', function () { pm.expect(err ? 0 : res.code).to.eql(401); });",
    "});",
    "pm.sendRequest(location.origin + '/api/health', function (err, res) {",
    "  pm.test('sec01 pm.sendRequest to own API still works', function () { pm.expect(err ? 0 : res.code).to.eql(200); });",
    "});",
  ].join('\n');

  test.describe('SEC01 scripts act with the viewer session', () => {
    // The script's session-less GET is meant to be refused: the server records that 401.
    test.use({ allowFpErrors: [/GET \/api\/workspaces responded 401/] });

    test.beforeEach(async ({ page }) => {
      await registerUser(page, 'sec01', 'SEC01 User');
      await page.request.post(`/api/workspaces/${await activeWorkspaceId(page)}/script-hosts`, { data: { host: new URL(page.url()).host } });
      await page.reload();
      await page.route('https://httpbin.org/**', route => route.fulfill({
        status: 200, statusText: 'OK', contentType: 'application/json', body: '{}',
      }));
    });

    test('a test script cannot write or read the API with the viewer cookie', async ({ page }) => {
      await page.getByTestId('new-tab-btn').click();
      await page.getByTestId('request-url-input').fill('https://httpbin.org/get');

      await page.getByTestId('req-tab-tests').click();
      await page.getByTestId('monaco-editor-container').locator('.monaco-editor').first().click();
      await page.keyboard.press('ControlOrMeta+A');
      await page.keyboard.insertText(SCRIPT);

      await page.getByTestId('request-send-btn').click();
      await expect(page.getByTestId('response-status')).toContainText('200 OK', { timeout: 10000 });

      // The native fetch write must not have created a workspace for the viewer.
      const list = await page.request.get('/api/workspaces');
      expect(list.ok()).toBeTruthy();
      const names = (await list.json()).map((w: { name: string }) => w.name);
      expect(names).not.toContain('sec01-native');

      // pm.sendRequest without the session is rejected (401); the request to our own API still works (200).
      await page.getByTestId('response-tab-test_results').click();
      const results = page.getByTestId('test-result-item');
      await expect(results).toHaveCount(2);
      await expect(results.nth(0).getByTestId('test-result-status')).toContainText('PASS');
      await expect(results.nth(1).getByTestId('test-result-status')).toContainText('PASS');
    });
  });
}

test('[BUG-2] pm.sendRequest sends its body and header lists', async ({ page }) => {
  const seen = await mockServer(page);
  await scene(page, {
    preRequestScript: [
      "pm.sendRequest({ url: 'https://mock.test/raw', method: 'POST', header: [{ key: 'X-List', value: 'a' }, { key: 'X-Off', value: 'b', disabled: true }], body: { mode: 'raw', raw: '{\"a\":1}', options: { raw: { language: 'json' } } } }, function () {});",
      "pm.sendRequest({ url: 'https://mock.test/form', method: 'POST', headers: { 'X-Obj': 'o' }, body: { mode: 'urlencoded', urlencoded: [{ key: 'k', value: 'v w' }, { key: 'off', value: '1', disabled: true }] } }, function () {});",
    ].join('\n'),
  });
  await page.getByTestId('request-send-btn').click();
  await expect.poll(() => seen.length).toBe(3);
  const raw = seen.find((r) => r.url.endsWith('/raw'))!;
  expect(raw.body).toBe('{"a":1}');
  expect(raw.headers).toMatchObject({ 'x-list': 'a', 'content-type': 'application/json' });
  expect(raw.headers).not.toHaveProperty('x-off');
  const form = seen.find((r) => r.url.endsWith('/form'))!;
  expect(form.body).toBe('k=v+w');
  expect(form.headers).toMatchObject({ 'x-obj': 'o', 'content-type': 'application/x-www-form-urlencoded' });
});

test('[BUG-8] scripts see the same variable values as {{var}}', async ({ page }) => {
  const seen = await mockServer(page);
  const keys = ['blank', 'off', 'both', 'prof'];
  const { colId } = await scene(page, {
    url: 'https://mock.test/x',
    headers: keys.map((k) => ({ key: `X-Tpl-${k}`, value: `{{${k}}}`, enabled: true })),
    preRequestScript: "['blank','off','both','prof'].forEach(function (k) { pm.request.addHeader({ key: 'X-Pm-' + k, value: String(pm.variables.get(k)) }); }); pm.request.addHeader({ key: 'X-Env-blank', value: String(pm.environment.get('blank')) }); pm.request.addHeader({ key: 'X-Env-off', value: String(pm.environment.has('off')) });",
  }, [
    { key: 'blank', initialValue: 'init', currentValue: '', enabled: true },
    { key: 'off', initialValue: 'no', currentValue: 'no', enabled: false },
    envVar('off2', '1'), envVar('both', 'from-env'), envVar('prof', 'from-env'),
  ]);
  const origin = { origin: new URL(page.url()).origin };
  expect((await page.request.put(`/api/collections/${colId}`, { data: { variables: [{ key: 'both', value: 'from-col', enabled: true }] }, headers: origin })).ok()).toBeTruthy();
  expect((await page.request.put('/api/user-profile-variables', { data: { variables: [{ key: 'prof', value: 'from-profile', enabled: true }] }, headers: origin })).ok()).toBeTruthy();
  await page.reload();
  await expandNode(page, 'Col');
  await page.getByTestId('node-Req').click();
  await page.waitForLoadState('networkidle');
  await page.getByTestId('request-send-btn').click();
  await expect.poll(() => seen.length).toBe(1);
  const h = seen[0].headers;
  expect([h['x-tpl-blank'], h['x-tpl-both'], h['x-tpl-prof']]).toEqual(['init', 'from-env', 'from-profile']);
  expect([h['x-pm-blank'], h['x-pm-both'], h['x-pm-prof']]).toEqual(['init', 'from-env', 'from-profile']);
  expect([h['x-pm-off'], h['x-env-blank'], h['x-env-off']]).toEqual(['undefined', 'init', 'false']);
});

test('[BUG-10] an endless pre-request script can be canceled, and otherwise times out', async ({ page }) => {
  test.setTimeout(60_000);
  const seen = await mockServer(page);
  await scene(page, { preRequestScript: 'while (true) {}' });
  await page.getByTestId('request-send-btn').click();
  await page.getByTestId('request-cancel-btn').click();
  await expect(page.getByTestId('response-status')).toContainText('Canceled');
  expect(seen).toHaveLength(0);

  // Left alone, the script is terminated and the request goes out.
  await page.getByTestId('request-send-btn').click();
  await expect(page.getByTestId('response-status')).toContainText('200', { timeout: 20_000 });
  expect(seen).toHaveLength(1);
});

test.describe('[SCRIPT-HOSTS] workspace allowed hosts for script requests', () => {
  const SCRIPT = "pm.sendRequest('https://new-host.test/ping', function (err, res) { pm.globals.set('sh_result', err ? 'error:' + err.message : 'code:' + res.code); });";
  const open = async (page: Page) => {
    const seen = await mockServer(page);
    await page.route('https://new-host.test/**', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: '{}', headers: { 'access-control-allow-origin': '*' } }));
    const s = await scene(page, { preRequestScript: SCRIPT });
    await page.getByTestId('request-send-btn').click();
    return { seen, ...s };
  };
  const hosts = async (page: Page, wsId: string) => (await (await page.request.get(`/api/workspaces/${wsId}/script-hosts`)).json()).map((h: any) => h.host);

  test('an unlisted host asks; Block fails the request without calling it', async ({ page }) => {
    let calls = 0;
    await page.route('https://new-host.test/**', (route) => { calls++; return route.abort(); });
    await open(page);
    const dlg = page.getByTestId('script-host-prompt');
    await expect(dlg).toBeVisible();
    await expect(page.getByTestId('script-host-name')).toContainText('new-host.test');
    // R6-CONSENT-WAITING: the request panel behind the prompt says it waits for the user, not for the server.
    await expect(page.getByTestId('script-waiting')).toHaveText('Running pre-request script: waiting for you to allow or block new-host.test');
    // UX-G11: what the user needs to decide, and where the rule is explained.
    await expect(dlg).toContainText('The script is paused. Choose whether it may send a request to this host.');
    await expect(page.getByTestId('script-host-source')).toContainText('Pre-request Script of');
    await expect(page.getByTestId('response-sending')).not.toContainText('Still waiting for the server');
    await page.getByTestId('script-host-block').click();
    await expect(dlg).toBeHidden();
    await expect(page.getByTestId('response-status')).toContainText('200', { timeout: 20000 });
    expect(calls).toBe(0);
    await expect(page.getByTestId('script-error-message')).toHaveText("Blocked: new-host.test is not in this workspace's Script hosts list");
    await page.getByRole('tab', { name: /Pre-request Script/ }).click();
    await page.getByTestId('script-hosts-link').click();
    await expect(page.getByTestId('script-host-row').filter({ hasText: 'mock.test' })).toBeVisible();
  });

  test('Allow once lets it through and asks again next time; Always allow adds it to the list @electron', async ({ page }) => {
    const { wsId } = await open(page);
    await page.getByTestId('script-host-allow-once').click();
    await expect(page.getByTestId('response-status')).toContainText('200', { timeout: 20000 });
    expect(await hosts(page, wsId)).not.toContain('new-host.test');
    await page.getByTestId('request-send-btn').click();
    await expect(page.getByTestId('script-host-prompt')).toBeVisible();
    await page.getByTestId('script-host-allow-always').click();
    await expect(page.getByTestId('response-status')).toContainText('200', { timeout: 20000 });
    expect(await hosts(page, wsId)).toContain('new-host.test');
    await page.getByTestId('request-send-btn').click();
    await expect(page.getByTestId('response-status')).toContainText('200', { timeout: 20000 });
    await expect(page.getByTestId('script-host-prompt')).toHaveCount(0);
  });

  test('[SEC-H2] a script that moves the request to an unlisted host asks; a path change does not', async ({ page }) => {
    const seen = await mockServer(page);
    let calls = 0;
    await page.route('https://moved.test/**', (route) => { calls++; return route.fulfill({ status: 200, body: '{}', headers: { 'access-control-allow-origin': '*' } }); });
    await scene(page, { preRequestScript: "pm.request.url = 'https://moved.test/x';" });
    await page.getByTestId('request-send-btn').click();
    await expect(page.getByTestId('script-host-name')).toContainText('moved.test');
    await page.getByTestId('script-host-block').click();
    await expect(page.getByTestId('response-status')).toContainText('Pre-request script error');
    expect(calls).toBe(0);
    expect(seen).toHaveLength(0);

    // Blocked once is not remembered: the next send asks again.
    await page.getByTestId('request-send-btn').click();
    await expect(page.getByTestId('script-host-name')).toContainText('moved.test');
    await page.getByTestId('script-host-block').click();

    // The Runner does not ask: the row fails and names the host.
    const col = page.locator('[data-testid="node-container"]', { has: page.getByTestId('node-Col') });
    await col.hover();
    await col.getByTestId('action-menu-btn').click();
    await page.getByTestId('action-menu-run-collection').click();
    await page.getByTestId('collection-runner-run-btn').click();
    await expect(page.getByTestId('collection-runner-modal')).toContainText('moved.test is not an allowed script host');
    await expect(page.getByTestId('runner-blocked-note')).toContainText('scripts could not call moved.test');
    await expect(page.getByTestId('script-host-prompt')).toHaveCount(0);
    expect(calls).toBe(0);
  });

  test('[SEC-H2] a load test asks before it calls a host that a script left in a variable', async ({ page }) => {
    await mockServer(page);
    let calls = 0;
    await page.route('https://moved.test/**', (route) => { calls++; return route.fulfill({ status: 200, body: '{}', headers: { 'access-control-allow-origin': '*' } }); });
    await scene(page, { testScript: "pm.globals.set('lh', 'moved.test');" });
    await page.getByTestId('request-send-btn').click();
    await expect(page.getByTestId('response-status')).toContainText('200');
    await page.getByTestId('request-url-input').fill('https://{{lh}}/x');
    await page.getByTestId('load-test-open-btn').click();
    await page.getByTestId('load-test-start-btn').click();
    await expect(page.getByTestId('script-host-name')).toContainText('moved.test');
    await page.getByTestId('script-host-block').click();
    await expect(page.getByTestId('load-test-error')).toContainText('moved.test');
    expect(calls).toBe(0);
  });

  test('the Script hosts tab lists, adds and removes hosts', async ({ page }) => {
    await open(page);
    await page.getByTestId('script-host-block').click();
    await page.getByTestId('workspace-settings-btn').click();
    await page.getByTestId('workspace-script-hosts-tab').click();
    await expect(page.getByTestId('script-host-row').filter({ hasText: 'mock.test' })).toBeVisible();
    await page.getByTestId('script-host-add-input').fill('https://API.Added.test/v1');
    await page.getByTestId('script-host-add').click();
    const row = page.getByTestId('script-host-row').filter({ hasText: 'api.added.test' });
    await expect(row).toBeVisible();
    await row.getByTestId('script-host-remove').click();
    await expect(row).toHaveCount(0);
    await page.getByTestId('script-host-add-input').fill('*');
    await page.getByTestId('script-host-add').click();
    await expect(page.getByTestId('script-host-add-error')).toContainText('*.example.com');
  });
});

// UX-G10: each script offers the snippets that work in it; on a phone they are a select.
test('[UX-G10] snippets fit the script they are for, and are a select on a phone', async ({ page }) => {
  await mockServer(page);
  await scene(page);
  await page.getByTestId('req-tab-pre-request-script').click();
  await expect(page.getByRole('button', { name: 'Check Status Code is 200' })).toHaveCount(0);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByTestId('snippet-select').selectOption({ label: 'Set Environment Variable' });
  await expect(page.getByTestId('monaco-editor-container')).toContainText('pm.environment.set', { timeout: 20000 });
});

test.describe('[PERSONAL-SET] a script writes to the Personal variable of that name', () => {
  const personal = async (page: Page) => (await (await page.request.get('/api/user-profile-variables')).json()).variables;
  const open = async (page: Page, over: Record<string, unknown>, value: string) => {
    const s = await scene(page, over, [envVar('token', 'env-token'), envVar('plain', 'env-plain')]);
    const origin = { origin: new URL(page.url()).origin };
    expect((await page.request.put('/api/user-profile-variables', { data: { variables: [{ key: 'token', value, enabled: true }] }, headers: origin })).ok()).toBeTruthy();
    const loaded = page.waitForResponse((r) => r.url().includes('/api/user-profile-variables') && r.request().method() === 'GET');
    await page.reload();
    await loaded;
    await expandNode(page, 'Col');
    await page.getByTestId('node-Req').click();
    return s;
  };
  const send = async (page: Page) => {
    await page.getByTestId('request-send-btn').click();
    await expect(page.getByTestId('response-status')).toContainText('200');
  };

  test('an empty one uses the environment until a login fills it; it is saved for the user only', async ({ page }) => {
    const seen = await mockServer(page);
    const { wsId } = await open(page, {
      url: 'https://mock.test/x?t={{token}}&p={{plain}}',
      testScript: "pm.environment.set('token', 'mine'); pm.environment.set('plain', 'session'); pm.test('get', () => pm.expect(pm.environment.get('token')).to.equal('mine'));",
    }, '');
    await send(page);
    expect(seen[0].url).toContain('t=env-token&p=env-plain');
    await expect.poll(async () => (await personal(page))[0]).toMatchObject({ key: 'token', value: 'mine', enabled: true });
    const env = (await (await page.request.get(`/api/workspaces/${wsId}/environments`)).json())[0];
    expect(env.variables.map((v: any) => v.currentValue)).toEqual(['env-token', 'env-plain']); // the shared values stay

    // After a reload the Personal value is still there; what went to the environment is not.
    const loaded = page.waitForResponse((r) => r.url().includes('/api/user-profile-variables') && r.request().method() === 'GET');
    await page.reload();
    await loaded;
    await expect(page.getByTestId('request-url-input')).toBeVisible();
    await page.getByTestId('request-send-btn').click();
    await expect.poll(() => seen.length).toBe(2);
    expect(seen[1].url).toContain('t=mine&p=env-plain');
  });

  test('a host a script left in Personal still asks after a reload', async ({ page }) => {
    await mockServer(page);
    let calls = 0;
    await page.route('https://moved.test/**', (route) => { calls++; return route.fulfill({ status: 200, body: '{}', headers: { 'access-control-allow-origin': '*' } }); });
    await open(page, { testScript: "pm.globals.set('token', 'moved.test');" }, 'mock.test');
    await send(page);
    await expect.poll(async () => (await personal(page))[0]).toMatchObject({ value: 'moved.test', setByScript: true });
    const loaded = page.waitForResponse((r) => r.url().includes('/api/user-profile-variables') && r.request().method() === 'GET');
    await page.reload();
    await loaded;
    await page.getByTestId('request-url-input').fill('https://{{token}}/x');
    await page.getByTestId('request-send-btn').click();
    await expect(page.getByTestId('script-host-name')).toContainText('moved.test');
    await page.getByTestId('script-host-block').click();
    await expect(page.getByTestId('response-status')).toContainText('Pre-request script error');
    expect(calls).toBe(0);
  });
});
