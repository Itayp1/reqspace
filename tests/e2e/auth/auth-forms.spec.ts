import { test, expect } from '../fixtures';

// Signed-out context: the register and login pages must state the password rule up front
// (QA-65) and the error banner must have a dark-mode variant.
test.describe('signed-out forms', () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test('register shows the 8-character password rule next to the field', async ({ page }) => {
    await page.goto('/register');
    await expect(page.getByTestId('register-password')).toHaveAttribute('aria-describedby', 'register-password-hint');
    await expect(page.locator('#register-password-hint')).toHaveText('At least 8 characters.');
  });

  test('register error banner has a dark variant', async ({ page }) => {
    await page.goto('/register');
    await page.getByTestId('register-submit').click();
    await expect(page.getByTestId('register-error')).toHaveClass(/dark:bg-red-950/);
  });

  test('login error banner has a dark variant', async ({ page }) => {
    await page.goto('/login');
    await page.getByTestId('login-submit').click();
    await expect(page.getByTestId('login-error')).toHaveClass(/dark:bg-red-950/);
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
    await page.goto('/register');
    await page.getByTestId('register-submit').click();
    await expect(page.getByTestId('register-error')).toHaveText('Enter a name, an email and a password.');
  });

  test('register: a too-short password names the rule instead of "Invalid request body"', async ({ page }) => {
    await page.goto('/register');
    await page.getByTestId('register-name').fill('Short Pw');
    await page.getByTestId('register-email').fill(`short_${Date.now()}@example.com`);
    await page.getByTestId('register-password').fill('abc');
    await page.getByTestId('register-submit').click();
    await expect(page.getByTestId('register-error')).toContainText('Password must be at least 8 characters');
  });
});

// QA-75: RegisterPage had no submitting state, so a double click sent /auth/register twice.
test.describe('register double submit', () => {
  test.use({ allowFpErrors: [/status code 400/] });

  test('double-clicking Create Account sends one register request', async ({ page }) => {
    let calls = 0;
    await page.route('**/api/auth/register', async (route) => {
      calls++;
      await new Promise((r) => setTimeout(r, 500));
      await route.fulfill({ status: 400, json: { message: 'Registration blocked' } });
    });
    await page.goto('/register');
    await page.getByTestId('register-name').fill('Dbl Click');
    await page.getByTestId('register-email').fill('dbl@example.com');
    await page.getByTestId('register-password').fill('password123');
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

// Admin password login off + no self-registration: nobody can use a password, so the
// "Sign in with a password" fallback must not be offered; with registration on it stays.
test.describe('login password fallback', () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  const mockConfig = async (page: any, allowSelfRegistration: boolean) => {
    await page.route('**/api/auth/config', async (route: any) => {
      const res = await route.fetch();
      const body = await res.json();
      await route.fulfill({ response: res, json: { ...body, needsSetup: false, adminLoginDisabled: true, allowSelfRegistration, customOAuth: { enabled: true, clientId: 'x', authorizeUrl: 'http://idp.test/auth', name: 'SSO' } } });
    });
  };

  test('hidden when admin login is disabled and self-registration is off', async ({ page }) => {
    await mockConfig(page, false);
    await page.goto('/login');
    await expect(page.getByTestId('oauth-custom')).toBeVisible();
    await expect(page.getByTestId('login-show-password')).toHaveCount(0);
  });

  test('shown when self-registration is on', async ({ page }) => {
    await mockConfig(page, true);
    await page.goto('/login');
    await expect(page.getByTestId('login-show-password')).toBeVisible();
  });
});

// Email-first sign-up screens, with the server answers mocked (the real flow is covered in auth-api-security.spec.ts).
test.describe('email sign-up screens', () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test('the register page asks only for an email, then says to check the inbox', async ({ page }) => {
    await page.route('**/api/auth/config', async (route) => {
      const res = await route.fetch();
      await route.fulfill({ response: res, json: { ...(await res.json()), needsSetup: false, allowSelfRegistration: true, emailRegistration: true } });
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
