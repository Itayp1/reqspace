import { test, expect, API_URL } from '../fixtures';
import { openEmailForm } from '../helpers';

// The e2e harness creates the superadmin through first-run setup (tests/e2e/global-setup.ts),
// so setup must be closed by the time the tests run.
test('first-run setup is closed once a superadmin exists', async ({ request }) => {
  const config = await (await request.get(`${API_URL}/api/auth/config`)).json();
  expect(config.needsSetup).toBe(false);

  const res = await request.post(`${API_URL}/api/auth/setup`, {
    data: { name: 'Intruder', email: 'intruder@example.com', password: 'password123' },
  });
  expect(res.status()).toBe(409);
});

// QA-10: the "Create the admin account" screen offered "Register" and showed a failed setup twice
// (inline banner + toast).
async function firstRunScreen(page: import('@playwright/test').Page) {
  await page.route('**/api/auth/config', async (route) => {
    const res = await route.fetch();
    await route.fulfill({ response: res, json: { ...(await res.json()), needsSetup: true } });
  });
  await page.goto('/login');
  await expect(page.getByRole('heading', { name: 'Create the admin account' })).toBeVisible();
}

test.describe('first-run setup screen', () => {
  test.use({ allowFpErrors: [/status code 40[0139]/] });

  test('does not offer the Create account link', async ({ page }) => {
    await firstRunScreen(page);
    // UX-1230-42: what the account is, and the password rule, before the user can fail.
    await expect(page.getByTestId('setup-intro')).toHaveText('This is the first account on this server. It manages the server and its users.');
    await expect(page.getByTestId('setup-password-hint')).toHaveText('At least 8 characters.');
    await expect(page.getByTestId('login-register')).toHaveCount(0);
  });

  test('a failed setup shows its error once (inline only, no toast)', async ({ page }) => {
    await firstRunScreen(page);
    await page.route('**/api/auth/setup', (route) => route.fulfill({ status: 403, json: { message: 'Cross-origin request blocked' } }));
    await page.getByTestId('setup-name').fill('Intruder');
    await openEmailForm(page);
    await page.getByTestId('login-email').fill('intruder@example.com');
    await page.getByTestId('login-password').fill('password123');
    await page.getByTestId('login-submit').click();
    await expect(page.getByTestId('login-error')).toHaveText('Cross-origin request blocked');
    await expect(page.getByTestId('toast-error')).toHaveCount(0);
  });
});

// UX-B8: a server that is still starting is not a database error.
test.describe('server still starting', () => {
  test.use({ allowFpErrors: [/status code 503/] });
  test('shows "Starting…" and opens the page by itself', async ({ page }) => {
    let starting = true;
    await page.route('**/api/health', (route) => (starting ? route.fulfill({ status: 503, json: { status: 'starting' } }) : route.fallback()));
    await page.goto('/login');
    await expect(page.getByTestId('server-starting')).toContainText('The server is starting. This page opens by itself when it is ready.');
    starting = false;
    await expect(page.getByTestId('login-page')).toBeVisible();
  });
});

// UX-B10: the generated secret line is plain text on the page background (readable in dark mode).
test('a generated secret line uses the normal text colours', async ({ page }) => {
  await page.route('**/api/bootstrap/status', (route) => route.fulfill({ json: { JWT_SECRET: false, CERT_ENCRYPTION_KEY: true } }));
  await page.goto('/login');
  await page.getByTestId('generate-JWT_SECRET').click();
  const line = page.getByTestId('generated-JWT_SECRET').locator('code');
  await expect(line).toContainText('JWT_SECRET=');
  await expect(line).toHaveClass(/bg-background text-text/);
});
