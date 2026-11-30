import { test, expect } from '../fixtures';
import { apiAsAdmin, loginAdminUi } from '../helpers';
import { startMockIdp, enableCustomProvider, disableCustomProvider, type MockIdp } from '../mock-idp';

/**
 * SSO1: "Allowed email domains" was only checked by password registration. A first OAuth sign-in
 * created the account for any email, so with self registration on, any Google account could join.
 */
let idp: MockIdp;

test.beforeAll(async () => {
  idp = await startMockIdp();
  await enableCustomProvider(idp);
  const admin = await apiAsAdmin();
  await admin.put('/api/admin/config', { data: { auth: { allowSelfRegistration: true, allowedEmailDomains: ['@allowed.test'] } } });
});

test.afterAll(async () => {
  const admin = await apiAsAdmin();
  await admin.put('/api/admin/config', { data: { auth: { allowedEmailDomains: [] } } });
  await disableCustomProvider();
  await idp.close();
});

test.describe('OAuth sign-up honours allowed email domains', () => {
  // the refused sign-in is a handled 403; the app records it in fperrors
  test.use({ allowFpErrors: [/server-auth|status code 403/] });

  test('a new user from another domain is refused', async ({ page }) => {
    idp.mode = 'allow';
    idp.userinfo = { email: `outsider_${Date.now()}@other.test`, name: 'Outsider', email_verified: true };
    await page.goto('/login');
    await page.getByTestId('oauth-custom').click();
    await expect(page.getByText('OAuth Error')).toBeVisible({ timeout: 15000 });
    expect((await page.request.get('/api/auth/me')).status()).toBe(401);
  });

  test('a new user from an allowed domain is created', async ({ page }) => {
    idp.mode = 'allow';
    const email = `insider_${Date.now()}@allowed.test`;
    idp.userinfo = { email, name: 'Insider', email_verified: true };
    await page.goto('/login');
    await page.getByTestId('oauth-custom').click();
    await expect(page.getByTestId('workspace-select')).toBeVisible({ timeout: 20000 });
    expect((await (await page.request.get('/api/auth/me')).json()).email).toBe(email);
  });

  test('the admin edits allowed email domains in Settings', async ({ page }) => {
    await loginAdminUi(page);
    await page.goto('/admin');
    await page.getByTestId('admin-tab-settings').click();
    await page.getByTestId('admin-settings-title').getByTestId('admin-section-toggle').click();
    const field = page.getByTestId('admin-allowed-domains');
    await expect(field).toHaveValue('allowed.test');
    await field.fill('allowed.test, Second.test');
    await field.blur();
    await page.getByTestId('admin-save-config').click();
    await expect.poll(async () => (await (await (await apiAsAdmin()).get('/api/admin/config')).json()).auth.allowedEmailDomains)
      .toEqual(['@allowed.test', '@second.test']);
  });
});
