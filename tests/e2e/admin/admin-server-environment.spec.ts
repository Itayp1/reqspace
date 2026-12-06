import { test, expect } from '../fixtures';
import fs from 'fs';
import path from 'path';
import { apiAsAdmin, loginAdminUi, registerUser, apiAs } from '../helpers';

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
