import http from 'http';
import { createHash, randomBytes } from 'crypto';
import { test, expect, API_URL, registerApi } from '../fixtures';
import { registerUser } from '../helpers';

test.describe('Concurrency & Tabs', () => {
  test('Open multiple tabs and ensure delayed request completes in background', async ({ page }) => {
    // Register and login
    await registerUser(page, 'concurrency', 'Concurrency User');

    // Mock a delayed response. There is no server-side proxy relay — the
    // browser transport does a direct fetch(url), so the mock has to match
    // the actual request target, not a backend endpoint.
    await page.route('**/delayed-endpoint', async (route) => {
      // Delay by 3 seconds
      await new Promise(resolve => setTimeout(resolve, 3000));
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, message: 'Delayed Response' }),
      });
    });

    // Create 10 tabs
    for (let i = 0; i < 10; i++) {
      await page.getByTestId('new-tab-btn').click();
    }

    // Select the first tab. The sidebar's "Envs"/"History" panel switches
    // also use a `tab-*` testid prefix (tab-environments, tab-history) but
    // carry role="tab" — the request tabs don't, so exclude those to avoid
    // matching both sets.
    const tabs = page.locator('[data-testid^="tab-"]:not([role="tab"])');
    await expect(tabs).toHaveCount(10); // a fresh session starts with 0 tabs, not 1

    await tabs.nth(1).click();
    
    // Set up delayed request
    await page.getByTestId('request-url-input').fill('https://example.com/delayed-endpoint');
    await page.getByTestId('request-send-btn').click();

    // Switch to another tab immediately
    await tabs.nth(5).click();
    
    // Wait for the delay
    await page.waitForTimeout(3500);

    // Switch back to the first tab
    await tabs.nth(1).click();

    // Verify the response is there
    const responseViewer = page.getByTestId('response-body-viewer');
    await expect(responseViewer).toContainText('Delayed Response');
  });
});

test('[FILE-SLOT] uploads abandoned while waiting for a slot do not block later uploads', async ({ request }) => {
  const reg = await registerApi(request, { name: 'Slots', email: `slots-${Date.now()}@test.io`, password: 'slots-pass-123' });
  expect(reg.ok()).toBeTruthy();
  const cookie = (await request.storageState()).cookies.map((c) => `${c.name}=${c.value}`).join('; ');
  const ws = (await (await request.get(`${API_URL}/api/workspaces`)).json())[0]._id;
  const urlOf = (b: Buffer) => `${API_URL}/api/workspaces/${ws}/files/${createHash('sha256').update(b).digest('hex')}`;
  /** Starts an upload and sends only its first bytes. */
  const begin = (b: Buffer) => {
    const q = http.request(urlOf(b), { method: 'PUT', headers: { cookie, 'Content-Type': 'application/octet-stream', 'Content-Length': b.length } });
    q.on('error', () => {});
    const status = new Promise<number>((resolve) => q.on('response', (r) => { r.resume(); resolve(r.statusCode!); }));
    q.write(b.subarray(0, 10));
    return { q, status, end: () => q.end(b.subarray(10)) };
  };
  const pause = () => new Promise((r) => setTimeout(r, 500));
  const running = [begin(randomBytes(1000)), begin(randomBytes(1000))]; // both upload slots are taken
  await pause();
  const queued = [begin(randomBytes(1000)), begin(randomBytes(1000))];
  await pause();
  queued.forEach((u) => u.q.destroy()); // e.g. a reload while the file waits its turn
  await pause();
  running.forEach((u) => u.end());
  expect(await Promise.all(running.map((u) => u.status))).toEqual([200, 200]);

  const after = Buffer.from('after the abandoned uploads');
  const res = await request.put(urlOf(after), { data: after, headers: { 'Content-Type': 'application/octet-stream' }, timeout: 10_000 });
  expect(res.status()).toBe(200);
});
