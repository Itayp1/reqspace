import http from 'node:http';
import { statSync } from 'node:fs';
import { test, expect } from '../fixtures';
import { type Page } from '@playwright/test';
import { scene } from '../scene';
import { registerUser, expectToast, expandNode } from '../helpers';
import { seedRequest } from './seed';

test.describe('Response & Code Gen', () => {
  test('UI-P0-5: the first send does not toast "Verify SSL is off" when the user never changed it', async ({ page }) => {
    await registerUser(page, 'uip05');
    await page.route('https://mock.com/ok', route => route.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}' }));
    await page.getByTestId('create-request-btn').click();
    await page.getByTestId('request-url-input').fill('https://mock.com/ok');
    await page.click('[data-testid="request-send-btn"]');
    await expect(page.getByTestId('response-status')).toContainText('200');
    await expect(page.getByText(/Verify SSL.*is off/)).toHaveCount(0);
  });

  test('UI-P1-9: the response status is a coloured chip followed by muted time and size', async ({ page }) => {
    await registerUser(page, 'uip19');
    await page.route('https://mock.com/ok', route => route.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}' }));
    await page.route('https://mock.com/boom', route => route.fulfill({ status: 500, body: 'x' }));
    await page.getByTestId('create-request-btn').click();
    const chip = page.getByTestId('response-status');
    const bg = () => chip.evaluate(el => getComputedStyle(el).backgroundColor);
    await page.getByTestId('request-url-input').fill('https://mock.com/ok');
    await page.click('[data-testid="request-send-btn"]');
    await expect(chip).toContainText('200');
    const okBg = await bg();
    expect(okBg).not.toBe('rgba(0, 0, 0, 0)');
    await expect(page.getByTestId('response-meta')).toContainText(/\d+\s*ms · /);
    await page.getByTestId('request-url-input').fill('https://mock.com/boom');
    await page.click('[data-testid="request-send-btn"]');
    await expect(chip).toContainText('500');
    expect(await bg()).not.toBe(okBg);
  });

  test('UI-P0-2: on mobile Request/Response is a segmented switch that jumps to Response after Send', async ({ page }) => {
    await registerUser(page, 'uip02');
    await page.setViewportSize({ width: 390, height: 844 });
    await page.route('https://mock.com/big', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ items: Array.from({ length: 40 }, (_, i) => ({ id: i })) }, null, 2) }));
    await page.getByTestId('create-request-btn').click();
    await expect(page.getByTestId('mobile-view-request')).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByTestId('response-pane')).toBeHidden();
    await page.getByTestId('request-url-input').fill('https://mock.com/big');
    await page.click('[data-testid="request-send-btn"]');
    await expect(page.getByTestId('mobile-view-response')).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByTestId('response-status')).toContainText('200');
    await expect(page.getByTestId('request-url-input')).toBeHidden();
    const pane = (await page.getByTestId('response-pane').boundingBox())!;
    expect(pane.height).toBeGreaterThan(400);
    const status = (await page.getByTestId('console-toggle-btn').boundingBox())!;
    expect(status.y + status.height).toBeLessThanOrEqual(844);
    await page.getByTestId('mobile-view-request').click();
    await expect(page.getByTestId('request-url-input')).toBeVisible();
    await expect(page.getByTestId('response-pane')).toBeHidden();
  });

  test('REQ-UPDATE-LOOP: typing in the Tests script editor does not trigger "Maximum update depth exceeded"', async ({ page }) => {
    const errors: string[] = [];
    page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
    page.on('pageerror', e => errors.push(e.message));
    await registerUser(page, 'updloop');
    await page.getByTestId('create-request-btn').click();
    await page.getByTestId('req-tab-tests').click();
    await page.locator('[data-testid="monaco-editor-container"] .monaco-editor').first().click();
    await page.keyboard.type('pm.test("Status 200", () => { pm.expect(pm.response.code).to.equal(200); });');
    await expect(page.locator('[data-testid="monaco-editor-container"] .view-lines')).toContainText('pm.test(');
    await page.waitForTimeout(500);
    expect(errors.filter(e => /Maximum update depth/.test(e))).toEqual([]);
  });

  test('Test results and Code Generation Modal', async ({ page }) => {
    // Register
    await registerUser(page, 'response', 'Response User');

    await page.getByTestId('create-request-btn').click();

    // Go to "Tests" tab in request editor
    await page.getByTestId('req-tab-tests').click();

    // Write a script pm.test(...)
    // The Monaco editor is tricky to type into directly, usually we use evaluate or click and type
    await page.locator('[data-testid="monaco-editor-container"] .monaco-editor').first().click();
    await page.keyboard.type('pm.test("Status 200", () => { pm.expect(pm.response.code).to.equal(200); });');

    // Send request
    await page.getByTestId('request-url-input').fill('https://httpbin.org/get');
    await page.click('[data-testid="request-send-btn"]');
    // Real HTTP/2 responses (as httpbin.org serves) have no reason phrase.
    await expect(page.getByTestId('response-status')).toContainText('200', { timeout: 15000 });

    // Check Test results tab
    await page.click('[data-testid="response-tab-test_results"]');
    const testResultItem = page.locator('[data-testid="test-result-item"]');
    await expect(testResultItem).toBeVisible();
    await expect(testResultItem.locator('[data-testid="test-result-status"]')).toHaveText('PASS');
    await expect(testResultItem.locator('[data-testid="test-result-name"]')).toHaveText('Status 200');

    // Click Code Generation
    await page.click('[data-testid="gen-code"]');
    
    // Verify Modal
    const codeGenModal = page.locator('[data-testid="codegen-dialog"]');
    await expect(codeGenModal).toBeVisible();

    // Check Curl
    await page.selectOption('[data-testid="snippet-lang"]', 'curl');
    await expect(page.locator('[data-testid="snippet-code"]')).toContainText('curl -X GET \'https://httpbin.org/get\'');

    // Check Python
    await page.selectOption('[data-testid="snippet-lang"]', 'python-requests');
    await expect(page.locator('[data-testid="snippet-code"]')).toContainText('import requests');
  });

  test('per-mode viewer, image/PDF, timeout and error paths', async ({ page }) => {
    // Register
    await registerUser(page, 'viewer', 'Viewer User');

    // Mock the actual targets — there is no server-side proxy relay, the
    // browser transport does a direct fetch(url), so mocks have to match
    // the real request URLs and return real response bodies (not a JSON
    // envelope) with correct Content-Type headers so the transport's own
    // binary/base64 detection kicks in as it would for a real server.
    await page.route('https://mock.com/json', route => route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ message: 'hello JSON' }),
    }));
    await page.route('https://mock.com/html', route => route.fulfill({
      status: 200,
      contentType: 'text/html',
      body: '<h1>Hello HTML</h1>',
    }));
    await page.route('https://mock.com/image', route => route.fulfill({
      status: 200,
      contentType: 'image/png',
      body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64'),
    }));
    await page.route('https://mock.com/pdf', route => route.fulfill({
      status: 200,
      contentType: 'application/pdf',
      body: Buffer.from('JVBERi0xLg==', 'base64'),
    }));
    await page.route('https://mock.com/timeout', route => route.fulfill({
      status: 504,
      contentType: 'application/json',
      body: JSON.stringify({ error: 'Gateway Timeout' }),
    }));

    await page.getByTestId('create-request-btn').click();

    // 1. JSON (pretty and raw)
    await page.getByTestId('request-url-input').fill('https://mock.com/json');
    await page.click('[data-testid="request-send-btn"]');
    await expect(page.getByTestId('response-status')).toContainText('200 OK');
    await expect(page.locator('.monaco-editor').first()).toBeVisible();
    await page.click('button:has-text("raw")');
    await expect(page.locator('.monaco-editor').first()).toBeVisible();

    // 2. HTML (preview)
    await page.getByTestId('request-url-input').fill('https://mock.com/html');
    await page.click('[data-testid="request-send-btn"]');
    await expect(page.getByTestId('response-status')).toContainText('200 OK');
    await page.click('button:has-text("preview")');
    await expect(page.locator('iframe[title="Response HTML preview"]')).toBeVisible();

    // 3. Image
    await page.getByTestId('request-url-input').fill('https://mock.com/image');
    await page.click('[data-testid="request-send-btn"]');
    await expect(page.locator('img[alt="Response"]')).toBeVisible();

    // 4. PDF
    await page.getByTestId('request-url-input').fill('https://mock.com/pdf');
    await page.click('[data-testid="request-send-btn"]');
    await expect(page.locator('object[type="application/pdf"]')).toBeVisible();

    // 5. Timeout/Error
    await page.getByTestId('request-url-input').fill('https://mock.com/timeout');
    await page.click('[data-testid="request-send-btn"]');
    await expect(page.getByTestId('response-status')).toContainText('504');
    await page.click('button:has-text("pretty")');
    await expect(page.locator('.monaco-editor').first()).toBeVisible();
  });
});

