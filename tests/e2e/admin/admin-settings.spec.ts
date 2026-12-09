import { expandAdminSections, test, expect, API_URL } from '../fixtures';
import { apiAsAdmin, loginAdminUi, expectToast } from '../helpers';
import net, { type AddressInfo } from 'net';
import fs from 'fs';
import path from 'path';
import http from 'http';
async function openAdminTab(page: import('@playwright/test').Page, tab: string) {
  await loginAdminUi(page);
  await page.getByTestId('admin-dashboard-link').click();
  await expect(page.getByTestId('admin-dashboard-title')).toBeVisible();
  await page.getByTestId(`admin-tab-${tab}`).click();
}

test('Admin login and dashboard', async ({ page }) => {
  // 1. Go to login page
  await page.goto('/login');

  // 2. Login as admin (the superadmin the harness creates)
  await page.fill('[data-testid="login-email"]', 'admin');
  await page.fill('[data-testid="login-password"]', 'admin123456');
  let loginResPromise = page.waitForResponse(res => res.url().includes('/auth/login'));
  await page.click('[data-testid="login-submit"]');
  let loginRes = await loginResPromise;

  if (loginRes.status() === 401) {
    await page.fill('[data-testid="login-password"]', 'admin123456');
    loginResPromise = page.waitForResponse(res => res.url().includes('/auth/login'));
    await page.click('[data-testid="login-submit"]');
    loginRes = await loginResPromise;
  }

  // Wait for the reload to finish
  await page.waitForResponse(res => res.url().includes('/auth/me') && res.status() === 200, { timeout: 15000 });

  // Handle forced password change if it appears
  const newPasswordInput = page.locator('[data-testid="new-password-input"]');
  if (await newPasswordInput.isVisible({ timeout: 10000 }).catch(() => false)) {
    await newPasswordInput.fill('admin123456');
    await page.fill('[data-testid="confirm-password-input"]', 'admin123456');
    await page.click('[data-testid="change-password-submit"]');
    await expect(newPasswordInput).toBeHidden({ timeout: 5000 });
  }

  // 3. Navigate to Admin Dashboard
  await page.click('[data-testid="admin-dashboard-link"]');

  // 4. Verify Admin Dashboard loaded
  await expect(page.getByTestId('admin-dashboard-title')).toBeVisible();

  // 5. Verify Users tab
  await expect(page.locator('tr[data-testid^="user-row-"]').first()).toBeVisible();

  // 6. Go to Settings tab
  await page.click('[data-testid="admin-tab-settings"]');
  await expect(page.getByTestId('admin-settings-title')).toBeVisible();
  await expandAdminSections(page);
});

test('[UI-SETTINGS-ICON] the system settings link at the bottom left of the sidebar shows a server-cog with the word Admin, not the user-settings gear or a shield', async ({ page }) => {
  await loginAdminUi(page);
  const link = page.getByTestId('admin-dashboard-link');
  await expect(link).toHaveAccessibleName('System administration settings');
  await expect(link.locator('svg')).toHaveClass(/\blucide-server-cog\b/);
  // [UI-ADMIN-LABEL] a shield (and before it a gear) was unclear, so the link also says "Admin" in words
  await expect(link).toContainText('Admin');
  await expect(link.getByText('Admin', { exact: true })).toBeVisible();
});

test('[UI-P1-14] the admin page has a one-line title and no env selector or cookies tools', async ({ page }) => {
  await openAdminTab(page, 'users');
  await expect(page.getByTestId('admin-dashboard-title')).toHaveCSS('font-size', '20px');
  await expect(page.getByTestId('env-select')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Manage cookies' })).toHaveCount(0);
  await expect(page.getByTestId('settings-btn')).toBeVisible();
});

test('clicking a Settings checkbox label toggles it', async ({ page }) => {
  await openAdminTab(page, 'settings');
  await expandAdminSections(page);
  const box = page.getByTestId('admin-disable-admin-login');
  const before = await box.isChecked();
  await page.getByText('Disable admin password login').click();
  await expect(box).toBeChecked({ checked: !before });
});

test.describe('Q9.6 SMTP test connection double click', () => {
  test('[Q9.6] double-clicking Test Connection sends a single request', async ({ page }) => {
    let calls = 0;
    await page.route('**/api/admin/test-smtp', async (route) => {
      calls++;
      await new Promise((r) => setTimeout(r, 800));
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ message: 'ok' }) });
    });
    await openAdminTab(page, 'settings');
    await expandAdminSections(page);
    const smtp = page.getByTestId('admin-smtp-enabled');
    if (!(await smtp.isChecked())) await smtp.check();
    await page.getByTestId('admin-smtp-host').fill('smtp.example.test');
    const btn = page.getByTestId('admin-smtp-test');
    await btn.dblclick({ delay: 0 });
    // Also fire two clicks in the same task, before React can re-render the disabled state.
    await btn.evaluate((el: HTMLButtonElement) => { el.click(); el.click(); });
    await expect(btn).toHaveText('Test Connection', { timeout: 10_000 });
    expect(calls).toBe(1);
  });
});

