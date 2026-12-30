import { test, expect, API_URL, fetchFpErrorsSince, registerApi } from '../fixtures';
import net, { type AddressInfo } from 'net';
import { apiAsAdmin, acceptInvites, registerUser } from '../helpers';
import fs from 'fs';
import path from 'path';
import { newCtx } from '../workspaces-rbac-share/invite-helpers';
import { request as pwRequest, type APIRequestContext } from '@playwright/test';

test.describe('CORS loopback origin', () => {
  // QA-24 / QA-23: the dev client opened via 127.0.0.1 (same port as the Vite client) got
  // "Cross-origin request blocked"; the built-in dev origin list only knew localhost:5173.
  test('the dev client port is allowed on both localhost and 127.0.0.1 without extra settings', async ({ request }) => {
    const port = process.env.CLIENT_PORT || '5173';
    for (const origin of [`http://127.0.0.1:${port}`, `http://localhost:${port}`]) {
      const res = await request.get(`${API_URL}/api/auth/config`, { headers: { Origin: origin } });
      expect(res.headers()['access-control-allow-origin'], origin).toBe(origin);
    }
  });

  test('any localhost or 127.0.0.1 port passes the state-changing origin check, a foreign origin does not', async ({ request }) => {
    // A wrong-credentials login reaches the route (401) only if the Origin check let it through; a blocked one answers 403.
    const login = (origin: string) => request.post(`${API_URL}/api/auth/login`, { headers: { Origin: origin }, data: { email: 'nobody', password: 'wrong-password' } });
    for (const origin of ['http://localhost:61234', 'http://127.0.0.1:61234']) {
      expect((await login(origin)).status(), origin).not.toBe(403);
    }
    expect((await login('http://evil.example')).status()).toBe(403);
    expect((await login('https://localhost:61234')).status(), 'only plain http loopback').toBe(403);
  });

  test('an unrelated origin is still refused', async ({ request }) => {
    const res = await request.get(`${API_URL}/api/auth/config`, { headers: { Origin: 'http://evil.example' } });
    expect(res.headers()['access-control-allow-origin']).toBeUndefined();
  });
});

test.describe('API performance', () => {
  const uuidv4 = () => require('crypto').randomUUID();

  test.describe('Performance Tests', () => {
    const perfLimit = parseInt(process.env.PERF_TIMEOUT || '100', 10);

    test(`API endpoints should respond in under ${perfLimit}ms`, async ({ request }) => {
      // 1. Create a user to get auth token (using API bypass to measure raw speed)
      const email = `perf${uuidv4()}@example.com`;
      const pass = 'password123';
      
      const regStart = Date.now();
      const regRes = await registerApi(request, { name: 'Perf User', email, password: pass });
      const regTime = Date.now() - regStart;
      
      // Registration involves bcrypt hashing, which is intentionally slow (cost factor).
      // We log it, but don't strictly assert <100ms because bcrypt *should* take longer.
      console.log(`Registration took ${regTime}ms`);

      const loginRes = await request.post('/api/auth/login', {
        data: { email, password: pass }
      });
      const { token } = await loginRes.json();

      // 2. Measure a fast data fetch (e.g. Workspaces)
      const wsStart = Date.now();
      const wsRes = await request.get('/api/workspaces');
      const wsTime = Date.now() - wsStart;
      console.log(`Fetch Workspaces took ${wsTime}ms`);
      
      // Assert that the raw database/API read is under the performance limit!
      expect(wsTime).toBeLessThan(perfLimit);
    });
  });
});