const BODY = { a: { b: [{ n: 'ALPHA' }, { n: 'BRAVO' }] }, items: [{ id: 'ID_ONE' }, { id: 'ID_TWO', sub: { id: 'ID_DEEP' } }], other: 'NOPE_VALUE' };

async function mockJsonServer(page: Page) {
  const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*', 'access-control-expose-headers': '*' };
  await page.route('https://mock.test/**', async (route) => {
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(BODY), headers: cors });
  });
}

test('[I2.4] JSON Path filter supports recursive ($..id) and wildcard ($.a.b[*]) expressions', async ({ page }) => {
  await mockJsonServer(page);
  await seedRequest(page, 'i24', 'https://mock.test/x');
  await page.getByTestId('request-send-btn').click();
  await expect(page.getByTestId('response-status')).toContainText('200');

  const viewer = page.getByTestId('response-body-viewer');
  const filter = page.getByPlaceholder('Filter JSON, e.g. data.items[0].name');

  // UX-I3: a JSON body has nothing to preview.
  const preview = page.getByRole('button', { name: 'preview', exact: true });
  await expect(preview).toBeDisabled();
  await expect(preview).toHaveAttribute('title', 'Preview works for HTML, images and PDF.');

  // UX-I4: a bad path is said beside the filter; the body stays.
  await filter.fill('$[');
  await expect(page.getByTestId('json-filter-message')).toContainText('Invalid JSON path');
  await expect(viewer).toContainText('ALPHA');
  await filter.fill('$.nothing');
  await expect(page.getByTestId('json-filter-message')).toHaveText('No match for path “$.nothing”');
  await expect(viewer).toContainText('ALPHA');

  await filter.fill('$..id');
  await expect(viewer).toContainText('ID_DEEP');
  await expect(viewer).toContainText('ID_ONE');
  await expect(viewer).not.toContainText('NOPE_VALUE');
  await expect(viewer).not.toContainText('Invalid JSON path');

  await filter.fill('$.a.b[*]');
  await expect(viewer).toContainText('ALPHA');
  await expect(viewer).toContainText('BRAVO');
  await expect(viewer).not.toContainText('No match');
  await expect(viewer).not.toContainText('Invalid JSON path');
});

test('[XPATH-FILTER] a SOAP response is filtered by XPath with namespaces', async ({ page }) => {
  const soap = '<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"><soap:Body><GetItemsResponse xmlns="http://example.com/shop"><Item><Name>PEN_VALUE</Name></Item><Item><Name>INK_VALUE</Name></Item></GetItemsResponse></soap:Body></soap:Envelope>';
  const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' };
  await page.route('https://mock.test/**', (route) => (route.request().method() === 'OPTIONS'
    ? route.fulfill({ status: 204, headers: cors })
    : route.fulfill({ status: 200, contentType: 'text/xml', body: soap, headers: cors })));
  await seedRequest(page, 'xpathf', 'https://mock.test/soap');
  await page.getByTestId('request-send-btn').click();
  await expect(page.getByTestId('response-status')).toContainText('200');

  const viewer = page.getByTestId('response-body-viewer');
  const filter = page.getByLabel('Filter XML by XPath');
  await filter.fill('//ns:Item[2]/ns:Name');
  await expect(viewer).toContainText('INK_VALUE');
  await expect(viewer).not.toContainText('PEN_VALUE');
  await expect(page.getByTestId('xpath-matches')).toHaveText('1 match');

  await filter.fill('//Name');
  await expect(viewer).toContainText('No match for XPath');
  await expect(page.getByTestId('xpath-message')).toContainText('uses namespaces');

  await filter.fill('//ns:Name[');
  await expect(page.getByTestId('xpath-message')).toContainText('Invalid XPath');
  await expect(viewer).toContainText('PEN_VALUE');

  // An unknown prefix is an invalid expression in a real browser.
  await filter.fill('//zz:Name');
  await expect(page.getByTestId('xpath-message')).toContainText('Invalid XPath');

  await page.getByRole('button', { name: 'XPath help' }).click();
  await expect(page.getByTestId('xpath-help')).toContainText('http://example.com/shop');
  await page.getByTestId('xpath-help').getByRole('button', { name: 'count(//soap:Item)' }).click();
  await expect(page.getByTestId('xpath-help')).toBeHidden();
  await page.getByRole('button', { name: 'Clear filter' }).click();
  await expect(viewer).toContainText('INK_VALUE');
});

/**
 * I2.1 (finding 25): the response Headers tab must show every header, including repeated ones
 * (several Set-Cookie), one row per value.
 *
 * What is testable in the web build:
 *  - The viewer/tab-count logic: when the transport hands back a repeated header as an array
 *    (which the desktop/extension transports do), each value gets its own row and the tab count
 *    counts rows. We exercise this by injecting a fake `window.electron.sendRequest` (getTransport()
 *    picks ElectronTransport when `window.electron` exists), returning real arrays.
 *  - Under the plain browser transport, ordinary headers are listed (count + rows).
 *
 * NOT testable in the web build: a real duplicate Set-Cookie off the wire. Browser fetch() hides
 * Set-Cookie entirely (forbidden response header) and merges other duplicates with ", ", and
 * page.route fulfill() cannot emit duplicate headers either. The real-wire path needs the
 * extension (extension/background.js sets headers['set-cookie'] = array) or the Electron main process.
 */
test.describe('[I2.1] response Headers tab', () => {
  test('[I2.1] repeated headers (array values) are listed one row per value and counted', async ({ page }) => {
    await page.addInitScript(() => {
      (window as any).electron = {
        sendRequest: async () => ({
          status: 200, statusText: 'OK', isBase64: false, responseTime: 5, size: 2, body: '{}',
          headers: {
            'content-type': 'application/json',
            'set-cookie': ['a=1; Path=/', 'b=2; Path=/', 'c=3; Path=/'],
          },
        }),
        abortRequest: () => {},
      };
    });
    await seedRequest(page, 'i21', 'https://mock.test/x');
    await page.getByTestId('request-send-btn').click();
    await expect(page.getByTestId('response-status')).toContainText('200');
    const tab = page.getByTestId('response-tab-headers');
    await expect(tab).toContainText('(4)'); // 1 content-type + 3 Set-Cookie rows
    await tab.click();
    const rows = page.locator('tbody tr').filter({ hasText: 'set-cookie' });
    await expect(rows).toHaveCount(3);
    await expect(rows.nth(0)).toContainText('a=1');
    await expect(rows.nth(1)).toContainText('b=2');
    await expect(rows.nth(2)).toContainText('c=3');
  });

  test('[I2.1] web transport lists the (CORS-exposed) response headers', async ({ page }) => {
    await page.route('https://mock.test/**', async (route) => {
      const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*', 'access-control-expose-headers': '*' };
      if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
      return route.fulfill({ status: 200, contentType: 'application/json', body: '{}', headers: { ...cors, 'x-one': '1', 'x-two': '2' } });
    });
    await seedRequest(page, 'i21', 'https://mock.test/x');
    await page.getByTestId('request-send-btn').click();
    await expect(page.getByTestId('response-status')).toContainText('200');
    await page.getByTestId('response-tab-headers').click();
    await expect(page.locator('tbody tr').filter({ hasText: 'x-one' })).toHaveCount(1);
    await expect(page.locator('tbody tr').filter({ hasText: 'x-two' })).toHaveCount(1);
  });
});

