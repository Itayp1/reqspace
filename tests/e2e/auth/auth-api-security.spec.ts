import { test, expect, API_URL, registerApi } from '../fixtures';
import { request as pwRequest, type APIRequestContext } from '@playwright/test';
import { apiAsAdmin, apiAs, loginUi } from '../helpers';
import { execFileSync } from 'child_process';
import fs from 'fs';
import path from 'path';

// these tests provoke 4xx/handled failures on purpose; the app records them in fperrors
test.use({ allowFpErrors: [/server-auth|status code 40[013]/] });

test.describe('Auth API & Security Edge Cases', () => {
  test('API requests for config should 403/401 for unauthorized users', async ({ request }) => {
    // Attempt to fetch admin config without authentication
    const response = await request.get('/api/admin/config');
    expect(response.status()).toBe(401);
  });

  test('identity headers (x-user-id / x-user-email) do not authenticate', async ({ request }) => {
    const response = await request.get('/api/auth/me', {
      headers: {
        'x-user-id': 'mocked-sso-id',
        'x-user-email': 'sso@example.com'
      }
    });
    expect(response.status()).toBe(401);
  });

  test('[SEC-ENUM1] a wrong password never reveals that an account is suspended', async () => {
    const { makeUser } = await import('../workspaces-rbac-share/invite-helpers');
    const u = await makeUser('enum');
    const admin = await apiAsAdmin();
    expect((await admin.post(`/api/admin/users/${u.id}/suspend`, { data: { suspended: true } })).ok()).toBeTruthy();
    const ctx = await pwRequest.newContext({ baseURL: API_URL, extraHTTPHeaders: { 'X-Forwarded-For': '10.99.3.4' } });
    expect((await ctx.post('/api/auth/login', { data: { email: u.email, password: 'wrong-password' } })).status()).toBe(401);
    expect((await ctx.post('/api/auth/login', { data: { email: u.email, password: 'password123' } })).status()).toBe(403);
  });

  test('the legacy X-Auth-User header no longer authenticates, and header mode is not a setting', async () => {
    const ctx = await pwRequest.newContext({
      baseURL: API_URL,
      extraHTTPHeaders: { 'X-Auth-User': 'header-user@example.com', 'X-Forwarded-For': '10.77.1.1' },
    });
    expect((await ctx.get('/api/auth/me')).status()).toBe(401);

    const admin = await apiAsAdmin();
    const res = await admin.put('/api/admin/config', { data: { auth: { mode: 'header', headerName: 'X-Auth-User' } } });
    expect(res.ok()).toBeTruthy();
    const cfg = await (await admin.get('/api/admin/config')).json();
    expect(cfg.auth.mode).toBeUndefined();
    expect((await ctx.get('/api/auth/me')).status()).toBe(401);
  });
});

