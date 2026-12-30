import http from 'node:http';
import { test, expect } from '../fixtures';
import { type Page } from '@playwright/test';
import { scene, mockServer, envVar, fileVar } from '../scene';
import { pickOption, expandNode } from '../helpers';
import { seedRequest, registerAndOpenRequest } from './seed';
import { registerUser } from '../helpers';

async function openSeededRequest(page: Page, prefix: string, url: string, beforeReload?: () => Promise<void>) {
  await seedRequest(page, prefix, url, beforeReload);
  await page.getByTestId('request-send-btn').click();
  await expect(page.getByTestId('response-status')).toContainText('Could not send');
}


test.describe('I4.4 mixed content error explanation', () => {
  // The mixed-content note only shows when the app itself is served over https; this app runs on http.
  test('[I4.4] on an http app a plain-HTTP failure gives the cause, and no mixed-content note', async ({ page }) => {
    await openSeededRequest(page, 'i44', 'http://127.0.0.1:1/x');
    await expect(page.getByTestId('net-cause')).toHaveText('Could not connect to 127.0.0.1:1.');
    await expect(page.getByTestId('net-mixed')).toHaveCount(0);
    await expect(page.getByTestId('net-why')).toContainText('Your computer could not open a connection to 127.0.0.1:1');
  });
});

test('[I4.5] an SSL/certificate failure explains SSL and hints at turning off Verify SSL', async ({ page }) => {
  // Simulate the browser's opaque failure for a bad certificate.
  await openSeededRequest(page, 'i45', 'https://selfsigned.test/x', () => page.route('https://selfsigned.test/**', (route) => route.abort('failed')));
  const body = page.getByTestId('network-error');
  await expect(body).toContainText(/certificate/i);
  await expect(body).toContainText(/turn\s+off\s+.{0,2}Verify\s+SSL/i);
});

// A server that answers but sends no Access-Control-Allow-Origin: the browser reports it as a bare
// "Failed to fetch". The response must say it is CORS and that the extension is not installed.
test('[CORS] a request blocked by CORS says so and points to the extension', async ({ page }) => {
  const srv = http.createServer((_q, s) => { s.end('ok'); });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  const port = (srv.address() as any).port;
  try {
    await seedRequest(page, 'cors1', `http://127.0.0.1:${port}/x`);
    await page.getByTestId('request-send-btn').click();
    const body = page.getByTestId('network-error');
    await expect(body).toContainText('Blocked by CORS');
    await expect(body).toContainText("Extension not installed");
    // The install dialog opens by itself, with the two steps: install, then allow this site.
    const dialog = page.getByRole('dialog', { name: /Get the reqSpace extension or app/ });
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText('Allow this site');

    // UX-1230-21: the next blocked Send does not open the dialog, but explains the same and offers it.
    await page.keyboard.press('Escape');
    await page.getByTestId('request-send-btn').click();
    await expect(body).toContainText('The browser blocked the response, not the server.');
    await expect(dialog).toHaveCount(0);
    await page.getByTestId('network-error-get-extension').click();
    await expect(dialog).toBeVisible();
  } finally { srv.close(); }
});