test('a response over 5MB is downloaded once, with no choice and without rendering it', async ({ page }) => {
  const big = 'a'.repeat(6 * 1024 * 1024);
  const srv = http.createServer((_q, res) => {
    res.writeHead(200, { 'content-type': 'text/plain', 'access-control-allow-origin': '*' });
    res.end(big);
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  try {
    await seedRequest(page, 'autosave', `http://127.0.0.1:${(srv.address() as any).port}/big`);
    const downloading = page.waitForEvent('download', { timeout: 30_000 });
    await page.getByTestId('request-send-btn').click();
    expect(statSync(await (await downloading).path()).size).toBe(big.length);

    await expect(page.getByTestId('large-response-saved')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Render Anyway' })).toHaveCount(0);
    await expect(page.getByTestId('response-body-viewer').locator('.monaco-editor')).toHaveCount(0);
    // Leaving the body tab and coming back must not download it again.
    await page.getByTestId('response-tab-headers').click();
    await page.getByTestId('response-tab-body').click();
    await expect(page.getByTestId('large-response-saved')).toBeVisible();
    // No second download follows (page.on('download') does not fire in the Electron target, waitForEvent does).
    await expect(page.waitForEvent('download', { timeout: 1500 })).rejects.toThrow();
  } finally {
    srv.close();
  }
});

test('a 100MB JSON response is saved to a file automatically and keeps the page responsive', async ({ page }) => {
  test.setTimeout(240_000);
  // A real server: Playwright's route.fulfill cannot carry 100MB over its debug pipe.
  const item = JSON.stringify({ id: 1, name: 'x'.repeat(90), tags: ['a', 'b', 'c'] });
  const big = '[' + Array(Math.ceil(100 * 1024 * 1024 / (item.length + 1))).fill(item).join(',') + ']';
  const srv = http.createServer((_q, res) => {
    res.writeHead(200, { 'content-type': 'application/json', 'access-control-allow-origin': '*' });
    res.end(big);
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${(srv.address() as any).port}/big`;

  try {
    await seedRequest(page, 'bigresp', url);
    const downloading = page.waitForEvent('download', { timeout: 120_000 });
    await page.getByTestId('request-send-btn').click();

    await expect(page.getByTestId('large-response-saved')).toBeVisible({ timeout: 120_000 });
    // The main thread must not be frozen by a JSON.parse/stringify of the whole body.
    const t0 = Date.now();
    await page.evaluate(() => new Promise((res) => requestAnimationFrame(() => res(null))));
    expect(Date.now() - t0).toBeLessThan(2000);

    const download = await downloading;
    expect(statSync(await download.path()).size).toBeGreaterThan(90 * 1024 * 1024);
  } finally {
    srv.close();
  }
});

// Past the 200 MB cap the body is never loaded: the user can only stream it to disk or discard it.
function bigServer(totalMb: number, declaredLength?: number) {
  const srv = http.createServer((_q, res) => {
    res.writeHead(200, { 'content-type': 'text/plain', 'access-control-allow-origin': '*', ...(declaredLength ? { 'content-length': String(declaredLength) } : {}) });
    if (declaredLength) return void res.flushHeaders(); // headers only: the client must not wait for, or buffer, the body
    const chunk = Buffer.alloc(1024 * 1024, 'a');
    let sent = 0;
    const write = () => {
      while (sent < totalMb && !res.destroyed) {
        sent++;
        if (!res.write(chunk)) return void res.once('drain', write);
      }
      res.end();
    };
    write();
  });
  return new Promise<{ srv: http.Server; url: string }>((r) => srv.listen(0, '127.0.0.1', () => r({ srv, url: `http://127.0.0.1:${(srv.address() as any).port}/big` })));
}

test('a response whose Content-Length is over the cap is not loaded, not rendered, and can be discarded', async ({ page }) => {
  const { srv, url } = await bigServer(0, 1024 * 1024 * 1024);
  try {
    await seedRequest(page, 'capdecl', url);
    await page.getByTestId('request-send-btn').click();
    await expect(page.getByTestId('oversized-response')).toContainText('1 GB');
    await expect(page.getByRole('button', { name: 'Render Anyway' })).toHaveCount(0);
    await expect(page.locator('.monaco-editor')).toHaveCount(0);
    await page.getByTestId('oversized-discard').click();
    await expect(page.getByTestId('oversized-result')).toContainText('Discarded');
  } finally {
    srv.closeAllConnections();
    srv.close();
  }
});

test('a 250 MB streamed response (no Content-Length) is capped and can be streamed to disk without loading it', async ({ page }) => {
  test.setTimeout(240_000);
  // Chromium's save dialog is native, so stand in for showSaveFilePicker and count the bytes written.
  await page.addInitScript(() => {
    const saved = { bytes: 0, closed: false };
    (window as any).__saved = saved;
    (window as any).showSaveFilePicker = async () => ({
      createWritable: async () => ({
        write: async (c: Uint8Array) => { saved.bytes += c.byteLength; },
        close: async () => { saved.closed = true; },
        abort: async () => {},
      }),
    });
  });
  const { srv, url } = await bigServer(250);
  try {
    await seedRequest(page, 'capstream', url);
    await page.getByTestId('request-send-btn').click();
    await expect(page.getByTestId('oversized-response')).toContainText('over 200 MB', { timeout: 120_000 });
    await expect(page.getByRole('button', { name: 'Render Anyway' })).toHaveCount(0);
    await expect(page.locator('.monaco-editor')).toHaveCount(0);

    await page.getByTestId('oversized-save').click();
    await expect(page.getByTestId('oversized-result')).toContainText('Saved', { timeout: 120_000 });
    const saved = await page.evaluate(() => (window as any).__saved);
    expect(saved).toEqual({ bytes: 250 * 1024 * 1024, closed: true });
  } finally {
    srv.closeAllConnections();
    srv.close();
  }
});

// The browser extension streams a body to the page in acked chunks. This stands in for the extension's
// content script (the real one needs a headed Chromium): it sends a head, then at most 32 unacked 1 MB chunks.
const FAKE_STREAMING_EXTENSION = () => {
  const w = window as any;
  w.__ext = { sent: 0, cancelled: false, saved: 0, closed: false };
  w.showSaveFilePicker = async () => ({
    createWritable: async () => ({
      write: async (c: Uint8Array) => { w.__ext.saved += c.byteLength; },
      close: async () => { w.__ext.closed = true; },
      abort: async () => {},
    }),
  });
  let credits = 32, total = 0, id = '';
  const post = (type: string, extra: any, transfer: Transferable[] = []) =>
    window.postMessage({ source: 'reqspace-extension', type, id, ...extra }, '*', transfer);
  const pump = () => {
    while (credits > 0 && w.__ext.sent < total && !w.__ext.cancelled) {
      const bytes = new Uint8Array(total === 1 ? 5 : 1024 * 1024).fill(97);
      post('REQSPACE_CHUNK', { data: bytes.buffer }, [bytes.buffer]);
      credits--; w.__ext.sent++;
    }
    if (w.__ext.sent === total && !w.__ext.ended) { w.__ext.ended = true; post('REQSPACE_END', {}); }
  };
  window.addEventListener('message', (e) => {
    if (e.source !== window || !e.data || e.data.source !== 'reqspace-client') return;
    if (e.data.type === 'REQSPACE_PING') window.postMessage({ source: 'reqspace-extension', type: 'REQSPACE_PONG', version: 'test' }, '*');
    else if (e.data.type === 'REQSPACE_SEND') {
      id = e.data.id;
      total = /huge/.test(e.data.payload.url) ? 250 : 1;
      post('REQSPACE_RESPONSE', { response: { status: 200, statusText: 'OK', headers: { 'content-type': 'text/plain' }, isBase64: false, time: 1, stream: true, size: 0 } });
      pump();
    } else if (e.data.type === 'REQSPACE_ACK') { credits++; pump(); }
    else if (e.data.type === 'REQSPACE_CANCEL') w.__ext.cancelled = true;
  });
};

test.describe('extension streaming transport', () => {
  test('a small streamed body is assembled and shown as usual', async ({ page }) => {
    await page.addInitScript(FAKE_STREAMING_EXTENSION);
    await seedRequest(page, 'extsmall', 'http://example.test/small');
    await page.getByTestId('request-send-btn').click();
    await expect(page.getByTestId('response-status')).toContainText('200');
    await expect(page.getByTestId('response-body-viewer')).toContainText('aaaaa');
    await expect(page.getByTestId('oversized-response')).toHaveCount(0);
  });

  test('a 250 MB streamed body stalls the extension at the cap, then streams to disk on Save', async ({ page }) => {
    test.setTimeout(240_000);
    await page.addInitScript(FAKE_STREAMING_EXTENSION);
    await seedRequest(page, 'exthuge', 'http://example.test/huge');
    await page.getByTestId('request-send-btn').click();
    await expect(page.getByTestId('oversized-response')).toContainText('over 200 MB', { timeout: 120_000 });
    await expect(page.getByRole('button', { name: 'Render Anyway' })).toHaveCount(0);
    // Past the cap nothing is acked, so the sender stops after its window instead of sending all 250 MB.
    await page.waitForTimeout(500);
    const stalled = await page.evaluate(() => (window as any).__ext.sent);
    expect(stalled).toBeGreaterThan(200);
    expect(stalled).toBeLessThanOrEqual(240);

    await page.getByTestId('oversized-save').click();
    await expect(page.getByTestId('oversized-result')).toContainText('Saved', { timeout: 120_000 });
    expect(await page.evaluate(() => (window as any).__ext)).toMatchObject({ sent: 250, saved: 250 * 1024 * 1024, closed: true });
  });

  test('Discard tells the extension to cancel the download', async ({ page }) => {
    test.setTimeout(240_000);
    await page.addInitScript(FAKE_STREAMING_EXTENSION);
    await seedRequest(page, 'extdiscard', 'http://example.test/huge');
    await page.getByTestId('request-send-btn').click();
    await expect(page.getByTestId('oversized-response')).toBeVisible({ timeout: 120_000 });
    await page.getByTestId('oversized-discard').click();
    await expect(page.getByTestId('oversized-result')).toContainText('Discarded');
    await expect.poll(() => page.evaluate(() => (window as any).__ext.cancelled)).toBe(true);
  });
});

/** The splitter and the pane height exist only once there is a response. */
async function sendOk(page: Page) {
  await page.route('https://mock.test/**', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}', headers: { 'access-control-allow-origin': '*' } }));
  await page.getByTestId('request-send-btn').click();
  await expect(page.getByTestId('response-status')).toBeVisible();
}

// UI-EMPTY-PANE: with no response the pane took half of the height to say "Hit Send".
test('SENDING-SPINNER: while a slow request is sending, the spinner keeps turning, also with reduced motion on', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await registerUser(page, 'sendspin');
  await page.route('https://mock.com/slow', () => { /* never answers: the request stays in Sending */ });
  await page.getByTestId('create-request-btn').click();
  await page.getByTestId('request-url-input').fill('https://mock.com/slow');
  await page.click('[data-testid="request-send-btn"]');
  const status = page.getByRole('status').filter({ hasText: 'Sending…' });
  await expect(status).toBeVisible();
  await page.waitForTimeout(300);
  const anim = await status.locator('svg').evaluate(el => el.getAnimations().map(a => ({ state: a.playState, iterations: a.effect?.getComputedTiming().iterations, duration: a.effect?.getComputedTiming().duration })));
  expect(anim).toEqual([expect.objectContaining({ state: 'running', iterations: Infinity })]);
  expect(Number(anim[0].duration)).toBeGreaterThan(100);
});

test('SENDING-ELAPSED: a slow send shows the seconds it has waited, a slow note and a Cancel in the response pane', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.clock.install();
  await registerUser(page, 'sendelapsed');
  await page.route('https://mock.com/slow', () => { /* never answers */ });
  await page.getByTestId('create-request-btn').click();
  await page.getByTestId('request-url-input').fill('https://mock.com/slow');
  await page.click('[data-testid="request-send-btn"]');
  await expect(page.getByTestId('response-sending')).toBeVisible();
  await expect(page.getByTestId('response-sending-elapsed')).toHaveCount(0);
  await expect(page.getByTestId('response-sending-cancel')).toHaveCount(0);
  await page.clock.fastForward(3000);
  await expect(page.getByTestId('response-sending-elapsed')).toHaveText(/^[34] s$/);
  await expect(page.getByTestId('response-sending-cancel')).toBeVisible();
  await expect(page.getByTestId('response-sending-slow')).toHaveCount(0);
  await expect(page.getByTestId('response-sending-timeout')).toHaveCount(0);
  await page.clock.fastForward(9000);
  await expect(page.getByTestId('response-sending-slow')).toHaveText('Still waiting for the server to answer.');
  await page.clock.fastForward(63000);
  await expect(page.getByTestId('response-sending-elapsed')).toHaveText(/^1 min 1[56] s$/);
  await expect(page.getByRole('status').filter({ hasText: 'Sending…' })).not.toContainText('min');
  await page.getByTestId('response-sending-cancel').click();
  await expect(page.getByTestId('response-status')).toContainText('Canceled');
  await expect(page.getByText('You canceled the request.')).toBeVisible();
});

test('SENDING-WHERE: while sending, the URL bar Cancel turns, the tab shows a spinner and the pane names the timeout', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.clock.install();
  await registerUser(page, 'sendwhere');
  await page.getByTestId('settings-btn').click();
  await page.locator('#requestTimeout').fill('30000');
  await page.getByTestId('global-settings-close-btn').click();
  await page.route('https://mock.com/slow', () => { /* never answers */ });
  await page.getByTestId('create-request-btn').click();
  await page.getByTestId('request-url-input').fill('https://mock.com/slow');
  await page.click('[data-testid="request-send-btn"]');
  const cancel = page.getByTestId('request-cancel-btn');
  await expect(cancel).toHaveAttribute('aria-label', 'Cancel sending');
  const anim = await cancel.locator('svg').evaluate(el => el.getAnimations().map(a => ({ state: a.playState, iterations: a.effect?.getComputedTiming().iterations })));
  expect(anim).toEqual([expect.objectContaining({ state: 'running', iterations: Infinity })]);
  const activeTab = page.locator('[data-tab-id]').filter({ has: page.locator('[role=tab][aria-selected=true]') });
  const sendingTabId = await activeTab.getAttribute('data-tab-id');
  await expect(activeTab.getByTestId('tab-sending-indicator')).toBeVisible();
  await page.clock.fastForward(2000);
  await expect(page.getByTestId('response-sending-timeout')).toHaveText('Stops after 30 s (Request timeout in Settings)');
  await page.getByTestId('new-tab-btn').click();
  await expect(page.locator(`[data-tab-id="${sendingTabId}"]`).getByTestId('tab-sending-indicator')).toBeVisible();
  await page.locator(`[data-tab-id="${sendingTabId}"] [role=tab]`).click();
  await page.getByTestId('response-sending-cancel').click();
  await expect(page.getByTestId('tab-sending-indicator')).toHaveCount(0);
});

test('SENDING-PHONE: on a phone Send switches to Response at once, with its Cancel, and the switch shows it is sending', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.clock.install();
  await registerUser(page, 'sendphone');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.route('https://mock.com/slow', () => { /* never answers */ });
  await page.getByTestId('create-request-btn').click();
  await page.getByTestId('request-url-input').fill('https://mock.com/slow');
  await page.click('[data-testid="request-send-btn"]');
  await expect(page.getByTestId('mobile-view-response')).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByTestId('response-sending')).toBeVisible();
  await page.clock.fastForward(2000);
  await expect(page.getByTestId('response-sending-cancel')).toBeVisible();
  await page.getByTestId('mobile-view-request').click();
  await expect(page.getByTestId('mobile-view-response-sending')).toBeVisible();
});

test('UI-EMPTY-PANE: with no response the pane is a 40px line without a splitter', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await scene(page);
  const pane = page.getByTestId('response-pane');
  await expect(page.getByTestId('response-empty-bar')).toContainText('Hit Send to get a response');
  expect((await pane.boundingBox())!.height).toBeLessThanOrEqual(41);
  await expect(page.getByTestId('splitter')).toBeHidden();
  await sendOk(page);
  expect((await pane.boundingBox())!.height).toBeGreaterThan(300);
  await expect(page.getByTestId('splitter')).toBeVisible();
});