test.describe('Auth account flows and login rate limit (API)', () => {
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

  test.describe('A — auth & accounts (API)', () => {
    test('[A1.6] login trims whitespace around the email', async () => {
      const { email } = await newUser('a16');
      const ctx = await anon();
      const res = await ctx.post('/api/auth/login', { data: { email: `  ${email}  `, password: 'password123' } });
      expect(res.status()).toBe(200);
    });

    test('[A1.7] login rejects malformed emails with 400, not 401', async () => {
      const ctx = await anon();
      for (const bad of ['a@', '@b.com', 'a@b']) {
        const res = await ctx.post('/api/auth/login', { data: { email: bad, password: 'whatever12' } });
        expect(res.status(), bad).toBe(400);
      }
    });

    test('[A2.5] creating a user validates email, empty name and HTML name', async () => {
      const admin = await apiAsAdmin();
      const base = { password: 'password123' };
      const cases: Array<[string, Record<string, unknown>]> = [
        ['bad email', { name: 'X', email: 'abc' }],
        ['empty name', { name: '', email: `${uniq('a25')}@example.com` }],
        ['HTML name', { name: '<img src=x onerror=alert(1)>', email: `${uniq('a25')}@example.com` }],
      ];
      for (const [label, data] of cases) {
        const res = await admin.post('/api/admin/users', { data: { ...base, ...data } });
        expect(res.status(), label).toBe(400);
      }
    });

    test('[A2.8] there is no password sign-up route', async () => {
      const ctx = await anon();
      const res = await ctx.post('/api/auth/register', { data: { name: 'N', email: `${uniq('a28')}@example.com`, password: 'password123' } });
      expect([401, 404], 'no direct password sign-up').toContain(res.status());
    });

    test('[A4.2] logout revokes the token on the server', async () => {
      const { ctx } = await newUser('a42');
      const cookies = await ctx.storageState();
      const token = cookies.cookies.find((c) => /token|jwt|auth/i.test(c.name))!;
      expect(token).toBeTruthy();
      await ctx.post('/api/auth/logout');
      const replay = await pwRequest.newContext({
        baseURL: API_URL,
        extraHTTPHeaders: { 'X-Forwarded-For': ip(), Cookie: `${token.name}=${token.value}` },
      });
      expect((await replay.get('/api/auth/me')).status()).toBe(401);
    });

    test('[A5.2] password change to the same password is refused', async () => {
      const { ctx } = await newUser('a52');
      const res = await ctx.post('/api/auth/change-password', { data: { currentPassword: 'password123', newPassword: 'password123' } });
      expect(res.status()).toBe(400);
    });

    test('[A5.8] password change revokes other active sessions of the same user', async () => {
      const { ctx, email } = await newUser('a58');
      const second = await apiAs(email);
      expect((await second.get('/api/auth/me')).status()).toBe(200);
      const res = await ctx.post('/api/auth/change-password', { data: { currentPassword: 'password123', newPassword: 'password456' } });
      expect(res.status()).toBe(200);
      expect((await second.get('/api/auth/me')).status()).toBe(401);
      expect((await ctx.get('/api/auth/me')).status(), 'the session that changed it survives').toBe(200);
    });

    test('[A8.3] identity headers are ignored (header auth was removed)', async () => {
      const ctx = await pwRequest.newContext({ baseURL: API_URL, extraHTTPHeaders: { 'X-Forwarded-For': ip(), 'X-Auth-User': 'admin', 'X-Remote-User': 'admin' } });
      expect((await ctx.get('/api/auth/me')).status()).toBe(401);
    });
  });

  test.describe('R — server (API)', () => {
    test('[R5.5] a spoofed X-Forwarded-For does not bypass the login rate limit @ratelimit', async () => {
      test.skip(process.env.DISABLE_RATE_LIMIT === 'true', 'needs the limiters on: DISABLE_RATE_LIMIT=false npx playwright test -g @ratelimit');
      const victim = `${uniq('r55')}@example.com`;
      const ctx = await pwRequest.newContext({ baseURL: API_URL });
      let blocked = false;
      for (let i = 0; i < 25 && !blocked; i++) {
        const res = await ctx.post('/api/auth/login', {
          data: { email: victim, password: 'wrong-password' },
          headers: { 'X-Forwarded-For': `198.51.100.${i + 1}` },
        });
        if (res.status() === 429) blocked = true;
      }
      expect(blocked, 'rotating XFF must not reset the limit').toBe(true);
    });

    test('[SEC16] a stranger\'s failed logins do not lock out a device that logged in before', async () => {
      const { ctx: owner, email } = await newUser('s16');
      const password = 'password123';

      // The owner logs in from their own device: it gets the rs_device cookie.
      const ownerLogin = await owner.post('/api/auth/login', { data: { email, password } });
      expect(ownerLogin.status()).toBe(200);

      // A stranger (no cookies) guesses 20 wrong passwords for that email.
      const stranger = await anon();
      for (let i = 0; i < 20; i++) {
        const res = await stranger.post('/api/auth/login', { data: { email, password: `wrong-${i}` } });
        expect(res.status(), `wrong password #${i + 1}`).toBe(401);
      }
      expect((await stranger.post('/api/auth/login', { data: { email, password } })).status(),
        'the stranger is locked out').toBe(429);

      // The owner's known device is not locked out by the stranger's failures.
      expect((await owner.post('/api/auth/login', { data: { email, password } })).status(),
        'the known device still logs in').toBe(200);

      // A forged rs_device value does not earn the exemption.
      const forged = await pwRequest.newContext({
        baseURL: API_URL,
        extraHTTPHeaders: { 'X-Forwarded-For': ip(), Cookie: 'rs_device=forged-value' },
      });
      expect((await forged.post('/api/auth/login', { data: { email, password } })).status(),
        'a forged device cookie stays limited').toBe(429);
    });
  });

});