test.describe('unreachable and canceled requests', () => {
  const send = async (page: Page) => { await page.getByTestId('request-send-btn').click(); };
  const status = (page: Page) => page.getByTestId('response-status');

  test('[I4.2] connection refused (closed port) gives an explanatory message', async ({ page }) => {
    await scene(page, { url: 'http://127.0.0.1:1/x' });
    await send(page);
    await expect(status(page)).toContainText('Could not send');
    const panel = page.getByTestId('network-error');
    await expect(panel.getByTestId('net-cause')).toHaveText('Could not connect to 127.0.0.1:1.');
    await expect(panel).toContainText('Check that the server is running and the host and port are right');
    // No code editor, no "0", and none of the body controls for a request that got no answer.
    await expect(status(page)).toHaveText('Could not send');
    await expect(panel.locator('.monaco-editor')).toHaveCount(0);
    await expect(page.getByTestId('response-meta')).toHaveCount(0);
    await expect(page.getByTestId('response-save-snapshot')).toHaveCount(0);
    await panel.getByTestId('network-error-copy').click();
    await expect(page.getByTestId('toast-success').filter({ hasText: 'Error details copied' })).toBeVisible();
    await panel.getByTestId('network-error-retry').click();
    await expect(page.getByTestId('network-error')).toBeVisible();
  });

  // EXPLORE-R2-BADURL: an address the browser cannot parse showed as "500 Error", like a server failure.
  test('an address that is not a web address is the user\'s input to fix, not a 500', async ({ page }) => {
    await scene(page, { url: 'http://[bad/x' });
    await send(page);
    await expect(status(page)).toContainText('Invalid request');
    await expect(status(page)).not.toContainText('500');
  });

  test('[I4.3] an unreachable response explains the problem and suggests the extension', async ({ page }) => {
    // Port 1 has no listener, so the browser's cross-origin fetch fails before any response arrives.
    await scene(page, { url: 'http://127.0.0.1:1/x' });
    await send(page);
    await expect(status(page)).toContainText('Could not send');
    await expect(page.getByTestId('network-error')).toContainText(/extension/i);
  });

  test('[I4.6] Cancel aborts the request and reports "Canceled" (distinct from a timeout)', async ({ page }) => {
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => { release = r; });
    await page.route('https://slow.test/**', async (route) => {
      if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' } });
      await gate;
      await route.fulfill({ status: 200, body: 'late', headers: { 'access-control-allow-origin': '*' } }).catch(() => {});
    });
    await scene(page, { url: 'https://slow.test/x' });
    await send(page);
    await page.getByTestId('request-cancel-btn').click();
    await expect(status(page)).toContainText('Canceled');
    await expect(page.getByTestId('response-body-viewer')).not.toContainText(/timed out/i);
    release();
  });

  test('[BUG-6] Send and Cancel belong to the tab that sent', async ({ page }) => {
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => { release = r; });
    const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' };
    await page.route('https://slow.test/**', async (route) => {
      if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
      await gate;
      await route.fulfill({ status: 200, body: 'late', headers: cors }).catch(() => {});
    });
    await scene(page, { url: 'https://slow.test/first' });
    const cancel = page.getByTestId('request-cancel-btn');
    await send(page);
    await expect(cancel).toBeVisible();

    // A second tab is not "sending": it has its own Send.
    await page.getByTestId('new-tab-btn').click();
    await page.getByTestId('request-url-input').fill('https://slow.test/second');
    await expect(page.getByTestId('request-send-btn')).toBeVisible();
    await send(page);
    await expect(cancel).toBeVisible();

    // Cancel on the first tab cancels the first request only.
    await page.getByRole('tab', { name: /Req/ }).first().click();
    await expect(page.getByTestId('request-url-input')).toHaveValue('https://slow.test/first');
    await cancel.click();
    await expect(status(page)).toContainText('Canceled');
    release();
    await page.getByRole('tab', { name: /New request/ }).click();
    await expect(status(page)).toContainText('200');
  });

});

// QA-66/QA-109: an undefined {{variable}} was reported as a generic network/CORS error without naming it.
test.describe('undefined variable', () => {
  test.use({ allowFpErrors: [/Network Error|Failed to fetch/] });

  test('QA-109: the response pane names the undefined variable', async ({ page }) => {
    await scene(page, { url: '{{nohost}}/get' });
    await page.getByTestId('request-send-btn').click();
    await page.getByRole('button', { name: 'Send without it' }).click();
    await expect(page.getByTestId('response-status')).toHaveText('Could not send');
    await expect(page.getByTestId('network-error')).toContainText('nohost');
    await expect(page.getByTestId('network-error')).toContainText('not defined');
    await expect(page.getByTestId('network-error')).not.toContainText(/CORS/);
  });
});

