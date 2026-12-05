import { test, expect } from '../fixtures';
import { registerUser } from '../helpers';

// SEC01: a script runs in a sandbox worker. It must not be able to call this app's API with the viewer's cookie,
// neither with native fetch nor with pm.sendRequest. Native fetch is blocked by the worker CSP; pm.sendRequest
// goes through the transport, which sends no cookies.
const SCRIPT = [
  "fetch('/api/workspaces', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'sec01-native' }) }).catch(function () {});",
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
    await page.route('https://httpbin.org/**', route => route.fulfill({
      status: 200, statusText: 'OK', contentType: 'application/json', body: '{}',
    }));
  });

  test('a test script cannot write or read the API with the viewer cookie', async ({ page }) => {
    await page.getByTestId('new-tab-btn').click();
    await page.getByTestId('request-url-input').fill('https://httpbin.org/get');

    await page.getByTestId('req-tab-tests').click();
    await page.getByTestId('monaco-editor-container').locator('.monaco-editor').first().click();
    // Typed, not pasted: Control+V is Meta+V on macOS, so the clipboard paste used by scripts.spec never lands there.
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