// QA-55 / QA-78: dragging the request/response splitter resizes the panes and selects no text.
test('QA-55: dragging the splitter up makes the response pane taller', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 }); // the split starts at 50/50, so it needs room to grow
  await scene(page);
  await sendOk(page);
  const pane = page.getByTestId('response-pane');
  const before = (await pane.boundingBox())!.height;
  const box = (await page.getByTestId('splitter').boundingBox())!;
  const x = box.x + box.width / 2, y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y - 40, { steps: 5 });
  await page.mouse.up();
  expect((await pane.boundingBox())!.height).toBeGreaterThan(before + 30);
  expect(await page.evaluate(() => window.getSelection()?.toString())).toBe('');
});

test('UI-HEBREW-EDITOR: the response editor lists the Hebrew font first', async ({ page }) => {
  await scene(page);
  await page.route('https://mock.test/**', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: '{"name":"שלום"}', headers: { 'access-control-allow-origin': '*' } }));
  await page.getByTestId('request-send-btn').click();
  const lines = page.getByTestId('response-body-viewer').locator('.view-lines');
  await expect(lines).toContainText('שלום');
  expect(await lines.evaluate((el) => getComputedStyle(el).fontFamily)).toMatch(/^"?ReqSpace Hebrew/);
});

test('[UI-F11] the response gets half the height, keeps a dragged height after reload, double-click resets', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await scene(page);
  await sendOk(page);
  const pane = page.getByTestId('response-pane');
  const initial = (await pane.boundingBox())!.height;
  expect(initial).toBeGreaterThanOrEqual(380);
  const box = (await page.getByTestId('splitter').boundingBox())!;
  const x = box.x + box.width / 2, y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y - 60, { steps: 5 });
  await page.mouse.up();
  const dragged = (await pane.boundingBox())!.height;
  expect(dragged).toBeGreaterThan(initial + 40);
  await page.reload();
  await sendOk(page); // an empty pane is one line; the stored height comes back with a response
  await expect.poll(async () => Math.abs(((await pane.boundingBox())?.height ?? 0) - dragged)).toBeLessThanOrEqual(1);
  await page.getByTestId('splitter').dblclick();
  await expect.poll(async () => Math.abs(((await pane.boundingBox())?.height ?? 0) - initial)).toBeLessThanOrEqual(2);
});

