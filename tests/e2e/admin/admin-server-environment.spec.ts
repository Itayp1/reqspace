import { test, expect } from '../fixtures';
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

  test.describe('access', () => {
    test.use({ allowFpErrors: [/server-auth|status code 40[13]|responded 40[13]/] });
    test('[ENV-3] only super admins can read it, and the raw body carries no secret', async ({ page, request }) => {
      expect((await request.get('/api/admin/environment')).status()).toBe(401);
      const email = await registerUser(page, 'envuser');
      expect((await (await apiAs(email)).get('/api/admin/environment')).status()).toBe(403);
      const text = await (await (await apiAsAdmin()).get('/api/admin/environment')).text();
      expect(text).not.toContain(JWT);
    });
  });
});