test.describe('Redis settings', () => {
  // Minimal RESP responder: answers every command (AUTH, INFO, PING...) with +OK.
  async function fakeRedis() {
    const srv = net.createServer((sock) => {
      sock.on('data', (d) => {
        const cmds = d.toString().split('\r\n').filter((l) => l.startsWith('*')).length;
        sock.write('+OK\r\n'.repeat(cmds));
      });
      sock.on('error', () => {});
    });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    return { srv, port: (srv.address() as AddressInfo).port };
  }

  const settings = (port: number, extra = {}) => ({ host: '127.0.0.1', port, username: '', password: 'secret-pw', tls: false, db: 0, ...extra });

  test.describe('Redis socket adapter settings', () => {
    test('test-connection and save accept a reachable Redis, reject an unreachable one, and mask the password', async () => {
      const admin = await apiAsAdmin();
      const { srv, port } = await fakeRedis();
      const dead = net.createServer();
      await new Promise<void>((r) => dead.listen(0, '127.0.0.1', r));
      const deadPort = (dead.address() as AddressInfo).port;
      await new Promise<void>((r) => dead.close(() => r()));
      try {
        expect((await admin.post('/api/admin/test-redis', { data: settings(port) })).status()).toBe(200);
        const bad = await admin.post('/api/admin/test-redis', { data: settings(deadPort) });
        expect(bad.status()).toBe(400);
        expect((await bad.json()).message).toMatch(/Redis connection failed/);

        // An unreachable Redis is not saved.
        const rejected = await admin.put('/api/admin/config', { data: { server: { redis: { enabled: true, ...settings(deadPort) } } } });
        expect(rejected.status()).toBe(400);
        expect((await (await admin.get('/api/admin/config')).json()).server.redis.enabled).toBe(false);

        // A reachable one is saved; the password never comes back, and echoing the mask keeps it.
        expect((await admin.put('/api/admin/config', { data: { server: { redis: { enabled: true, ...settings(port) } } } })).ok()).toBeTruthy();
        const saved = (await (await admin.get('/api/admin/config')).json()).server.redis;
        expect(saved).toMatchObject({ enabled: true, host: '127.0.0.1', port });
        expect(saved.password).not.toBe('secret-pw');
        expect((await admin.post('/api/admin/test-redis', { data: settings(port, { password: saved.password }) })).status()).toBe(200);
      } finally {
        await admin.put('/api/admin/config', { data: { server: { redis: { enabled: false } } } });
        await new Promise<void>((r) => srv.close(() => r()));
      }
    });
  });
});

test.describe('App shell', () => {
  test.describe('database outage', () => {
  test('a database outage shows the database-error screen instead of a broken app', async ({ page, fpErrorsApi }) => {
    const since = new Date();
    await page.route('**/api/health', (route) => route.fulfill({
      status: 503,
      contentType: 'application/json',
      body: JSON.stringify({ status: 'error', dbType: 'sqlite', dbError: 'SQLITE_CANTOPEN: unable to open database file' }),
    }));
    await page.goto('/');
    // UX-B8: plain words first; what the server said is under Details.
    await expect(page.getByRole('heading', { name: "reqSpace can't reach its database" })).toBeVisible();
    await expect(page.getByTestId('db-error-text')).toHaveCount(0);
    await page.getByTestId('details-toggle').click();
    await expect(page.getByTestId('db-error-text')).toHaveText('SQLITE_CANTOPEN: unable to open database file');
    await page.getByTestId('db-retry').click();
    await expect(page.getByTestId('db-still')).toHaveText('Still not working. Checked just now.');

    // The failed health poll is noise (a restart in progress), so nothing reaches fperrors (ERR-NOISE).
    expect((await fetchFpErrorsSince(fpErrorsApi, since)).filter(g => g.route === '/api/health')).toEqual([]);
  });

  test('[DB-SCREEN] the database-error screen leaves by itself when the server is back, keeping the open tab', async ({ page }) => {
    await registerUser(page, 'dbback');
    await page.getByTestId('new-tab-btn').click();
    await page.getByTestId('request-url-input').fill('http://unsaved.example/keep-me');
    await page.route('**/api/health', (route) => route.fulfill({
      status: 503,
      contentType: 'application/json',
      body: JSON.stringify({ status: 'error', dbType: 'sqlite', dbError: 'down' }),
    }));
    await page.reload();
    await expect(page.getByTestId('db-error')).toBeVisible();
    await page.unroute('**/api/health');
    // No click: the screen checks again on its own.
    await expect(page.getByTestId('request-url-input')).toHaveValue('http://unsaved.example/keep-me', { timeout: 20_000 });
    await expect(page.getByTestId('db-error')).toHaveCount(0);
  });
  });
});

test.describe("server-health", () => {
test.describe('Server health gate', () => {
  const ROOT = path.join(__dirname, '..', '..', '..');
  const src = (p: string) => fs.readFileSync(path.join(ROOT, p), 'utf8');

  test('[R1.1] a DB connection failure shows a database-error gate while /api/health keeps answering', async () => {
    expect(src('server/src/index.ts')).toMatch(/dbGate|503/);
    expect(src('client/src/App.tsx')).toContain('DbErrorScreen');
    const health = await (await (await newCtx()).get('/api/health')).json();
    expect(health.status).toBe('ok');
  });
});
});