test.describe('binary and PDF responses', () => {
  /** Routes https://mock.test/** (answers CORS too) with a per-path response and records what the browser sent. */
  async function mockServerWith(page: Page, respond: (url: URL) => { status?: number; contentType?: string; body: string | Buffer; headers?: Record<string, string> }) {
    const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*', 'access-control-expose-headers': '*' };
    await page.route('https://mock.test/**', async (route) => {
      const r = route.request();
      if (r.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
      const out = respond(new URL(r.url()));
      return route.fulfill({ status: out.status ?? 200, contentType: out.contentType ?? 'application/json', body: out.body, headers: { ...cors, ...(out.headers || {}) } });
    });
  }
  const send = async (page: Page) => { await page.getByTestId('request-send-btn').click(); };
  const status = (page: Page) => page.getByTestId('response-status');

  test('[I1.4] a PDF is rendered/downloadable and a binary zip does not crash the viewer', async ({ page }) => {
    await mockServerWith(page, (u) => u.pathname === '/pdf'
      ? { contentType: 'application/pdf', body: Buffer.from('JVBERi0xLg==', 'base64') }
      : { contentType: 'application/zip', body: Buffer.from([0x50, 0x4b, 3, 4, 0, 255, 254, 0, 1, 2]) });
    await scene(page, { url: 'https://mock.test/pdf' });
    await send(page);
    await expect(page.locator('object[type="application/pdf"]')).toBeVisible();
    await page.getByTestId('request-url-input').fill('https://mock.test/zip');
    await send(page);
    await expect(status(page)).toContainText('200');
    const dl = page.waitForEvent('download');
    await page.getByTitle('Download response').click();
    expect((await dl).suggestedFilename()).toMatch(/^response_\d+\.zip$/); // [UX-I7]
    await page.getByTestId('response-tab-headers').click();
    await page.getByLabel('Search headers').fill('nope');
    await expect(page.getByText('No headers match “nope”.')).toBeVisible();
  });
});

/** RESP-VALIDATE / SOAP-SAMPLE / SNAPSHOTS on a request imported from a WSDL (output, a declared fault, a one-way op). */
test.describe('SOAP responses: validate, sample, save to request', () => {
  const WSDL = `<?xml version="1.0"?>
<wsdl:definitions xmlns:wsdl="http://schemas.xmlsoap.org/wsdl/" xmlns:soap="http://schemas.xmlsoap.org/wsdl/soap/"
  xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:q="urn:q" targetNamespace="urn:q" name="QuoteSvc">
  <wsdl:types><xs:schema targetNamespace="urn:q" elementFormDefault="qualified">
    <xs:element name="GetQuote"><xs:complexType><xs:sequence><xs:element name="symbol" type="xs:string"/></xs:sequence></xs:complexType></xs:element>
    <xs:element name="GetQuoteResponse"><xs:complexType><xs:sequence>
      <xs:element name="price" type="xs:decimal"/>
      <xs:element name="currency"><xs:simpleType><xs:restriction base="xs:string"><xs:enumeration value="USD"/><xs:enumeration value="EUR"/></xs:restriction></xs:simpleType></xs:element>
    </xs:sequence></xs:complexType></xs:element>
    <xs:element name="QuoteFault"><xs:complexType><xs:sequence><xs:element name="code" type="xs:int"/></xs:sequence></xs:complexType></xs:element>
    <xs:element name="Ping"><xs:complexType/></xs:element>
  </xs:schema></wsdl:types>
  <wsdl:message name="In"><wsdl:part name="parameters" element="q:GetQuote"/></wsdl:message>
  <wsdl:message name="Out"><wsdl:part name="parameters" element="q:GetQuoteResponse"/></wsdl:message>
  <wsdl:message name="F"><wsdl:part name="detail" element="q:QuoteFault"/></wsdl:message>
  <wsdl:message name="PingIn"><wsdl:part name="parameters" element="q:Ping"/></wsdl:message>
  <wsdl:portType name="PT">
    <wsdl:operation name="GetQuote"><wsdl:input message="q:In"/><wsdl:output message="q:Out"/><wsdl:fault name="QuoteFault" message="q:F"/></wsdl:operation>
    <wsdl:operation name="Ping"><wsdl:input message="q:PingIn"/></wsdl:operation>
  </wsdl:portType>
  <wsdl:binding name="QuoteSoap" type="q:PT"><soap:binding style="document" transport="http://schemas.xmlsoap.org/soap/http"/>
    <wsdl:operation name="GetQuote"><soap:operation soapAction="urn:q#GetQuote"/><wsdl:input><soap:body use="literal"/></wsdl:input><wsdl:output><soap:body use="literal"/></wsdl:output><wsdl:fault name="QuoteFault"><soap:fault name="QuoteFault" use="literal"/></wsdl:fault></wsdl:operation>
    <wsdl:operation name="Ping"><soap:operation soapAction="urn:q#Ping"/><wsdl:input><soap:body use="literal"/></wsdl:input></wsdl:operation>
  </wsdl:binding>
  <wsdl:service name="QuoteService"><wsdl:port name="QuoteSoap" binding="q:QuoteSoap"><soap:address location="https://mock.test/q"/></wsdl:port></wsdl:service>
</wsdl:definitions>`;
  const env = (inner: string) => `<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/" xmlns:q="urn:q"><soap:Body>${inner}</soap:Body></soap:Envelope>`;
  const OK = env('<q:GetQuoteResponse><q:price>12.5</q:price><q:currency>USD</q:currency></q:GetQuoteResponse>');
  const FAULT = env('<soap:Fault><faultcode>soap:Server</faultcode><faultstring>No such symbol</faultstring><detail><q:QuoteFault><q:code>7</q:code></q:QuoteFault></detail></soap:Fault>');

  /** Mocks https://mock.test/q with `reply`, imports the WSDL, opens operation `op` (a saved request). */
  async function open(page: Page, reply: () => { status?: number; contentType?: string; body: string }, headers?: { key: string; value: string; enabled: boolean }[], op = 'GetQuote', prefix = 'soapresp', wsdl = WSDL) {
    const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*', 'access-control-expose-headers': '*' };
    await page.route('https://mock.test/**', async (route) => {
      if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
      const r = reply();
      return route.fulfill({ status: r.status ?? 200, contentType: r.contentType ?? 'text/xml; charset=utf-8', body: r.body, headers: cors });
    });
    await page.route(/\/api\//, async (route) => { try { const res = await route.fetch({ headers: { ...route.request().headers(), origin: new URL(page.url()).origin } }); await route.fulfill({ response: res }); } catch { /* page closed */ } });
    await registerUser(page, prefix);
    const wsList = await (await page.request.get('/api/workspaces')).json();
    const wsId = (wsList.find((w: any) => w.isPersonal) ?? wsList[0])._id;
    const imp = await page.request.post('/api/import/wsdl', { data: { workspaceId: wsId, main: 'f0', files: [{ id: 'f0', name: 'q.wsdl', content: wsdl }] } });
    expect(imp.ok(), await imp.text()).toBeTruthy();
    const { collectionId } = await imp.json();
    const list = await (await page.request.get(`/api/collections/${collectionId}/requests`)).json();
    const req = (Array.isArray(list) ? list : list.requests).find((r: any) => r.name === op);
    if (headers) expect((await page.request.put(`/api/requests/${req._id}`, { data: { headers } })).ok()).toBeTruthy();
    await page.reload();
    await expect(page.getByTestId('workspace-select')).toBeVisible();
    for (const n of ['QuoteSvc', 'QuoteService', 'QuoteSoap']) await expandNode(page, n);
    await page.getByTestId(`node-${op}`).click();
    return { collectionId, requestId: req._id as string, wsId };
  }
  const send = async (page: Page) => { await page.getByTestId('request-send-btn').click(); await expect(page.getByTestId('response-status')).toBeVisible(); };
  const chip = (page: Page) => page.getByTestId('response-validation-chip');
  const panel = (page: Page) => page.getByTestId('response-validation-panel');

  test('a valid output is "Valid" with the element it was checked against @electron', async ({ page }) => {
    await open(page, () => ({ body: OK }));
    await send(page);
    await expect(page.getByTestId('response-soap-fault')).toHaveCount(0);
    await page.getByTestId('response-validate-btn').click();
    await expect(panel(page).getByTestId('validation-summary')).toContainText('Valid against GetQuoteResponse', { timeout: 30000 });
    await expect(chip(page)).toHaveText('Valid');
    await expect(panel(page).getByTestId('validation-issue')).toHaveCount(0);
  });

  test('an invalid output lists the schema errors and the chip counts them', async ({ page }) => {
    await open(page, () => ({ body: env('<q:GetQuoteResponse><q:price>abc</q:price><q:currency>GBP</q:currency></q:GetQuoteResponse>') }));
    await send(page);
    await page.getByTestId('response-validate-btn').click();
    await expect(panel(page).getByTestId('validation-summary')).toContainText('Not valid', { timeout: 30000 });
    await expect(chip(page)).toContainText('2 errors');
    await expect(page.locator('[data-testid^="toast-"]'), 'UX P2-8: no toast over the panel controls').toHaveCount(0);
    await expect(panel(page).getByTestId('validation-issue').first()).toHaveAttribute('data-code', 'xsd');
    await expect(panel(page)).toContainText('GBP');
    // UX P1-1: the markers show in the read-only response editor too.
    await expect(page.locator('.monaco-editor .squiggly-error').first()).toBeAttached({ timeout: 10000 });
  });

  test('a declared fault with HTTP 500 is a "Valid fault"; an undeclared detail is a warning', async ({ page }) => {
    let body = FAULT;
    await open(page, () => ({ status: 500, body }));
    await send(page);
    // SOAP-FAULT-SUMMARY: a one-line summary above the body.
    await expect(page.getByTestId('response-soap-fault')).toHaveText('SOAP Fault · soap:Server: No such symbol · 7');
    await page.getByTestId('response-validate-btn').click();
    await expect(chip(page)).toHaveText('Valid fault', { timeout: 30000 });
    body = env('<soap:Fault><faultcode>soap:Server</faultcode><faultstring>x</faultstring><detail><q:Other/></detail></soap:Fault>');
    await send(page);
    await page.getByTestId('response-validate-btn').click();
    await expect(chip(page)).toHaveText('Fault · 1 warning', { timeout: 30000 });
    await expect(panel(page).getByTestId('validation-issue').first()).toHaveAttribute('data-code', 'undeclared-fault');
  });

  test('RV-2 / RV-6 a declared fault after another detail element is found and checked; a body starting with a comment is XML', async ({ page }) => {
    let body = env('<soap:Fault><faultcode>soap:Server</faultcode><faultstring>x</faultstring><detail><t:Trace xmlns:t="urn:t">1</t:Trace><q:QuoteFault><q:code>oops</q:code></q:QuoteFault></detail></soap:Fault>');
    await open(page, () => ({ status: 500, body }));
    await send(page);
    await page.getByTestId('response-validate-btn').click();
    await expect(chip(page)).toContainText('1 error', { timeout: 30000 });
    await expect(panel(page)).toContainText('oops');
    body = `<!-- generated by the gateway -->\n${OK}`;
    await send(page);
    await page.getByTestId('response-validate-btn').click();
    await expect(chip(page)).toHaveText('Valid', { timeout: 30000 });
  });

  test('an HTML error page is "Not checked"', async ({ page }) => {
    await open(page, () => ({ status: 502, contentType: 'text/html', body: '<!DOCTYPE html><html><body>Bad gateway</body></html>' }));
    await send(page);
    await page.getByTestId('response-validate-btn').click();
    await expect(chip(page)).toHaveText('Not checked', { timeout: 30000 });
    await expect(panel(page).getByTestId('validation-summary')).toContainText('Not checked · the response is not XML');
  });

  test('a fault with HTTP 200 is a warning; the Alt+Shift+R shortcut runs the check', async ({ page }) => {
    await open(page, () => ({ status: 200, body: FAULT }));
    await send(page);
    await page.getByTestId('response-status').click();
    await page.keyboard.press('Escape'); // the chip opens its "Add a test" menu
    await page.keyboard.press('Alt+Shift+KeyR');
    await expect(chip(page)).toHaveText('Fault · 1 warning', { timeout: 30000 });
    await expect(panel(page)).toContainText('HTTP 200');
  });

  test('auto-validate: with the request setting on, every response is checked without a toast', async ({ page }) => {
    await open(page, () => ({ body: OK }));
    // UX-G7: next to the request's Validate button, before the first Send, with all three values.
    await page.getByTestId('req-tab-body').click();
    const auto = page.getByTestId('req-setting-validateResponse');
    await expect(auto).toHaveValue('default');
    await expect(auto.locator('option:checked')).toHaveText('Use global setting (off)');
    await auto.selectOption('true');
    await send(page);
    await expect(chip(page)).toHaveText('Valid', { timeout: 30000 });
    await expect(page.getByTestId('toast-success').filter({ hasText: 'Valid response' })).toHaveCount(0);
    await expect(panel(page)).toHaveCount(0);
  });

  test('a sample response is built from the WSDL, checks itself, switches to the fault and closes @electron', async ({ page }) => {
    let sent = 0;
    await open(page, () => { sent++; return { body: OK }; });
    await page.getByTestId('response-sample-btn').click();
    await expect(page.getByTestId('response-sample-banner')).toContainText('GetQuoteResponse');
    await expect(page.getByTestId('response-sample-banner')).toHaveAttribute('role', 'note');
    await expect(page.getByTestId('response-status')).toHaveText('Sample · 200');
    await expect(chip(page)).toHaveText('Valid', { timeout: 30000 });
    await page.getByTestId('response-sample-variant').selectOption({ label: 'Fault · QuoteFault' });
    await expect(page.getByTestId('response-status')).toHaveText('Sample · 500');
    await expect(chip(page)).toHaveText('Valid fault', { timeout: 30000 });
    await page.getByTestId('response-sample-close').click();
    await expect(page.getByTestId('response-sample-btn')).toBeVisible();
    expect(sent).toBe(0);
  });

  test('UX P3 a sample has no time ("—", not "0 ms"); the generic fault sample is not a success chip', async ({ page }) => {
    await open(page, () => ({ body: OK }), undefined, 'GetQuote', 'soapsamplep3');
    await page.getByTestId('response-sample-btn').click();
    await expect(chip(page)).toHaveText('Valid', { timeout: 30000 });
    await expect(page.getByTestId('response-meta')).toHaveText(/^— ·/);
    await expect(chip(page)).toHaveAttribute('data-tone', 'success');
    await page.getByTestId('response-sample-variant').selectOption({ label: 'SOAP Fault (no detail)' });
    await expect(page.getByTestId('response-status')).toHaveText('Sample · 500');
    await expect(chip(page)).toHaveText('Valid fault', { timeout: 30000 });
    await expect(chip(page)).toHaveAttribute('data-tone', 'info');
  });

  test('SM-1 a sample that fails its own schema check says so in the banner', async ({ page }) => {
    // An abstract element in the output: no sample value can be valid without a substitute the builder does not pick.
    const abstract = WSDL.replace('<xs:element name="price" type="xs:decimal"/>', '<xs:element ref="q:shape"/>')
      .replace('<xs:element name="Ping">', '<xs:element name="shape" abstract="true" type="xs:string"/><xs:element name="Ping">');
    await open(page, () => ({ body: OK }), undefined, 'GetQuote', 'soapsample', abstract);
    await page.getByTestId('response-sample-btn').click();
    await expect(chip(page)).toContainText('error', { timeout: 30000 });
    await expect(page.getByTestId('response-sample-invalid')).toContainText('does not pass its own schema check');
    await page.getByTestId('response-sample-variant').selectOption({ label: 'Fault · QuoteFault' });
    await expect(chip(page)).toHaveText('Valid fault', { timeout: 30000 });
    await expect(page.getByTestId('response-sample-invalid')).toHaveCount(0);
  });

  test('save a response to the request: listed in its Saved responses tab, opens there read-only with secrets masked, rename and delete @electron', async ({ page }) => {
    await open(page, () => ({ body: OK }), [{ key: 'Authorization', value: 'Bearer s3cret', enabled: true }, { key: 'X-Trace', value: 't-1', enabled: true }]);
    await send(page);
    // Labelled buttons: "Save response" keeps it with the request; the download icon is "Download response".
    const saveBtn = page.getByTestId('response-save-snapshot');
    await expect(saveBtn).toHaveText('Save response');
    await expect(page.getByRole('button', { name: 'Download response' })).toBeVisible();
    await expect(page.getByTestId('response-tab-saved')).toHaveText('Saved responses(0)');
    await saveBtn.click();
    const dlg = page.getByTestId('snapshot-dialog');
    await expect(dlg).toContainText('Save this response');
    await expect(page.getByTestId('snapshot-where-note')).toHaveText('Find it later in the Saved responses tab of this request.');
    await expect(page.getByTestId('snapshot-name')).toHaveValue(/^200 OK · \d\d:\d\d$/);
    await expect(page.getByTestId('snapshot-include-secrets')).not.toBeChecked();
    await page.getByTestId('snapshot-name').fill('Happy path');
    await page.getByTestId('snapshot-description-input').fill('USD quote');
    await page.getByTestId('snapshot-save').click();
    await expect(dlg).toHaveCount(0);
    await expect(saveBtn).toHaveText('Response saved');
    await expect(page.getByTestId('saved-responses-count')).toHaveText('1');
    // The tree no longer carries saved responses (no camera, no child rows), and "snapshot" is not shown anywhere.
    await expect(page.getByTestId('snapshot-toggle')).toHaveCount(0);
    await page.getByTestId('response-tab-saved').click();
    // The live response's status and actions stay with the other tabs.
    await expect(page.getByTestId('response-bar-actions')).toHaveCount(0);
    await expect(saveBtn).toHaveCount(0);
    await expect(page.getByTestId('saved-responses-panel')).toContainText('Saved with this request:GetQuote');
    const node = page.getByTestId('snapshot-node');
    await expect(node).toContainText('Happy path');
    await expect(node).toContainText('200');
    await expect(page.locator('body')).not.toContainText(/snapshot/i);
    // UX-I5: the row's name and the description are buttons.
    await node.getByRole('button', { name: 'Happy path', exact: true }).press('Enter');
    await expect(page.getByTestId('snapshot-banner')).toContainText('Happy path');
    await expect(page.getByTestId('snapshot-banner')).toContainText('200 OK');
    // UX P3: one date format with the WSDL tab ("Dec 10, 2026, 10:25 AM").
    await expect(page.getByTestId('snapshot-banner')).toContainText(/Saved [A-Z][a-z]{2} \d{1,2}, \d{4}, \d{1,2}:\d{2}\s?[AP]M/);
    await expect(page.getByTestId('snapshot-description')).toHaveText('USD quote');
    await expect(page.getByTestId('snapshot-description')).toHaveAttribute('aria-expanded', 'false');
    await expect(page.getByTestId('snapshot-compare')).toHaveCount(0); // [UX-I8]
    await page.getByTestId('saved-response-request-toggle').click();
    const headers = page.getByTestId('snapshot-request-headers');
    await expect(headers).toContainText('••••••');
    await expect(headers).not.toContainText('s3cret');
    await expect(headers).toContainText('t-1');
    // The saved response validates against the WSDL like a live one.
    await page.getByTestId('saved-response-view').getByTestId('response-validate-btn').click();
    await expect(page.getByTestId('saved-response-view').getByTestId('response-validation-chip')).toHaveText('Valid', { timeout: 30000 });
    await page.getByTestId('saved-response-back').click();
    await page.getByTestId('response-tab-body').click();
    await expect(saveBtn).toHaveText('Response saved');
    await page.getByTestId('response-tab-saved').click();
    // Rename, then delete (with a confirmation), from the row's ⋮ menu.
    await node.getByTestId('action-menu-btn').click();
    await page.getByTestId('action-menu-rename').click();
    await expect(dlg).toContainText('Edit saved response');
    await page.getByTestId('snapshot-name').fill('Renamed');
    await page.getByTestId('snapshot-save').click();
    await expect(node).toContainText('Renamed');
    await node.getByTestId('action-menu-btn').click();
    await page.getByTestId('action-menu-delete').click();
    await expect(page.getByRole('alertdialog')).toContainText('Delete saved response');
    await page.getByRole('alertdialog').getByRole('button', { name: 'Delete' }).click();
    await expect(page.getByTestId('snapshot-node')).toHaveCount(0);
    await expect(page.getByTestId('saved-responses-empty')).toBeVisible();
    await expect(page.getByTestId('saved-responses-count')).toHaveText('(0)');
    // A new Send shows Body and the button can save again.
    await send(page);
    await expect(page.getByTestId('response-tab-body')).toHaveAttribute('aria-selected', 'true');
    await expect(saveBtn).toHaveText('Save response');
  });

  test('saved responses are readable before any Send, also at 390px with the tab row scrolling inside the pane', async ({ page }) => {
    const { requestId } = await open(page, () => ({ body: OK }));
    const payload = { name: 'תשובה שמורה ארוכה מאוד עם שם בעברית', request: { method: 'POST', url: 'https://mock.test/q', headers: [] }, response: { status: 500, statusText: 'Server Error', headers: {}, body: OK, responseTime: 1, size: OK.length } };
    expect((await page.request.post(`/api/requests/${requestId}/snapshots`, { data: payload })).status()).toBe(201);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload();
    await page.getByTestId('mobile-view-response').click();
    const tab = page.getByTestId('response-tab-saved');
    await expect(tab).toBeVisible();
    await expect(page.getByTestId('saved-responses-count')).toHaveText('1');
    await tab.click();
    const node = page.getByTestId('snapshot-node');
    await expect(node).toContainText('500');
    const name = node.locator('[dir="auto"]');
    await expect(name).toHaveText(payload.name);
    await expect(name).toHaveCSS('text-align', 'left');
    await expect(name).toHaveCSS('text-overflow', 'ellipsis');
    // The page itself never scrolls sideways.
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await page.getByTestId('mobile-view-request').click();
    await page.getByTestId('request-send-btn').click();
    await page.getByTestId('mobile-view-response').click();
    await expect(page.getByTestId('response-status')).toBeVisible();
    await expect(page.getByTestId('response-save-snapshot')).toBeVisible();
    await expect(page.getByTestId('response-save-snapshot')).toHaveText('Save response');
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    const strip = page.getByRole('tablist', { name: 'Response sections' });
    expect(await strip.evaluate((el) => getComputedStyle(el).overflowX)).toBe('auto');
  });

  test('restore puts the saved request back as unsaved changes and keeps current values for masked secrets', async ({ page }) => {
    const { requestId } = await open(page, () => ({ body: OK }), [{ key: 'Authorization', value: 'Bearer s3cret', enabled: true }]);
    await send(page);
    await page.getByTestId('response-save-snapshot').click();
    await page.getByTestId('snapshot-save').click();
    await expect(page.getByTestId('saved-responses-count')).toHaveText('1');
    // Change the URL and save it, then restore the saved response.
    await page.getByTestId('request-url-input').click();
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.type('https://mock.test/other');
    await page.keyboard.press('ControlOrMeta+s');
    await expect.poll(async () => (await (await page.request.get(`/api/requests/${requestId}`)).json()).url).toBe('https://mock.test/other');
    await page.getByTestId('response-tab-saved').click();
    // 44px rows on touch are covered by pointer-coarse; on desktop the ⋮ is at least 24px.
    const btn = page.getByTestId('snapshot-node').getByTestId('action-menu-btn');
    const box = (await btn.boundingBox())!;
    expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(22);
    await btn.click();
    await page.getByTestId('action-menu-restore-request').click();
    await expectToast(page, 'success', 'as unsaved changes');
    await expect(page.getByTestId('request-url-input')).toContainText('https://mock.test/q');
    await expect(page.getByTestId('dirty-indicator').first()).toBeVisible();
    // Saving writes the restored request; the masked Authorization kept its current value.
    await page.getByTestId('request-url-input').click();
    await page.keyboard.press('ControlOrMeta+s');
    await expect.poll(async () => (await (await page.request.get(`/api/requests/${requestId}`)).json()).url).toBe('https://mock.test/q');
    const saved = await (await page.request.get(`/api/requests/${requestId}`)).json();
    expect(saved.headers.find((h: any) => h.key === 'Authorization').value).toBe('Bearer s3cret');
  });

  test('the save dialog warns before saving a body over 512 KB and a binary body', async ({ page }) => {
    let reply = { body: env(`<q:GetQuoteResponse><q:price>1</q:price><q:currency>${'U'.repeat(600 * 1024)}</q:currency></q:GetQuoteResponse>`), contentType: 'text/xml' };
    await open(page, () => reply);
    await send(page);
    await page.getByTestId('response-save-snapshot').click();
    // UX P2-13: the name is focused and selected (type to replace it), and Tab stays in the dialog.
    const nameInput = page.getByTestId('snapshot-name');
    await expect(nameInput).toBeFocused();
    expect(await nameInput.evaluate((el: HTMLInputElement) => [el.selectionStart, el.selectionEnd, el.value.length])).toEqual([0, expect.any(Number), expect.any(Number)]);
    expect(await nameInput.evaluate((el: HTMLInputElement) => el.selectionEnd === el.value.length && el.value.length > 0)).toBe(true);
    await page.keyboard.press('Shift+Tab');
    await page.keyboard.press('Shift+Tab');
    expect(await page.evaluate(() => !!document.activeElement?.closest('[data-testid="snapshot-dialog"]')), 'Shift+Tab stays in the dialog').toBe(true);
    await page.getByTestId('snapshot-save').focus();
    await page.keyboard.press('Tab');
    expect(await page.evaluate(() => !!document.activeElement?.closest('[data-testid="snapshot-dialog"]')), 'Tab from the last control wraps').toBe(true);
    // SN-1: saved responses are published on share links as they are.
    await expect(page.getByTestId('snapshot-share-notice')).toContainText('publish saved responses as they are');
    const warn = page.getByTestId('snapshot-size-warning');
    await expect(warn).toBeVisible();
    await expect(warn).toHaveAttribute('role', 'alert');
    await expect(warn).toContainText('first 512 KB');
    await page.getByTestId('snapshot-cancel').click();
    reply = { body: '\u0089PNG\r\n\u001a\n\u0000\u0000binary', contentType: 'image/png' };
    await send(page);
    await page.getByTestId('response-save-snapshot').click();
    await expect(warn).toBeVisible();
    await expect(warn).toContainText('binary');
  });

  test('a secret variable value written out in the body, a header or the URL is saved as {{name}}', async ({ page }) => {
    const { collectionId, requestId, wsId } = await open(page, () => ({ body: OK }));
    expect((await page.request.put(`/api/collections/${collectionId}`, { data: { variables: [{ key: 'apiKey', value: 'k-SECRET-123', type: 'secret', enabled: true }, { key: 'plain', value: 'p-VISIBLE-9', enabled: true }] } })).ok()).toBeTruthy();
    expect((await page.request.put(`/api/requests/${requestId}`, { data: {
      url: 'https://mock.test/q?k=k-SECRET-123',
      headers: [{ key: 'X-Key', value: 'k-SECRET-123', enabled: true }, { key: 'X-Plain', value: 'p-VISIBLE-9', enabled: true }],
      body: { mode: 'raw', rawLanguage: 'xml', raw: env('<q:GetQuote><q:symbol>k-SECRET-123</q:symbol></q:GetQuote>') },
    } })).ok()).toBeTruthy();
    await page.reload();
    for (const n of ['QuoteSvc', 'QuoteService', 'QuoteSoap']) await expandNode(page, n);
    await page.getByTestId('node-GetQuote').click();
    await send(page);
    await page.getByTestId('response-save-snapshot').click();
    await page.getByTestId('snapshot-save').click();
    await expect(page.getByTestId('saved-responses-count')).toHaveText('1');
    const [s] = await (await page.request.get(`/api/workspaces/${wsId}/snapshots`)).json();
    const rec = await (await page.request.get(`/api/snapshots/${s._id}`)).json();
    expect(JSON.stringify(rec.request)).not.toContain('k-SECRET-123');
    expect(rec.request.body.raw).toContain('<q:symbol>{{apiKey}}</q:symbol>');
    expect(rec.request.url).toBe('https://mock.test/q?k={{apiKey}}');
    expect(rec.request.headers.find((h: any) => h.key === 'X-Key').value).toBe('{{apiKey}}');
    expect(rec.request.headers.find((h: any) => h.key === 'X-Plain').value).toBe('p-VISIBLE-9');
  });

  test('duplicate and copy to workspace take the saved responses along', async ({ page }) => {
    const { requestId, wsId } = await open(page, () => ({ body: OK }));
    const payload = { name: 'Happy path', request: { method: 'POST', url: 'https://mock.test/q', headers: [] }, response: { status: 200, statusText: 'OK', headers: {}, body: OK, responseTime: 1, size: OK.length } };
    expect((await page.request.post(`/api/requests/${requestId}/snapshots`, { data: payload })).status()).toBe(201);
    await page.reload();
    for (const n of ['QuoteSvc', 'QuoteService', 'QuoteSoap']) await expandNode(page, n);
    // The count is on the Saved responses tab of the opened request.
    const countOf = async (name: string) => { await page.getByTestId(`node-${name}`).click(); return page.getByTestId('saved-responses-count'); };
    await expect(await countOf('GetQuote')).toHaveText('1');
    // Duplicate (tree menu)
    const node = page.locator('[data-testid="node-container"]', { has: page.getByTestId('node-GetQuote') }).first();
    await node.hover();
    await node.getByTestId('action-menu-btn').click();
    await page.getByTestId('action-menu-duplicate').click();
    await expect(await countOf('GetQuote (Copy)')).toHaveText('1');
    // Copy to workspace (same workspace, the collection root)
    await node.hover();
    await node.getByTestId('action-menu-btn').click();
    await page.getByTestId('action-menu-copy-to-workspace').click();
    await page.getByTestId('copy-submit-btn').click();
    await expect(page.getByTestId('copy-to-workspace-modal')).toBeHidden();
    const list = await (await page.request.get(`/api/workspaces/${wsId}/snapshots`)).json();
    expect(list.map((s: any) => s.name)).toEqual(['Happy path', 'Happy path', 'Happy path']);
    expect(new Set(list.map((s: any) => s.requestId)).size).toBe(3);
  });

  test('the API refuses a 51st saved response for a request (409)', async ({ page }) => {
    const { requestId } = await open(page, () => ({ body: OK }));
    const payload = (i: number) => ({ name: `s${i}`, request: { method: 'POST', url: 'https://mock.test/q', headers: [] }, response: { status: 200, statusText: 'OK', headers: {}, body: OK, responseTime: 1, size: OK.length } });
    for (let i = 0; i < 50; i++) expect((await page.request.post(`/api/requests/${requestId}/snapshots`, { data: payload(i) })).status()).toBe(201);
    const over = await page.request.post(`/api/requests/${requestId}/snapshots`, { data: payload(51) });
    expect(over.status()).toBe(409);
    expect((await over.json()).code).toBe('SNAPSHOT_LIMIT');
  });
});

test('[TEST-FROM-RESPONSE] tests are added from a value, the status and the whole response, and run on the next Send @electron', async ({ page }) => {
  await registerUser(page, 'testfrom');
  let status: unknown = 'NEW';
  await page.route('https://mock.com/order', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ data: { status, items: [{ qty: 2 }] } }) }));
  await page.getByTestId('create-request-btn').click();
  await page.getByTestId('request-url-input').fill('https://mock.com/order');
  const send = async () => { await page.getByTestId('request-send-btn').click(); await expect(page.getByTestId('response-status')).toContainText('200'); };
  await send();
  const lines = page.getByTestId('response-body-viewer').locator('.view-lines');
  const menu = page.getByTestId('value-menu');
  await expect(lines).toContainText('NEW');

  // Right-click on a value: its path is the heading, "exists" is first, and we stay on the response.
  await lines.getByText('"NEW"').click({ button: 'right' });
  await expect(page.getByTestId('value-menu-head')).toContainText('data.status');
  await expect(page.locator('.monaco-menu')).toHaveCount(0);
  await expect(menu.getByTestId('add-test-exists')).toBeFocused();
  await menu.getByTestId('add-test-equals').click();
  await expectToast(page, 'success', 'data.status equals "NEW". Runs on the next Send. Save keeps it.');
  await expect(lines).toBeVisible();

  // The keyboard: focus is back on the body, the arrows move and Shift+F10 opens the menu of that line.
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Shift+F10');
  await expect(page.getByTestId('value-menu-head')).toContainText('data.items');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Alt+Shift+KeyE');
  await expect(page.getByTestId('value-menu-head')).toContainText('data.items');
  await page.keyboard.press('Escape');

  // The button is about the value that was clicked.
  await lines.getByText('2', { exact: true }).click();
  await page.getByTestId('add-test-btn').click();
  await expect(page.getByTestId('value-menu-head')).toContainText('data.items[0].qty');
  await page.keyboard.press('Escape');

  // The status chip: the status and the structure of the whole response, then Show in Tests.
  await page.getByTestId('response-status').click();
  await menu.getByTestId('add-test-schema').click();
  await expectToast(page, 'success', 'Status code is 200 and Response structure');
  await page.getByTestId('toast-show-test').click();
  // The first lines of what was added: the editor renders only what fits, and the desktop window is lower.
  await expect(page.getByTestId('monaco-editor-container').locator('.view-lines')).toContainText('Response structure');
  await page.getByTestId('response-status').click();
  await expect(menu.getByTestId('add-test-schema')).toBeDisabled();
  await page.keyboard.press('Escape');

  await send();
  await page.getByTestId('response-tab-test_results').click();
  await expect(page.getByTestId('test-results-summary')).toHaveText('Passed (3/3)');

  status = 7;
  await send();
  await expect(page.getByTestId('test-results-summary')).toHaveText('Failed 2 of 3');
  await expect(page.getByTestId('test-result-item').filter({ hasText: 'Response structure' })).toContainText('data.status must be string');

  // Ctrl+F and the find widget's own context menu are as before.
  await page.getByTestId('response-tab-body').click();
  await lines.getByText('7', { exact: true }).click();
  await page.keyboard.press('ControlOrMeta+KeyF');
  const find = page.getByTestId('response-body-viewer').locator('.find-widget');
  await expect(find).toBeVisible();
  await find.locator('textarea, input').first().click({ button: 'right' });
  await expect(menu).toHaveCount(0);
});
