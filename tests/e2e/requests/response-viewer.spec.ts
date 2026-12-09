import http from 'node:http';
import { statSync } from 'node:fs';
import { test, expect } from '../fixtures';
import { type Page } from '@playwright/test';
import { scene } from '../scene';
import { registerUser } from '../helpers';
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

  test('Test Results and Code Generation Modal', async ({ page }) => {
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

    // Check Test Results tab
    await page.click('[data-testid="response-tab-test_results"]');
    const testResultItem = page.locator('[data-testid="test-result-item"]');
    await expect(testResultItem).toBeVisible();
    await expect(testResultItem.locator('[data-testid="test-result-status"]')).toHaveText('PASS');
    await expect(testResultItem.locator('[data-testid="test-result-name"]')).toHaveText('Status 200');

    // Click Code Generation
    await page.click('[data-testid="codegen-btn"]');
    
    // Verify Modal
    const codeGenModal = page.locator('[data-testid="codegen-modal"]');
    await expect(codeGenModal).toBeVisible();

    // Check Curl
    await page.click('[data-testid="codegen-lang-curl"]');
    await expect(page.locator('[data-testid="codegen-code-block"]')).toContainText('curl -X GET \'https://httpbin.org/get\'');

    // Check Python
    await page.click('[data-testid="codegen-lang-python-requests"]');
    await expect(page.locator('[data-testid="codegen-code-block"]')).toContainText('import requests');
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
    await expect(page.locator('iframe[title="Response HTML Preview"]')).toBeVisible();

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
  const filter = page.getByPlaceholder('Filter JSON...');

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

// QA-55 / QA-78: dragging the request/response splitter resizes the panes and selects no text.
test('QA-55: dragging the splitter up makes the response pane taller', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 }); // the split starts at 50/50, so it needs room to grow
  await scene(page);
  const pane = page.getByTestId('response-pane');
  const before = (await pane.boundingBox())!.height;
  const box = (await page.getByTestId('response-splitter').boundingBox())!;
  const x = box.x + box.width / 2, y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y - 40, { steps: 5 });
  await page.mouse.up();
  expect((await pane.boundingBox())!.height).toBeGreaterThan(before + 30);
  expect(await page.evaluate(() => window.getSelection()?.toString())).toBe('');
});

test('[UI-F11] the response gets half the height, keeps a dragged height after reload, double-click resets', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await scene(page);
  const pane = page.getByTestId('response-pane');
  const initial = (await pane.boundingBox())!.height;
  expect(initial).toBeGreaterThanOrEqual(380);
  const box = (await page.getByTestId('response-splitter').boundingBox())!;
  const x = box.x + box.width / 2, y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y - 60, { steps: 5 });
  await page.mouse.up();
  const dragged = (await pane.boundingBox())!.height;
  expect(dragged).toBeGreaterThan(initial + 40);
  await page.reload();
  await expect.poll(async () => Math.abs(((await pane.boundingBox())?.height ?? 0) - dragged)).toBeLessThanOrEqual(1);
  await page.getByTestId('response-splitter').dblclick();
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
    await page.getByTitle('Save Response').click();
    await dl;
  });
});
