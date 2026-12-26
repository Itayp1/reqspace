import { test as base, chromium, expect, API_URL } from '../fixtures';
import path from 'path';
import http from 'node:http';
import { statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { seedRequest } from '../requests/seed';

const extensionPath = path.join(__dirname, '../../../extension');

const test = base.extend<{
  context: any;
  extensionId: string;
}>({
  context: async ({ baseURL }, use) => {
    const context = await chromium.launchPersistentContext('', {
      baseURL,
      // New headless Chromium (channel 'chromium') is the one mode that still loads extensions.
      channel: 'chromium',
      headless: true,
      args: [
        `--disable-extensions-except=${extensionPath}`,
        `--load-extension=${extensionPath}`,
      ],
    });
    // The extension only serves allow-listed origins and stacks run on their own ports, so allow this one.
    let [worker] = context.serviceWorkers();
    if (!worker) worker = await context.waitForEvent('serviceworker');
    await worker.evaluate((origin) => (globalThis as any).chrome.storage.local.set({ originAllowlist: [origin] }), new URL(baseURL!).origin);
    await use(context);
    await context.close();
  },
  extensionId: async ({ context }, use) => {
    let [background] = context.serviceWorkers();
    if (!background)
      background = await context.waitForEvent('serviceworker');

    const extensionId = background.url().split('/')[2];
    await use(extensionId);
  },
});

test('extension transport works', async ({ page }) => {
  test.setTimeout(120_000); // a fresh profile cold-loads the Vite client, then the context has to shut down
  await page.goto('/');

  // Wait for extension to be detected
  const isInstalled = await page.evaluate(() => {
    return new Promise(resolve => {
      // The client pings immediately on load, but in case of race conditions,
      // ping again.
      window.postMessage({ source: 'reqspace-client', type: 'REQSPACE_PING' }, '*');
      
      const listener = (event: MessageEvent) => {
        if (event.data?.type === 'REQSPACE_PONG') {
          window.removeEventListener('message', listener);
          resolve(true);
        }
      };
      window.addEventListener('message', listener);
      setTimeout(() => resolve(false), 2000);
    });
  });
  
  expect(isInstalled).toBeTruthy();
  
  // The actual transport logic needs the UI to select it, but we can call it manually
  const res = await page.evaluate(async (apiUrl) => {
    // Assuming the app has a way to test it, or we just call the transport layer
    return new Promise(resolve => {
      const id = 'test-id-123';
      const listener = (event: MessageEvent) => {
        if (event.data?.type === 'REQSPACE_RESPONSE' && event.data.id === id) {
          window.removeEventListener('message', listener);
          resolve(event.data.response);
        }
      };
      window.addEventListener('message', listener);
      window.postMessage({
        source: 'reqspace-client',
        type: 'REQSPACE_SEND',
        id,
        payload: {
          method: 'GET',
          url: `${apiUrl}/api/auth/me`,
          headers: {}
        }
      }, '*');
    });
  }, API_URL);
  
  expect((res as any).status).toBeDefined();
});

test('a 230 MB response streams through the real extension: stalls at the cap, survives idling, then saves to disk', async ({ page }) => {
  test.setTimeout(900_000);
  // No CORS header: a plain browser fetch() cannot read this, so only the extension can deliver it.
  const chunk = Buffer.alloc(1024 * 1024, 'a');
  const srv = http.createServer((_q, res) => {
    res.writeHead(200, { 'content-type': 'text/plain' });
    let sent = 0;
    const go = () => { while (sent < 230 && !res.destroyed) { sent++; if (!res.write(chunk)) return void res.once('drain', go); } res.end(); };
    go();
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${(srv.address() as any).port}/big`;
  // The native save dialog cannot be driven, so stand in for showSaveFilePicker and count the bytes written.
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
  try {
    await seedRequest(page, 'extreal', url);
    await page.getByTestId('request-send-btn').click();
    const t0 = Date.now();
    await expect(page.getByTestId('oversized-response')).toContainText('over 200 MB', { timeout: 180_000 });
    console.log(`[extension stream] cap reached after ${((Date.now() - t0) / 1000).toFixed(1)}s`);
    await expect(page.getByRole('button', { name: 'Render Anyway' })).toHaveCount(0);
    // Longer than a service worker's 30 s idle limit: the download must still be there.
    await page.waitForTimeout(35_000);
    await page.getByTestId('oversized-save').click();
    await expect(page.getByTestId('oversized-result')).toContainText('Saved', { timeout: 300_000 });
    expect(await page.evaluate(() => (window as any).__saved)).toEqual({ bytes: 230 * 1024 * 1024, closed: true });
  } finally {
    srv.closeAllConnections();
    srv.close();
  }
});

test('the popup loads without errors, lists the allowed origins and adds one', async ({ context, extensionId, baseURL }) => {
  const popup = await context.newPage();
  const errors: string[] = [];
  popup.on('pageerror', (e: Error) => errors.push(e.message));
  await popup.goto(`chrome-extension://${extensionId}/popup.html`);
  await expect(popup.locator('#allowedOrigins')).toContainText(new URL(baseURL!).origin);
  await popup.locator('#originInput').fill('https://added.example:8443/path');
  await popup.locator('#originInput').press('Enter');
  await expect(popup.locator('#allowedOrigins')).toContainText('https://added.example:8443');
  expect(errors).toEqual([]);
});

test('[SEC-L9] a new install allows no site', async ({ context, extensionId }) => {
  const popup = await context.newPage();
  await popup.goto(`chrome-extension://${extensionId}/popup.html`);
  // The fixture allowed the app's own origin; without any stored list the list is empty.
  await popup.evaluate(() => (globalThis as any).chrome.storage.local.remove('originAllowlist'));
  await popup.reload();
  await expect(popup.locator('#allowedOrigins')).toHaveText('No sites allowed yet.');
  await expect(popup.getByRole('link', { name: 'Documentation' })).toHaveAttribute('href', 'https://reqspace-docs.aidigitalservices.org/browser-extension');
});

test('the popup status says whether the current tab is a connected reqSpace page', async ({ context, extensionId, page, baseURL }) => {
  const popup = await context.newPage();
  await popup.goto(`chrome-extension://${extensionId}/popup.html`);
  // Click without focusing the popup: like the real popup, it must report on the tab behind it.
  const testTab = async (tab: any) => {
    await tab.bringToFront();
    await popup.evaluate(() => { document.getElementById('testResult')!.textContent = ''; document.getElementById('testBtn')!.click(); });
  };
  const result = popup.locator('#testResult');

  await page.goto('/');
  await testTab(page);
  await expect(result).toContainText('Requests from this reqSpace tab go through the extension');
  await expect(popup.locator('#statusLabel')).toHaveText('Connected');
  await expect(popup.locator('#update')).toBeHidden(); // same version as the server ships

  // The server ships a newer package: the popup offers the download.
  await context.route('**/extension/version.json', (route: any) => route.fulfill({ json: { version: '99.0.0', changelog: [] } }));
  await testTab(page);
  await expect(popup.locator('#update')).toContainText('Version 99.0.0 is available');
  await context.unroute('**/extension/version.json');

  const other = await context.newPage();
  await context.route('https://other.test/**', (route: any) => route.fulfill({ status: 200, contentType: 'text/html', body: '<p>other</p>' }));
  await other.goto('https://other.test/');
  await testTab(other);
  await expect(result).toContainText('Allow https://other.test to send requests');
  await expect(popup.locator('#statusLabel')).toHaveText('This site is not allowed');

  await popup.evaluate(() => (globalThis as any).chrome.storage.local.set({ originAllowlist: [] }));
  await page.reload();
  await testTab(page);
  await expect(result).toContainText(`Allow ${new URL(baseURL!).origin} to send requests`);
  // One click on the status action allows the tab's site.
  await popup.getByRole('button', { name: 'Allow this site' }).click();
  await expect(popup.locator('#allowedOrigins')).toContainText(new URL(baseURL!).origin);
});

test('the options page adds a site when Enter is pressed and rejects a bad address', async ({ context, extensionId }) => {
  const options = await context.newPage();
  await options.goto(`chrome-extension://${extensionId}/options.html`);
  const input = options.locator('#newOrigin');
  await input.fill('not an address *');
  await input.press('Enter');
  await expect(input).toHaveAttribute('aria-invalid', 'true');
  await expect(options.locator('#error')).not.toBeEmpty();
  await input.fill('https://enter.example:8443/path');
  await input.press('Enter');
  await expect(options.locator('#list')).toContainText('https://enter.example:8443');
});

test('the content script only runs on allowed origins: silent elsewhere, injected right after the origin is added', async ({ context, extensionId, page, baseURL }) => {
  const origin = new URL(baseURL!).origin;
  const popup = await context.newPage();
  await popup.goto(`chrome-extension://${extensionId}/popup.html`);
  // Records every message the extension posts to the page.
  const heard = () => page.evaluate(() => new Promise<string[]>((resolve) => {
    const got: string[] = [];
    window.addEventListener('message', (e) => { if (e.data?.source === 'reqspace-extension') got.push(e.data.type); });
    window.postMessage({ source: 'reqspace-client', type: 'REQSPACE_PING' }, '*');
    setTimeout(() => resolve(got), 1500);
  }));

  await popup.evaluate(() => (globalThis as any).chrome.storage.local.set({ originAllowlist: [] }));
  await page.goto('/');
  expect(await heard()).toEqual([]); // not even "not allowed": the script is not on this page

  await popup.locator('#originInput').fill(origin);
  await popup.locator('#originInput').press('Enter');
  await expect.poll(heard, { timeout: 15_000 }).toContain('REQSPACE_PONG'); // injected into the open tab, no reload
});

test('a 6 MB response through the real extension is downloaded automatically', async ({ page }) => {
  test.setTimeout(120_000);
  // No CORS header, so only the extension can deliver it.
  const big = 'a'.repeat(6 * 1024 * 1024);
  const srv = http.createServer((_q, res) => { res.writeHead(200, { 'content-type': 'text/plain' }); res.end(big); });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  try {
    await seedRequest(page, 'extauto', `http://127.0.0.1:${(srv.address() as any).port}/big`);
    const downloading = page.waitForEvent('download', { timeout: 60_000 });
    await page.getByTestId('request-send-btn').click();
    expect(statSync(await (await downloading).path()).size).toBe(big.length);
    await expect(page.getByTestId('large-response-saved')).toBeVisible();
  } finally {
    srv.closeAllConnections();
    srv.close();
  }
});


test('[EXT-SETTINGS] the real extension honours the timeout and "Follow redirects: off"', async ({ page }) => {
  test.setTimeout(120_000);
  const srv = http.createServer((req, res) => {
    if (req.url === '/slow') return; // never answers
    if (req.url === '/moved') { res.writeHead(302, { location: '/there' }); return res.end(); }
    res.end('followed');
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(srv.address() as any).port}`;
  const send = (payload: object) => page.evaluate((p) => new Promise<any>((resolve) => {
    const id = Math.random().toString(36).slice(2);
    const listener = (e: MessageEvent) => {
      if (e.data?.id !== id || e.data.source !== 'reqspace-extension' || e.data.type !== 'REQSPACE_RESPONSE') return;
      window.removeEventListener('message', listener);
      resolve(e.data.response);
    };
    window.addEventListener('message', listener);
    window.postMessage({ source: 'reqspace-client', type: 'REQSPACE_SEND', id, payload: { method: 'GET', headers: {}, ...p } }, '*');
  }), payload);
  try {
    await page.goto('/');
    await page.waitForTimeout(500); // the content script announces itself
    expect(await send({ url: `${base}/moved`, followRedirects: false })).toMatchObject({ status: 302, headers: { location: '/there' } });
    expect((await send({ url: `${base}/slow`, timeout: 500 })).error).toBe('Request timed out after 500 ms');
  } finally {
    srv.closeAllConnections();
    srv.close();
  }
});

/** Answers with the size and sha256 of what arrived (a form-data file part: of the part). */
async function hashServer() {
  const srv = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    let body = Buffer.concat(chunks);
    const type = String(req.headers['content-type']);
    if (type.startsWith('multipart/')) body = Buffer.from(await ((await new Response(body, { headers: { 'content-type': type } }).formData()).get('f') as File).arrayBuffer());
    res.end(JSON.stringify({ size: body.length, sha256: createHash('sha256').update(body).digest('hex'), type }));
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${(srv.address() as any).port}/up`, close: () => { srv.closeAllConnections(); srv.close(); } };
}

test('[FILE-ATTACH] binary and form-data files of several chunks go through the real extension unchanged', async ({ page }) => {
  test.setTimeout(120_000);
  const srv = await hashServer();
  const SIZE = 6 * 1024 * 1024 + 123; // over the 4-chunk upload window
  const bytes = Buffer.alloc(SIZE);
  for (let i = 0; i < SIZE; i += 4) bytes.writeUInt32LE((i * 2654435761) >>> 0, Math.min(i, SIZE - 4));
  const expected = { size: SIZE, sha256: createHash('sha256').update(bytes).digest('hex') };
  try {
    await seedRequest(page, 'extfiles', srv.url);
    await page.getByTestId('method-select').selectOption('POST');
    await page.getByTestId('req-tab-body').click();
    await page.getByTestId('body-mode-binary').click();
    await page.getByTestId('body-binary-input').setInputFiles({ name: 'blob.bin', mimeType: 'application/octet-stream', buffer: bytes });
    await page.getByTestId('request-send-btn').click();
    await expect(page.locator('.monaco-editor').last()).toContainText(expected.sha256, { timeout: 60_000 });

    await page.getByTestId('body-mode-form-data').click();
    await page.getByTestId('kv-key-0').fill('f');
    await page.getByLabel('Type, row 1').selectOption('file');
    await page.getByTestId('kv-file-0').setInputFiles({ name: 'part.bin', mimeType: 'application/octet-stream', buffer: bytes });
    await page.getByTestId('request-send-btn').click();
    await expect(page.locator('.monaco-editor').last()).toContainText('multipart/form-data', { timeout: 60_000 });
    await expect(page.locator('.monaco-editor').last()).toContainText(expected.sha256);

    // An older installed extension cannot take files: the page says so instead of sending something else.
    await page.evaluate(() => window.postMessage({ source: 'reqspace-extension', type: 'REQSPACE_PONG', version: '1.3.0' }, '*'));
    await page.getByTestId('request-send-btn').click();
    await expect(page.locator('.monaco-editor').last()).toContainText('is too old to send files. Update it to 1.4.0 or newer');
  } finally {
    srv.close();
  }
});

/** Sends every payload through the real extension at once, from the open reqSpace page. */
async function sendAllAtOnce(page: any, payloads: any[]) {
  return page.evaluate((list: any[]) => Promise.all(list.map((payload, n) => new Promise<any>((resolve) => {
    const id = `par-${n}-${Math.random()}`;
    const chunks: ArrayBuffer[] = [];
    let head: any;
    // Files are made in the page: n+3 MB, each filled with its own byte.
    if (payload.fileMb) {
      const blob = new Blob([new Uint8Array(payload.fileMb * 1024 * 1024).fill(payload.fill)], { type: 'application/octet-stream' });
      payload.body = payload.multipart
        ? { _isFormData: true, items: [{ key: 'tag', type: 'text', value: payload.tag }, { key: 'file', type: 'file', blob, filename: `${payload.tag}.bin` }] }
        : { _isBinary: true, blob };
    }
    window.addEventListener('message', async function on(e: MessageEvent) {
      const m = e.data;
      if (m?.source !== 'reqspace-extension' || m.id !== id) return;
      if (m.type === 'REQSPACE_RESPONSE') {
        head = m.response;
        if (head.error) { window.removeEventListener('message', on); resolve({ error: head.error }); }
      } else if (m.type === 'REQSPACE_CHUNK') {
        chunks.push(m.data);
        window.postMessage({ source: 'reqspace-client', type: 'REQSPACE_ACK', id }, '*');
      } else if (m.type === 'REQSPACE_END') {
        window.removeEventListener('message', on);
        resolve({ status: head.status, headers: head.headers, text: await new Blob(chunks).text() });
      }
    });
    window.postMessage({ source: 'reqspace-client', type: 'REQSPACE_SEND', id, payload }, '*');
  }))), payloads);
}

/** Answers only once `expected` requests are in flight together, so the test proves they overlap. */
async function barrierServers(expected: number, count: number) {
  const waiting: Array<() => void> = [];
  const servers = Array.from({ length: count }, () => http.createServer((req, res) => {
    const parts: Buffer[] = [];
    req.on('data', (c) => parts.push(c));
    req.on('end', () => {
      const body = Buffer.concat(parts);
      const tag = new URL(req.url!, 'http://x').searchParams.get('tag') ?? String(req.headers['x-tag']);
      waiting.push(() => {
        res.writeHead(200, { 'content-type': 'application/json', 'set-cookie': `s=${req.headers['x-tag']}` });
        res.end(JSON.stringify({ tag, xTag: req.headers['x-tag'], leaked: req.headers['x-reqspace-rid'] ?? null, cookie: req.headers.cookie ?? null, ua: req.headers['user-agent'], size: body.length, sha: createHash('sha256').update(body).digest('hex'), body: body.length < 200 ? body.toString() : undefined }));
      });
      if (waiting.length === expected) waiting.splice(0).forEach((answer) => answer());
    });
  }));
  await Promise.all(servers.map((s) => new Promise<void>((r) => s.listen(0, '127.0.0.1', r))));
  return { urls: servers.map((s) => `http://127.0.0.1:${(s.address() as any).port}`), close: () => servers.forEach((s) => { s.closeAllConnections(); s.close(); }) };
}

test('[PARALLEL] 5 REST requests and 5 file uploads at once each get their own answer', async ({ page }) => {
  // Two hosts: Chrome opens at most 6 connections to one.
  const { urls: [rest, files], close } = await barrierServers(10, 2);
  try {
    await page.goto('/');
    const payloads = [
      ...[0, 1, 2, 3, 4].map((n) => ({ method: 'POST', url: `${rest}/rest?tag=rest${n}`, headers: { 'x-tag': `rest${n}`, 'content-type': 'text/plain', cookie: `who=rest${n}` }, body: `body-of-rest${n}` })),
      ...[0, 1, 2, 3, 4].map((n) => ({ method: 'POST', url: `${files}/up?tag=file${n}`, headers: { 'x-tag': `file${n}` }, tag: `file${n}`, fileMb: 3 + n, fill: 65 + n, multipart: n % 2 === 1 })),
    ];
    const answers = await sendAllAtOnce(page, payloads);
    answers.forEach((a: any, i: number) => {
      expect(a.error).toBeUndefined();
      const got = JSON.parse(a.text);
      const want = payloads[i] as any;
      const tag = want.headers['x-tag'];
      expect([got.tag, got.xTag, got.leaked]).toEqual([tag, tag, null]); // the extension's own marker never leaves the browser
      expect(a.headers['set-cookie']).toEqual([`s=${tag}`]);
      if (!want.fileMb) expect([got.body, got.cookie]).toEqual([`body-of-${tag}`, `who=${tag}`]);
      else if (!want.multipart) expect(got.sha).toBe(createHash('sha256').update(Buffer.alloc(want.fileMb * 1024 * 1024, want.fill)).digest('hex'));
      else expect(got.size).toBeGreaterThan(want.fileMb * 1024 * 1024);
    });
  } finally {
    close();
  }
});

test('[PARALLEL] requests to the same URL keep their own cookie, user agent and Set-Cookie', async ({ page }) => {
  const { urls: [url], close } = await barrierServers(1, 1);
  try {
    await page.goto('/');
    const payloads = [0, 1, 2, 3, 4].map((n) => ({
      method: 'GET', url: `${url}/same`,
      // The last one sends no cookie of its own and must not pick up a neighbour's.
      headers: n < 4 ? { 'x-tag': `u${n}`, cookie: `who=u${n}`, 'user-agent': `agent-u${n}` } : { 'x-tag': `u${n}` },
    }));
    const answers = await sendAllAtOnce(page, payloads);
    const got = answers.map((a: any) => { const g = JSON.parse(a.text); return [g.xTag, g.cookie, String(g.ua).startsWith('agent-') ? g.ua : 'own', a.headers['set-cookie']?.join()]; });
    expect(got).toEqual([0, 1, 2, 3, 4].map((n) => (n < 4 ? [`u${n}`, `who=u${n}`, `agent-u${n}`, `s=u${n}`] : [`u${n}`, null, 'own', `s=u${n}`])));
  } finally {
    close();
  }
});

test('[PARALLEL] a request waiting for its turn on a URL can be canceled', async ({ page }) => {
  // Never answers the first request until told to, so a second one with another cookie has to wait.
  const held: Array<() => void> = [];
  const seen: string[] = [];
  const srv = http.createServer((req, res) => { seen.push(String(req.headers.cookie)); held.push(() => { res.writeHead(200); res.end('ok'); }); });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${(srv.address() as any).port}/slow`;
  try {
    await page.goto('/');
    await page.evaluate((u) => {
      const w = window as any;
      w.results = {};
      window.addEventListener('message', (e) => { if (e.data?.type === 'REQSPACE_RESPONSE') w.results[e.data.id] = e.data.response; });
      w.send = (id: string) => window.postMessage({ source: 'reqspace-client', type: 'REQSPACE_SEND', id, payload: { method: 'GET', url: u, headers: { cookie: `who=${id}` } } }, '*');
      w.send('a');
    }, url);
    await expect.poll(() => seen.length).toBe(1);
    await page.evaluate(() => (window as any).send('b'));
    await page.waitForTimeout(500);
    expect(seen).toEqual(['who=a']); // b waits
    await page.evaluate(() => window.postMessage({ source: 'reqspace-client', type: 'REQSPACE_CANCEL', id: 'b' }, '*'));
    await expect.poll(() => page.evaluate(() => (window as any).results.b?.error)).toBe('Request was canceled by user.');
    held.shift()!();
    await expect.poll(() => page.evaluate(() => (window as any).results.a?.status)).toBe(200);
    // The URL is free again.
    await page.evaluate(() => (window as any).send('c'));
    await expect.poll(() => seen).toEqual(['who=a', 'who=c']);
    held.shift()!();
    await expect.poll(() => page.evaluate(() => (window as any).results.c?.status)).toBe(200);
  } finally {
    srv.closeAllConnections();
    srv.close();
  }
});

test('[FILE-VARS] a full disk in the extension is "Not sent", with what to do, not a generic error', async ({ page }) => {
  const srv = await hashServer();
  try {
    await seedRequest(page, 'extdisk', srv.url);
    await page.getByTestId('method-select').selectOption('POST');
    await page.getByTestId('req-tab-body').click();
    await page.getByTestId('body-mode-binary').click();
    await page.getByTestId('body-binary-input').setInputFiles({ name: 'blob.bin', mimeType: 'application/octet-stream', buffer: Buffer.alloc(2048, 3) });
    // The extension's own answer when it cannot stage the file on the browser's disk (extension/background.js).
    await page.evaluate(() => window.addEventListener('message', (e) => {
      if (e.data?.source === 'reqspace-client' && e.data.type === 'REQSPACE_SEND') window.postMessage({ source: 'reqspace-extension', type: 'REQSPACE_RESPONSE', id: e.data.id, response: { error: 'Not enough disk space to send this file through the extension.' } }, '*');
    }));
    await page.getByTestId('request-send-btn').click();
    await expect(page.getByTestId('response-status')).toContainText('Not sent');
    await expect(page.getByTestId('toast-error')).toContainText('Not sent');
    await expect(page.getByTestId('toast-error')).toContainText('Not enough disk space to send this file through the extension.');
    const body = page.locator('.monaco-editor').last();
    await expect(body).toContainText('The extension copies blob.bin (2 KB) to the browser\'s disk before it sends it, and the disk is too full.');
    await expect(body).toContainText('Free up at least 2 KB of disk space and send again, or send it with the desktop app.');
  } finally {
    srv.close();
  }
});

// UX-N6: the Get app dialog explains itself, uses one name for the extension and closes with "Close".
test('[UX-N6] Get app names the extension once and offers the desktop download for this system', async ({ page }) => {
  const { registerUser } = await import('../helpers');
  await registerUser(page, 'getappn6');
  await page.getByTestId('get-app-btn').click();
  const dialog = page.getByRole('dialog', { name: 'Get the reqSpace extension or app' });
  await expect(dialog.getByTestId('gx-lead')).toContainText('The reqSpace extension, or the desktop app, sends the request for you.');
  await expect(dialog).not.toContainText('CORS');
  await expect(dialog.getByTestId('gx-desktop')).toBeVisible();
  await dialog.getByTestId('gx-dismiss').click();
  await expect(dialog).toBeHidden();
});