test.describe("api-server", () => {
test('a NUL in an id or name is still refused', async () => {
  const admin = await apiAsAdmin();
  const res = await admin.post('/api/workspaces', { data: { name: 'bad\u0000name' } });
  expect(res.status()).toBe(400);
});

test.describe('server API behaviour', () => {
  // these tests provoke 4xx/handled failures on purpose; the app records them in fperrors
  test.use({ allowFpErrors: [/server-auth|status code 40[013]/] });

  /**
   * One Playwright test per HTTP/API-level failure listed in MANUAL_TEST_PLAN_FAILED.md.
   * Each test asserts the CORRECT behaviour and carries the plan id in its title
   * ("[A1.6] …") so it can be grepped:  npx playwright test -g "\[A1.6\]".
   * A test whose bug is still present is marked `test.fail()` — it flips red as soon
   * as the bug is fixed, which is the signal to delete that line.
   */

  let seq = 0;
  const uniq = (p: string) => `${p}_${Date.now()}_${seq++}_${Math.floor(Math.random() * 1e5)}`;
  const ip = () => `10.${200 + (seq % 50)}.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250) + 1}`;

  async function anon(): Promise<APIRequestContext> {
    return pwRequest.newContext({ baseURL: API_URL, extraHTTPHeaders: { 'X-Forwarded-For': ip() } });
  }

  async function newUser(prefix: string) {
    const email = `${uniq(prefix)}@example.com`;
    const ctx = await anon();
    const res = await registerApi(ctx, { name: 'QA User', email, password: 'password123' });
    expect(res.status(), 'register').toBe(201);
    const body = await res.json();
    return { ctx, email, id: (body.user?.id ?? body.user?._id) as string };
  }

  async function newWorkspace(ctx: APIRequestContext, name = uniq('ws')) {
    const res = await ctx.post('/api/workspaces', { data: { name } });
    expect(res.ok(), 'create workspace').toBeTruthy();
    const ws = await res.json();
    return (ws.id ?? ws._id) as string;
  }

  test.describe('B — workspaces & members (API)', () => {
    test('[B8.1] a viewer gets a real 403 on every editor-only write', async () => {
      const owner = await newUser('b81o');
      const viewer = await newUser('b81v');
      const wsId = await newWorkspace(owner.ctx);
      await owner.ctx.post(`/api/workspaces/${wsId}/members`, { data: { email: viewer.email, role: 'viewer' } });
      await acceptInvites(viewer.ctx);
      const col = await (await owner.ctx.post(`/api/workspaces/${wsId}/collections`, { data: { name: 'C' } })).json();
      const colId = col.id ?? col._id;
      expect((await viewer.ctx.post(`/api/workspaces/${wsId}/collections`, { data: { name: 'X' } })).status()).toBe(403);
      expect((await viewer.ctx.post(`/api/collections/${colId}/folders`, { data: { name: 'X' } })).status()).toBe(403);
      expect((await viewer.ctx.post(`/api/collections/${colId}/requests`, { data: { name: 'X', method: 'GET', url: 'http://x' } })).status()).toBe(403);
      expect((await viewer.ctx.delete(`/api/collections/${colId}`)).status()).toBe(403);
      expect((await viewer.ctx.put(`/api/workspaces/${wsId}`, { data: { name: 'nope' } })).status()).toBe(403);
      expect((await viewer.ctx.post(`/api/workspaces/${wsId}/members`, { data: { email: owner.email, role: 'editor' } })).status()).toBe(403);
    });
  });

  test.describe('R — server (API)', () => {
    test('[R2.2] an unknown /api/* path answers JSON 404, not the SPA shell', async () => {
      const { ctx } = await newUser('r22');
      const res = await ctx.get('/api/zzz');
      expect(res.status()).toBe(404);
      expect(res.headers()['content-type']).toMatch(/json/);
    });

    test('[R5.3] a cross-origin POST with a valid cookie is refused', async () => {
      const { ctx } = await newUser('r53');
      const res = await ctx.post('/api/workspaces', { data: { name: uniq('csrf') }, headers: { Origin: 'https://evil.example' } });
      expect(res.status()).toBe(403);
    });

    test('[R-CONC] 20 parallel workspace creations all succeed', async () => {
      const { ctx } = await newUser('rconc');
      const results = await Promise.all(Array.from({ length: 20 }, (_, i) => ctx.post('/api/workspaces', { data: { name: uniq(`conc${i}`) } })));
      expect(results.map((r) => r.status()).filter((s) => s !== 201)).toEqual([]);
    });
  });

});
});