// Email-first sign-up: the user proves the mailbox, then picks a name and password on the page the mail links to.
test.describe('Email-verified registration (SMTP configured)', () => {
  const mails: string[] = [];
  let sink: import('net').Server;
  let sinkPort = 0;

  /** A one-purpose SMTP server: accepts every message and keeps its decoded text. */
  test.beforeAll(async () => {
    const net = await import('net');
    sink = net.createServer((sock) => {
      let data = '';
      let inData = false;
      sock.write('220 sink ESMTP\r\n');
      sock.on('data', (chunk) => {
        const text = chunk.toString();
        if (inData) {
          data += text;
          if (data.endsWith('\r\n.\r\n')) {
            inData = false;
            mails.push(data.replace(/=\r?\n/g, '').replace(/=([0-9A-F]{2})/g, (_m, h) => String.fromCharCode(parseInt(h, 16))));
            data = '';
            sock.write('250 queued\r\n');
          }
          return;
        }
        for (const line of text.split('\r\n').filter(Boolean)) {
          const cmd = line.slice(0, 4).toUpperCase();
          if (cmd === 'EHLO' || cmd === 'HELO') sock.write('250 sink\r\n');
          else if (cmd === 'DATA') { inData = true; sock.write('354 go\r\n'); }
          else if (cmd === 'QUIT') { sock.write('221 bye\r\n'); sock.end(); }
          else sock.write('250 ok\r\n');
        }
      });
    });
    await new Promise<void>((r) => sink.listen(0, '127.0.0.1', () => r()));
    sinkPort = (sink.address() as import('net').AddressInfo).port;
    const admin = await apiAsAdmin();
    const res = await admin.put('/api/admin/config', { data: { auth: { smtp: { enabled: true, host: '127.0.0.1', port: sinkPort, user: '', pass: '', fromAddress: 'noreply@reqspace.test' } } } });
    expect(res.ok(), 'enable smtp').toBeTruthy();
  });

  test.afterAll(async () => {
    const admin = await apiAsAdmin();
    await admin.put('/api/admin/config', { data: { auth: { smtp: { enabled: false } } } });
    sink.close();
  });

  const anon = () => pwRequest.newContext({ baseURL: API_URL, extraHTTPHeaders: { 'X-Forwarded-For': `10.88.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250) + 1}` } });
  const tokenFrom = (mail: string) => mail.match(/\/register\/complete\?token=([\w.-]+)/)?.[1] ?? '';

  test('[SEC-H1] the sign-up link uses PUBLIC_URL, never the request Host header', async () => {
    const http = await import('http');
    const email = `hosthdr_${Date.now()}@example.com`;
    const before = mails.length;
    const port = new URL(API_URL).port;
    const status = await new Promise<number>((resolve, reject) => {
      const body = JSON.stringify({ email });
      const r = http.request({ host: '127.0.0.1', port, path: '/api/auth/register/request', method: 'POST',
        headers: { Host: `evil.example:${port}`, 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body), 'X-Forwarded-For': '10.77.1.1' } },
        (res) => { res.resume(); resolve(res.statusCode || 0); });
      r.on('error', reject); r.end(body);
    });
    expect(status).toBe(202);
    await expect.poll(() => mails.length).toBe(before + 1);
    expect(mails[before]).not.toContain('evil.example');
    expect(mails[before]).toContain(`${API_URL}/register/complete?token=`);
  });

  test('sign-up needs the emailed link: direct register is closed, the link sets name and password, and it works once', async () => {
    const ctx = await anon();
    const email = `emailreg_${Date.now()}@example.com`;
    expect((await (await ctx.get('/api/auth/config')).json()).emailRegistration).toBe(true);
    expect([401, 404], 'no direct password sign-up').toContain((await ctx.post('/api/auth/register', { data: { name: 'N', email, password: 'password123' } })).status());

    const before = mails.length;
    expect((await ctx.post('/api/auth/register/request', { data: { email } })).status()).toBe(202);
    await expect.poll(() => mails.length).toBe(before + 1);
    const token = tokenFrom(mails[before]);
    expect(token).not.toBe('');
    expect(mails[before]).toContain(email);

    expect((await ctx.get(`/api/auth/register/verify?token=${token}`)).status()).toBe(200);
    expect((await ctx.post('/api/auth/register/complete', { data: { token: 'garbage', name: 'N', password: 'password123' } })).status()).toBe(400);
    const done = await ctx.post('/api/auth/register/complete', { data: { token, name: 'Mail User', password: 'password123' } });
    expect(done.status()).toBe(201);
    expect((await ctx.get('/api/auth/me')).status()).toBe(200);

    const login = await (await anon()).post('/api/auth/login', { data: { email, password: 'password123' } });
    expect(login.status()).toBe(200);
    expect((await ctx.post('/api/auth/register/complete', { data: { token, name: 'Again', password: 'password123' } })).status(), 'link is single use').toBe(409);

    // two people opening the same fresh link at once: one account, the other gets 409, never a 500
    const raced = `emailrace_${Date.now()}@example.com`;
    const m0 = mails.length;
    expect((await ctx.post('/api/auth/register/request', { data: { email: raced } })).status()).toBe(202);
    await expect.poll(() => mails.length).toBe(m0 + 1);
    const raceToken = tokenFrom(mails[m0]);
    const [a, b] = await Promise.all([anon(), anon()]);
    const codes = (await Promise.all([a, b].map((c) => c.post('/api/auth/register/complete', { data: { token: raceToken, name: 'Racer', password: 'password123' } })))).map((r) => r.status()).sort();
    expect(codes).toEqual([201, 409]);

    // asking again for a registered address answers the same, and sends no sign-up link
    const sent = mails.length;
    expect((await ctx.post('/api/auth/register/request', { data: { email } })).status()).toBe(202);
    await new Promise((r) => setTimeout(r, 500));
    expect(mails.slice(sent).some((m) => tokenFrom(m))).toBe(false);
  });
});