test.describe("console-drawer", () => {
test.describe('Cookies & Console', () => {

  test('the Console logs script output, resolved auth, the real URL, and clears', async ({ page }) => {
    test.slow(); // Monaco script editor + register setup exceed a 15 s budget in Electron
    await registerAndOpenRequest(page, 'console');

    await page.route('https://console-target.example.com/**', (route) =>
      route.fulfill({ status: 201, contentType: 'application/json', body: '{"created":true}' })
    );

    await page.getByTestId('request-url-input').fill('https://console-target.example.com/widgets');
    await page.getByTestId('method-select').selectOption('POST');

    // Bearer auth: the Console must show the Authorization header that was
    // genuinely sent, not a re-derivation of the headers table (which never
    // contained it).
    await page.getByTestId('req-tab-authorization').click();
    await page.getByTestId('auth-type-select').selectOption('bearer');
    await page.getByTestId('auth-bearer-token').fill('console-token');

    // A pre-request script that both writes a header and logs — the log line
    // is a separate Console entry type from the request entry.
    await page.getByTestId('req-tab-pre-request-script').click();
    await page.getByTestId('monaco-editor-container').locator('.monaco-editor').first().click();
    await page.keyboard.insertText(`console.log('from-pre-request');\nreq.headers.set('X-Script-Header', 'set-by-script');`);

    await page.getByTestId('request-send-btn').click();
    await expect(page.getByTestId('response-status')).toContainText('201', { timeout: 15000 });

    await page.getByTestId('console-toggle-btn').click();
    await expect(page.getByTestId('console-drawer')).toBeVisible();

    await expect(page.getByTestId('console-log-log')).toContainText('from-pre-request');
    // UX-D4: a message row can be copied, and only request rows open.
    await expect(page.getByTestId('console-log-log').getByRole('button', { name: 'Copy' })).toBeVisible();
    await expect(page.getByTestId('console-log-log').locator('[aria-expanded]')).toHaveCount(0);

    const reqLog = page.getByTestId('console-log-request').first();
    await expect(reqLog).toContainText('POST');
    await expect(reqLog).toContainText('201');
    await reqLog.click();
    await page.getByTestId('console-reveal-btn').click();
    const details = page.getByTestId('console-log-details');
    await expect(details).toContainText('Bearer console-token');
    await expect(details).toContainText('set-by-script');
    await expect(details).toContainText('created');

    // Clear empties it; close hides the drawer without clearing.
    await page.getByTestId('console-clear-btn').click();
    await expect(page.getByTestId('console-drawer')).toContainText('No logs yet');
    await page.getByTestId('console-close-btn').click();
    await expect(page.getByTestId('console-drawer')).toBeHidden();
  });

  test('a form-data request can be expanded in the Console without breaking it', async ({ page }) => {
    await registerAndOpenRequest(page, 'console_form');

    await page.route('https://form-target.example.com/**', (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: '{}' })
    );
    await page.getByTestId('request-url-input').fill('https://form-target.example.com/upload');
    await page.getByTestId('method-select').selectOption('POST');
    await page.getByTestId('req-tab-body').click();
    await page.getByTestId('body-mode-form-data').click();
    await page.getByTestId('kv-key-0').fill('field');
    await page.getByTestId('kv-val-0').fill('value');

    await page.getByTestId('request-send-btn').click();
    await expect(page.getByTestId('response-status')).toContainText('200');

    // form-data makes the request body an object. The drawer renders it into
    // a <pre>, so it has to arrive as text — an object child throws in React
    // and used to blank the whole app on expand.
    await page.getByTestId('console-toggle-btn').click();
    await page.getByTestId('console-log-request').first().click();
    const details = page.getByTestId('console-log-details');
    await expect(details).toContainText('field');
    await expect(details).toContainText('value');
    await expect(page.getByTestId('console-drawer')).toBeVisible();
  });
});

test.describe('Console contents', () => {
  const send = async (page: Page) => { await page.getByTestId('request-send-btn').click(); };
  const status = (page: Page) => page.getByTestId('response-status');

  test('[I3.4] Authorization is masked in the console drawer until "Show secrets" is pressed', async ({ page }) => {
    await mockServer(page);
    await scene(page, { auth: { type: 'bearer', bearer: { token: 'SUPERSECRETTOKEN' } } });
    await page.getByTestId('console-toggle-btn').click();
    await send(page);
    await expect(status(page)).toContainText('200');
    await page.getByTestId('console-log-request').first().click();
    const details = page.getByTestId('console-log-details');
    await expect(details).toBeVisible();
    await expect(details).not.toContainText('SUPERSECRETTOKEN');
    await page.getByTestId('console-reveal-btn').click();
    await expect(details).toContainText('SUPERSECRETTOKEN');
  });

  test('[I3.5] the console keeps at most 1000 entries', async ({ page }) => {
    await mockServer(page);
    await scene(page, { preRequestScript: 'for (let i=0;i<1100;i++) console.log("line"+i);' });
    await page.getByTestId('console-toggle-btn').click();
    await send(page);
    await expect(status(page)).toContainText('200');
    await expect(page.getByTestId('console-drawer')).toContainText('Console (1000)');
  });
});


/** The Console drawer had a fixed height; its top edge is now a drag handle (and arrow keys). */
test('the Console height can be changed by dragging its top edge and with the keyboard', async ({ page }) => {
  await registerUser(page, 'consolesz');
  await page.getByTestId('console-toggle-btn').click();
  const drawer = page.getByTestId('console-drawer');
  const handle = page.getByTestId('console-resize-handle');
  const before = (await drawer.boundingBox())!.height;

  const hb = (await handle.boundingBox())!;
  await page.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2);
  await page.mouse.down();
  await page.mouse.move(hb.x + hb.width / 2, hb.y - 100, { steps: 5 });
  await page.mouse.up();
  const dragged = (await drawer.boundingBox())!.height;
  expect(dragged).toBeGreaterThan(before + 80);

  await handle.focus();
  await page.keyboard.press('ArrowDown');
  expect((await drawer.boundingBox())!.height).toBeLessThan(dragged);
});
});