// Finding 8: the Admin → Settings text for "Allow requests to internal/private network addresses"
// claimed the guard blocks every user's "Send". Send runs from the browser/desktop app, so the
// server-side SSRF guard only covers requests the server makes itself (URL imports).
test('Admin settings SSRF text does not claim to govern "Send"', () => {
  const src = fs.readFileSync(path.resolve(__dirname, '../../../client/src/pages/AdminPage.tsx'), 'utf8');
  // The private-network toggle is no longer rendered in the Admin UI (the server proxy relay was removed),
  // so the page must simply not make the old claim; if the toggle returns, its text must carry the caveats.
  expect(src).not.toContain(`every user's "Send"`);
  const start = src.indexOf('Allow requests to internal/private network addresses');
  if (start === -1) return;
  const text = src.slice(start, start + 1200).replace(/\s+/g, ' ');
  expect(text).toContain("on a user's behalf");
  expect(text).toContain('It does not affect "Send"');
});

// These tests save the shared system config (history limits, SMTP, allowPrivateTargets, the whole
// server-settings form), so they must not run in parallel with each other.
test.describe('Admin settings that change the saved config', () => {
  test.describe.configure({ mode: 'serial' });

  test('login + dashboard render only system config update', async ({ page }) => {
    await openAdminTab(page, 'settings');
    await expect(page.getByTestId('admin-settings-title')).toBeVisible();
    await expandAdminSections(page);

    // Update configuration
    const historyInput = page.locator('label:has-text("Max Total History per User MB") + input');
    const original = await historyInput.inputValue();
    await historyInput.fill('25');

    // Save
    const savePromise = page.waitForResponse(res => res.url().includes('/admin/config') && res.request().method() === 'PUT');
    await page.getByRole('button', { name: 'Save system config' }).click();
    const saveRes = await savePromise;
    if (saveRes.status() !== 200) {
      console.error('SAVE CONFIG FAILED:', saveRes.status(), await saveRes.text());
    }
    expect(saveRes.status()).toBe(200);

    // Reload and verify
    await page.reload();
    await page.click('[data-testid="admin-tab-settings"]');
    await expect(page.getByTestId('admin-settings-title')).toBeVisible();
    await expandAdminSections(page);
    await expect(historyInput).toHaveValue('25');

    // Revert to the value it had before
    await historyInput.fill(original);
    const revertPromise = page.waitForResponse(res => res.url().includes('/admin/config') && res.request().method() === 'PUT');
    await page.getByRole('button', { name: 'Save system config' }).click();
    await revertPromise;
  });

  test('[WHEEL1] scrolling the page over a focused number field does not change its value', async ({ page }) => {
    await openAdminTab(page, 'settings');
    await expandAdminSections(page);
    const smtp = page.getByTestId('admin-smtp-enabled');
    if (!(await smtp.isChecked())) await smtp.check();
    const port = page.getByTestId('admin-smtp-port');
    await port.fill('587');
    await port.hover();
    await page.mouse.wheel(0, 300);
    await page.mouse.wheel(0, 300);
    await expect(port).toHaveValue('587');
  });

  test('SMTP and Google OAuth settings are saved; Test Connection reports a failure', async ({ page }) => {
    const ts = Date.now();
    await openAdminTab(page, 'settings');
    await expandAdminSections(page);
    await expect(page.getByTestId('admin-settings-title')).toBeVisible();

    const smtp = page.getByTestId('admin-smtp-enabled');
    if (!(await smtp.isChecked())) await smtp.check();
    await page.getByTestId('admin-smtp-host').fill('127.0.0.1');
    await page.getByTestId('admin-smtp-port').fill('1');
    await page.getByTestId('admin-smtp-from').fill(`noreply-${ts}@example.test`);

    const google = page.getByTestId('admin-google-enabled');
    if (!(await google.isChecked())) await google.check();
    await page.getByTestId('admin-google-client-id').fill(`client-${ts}.apps.example`);

    const save = page.waitForResponse(r => r.url().includes('/admin/config') && r.request().method() === 'PUT');
    await page.getByTestId('admin-save-config').click();
    expect((await save).status()).toBe(200);

    await page.getByTestId('admin-smtp-test').click();
    // 127.0.0.1 is a private target, so the guard rejects it before any connection is attempted.
    await expectToast(page, 'error', /SMTP connection failed|private network/i);

    await page.reload();
    await page.getByTestId('admin-tab-settings').click();
    await expandAdminSections(page);
    await expect(page.getByTestId('admin-smtp-host')).toHaveValue('127.0.0.1');
    await expect(page.getByTestId('admin-smtp-from')).toHaveValue(`noreply-${ts}@example.test`);
    await expect(page.getByTestId('admin-google-client-id')).toHaveValue(`client-${ts}.apps.example`);

    // Leave Google OAuth off so the login page of later tests is unchanged.
    await page.getByTestId('admin-google-enabled').uncheck();
    await page.getByTestId('admin-smtp-enabled').uncheck();
    const revert = page.waitForResponse(r => r.url().includes('/admin/config') && r.request().method() === 'PUT');
    await page.getByTestId('admin-save-config').click();
    await revert;
  });

  test('[SEC14] Microsoft "Require verified email (xms_edov)" is on by default and the choice persists', async ({ page }) => {
    await openAdminTab(page, 'settings');
    await expandAdminSections(page);
    const ms = page.getByTestId('admin-microsoft-enabled');
    if (!(await ms.isChecked())) await ms.check();
    const box = page.getByTestId('admin-microsoft-require-verified');
    await expect(box).toBeChecked();
    await box.uncheck();
    const save = page.waitForResponse(r => r.url().includes('/admin/config') && r.request().method() === 'PUT');
    await page.getByTestId('admin-save-config').click();
    expect((await save).status()).toBe(200);

    await page.reload();
    await page.getByTestId('admin-tab-settings').click();
    await expandAdminSections(page);
    await expect(page.getByTestId('admin-microsoft-require-verified')).not.toBeChecked();

    // Leave the shared server as found: back on, Microsoft off.
    await page.getByTestId('admin-microsoft-require-verified').check();
    await page.getByTestId('admin-microsoft-enabled').uncheck();
    const revert = page.waitForResponse(r => r.url().includes('/admin/config') && r.request().method() === 'PUT');
    await page.getByTestId('admin-save-config').click();
    await revert;
  });

  test('[Q8.1] System Settings has max-records and retention-days fields that persist', async ({ page }) => {
    const admin = await apiAsAdmin();
    const before = await (await admin.get('/api/admin/config')).json();
    try {
      await openAdminTab(page, 'settings');
      await expandAdminSections(page);
      const maxRecords = page.getByTestId('admin-history-max-records');
      const retention = page.getByTestId('admin-history-retention-days');
      await expect(maxRecords).toBeVisible();
      await expect(retention).toBeVisible();
      await maxRecords.fill('777');
      await retention.fill('45');
      await page.getByTestId('admin-save-config').click();
      await expect.poll(async () => {
        const cfg = await (await admin.get('/api/admin/config')).json();
        return `${cfg.history?.maxRecords}/${cfg.history?.retentionDays}`;
      }).toBe('777/45');
    } finally {
      await admin.put('/api/admin/config', {
        data: { history: { maxRecords: before.history?.maxRecords ?? 0, retentionDays: before.history?.retentionDays ?? 0 } },
      });
    }
  });

  // allowPrivateTargets switch (SMTP test; the server no longer fetches URLs for users)
  test('[Q8.6] SMTP Test Connection to a private address is blocked when off and reaches the host when on', async () => {
    // Minimal SMTP responder: greets, answers EHLO, accepts QUIT.
    let hits = 0;
    const CRLF = String.fromCharCode(13, 10);
    const smtp = net.createServer((sock) => {
      hits++;
      sock.write('220 q86.test ESMTP' + CRLF);
      sock.on('data', (d) => {
        const line = d.toString().toUpperCase();
        if (line.startsWith('EHLO') || line.startsWith('HELO')) sock.write('250 q86.test' + CRLF);
        else if (line.startsWith('QUIT')) sock.end('221 bye' + CRLF);
        else sock.write('250 OK' + CRLF);
      });
    });
    await new Promise<void>((r) => smtp.listen(0, '127.0.0.1', r));
    const port = (smtp.address() as AddressInfo).port;
    const admin = await apiAsAdmin();
    const before = await (await admin.get('/api/admin/config')).json();
    const original = !!before.proxy?.allowPrivateTargets;
    try {
      expect((await admin.put('/api/admin/config', { data: { proxy: { allowPrivateTargets: false } } })).ok()).toBeTruthy();
      const started = Date.now();
      const blocked = await admin.post('/api/admin/test-smtp', { data: { host: '127.0.0.1', port } });
      expect(blocked.status()).toBe(400);
      expect((await blocked.json()).message).toMatch(/private|internal|blocked/i);
      // Q9.2: must be rejected up front, not after a network timeout.
      expect(Date.now() - started).toBeLessThan(3000);
      expect(hits).toBe(0);

      expect((await admin.put('/api/admin/config', { data: { proxy: { allowPrivateTargets: true } } })).ok()).toBeTruthy();
      // Wait out the 1s duplicate-check cooldown is unnecessary: the guard key includes the policy.
      const allowed = await admin.post('/api/admin/test-smtp', { data: { host: '127.0.0.1', port } });
      const body = await allowed.json();
      expect(allowed.status()).toBe(200);
      expect(body.message).toContain(`127.0.0.1:${port}`);
      expect(hits).toBeGreaterThan(0);
    } finally {
      await admin.put('/api/admin/config', { data: { proxy: { allowPrivateTargets: original } } });
      smtp.close();
    }
  });

  test('[UI-COOKIE-LABEL] the cookie Secure "auto" option says it follows the request scheme', async ({ page }) => {
    await openAdminTab(page, 'settings');
    await page.getByTestId('admin-server-settings').getByRole('button').first().click();
    const auto = page.getByTestId('admin-server-cookie-secure').locator('option[value="auto"]');
    await expect(auto).toHaveText('Auto (secure over HTTPS, follows the request)');
    await expect(auto).not.toContainText('production');
  });

  test('Ctrl+Z reverts an unsaved admin setting and Ctrl+S saves', async ({ page }) => {
    await openAdminTab(page, 'settings');
    await page.getByTestId('admin-server-settings').getByRole('button').first().click();
    const box = page.getByTestId('admin-server-capture-auth-failures');
    const before = await box.isChecked();
    await box.click();
    await expect(box).toBeChecked({ checked: !before });
    await page.getByTestId('admin-dashboard-title').click(); // focus off the checkbox
    await page.keyboard.press('ControlOrMeta+z');
    await expect(box).toBeChecked({ checked: before });
    await page.keyboard.press('Control+s');
    await expect(page.getByText('Config saved')).toBeVisible();
  });
});