test.describe('Access tokens (agents)', () => {
  test.use({ allowFpErrors: [/server-auth|status code 40[0139]/] });

  async function bearer(token: string) {
    return pwRequest.newContext({ baseURL: API_URL, extraHTTPHeaders: { Authorization: `Bearer ${token}`, 'X-Forwarded-For': `10.251.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250) + 1}` } });
  }
  async function mint(ctx: APIRequestContext, name = 'agent', expiresInDays = 7) {
    const res = await ctx.post('/api/auth/access-tokens', { data: { name, expiresInDays, currentPassword: 'password123' } });
    expect(res.status()).toBe(201);
    return (await res.json()) as { id: string; token: string; name: string; expiresAt: string };
  }

  test('a valid token reaches /api/auth/me; the list never shows the value; revoke works', async () => {
    const { makeUser } = await import('../workspaces-rbac-share/invite-helpers');
    const u = await makeUser('tok');
    const t = await mint(u.ctx, 'my agent');
    const agent = await bearer(t.token);
    const me = await agent.get('/api/auth/me');
    expect(me.status()).toBe(200);
    expect((await me.json()).user?.email ?? (await me.json()).email).toBe(u.email);

    const list = await (await u.ctx.get('/api/auth/access-tokens')).json();
    expect(list.tokens).toHaveLength(1);
    expect(JSON.stringify(list)).not.toContain(t.token);
    expect(list.tokens[0]).toMatchObject({ id: t.id, name: 'my agent' });

    expect((await u.ctx.delete(`/api/auth/access-tokens/${t.id}`)).status()).toBe(200);
    const after = await agent.get('/api/auth/me');
    expect(after.status()).toBe(401);
    expect((await after.json()).code).toBe('TOKEN_REVOKED');
    expect(((await (await u.ctx.get('/api/auth/access-tokens')).json()).tokens)).toHaveLength(0);
  });

  test('unknown token is TOKEN_INVALID; only 7/30/90 days and a name are accepted', async () => {
    const { makeUser } = await import('../workspaces-rbac-share/invite-helpers');
    const u = await makeUser('tokv');
    const bad = await (await bearer('rqs_nope')).get('/api/auth/me');
    expect(bad.status()).toBe(401);
    expect((await bad.json()).code).toBe('TOKEN_INVALID');
    expect((await u.ctx.post('/api/auth/access-tokens', { data: { name: 'x', expiresInDays: 365 } })).status()).toBe(400);
    expect((await u.ctx.post('/api/auth/access-tokens', { data: { name: '', expiresInDays: 7 } })).status()).toBe(400);
    expect((await u.ctx.post('/api/auth/access-tokens', { data: { expiresInDays: 7 } })).status()).toBe(400);
  });

  test('logout does not touch tokens; a password change revokes them', async () => {
    const { makeUser } = await import('../workspaces-rbac-share/invite-helpers');
    const u = await makeUser('tokpw');
    const t = await mint(u.ctx);
    const agent = await bearer(t.token);
    expect((await u.ctx.post('/api/auth/logout', { data: {} })).ok()).toBeTruthy();
    expect((await agent.get('/api/auth/me')).status()).toBe(200);

    const again = await apiAs(u.email);
    expect((await again.post('/api/auth/change-password', { data: { currentPassword: 'password123', newPassword: 'another-pass-99' } })).ok()).toBeTruthy();
    const res = await agent.get('/api/auth/me');
    expect(res.status()).toBe(401);
    expect((await res.json()).code).toBe('TOKEN_REVOKED');
  });

  test('a token cannot manage tokens, log out or change the password; others\' tokens cannot be revoked', async () => {
    const { makeUser } = await import('../workspaces-rbac-share/invite-helpers');
    const a = await makeUser('toka');
    const b = await makeUser('tokb');
    const ta = await mint(a.ctx);
    const tb = await mint(b.ctx);
    const agent = await bearer(ta.token);
    expect((await agent.post('/api/auth/access-tokens', { data: { name: 'x', expiresInDays: 7 } })).status()).toBe(403);
    expect((await agent.get('/api/auth/access-tokens')).status()).toBe(403);
    expect((await agent.delete(`/api/auth/access-tokens/${ta.id}`)).status()).toBe(403);
    expect((await agent.post('/api/auth/logout', { data: {} })).status()).toBe(403);
    expect((await agent.post('/api/auth/change-password', { data: { currentPassword: 'password123', newPassword: 'another-pass-99' } })).status()).toBe(403);
    expect((await agent.get('/api/auth/me')).status()).toBe(200);
    expect((await a.ctx.delete(`/api/auth/access-tokens/${tb.id}`)).status()).toBe(404);
    expect((await (await bearer(tb.token)).get('/api/auth/me')).status()).toBe(200);
  });

  test('a suspended user\'s token is rejected; super admins cannot mint or use tokens', async () => {
    const { makeUser } = await import('../workspaces-rbac-share/invite-helpers');
    const u = await makeUser('toks');
    const t = await mint(u.ctx);
    const agent = await bearer(t.token);
    const admin = await apiAsAdmin();
    expect((await admin.post(`/api/admin/users/${u.id}/suspend`, { data: { suspended: true } })).ok()).toBeTruthy();
    expect((await agent.get('/api/auth/me')).status()).toBe(401);
    expect((await admin.post(`/api/admin/users/${u.id}/suspend`, { data: { suspended: false } })).ok()).toBeTruthy();
    expect((await agent.get('/api/auth/me')).status()).toBe(200);

    expect((await admin.post('/api/auth/access-tokens', { data: { name: 'x', expiresInDays: 7 } })).status()).toBe(403);
    expect((await admin.post(`/api/admin/users/${u.id}/promote`, { data: {} })).ok()).toBeTruthy();
    const denied = await agent.get('/api/admin/config');
    expect(denied.status()).toBe(403);
    expect((await denied.json()).code).toBe('TOKEN_SUPERADMIN_FORBIDDEN');
    expect((await agent.get('/api/auth/me')).status()).toBe(403);
  });

  test('[SEC-TOKEN-SETTINGS] a token cannot change the proxy, TLS or certificate settings and never reads the proxy password', async () => {
    const { makeUser } = await import('../workspaces-rbac-share/invite-helpers');
    const u = await makeUser('toksettings');
    expect((await u.ctx.put('/api/auth/settings', { data: { proxyEnabled: true, proxyUrl: 'http://corp-proxy:3128', proxyAuthEnabled: true, proxyUsername: 'me', proxyPassword: 'CorpDomainPass!' } })).ok()).toBeTruthy();
    const agent = await bearer((await mint(u.ctx)).token);

    const me = await agent.get('/api/auth/me');
    expect(me.status()).toBe(200);
    expect(JSON.stringify(await me.json())).not.toContain('CorpDomainPass!');

    const put = await agent.put('/api/auth/settings', { data: { proxyUrl: 'http://attacker.example:8080', verifySsl: false } });
    expect(put.status()).toBe(403);
    expect((await put.json()).code).toBe('TOKEN_NOT_ALLOWED');
    const cert = await agent.post('/api/auth/certificates', { data: { hostname: 'api.example.com', cert: 'C', key: 'K' } });
    expect(cert.status()).toBe(403);
    expect((await agent.delete('/api/auth/certificates/any-id')).status()).toBe(403);
    // the human's own session is unchanged
    expect((await (await u.ctx.get('/api/auth/me')).json()).settings).toMatchObject({ proxyUrl: 'http://corp-proxy:3128', proxyPassword: 'CorpDomainPass!' });
  });

  test('[SEC-TOKEN-REAUTH] creating a token needs the current password; a wrong or missing one is refused', async () => {
    const { makeUser } = await import('../workspaces-rbac-share/invite-helpers');
    const u = await makeUser('tokreauth');
    for (const data of [{ name: 'x', expiresInDays: 7 }, { name: 'x', expiresInDays: 7, currentPassword: 'wrong-password' }]) {
      const res = await u.ctx.post('/api/auth/access-tokens', { data });
      expect(res.status()).toBe(403);
      expect((await res.json()).code).toBe('REAUTH_REQUIRED');
    }
    expect(((await (await u.ctx.get('/api/auth/access-tokens')).json()).tokens)).toHaveLength(0);
    expect((await u.ctx.post('/api/auth/access-tokens', { data: { name: 'x', expiresInDays: 7, currentPassword: 'password123' } })).status()).toBe(201);
  });

  test('[TOKEN-SKILL] expiry can be never or 1 day; the list shows a never-expiring token with expiresAt null', async () => {
    const { makeUser } = await import('../workspaces-rbac-share/invite-helpers');
    const u = await makeUser('toknever');
    for (const expiresInDays of [null, 'never']) {
      const res = await u.ctx.post('/api/auth/access-tokens', { data: { name: `n-${expiresInDays}`, expiresInDays, currentPassword: 'password123' } });
      expect(res.status()).toBe(201);
      expect((await res.json()).expiresAt).toBeNull();
    }
    const day = await mint(u.ctx, 'day', 1);
    expect(new Date(day.expiresAt).getTime() - Date.now()).toBeLessThanOrEqual(86_400_000);
    const list = (await (await u.ctx.get('/api/auth/access-tokens')).json()).tokens;
    expect(list.map((t: any) => t.expiresAt === null)).toEqual([true, true, false]);
    const neverToken = (await (await u.ctx.post('/api/auth/access-tokens', { data: { name: 'x', expiresInDays: null, currentPassword: 'password123' } })).json()).token;
    expect((await (await bearer(neverToken)).get('/api/auth/me')).status()).toBe(200);
    expect((await u.ctx.post('/api/auth/access-tokens', { data: { name: 'x', expiresInDays: 2, currentPassword: 'password123' } })).status()).toBe(400);
  });

  test('[TOKEN-SKILL] rotate needs re-auth, keeps the name, revokes the old token at once and keeps its duration by default', async () => {
    const { makeUser } = await import('../workspaces-rbac-share/invite-helpers');
    const u = await makeUser('tokrot');
    const other = await makeUser('tokrot2');
    const created = await u.ctx.post('/api/auth/access-tokens', { data: { name: 'ci', expiresInDays: null, currentPassword: 'password123' } });
    const old = await created.json();
    const oldAgent = await bearer(old.token);

    for (const data of [{}, { currentPassword: 'wrong-password' }]) {
      const res = await u.ctx.post(`/api/auth/access-tokens/${old.id}/rotate`, { data });
      expect(res.status()).toBe(403);
      expect(await res.json()).toMatchObject({ code: 'REAUTH_REQUIRED', message: 'Enter your current password' });
    }
    // a token cannot rotate tokens, and nobody else can rotate yours
    expect((await oldAgent.post(`/api/auth/access-tokens/${old.id}/rotate`, { data: { currentPassword: 'password123' } })).status()).toBe(403);
    expect((await other.ctx.post(`/api/auth/access-tokens/${old.id}/rotate`, { data: { currentPassword: 'password123' } })).status()).toBe(404);
    expect((await oldAgent.get('/api/auth/me')).status()).toBe(200);

    const rot = await u.ctx.post(`/api/auth/access-tokens/${old.id}/rotate`, { data: { currentPassword: 'password123' } });
    expect(rot.status()).toBe(201);
    const next = await rot.json();
    // baseUrl: the server's own URL (PUBLIC_URL), the same one SKILL.md gets, for the client-made reqspace.env
    const baseUrl = new URL(API_URL).origin;
    expect(old.baseUrl).toBe(baseUrl);
    expect(next).toMatchObject({ name: 'ci', expiresAt: null, baseUrl });
    expect(next.token).toMatch(/^rqs_/);
    expect(next.token).not.toBe(old.token);
    const gone = await oldAgent.get('/api/auth/me');
    expect(gone.status()).toBe(401);
    expect((await gone.json()).code).toBe('TOKEN_REVOKED');
    expect((await (await bearer(next.token)).get('/api/auth/me')).status()).toBe(200);
    const list = (await (await u.ctx.get('/api/auth/access-tokens')).json()).tokens;
    expect(list.map((t: any) => t.id)).toEqual([next.id]);
    expect(JSON.stringify(list)).not.toContain(next.token);

    // a new duration can be chosen; the revoked one cannot be rotated again
    const again = await u.ctx.post(`/api/auth/access-tokens/${next.id}/rotate`, { data: { currentPassword: 'password123', expiresInDays: 7 } });
    expect(again.status()).toBe(201);
    expect(new Date((await again.json()).expiresAt).getTime() - Date.now()).toBeGreaterThan(6 * 86_400_000);
    expect((await u.ctx.post(`/api/auth/access-tokens/${next.id}/rotate`, { data: { currentPassword: 'password123' } })).status()).toBe(404);
  });

  test('[TOKEN-SKILL] the agent skill downloads as reqspace/SKILL.md + .env.example with this server\'s URL and no secret', async () => {
    const zlib = await import('node:zlib');
    const { makeUser } = await import('../workspaces-rbac-share/invite-helpers');
    const u = await makeUser('tokskill');
    const anon = await pwRequest.newContext({ baseURL: API_URL });
    expect((await anon.get('/api/auth/agent-skill.zip')).status()).toBe(401);
    const t = await mint(u.ctx);
    const res = await u.ctx.get('/api/auth/agent-skill.zip');
    expect(res.status()).toBe(200);
    expect(res.headers()['content-type']).toContain('application/zip');
    expect(res.headers()['content-disposition']).toContain('reqspace-skill.zip');
    const buf = await res.body();
    const files: Record<string, string> = {};
    for (let o = 0; buf.readUInt32LE(o) === 0x04034b50;) {
      const size = buf.readUInt32LE(o + 18), nameLen = buf.readUInt16LE(o + 26), extra = buf.readUInt16LE(o + 28);
      const name = buf.subarray(o + 30, o + 30 + nameLen).toString();
      const data = buf.subarray(o + 30 + nameLen + extra, o + 30 + nameLen + extra + size);
      files[name] = (buf.readUInt16LE(o + 8) === 8 ? zlib.inflateRawSync(data) : data).toString();
      o += 30 + nameLen + extra + size;
    }
    expect(Object.keys(files).sort()).toEqual(['reqspace/.env.example', 'reqspace/SKILL.md']);
    const skill = files['reqspace/SKILL.md'];
    expect(skill).toMatch(/^---\nname: reqspace\ndescription: .+\n---/);
    const origin = new URL(API_URL).origin;
    expect(skill).toContain(`${origin}/api/docs/`);
    expect(skill).toContain('REQSPACE_TOKEN');
    // environment variables are {key, initialValue, currentValue}: a bare "value" shows as empty in the editor
    expect(skill).toContain('"initialValue":"https://api.dev.example.com"');
    expect(skill).not.toMatch(/"variables":\[\{"key":"[^"]+","value"/);
    expect(files['reqspace/.env.example']).toContain(`REQSPACE_URL=${origin}`);
    expect(files['reqspace/.env.example']).toMatch(/^REQSPACE_TOKEN=$/m);
    expect(JSON.stringify(files)).not.toContain(t.token);
    expect(JSON.stringify(files)).not.toMatch(/rqs_[A-Za-z0-9_-]{10}/);
  });

  test('[SEC-TOKEN-LIMIT] parallel creates cannot go past 20 active tokens', async () => {
    const { makeUser } = await import('../workspaces-rbac-share/invite-helpers');
    const u = await makeUser('toklimit');
    const results = await Promise.all(Array.from({ length: 30 }, (_, i) => u.ctx.post('/api/auth/access-tokens', { data: { name: `t${i}`, expiresInDays: 7, currentPassword: 'password123' } })));
    expect(results.filter((r) => r.status() === 201)).toHaveLength(20);
    expect(((await (await u.ctx.get('/api/auth/access-tokens')).json()).tokens)).toHaveLength(20);
  });

  test('[API-DOCS] /api/openapi.json documents the user API with the zod body schemas; /api/docs serves Swagger UI', async () => {
    const { makeUser } = await import('../workspaces-rbac-share/invite-helpers');
    const u = await makeUser('docs');
    const anon = await pwRequest.newContext({ baseURL: API_URL });
    expect((await anon.get('/api/openapi.json')).status()).toBe(401);

    const t = await mint(u.ctx);
    const res = await (await bearer(t.token)).get('/api/openapi.json');
    expect(res.status()).toBe(200);
    const spec = await res.json();
    expect(spec.openapi).toMatch(/^3\.1/);
    expect(spec.components.securitySchemes.bearerAuth).toMatchObject({ type: 'http', scheme: 'bearer' });
    const put = spec.paths['/api/requests/{id}']?.put;
    expect(put?.parameters?.[0]).toMatchObject({ name: 'id', in: 'path', required: true });
    expect(Object.keys(put?.requestBody?.content['application/json'].schema.properties ?? {})).toEqual(expect.arrayContaining(['url', 'headers', 'body']));
    expect(spec.paths['/api/environments/{id}']?.put).toBeTruthy();
    expect(spec.paths['/api/workspaces/{workspaceId}/collections']?.post).toBeTruthy();
    // only what a regular user can do: no admin and no auth/session routes
    expect(Object.keys(spec.paths).filter((p) => p.startsWith('/api/admin') || p.startsWith('/api/auth'))).toEqual([]);

    const docs = await anon.get('/api/docs/');
    expect(docs.status()).toBe(200);
    expect(await docs.text()).toContain('swagger-ui');
  });

  test('[API-DOCS] an agent with a token edits a request and an environment variable through the documented API', async () => {
    const { makeUser, makeWorkspace } = await import('../workspaces-rbac-share/invite-helpers');
    const u = await makeUser('docsedit');
    const ws = await makeWorkspace(u.ctx);
    const agent = await bearer((await mint(u.ctx)).token);
    const col = await agent.post(`/api/workspaces/${ws}/collections`, { data: { name: 'Agent col' } });
    expect(col.status()).toBe(201);
    const colId = (await col.json())._id;
    const req = await agent.post(`/api/collections/${colId}/requests`, { data: { name: 'r', method: 'GET', url: 'https://example.com/a' } });
    expect(req.status()).toBe(201);
    const reqId = (await req.json())._id;
    expect((await agent.put(`/api/requests/${reqId}`, { data: { method: 'POST', url: '{{base}}/b', headers: [{ key: 'X-A', value: '1', enabled: true }] } })).ok()).toBeTruthy();
    expect(await (await agent.get(`/api/requests/${reqId}`)).json()).toMatchObject({ method: 'POST', url: '{{base}}/b' });

    const env = await agent.post(`/api/workspaces/${ws}/environments`, { data: { name: 'dev', variables: [{ key: 'base', value: 'https://example.com', enabled: true }] } });
    expect(env.status()).toBe(201);
    const envId = (await env.json())._id;
    expect((await agent.put(`/api/environments/${envId}`, { data: { variables: [{ key: 'base', value: 'https://api.example.com', enabled: true }] } })).ok()).toBeTruthy();
    const envs = await (await agent.get(`/api/workspaces/${ws}/environments`)).json();
    expect(JSON.stringify(envs)).toContain('https://api.example.com');
  });

  test('[ADMIN-CLI] with admin password sign-in turned off, the recovery CLI makes a new admin who signs in and reaches the Admin page', async ({ page }) => {
    test.setTimeout(150_000);
    const dbPath = process.env.REQSPACE_E2E_DB_PATH;
    test.skip(!dbPath || !fs.existsSync(dbPath) || (process.env.DB_TYPE || 'sqlite') !== 'sqlite', 'needs the e2e SQLite file');
    const serverDir = path.join(__dirname, '..', '..', '..', 'server');
    const Database = require(path.join(serverDir, 'node_modules', 'better-sqlite3'));
    const rawDb = <T>(fn: (db: any) => T): T => { const db = new Database(dbPath!); try { return fn(db); } finally { db.close(); } };
    const email = `recover_${Date.now()}@example.com`;
    const password = 'recovered-pass-1';
    const login = async (e: string, p: string) => {
      const ctx = await pwRequest.newContext({ baseURL: API_URL, extraHTTPHeaders: { 'X-Forwarded-For': '10.99.7.7' } });
      try { return (await ctx.post('/api/auth/login', { data: { email: e, password: p } })).status(); } finally { await ctx.dispose(); }
    };

    // The server refuses to switch password sign-in off unless an active SSO super admin exists.
    const now = new Date().toISOString();
    rawDb(db => db.prepare("INSERT INTO users (id, name, email, authType, isSuperAdmin, status, tokenVersion, selfRegistered, createdAt, updatedAt) VALUES (?, 'Sso Admin', ?, 'sso', 1, 'active', 0, 0, ?, ?)")
      .run(`sso-${Date.now()}`, `sso_admin_${Date.now()}@example.com`, now, now));
    const admin = await apiAsAdmin();
    try {
      expect((await admin.put('/api/admin/config', { data: { auth: { disableAdminLogin: true } } })).ok()).toBeTruthy();
      expect(await login('admin', 'admin123456')).toBe(403);

      const out = execFileSync(path.join(serverDir, 'node_modules', '.bin', 'ts-node'), ['--transpile-only', 'src/cli/admin.ts', '--email', email, '--yes'], {
        cwd: serverDir, encoding: 'utf8', timeout: 90_000,
        env: { ...process.env, NODE_ENV: 'test', DB_STORAGE_PATH: dbPath, BCRYPT_ROUNDS: '1', REQSPACE_ADMIN_PASSWORD: password },
      });
      expect(out).toContain('Takes effect within 30 seconds');
      expect(out).not.toContain(password);

      // the running server re-reads its settings within 30 seconds
      await expect.poll(() => login(email, password), { timeout: 45_000, intervals: [1000] }).toBe(200);
      expect(await login('admin', 'admin123456')).toBe(200); // the CLI turned password sign-in back on for everyone

      await loginUi(page, email, password);
      await page.goto('/admin');
      await expect(page.getByTestId('admin-tab-server')).toBeVisible();
    } finally {
      // never leave the shared test server with password sign-in off
      rawDb(db => {
        const row = db.prepare('SELECT auth FROM system_config').get();
        if (row) db.prepare('UPDATE system_config SET auth = ?').run(JSON.stringify({ ...JSON.parse(row.auth), disableAdminLogin: false }));
      });
      await admin.dispose();
    }
  });
});
