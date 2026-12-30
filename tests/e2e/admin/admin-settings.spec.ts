import { expandAdminSections, test, expect, API_URL, registerApi } from '../fixtures';
import { apiAsAdmin, loginAdminUi, expectToast, registerUser, apiAs, startNewRequest, expectWorkspaceListed, openNewWorkspace, openEmailForm } from '../helpers';
import net, { type AddressInfo } from 'net';
import fs from 'fs';
import path from 'path';
import http from 'http';
import { request as pwRequest, type APIRequestContext } from '@playwright/test';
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
  await openEmailForm(page);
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
  await expect(page.getByRole('button', { name: 'Cookies', exact: true })).toHaveCount(0);
  await expect(page.getByTestId('settings-btn')).toBeVisible();
  // UX-1230-38: a super admin has no Access tokens tab, and Settings says why.
  await page.getByTestId('settings-btn').click();
  await expect(page.getByTestId('settings-tab-tokens')).toHaveCount(0);
  await expect(page.getByTestId('tokens-superadmin-note')).toContainText('Super admin accounts cannot use access tokens.');
});

test('clicking a Settings checkbox label toggles it', async ({ page }) => {
  await openAdminTab(page, 'settings');
  await expandAdminSections(page);
  const box = page.getByTestId('admin-disable-admin-login');
  const before = await box.isChecked();
  await page.getByText('Disable admin password login').click();
  await expect(box).toBeChecked({ checked: !before });
});

// Guest mode is an admin setting (no GUEST_MODE variable); /api/auth/config tells the app. The test server starts with it off.
test('[GUEST-ADMIN-SETTING] the guest-mode checkbox in Admin > Settings is what /api/auth/config reports', async ({ page }) => {
  const config = async () => (await (await page.request.get(`${API_URL}/api/auth/config`)).json()).guestMode;
  expect(await config()).toBe(false);
  await openAdminTab(page, 'settings');
  await expandAdminSections(page);
  const box = page.getByTestId('admin-guest-mode');
  await expect(box).not.toBeChecked();
  await box.check();
  const save = page.waitForResponse(r => r.url().includes('/admin/config') && r.request().method() === 'PUT');
  await page.getByTestId('admin-save-config').click();
  expect((await save).status()).toBe(200);
  try {
    expect(await config()).toBe(true);
  } finally {
    // Back to off so the login page of later tests is unchanged.
    await box.uncheck();
    const revert = page.waitForResponse(r => r.url().includes('/admin/config') && r.request().method() === 'PUT');
    await page.getByTestId('admin-save-config').click();
    await revert;
  }
  expect(await config()).toBe(false);
});

test('[INVITE-SIGNUP] sign-up through invite links is on by default, and Admin > Settings turns it off', async ({ page }) => {
  const config = async () => (await (await page.request.get(`${API_URL}/api/auth/config`)).json()).inviteSignUp;
  expect(await config()).toBe(true);
  await openAdminTab(page, 'settings');
  await expandAdminSections(page);
  const box = page.getByTestId('admin-invite-signup');
  await expect(box).toBeChecked();
  const save = async () => {
    const saved = page.waitForResponse(r => r.url().includes('/admin/config') && r.request().method() === 'PUT');
    await page.getByTestId('admin-save-config').click();
    expect((await saved).status()).toBe(200);
  };
  await box.uncheck();
  await save();
  try {
    expect(await config()).toBe(false);
  } finally {
    await box.check();
    await save();
  }
  expect(await config()).toBe(true);
});

// Public URL and global user search are admin settings (the PUBLIC_URL / USER_DIRECTORY_GLOBAL variables are only a fallback).
test('[PUBLIC-URL-DIRECTORY-SETTINGS] Public URL and Global user search are saved from Admin > Settings; global search lets a stranger be found', async ({ page }) => {
  const mk = async (prefix: string) => {
    const email = `${prefix}_${Date.now()}_${Math.floor(Math.random() * 1e6)}@example.com`;
    const anon = await pwRequest.newContext({ baseURL: API_URL });
    expect((await registerApi(anon, { name: prefix, email, password: 'password123' })).status()).toBe(201);
    await anon.dispose();
    return email;
  };
  const seeker = await apiAs(await mk('dirseek'));
  const strangerEmail = await mk('dirstrange');
  const found = async () => ((await (await seeker.get(`/api/users/search?q=${encodeURIComponent(strangerEmail)}`)).json()) as Array<{ email: string }>).map(u => u.email);
  expect(await found()).not.toContain(strangerEmail);

  await openAdminTab(page, 'settings');
  await expandAdminSections(page);
  await page.getByTestId('admin-public-url').fill('https://reqspace.example.test/');
  await page.getByTestId('admin-user-directory-global').check();
  let save = page.waitForResponse(r => r.url().includes('/admin/config') && r.request().method() === 'PUT');
  await page.getByTestId('admin-save-config').click();
  expect((await save).status()).toBe(200);
  try {
    expect(await found()).toContain(strangerEmail);
    await expect(page.getByTestId('admin-save-config')).toHaveCount(0); // until then the page asks before leaving
    await page.reload();
    await page.getByTestId('admin-tab-settings').click();
    await expandAdminSections(page);
    await expect(page.getByTestId('admin-public-url')).toHaveValue('https://reqspace.example.test/');
    await expect(page.getByTestId('admin-user-directory-global')).toBeChecked();
  } finally {
    // Back to the harness defaults so later tests are unchanged (PUBLIC_URL of the test server shows again when empty).
    await page.getByTestId('admin-public-url').fill('');
    await page.getByTestId('admin-user-directory-global').uncheck();
    save = page.waitForResponse(r => r.url().includes('/admin/config') && r.request().method() === 'PUT');
    await page.getByTestId('admin-save-config').click();
    await save;
  }
  expect(await found()).not.toContain(strangerEmail);
  await seeker.dispose();
});

