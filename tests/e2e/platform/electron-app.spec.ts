import { test, expect } from '@playwright/test';
import { spawn } from 'child_process';
import { createServer } from 'http';
import { createServer as createHttpsServer } from 'https';
import type { AddressInfo } from 'net';
import { apiAsAdmin, registerUser } from '../helpers';
import { startMockIdp, enableCustomProvider, disableCustomProvider } from '../mock-idp';
import fs from 'fs';
import { absolutize, launchDesktopApp, makeUserDataDir, electronEnv, MAIN_JS, CLIENT_ORIGIN } from '../electron-target';

// Desktop-app behaviour that only exists in Electron (MANUAL_TEST_PLAN T5.4, T7.1, T10.1).
// These launch their own app, so they only run in the electron project.
test.skip(process.env.REQSPACE_TARGET !== 'electron', 'desktop-only: run with REQSPACE_TARGET=electron');

// Replaces shell.openExternal in the main process and records what the app tried to open.
async function recordExternalOpens(app: Awaited<ReturnType<typeof launchDesktopApp>>) {
  await app.evaluate(({ shell }) => {
    (globalThis as any).__opened = [];
    (shell as any).openExternal = async (url: string) => { (globalThis as any).__opened.push(url); };
  });
  return () => app.evaluate(() => (globalThis as any).__opened as string[]);
}

