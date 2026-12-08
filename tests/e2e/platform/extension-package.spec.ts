import { test, expect, API_URL } from '../fixtures';
import { request as pwRequest } from '@playwright/test';
import { registerUser } from '../helpers';
import http from 'http';
import { seedRequest } from '../requests/seed';
import fs from 'fs';
import path from 'path';

test.describe('extension download', () => {
  test.describe('R2.5 extension download', () => {
    test('[R2.5] /extension/reqspace-transport.zip is served as a valid zip containing manifest.json', async () => {
      const ctx = await pwRequest.newContext({
        baseURL: API_URL,
        extraHTTPHeaders: { 'X-Forwarded-For': `10.${230 + Math.floor(Math.random() * 20)}.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250) + 1}` },
      });
      const res = await ctx.get('/extension/reqspace-transport.zip');
      expect(res.status()).toBe(200);
      expect(res.headers()['content-type']).toMatch(/zip/);
      const buf = await res.body();
      expect(buf.subarray(0, 4).toString('hex')).toBe('504b0304'); // PK\x03\x04
      expect(buf.includes(Buffer.from('manifest.json'))).toBeTruthy();
    });
  });

  test.describe('extension crx download', () => {
    test('/extension/reqspace-transport.crx is a CRX3 wrapping the extension zip', async () => {
      const ctx = await pwRequest.newContext({
        baseURL: API_URL,
        extraHTTPHeaders: { 'X-Forwarded-For': `10.${230 + Math.floor(Math.random() * 20)}.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250) + 1}` },
      });
      const res = await ctx.get('/extension/reqspace-transport.crx');
      expect(res.status()).toBe(200);
      const buf = await res.body();
      expect(buf.subarray(0, 4).toString('latin1')).toBe('Cr24');
      expect(buf.readUInt32LE(4)).toBe(3);
      const zipStart = 12 + buf.readUInt32LE(8);
      expect(buf.subarray(zipStart, zipStart + 4).toString('hex')).toBe('504b0304');
      expect(buf.includes(Buffer.from('manifest.json'))).toBeTruthy();
    });

    test('[SEC-M3] the .crx ignores an ?origin= query: only the serving site becomes the default allowed origin', async () => {
      const ctx = await pwRequest.newContext({
        baseURL: API_URL,
        extraHTTPHeaders: { 'X-Forwarded-For': `10.${230 + Math.floor(Math.random() * 20)}.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250) + 1}` },
      });
      const res = await ctx.get('/extension/reqspace-transport.crx?origin=https://evil.example');
      expect(res.status()).toBe(200);
      const buf = await res.body();
      const zip = buf.subarray(12 + buf.readUInt32LE(8));
      const unzipper = require('unzipper');
      const dir = await unzipper.Open.buffer(zip);
      const bg = await dir.files.find((f: any) => f.path === 'background.js').buffer();
      expect(bg.toString('utf8')).not.toContain('evil.example');
      expect(bg.toString('utf8')).toContain(new URL(API_URL).origin);
    });

    test('SEC17 the signed .crx download is rate limited per IP @ratelimit', async () => {
      test.skip(process.env.DISABLE_RATE_LIMIT === 'true', 'needs the limiters on: DISABLE_RATE_LIMIT=false npx playwright test -g @ratelimit');
      const randomIp = () => `10.${230 + Math.floor(Math.random() * 20)}.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250) + 1}`;
      const ip = randomIp();
      const ctx = await pwRequest.newContext({ baseURL: API_URL, extraHTTPHeaders: { 'X-Forwarded-For': ip } });
      const first = await ctx.get('/extension/reqspace-transport.crx');
      expect(first.status()).toBe(200);
      let limited = false;
      for (let i = 0; i < 24 && !limited; i++) {
        const res = await ctx.get('/extension/reqspace-transport.crx');
        if (res.status() === 429) limited = true;
      }
      expect(limited, 'more than 20 .crx downloads per minute from one IP must get 429').toBe(true);

      const other = await pwRequest.newContext({ baseURL: API_URL, extraHTTPHeaders: { 'X-Forwarded-For': randomIp() } });
      expect((await other.get('/extension/reqspace-transport.crx')).status(), 'another IP is not affected').toBe(200);
    });
  });

  test.describe('extension crx zip download', () => {
    test('/extension/reqspace-transport-crx.zip is a zip holding the .crx', async () => {
      const ctx = await pwRequest.newContext({
        baseURL: API_URL,
        extraHTTPHeaders: { 'X-Forwarded-For': `10.${230 + Math.floor(Math.random() * 20)}.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250) + 1}` },
      });
      const res = await ctx.get('/extension/reqspace-transport-crx.zip');
      expect(res.status()).toBe(200);
      expect(res.headers()['content-type']).toMatch(/zip/);
      const buf = await res.body();
      expect(buf.subarray(0, 4).toString('hex')).toBe('504b0304');
      expect(buf.includes(Buffer.from('reqspace-transport.crx'))).toBeTruthy();
    });
  });
});

