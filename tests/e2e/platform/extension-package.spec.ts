import { test, expect, API_URL } from '../fixtures';
import { request as pwRequest } from '@playwright/test';
import { registerUser } from '../helpers';
import http from 'http';
import { seedRequest } from '../requests/seed';
import fs from 'fs';
import path from 'path';
import { crxManifestVersion } from '../../../server/src/utils/zipDir';

const STORE_URL = 'https://chromewebstore.google.com/detail/reqspace-transport/lbhpofcchokchlobkkelghoehgdpcmhh';

test.describe('extension download', () => {
  test.describe('R2.5 extension download', () => {
    test('[R2.5] the old /extension/reqspace-transport.zip link opens the Chrome Web Store page', async () => {
      const ctx = await pwRequest.newContext({ baseURL: API_URL });
      const res = await ctx.get('/extension/reqspace-transport.zip', { maxRedirects: 0 });
      expect(res.status()).toBe(302);
      expect(res.headers()['location']).toBe(STORE_URL);
    });
  });

  test.describe('extension crx download', () => {
    test('/extension/reqspace-transport.crx is the store file when the server has it, and version.json says which', async () => {
      const ctx = await pwRequest.newContext({
        baseURL: API_URL,
        extraHTTPHeaders: { 'X-Forwarded-For': `10.${230 + Math.floor(Math.random() * 20)}.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250) + 1}` },
      });
      const info = await (await ctx.get('/extension/version.json')).json();
      expect(typeof info.offlineFile).toBe('boolean');
      const res = await ctx.get('/extension/reqspace-transport.crx');
      if (info.offlineFile) {
        expect(res.status()).toBe(200);
        // octet-stream: Chrome refuses application/x-chrome-extension from a site that is not the store.
        expect(res.headers()['content-type']).toMatch(/octet-stream/);
        expect(res.headers()['content-disposition']).toContain('reqspace-transport.crx');
        expect((await res.body()).subarray(0, 4).toString('latin1')).toBe('Cr24');
        // Outside tests version.json reports this version (the one users can install), not the repo's manifest.
        expect(crxManifestVersion(await res.body())).toMatch(/^\d+\.\d+\.\d+$/);
      } else {
        expect(res.status()).toBe(404);
        expect((await res.json()).error).toBe('The offline extension file is not available on this server');
      }
    });

    test('SEC17 the .crx download is rate limited per IP @ratelimit', async () => {
      test.skip(process.env.DISABLE_RATE_LIMIT === 'true', 'needs the limiters on: DISABLE_RATE_LIMIT=false npx playwright test -g @ratelimit');
      const randomIp = () => `10.${230 + Math.floor(Math.random() * 20)}.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250) + 1}`;
      const ip = randomIp();
      const ctx = await pwRequest.newContext({ baseURL: API_URL, extraHTTPHeaders: { 'X-Forwarded-For': ip } });
      const first = await ctx.get('/extension/reqspace-transport.crx');
      expect(first.status()).not.toBe(429); // 200, or 404 on a server built without the offline file
      let limited = false;
      for (let i = 0; i < 24 && !limited; i++) {
        const res = await ctx.get('/extension/reqspace-transport.crx');
        if (res.status() === 429) limited = true;
      }
      expect(limited, 'more than 20 .crx downloads per minute from one IP must get 429').toBe(true);

      const other = await pwRequest.newContext({ baseURL: API_URL, extraHTTPHeaders: { 'X-Forwarded-For': randomIp() } });
      expect((await other.get('/extension/reqspace-transport.crx')).status(), 'another IP is not affected').not.toBe(429);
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
    await expect(dialog.getByRole('link', { name: 'Add from Chrome Web Store' })).toHaveAttribute('href', STORE_URL);
    // The extension comes from the store only; the desktop app's own .zip further down is fine.
    await expect(dialog.locator('a[href*="reqspace-transport.zip"]')).toHaveCount(0);
    // The download for this system comes first; the others are under "Other downloads" (the runner's OS differs per machine).
    if (await dialog.getByTestId('gx-other-toggle').count()) await dialog.getByTestId('gx-other-toggle').click();
    await expect(dialog.getByTestId('gx-desktop-win')).toHaveAttribute('href', /reqSpace-Setup\.exe$/);
    await expect(dialog.getByTestId('gx-desktop-port')).toHaveAttribute('href', /reqSpace-Windows\.zip$/);
    await expect(dialog.getByTestId('gx-desktop-mac')).toHaveAttribute('href', /reqSpace-Mac-arm64\.dmg$/);
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
  });

  test('offline install: the section is collapsed, then offers the store .crx and the drag steps', async ({ page }) => {
    await page.route('**/extension/version.json', (r) => r.fulfill({ json: { version: '1.5.1', changelog: [], offlineFile: true } }));
    await registerUser(page, 'get_app_offline');
    await page.getByTestId('get-app-btn').click();
    const dialog = page.getByRole('dialog');
    const toggle = dialog.getByTestId('ext-offline-toggle');
    await expect(toggle).toHaveText('No internet access on this computer?');
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect(dialog.getByTestId('ext-offline-section')).toHaveCount(0);
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    const crx = dialog.getByRole('link', { name: 'Download extension file (.crx)' });
    await expect(crx).toHaveAttribute('href', '/extension/reqspace-transport.crx');
    await expect(crx).toHaveAttribute('download', 'reqspace-transport.crx');
    await expect(dialog.getByTestId('ext-offline-section')).toContainText('Turn on Developer mode (top right).');
    await expect(dialog.getByTestId('ext-offline-section')).toContainText('Drag the downloaded file onto that page and confirm Add extension.');
  });

  test.describe('[SKILL-GET-APP] agent skill', () => {
    // The failed download below is a stubbed 500 on purpose.
    test.use({ allowFpErrors: [/agent-skill\.zip/] });

    test('[SKILL-GET-APP] Get app offers the agent skill: jump line, download, token link to Settings', async ({ page }) => {
      await registerUser(page, 'get_app_skill');
      await page.getByTestId('get-app-btn').click();
      const dialog = page.getByRole('dialog');
      await expect(dialog.getByTestId('gx-jump')).toHaveText('Also here: Desktop app · AI agent skill');
      await dialog.getByTestId('gx-jump-skill').click();
      const skill = dialog.getByTestId('gx-skill');
      await expect(skill).toBeInViewport();
      await expect(skill).toContainText('AI agent skill');
      await expect(skill).toContainText('Lets an AI agent such as Claude Code work with your collections, environments and requests.');
      await expect(skill).toContainText('This makes a reqspace folder with SKILL.md inside.');

      // A failed download says so, inline and as a toast, and the button offers a retry.
      await page.route('**/api/auth/agent-skill.zip', (r) => r.fulfill({ status: 500, json: { message: 'boom' } }), { times: 1 });
      await dialog.getByTestId('gx-skill-download').click();
      await expect(dialog.getByTestId('gx-skill-failed')).toHaveText('The download did not work. Check your connection and try again.');
      await expect(page.getByTestId('toast-error').filter({ hasText: 'Could not download the skill' })).toBeVisible();
      await expect(dialog.getByTestId('gx-skill-download')).toHaveText('Try again');

      const dl = page.waitForEvent('download');
      await dialog.getByTestId('gx-skill-download').click();
      expect((await dl).suggestedFilename()).toBe('reqspace-skill.zip');
      await expect(dialog.getByTestId('gx-skill-done')).toHaveText('Downloaded reqspace-skill.zip');
      await expect(dialog.getByTestId('gx-skill-failed')).toHaveCount(0);

      await dialog.getByTestId('gx-skill-token-link').click();
      await expect(page.getByTestId('access-tokens-tab')).toBeVisible();
      await expect(page.getByTestId('gx-skill')).toHaveCount(0);
    });
  });

  test('offline install: a server without the file says so and shows no dead-end steps', async ({ page }) => {
    await page.route('**/extension/version.json', (r) => r.fulfill({ json: { version: '1.5.1', changelog: [], offlineFile: false } }));
    await registerUser(page, 'get_app_nofile');
    await page.getByTestId('get-app-btn').click();
    const dialog = page.getByRole('dialog');
    await dialog.getByTestId('ext-offline-toggle').click();
    await expect(dialog.getByTestId('ext-offline-missing')).toHaveText('The offline file is not available on this server.');
    await expect(dialog.getByTestId('ext-download-crx')).toHaveCount(0);
    await expect(dialog.getByTestId('ext-offline-section')).not.toContainText('Developer mode');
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

  test('popup "Update available" links straight to the Chrome Web Store, not the old zip', async () => {
    const js = src('extension/popup.js');
    expect(js).not.toContain('reqspace-transport.zip');
    expect(js).toContain(STORE_URL);
    expect(src('extension/popup.html')).not.toMatch(/id="updateLink"[\s\S]{0,400}>Download</);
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
    expect(js).toContain('removeRuleIds: [id]');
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

  test('[P6.1] first visit without the extension prompts, and How to install leads to the Chrome Web Store', async ({ page }) => {
    // The banner only shows once a request has failed because of CORS.
    const srv = http.createServer((_q, r) => { r.end('ok'); });
    await new Promise<void>((res) => srv.listen(0, '127.0.0.1', res));
    await seedRequest(page, 'p61', `http://127.0.0.1:${(srv.address() as any).port}/x`);
    await page.getByTestId('request-send-btn').click();
    await expect(page.getByRole('dialog', { name: /Get the reqSpace extension or app/ })).toBeVisible();
    srv.close();
    const prompt = page.getByTestId('extension-install-prompt');
    await expect(prompt).toBeVisible({ timeout: 10000 });
    await page.keyboard.press('Escape');
    await prompt.getByRole('button', { name: 'How to install' }).click();
    await expect(page.getByTestId('ext-store-btn')).toHaveAttribute('href', STORE_URL);
    await expect(page.getByTestId('ext-store-btn')).toHaveAttribute('target', '_blank');
    await page.keyboard.press('Escape');
  });
});