test.describe('Q9.6 SMTP test connection double click', () => {
  test('[Q9.6] double-clicking Test connection sends a single request', async ({ page }) => {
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
    await expect(btn).toHaveText('Test connection', { timeout: 10_000 });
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
    const historyInput = page.locator('label:has-text("Max total history per user MB") + input');
    const original = await historyInput.inputValue();
    await historyInput.fill('25');

    // Save
    const savePromise = page.waitForResponse(res => res.url().includes('/admin/config') && res.request().method() === 'PUT');
    await page.getByRole('button', { name: 'Save settings' }).click();
    const saveRes = await savePromise;
    if (saveRes.status() !== 200) {
      console.error('SAVE CONFIG FAILED:', saveRes.status(), await saveRes.text());
    }
    expect(saveRes.status()).toBe(200);

    // Reload and verify, once the page knows it is saved: until then it asks before leaving.
    await expect(page.getByTestId('admin-save-config')).toHaveCount(0);
    await page.reload();
    await page.click('[data-testid="admin-tab-settings"]');
    await expect(page.getByTestId('admin-settings-title')).toBeVisible();
    await expandAdminSections(page);
    await expect(historyInput).toHaveValue('25');

    // Revert to the value it had before
    await historyInput.fill(original);
    const revertPromise = page.waitForResponse(res => res.url().includes('/admin/config') && res.request().method() === 'PUT');
    await page.getByRole('button', { name: 'Save settings' }).click();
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

  test('SMTP and Google OAuth settings are saved; Test connection reports a failure', async ({ page }) => {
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

    await expect(page.getByTestId('admin-save-config')).toHaveCount(0); // until then the page asks before leaving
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
  test('[Q8.6] SMTP Test connection to a private address is blocked when off and reaches the host when on', async () => {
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
    // [UX-O4] the undone change left nothing to save; a new one brings the bar back.
    await expect(page.getByTestId('admin-save-bar')).toHaveCount(0);
    await box.click();
    await expect(page.getByTestId('admin-save-bar')).toContainText('You have unsaved changes');
    await page.keyboard.press('Control+s');
    await expect(page.getByText('Settings saved')).toBeVisible();
    await expect(page.getByTestId('admin-save-bar')).toHaveCount(0);
    await box.click(); // back as it was
    await page.getByTestId('admin-save-config').click();
  });

  // HEBREW-UNDO: on a Hebrew layout Z gives e.key 'ז' and S gives 'ד'; the admin shortcuts checked e.key only.
  test('HEBREW-UNDO: Ctrl+Z and Ctrl+S work on a Hebrew keyboard layout', async ({ page }) => {
    await openAdminTab(page, 'settings');
    await page.getByTestId('admin-server-settings').getByRole('button').first().click();
    const box = page.getByTestId('admin-server-capture-auth-failures');
    const before = await box.isChecked();
    await box.click();
    await expect(box).toBeChecked({ checked: !before });
    await page.getByTestId('admin-dashboard-title').click(); // focus off the checkbox
    const press = (key: string, code: string) => page.evaluate(([key, code]) => {
      const ev = new KeyboardEvent('keydown', { key, code, ctrlKey: true, bubbles: true, cancelable: true });
      (document.activeElement ?? document.body).dispatchEvent(ev);
      return ev.defaultPrevented;
    }, [key, code]);
    expect(await press('ז', 'KeyZ')).toBe(true);
    await expect(box).toBeChecked({ checked: before });
    // [UX-O4] the undone change left nothing to save; a new one brings the bar back.
    await expect(page.getByTestId('admin-save-bar')).toHaveCount(0);
    await box.click();
    await expect(page.getByTestId('admin-save-bar')).toContainText('You have unsaved changes');
    expect(await press('ד', 'KeyS')).toBe(true);
    await expect(page.getByText('Settings saved')).toBeVisible();
    await expect(page.getByTestId('admin-save-bar')).toHaveCount(0);
    await box.click(); // back as it was
    await page.getByTestId('admin-save-config').click();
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

  test('[Q9.6] a double click on SMTP Test connection does not run two checks', async () => {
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
  test('BUG-04: SMTP Test connection with an empty host names the missing field', async ({ page }) => {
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
      const exp = await admin.post('/api/admin/system/export', { data: { password: 'backup-pass-1', currentPassword: 'admin123456' } });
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

test.describe("admin-server-environment", () => {
const JWT = 'playwright-test-jwt-secret-0123456789abcdef'; // playwright.config.ts webServer env

/** ENV: Admin > Server shows what the server runs with; secrets are masked by the server, unset items read "Not configured". */
test.describe('Admin server environment', () => {
  test('[ENV-1] admin sees the server environment with secrets masked', async ({ page }) => {
    await loginAdminUi(page);
    await page.goto('/admin');
    await page.getByTestId('admin-tab-server').click();
    await expect(page.getByTestId('server-env-panel')).toBeVisible();

    const health = await (await page.request.get('/api/health')).json();
    if (health.dbType) await expect(page.getByTestId('server-card-db')).toContainText(String(health.dbType));
    await expect(page.getByTestId('server-card-redis')).toContainText('Not configured');

    const jwt = page.getByTestId('server-env-row-JWT_SECRET');
    await expect(jwt).toHaveAttribute('data-status', 'set');
    await expect(jwt).toHaveAttribute('data-sensitive', 'true');
    await expect(page.getByTestId('server-env-value-JWT_SECRET')).toHaveText('••••••••');
    await expect(page.getByTestId('server-env-copy-JWT_SECRET')).toHaveCount(0);

    await expect(page.getByTestId('server-env-row-REDIS_URL')).toContainText('Not configured');
    await expect(page.getByTestId('server-env-value-NODE_ENV')).toHaveText('test');

    const html = await page.content();
    expect(html).not.toContain(JWT);

    await page.getByTestId('server-env-search').fill('REDIS');
    await expect(page.getByTestId('server-env-row-REDIS_URL')).toBeVisible();
    await expect(page.getByTestId('server-env-row-JWT_SECRET')).toHaveCount(0);
  });

  test('[ENV-2] every variable the API lists has a row', async ({ page }) => {
    const admin = await apiAsAdmin();
    const body = await (await admin.get('/api/admin/environment')).json();
    expect(body.env.length).toBeGreaterThan(5);
    await loginAdminUi(page);
    await page.goto('/admin');
    await page.getByTestId('admin-tab-server').click();
    for (const v of body.env) await expect(page.getByTestId(`server-env-row-${v.name}`)).toBeVisible();
  });

  test('[SEC-ENC2] the admin encrypts leftover plaintext secrets from the Server tab, with a result shown', async ({ page }) => {
    const dbPath = process.env.REQSPACE_E2E_DB_PATH;
    test.skip(!dbPath || !fs.existsSync(dbPath) || (process.env.DB_TYPE || 'sqlite') !== 'sqlite', 'needs the e2e SQLite file');
    const email = await registerUser(page, 'encleft');
    const user = await apiAs(email);
    const ws = await (await user.post('/api/workspaces', { data: { name: `enc_${Date.now()}` } })).json();
    const wsId = ws.id ?? ws._id;
    const env = await (await user.post(`/api/workspaces/${wsId}/environments`, { data: { name: 'Old', variables: [] } })).json();
    const envId = env.id ?? env._id;

    // What an older version left behind: a secret variable stored as plaintext.
    const Database = require(path.join(__dirname, '..', '..', '..', 'server', 'node_modules', 'better-sqlite3'));
    const rawVars = JSON.stringify([{ key: 'k', value: 'LEFTOVER-ENC2', type: 'secret', enabled: true }]);
    const db = new Database(dbPath!);
    try { db.prepare('UPDATE environments SET variables = ? WHERE id = ?').run(rawVars, envId); } finally { db.close(); }

    await page.goto('about:blank');
    await page.context().clearCookies();
    await loginAdminUi(page);
    await page.goto('/admin');
    await page.getByTestId('admin-tab-server').click();
    await expect(page.getByTestId('secrets-panel')).toBeVisible();
    await expect(page.getByTestId('secrets-count-plaintext')).not.toHaveText('0');

    await page.getByTestId('secrets-run').click();
    await expect(page.getByTestId('secrets-result')).toContainText(/Done\. \d+ values? encrypted/);
    await expect(page.getByTestId('secrets-count-plaintext')).toHaveText('0');
    await expect(page.getByTestId('secrets-run')).toBeDisabled();

    const check = new Database(dbPath!, { readonly: true });
    let stored: string;
    try { stored = check.prepare('SELECT variables FROM environments WHERE id = ?').get(envId).variables; } finally { check.close(); }
    expect(stored).not.toContain('LEFTOVER-ENC2');
    expect(stored).toContain('v1.gcm.');
    // The owner still reads the value.
    expect(await (await user.get(`/api/workspaces/${wsId}/environments`)).text()).toContain('LEFTOVER-ENC2');
  });

  test.describe('access', () => {
    test.use({ allowFpErrors: [/server-auth|status code 40[13]|responded 40[13]/] });
    test('[ENV-3] only super admins can read it, and the raw body carries no secret', async ({ page, request }) => {
      expect((await request.get('/api/admin/environment')).status()).toBe(401);
      expect((await request.get('/api/admin/secrets/status')).status()).toBe(401);
      const email = await registerUser(page, 'envuser');
      expect((await (await apiAs(email)).get('/api/admin/environment')).status()).toBe(403);
      const plain = await apiAs(email);
      expect((await plain.get('/api/admin/secrets/status')).status()).toBe(403);
      expect((await plain.post('/api/admin/secrets/reseal', { data: {} })).status()).toBe(403);
      const text = await (await (await apiAsAdmin()).get('/api/admin/environment')).text();
      expect(text).not.toContain(JWT);
    });
  });
});
});

test.describe("system-backup", () => {
const pw = (s: string) => Buffer.from(s).toString('base64');

test.describe('Full system backup (admin)', () => {
  test.use({ allowFpErrors: [/system\/export responded 401/] });
  test('an encrypted export can be checked and merged back; a wrong password is refused', async () => {
    const admin = await apiAsAdmin();
    const exp = await admin.post('/api/admin/system/export', { data: { password: 'backup-pass-1', currentPassword: 'admin123456' } });
    expect(exp.status()).toBe(200);
    expect(exp.headers()['content-disposition']).toContain('.rqsx');
    const file = await exp.body();
    expect(file.toString()).not.toContain('passwordHash');

    const send = (path: string, password: string) => admin.post(path, { data: file, headers: { 'content-type': 'application/octet-stream', 'x-transfer-password': pw(password) } });

    const wrong = await send('/api/admin/system/import/preview?mode=merge', 'not-the-password');
    expect(wrong.status()).toBe(422);

    const prev = await send('/api/admin/system/import/preview?mode=merge', 'backup-pass-1');
    expect(prev.status()).toBe(200);
    expect((await prev.json()).counts.users).toBeGreaterThan(0);

    const merged = await send('/api/admin/system/import?mode=merge&onConflict=keep', 'backup-pass-1');
    expect(merged.status(), await merged.text()).toBe(200);
    expect((await merged.json()).skipped.users).toBeGreaterThan(0);
  });

  test('a backup whose authentication tag was shortened is refused', async () => {
    const admin = await apiAsAdmin();
    const exp = await admin.post('/api/admin/system/export', { data: { password: 'backup-pass-1', currentPassword: 'admin123456' } });
    expect(exp.status()).toBe(200);
    // The tag is the last 16 bytes of the file: leave 4 of them.
    const shortened = (await exp.body()).subarray(0, -12);
    const res = await admin.post('/api/admin/system/import/preview?mode=merge', {
      data: shortened,
      headers: { 'content-type': 'application/octet-stream', 'x-transfer-password': pw('backup-pass-1') },
    });
    expect(res.status()).toBe(422);
  });

  test('[STREAM-BACKUP] the previewed file is imported by its upload id without being sent again', async () => {
    const admin = await apiAsAdmin();
    const file = await (await admin.post('/api/admin/system/export', { data: { password: 'backup-pass-1', currentPassword: 'admin123456' } })).body();
    const headers = { 'content-type': 'application/octet-stream', 'x-transfer-password': pw('backup-pass-1') };
    const prev = await admin.post('/api/admin/system/import/preview?mode=merge', { data: file, headers });
    expect(prev.status()).toBe(200);
    const { uploadId } = await prev.json();
    const url = `/api/admin/system/import?mode=merge&onConflict=keep&uploadId=${uploadId}`;
    const done = await admin.post(url, { headers });
    expect(done.status(), await done.text()).toBe(200);
    expect((await done.json()).skipped.users).toBeGreaterThan(0);
    expect((await admin.post(url, { headers })).status()).toBe(410); // dropped after the import
  });

  test('export needs a password of at least 8 characters and an admin', async ({ request }) => {
    const admin = await apiAsAdmin();
    expect((await admin.post('/api/admin/system/export', { data: { password: 'short' } })).status()).toBe(400);
    expect((await request.post('/api/admin/system/export', { data: { password: 'long-enough-pw' } })).status()).toBeGreaterThanOrEqual(401);
  });

  // A second admin account is made, exported, then given a different password (as on a target that already has it).
  async function backupWithChangedAdmin() {
    const admin = await apiAsAdmin();
    const email = `bk-admin-${Date.now()}@example.com`;
    const created = await admin.post('/api/admin/users', { data: { name: 'Backup Admin', email, password: 'backup-old-pw-1', isSuperAdmin: true } });
    expect(created.ok(), await created.text()).toBeTruthy();
    const exp = await admin.post('/api/admin/system/export', { data: { password: 'backup-pass-1', currentPassword: 'admin123456' } });
    const file = await exp.body();
    const mine = await pwRequest.newContext({ baseURL: API_URL, extraHTTPHeaders: { 'X-Forwarded-For': '10.251.1.1' } });
    expect((await mine.post('/api/auth/login', { data: { email, password: 'backup-old-pw-1' } })).ok()).toBeTruthy();
    expect((await mine.post('/api/auth/change-password', { data: { currentPassword: 'backup-old-pw-1', newPassword: 'target-pw-22' } })).ok()).toBeTruthy();
    const send = (query: string) => admin.post(`/api/admin/system/import?mode=merge${query}`, { data: file, headers: { 'content-type': 'application/octet-stream', 'x-transfer-password': pw('backup-pass-1'), 'x-account-password': pw('admin123456') } });
    const login = async (password: string) => (await (await pwRequest.newContext({ baseURL: API_URL, extraHTTPHeaders: { 'X-Forwarded-For': '10.251.2.2' } })).post('/api/auth/login', { data: { email, password } })).status();
    return { admin, email, file, send, login, old: mine, mine }; // `mine` holds the session that must die on overwrite
  }

  test('merge import needs a choice; keep leaves the target password, overwrite brings the backup password and ends old sessions', async () => {
    const { admin, email, file, send, login, old } = await backupWithChangedAdmin();
    const prev = await admin.post('/api/admin/system/import/preview?mode=merge', { data: file, headers: { 'content-type': 'application/octet-stream', 'x-transfer-password': pw('backup-pass-1') } });
    const body = await prev.json();
    expect(body.accountConflicts).toContainEqual({ email, existingIsSuperAdmin: true, backupIsSuperAdmin: true });
    expect(body.itemConflicts.workspaces).toBeGreaterThan(0);

    expect((await send('')).status()).toBe(400); // conflicts and no choice

    expect((await send('&onConflict=keep')).status()).toBe(200);
    expect(await login('backup-old-pw-1')).toBe(401);
    expect(await login('target-pw-22')).toBe(200);

    expect((await old.get('/api/auth/me')).status()).toBe(200);
    expect((await send('&onConflict=overwrite')).status()).toBe(200);
    expect(await login('backup-old-pw-1')).toBe(200);
    expect(await login('target-pw-22')).toBe(401);
    expect((await old.get('/api/auth/me')).status()).toBe(401);
  });

  test('the Import button stays disabled until keep or overwrite is chosen', async ({ page }) => {
    const { file } = await backupWithChangedAdmin();
    await loginAdminUi(page);
    await page.getByTestId('admin-dashboard-link').click();
    await page.getByTestId('admin-tab-backup').click();
    await page.getByTestId('system-import-file').setInputFiles({ name: 'b.rqsx', mimeType: 'application/octet-stream', buffer: file });
    await page.getByTestId('system-import-password').fill('backup-pass-1');
    await page.getByTestId('system-import-preview-btn').click();
    await expect(page.getByTestId('system-import-conflicts')).toBeVisible();
    await expect(page.getByTestId('system-import-btn')).toBeDisabled();
    await page.getByTestId('system-import-on-conflict-keep').check();
    await expect(page.getByTestId('system-import-btn')).toBeEnabled();
    await page.getByTestId('system-import-on-conflict-overwrite').check();
    // [UX-O9] overwriting asks for the admin's own password first.
    await expect(page.getByTestId('system-import-btn')).toBeDisabled();
    await page.getByTestId('system-import-account-password').fill('admin123456');
    await page.getByTestId('system-import-btn').click();
    await expect(page.getByRole('alertdialog')).toContainText('Overwrite');
    await page.getByTestId('confirm-cancel-btn').click();

    // The import names the file the preview uploaded instead of sending it a second time.
    await page.getByTestId('system-import-on-conflict-keep').check();
    await page.getByTestId('system-import-btn').click();
    const imported = page.waitForResponse((r) => r.url().includes('/api/admin/system/import?'));
    await page.getByTestId('confirm-btn').click();
    const response = await imported;
    expect(response.status()).toBe(200);
    expect(response.url()).toContain('uploadId=');
    expect(response.request().postDataBuffer()?.length ?? 0).toBe(0);
  });

  test('[UX-O9] the export password is typed twice, and Replace everything needs REPLACE typed', async ({ page }) => {
    const { file } = await backupWithChangedAdmin();
    await loginAdminUi(page);
    await page.getByTestId('admin-dashboard-link').click();
    await page.getByTestId('admin-tab-backup').click();
    await page.getByTestId('system-export-password').fill('backup-pass-1');
    await page.getByTestId('system-export-password-confirm').fill('backup-pass-2');
    await page.getByTestId('system-export-account-password').fill('admin123456');
    await expect(page.getByText('The passwords do not match.')).toBeVisible();
    await expect(page.getByTestId('system-export-btn')).toBeDisabled();
    await page.getByTestId('system-export-password-confirm').fill('backup-pass-1');
    await expect(page.getByTestId('system-export-btn')).toBeEnabled();

    await page.getByTestId('system-import-file').setInputFiles({ name: 'b.rqsx', mimeType: 'application/octet-stream', buffer: file });
    await page.getByTestId('system-import-password').fill('backup-pass-1');
    await page.getByTestId('system-import-replace').check();
    await page.getByTestId('system-import-preview-btn').click();
    await page.getByTestId('system-import-account-password').fill('admin123456');
    await expect(page.getByTestId('system-import-btn')).toHaveText('Replace everything');
    await page.getByTestId('system-import-btn').click();
    await expect(page.getByTestId('confirm-btn')).toBeDisabled();
    await page.getByTestId('confirm-type-input').fill('REPLACE');
    await expect(page.getByTestId('confirm-btn')).toBeEnabled();
    await page.getByTestId('confirm-cancel-btn').click(); // never run it here: it would replace the suite's data
  });
});
});

test.describe("admin-data-import-export", () => {
test.describe('Import / Export', () => {
  test('should export workspace data and import it successfully', async ({ page }) => {
    const ts = Date.now();
    // The Admin dashboard link only renders for a superadmin — a freshly
    // registered user can't reach it, so log in as the seeded admin instead.
    await page.goto('/login');
    await openEmailForm(page);
    await page.getByTestId('login-email').fill('admin');
    await page.getByTestId('login-password').fill('admin123456');
    await page.getByTestId('login-submit').click();
    await expect(page).toHaveURL(/.*\/$/);

    // A dedicated workspace keeps the export scoped to exactly what this
    // test creates — the admin account accumulates workspaces/collections
    // across the whole suite, so collections[0] wouldn't otherwise be safe
    // to assume is this test's own collection.
    await openNewWorkspace(page);
    await page.getByTestId('prompt-input').fill(`Import Export WS ${ts}`);
    await page.getByTestId('prompt-submit').click();
    await expectWorkspaceListed(page, `Import Export WS ${ts}`);

    // Create a new collection to export (custom in-app modal, not a native dialog)
    const newBtn = page.getByTestId('new-collection-empty-btn');
    if (await newBtn.isVisible().catch(() => false)) {
      await newBtn.click();
    } else {
      await page.getByTestId('new-collection-btn').click();
    }
    await page.getByTestId('prompt-input').fill('Export Collection ' + ts);
    await page.getByTestId('prompt-input').press('Enter');
    const colNode = page.locator('[data-testid="node-container"]', { has: page.getByTestId(`node-Export Collection ${ts}`) });
    await expect(colNode).toBeVisible();

    // Create a request in it
    await colNode.hover();
    await startNewRequest(page, colNode);
    await page.getByTestId('prompt-input').fill('Export Request');
    await page.getByTestId('prompt-input').press('Enter');

    // Open it and set its URL, then save
    await page.getByTestId('node-Export Request').click();
    await page.getByTestId('request-url-input').fill('https://example.com');
    await page.getByTestId('request-save-btn').click();

    // Navigate to Admin Page
    const adminLink = page.getByTestId('admin-dashboard-link');
    await adminLink.waitFor({ state: 'visible' });
    await adminLink.click();

    // [UX-O4] Backup has its own tab
    const backupTab = page.getByTestId('admin-tab-backup');
    await backupTab.waitFor({ state: 'visible' });
    await backupTab.click();

    // Export Data: the screen says it covers the active workspace only
    await expect(page.getByText('Only the workspace that is open now')).toBeVisible();
    const downloadPromise = page.waitForEvent('download');
    await page.getByTestId('export-data-btn').click();
    const download = await downloadPromise;
    const path = await download.path();
    expect(path).toBeTruthy();

    const fs = require('fs');
    const dumpData = JSON.parse(fs.readFileSync(path, 'utf8'));
    expect(dumpData.collections).toBeDefined();
    expect(dumpData.collections.length).toBeGreaterThan(0);
    expect(dumpData.collections[0].name).toBe('Export Collection ' + ts);
    expect(dumpData.requests.length).toBeGreaterThan(0);

    // Modify dump data to import
    dumpData.collections[0].name = 'Imported Collection ' + ts;
    const importPath = path + '_import.json';
    fs.writeFileSync(importPath, JSON.stringify(dumpData));

    // [UX-O8] one dialog says what is here and asks once: add (preselected) or replace.
    await page.getByTestId('import-data-input').setInputFiles(importPath);
    const dialog = page.getByTestId('ws-import-dialog');
    await expect(dialog).toContainText(/This workspace already has 1 collection/);
    await expect(page.getByTestId('ws-import-append')).toBeChecked();
    await page.getByTestId('ws-import-overwrite').check();
    await expect(page.getByTestId('ws-import-go')).toHaveText('Delete and import');
    await page.getByTestId('ws-import-append').check();
    const importResponse = page.waitForResponse(resp =>
      resp.url().includes('/api/admin/import/') && resp.url().includes('mode=append') && resp.request().method() === 'POST'
    );
    await page.getByTestId('ws-import-go').click();
    const response = await importResponse;
    expect(response.status()).toBe(200);

    await expect(page.getByText(/Imported into/)).toBeVisible();

    // Give it a moment to reload
    await page.waitForTimeout(2000);
    
    // Go back to workspace to verify
    await page.goto('/');
    await page.waitForSelector('[data-testid="workspace-select"]');
    
    // Check if imported collection exists
    await expect(page.locator(`text=Imported Collection ${ts}`)).toBeVisible();
  });
});

test.describe('Admin dump import / export (API)', () => {
  // these tests provoke 4xx/handled failures on purpose; the app records them in fperrors
  test.use({ allowFpErrors: [/server-auth|status code 40[013]|Error parsing data file/] });

  let seq = 0;
  const uniq = (p: string) => `${p}_${Date.now()}_${seq++}_${Math.floor(Math.random() * 1e5)}`;
  const ip = () => `10.${150 + (seq % 50)}.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250) + 1}`;
  const idOf = (o: any) => (o.id ?? o._id) as string;

  async function anon(): Promise<APIRequestContext> {
    return pwRequest.newContext({ baseURL: API_URL, extraHTTPHeaders: { 'X-Forwarded-For': ip() } });
  }
  async function newUser(prefix: string) {
    const email = `${uniq(prefix)}@example.com`;
    const ctx = await anon();
    const res = await registerApi(ctx, { name: 'QA User', email, password: 'password123' });
    expect(res.status(), 'register').toBe(201);
    const wsList = await (await ctx.get('/api/workspaces')).json();
    const ws = wsList.find((w: any) => w.isPersonal) ?? wsList[0];
    return { ctx, email, wsId: idOf(ws) };
  }
  async function mkCollection(ctx: APIRequestContext, wsId: string, name: string) {
    const col = await (await ctx.post(`/api/workspaces/${wsId}/collections`, { data: { name } })).json();
    return { colId: idOf(col) };
  }

  test('[L5.3] importing a workspace dump into a non-empty workspace needs an explicit mode', async () => {
    const admin = await apiAsAdmin();
    const u = await newUser('l53');
    await mkCollection(u.ctx, u.wsId, 'Existing');
    const dump = await (await admin.get(`/api/admin/export/${u.wsId}`)).json();
    const res = await admin.post(`/api/admin/import/${u.wsId}`, { data: dump });
    expect(res.status()).toBe(409);
    const cols = await (await u.ctx.get(`/api/workspaces/${u.wsId}/collections`)).json();
    expect(cols.length).toBe(1);
  });

  test('[STREAM-EXPORT] a dump longer than one page keeps every request and is compressed', async () => {
    const admin = await apiAsAdmin();
    const u = await newUser('stream-exp');
    const { colId } = await mkCollection(u.ctx, u.wsId, 'Many');
    await u.ctx.post(`/api/collections/${colId}/requests`, { data: { name: 'r0', method: 'GET', url: 'https://example.com' } });
    const dump = await (await admin.get(`/api/admin/export/${u.wsId}`)).json();
    dump.requests = Array.from({ length: 250 }, (_, i) => ({ ...dump.requests[0], id: `stream-${i}`, name: `r${i}` }));
    const target = await newUser('stream-imp');
    const imported = await admin.post(`/api/admin/import/${target.wsId}?mode=append`, { data: dump });
    expect(imported.ok(), await imported.text()).toBeTruthy();

    const res = await admin.get(`/api/admin/export/${target.wsId}`);
    expect(res.headers()['content-encoding']).toMatch(/gzip|br/);
    const names = (await res.json()).requests.map((r: any) => r.name);
    expect(names.sort()).toEqual(dump.requests.map((r: any) => r.name).sort());
  });

  test('[WS-EXPORT-SECRETS] auth leaves a workspace dump only in the encrypted, password-protected file', async () => {
    const admin = await apiAsAdmin();
    const u = await newUser('wsenc');
    const { colId } = await mkCollection(u.ctx, u.wsId, 'Auth');
    await u.ctx.post(`/api/collections/${colId}/requests`, { data: { name: 'r', method: 'GET', url: 'https://example.com', auth: { type: 'bearer', bearer: { token: 'WS-AUTH-SECRET' } } } });
    expect(await (await admin.get(`/api/admin/export/${u.wsId}`)).text()).not.toContain('WS-AUTH-SECRET');
    expect((await admin.get(`/api/admin/export/${u.wsId}?includeSecrets=true`)).status()).toBe(400);

    const file = await (await admin.post(`/api/admin/export/${u.wsId}`, { data: { password: 'export-pass-1' } })).body();
    expect(file.toString('latin1')).not.toContain('WS-AUTH-SECRET');
    const target = await newUser('wsenc-imp');
    const imported = await admin.post(`/api/admin/import/${target.wsId}?mode=append`, {
      data: file, headers: { 'Content-Type': 'application/octet-stream', 'x-transfer-password': Buffer.from('export-pass-1').toString('base64') },
    });
    expect(imported.ok(), await imported.text()).toBeTruthy();
    const [col] = await (await target.ctx.get(`/api/workspaces/${target.wsId}/collections`)).json();
    const [made] = await (await target.ctx.get(`/api/collections/${idOf(col)}/requests`)).json();
    expect(made.auth.bearer.token).toBe('WS-AUTH-SECRET');
  });

  test('[L5.5] workspace dump does not contain secret variable values in plaintext by default', async () => {
    const admin = await apiAsAdmin();
    const u = await newUser('l55');
    const env = await u.ctx.post(`/api/workspaces/${u.wsId}/environments`, { data: { name: 'E', variables: [{ key: 'tok', value: 'S3CR3T-VALUE', isSecret: true, enabled: true }] } });
    expect(env.ok(), await env.text()).toBeTruthy();
    const text = await (await admin.get(`/api/admin/export/${u.wsId}`)).text();
    expect(text).not.toContain('S3CR3T-VALUE');
  });
});
});

test.describe('[UX-O4] unsaved settings', () => {
  test('the Save bar shows only with changes; another tab asks first; Discard puts the settings back', async ({ page }) => {
    await openAdminTab(page, 'settings');
    await expandAdminSections(page);
    await expect(page.getByTestId('admin-save-bar')).toHaveCount(0);
    const box = page.getByTestId('admin-disable-admin-login');
    const before = await box.isChecked();
    await box.click();
    await expect(page.getByTestId('admin-save-bar')).toBeInViewport();
    await page.getByTestId('admin-tab-users').click();
    await expect(page.getByTestId('admin-leave-dialog')).toContainText('Save your changes?');
    await page.getByTestId('leave-stay').click();
    await expect(box).toBeChecked({ checked: !before });
    // Back asks every time, not only the first.
    for (let i = 0; i < 2; i++) {
      await page.goBack();
      await expect(page.getByTestId('admin-leave-dialog')).toBeVisible();
      await page.getByTestId('leave-stay').click();
    }
    await page.getByTestId('admin-discard').click();
    await expect(box).toBeChecked({ checked: before });
    await expect(page.getByTestId('admin-save-bar')).toHaveCount(0);
  });
});

test('[UX-O5] settings fields are tied to their labels', async ({ page }) => {
  await openAdminTab(page, 'settings');
  await expandAdminSections(page);
  await expect(page.getByLabel('Session cookie “Secure” flag')).toHaveAttribute('data-testid', 'admin-server-cookie-secure');
  await expect(page.getByLabel('Sign-in attempts per 15 min (per IP)')).toHaveAttribute('data-testid', 'admin-server-login-max');
  await expect(page.getByLabel('History retention days (0 = keep forever)')).toHaveAttribute('data-testid', 'admin-history-retention-days');
});
