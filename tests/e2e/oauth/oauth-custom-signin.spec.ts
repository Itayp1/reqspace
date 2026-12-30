import { test, expect, registerApi, expandAdminSections, API_URL } from '../fixtures';
import { apiAsAdmin, expectWorkspaceListed, loginAdminUi } from '../helpers';
import { startMockIdp, enableCustomProvider, disableCustomProvider, type MockIdp } from '../mock-idp';
import { request as pwRequest } from '@playwright/test';
import { makeUser, makeWorkspace, createLink } from '../workspaces-rbac-share/invite-helpers';

test.describe("oauth-custom-signin", () => {

/**
 * End-to-end sign-in through the "custom" OAuth2/OIDC provider, against a mock identity provider
 * started by the test (see mock-idp.ts), which decides whether a sign-in is allowed.
 * One shared idp for the whole file; allowFpErrors is scoped to the describes that need it.
 */
let idp: MockIdp;

test.beforeAll(async () => {
  idp = await startMockIdp();
  await enableCustomProvider(idp);
});

test.afterAll(async () => {
  await disableCustomProvider();
  await idp.close();
});

/**
 * OAUTH1: starting a second sign-in (second click, second tab) overwrote the single oauth_state
 * cookie, so finishing the FIRST sign-in failed with "Invalid or expired OAuth state".
 */
test.describe('OAuth state is per sign-in attempt', () => {
  test('two sign-ins started in the same browser can both complete', async ({ page }) => {
    idp.mode = 'allow';
    idp.userinfo = { email: `oauth_state_${Date.now()}@example.com`, name: 'State', email_verified: true };

    const first = await (await page.request.get('/api/auth/state')).json();
    const second = await (await page.request.get('/api/auth/state')).json();
    expect(first.state).not.toBe(second.state);

    const redirectUri = `${new URL(page.url() === 'about:blank' ? (process.env.REQSPACE_WEB_URL as string) : page.url()).origin}/auth/custom/callback`;
    const a = await page.request.post('/api/auth/custom', { data: { code: 'good-code', state: first.state, redirectUri } });
    expect(a.status(), await a.text()).toBe(200);
    const b = await page.request.post('/api/auth/custom', { data: { code: 'good-code', state: second.state, redirectUri } });
    expect(b.status(), await b.text()).toBe(200);
  });

  test('the state endpoint is not cacheable', async ({ page }) => {
    const res = await page.request.get('/api/auth/state');
    expect(res.headers()['cache-control']).toContain('no-store');
  });
});

/** First SSO sign-in creates the user's own personal workspace; signing out and in again returns to it. */
test('first SSO login gets a personal workspace, kept after re-login', async ({ page }) => {
  idp.mode = 'allow';
  idp.userinfo = { email: `sso_pw_${Date.now()}@example.com`, name: 'Sso Personal', email_verified: true };

  await page.goto('/login');
  await page.getByTestId('oauth-custom').click();
  await expect(page.getByTestId('workspace-select')).toBeVisible({ timeout: 20000 });

  const list = await (await page.request.get('/api/workspaces')).json();
  const personal = list.filter((w: any) => w.isPersonal);
  expect(personal).toHaveLength(1);
  expect(personal[0].name).toBe("Sso Personal's Workspace");
  await expectWorkspaceListed(page, "Sso Personal's Workspace");

  // Leave the app first: a live page reacts to the logout with 401s and its own redirect, which aborts goto.
  await page.goto('about:blank');
  await page.request.post('/api/auth/logout');
  await page.goto('/login');
  await page.getByTestId('oauth-custom').click();
  await expectWorkspaceListed(page, "Sso Personal's Workspace");
  const again = await (await page.request.get('/api/workspaces')).json();
  expect(again.filter((w: any) => w.isPersonal)).toHaveLength(1);
});

/**
 * After an SSO sign-in the workspace list was never fetched (password login reloads the page to
 * get it), so Workspace Settings had no active workspace and showed "Loading details�" forever.
 */
test('Workspace Settings opens after a custom SSO sign-in', async ({ page }) => {
  idp.mode = 'allow';
  idp.userinfo = { email: `sso_ws_${Date.now()}@example.com`, name: 'Sso Ws', email_verified: true };

  await page.goto('/login');
  await page.getByTestId('oauth-custom').click();
  await page.getByTestId('workspace-settings-btn').click();
  await expect(page.getByRole('dialog', { name: 'Workspace Settings' })).toBeVisible();
  await expect(page.getByText('Loading details�')).toBeHidden({ timeout: 5000 });
});

test.describe('Custom OAuth2 / OIDC provider (mock identity provider)', () => {
  // these tests provoke 4xx/handled failures on purpose; the app records them in fperrors
  test.use({ allowFpErrors: [/server-auth|status code 40[013]/] });

  test.beforeEach(() => {
    idp.mode = 'allow';
    idp.tokenRequests.length = 0;
  });

  test('the login page shows the configured label and the secret is never public', async ({ page }) => {
    await page.goto('/login');
    await expect(page.getByTestId('oauth-custom')).toContainText('Continue with Acme SSO');
    const pub = await (await page.request.get('/api/auth/config')).json();
    expect(pub.customOAuth).toMatchObject({ enabled: true, clientId: 'acme-client', name: 'Acme SSO' });
    expect(JSON.stringify(pub)).not.toContain('acme-secret');
  });

  // UX-B7: the hint names the providers this server has, not always Google.
  test('the forgot-password page names the enabled provider', async ({ page }) => {
    await page.goto('/forgot-password');
    await expect(page.getByTestId('reset-google-hint')).toContainText('Signed up with Acme SSO? You have no password: go back and choose Continue with Acme SSO.');
  });

  test('a sign-in the provider allows creates the account and logs the user in', async ({ page }) => {
    const email = `oidc_${Date.now()}@example.com`;
    idp.userinfo = { email, name: 'Oidc Person', email_verified: true };

    await page.goto('/login');
    await page.getByTestId('oauth-custom').click();

    await expect(page.getByTestId('workspace-select')).toBeVisible({ timeout: 20000 });
    const me = await (await page.request.get('/api/auth/me')).json();
    expect(me.email).toBe(email);
    expect(me.name).toBe('Oidc Person');
    expect(me.authType).toBe('sso');

    // The server exchanged the code with the client credentials from the admin settings.
    expect(idp.tokenRequests).toHaveLength(1);
    expect(idp.tokenRequests[0].get('client_id')).toBe('acme-client');
    expect(idp.tokenRequests[0].get('client_secret')).toBe('acme-secret');
    expect(idp.tokenRequests[0].get('grant_type')).toBe('authorization_code');
  });

  test('[SEC-TOKEN-REAUTH] an SSO user (no password) creates a token only within 10 minutes of signing in', async ({ page }) => {
    const email = `oidc_tok_${Date.now()}@example.com`;
    idp.mode = 'allow';
    idp.userinfo = { email, name: 'Token Person', email_verified: true };
    await page.goto('/login');
    await page.getByTestId('oauth-custom').click();
    await expect(page.getByTestId('workspace-select')).toBeVisible({ timeout: 20000 });
    expect((await page.request.post('/api/auth/access-tokens', { data: { name: 'fresh', expiresInDays: 7 } })).status()).toBe(201);

    // The same session signed in an hour ago (the refreshed cookie keeps the sign-in time): refused.
    const me = await (await page.request.get('/api/auth/me')).json();
    const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
    const now = Math.floor(Date.now() / 1000);
    const body = `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ sub: me.id, tokenVersion: 0, auth_time: now - 3600, iat: now, exp: now + 3600 })}`;
    const sig = (await import('crypto')).createHmac('sha256', 'playwright-test-jwt-secret-0123456789abcdef').update(body).digest('base64url');
    const url = new URL(page.url());
    await page.context().addCookies([{ name: 'token', value: `${body}.${sig}`, domain: url.hostname, path: '/' }]);
    const stale = await page.request.post('/api/auth/access-tokens', { data: { name: 'stale', expiresInDays: 7 } });
    expect(stale.status()).toBe(403);
    expect((await stale.json()).code).toBe('REAUTH_REQUIRED');
  });

  test('[UX-B2] signing in from an invite link comes back to that link', async ({ page }) => {
    idp.userinfo = { email: `oidc_inv_${Date.now()}@example.com`, name: 'Invited', email_verified: true };
    const owner = await makeUser('sso_invite_owner');
    const { token } = await createLink(owner.ctx, await makeWorkspace(owner.ctx));
    const path = '/invite/' + token;
    await page.goto(path);
    await page.getByTestId('oauth-custom').click();
    await expect(page).toHaveURL(new RegExp(`${path}$`), { timeout: 20000 });
  });

  test('a returning user is signed into the same account', async ({ page }) => {
    const email = `oidcagain${Date.now()}@example.com`;
    idp.userinfo = { email, name: 'Again', email_verified: true };
    for (let i = 0; i < 2; i++) {
      await page.context().clearCookies();
      await page.goto('/login');
      await page.getByTestId('oauth-custom').click();
      await expect(page.getByTestId('workspace-select')).toBeVisible({ timeout: 20000 });
    }
    const admin = await apiAsAdmin();
    const users = await (await admin.get(`/api/admin/users?search=${encodeURIComponent(email)}`)).json();
    const items = Array.isArray(users) ? users : users.items ?? users.users ?? [];
    expect(items.filter((u: any) => u.email === email)).toHaveLength(1);
  });

  test('a user who signed up with email and password gets the same account through SSO, and the password keeps working', async ({ page, request }) => {
    const email = `both_${Date.now()}@example.com`;
    const reg = await registerApi(request, { name: 'Both Ways', email, password: 'password123' });
    expect(reg.ok(), await reg.text()).toBeTruthy();
    const idBefore = (await (await request.get('/api/auth/me')).json()).id;
    await page.context().clearCookies();
    idp.userinfo = { email, name: 'Both Ways', email_verified: true };
    await page.goto('/login');
    await page.getByTestId('oauth-custom').click();
    await expect(page.getByTestId('workspace-select')).toBeVisible({ timeout: 20000 });
    expect((await (await page.request.get('/api/auth/me')).json()).id).toBe(idBefore);
    expect((await request.post('/api/auth/login', { data: { email, password: 'password123' } })).ok()).toBeTruthy();
  });

  test('a sign-in the provider denies shows an error and does not log in', async ({ page }) => {
    idp.mode = 'deny';
    idp.userinfo = { email: `denied_${Date.now()}@example.com`, email_verified: true };

    await page.goto('/login');
    await page.getByTestId('oauth-custom').click();

    await expect(page.getByRole('heading', { name: "Sign-in didn't finish" })).toBeVisible({ timeout: 15000 });
    await expect(page.locator('p[role="alert"]')).toHaveText(/^(You cancelled the .+ sign-in\.|.+ sign-in failed\. Try again\.)$/); // [UX-B11]
    await expect(page.getByText('Details')).toBeVisible();
    expect((await page.request.get('/api/auth/me')).status()).toBe(401);
    expect(idp.tokenRequests).toHaveLength(0);
  });

  test('an email the provider reports as unverified is refused', async ({ page }) => {
    idp.userinfo = { email: `unverified_${Date.now()}@example.com`, email_verified: false };

    await page.goto('/login');
    await page.getByTestId('oauth-custom').click();

    await expect(page.getByRole('heading', { name: "Sign-in didn't finish" })).toBeVisible({ timeout: 15000 });
    await expect(page.getByText(/Failed to sign in/)).toBeVisible();
    expect((await page.request.get('/api/auth/me')).status()).toBe(401);
  });

  test('an email with no email_verified claim is refused', async ({ page }) => {
    idp.userinfo = { email: `noclaim_${Date.now()}@example.com` };

    await page.goto('/login');
    await page.getByTestId('oauth-custom').click();

    await expect(page.getByRole('heading', { name: "Sign-in didn't finish" })).toBeVisible({ timeout: 15000 });
    expect((await page.request.get('/api/auth/me')).status()).toBe(401);
  });

  test('a provider that returns no email is refused', async ({ page }) => {
    idp.userinfo = { name: 'No Email' };

    await page.goto('/login');
    await page.getByTestId('oauth-custom').click();

    await expect(page.getByRole('heading', { name: "Sign-in didn't finish" })).toBeVisible({ timeout: 15000 });
    expect((await page.request.get('/api/auth/me')).status()).toBe(401);
  });
});

/**
 * A user the custom SSO provider vouches for is created on first sign-in, while
 * there is no password sign-up route at all.
 */
test.describe('custom SSO sign-up', () => {
  test('custom SSO creates the user on first sign-in', async ({ page }) => {
    const email = `sso_auto_${Date.now()}@example.com`;
    idp.mode = 'allow';
    idp.userinfo = { email, name: 'Auto Created', email_verified: true };

    await page.goto('/login');
    await page.getByTestId('oauth-custom').click();
    await expect(page.getByTestId('workspace-select')).toBeVisible({ timeout: 20000 });
    const me = await (await page.request.get('/api/auth/me')).json();
    expect(me.email).toBe(email);

    // there is no password sign-up
    const reg = await page.request.post('/api/auth/register', {
      data: { name: 'Nope', email: `nope_${Date.now()}@example.com`, password: 'Sup3rSecret!pass' },
    });
    expect(reg.status()).toBe(404);
  });
});
});

