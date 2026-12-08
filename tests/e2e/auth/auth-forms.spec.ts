import { test, expect } from '../fixtures';

// The register screen depends on whether the server can mail a sign-up link; mock that answer.
const mockEmailRegistration = (page: any, emailRegistration: boolean) =>
  page.route('**/api/auth/config', async (route: any) => {
    const res = await route.fetch();
    await route.fulfill({ response: res, json: { ...(await res.json()), needsSetup: false, emailRegistration } });
  });

// Signed-out context: the register and login pages must state the password rule up front
// (QA-65) and the error banner must have a dark-mode variant.
test.describe('signed-out forms', () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test('register error banner has a dark variant', async ({ page }) => {
    await mockEmailRegistration(page, true);
    await page.goto('/register');
    await page.getByTestId('register-submit').click();
    await expect(page.getByTestId('register-error')).toHaveClass(/bg-danger-subtle/);
  });

  test('without a mail server the register page says sign-up is not available, and login has no Register link', async ({ page }) => {
    await mockEmailRegistration(page, false);
    await page.goto('/register');
    await expect(page.getByText('Registration Disabled')).toBeVisible();
    await expect(page.getByTestId('register-email')).toHaveCount(0);
    await page.goto('/login');
    await expect(page.getByTestId('login-submit')).toBeVisible();
    await expect(page.getByRole('link', { name: 'Register' })).toHaveCount(0);
    await expect(page.getByTestId('login-no-signup-hint')).toHaveText('Need an account? Ask your workspace admin for an invite link.');
  });

  test('with a mail server the login page offers Register', async ({ page }) => {
    await mockEmailRegistration(page, true);
    await page.goto('/login');
    await expect(page.getByRole('link', { name: 'Register' })).toBeVisible();
    await expect(page.getByTestId('login-no-signup-hint')).toHaveCount(0);
  });

  test('login error banner has a dark variant', async ({ page }) => {
    await page.goto('/login');
    await page.getByTestId('login-submit').click();
    await expect(page.getByTestId('login-error')).toHaveClass(/bg-danger-subtle/);
  });
});

// QA-54/67: empty submits showed the browser's own (Hebrew) validation bubble.
// QA-65: register showed only "Invalid request body" instead of the field issues.
test.describe('validation messages', () => {
  test.use({ allowFpErrors: [/status code 40[0139]/] });

  test('login: an empty submit shows an in-app message, not the browser bubble', async ({ page }) => {
    await page.goto('/login');
    await page.getByTestId('login-submit').click();
    await expect(page.getByTestId('login-error')).toHaveText('Enter your username or email and your password.');
  });

  test('register: an empty submit shows an in-app message', async ({ page }) => {
    await mockEmailRegistration(page, true);
    await page.goto('/register');
    await page.getByTestId('register-submit').click();
    await expect(page.getByTestId('register-error')).toHaveText('Enter your email.');
  });
});

// QA-75: the register form had no submitting state, so a double click sent the request twice.
test.describe('register double submit', () => {
  test.use({ allowFpErrors: [/status code 400/] });

  test('double-clicking the sign-up link button sends one request', async ({ page }) => {
    await mockEmailRegistration(page, true);
    let calls = 0;
    await page.route('**/api/auth/register/request', async (route) => {
      calls++;
      await new Promise((r) => setTimeout(r, 500));
      await route.fulfill({ status: 400, json: { message: 'Registration blocked' } });
    });
    await page.goto('/register');
    await page.getByTestId('register-email').fill('dbl@example.com');
    await page.getByTestId('register-submit').dblclick();
    await expect(page.getByTestId('register-error')).toBeVisible();
    expect(calls).toBe(1);
  });
});

const lum = (rgb: number[]) => {
  const [r, g, b] = rgb.map(v => { const c = v / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

test('primary submit button has >= 4.5:1 contrast for white text', async ({ page }) => {
  await page.goto('/login');
  const btn = page.getByTestId('login-submit');
  const bg = await btn.evaluate(el => getComputedStyle(el).backgroundColor);
  // Computed colour may be rgb() or oklab()/srgb; draw it on a canvas to normalise.
  const rgb = await page.evaluate((c) => {
    const ctx = document.createElement('canvas').getContext('2d')!;
    ctx.fillStyle = c; ctx.fillRect(0, 0, 1, 1);
    return Array.from(ctx.getImageData(0, 0, 1, 1).data).slice(0, 3);
  }, bg);
  expect((1.05) / (lum(rgb) + 0.05)).toBeGreaterThanOrEqual(4.5);
});

// Admin password login off: other users (admin-created or signed up by email link) still have passwords,
// so the "Sign in with a password" fallback stays available next to the SSO button.
test.describe('login password fallback', () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test('shown when admin login is disabled and SSO is on', async ({ page }) => {
    await page.route('**/api/auth/config', async (route: any) => {
      const res = await route.fetch();
      const body = await res.json();
      await route.fulfill({ response: res, json: { ...body, needsSetup: false, adminLoginDisabled: true, customOAuth: { enabled: true, clientId: 'x', authorizeUrl: 'http://idp.test/auth', name: 'SSO' } } });
    });
    await page.goto('/login');
    await expect(page.getByTestId('oauth-custom')).toBeVisible();
    await expect(page.getByTestId('login-show-password')).toBeVisible();
  });
});

// Email-first sign-up screens, with the server answers mocked (the real flow is covered in auth-api-security.spec.ts).
test.describe('email sign-up screens', () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test('the register page asks only for an email, then says to check the inbox', async ({ page }) => {
    await page.route('**/api/auth/config', async (route) => {
      const res = await route.fetch();
      await route.fulfill({ response: res, json: { ...(await res.json()), needsSetup: false, emailRegistration: true } });
    });
    await page.route('**/api/auth/register/request', (route) => route.fulfill({ status: 202, json: { message: 'sent' } }));
    await page.goto('/register');
    await expect(page.getByTestId('register-password')).toHaveCount(0);
    await page.getByTestId('register-email').fill('new.person@example.com');
    await page.getByTestId('register-submit').click();
    await expect(page.getByTestId('register-sent')).toContainText('new.person@example.com');
    await expect(page.getByTestId('register-resend')).toBeDisabled();
  });

  test('the link page shows the proven email read-only and asks for a name and password; a bad link offers a new one', async ({ page }) => {
    await page.route('**/api/auth/register/verify**', (route) => route.fulfill({ json: { email: 'new.person@example.com' } }));
    await page.goto('/register/complete?token=abc');
    await expect(page.getByTestId('complete-email')).toHaveValue('new.person@example.com');
    await expect(page.getByTestId('complete-email')).toHaveAttribute('readonly', '');
    await expect(page.getByTestId('complete-name')).toBeVisible();
    await expect(page.getByTestId('complete-password')).toBeVisible();

    await page.unroute('**/api/auth/register/verify**');
    await page.route('**/api/auth/register/verify**', (route) => route.fulfill({ status: 400, json: { message: 'This link is invalid or has expired' } }));
    await page.goto('/register/complete?token=bad');
    await expect(page.getByTestId('register-new-link')).toBeVisible();
  });
});