test.describe('Electron desktop app', () => {
  let userData: string;
  test.beforeEach(() => { userData = makeUserDataDir(); });
  test.afterEach(() => { fs.rmSync(userData, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }); });

  test('[T10.1] a second launch does not open a second window', async () => {
    const app = await launchDesktopApp(userData);
    await (await app.firstWindow()).waitForLoadState('domcontentloaded');

    // Same --user-data-dir = the same installation: the second process must hand over and exit.
    const electronPath = require('electron') as unknown as string;
    const second = spawn(electronPath, [MAIN_JS, `--user-data-dir=${userData}`], { env: electronEnv(), stdio: 'ignore' });
    const exited = await Promise.race([
      new Promise<boolean>((resolve) => second.on('exit', () => resolve(true))),
      new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 15_000)),
    ]);
    if (!exited) second.kill();
    expect(exited, 'second instance should quit on its own').toBe(true);
    expect(app.windows()).toHaveLength(1);
    await app.close();
  });

  test('[T7.1] a target=_blank link opens in the system browser, not in the app', async () => {
    const app = await launchDesktopApp(userData);
    const page = await app.firstWindow();
    await page.waitForLoadState('domcontentloaded');
    const opened = await recordExternalOpens(app);

    await page.evaluate(() => window.open('https://example.com/docs', '_blank'));
    await expect.poll(opened).toEqual(['https://example.com/docs']);
    expect(app.windows()).toHaveLength(1);
    await app.close();
  });

  test('[UX-F-a] a page that guards against leaving gets a native Stay / Leave question', async () => {
    const app = await launchDesktopApp(userData);
    const page = await app.firstWindow();
    await page.waitForLoadState('domcontentloaded');
    await app.evaluate(({ dialog }) => {
      const g = global as unknown as { __asked: string[]; __answer: number };
      g.__asked = [];
      g.__answer = 0;
      dialog.showMessageBoxSync = ((...args: any[]) => { g.__asked.push(args[args.length - 1].message); return g.__answer; }) as any;
    });
    const asked = () => app.evaluate(() => (global as unknown as { __asked: string[] }).__asked);
    page.on('dialog', () => {}); // main.js answers; Playwright answering too is an error
    await page.mouse.click(5, 5); // a beforeunload guard counts only after the user touched the page
    await page.evaluate(() => { (window as any).__mark = 1; window.addEventListener('beforeunload', (e) => e.preventDefault()); });

    await page.evaluate(() => { setTimeout(() => location.reload(), 0); });
    await expect.poll(asked).toEqual(['Leave reqSpace?']);
    expect(await page.evaluate(() => (window as any).__mark), 'Stay keeps the page').toBe(1);

    await app.evaluate(() => { (global as unknown as { __answer: number }).__answer = 1; });
    await page.evaluate(() => { setTimeout(() => location.reload(), 0); });
    await expect.poll(() => page.evaluate(() => (window as any).__mark).catch(() => 1), { message: 'Leave reloads' }).toBeUndefined();
    await app.close();
  });

  test('[T5.4] the window cannot be navigated to a foreign site', async () => {
    const app = await launchDesktopApp(userData);
    const page = await app.firstWindow();
    await page.waitForLoadState('domcontentloaded');
    const opened = await recordExternalOpens(app);

    await expect(async () => {
      await page.evaluate(() => { window.location.href = 'https://example.org/phish'; });
    }).toPass();
    await expect.poll(opened).toEqual(['https://example.org/phish']);
    expect(new URL(page.url()).origin).toBe(CLIENT_ORIGIN);

    // Navigation inside the app's own origin keeps working.
    // The SPA can still be redirecting itself on startup; retry until the context is stable.
    await expect(async () => {
      await page.evaluate(() => { setTimeout(() => { window.location.href = '/login'; }, 0); });
    }).toPass();
    await expect(page).toHaveURL(`${CLIENT_ORIGIN}/login`);
    await app.close();
  });

  test('[T5.4] sign-in providers (Google / Microsoft Entra) stay inside the window', async () => {
    const app = await launchDesktopApp(userData);
    const page = await app.firstWindow();
    await page.waitForLoadState('domcontentloaded');
    const opened = await recordExternalOpens(app);

    // LoginPage does window.location.href = <provider authorize URL>; the callback must come back to this window.
    for (const idp of ['https://accounts.google.com/o/oauth2/v2/auth', 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize']) {
      await expect(async () => {
        await page.evaluate((u) => { setTimeout(() => { window.location.href = u; }, 0); }, idp);
      }).toPass();
      await page.waitForTimeout(1500);
      expect(await opened()).toEqual([]);
      await page.goto('/login').catch(() => {});
    }
    await app.close();
  });

  test('[T5.4] the admin-configured custom identity provider stays inside the window; other hosts do not', async () => {
    const idp = createServer((_req, res) => { res.writeHead(200, { 'Content-Type': 'text/html' }).end('<title>mock idp</title>'); });
    await new Promise<void>((r) => idp.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${(idp.address() as AddressInfo).port}`;
    const admin = await apiAsAdmin();
    await admin.put('/api/admin/config', { data: { auth: { customOAuth: { enabled: true, clientId: 'c', authorizeUrl: `${base}/authorize`, tokenUrl: `${base}/token`, userinfoUrl: `${base}/userinfo` } } } });
    try {
      const app = await launchDesktopApp(userData);
      const page = await app.firstWindow();
      await page.waitForLoadState('domcontentloaded');
      const opened = await recordExternalOpens(app);

      // Another path on the same host is not the configured endpoint: it goes to the system browser.
      await expect(async () => {
        await page.evaluate((u) => { setTimeout(() => { window.location.href = u; }, 0); }, `${base}/somewhere-else`);
      }).toPass();
      await expect.poll(opened).toEqual([`${base}/somewhere-else`]);

      // The configured authorize endpoint loads in this window.
      await expect(async () => {
        await page.evaluate((u) => { setTimeout(() => { window.location.href = u; }, 0); }, `${base}/authorize?client_id=c`);
      }).toPass();
      await expect.poll(() => page.url(), { timeout: 15000 }).toContain(`${base}/authorize`);
      expect(await opened()).toEqual([`${base}/somewhere-else`]);
      await app.close();
    } finally {
      await admin.put('/api/admin/config', { data: { auth: { customOAuth: { enabled: false } } } });
      await new Promise<void>((r) => idp.close(() => r()));
    }
  });

  test('[T5.4] moving between pages of the identity provider (login form, MFA) stays inside the window', async () => {
    const idp = createServer((_req, res) => { res.writeHead(200, { 'Content-Type': 'text/html' }).end('<title>mock idp</title>'); });
    await new Promise<void>((r) => idp.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${(idp.address() as AddressInfo).port}`;
    const admin = await apiAsAdmin();
    await admin.put('/api/admin/config', { data: { auth: { customOAuth: { enabled: true, clientId: 'c', authorizeUrl: `${base}/authorize`, tokenUrl: `${base}/token`, userinfoUrl: `${base}/userinfo` } } } });
    try {
      const app = await launchDesktopApp(userData);
      const page = await app.firstWindow();
      await page.waitForLoadState('domcontentloaded');
      const opened = await recordExternalOpens(app);

      await expect(async () => {
        await page.evaluate((u) => { setTimeout(() => { window.location.href = u; }, 0); }, `${base}/authorize?client_id=c`);
      }).toPass();
      await expect.poll(() => page.url(), { timeout: 15000 }).toContain(`${base}/authorize`);

      // A second page of the same IdP (e.g. the login form's target) must not jump to the system browser.
      await page.evaluate((u) => { setTimeout(() => { window.location.href = u; }, 0); }, `${base}/login-step`);
      await expect.poll(() => page.url(), { timeout: 15000 }).toContain(`${base}/login-step`);
      expect(await opened()).toEqual([]);
      await app.close();
    } finally {
      await admin.put('/api/admin/config', { data: { auth: { customOAuth: { enabled: false } } } });
      await new Promise<void>((r) => idp.close(() => r()));
    }
  });

  test('the login screen offers "Work offline instead"', async () => {
    const app = await launchDesktopApp(userData);
    const page = await app.firstWindow();
    await page.waitForLoadState('domcontentloaded');
    await expect(async () => {
      await page.evaluate(() => { setTimeout(() => { window.location.href = '/login'; }, 0); });
    }).toPass();
    await expect(page.getByTestId('login-work-offline')).toBeVisible();
    await expect(page.getByTestId('block-self')).toBeVisible();
    await app.close();
  });

  test('[OAUTH-DESKTOP-LOGIN] a custom provider that redirects to its login page, on to another host, finishes in the window', async () => {
    const idp = await startMockIdp();
    idp.loginPage = true;
    const email = `electron_oidc_login_${Date.now()}@example.com`;
    idp.userinfo = { email, name: 'Desktop Person', email_verified: true };
    await enableCustomProvider(idp);
    try {
      const app = await launchDesktopApp(userData);
      const page = await app.firstWindow();
      await page.waitForLoadState('domcontentloaded');
      const opened = await recordExternalOpens(app);

      await expect(async () => {
        await page.evaluate((u) => { setTimeout(() => { window.location.href = u; }, 0); }, `${CLIENT_ORIGIN}/login`);
      }).toPass();
      await page.getByTestId('oauth-custom').click();

      // A step that opens in the system browser ends there with "Invalid or expired OAuth state": the cookie is in this window.
      await page.getByRole('button', { name: 'Log in' }).click();
      await expect(page.getByTestId('workspace-select')).toBeVisible({ timeout: 20000 });
      expect(await opened()).toEqual([]);
      const me = await page.evaluate(async () => (await fetch('/api/auth/me')).json());
      expect(me.email).toBe(email);

      // Back in the app the window is locked again.
      await page.evaluate(() => { setTimeout(() => { window.location.href = 'https://example.org/phish'; }, 0); });
      await expect.poll(opened).toEqual(['https://example.org/phish']);
      await app.close();
    } finally {
      await disableCustomProvider();
      await idp.close();
    }
  });

  test('[T5.4] signing in through a custom OAuth provider returns the user to the app, logged in', async () => {
    const idp = await startMockIdp();
    const email = `electron_oidc_${Date.now()}@example.com`;
    idp.userinfo = { email, name: 'Desktop Person', email_verified: true };
    await enableCustomProvider(idp);
    try {
      const app = await launchDesktopApp(userData);
      const page = await app.firstWindow();
      await page.waitForLoadState('domcontentloaded');
      const opened = await recordExternalOpens(app);

      await expect(async () => {
        await page.evaluate((u) => { setTimeout(() => { window.location.href = u; }, 0); }, `${CLIENT_ORIGIN}/login`);
      }).toPass();
      await page.getByTestId('oauth-custom').click();

      // App -> IdP (inside this window) -> redirect back to the app's callback -> signed in.
      await expect(page.getByTestId('workspace-select')).toBeVisible({ timeout: 20000 });
      expect(new URL(page.url()).origin).toBe(CLIENT_ORIGIN);
      expect(await opened()).toEqual([]);
      expect(idp.tokenRequests).toHaveLength(1);

      const me = await page.evaluate(async () => (await fetch('/api/auth/me')).json());
      expect(me.email).toBe(email);
      await app.close();
    } finally {
      await disableCustomProvider();
      await idp.close();
    }
  });

  test('[SEC-OFFLINE] only the offline window carries the launch secret, and requests to the app itself are refused', async () => {
    // Offline desktop mode: the window loads the embedded server, here a stub on a free port.
    const seen: Record<string, unknown> = {};
    const server = createServer((req, res) => {
      seen[req.url!] = req.headers['x-reqspace-offline'];
      res.setHeader('content-type', 'text/html');
      res.end('<h1>stub</h1>');
    });
    await new Promise<void>((r) => server.listen(0, r));
    const { port } = server.address() as AddressInfo;
    fs.writeFileSync(`${userData}/reqspace/config.json`, JSON.stringify({ mode: 'local', offline: true }));
    const app = await launchDesktopApp(userData, 'real', true, port);
    try {
      const page = await app.firstWindow();
      await expect(page.getByRole('heading', { name: 'stub' })).toBeVisible();
      await page.evaluate(() => fetch('/api/from-window'));
      expect(seen['/api/from-window']).toMatch(/^[0-9a-f]{64}$/);

      const out: any = await page.evaluate((p) => (window as any).electron.sendRequest({ url: `http://127.0.0.1:${p}/api/from-script` }), port);
      expect(out.error).toMatch(/own server/);
      expect(seen).not.toHaveProperty('/api/from-script');
    } finally {
      await app.close();
      server.close();
    }
  });

  test('[API-DOCS-OFFLINE] in offline mode the API docs open in their own window, which may read only the API description', async () => {
    const seen: Record<string, unknown> = {};
    const server = createServer((req, res) => {
      seen[req.url!] = req.headers['x-reqspace-offline'];
      res.setHeader('content-type', 'text/html');
      res.end('<h1>stub</h1>');
    });
    await new Promise<void>((r) => server.listen(0, r));
    const { port } = server.address() as AddressInfo;
    fs.writeFileSync(`${userData}/reqspace/config.json`, JSON.stringify({ mode: 'local', offline: true }));
    const app = await launchDesktopApp(userData, 'real', true, port);
    try {
      const page = await app.firstWindow();
      await expect(page.getByRole('heading', { name: 'stub' })).toBeVisible();
      const opened = await recordExternalOpens(app);
      const [docs] = await Promise.all([app.waitForEvent('window'), page.evaluate(() => { window.open('/api/docs/', '_blank'); })]);
      await expect(docs.getByRole('heading', { name: 'stub' })).toBeVisible();
      await docs.evaluate(() => Promise.all([fetch('/api/openapi.json'), fetch('/api/workspaces')]).then(() => {}));
      expect(seen['/api/openapi.json']).toMatch(/^[0-9a-f]{64}$/);
      expect(seen['/api/workspaces']).toBeUndefined();
      expect(await docs.evaluate(() => typeof (window as any).electron)).toBe('undefined');
      expect(await opened()).toEqual([]);
    } finally {
      await app.close();
      server.close();
    }
  });

  test('[MTLS] a request from the app carries the stored client certificate, which the page never reads', async () => {
    const CERT_PEM = "-----BEGIN CERTIFICATE-----\r\nMIIBhzCCAS2gAwIBAgIUSC01PKBBLEzZ4okJFaSgUTfq454wCgYIKoZIzj0EAwIw\r\nGDEWMBQGA1UEAwwNcmVxc3BhY2UtdGVzdDAgFw0yNjEwMTYwOTM4NTBaGA8yMTI2\r\nMDkyMjA5Mzg1MFowGDEWMBQGA1UEAwwNcmVxc3BhY2UtdGVzdDBZMBMGByqGSM49\r\nAgEGCCqGSM49AwEHA0IABKTR0pLsVVpt/H4g2XcyGnYR4CKehPYxaTxALWy32T15\r\nQN2AGDqLgMknFCgGu1Z6Hvp5YQtlz6ZUYow90cP910CjUzBRMB0GA1UdDgQWBBRa\r\nFZjWtRBOs5BKsYxKZZZQhFcYsTAfBgNVHSMEGDAWgBRaFZjWtRBOs5BKsYxKZZZQ\r\nhFcYsTAPBgNVHRMBAf8EBTADAQH/MAoGCCqGSM49BAMCA0gAMEUCIQC8VVrIpLt0\r\nG1bGJQSqK8SoqGJqrjYyLhhqX+8/drKmqQIgETNqoXOhtRdIH8ec/vv9o4hIC5bg\r\nzPI4mEPRkPc4dw8=\r\n-----END CERTIFICATE-----";
    const KEY_PEM = "-----BEGIN PRIVATE KEY-----\r\nMIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQgnrQB7AqhdPqXamWJ\r\nv+LJM+oqmHIRWaB7Iylu9LrMLkChRANCAASk0dKS7FVabfx+INl3Mhp2EeAinoT2\r\nMWk8QC1st9k9eUDdgBg6i4DJJxQoBrtWeh76eWELZc+mVGKMPdHD/ddA\r\n-----END PRIVATE KEY-----";
    const target = createHttpsServer({ key: KEY_PEM, cert: CERT_PEM, ca: [CERT_PEM], requestCert: true, rejectUnauthorized: true }, (_q, r) => { r.end('mtls-ok'); });
    await new Promise<void>((r) => target.listen(0, '127.0.0.1', r));
    const desktop: unknown[] = [];
    const own = createServer((req, res) => {
      if (req.url === '/api/auth/certificates/material') {
        desktop.push(req.headers['sec-reqspace-desktop']);
        return res.end(JSON.stringify([{ hostname: '127.0.0.1', cert: CERT_PEM, key: KEY_PEM }]));
      }
      res.setHeader('content-type', 'text/html');
      res.end('<h1>app</h1>');
    });
    await new Promise<void>((r) => own.listen(0, '127.0.0.1', r));
    fs.writeFileSync(`${userData}/reqspace/config.json`, JSON.stringify({ mode: 'remote', url: `http://127.0.0.1:${(own.address() as AddressInfo).port}` }));
    const app = await launchDesktopApp(userData);
    try {
      const page = await app.firstWindow();
      await expect(page.getByRole('heading', { name: 'app' })).toBeVisible();
      const url = `https://127.0.0.1:${(target.address() as AddressInfo).port}/`;
      const out: any = await page.evaluate((u) => (window as any).electron.sendRequest({ method: 'GET', url: u, verifySsl: false }), url);
      expect(out.body).toBe('mtls-ok');
      expect(desktop).toEqual(['1']);
    } finally {
      await app.close();
      own.close();
      target.close();
    }
  });

  test('[SEC-H1] a file path written by the page is never read from disk', async () => {
    const bodies: string[] = [];
    const own = createServer((req, res) => {
      let data = '';
      req.on('data', (c) => { data += c; });
      req.on('end', () => {
        if (req.url === '/upload') bodies.push(data);
        res.setHeader('content-type', 'text/html');
        res.end('<h1>app</h1>');
      });
    });
    await new Promise<void>((r) => own.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${(own.address() as AddressInfo).port}`;
    const secret = `${userData}/h1.txt`;
    fs.writeFileSync(secret, 'only-on-disk');
    fs.writeFileSync(`${userData}/reqspace/config.json`, JSON.stringify({ mode: 'remote', url: base }));
    const app = await launchDesktopApp(userData);
    try {
      const page = await app.firstWindow();
      await expect(page.getByRole('heading', { name: 'app' })).toBeVisible();
      // The embedded server is not involved: the target is another loopback port than the app's own.
      const other = createServer((req, res) => { let d = ''; req.on('data', (c) => { d += c; }); req.on('end', () => { bodies.push(d); res.end('ok'); }); });
      await new Promise<void>((r) => other.listen(0, '127.0.0.1', r));
      const url = `http://127.0.0.1:${(other.address() as AddressInfo).port}/upload`;
      const send = (body: object) => page.evaluate(([u, b]) => Promise.resolve()
        .then(() => (window as any).electron.sendRequest({ method: 'POST', url: u, headers: {}, body: b }))
        .then((r: any) => r.error || 'sent', (e: Error) => e.message), [url, body] as const);
      const item = { type: 'file', key: 'f', filename: 'x', filePath: secret };
      expect(await send({ _isBinary: true, _isFormData: true, items: [item] })).toMatch(/Invalid request body/);
      expect(await send({ _isFormData: true, items: [item] })).toBe('sent');
      expect(await send({ _isBinary: true, filePath: secret })).toBe('sent');
      expect(bodies.join()).not.toContain('only-on-disk');
      other.close();
    } finally {
      await app.close();
      own.close();
    }
  });

  test('[SEC-IPC] a foreign page in the window gets no IPC, and the app cannot be redirected to a foreign site', async () => {
    const foreign = createServer((_req, res) => { res.setHeader('content-type', 'text/html'); res.end('<h1>foreign</h1>'); });
    await new Promise<void>((r) => foreign.listen(0, '127.0.0.1', r));
    const foreignUrl = `http://127.0.0.1:${(foreign.address() as AddressInfo).port}/`;
    const own = createServer((req, res) => {
      if (req.url === '/go') { res.writeHead(302, { location: foreignUrl }); return res.end(); }
      res.setHeader('content-type', 'text/html');
      res.end('<h1>app</h1>');
    });
    await new Promise<void>((r) => own.listen(0, '127.0.0.1', r));
    fs.writeFileSync(`${userData}/reqspace/config.json`, JSON.stringify({ mode: 'remote', url: `http://127.0.0.1:${(own.address() as AddressInfo).port}` }));
    const app = await launchDesktopApp(userData);
    try {
      const page = await app.firstWindow();
      await expect(page.getByRole('heading', { name: 'app' })).toBeVisible();
      const opened = await recordExternalOpens(app);
      const ask = () => page.evaluate(() => (window as any).reqspaceSetup.defaultDbDir().then(() => 'answered', (e: Error) => e.message));
      expect(await ask()).toBe('answered');
      // [SEC-L10] The app's page gets no permission it does not use.
      expect(await page.evaluate(() => Notification.requestPermission())).toBe('denied');

      await page.evaluate(() => { setTimeout(() => { window.location.href = '/go'; }, 0); });
      await expect.poll(opened).toEqual([foreignUrl]);
      await expect(page.getByRole('heading', { name: 'app' })).toBeVisible();

      // However the window got there (an identity provider, say), another origin is not the app.
      await page.goto(foreignUrl);
      expect(await ask()).toMatch(/untrusted sender/);
    } finally {
      await app.close();
      own.close();
      foreign.close();
    }
  });

  // ── Start screen and connection switching (guest mode phase 4) ─────────────────────────────────
  // A stand-in for a reqSpace server: answers /api/health and serves a page. `health` false = "answers, but is not reqSpace".
  async function stubServer(health = true) {
    const srv = createServer((req, res) => {
      if (req.url === '/api/health') { res.statusCode = health ? 200 : 404; res.setHeader('content-type', 'application/json'); return res.end(health ? '{"status":"ok"}' : '{}'); }
      res.setHeader('content-type', 'text/html');
      res.end('<h1>stub server</h1>');
    });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    return { srv, url: `http://127.0.0.1:${(srv.address() as AddressInfo).port}` };
  }
  async function closedPort() {
    const { srv, url } = await stubServer();
    await new Promise<void>((r) => srv.close(() => r()));
    return url;
  }
  // The hosted address is a constant in main.js; REQSPACE_HOSTED_URL points it at a stub for the test.
  function launchWithHosted(hostedUrl: string) {
    process.env.REQSPACE_HOSTED_URL = hostedUrl;
    try { return launchDesktopApp(userData); } finally { delete process.env.REQSPACE_HOSTED_URL; }
  }
  const configFile = () => `${userData}/reqspace/config.json`;
  const readConfig = () => JSON.parse(fs.readFileSync(configFile(), 'utf8'));
  const fileMenu = (app: Awaited<ReturnType<typeof launchDesktopApp>>) => app.evaluate(({ Menu }) =>
    Menu.getApplicationMenu()!.items[0].submenu!.items.map((i) => ({ label: i.label, checked: i.checked, enabled: i.enabled })));

  // The first screen with no saved connection is the hosted server's /login (REQSPACE_HOSTED_URL = the Vite client here, so it is
  // the real login page with the desktop bridge, and its blocks 2 and 3). Unreachable: setup.html, same layout, no sign-in block.
  test('[GUEST-4] with no saved choice the window opens the hosted login page, with the Offline and Self-hosted blocks, and saves nothing', async () => {
    fs.rmSync(configFile());
    const app = await launchWithHosted(CLIENT_ORIGIN);
    try {
      const page = await app.firstWindow();
      await expect(page.getByTestId('block-offline')).toBeVisible();
      expect(new URL(page.url()).pathname).toBe('/login');
      await expect(page.getByTestId('block-self')).toBeVisible();
      await expect(page.getByTestId('self-url')).toBeVisible();
      await page.getByTestId('login-work-offline').click();
      await expect(page.getByTestId('offline-confirm')).toBeVisible();
      await expect(page.getByTestId('offline-folder')).not.toBeEmpty();
      await expect(page.getByTestId('offline-change-folder')).toBeVisible();
      // The login page of the hosted server may use the desktop bridge before any connection is saved.
      expect(await page.evaluate(() => (window as any).reqspaceSetup.defaultDbDir().then(() => 'answered', (e: Error) => e.message))).toBe('answered');
      expect(fs.existsSync(configFile())).toBe(false);
    } finally { await app.close(); }
  });

  test('[GUEST-4] the hosted login page is loaded from the hosted address and nothing is saved until the user signs in', async () => {
    fs.rmSync(configFile());
    const hosted = await stubServer();
    const app = await launchWithHosted(hosted.url);
    try {
      const page = await app.firstWindow();
      await expect(page.getByRole('heading', { name: 'stub server' })).toBeVisible();
      expect(page.url()).toBe(`${hosted.url}/login`);
      expect(fs.existsSync(configFile())).toBe(false);
    } finally { await app.close(); hosted.srv.close(); }
  });

  test('[GUEST-4] when the hosted server cannot be reached the same layout shows the message and Try again, and no sign-in block', async () => {
    fs.rmSync(configFile());
    const down = await closedPort();
    const app = await launchWithHosted(down);
    try {
      const page = await app.firstWindow();
      await expect(page.getByTestId('hosted-error')).toHaveText("Can't reach reqSpace online. Check your internet connection and try again, or continue offline.");
      await expect(page.getByTestId('block-signin')).toHaveCount(0);
      await expect(page.getByTestId('block-offline')).toBeVisible();
      await expect(page.getByTestId('block-self')).toBeVisible();
      await page.getByTestId('hosted-retry').click();
      await expect(page.getByTestId('hosted-retry')).toBeEnabled();
      await expect(page.getByTestId('hosted-error')).toBeVisible();
      expect(fs.existsSync(configFile())).toBe(false);

      // The server comes up: Try again opens its login page.
      const port = Number(new URL(down).port);
      const srv = createServer((req, res) => {
        if (req.url === '/api/health') { res.setHeader('content-type', 'application/json'); return res.end('{"status":"ok"}'); }
        res.setHeader('content-type', 'text/html'); res.end('<h1>stub server</h1>');
      });
      await new Promise<void>((r) => srv.listen(port, '127.0.0.1', r));
      try {
        await page.getByTestId('hosted-retry').click();
        await expect(page.getByRole('heading', { name: 'stub server' })).toBeVisible();
      } finally { srv.close(); }
    } finally { await app.close(); }
  });

  test('[UX-C1] a saved server that cannot be reached is named, with Try again and other ways out', async () => {
    const down = await closedPort();
    fs.writeFileSync(configFile(), JSON.stringify({ mode: 'remote', url: down }));
    const app = await launchWithHosted(CLIENT_ORIGIN);
    try {
      const page = await app.firstWindow();
      const host = new URL(down).host;
      await expect(page.getByTestId('hosted-error')).toHaveText(`Can't reach ${host}. Check your internet connection and try again, or continue offline.`);
      await expect(page.getByTestId('down-online')).toBeVisible();
      await expect(page.getByTestId('block-offline')).toBeVisible();
      await page.getByTestId('hosted-retry').click();
      await expect(page.getByTestId('hosted-error')).toContainText(`Still can't reach ${host}.`);
      expect(readConfig()).toEqual({ mode: 'remote', url: down });
    } finally { await app.close(); }
  });

  test('[UX-C2] Settings > About names the connection, and Change… asks before restarting', async () => {
    const app = await launchDesktopApp(userData);
    try {
      const page = await app.firstWindow();
      await page.waitForLoadState('domcontentloaded');
      absolutize(page);
      await registerUser(page, 'conn');
      await page.getByTestId('settings-btn').click();
      await expect(page.getByTestId('connection-row')).toContainText('Self-hosted server');
      await page.getByTestId('connection-change').click();
      await expect(page.getByTestId('connection-dialog')).toContainText('reqSpace restarts and shows the start screen, where you choose again.');
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('connection-dialog')).toHaveCount(0);
      await expect(page.getByTestId('connection-row')).toBeVisible();
    } finally { await app.close(); }
  });

  test('[UX-C5] the could-not-start screen gives the cause, the raw text under Details and the ways out', async () => {
    const app = await launchDesktopApp(userData);
    try {
      const page = await app.firstWindow();
      await page.waitForLoadState('domcontentloaded');
      // An unpackaged app has no local server of its own to fail, so the page is opened the way main.js opens it.
      await app.evaluate(({ BrowserWindow }, file) => BrowserWindow.getAllWindows()[0].loadFile(file, { query: { fail: 'stopped', raw: 'The server stopped with code 1. <img src=x>' } }),
        MAIN_JS.replace(/main\.js$/, 'setup.html'));
      await expect(page.getByTestId('start-error')).toContainText('stopped before it was ready. Your saved work is not affected.');
      await expect(page.getByTestId('block-offline')).toBeHidden();
      await page.getByTestId('start-details-toggle').click();
      await expect(page.getByTestId('start-details')).toHaveText('The server stopped with code 1. <img src=x>');
      for (const id of ['start-retry', 'start-online', 'start-copy', 'start-report']) await expect(page.getByTestId(id)).toBeVisible();
      // UX-F-g: this file page may write to the clipboard.
      await page.getByTestId('start-copy').click();
      await expect(page.getByTestId('start-copy')).toHaveText('Copied');
      expect(await app.evaluate(({ clipboard }) => clipboard.readText())).toBe('The server stopped with code 1. <img src=x>');
      // UX-F-h: each button stays on one line.
      for (const id of ['start-online', 'start-copy']) expect((await page.getByTestId(id).boundingBox())!.height, id).toBeLessThanOrEqual(42);
    } finally { await app.close(); }
  });

  test('[GUEST-4] Continue offline (on the hosted login page) saves the local, offline config', async () => {
    fs.rmSync(configFile());
    const app = await launchWithHosted(CLIENT_ORIGIN);
    try {
      const page = await app.firstWindow();
      await page.getByTestId('login-work-offline').click();
      await page.getByTestId('offline-start').click();
      await expect.poll(() => fs.existsSync(configFile())).toBe(true);
      expect(readConfig()).toMatchObject({ mode: 'local', offline: true });
      expect(readConfig().url).toBeUndefined();
    } finally { await app.close(); }
  });

  test('[GUEST-4] Continue offline on the unreachable-hosted page saves the local, offline config', async () => {
    fs.rmSync(configFile());
    const app = await launchWithHosted(await closedPort());
    try {
      const page = await app.firstWindow();
      await page.getByTestId('login-work-offline').click();
      await expect(page.getByTestId('offline-confirm')).toBeVisible();
      await page.getByTestId('offline-start').click();
      await expect.poll(() => fs.existsSync(configFile())).toBe(true);
      expect(readConfig()).toMatchObject({ mode: 'local', offline: true });
      expect(readConfig().url).toBeUndefined();
    } finally { await app.close(); }
  });

  // The same checks and strings on both pages (the real login page and the local fallback): `hostedUrl` picks which one opens.
  for (const [label, hostedUrl] of [['the hosted login page', () => Promise.resolve(CLIENT_ORIGIN)], ['the unreachable-hosted page', closedPort]] as const) {
    test(`[GUEST-4] Self-hosted on ${label}: each wrong address gets its own message, and a good one connects`, async () => {
      fs.rmSync(configFile());
      const notReqspace = await stubServer(false);
      const good = await stubServer();
      const down = await closedPort();
      const app = await launchWithHosted(await hostedUrl());
      try {
        const page = await app.firstWindow();
        const error = page.getByTestId('self-error');
        const tryAddress = async (address: string) => { await page.getByTestId('self-url').fill(address); await page.getByTestId('self-connect').click(); };

        await tryAddress('');
        await expect(error).toHaveText("Enter your server's address.");
        await tryAddress('my server');
        await expect(error).toHaveText("That isn't a web address. Enter it like https://reqspace.example.com");
        await tryAddress(down);
        await expect(error).toContainText(`Can't reach ${new URL(down).host}.`);
        await tryAddress(notReqspace.url);
        await expect(error).toHaveText("This address answers, but it isn't a reqSpace server. Check the address.");
        // No scheme typed: https:// is added, and the plain-http stub cannot answer a TLS handshake.
        await tryAddress(new URL(good.url).host);
        await expect(error).toContainText(`Can't reach ${new URL(good.url).host}.`);
        expect(fs.existsSync(configFile())).toBe(false);

        // [SEC-L10] A web page asking to move the app to another server: a native question first (setup.html is our own file).
        await app.evaluate(({ dialog }) => {
          (globalThis as any).__asked = [];
          (dialog as any).showMessageBoxSync = (_w: unknown, o: { message: string }) => { (globalThis as any).__asked.push(o.message); return 1; };
        });
        await tryAddress(good.url + '/');
        await expect(page.getByRole('heading', { name: 'stub server' })).toBeVisible();
        expect(readConfig()).toMatchObject({ mode: 'remote', url: good.url });
        expect(await app.evaluate(() => (globalThis as any).__asked)).toEqual(label === 'the hosted login page' ? [`Connect reqSpace to ${new URL(good.url).host}?`] : []);
      } finally { await app.close(); notReqspace.srv.close(); good.srv.close(); }
    });
  }

  test('[GUEST-4] a switch to Self-hosted from the File menu opens the start page with the connected server, Change and Disconnect', async () => {
    const other = await stubServer();
    // What restartAtStartScreen('self') leaves behind after "Self-hosted server…" while connected to `other`.
    fs.writeFileSync(configFile(), JSON.stringify({ pick: 'self', selfUrl: other.url }));
    const app = await launchWithHosted(CLIENT_ORIGIN);
    try {
      const page = await app.firstWindow();
      await expect(page.getByTestId('self-connected')).toContainText(new URL(other.url).host);
      // UX-C3: nothing is down, so the way back online is the first block.
      await expect(page.getByTestId('use-online')).toHaveText('Use reqSpace online');
      await page.getByTestId('self-change').click();
      await expect(page.getByTestId('self-url')).toHaveValue(other.url);
      expect(readConfig()).toEqual({ pick: 'self', selfUrl: other.url });
    } finally { await app.close(); other.srv.close(); }
  });

  test('[GUEST-4] a config.json from an older version opens its mode with no start screen', async () => {
    const stub = await stubServer();
    // Written by the setup screen of the older versions: mode "server".
    fs.writeFileSync(configFile(), JSON.stringify({ mode: 'server', url: stub.url }));
    let app = await launchDesktopApp(userData);
    try {
      const page = await app.firstWindow();
      await expect(page.getByRole('heading', { name: 'stub server' })).toBeVisible();
      await expect(page.getByTestId('self-url')).toHaveCount(0);
      // The app's own origin is trusted (IPC answers), i.e. the old mode name is read as a server connection.
      expect(await page.evaluate(() => (window as any).electron.desktopInfo())).toMatchObject({ remote: true });
    } finally { await app.close(); stub.srv.close(); }
    expect(readConfig()).toEqual({ mode: 'server', url: stub.url });

    const local = { mode: 'local', offline: true, dbDir: `${userData}/db` };
    fs.writeFileSync(configFile(), JSON.stringify(local));
    app = await launchDesktopApp(userData);
    try {
      const page = await app.firstWindow();
      await page.waitForLoadState('domcontentloaded');
      await expect(page.getByTestId('self-url')).toHaveCount(0);
      expect(page.url()).not.toContain('setup.html');
    } finally { await app.close(); }
    expect(readConfig()).toEqual(local);
  });

  test('[GUEST-4] the File menu lists the three connections with the current one checked', async () => {
    const hosted = await stubServer();
    const other = await stubServer();
    const checked = (items: { label: string; checked: boolean }[]) => items.filter((i) => i.checked).map((i) => i.label);
    const cases: [object, string, boolean][] = [
      [{ mode: 'remote', url: hosted.url }, 'reqSpace online…', false],
      [{ mode: 'remote', url: other.url }, 'Self-hosted server…', false],
      [{ mode: 'local', offline: true }, 'Offline…', true],
    ];
    try {
      for (const [config, current, dbEnabled] of cases) {
        fs.writeFileSync(configFile(), JSON.stringify(config));
        const app = await launchWithHosted(hosted.url);
        try {
          await (await app.firstWindow()).waitForLoadState('domcontentloaded');
          const items = await fileMenu(app);
          expect(items.slice(0, 4).map((i) => i.label)).toEqual(['Connection', 'reqSpace online…', 'Offline…', 'Self-hosted server…']);
          expect(checked(items)).toEqual([current]);
          expect(items.find((i) => i.label === 'Database location…')!.enabled).toBe(dbEnabled);
        } finally { await app.close(); }
      }
    } finally { hosted.srv.close(); other.srv.close(); }
  });
});