test('[FILE-VARS] a blocked Send keeps the last response on screen, marked "Not sent · showing the last response from hh:mm"', async ({ page }) => {
  const seen = await mockServer(page);
  const { wsId } = await scene(page, { method: 'POST', body: { mode: 'raw', raw: '{{contract}}', rawLanguage: 'text' } }, [envVar('host', 'h')]);
  const envId = (await (await page.request.get(`/api/workspaces/${wsId}/environments`)).json())[0]._id;
  await fileVar(page, wsId, 'contract', Buffer.from('in-globals'), { name: 'c.txt', contentType: 'text/plain', mode: 'asis' });
  // In EnvA the name has no file: there it is "not set".
  expect((await page.request.patch(`/api/environments/${envId}/variables`, { data: { key: 'contract', set: { key: 'contract', enabled: true, file: { name: 'c.txt', contentType: 'text/plain', mode: 'asis' } } } })).ok()).toBeTruthy();
  await page.reload();
  await expandNode(page, 'Col');
  await page.getByTestId('node-Req').click();
  await pickOption(page, 'env-select', { value: '' });
  await page.getByTestId('request-send-btn').click();
  await expect(page.getByTestId('response-status')).toContainText('200');
  await expect(page.getByTestId('resp-stale')).toHaveCount(0);
  expect(seen.at(-1)!.body).toBe('in-globals');

  await pickOption(page, 'env-select', 'EnvA');
  await page.getByTestId('request-send-btn').click();
  await expect(page.getByTestId('toast-error')).toContainText('{{contract}} is not set in EnvA. Choose an environment that has it.');
  await expect(page.getByTestId('resp-stale')).toHaveText(/^Not sent · showing the last response from \d\d:\d\d$/);
  await expect(page.getByTestId('response-status')).toContainText('200');
  expect(seen).toHaveLength(1);
  // The next real answer clears the marker.
  await pickOption(page, 'env-select', { value: '' });
  await page.getByTestId('request-send-btn').click();
  await expect.poll(() => seen.length).toBe(2);
  await expect(page.getByTestId('resp-stale')).toHaveCount(0);
});