test.describe('Admin settings (API validation)', () => {
  test.use({ allowFpErrors: [/probe d+/] });

  test('[Q8.3] system config rejects negative / non-numeric / absurd values', async () => {
    const admin = await apiAsAdmin();
    for (const bad of [-1, 'x', 100000]) {
      const res = await admin.put('/api/admin/config', { data: { auth: { jwtTtlDays: bad } } });
      expect(res.status(), String(bad)).toBe(400);
    }
  });

  test('[Q9.6] a double click on SMTP Test Connection does not run two checks', async () => {
    const admin = await apiAsAdmin();
    const [a, b] = await Promise.all([
      admin.post('/api/admin/test-smtp', { data: { host: '127.0.0.1', port: 25 } }),
      admin.post('/api/admin/test-smtp', { data: { host: '127.0.0.1', port: 25 } }),
    ]);
    // A coalesced / rejected duplicate answers 409 or 429; the first answers 400/200.
    expect([a.status(), b.status()].some((s) => s === 409 || s === 429)).toBe(true);
  });
});

test.describe('Admin settings (API history and SMTP)', () => {
  test.use({ allowFpErrors: [/q74 dedupe probe/] });

  test('[Q8.1] system config accepts history maxRecords / retentionDays and rejects negatives', async () => {
    const admin = await apiAsAdmin();
    const before = await (await admin.get('/api/admin/config')).json();
    const ok = await admin.put('/api/admin/config', { data: { history: { maxRecords: 500, retentionDays: 30 } } });
    expect(ok.status()).toBe(200);
    const cfg = await (await admin.get('/api/admin/config')).json();
    expect(cfg.history.maxRecords).toBe(500);
    expect(cfg.history.retentionDays).toBe(30);
    expect((await admin.put('/api/admin/config', { data: { history: { maxRecords: -1 } } })).status()).toBe(400);
    await admin.put('/api/admin/config', { data: { history: { maxRecords: before.history?.maxRecords ?? 0, retentionDays: before.history?.retentionDays ?? 0 } } });
  });

  test('[Q9.1] SMTP test reports a detailed connection error and never echoes the password', async () => {
    const admin = await apiAsAdmin();
    const before = await (await admin.get('/api/admin/config')).json();
    try {
      await admin.put('/api/admin/config', { data: { proxy: { allowPrivateTargets: true } } });
      const secret = 'S3cr3tPassw0rd!zz';
      const res = await admin.post('/api/admin/test-smtp', { data: { host: '127.0.0.1', port: 1, user: 'u', pass: secret } });
      const text = await res.text();
      expect(text).not.toContain(secret);
      expect(text).toMatch(/ECONNREFUSED|refused|timeout|connect/i);
    } finally {
      await admin.put('/api/admin/config', { data: { proxy: { allowPrivateTargets: before.proxy?.allowPrivateTargets ?? false } } });
    }
  });
});