test.describe("oauth-allowed-domains", () => {
/**
 * SSO1: "Allowed email domains" was only checked by password registration. A first OAuth sign-in
 * created the account for any email, so with self registration on, any Google account could join.
 */
let idp: MockIdp;

test.beforeAll(async () => {
  idp = await startMockIdp();
  await enableCustomProvider(idp);
  const admin = await apiAsAdmin();
  await admin.put('/api/admin/config', { data: { auth: { allowedEmailDomains: ['@allowed.test'] } } });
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
    await expect(page.getByRole('heading', { name: "Sign-in didn't finish" })).toBeVisible({ timeout: 15000 });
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
});

test.describe("oauth-provider-config", () => {
// these tests provoke 4xx/handled failures on purpose; the app records them in fperrors
test.use({ allowFpErrors: [/server-auth|status code 40[013]/] });

// Isolated source address so the login limiter budget of other specs is untouched.
let seq = 0;
const anon = () =>
  pwRequest.newContext({ baseURL: API_URL, extraHTTPHeaders: { 'X-Forwarded-For': `10.77.${Math.floor(Math.random() * 250)}.${(seq++ % 250) + 1}` } });

test.describe('OAuth providers (GitHub, Microsoft) config', () => {
  test('admin can store GitHub and Microsoft config; secrets are masked and public config hides them', async () => {
    const admin = await apiAsAdmin();
    try {
      const put = await admin.put('/api/admin/config', {
        data: {
          auth: {
            githubOAuth: { enabled: true, clientId: 'gh-client', clientSecret: 'gh-secret' },
            microsoftOAuth: { enabled: true, clientId: 'ms-client', clientSecret: 'ms-secret', tenantId: 'contoso.onmicrosoft.com' },
          },
        },
      });
      expect(put.ok()).toBeTruthy();

      const cfg = await (await admin.get('/api/admin/config')).json();
      expect(cfg.auth.githubOAuth.clientId).toBe('gh-client');
      expect(cfg.auth.githubOAuth.clientSecret).not.toBe('gh-secret');
      expect(cfg.auth.microsoftOAuth.tenantId).toBe('contoso.onmicrosoft.com');
      expect(cfg.auth.microsoftOAuth.requireVerifiedEmail).not.toBe(false); // unset or true means on (the admin screen saves an explicit true)
      expect((await admin.put('/api/admin/config', { data: { auth: { microsoftOAuth: { requireVerifiedEmail: false } } } })).ok()).toBeTruthy();
      expect((await (await admin.get('/api/admin/config')).json()).auth.microsoftOAuth.requireVerifiedEmail).toBe(false);
      expect(cfg.auth.microsoftOAuth.clientSecret).not.toBe('ms-secret');
      expect(cfg.auth.headerName).toBeUndefined();
      expect(cfg.auth.mode).toBeUndefined();

      const pub = await (await (await anon()).get('/api/auth/config')).json();
      expect(pub.githubOAuth).toEqual({ enabled: true, clientId: 'gh-client' });
      expect(pub.microsoftOAuth).toEqual({ enabled: true, clientId: 'ms-client', tenantId: 'contoso.onmicrosoft.com' });
      expect(JSON.stringify(pub)).not.toContain('secret');
    } finally {
      // Leave the shared server as we found it.
      await admin.put('/api/admin/config', {
        data: { auth: { githubOAuth: { enabled: false }, microsoftOAuth: { enabled: false } } },
      });
    }
  });

  test('optional per-provider proxy URL is stored, validated, and not exposed publicly', async () => {
    const admin = await apiAsAdmin();
    try {
      const bad = await admin.put('/api/admin/config', { data: { auth: { githubOAuth: { proxyUrl: 'not a url' } } } });
      expect(bad.status()).toBe(400);

      const put = await admin.put('/api/admin/config', { data: { auth: { githubOAuth: { enabled: true, clientId: 'gh-client', proxyUrl: 'http://proxy.local:8080' } } } });
      expect(put.ok()).toBeTruthy();
      const cfg = await (await admin.get('/api/admin/config')).json();
      expect(cfg.auth.githubOAuth.proxyUrl).toBe('http://proxy.local:8080');
      const pub = await (await (await anon()).get('/api/auth/config')).json();
      expect(JSON.stringify(pub)).not.toContain('proxy.local');
    } finally {
      await admin.put('/api/admin/config', { data: { auth: { githubOAuth: { enabled: false, proxyUrl: '' } } } });
    }
  });
});

/**
 * OAUTH3: an OAuth provider with missing settings (or a callback URL the server refuses) gave no hint
 * anywhere - the button just vanished or sign-in failed with a generic message.
 */
test.describe('OAuth missing-configuration hints', () => {
  test.afterEach(async () => {
    const admin = await apiAsAdmin();
    await admin.put('/api/admin/config', { data: { auth: { githubOAuth: { enabled: false, clientId: '', clientSecret: '' } } } });
  });

  test('the admin screen lists what is missing for an enabled provider', async ({ page }) => {
    const admin = await apiAsAdmin();
    await admin.put('/api/admin/config', { data: { auth: { githubOAuth: { enabled: true, clientId: 'gh-id', clientSecret: '' } } } });
    await loginAdminUi(page);
    await page.goto('/admin');
    await page.getByTestId('admin-tab-settings').click().catch(() => {});
    await expandAdminSections(page);
    const hint = page.getByTestId('admin-github-missing');
    await expect(hint).toBeVisible();
    await expect(hint).toContainText('Client secret');
    await expect(hint).not.toContainText('Client ID');
  });

  test('signing in with a half-configured provider tells the user what the administrator must set', async () => {
    const admin = await apiAsAdmin();
    await admin.put('/api/admin/config', { data: { auth: { githubOAuth: { enabled: true, clientId: 'gh-id', clientSecret: '' } } } });
    const anon = await (await import('@playwright/test')).request.newContext({ baseURL: process.env.REQSPACE_API_URL });
    const { state } = await (await anon.get('/api/auth/state')).json();
    const res = await anon.post('/api/auth/github', { data: { code: 'x', state, redirectUri: `${process.env.REQSPACE_WEB_URL}/auth/github/callback` } });
    const body = await res.json();
    expect(body.message).toContain('Client secret');
    await anon.dispose();
  });
});
});

test.describe("oauth-sign-in-page", () => {
// Isolated source address so the login limiter budget of other specs is untouched.
let seq = 0;
const anon = () =>
  pwRequest.newContext({ baseURL: API_URL, extraHTTPHeaders: { 'X-Forwarded-For': `10.77.${Math.floor(Math.random() * 250)}.${(seq++ % 250) + 1}` } });

test.describe('OAuth sign-in page: GitHub and Microsoft', () => {
  // these tests provoke 4xx/handled failures on purpose; the app records them in fperrors
  test.use({ allowFpErrors: [/server-auth|status code 40[013]/] });

  test('sign-in page offers each enabled provider and redirects to its authorize endpoint', async ({ page }) => {
    await page.route('**/api/auth/config', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          githubOAuth: { enabled: true, clientId: 'gh-client' },
          microsoftOAuth: { enabled: true, clientId: 'ms-client', tenantId: 'my-tenant' },
        }),
      }),
    );
    await page.route('**/api/auth/state', (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ state: 'a'.repeat(64) }) }),
    );
    await page.route('https://github.com/**', (route) => route.fulfill({ status: 200, body: 'GitHub mock' }));
    await page.route('https://login.microsoftonline.com/**', (route) => route.fulfill({ status: 200, body: 'Microsoft mock' }));

    await page.goto('/login');
    await expect(page.getByTestId('oauth-google')).toHaveCount(0);

    await page.getByTestId('oauth-microsoft').click();
    await expect(page).toHaveURL(/login\.microsoftonline\.com\/my-tenant\/oauth2\/v2\.0\/authorize\?.*client_id=ms-client/);

    await page.goto('/login');
    await page.getByTestId('oauth-github').click();
    await expect(page).toHaveURL(/github\.com\/login\/oauth\/authorize\?.*client_id=gh-client/);
  });

  for (const provider of ['github', 'microsoft']) {
    test(`POST /api/auth/${provider} rejects a missing/invalid CSRF state`, async () => {
      const ctx = await anon();
      const res = await ctx.post(`/api/auth/${provider}`, {
        data: { code: 'abc', redirectUri: `http://localhost:5173/auth/${provider}/callback`, state: 'b'.repeat(64) },
      });
      expect(res.status()).toBe(403);
    });
  }
});