test.describe('Get App download', () => {
  test('Get app button is hidden inside the desktop app', async ({ page }) => {
    await page.addInitScript(() => { (window as any).electron = {}; });
    await registerUser(page, 'get_app_el');
    await expect(page.getByTestId('env-select')).toBeVisible();
    await expect(page.getByTestId('get-app-btn')).toHaveCount(0);
  });

  test('Get app button opens the download modal with desktop and extension links; Escape closes', async ({ page }) => {
    await registerUser(page, 'get_app');
    await page.getByTestId('get-app-btn').click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('link', { name: /Download Extension \(\.zip\)/ })).toHaveAttribute('href', /reqspace-transport\.zip$/);
    await expect(dialog.getByRole('link', { name: /\.crx in a \.zip/ })).toHaveAttribute('href', /reqspace-transport-crx\.zip$/);
    await expect(dialog.getByRole('link', { name: /Desktop app \(Windows\)/ })).toHaveAttribute('href', /reqSpace-Setup\.exe$/);
    await expect(dialog.getByRole('link', { name: /standalone/ })).toHaveAttribute('href', /reqSpace-Portable\.exe$/);
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
  });
});

test.describe('browser extension source checks', () => {
  const ROOT = path.join(__dirname, '..', '..', '..');
  const src = (p: string) => fs.readFileSync(path.join(ROOT, p), 'utf8');

  test('[S2.3] origin.js (shared by popup and options) normalizes to an origin and rejects scheme, wildcard, spaces', async () => {
    const js = src('extension/origin.js');
    const parse = new Function(`${js}; return parseOrigin;`)();
    expect(parse('https://example.com').origin).toBe('https://example.com');
    expect(parse('http://localhost:3000/').origin).toBe('http://localhost:3000');
    expect(parse(' https://example.com/path?q=1 ').origin).toBe('https://example.com');
    for (const bad of ['', 'example.com', 'https://exa mple.com', '*', 'https://*.example.com', 'ftp://x.com']) {
      expect(parse(bad).error, bad).toBeTruthy();
    }
    expect(src('extension/options.js')).toMatch(/includes\(origin\)/);
    expect(src('extension/options.js')).toContain('parseOrigin');
    expect(src('extension/popup.js')).toContain('parseOrigin');
  });

  test('[S2.6] content.js stays silent (no PONG, no bridge) on origins outside the allowlist', async () => {
    const js = src('extension/content.js');
    expect(js).toContain('originAllowlist.includes(window.location.origin)');
    const handler = js.slice(js.indexOf("addEventListener('message'"));
    expect(handler.indexOf('isAllowed()')).toBeGreaterThan(-1);
    expect(handler.indexOf('isAllowed()')).toBeLessThan(handler.indexOf('REQSPACE_PING'));
    expect(js.slice(js.indexOf('Announce presence'))).toMatch(/isAllowed/);
  });

  test('[S3.3] DNR rules match the exact URL via an escaped regexFilter, unique ids, removed afterwards', async () => {
    const js = src('extension/background.js');
    expect(js).toContain('regexFilter');
    expect(js).not.toMatch(/^\s*urlFilter:/m);
    expect(js).toContain('nextRuleId++');
    expect(js).toContain('removeRuleIds: [ruleId]');
    const esc = new Function(`${js.slice(js.indexOf('function escapeRegex'), js.indexOf('function isBinaryType'))}; return escapeRegex;`)();
    const url = 'https://a.com/p?x=1&y=*|^#z';
    expect(new RegExp('^' + esc(url) + '$').test(url)).toBe(true);
    expect(new RegExp('^' + esc(url) + '$').test('https://a.com/p?x=1&y=other')).toBe(false);
  });

  test('[S3.5] binary responses are returned base64-encoded and decoded by the client', async () => {
    const bg = src('extension/background.js');
    expect(bg).toContain('isBase64');
    expect(bg).toContain('toBase64(buf)');
    expect(src('client/src/transport/extension.ts')).toMatch(/isBase64/);
  });

  test('[S3.6] Set-Cookie is captured via webRequest and bodies are read as ArrayBuffer', async () => {
    // 50MB / 60s / self-signed-cert behaviour needs a real Chrome with the extension loaded: only the code path is asserted.
    expect(JSON.parse(src('extension/manifest.json')).permissions).toContain('webRequest');
    const bg = src('extension/background.js');
    expect(bg).toMatch(/set-cookie/);
    expect(bg).toContain('arrayBuffer()');
  });

  test('[S3.8] Cancel is wired end to end: client -> content script -> background AbortController', async () => {
    expect(src('client/src/transport/extension.ts')).toContain('REQSPACE_CANCEL');
    expect(src('extension/content.js')).toContain('CANCEL_REQUEST');
    const bg = src('extension/background.js');
    expect(bg).toContain("'CANCEL_REQUEST'");
    expect(bg).toContain('controller.abort');
    expect(bg).toContain('signal: controller.signal');
  });
});

test.describe('extension install prompt', () => {
  test.use({ allowFpErrors: [/server-auth|status code 40[013]/] });

  test('[P6.1] first visit without the extension prompts, and the Download link serves a real zip', async ({ page }) => {
    // The banner only shows once a request has failed because of CORS.
    const srv = http.createServer((_q, r) => { r.end('ok'); });
    await new Promise<void>((res) => srv.listen(0, '127.0.0.1', res));
    await seedRequest(page, 'p61', `http://127.0.0.1:${(srv.address() as any).port}/x`);
    await page.getByTestId('request-send-btn').click();
    await expect(page.getByRole('dialog', { name: /Install Reqspace Extension/ })).toBeVisible();
    srv.close();
    const prompt = page.getByTestId('extension-install-prompt');
    await expect(prompt).toBeVisible({ timeout: 10000 });
    const res = await (await pwRequest.newContext()).get(`${API_URL}/extension/reqspace-transport.zip`);
    expect(res.status()).toBe(200);
    expect(res.headers()['content-type']).toMatch(/zip/);
    expect((await res.body()).subarray(0, 2).toString()).toBe('PK');
  });
});