test.describe('Manual-pass bugs (admin settings)', () => {
  test('BUG-04: SMTP Test Connection with an empty host names the missing field', async ({ page }) => {
    await loginAdminUi(page);
    await page.goto('/admin');
    await page.getByTestId('admin-tab-settings').click();
    await expandAdminSections(page);
    const smtp = page.getByTestId('admin-smtp-enabled');
    if (!(await smtp.isChecked())) await smtp.check();
    await page.getByTestId('admin-smtp-host').fill('');
    await page.getByTestId('admin-smtp-test').click();
    await expect(page.getByTestId('toast-error').filter({ hasText: /host/i }).first()).toBeVisible();
  });
});

// Moved from oauth/oauth-custom.spec.ts (consolidation): pure admin config validation.
test.describe('Custom OAuth2 / OIDC provider (mock identity provider)', () => {
  // these tests provoke 4xx/handled failures on purpose; the app records them in fperrors
  test.use({ allowFpErrors: [/server-auth|status code 40[013]/] });

  test('the admin API rejects a non-http(s) provider URL', async () => {
    const admin = await apiAsAdmin();
    const res = await admin.put('/api/admin/config', { data: { auth: { customOAuth: { authorizeUrl: 'javascript:alert(1)' } } } });
    expect(res.status()).toBe(400);
  });
});