/** OAUTH2: the Google button showed a blue circle with a letter instead of the four-colour Google "G". */
test('the Google sign-in button shows the four-colour Google logo', async ({ page }) => {
  const admin = await apiAsAdmin();
  await admin.put('/api/admin/config', { data: { auth: { googleOAuth: { enabled: true, clientId: 'g-client', clientSecret: 'g-secret' } } } });
  try {
    await page.goto('/login');
    const svg = page.getByTestId('oauth-google').locator('svg');
    await expect(svg).toBeVisible();
    const html = await svg.innerHTML();
    for (const c of ['#4285F4', '#34A853', '#FBBC05', '#EA4335']) expect(html.toUpperCase()).toContain(c);
    expect(html).not.toContain('<text');
  } finally {
    await admin.put('/api/admin/config', { data: { auth: { googleOAuth: { enabled: false } } } });
  }
});

test('should display SSO login option if enabled', async ({ page }) => {
  await page.route('**/api/auth/config', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        googleOAuth: { enabled: true, clientId: 'mock-client-id' }
      })
    });
  });

  await page.goto('/login');

  const googleBtn = page.getByText('Continue with Google');
  await expect(googleBtn).toBeVisible();

  await page.route('**/api/auth/state', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ state: 'mock-state' })
    });
  });

  await page.route('https://accounts.google.com/**', async (route) => {
    await route.fulfill({ status: 200, body: 'Google Login Page Mock' });
  });

  await googleBtn.click();
  await expect(page).toHaveURL(/accounts\.google\.com/);
});
});