// ── SEC09 (moved from sec-sec09.spec.ts) ──
{
  const pw = (s: string) => Buffer.from(s).toString('base64');

  // Starts a 100 MB upload to `path`, sends only 10 bytes and never finishes it.
  // Resolves with the status the server answers, or 'no response' after `ms`.
  function stalledUpload(path: string, ms = 5000): Promise<number | 'no response'> {
    const url = new URL(API_URL);
    return new Promise(resolve => {
      const req = http.request({
        host: url.hostname,
        port: url.port,
        path,
        method: 'POST',
        headers: { 'content-type': 'application/octet-stream', 'content-length': String(100 * 1024 * 1024) },
      });
      const timer = setTimeout(() => { resolve('no response'); req.destroy(); }, ms);
      req.on('response', res => { clearTimeout(timer); res.resume(); resolve(res.statusCode ?? 'no response'); req.destroy(); });
      req.on('error', () => { clearTimeout(timer); resolve('no response'); });
      req.write(Buffer.alloc(10));
    });
  }

  test.describe('System import is read only for a superadmin (SEC09)', () => {
    test.use({ allowFpErrors: [/system\/import responded 401/] });

    test('an anonymous 100 MB upload is refused with 401 without its body being read', async () => {
      const status = await stalledUpload('/api/admin/system/import?mode=merge');
      expect(status).toBe(401);
    });

    test('a superadmin backup upload is still read and previewed', async () => {
      const admin = await apiAsAdmin();
      const exp = await admin.post('/api/admin/system/export', { data: { password: 'backup-pass-1' } });
      expect(exp.status()).toBe(200);
      const file = await exp.body();
      const prev = await admin.post('/api/admin/system/import/preview?mode=merge', {
        data: file,
        headers: { 'content-type': 'application/octet-stream', 'x-transfer-password': pw('backup-pass-1') },
      });
      expect(prev.status()).toBe(200);
      expect((await prev.json()).counts.users).toBeGreaterThan(0);
    });
  });
}
