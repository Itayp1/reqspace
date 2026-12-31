// Using native Node fetch
import request from 'supertest';
import http from 'http';
import fs from 'fs';
import os from 'os';
import path from 'path';
import crypto, { randomUUID } from 'crypto';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { app, io, _setDbStatusForTest } from '../index';
import { SqlUser, SqlAccessToken, SqlAuditLog, SqlCollection, SqlGlobalEnvironment, SqlSharedLink, SqlWorkspace, SqlWorkspaceScriptHost, SqlInviteMail, SqlWorkspaceInvite, SqlWorkspaceInviteLink, SqlWorkspaceMember, initSqlModels } from '../db/sql-models';
import { writeWorkspaceMembers } from '../db/workspaceMembersSync';
import { UserRepository } from '../repositories/UserRepository';
import { WorkspaceRepository } from '../repositories/WorkspaceRepository';
import { EnvironmentRepository } from '../repositories/EnvironmentRepository';
import { fetchIdentity } from '../utils/oauthProviders';
import { getSequelize, initSequelize } from '../db/sequelize';
import { SystemConfigRepository } from '../repositories/SystemConfigRepository';
import { AccessTokenRepository } from '../repositories/AccessTokenRepository';
import { getJwtSecret } from '../utils/secrets';
import { sendMail } from '../utils/mailer';
import { signToken } from '../middleware/auth';
import * as socketUtils from '../socketUtils';
import { counters } from '../middleware/rateLimit';

// Mail never leaves the machine: the password-reset suite below reads what would have been sent.
// The provider is not asked: the SSO tests say who it vouched for.
jest.mock('../utils/oauthProviders', () => ({ ...jest.requireActual('../utils/oauthProviders'), fetchIdentity: jest.fn() }));
jest.mock('../utils/mailer', () => ({ ...jest.requireActual('../utils/mailer'), sendMail: jest.fn().mockResolvedValue(undefined) }));
const port = process.env.TEST_PORT || process.env.PORT || 3005;
const BASE_URL = `http://127.0.0.1:${port}`;

describe('E2E Auth - Account creation and Login', () => {
  let email = '';
  const password = 'password123';

  beforeAll(async () => {
    // Wait for health
    let healthy = false;
    for (let i = 0; i < 30; i++) {
      try {
        const res = await fetch(`${BASE_URL}/api/health`);
        if (res.status === 200) {
          healthy = true;
          break;
        }
      } catch {}
      await new Promise(r => setTimeout(r, 1000));
    }
    if (!healthy) throw new Error('Server not healthy');
  }, 35000);

  it('reports guestMode in /api/auth/config from the admin setting (off in the test server, no env variable)', async () => {
    const cfg = await (await fetch(`${BASE_URL}/api/auth/config`)).json();
    expect(cfg.guestMode).toBe(false);
  });

  it('creates a user through the admin API who is not a superadmin (SEC-13)', async () => {
    email = `test-${Date.now()}@example.com`;
    const adminLogin = await fetch(`${BASE_URL}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'admin', password: 'admin123456' }),
    });
    const adminCookie = adminLogin.headers.get('set-cookie')?.split(';')[0] || '';
    const created = await fetch(`${BASE_URL}/api/admin/users`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', cookie: adminCookie },
      body: JSON.stringify({ name: 'Test User', email, password: 'temporary-pass-1' }),
    });
    expect(created.status).toBe(201);
    expect(((await created.json()) as any).isSuperAdmin).toBe(false);

    // first sign-in is with the one-time password; the user then picks their own
    const first = await fetch(`${BASE_URL}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password: 'temporary-pass-1' }),
    });
    expect(first.status).toBe(200);
    const cookie = first.headers.get('set-cookie')?.split(';')[0] || '';
    const changed = await fetch(`${BASE_URL}/api/auth/change-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', cookie },
      body: JSON.stringify({ newPassword: password }),
    });
    expect(changed.status).toBe(200);

    // Assert 403 from an admin-only route
    const adminRes = await fetch(`${BASE_URL}/api/admin/config`, { headers: { cookie: changed.headers.get('set-cookie')?.split(';')[0] || cookie } });
    expect(adminRes.status).toBe(403);
  });

  it('should login the new user', async () => {
    const loginRes = await fetch(`${BASE_URL}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password })
    });

    const loginData = await loginRes.json() as any;
    expect(loginRes.status).toBe(200);
    expect(loginData.user.email).toBe(email);
    // Session lives in the httpOnly cookie, not in the response body (a JWT
    // in the JSON body would be readable by any XSS on the page, defeating
    // the point of httpOnly) — assert the cookie instead of a body token.
    const setCookie = loginRes.headers.get('set-cookie') ?? '';
    expect(setCookie).toMatch(/token=.+HttpOnly/i);
  });

  it('should not login with wrong password', async () => {
    const loginRes = await fetch(`${BASE_URL}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password: 'wrong' })
    });

    expect(loginRes.status).toBe(401);
  });

  // A real self-signed pair: the server now validates PEM and key/cert match (P4.4).
  const TEST_CERT_PEM = "-----BEGIN CERTIFICATE-----\r\nMIIBhzCCAS2gAwIBAgIUSC01PKBBLEzZ4okJFaSgUTfq454wCgYIKoZIzj0EAwIw\r\nGDEWMBQGA1UEAwwNcmVxc3BhY2UtdGVzdDAgFw0yNjEwMTYwOTM4NTBaGA8yMTI2\r\nMDkyMjA5Mzg1MFowGDEWMBQGA1UEAwwNcmVxc3BhY2UtdGVzdDBZMBMGByqGSM49\r\nAgEGCCqGSM49AwEHA0IABKTR0pLsVVpt/H4g2XcyGnYR4CKehPYxaTxALWy32T15\r\nQN2AGDqLgMknFCgGu1Z6Hvp5YQtlz6ZUYow90cP910CjUzBRMB0GA1UdDgQWBBRa\r\nFZjWtRBOs5BKsYxKZZZQhFcYsTAfBgNVHSMEGDAWgBRaFZjWtRBOs5BKsYxKZZZQ\r\nhFcYsTAPBgNVHRMBAf8EBTADAQH/MAoGCCqGSM49BAMCA0gAMEUCIQC8VVrIpLt0\r\nG1bGJQSqK8SoqGJqrjYyLhhqX+8/drKmqQIgETNqoXOhtRdIH8ec/vv9o4hIC5bg\r\nzPI4mEPRkPc4dw8=\r\n-----END CERTIFICATE-----";
  const TEST_KEY_PEM = "-----BEGIN PRIVATE KEY-----\r\nMIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQgnrQB7AqhdPqXamWJ\r\nv+LJM+oqmHIRWaB7Iylu9LrMLkChRANCAASk0dKS7FVabfx+INl3Mhp2EeAinoT2\r\nMWk8QC1st9k9eUDdgBg6i4DJJxQoBrtWeh76eWELZc+mVGKMPdHD/ddA\r\n-----END PRIVATE KEY-----";

  it('should not leak client certificates (SEC-8)', async () => {
    const loginRes = await fetch(`${BASE_URL}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password })
    });
    if (loginRes.status !== 200) throw new Error(await loginRes.text());
    const cookie = loginRes.headers.get('set-cookie')?.split(';')[0] || '';

    const certPayload = {
      hostname: 'test.example.com',
      cert: TEST_CERT_PEM,
      key: TEST_KEY_PEM,
      passphrase: 'supersecretpassphrase123!'
    };
    const postRes = await fetch(`${BASE_URL}/api/auth/certificates`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', cookie },
      body: JSON.stringify(certPayload)
    });
    expect(postRes.status).toBe(201);
    
    const meRes = await fetch(`${BASE_URL}/api/auth/me`, {
      headers: { cookie }
    });
    const meData = await meRes.json() as any;
    expect(meRes.status).toBe(200);
    const certs = meData.clientCertificates;
    expect(certs.length).toBe(1);
    expect(certs[0].hostname).toBe('test.example.com');
    expect(certs[0].cert).toBeUndefined();
    expect(certs[0].key).toBeUndefined();
    expect(certs[0].passphrase).toBeUndefined();
    
    const responseText = JSON.stringify(meData);
    expect(responseText).not.toContain('BEGIN PRIVATE KEY');
    expect(responseText).not.toContain('supersecretpassphrase123!');
  });
});



describe('Password reset by email (in-process, sendMail mocked)', () => {
  const dbPath = path.join(os.tmpdir(), `reqspace-pwreset-${randomUUID()}.sqlite`);
  const server = http.createServer(app);
  const mail = sendMail as unknown as jest.Mock;
  const flush = () => new Promise((r) => setTimeout(r, 200));
  const forgot = (email: string) => request(server).post('/api/auth/password/forgot').send({ email });
  const sentTo = (email: string) => mail.mock.calls.map((c) => c[1]).filter((m) => m.to === email);
  const linkToken = (m: { text: string }) => /reset-password\?token=(\S+)/.exec(m.text)![1];
  const newUser = async (extra: Record<string, unknown> = {}) => {
    const email = `${randomUUID()}@example.com`;
    const passwordHash = await bcrypt.hash('old-password-1', 4);
    return SqlUser.create({ name: 'U', email, passwordHash, ...extra } as any);
  };
  /** Asks for a link for this user and returns the token from the mail. */
  const tokenFor = async (email: string) => {
    mail.mockClear();
    await forgot(email).expect(202);
    await flush();
    return linkToken(sentTo(email)[0]);
  };

  beforeAll(async () => {
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    _setDbStatusForTest('ok');
    initSequelize({ type: 'sqlite', storagePath: dbPath });
    initSqlModels();
    await getSequelize().sync();
    await SystemConfigRepository.ensure();
    await SystemConfigRepository.updateConfig({
      auth: { publicUrl: 'https://rs.example.test', smtp: { enabled: true, host: 'smtp.example.test', port: 25, fromAddress: 'noreply@example.test' } },
      server: { rateLimit: { registerMax: 40 } },
    });
  });
  afterAll(async () => {
    await new Promise((resolve) => server.close(resolve));
    await getSequelize().close();
    for (const suffix of ['', '-wal', '-shm']) fs.rmSync(dbPath + suffix, { force: true });
  });

  it('[SEC-L2] 20 wrong tries block a new device; resetting the password lets the owner in again', async () => {
    const user = await newUser();
    const login = (password: string) => request(server).post('/api/auth/login').send({ email: user.email, password });
    await SystemConfigRepository.updateConfig({ server: { rateLimit: { loginMax: 1000 } } });
    for (let i = 0; i < 20; i++) await login('wrong-password').expect(401);
    await login('old-password-1').expect(429);
    const token = await tokenFor(user.email);
    await request(server).post('/api/auth/password/reset').send({ token, password: 'new-password-1' }).expect(200);
    await login('new-password-1').expect(200);
  });

  it('[SEC-L13] login says firstSignIn only on the account\'s first sign-in (the invites page shows then)', async () => {
    const user = await newUser();
    const login = () => request(server).post('/api/auth/login').send({ email: user.email, password: 'old-password-1' }).expect(200);
    expect((await login()).body.firstSignIn).toBe(true);
    expect((await login()).body.firstSignIn).toBe(false);
  });

  it('[UX-O9] the system backup and a destructive import ask the admin to prove it is them', async () => {
    const admin = await newUser({ isSuperAdmin: true });
    const sso = await newUser({ isSuperAdmin: true, passwordHash: '', authType: 'sso' });
    const cookie = (u: any, authTime?: number) => `token=${signToken(String(u.id), 1, 0, authTime)}`;
    const exportAs = (c: string, extra: object = {}) => request(server).post('/api/admin/system/export').set('Cookie', c).send({ password: 'backup-pass-1', ...extra });
    const refused = await exportAs(cookie(admin)).expect(403);
    expect(refused.body.code).toBe('REAUTH_REQUIRED');
    await exportAs(cookie(admin), { currentPassword: 'wrong-password' }).expect(403);
    await exportAs(cookie(admin), { currentPassword: 'old-password-1' }).expect(200);
    // No password to give (SSO): a sign-in within the last 10 minutes.
    await exportAs(cookie(sso, Math.floor(Date.now() / 1000) - 3600)).expect(403);
    await exportAs(cookie(sso)).expect(200);
    for (const query of ['mode=replace', 'mode=merge&onConflict=overwrite']) {
      const r = await request(server).post(`/api/admin/system/import?${query}&uploadId=none`).set('Cookie', cookie(admin)).set('x-transfer-password', Buffer.from('backup-pass-1').toString('base64')).expect(403);
      expect(r.body.code).toBe('REAUTH_REQUIRED');
      // With the password the request gets as far as looking for the file.
      await request(server).post(`/api/admin/system/import?${query}&uploadId=none`).set('Cookie', cookie(admin)).set('x-transfer-password', Buffer.from('backup-pass-1').toString('base64'))
        .set('x-account-password', Buffer.from('old-password-1').toString('base64')).expect(410);
    }
  });

  it('[SEC-F-o] guessing the password on the access-token routes is rate limited per user', async () => {
    await SystemConfigRepository.updateConfig({ server: { rateLimit: { loginMax: 3 } } });
    const user = await newUser();
    const cookie = `token=${signToken(String(user.id), 1, 0)}`;
    const create = (currentPassword: string) => request(server).post('/api/auth/access-tokens').set('Cookie', cookie).send({ name: 't', expiresInDays: 7, currentPassword });
    for (let i = 0; i < 2; i++) await create('wrong-password').expect(403);
    await request(server).post(`/api/auth/access-tokens/${randomUUID()}/rotate`).set('Cookie', cookie).send({ expiresInDays: 7, currentPassword: 'wrong-password' }).expect(403);
    await create('old-password-1').expect(429);
    // Another user is not affected.
    const other = await newUser();
    await request(server).post('/api/auth/access-tokens').set('Cookie', `token=${signToken(String(other.id), 1, 0)}`).send({ name: 't', expiresInDays: 7, currentPassword: 'old-password-1' }).expect(201);
    await SystemConfigRepository.updateConfig({ server: { rateLimit: { loginMax: 1000 } } });
  });

  it('[MY-ACCOUNT] a user changes their own name: the name rules, nothing else, not with an access token, audit logged', async () => {
    const user = await newUser();
    const cookie = `token=${signToken(String(user.id), 1, 0)}`;
    const save = (body: object) => request(server).put('/api/auth/profile').set('Cookie', cookie).send(body);
    for (const body of [{ name: '   ' }, { name: 'x'.repeat(101) }, { name: '<b>' }, { name: 'Ok', email: 'other@example.com' }, { name: 'Ok', isSuperAdmin: true }, {}]) {
      await save(body).expect(400);
    }
    expect((await save({ name: '  Dana Levi  ' }).expect(200)).body).toEqual({ name: 'Dana Levi' });
    const row = (await SqlUser.findByPk(user.id))!;
    expect([row.name, row.email, row.isSuperAdmin, row.tokenVersion]).toEqual(['Dana Levi', user.email, false, 0]);
    const audit = await SqlAuditLog.findAll({ where: { userId: user.id, action: 'auth.change_name' }, raw: true }) as any[];
    expect(audit).toHaveLength(1);
    expect(JSON.parse(audit[0].details)).toEqual({ from: 'U', to: 'Dana Levi' });
    const { token } = await AccessTokenRepository.create(user.id, 'agent', null);
    expect((await request(server).put('/api/auth/profile').set('Authorization', `Bearer ${token}`).send({ name: 'Bot' }).expect(403)).body.code).toBe('TOKEN_NOT_ALLOWED');
    await request(server).put('/api/auth/profile').send({ name: 'Nobody' }).expect(401);
  });

  it('[MY-ACCOUNT] changing the password keeps this session, ends the others and revokes access tokens', async () => {
    const user = await newUser();
    const other = `token=${signToken(String(user.id), 1, 0)}`;
    const { token } = await AccessTokenRepository.create(user.id, 'agent', null);
    const changed = await request(server).post('/api/auth/change-password').set('Cookie', `token=${signToken(String(user.id), 1, 0)}`)
      .send({ currentPassword: 'old-password-1', newPassword: 'new-password-1' }).expect(200);
    await request(server).get('/api/auth/me').set('Cookie', changed.headers['set-cookie'] as unknown as string[]).expect(200);
    await request(server).get('/api/auth/me').set('Cookie', other).expect(401);
    expect((await request(server).get('/api/workspaces').set('Authorization', `Bearer ${token}`).expect(401)).body.code).toBe('TOKEN_REVOKED');
  });

  it('[MY-ACCOUNT] wrong current passwords are limited per user; correct ones do not count, a forced change still works', async () => {
    await SystemConfigRepository.updateConfig({ server: { rateLimit: { loginMax: 3 } } });
    try {
      const user = await newUser();
      // Seven days: a session of one day is refreshed after a second, and the answer then sets the cookie twice.
      let cookie: string[] = [`token=${signToken(String(user.id), 7, 0)}`];
      const change = (currentPassword: string, newPassword: string) => request(server).post('/api/auth/change-password').set('Cookie', cookie).send({ currentPassword, newPassword });
      let password = 'old-password-1';
      for (let i = 0; i < 2; i++) await change('wrong-password', 'another-password').expect(400);
      // More correct ones than the limit: none of them counts.
      for (let i = 0; i < 4; i++) {
        cookie = (await change(password, `new-password-${i}`).expect(200)).headers['set-cookie'] as unknown as string[];
        password = `new-password-${i}`;
      }
      await change('wrong-password', 'another-password').expect(400);
      const blocked = await change(password, 'another-password').expect(429);
      expect(blocked.body.message).toBe('Too many wrong passwords. Try again in 15 minutes.');
      // Another user is not affected, and an admin's reset still ends in a new password.
      const other = await newUser();
      await request(server).post('/api/auth/change-password').set('Cookie', `token=${signToken(String(other.id), 1, 0)}`).send({ currentPassword: 'old-password-1', newPassword: 'another-password' }).expect(200);
      await SqlUser.update({ mustChangePassword: true }, { where: { id: user.id } });
      await request(server).post('/api/auth/change-password').set('Cookie', cookie).send({ newPassword: 'my-own-password-1' }).expect(200);
    } finally {
      await SystemConfigRepository.updateConfig({ server: { rateLimit: { loginMax: 1000 } } });
    }
  }, 20_000); // many password hashes: slow on a CI runner

  describe('[PASSWORD-RESET] an admin resets a user\'s password', () => {
    const as = (u: { id: string; tokenVersion?: number }) => `token=${signToken(String(u.id), 1, u.tokenVersion ?? 0)}`;
    const reset = (cookie: string, id: string) => request(server).post(`/api/admin/users/${id}/reset-password`).set('Cookie', cookie).send({});
    const login = (email: string, password: string) => request(server).post('/api/auth/login').send({ email, password });
    const row = (id: string) => SqlUser.findByPk(id).then((u) => u!);
    let admin: SqlUser;
    beforeAll(async () => {
      await SystemConfigRepository.updateConfig({ server: { rateLimit: { loginMax: 1000 } } });
      admin = await newUser({ isSuperAdmin: true });
    });

    it('answers a generated password once, uncached, stores only its hash, and keeps it out of every log', async () => {
      const u = await newUser();
      const output: unknown[][] = [];
      const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((m) => jest.spyOn(console, m).mockImplementation((...a) => { output.push(a); }));
      const random = jest.spyOn(Math, 'random');
      let res;
      try { res = await reset(as(admin), u.id).expect(200); } finally { spies.forEach((s) => s.mockRestore()); }
      expect(random).not.toHaveBeenCalled(); // crypto.randomInt, not Math.random
      random.mockRestore();
      expect(res.headers['cache-control']).toBe('no-store');
      const { temporaryPassword, expiresAt } = res.body;
      expect(temporaryPassword).toMatch(/^[A-HJ-NP-Za-km-z2-9]{4}(-[A-HJ-NP-Za-km-z2-9]{4}){3}$/);
      const days = (new Date(expiresAt).getTime() - Date.now()) / 86_400_000;
      expect(days).toBeGreaterThan(2.99);
      expect(days).toBeLessThanOrEqual(3);
      const stored = await row(u.id);
      expect(await bcrypt.compare(temporaryPassword, stored.passwordHash!)).toBe(true);
      expect(JSON.stringify(stored.toJSON())).not.toContain(temporaryPassword);
      expect(stored.mustChangePassword).toBe(true);
      const audit = await SqlAuditLog.findAll({ where: { targetId: u.id, action: 'admin.user.reset_password' }, raw: true }) as any[];
      expect(audit).toHaveLength(1);
      expect(audit[0].userId).toBe(admin.id);
      expect(JSON.parse(audit[0].details)).toEqual({ email: u.email, accessTokensRevoked: 0, expiresAt });
      const everything = JSON.stringify([await SqlAuditLog.findAll({ raw: true }), output.map((a) => a.map(String))]);
      expect(everything).not.toContain(temporaryPassword);
      expect(everything).not.toContain(stored.passwordHash);
      const listed = await request(server).get('/api/admin/users').query({ search: u.email }).set('Cookie', as(admin)).expect(200);
      expect(listed.text).not.toContain(temporaryPassword);
      expect(listed.text).not.toContain(stored.passwordHash!);
      expect(listed.body.users[0]).toMatchObject({ passwordReset: 'ok', mustChangePassword: true, tempPasswordExpiresAt: expiresAt });
      expect((await reset(as(admin), u.id).expect(200)).body.temporaryPassword).not.toBe(temporaryPassword);
    });

    it('stops the old password, every session, the live sockets and the access tokens at once', async () => {
      const u = await newUser();
      const session = as(u);
      const { token } = await AccessTokenRepository.create(u.id, 'agent', null);
      const bearer = () => request(server).get('/api/workspaces').set('Authorization', `Bearer ${token}`);
      await request(server).get('/api/workspaces').set('Cookie', session).expect(200);
      await bearer().expect(200);
      const disconnectSockets = jest.fn();
      const inRoom = jest.spyOn(io, 'in').mockReturnValue({ disconnectSockets } as any);
      try {
        await reset(as(admin), u.id).expect(200);
        expect(inRoom).toHaveBeenCalledWith(`user:${u.id}`);
        expect(disconnectSockets).toHaveBeenCalledWith(true);
      } finally { inRoom.mockRestore(); }
      await request(server).get('/api/workspaces').set('Cookie', session).expect(401);
      expect((await bearer().expect(401)).body.code).toBe('TOKEN_REVOKED');
      expect((await AccessTokenRepository.findByToken(token))!.revokedReason).toBe('admin_reset');
      expect((await login(u.email, 'old-password-1').expect(401)).body.message).toBe('Invalid credentials');
      const audit = await SqlAuditLog.findOne({ where: { targetId: u.id, action: 'admin.user.reset_password' }, raw: true }) as any;
      expect(JSON.parse(audit.details).accessTokensRevoked).toBe(1);
    });

    it('the temporary password signs in and opens nothing but the change; the change clears the expiry', async () => {
      const u = await newUser();
      const temp = (await reset(as(admin), u.id).expect(200)).body.temporaryPassword;
      const signedIn = await login(u.email, temp).expect(200);
      expect(signedIn.body.user.mustChangePassword).toBe(true);
      const cookie = signedIn.headers['set-cookie'] as unknown as string[];
      expect((await request(server).get('/api/workspaces').set('Cookie', cookie).expect(403)).body.code).toBe('PASSWORD_CHANGE_REQUIRED');
      await request(server).post('/api/auth/change-password').set('Cookie', cookie).send({ newPassword: temp }).expect(400);
      await request(server).post('/api/auth/change-password').set('Cookie', cookie).send({ newPassword: 'my-own-password-1' }).expect(200);
      expect((await row(u.id)).tempPasswordExpiresAt).toBeNull();
      await login(u.email, temp).expect(401);
      await login(u.email, 'my-own-password-1').expect(200);
    });

    it('refuses an expired temporary password; a wrong password gets the same answer as ever', async () => {
      const u = await newUser();
      const temp = (await reset(as(admin), u.id).expect(200)).body.temporaryPassword;
      await SqlUser.update({ tempPasswordExpiresAt: new Date(Date.now() - 1000) }, { where: { id: u.id } });
      const expired = await login(u.email, temp).expect(403);
      expect(expired.body).toEqual({ code: 'TEMP_PASSWORD_EXPIRED', message: 'This temporary password has expired. Ask your administrator for a new one.' });
      expect(expired.headers['set-cookie']).toBeUndefined();
      expect((await login(u.email, 'wrong-password').expect(401)).body).toEqual({ message: 'Invalid credentials' });
      const audit = await SqlAuditLog.findAll({ where: { userId: u.id, action: 'auth.login_failed' }, raw: true }) as any[];
      expect(audit.map((a) => JSON.parse(a.details).reason).sort()).toEqual(['bad_password', 'temp_password_expired']);
    });

    it('a password with a forced change but no expiry (Add user), or a stale expiry on an own password, signs in as before', async () => {
      const added = await newUser({ mustChangePassword: true });
      await login(added.email, 'old-password-1').expect(200);
      const own = await newUser({ tempPasswordExpiresAt: new Date(Date.now() - 1000) });
      await login(own.email, 'old-password-1').expect(200);
    });

    it('clears both failed sign-in counters of that person', async () => {
      const u = await newUser();
      const device = (await login(u.email, 'old-password-1').expect(200)).headers['set-cookie'] as unknown as string[];
      const known = device.find((c) => c.startsWith('rs_device='))!;
      for (let i = 0; i < 20; i++) {
        await login(u.email, 'wrong-password').expect(401);
        await login(u.email, 'wrong-password').set('Cookie', known).expect(401);
      }
      await login(u.email, 'old-password-1').expect(429);
      await login(u.email, 'old-password-1').set('Cookie', known).expect(429);
      const temp = (await reset(as(admin), u.id).expect(200)).body.temporaryPassword;
      await login(u.email, temp).expect(200);
      await login(u.email, temp).set('Cookie', known).expect(200);
    });

    it('is refused for anyone but a super admin, for yourself, for an account without a password and for an unknown id', async () => {
      const u = await newUser();
      const other = await newUser();
      await reset(as(other), u.id).expect(403);
      await request(server).post(`/api/admin/users/${u.id}/reset-password`).send({}).expect(401);
      // A super admin's access token is no way in either.
      const { token } = await AccessTokenRepository.create(admin.id, 'agent', null);
      await request(server).post(`/api/admin/users/${u.id}/reset-password`).set('Authorization', `Bearer ${token}`).send({}).expect(403);
      expect((await reset(as(admin), admin.id).expect(400)).body.message).toBe('You cannot reset your own password here');
      const sso = await newUser({ passwordHash: null, authType: 'sso' });
      expect((await reset(as(admin), sso.id).expect(400)).body.message).toBe('This user signs in with SSO and has no password');
      expect((await row(sso.id)).passwordHash).toBeNull();
      await reset(as(admin), randomUUID()).expect(404);
      expect(await bcrypt.compare('old-password-1', (await row(u.id)).passwordHash!)).toBe(true);
      expect(await bcrypt.compare('old-password-1', (await row(admin.id)).passwordHash!)).toBe(true);
      const listed = await request(server).get('/api/admin/users').query({ search: sso.email }).set('Cookie', as(admin)).expect(200);
      expect(listed.body.users[0].passwordReset).toBe('sso');
    });

    it('resets another super admin and a suspended user (who stays suspended), but no super admin while admin login is off', async () => {
      const boss = await newUser({ isSuperAdmin: true });
      await reset(as(admin), boss.id).expect(200);
      const out = await newUser({ status: 'suspended' });
      const temp = (await reset(as(admin), out.id).expect(200)).body.temporaryPassword;
      expect((await row(out.id)).status).toBe('suspended');
      expect((await login(out.email, temp).expect(403)).body.message).toBe('Account suspended');
      const other = await newUser({ isSuperAdmin: true });
      await SystemConfigRepository.updateConfig({ auth: { disableAdminLogin: true } });
      try {
        expect((await reset(as(admin), other.id).expect(400)).body.message).toBe('Password sign-in is off for super admins');
        expect(await bcrypt.compare('old-password-1', (await row(other.id)).passwordHash!)).toBe(true);
        const listed = await request(server).get('/api/admin/users').query({ search: other.email }).set('Cookie', as(admin)).expect(200);
        expect(listed.body.users[0].passwordReset).toBe('admin_login_off');
      } finally { await SystemConfigRepository.updateConfig({ auth: { disableAdminLogin: false } }); }
    });

    it('changes nothing when a step of it fails, and the error carries neither the password nor its hash', async () => {
      const u = await newUser();
      const session = as(u);
      const output: string[] = [];
      const fail = jest.spyOn(AccessTokenRepository, 'revokeAllForUser').mockRejectedValueOnce(Object.assign(new Error('boom'), { parameters: ['$2a$secret-hash'] }));
      const log = jest.spyOn(console, 'error').mockImplementation((...a) => { output.push(require('util').inspect(a)); });
      try {
        const res = await reset(as(admin), u.id).expect(500);
        expect(res.text).not.toContain('secret-hash');
      } finally { fail.mockRestore(); log.mockRestore(); }
      expect(output.join()).not.toContain('secret-hash');
      await request(server).get('/api/workspaces').set('Cookie', session).expect(200);
      await login(u.email, 'old-password-1').expect(200);
    });
  });

  describe('[INVITE-SIGNUP] sign-up through an invite link', () => {
    const password = 'invited-pass-1';
    const cookieOf = (u: any) => `token=${signToken(String(u.id), 1, u.tokenVersion ?? 0)}`;
    const newEmail = () => `inv-${randomUUID().slice(0, 8)}@example.com`;
    /** A team workspace with its owner. */
    const team = async () => {
      const owner = await newUser({ name: 'Dana' });
      const ws = await SqlWorkspace.create({ name: `Acme ${randomUUID().slice(0, 6)}`, ownerId: owner.id } as any);
      await writeWorkspaceMembers(ws.id, [{ userId: owner.id, role: 'owner' }]);
      return { owner, ws };
    };
    const linkFor = async (t: { owner: any; ws: any }, role = 'editor', singleUse = true) => {
      const body = (await request(server).post(`/api/workspaces/${t.ws.id}/invite-links`).set('Cookie', cookieOf(t.owner)).send({ role, singleUse, expiresIn: '1h' }).expect(201)).body as { token: string; link: { id: string } };
      return { token: body.token, id: body.link.id };
    };
    const read = (token: string) => request(server).get(`/api/invite-links/${token}/signup`);
    const signUp = (token: string, body: Record<string, unknown> = {}) =>
      request(server).post(`/api/invite-links/${token}/signup`).send({ name: 'Noa', email: newEmail(), password, ...body });
    const counts = async () => [await SqlUser.count(), await SqlWorkspace.count(), await SqlWorkspaceMember.count(), await SqlGlobalEnvironment.count()];
    const uses = async (id: string) => (await SqlWorkspaceInviteLink.findByPk(id))!.useCount;
    const setAuth = (auth: Record<string, unknown>) => SystemConfigRepository.updateConfig({ auth });

    it('a signed-out read shows only the inviter, the workspace, the role and the expiry', async () => {
      const t = await team();
      const { token } = await linkFor(t);
      const res = await read(token).expect(200);
      expect(Object.keys(res.body).sort()).toEqual(['expiresAt', 'invitedByName', 'role', 'signUp', 'workspaceName']);
      expect(res.body).toMatchObject({ invitedByName: 'Dana', workspaceName: t.ws.name, role: 'editor', signUp: true });
      // The signed-in routes stay signed in.
      await request(server).get(`/api/invite-links/${token}`).expect(401);
      await request(server).post(`/api/invite-links/${token}/accept`).send({}).expect(401);
    });

    it('creates the account, its personal workspace and the membership, signs in, and claims nothing that was waiting', async () => {
      const t = await team();
      const other = await team();
      const email = newEmail();
      // Waiting for this address before the account exists: an invite elsewhere, a collection share, and an invite here.
      await WorkspaceRepository.upsertInvite(other.ws.id, email, 'editor', other.owner.id);
      await WorkspaceRepository.upsertInvite(t.ws.id, email, 'owner', t.owner.id);
      const col = await SqlCollection.create({ workspaceId: t.ws.id, name: 'Shared by email', createdBy: t.owner.id, roles: JSON.stringify([{ email, role: 'editor' }]) } as any);
      const { token, id } = await linkFor(t, 'viewer');

      const res = await signUp(token, { email: email.toUpperCase(), name: '  Noa Cohen  ' }).expect(201);
      expect(res.body).toMatchObject({ workspaceId: t.ws.id, role: 'viewer', firstSignIn: true });
      const user = (await SqlUser.findByPk(res.body.user.id))!;
      expect(user).toMatchObject({ name: 'Noa Cohen', email, selfRegistered: true, isSuperAdmin: false, authType: 'password' });
      expect(await SqlWorkspaceMember.findOne({ where: { workspaceId: t.ws.id, userId: user.id } })).toMatchObject({ role: 'viewer', invitedBy: t.owner.id });
      expect(await SqlWorkspace.count({ where: { ownerId: user.id, isPersonal: true } })).toBe(1);
      expect(await uses(id)).toBe(1);

      const session = String(res.headers['set-cookie']).match(/token=[^;]+/)![0];
      expect((await request(server).get('/api/auth/me').set('Cookie', session).expect(200)).body.email).toBe(email);
      expect((await request(server).get('/api/invites').set('Cookie', session).expect(200)).body).toEqual([]);
      expect(await SqlWorkspaceInvite.count({ where: { workspaceId: t.ws.id, email } })).toBe(0);
      expect(await SqlWorkspaceInvite.count({ where: { workspaceId: other.ws.id, email } })).toBe(1);
      expect(JSON.parse(((await SqlCollection.findByPk(col.id, { raw: true })) as any).roles)).toEqual([{ email, role: 'editor' }]);
      await request(server).post('/api/auth/login').send({ email, password }).expect(200);
    });

    it('the body cannot choose a role, and the account rules are those of every account', async () => {
      const t = await team();
      const { token, id } = await linkFor(t, 'viewer');
      const before = await counts();
      for (const body of [{ role: 'owner' }, { isSuperAdmin: true }, { selfRegistered: false }, { workspaceId: t.ws.id },
        { name: '' }, { name: '<b>x</b>' }, { name: 'x'.repeat(101) }, { password: 'short' }, { email: 'not-an-email' }]) {
        await signUp(token, body).expect(400);
      }
      try {
        await setAuth({ allowedEmailDomains: ['@allowed.test'] });
        expect((await signUp(token).expect(403)).body.message).toBe('Email domain not allowed');
        expect(await counts()).toEqual(before);
        expect(await uses(id)).toBe(0);
        await signUp(token, { email: `a-${randomUUID().slice(0, 6)}@allowed.test` }).expect(201);
      } finally { await setAuth({ allowedEmailDomains: [] }); }
    });

    it('an email that has an account creates nothing and does not use the link up', async () => {
      const t = await team();
      const { token, id } = await linkFor(t);
      const before = await counts();
      const res = await signUp(token, { email: t.owner.email.toUpperCase() }).expect(409);
      expect(res.body.code).toBe('EMAIL_TAKEN');
      expect(res.headers['set-cookie']).toBeUndefined();
      expect(await counts()).toEqual(before);
      expect(await uses(id)).toBe(0);
    });

    it('unknown, expired, revoked and used links, and a link whose creator may no longer invite, create nothing', async () => {
      const t = await team();
      const expired = await linkFor(t);
      await SqlWorkspaceInviteLink.update({ expiresAt: new Date(Date.now() - 1000) }, { where: { id: expired.id } });
      const revoked = await linkFor(t);
      await SqlWorkspaceInviteLink.update({ revokedAt: new Date() }, { where: { id: revoked.id } });
      const used = await linkFor(t);
      await signUp(used.token).expect(201);
      const demoted = await team();
      const orphan = await linkFor(demoted);
      await SqlWorkspaceMember.update({ role: 'editor' }, { where: { workspaceId: demoted.ws.id, userId: demoted.owner.id } });
      const before = await counts();
      for (const [token, status, message] of [
        ['A'.repeat(43), 404, 'Invite not found'], [expired.token, 410, 'This invite has expired'], [revoked.token, 410, 'This invite was revoked'],
        [used.token, 410, 'This invite was already used'], [orphan.token, 410, 'This invite is no longer valid'],
      ] as const) {
        expect((await read(token).expect(status)).body).toEqual({ message });
        // Asked before the address is looked at: a dead link says nothing about who has an account.
        expect((await signUp(token, { email: t.owner.email }).expect(status)).body).toEqual({ message });
      }
      expect(await counts()).toEqual(before);
    });

    it('two sign-ups racing for a one-time link make one account', async () => {
      const t = await team();
      const { token, id } = await linkFor(t);
      const before = await counts();
      const results = await Promise.all([signUp(token), signUp(token)]);
      expect(results.map((r) => r.status).sort()).toEqual([201, 410]);
      expect(await counts()).toEqual(before.map((n, i) => n + [1, 1, 2, 1][i]));
      expect(await uses(id)).toBe(1);
    });

    it('a failure at any step leaves no account and the link unused', async () => {
      const t = await team();
      const { token, id } = await linkFor(t);
      const before = await counts();
      for (const [target, method] of [[UserRepository, 'create'], [WorkspaceRepository, 'create'], [EnvironmentRepository, 'upsertGlobal'], [WorkspaceRepository, 'addMember']] as const) {
        const spy = jest.spyOn(target as any, method).mockRejectedValueOnce(new Error('boom'));
        try {
          const res = await signUp(token).expect(500);
          expect(res.headers['set-cookie']).toBeUndefined();
          expect(spy).toHaveBeenCalled();
        } finally { spy.mockRestore(); }
        expect(await counts()).toEqual(before);
        expect(await uses(id)).toBe(0);
      }
      await signUp(token).expect(201);
    });

    it('the admin can turn it off: the link still reads, the sign-up is refused', async () => {
      const t = await team();
      const { token, id } = await linkFor(t);
      const admin = await newUser({ isSuperAdmin: true });
      const save = (inviteSignUp: boolean) => request(server).put('/api/admin/config').set('Cookie', cookieOf(admin)).send({ auth: { inviteSignUp } }).expect(200);
      expect((await request(server).get('/api/auth/config')).body.inviteSignUp).toBe(true);
      try {
        await save(false);
        expect((await request(server).get('/api/auth/config')).body.inviteSignUp).toBe(false);
        expect((await read(token).expect(200)).body.signUp).toBe(false);
        const before = await counts();
        expect((await signUp(token).expect(403)).body.code).toBe('INVITE_SIGNUP_OFF');
        expect(await counts()).toEqual(before);
        expect(await uses(id)).toBe(0);
      } finally { await save(true); }
      await signUp(token).expect(201);
    });

    it('only people who may manage members see whose email is not verified', async () => {
      const t = await team();
      const { token } = await linkFor(t, 'editor', false);
      const joined = (await signUp(token).expect(201)).body.user;
      const plain = await newUser();
      await WorkspaceRepository.addMember(t.ws.id, plain.id, 'viewer', t.owner.id);
      const members = async (u: any) => (await request(server).get(`/api/workspaces/${t.ws.id}`).set('Cookie', cookieOf(u)).expect(200)).body.members as any[];
      const flagged = (list: any[]) => list.filter((m) => m.emailNotVerified).map((m) => m.userId.id);
      expect(flagged(await members(t.owner))).toEqual([joined.id]);
      for (const u of [plain, (await SqlUser.findByPk(joined.id))!]) {
        const list = await members(u);
        expect(JSON.stringify(list)).not.toMatch(/emailNotVerified|selfRegistered/);
      }
    });

    it('an unproven address gets an email invite only from someone it already shares a workspace with', async () => {
      const known = await team();
      const before = await team();
      await WorkspaceRepository.addMember(before.ws.id, known.owner.id, 'owner', before.owner.id);
      const email = newEmail();
      await WorkspaceRepository.upsertInvite(before.ws.id, email, 'viewer', known.owner.id); // sent before the account existed
      await new Promise((r) => setTimeout(r, 20));
      const squatter = await newUser({ email, selfRegistered: true });
      await WorkspaceRepository.addMember(known.ws.id, squatter.id, 'viewer', known.owner.id);
      const stranger = await team();
      const col = await SqlCollection.create({ workspaceId: stranger.ws.id, name: 'By email', createdBy: stranger.owner.id, roles: JSON.stringify([{ email, role: 'editor' }]) } as any);
      const roles = async () => JSON.parse(((await SqlCollection.findByPk(col.id, { raw: true })) as any).roles);
      const signal = jest.spyOn(socketUtils, 'emitToUser');
      const heard = () => signal.mock.calls.filter((c) => c[0] === String(squatter.id) && c[1] === 'invites:changed').length;
      const invite = (t: { owner: any; ws: any }) => request(server).post(`/api/workspaces/${t.ws.id}/members`).set('Cookie', cookieOf(t.owner)).send({ email, role: 'viewer' });
      const mine = async () => (await request(server).get('/api/invites').set('Cookie', cookieOf(squatter)).expect(200)).body as any[];
      try {
        // The same reply as for anyone, and nothing reaches the account: not on sending, sharing or cancelling.
        expect((await invite(stranger).expect(201)).body).toMatchObject({ message: 'Invite saved' });
        await request(server).put(`/api/collections/${col.id}/access/people`).set('Cookie', cookieOf(stranger.owner)).send({ email, role: 'editor' }).expect(200);
        expect(await mine()).toEqual([]);
        const { id } = (await SqlWorkspaceInvite.findOne({ where: { workspaceId: stranger.ws.id, email } })) as any;
        for (const answer of ['accept', 'decline']) await request(server).post(`/api/invites/${id}/${answer}`).set('Cookie', cookieOf(squatter)).send({}).expect(404);
        // Joining that workspace by link claims neither the invite nor the collection entry.
        const { token } = await linkFor(stranger, 'viewer');
        await request(server).post(`/api/invite-links/${token}/accept`).set('Cookie', cookieOf(squatter)).send({}).expect(200);
        expect(await roles()).toEqual([{ email, role: 'editor' }]);
        expect(await SqlWorkspaceInvite.count({ where: { id } })).toBe(1);
        await SqlWorkspaceMember.destroy({ where: { workspaceId: stranger.ws.id, userId: squatter.id } });
        await request(server).delete(`/api/workspaces/${stranger.ws.id}/invites/${encodeURIComponent(email)}`).set('Cookie', cookieOf(stranger.owner)).expect(200);
        expect(heard()).toBe(0);
        // Someone who shares a workspace with the account: shown, signalled and answerable.
        const friend = await team();
        await WorkspaceRepository.addMember(known.ws.id, friend.owner.id, 'viewer', known.owner.id);
        await invite(friend).expect(201);
        expect(heard()).toBe(1);
        expect((await mine()).map((i) => i.workspaceId)).toEqual([friend.ws.id]);
        await request(server).post(`/api/invites/${(await mine())[0].id}/accept`).set('Cookie', cookieOf(squatter)).send({}).expect(200);
      } finally { signal.mockRestore(); }
    });

    describe('the first SSO sign-in to an account nobody proved', () => {
      const identity = fetchIdentity as unknown as jest.Mock;
      beforeAll(() => setAuth({ googleOAuth: { enabled: true, clientId: 'cid', clientSecret: 'secret', redirectHost: 'rs.example.test' } }));
      afterAll(() => setAuth({ googleOAuth: { enabled: false } }));
      const sso = async (email: string) => {
        identity.mockResolvedValueOnce({ email, name: 'Real Owner' });
        const agent = request.agent(server);
        const { state } = (await agent.get('/api/auth/state').expect(200)).body;
        const cookie = `oauth_state_${state.slice(0, 16)}=${state}`;
        return request(server).post('/api/auth/google').set('Cookie', cookie).send({ code: 'c', state, redirectUri: 'https://rs.example.test/auth/google/callback' });
      };
      /** A squatted account: made through a link, with a session and an access token. */
      const made = async (extra: Record<string, unknown> = {}) => {
        const user = await newUser({ selfRegistered: true, ...extra });
        const { token: bearer } = await AccessTokenRepository.create(String(user.id), 't', 7);
        return { user, bearer, session: cookieOf(user) };
      };
      const meWith = (session: string) => request(server).get('/api/auth/me').set('Cookie', session);
      const withBearer = (t: string) => request(server).get('/api/workspaces').set('Authorization', `Bearer ${t}`);
      const passwordLogin = (email: string) => request(server).post('/api/auth/login').send({ email, password: 'old-password-1' });

      it('removes the password, ends the sessions, revokes the tokens, then clears the flag', async () => {
        const { user, bearer, session } = await made({ mustChangePassword: true });
        await withBearer(bearer).expect(403); // the token is live (a password change is pending)
        const res = await sso(user.email);
        expect(res.status).toBe(200);
        const fresh = (await SqlUser.findByPk(user.id))!;
        expect(fresh).toMatchObject({ selfRegistered: false, mustChangePassword: false, passwordHash: '', tokenVersion: 1 });
        await meWith(session).expect(401);
        expect((await withBearer(bearer).expect(401)).body.code).toBe('TOKEN_REVOKED');
        await passwordLogin(user.email).expect(401);
        const own = String(res.headers['set-cookie']).match(/token=[^;]+/)![0];
        expect((await meWith(own).expect(200)).body.hasPassword).toBe(false);
        expect((await sso(user.email)).status).toBe(200);
        await meWith(own).expect(200); // once: later sign-ins end nothing
      });

      it('empties what was planted around the personal workspace, and leaves other workspaces alone', async () => {
        const { user } = await made({ settings: JSON.stringify({ proxyUrl: 'http://evil.test:8080' }), clientCertificates: JSON.stringify([{ _id: 'c1', host: 'x.test' }]) });
        const accomplice = await newUser();
        const mine = await WorkspaceRepository.create({ name: 'My Workspace', ownerId: String(user.id), isPersonal: true });
        const shared = await team();
        await WorkspaceRepository.addMember(shared.ws.id, user.id, 'editor', shared.owner.id);
        await WorkspaceRepository.addMember(shared.ws.id, accomplice.id, 'viewer', shared.owner.id);
        await WorkspaceRepository.addMember(mine.id, accomplice.id, 'owner', user.id);
        const sides = [];
        for (const [ws, by] of [[mine.id, user.id], [shared.ws.id, shared.owner.id]]) {
          const col = await SqlCollection.create({ workspaceId: ws, name: 'C', createdBy: by, roles: JSON.stringify([{ userId: accomplice.id, role: 'editor' }, { email: 'later@evil.test', role: 'viewer' }]) } as any);
          await WorkspaceRepository.upsertInvite(ws, 'later@evil.test', 'editor', String(by));
          const { link } = await WorkspaceRepository.createInviteLink(ws, String(by), { role: 'editor', singleUse: false, expiresIn: '1h' });
          await SqlSharedLink.create({ shortId: randomUUID().slice(0, 12), token: randomUUID(), collectionId: col.id, workspaceId: ws, createdBy: by } as any);
          sides.push({ ws, col, link });
        }
        const state = async ({ ws, col, link }: any) => ({
          members: (await SqlWorkspaceMember.findAll({ where: { workspaceId: ws }, raw: true }) as any[]).length,
          listed: JSON.parse(((await SqlCollection.findByPk(col.id, { raw: true })) as any).roles).length,
          invites: await SqlWorkspaceInvite.count({ where: { workspaceId: ws } }),
          linkLive: !(await SqlWorkspaceInviteLink.findByPk(link.id))!.revokedAt,
          shares: await SqlSharedLink.count({ where: { workspaceId: ws } }),
        });
        const other = await state(sides[1]);
        const emit = jest.spyOn(socketUtils, 'revokeWorkspaceAccess');
        try {
          expect((await sso(user.email)).status).toBe(200);
          expect(emit).toHaveBeenCalledWith(String(accomplice.id), mine.id);
        } finally { emit.mockRestore(); }
        expect(await state(sides[0])).toEqual({ members: 1, listed: 0, invites: 0, linkLive: false, shares: 0 });
        expect(await state(sides[1])).toEqual(other);
        expect(await SqlWorkspaceMember.findOne({ where: { workspaceId: mine.id, userId: user.id } })).toMatchObject({ role: 'owner' });
        const fresh = (await UserRepository.findById(String(user.id)))!;
        expect(fresh.settings).toEqual({});
        expect(fresh.clientCertificates).toEqual([]);
        const audit = (await SqlAuditLog.findOne({ where: { userId: user.id, action: 'auth.sso_claimed' }, raw: true })) as any;
        expect(JSON.parse(audit.details)).toEqual({ method: 'google', removedMembers: 1, cancelledInvites: 1, revokedInviteLinks: 1, deletedShareLinks: 1 });
      });

      it('an access token being created while the takeover runs does not survive it', async () => {
        const { user, session } = await made();
        await AccessTokenRepository.revokeAllForUser(String(user.id), 'user');
        const spy = jest.spyOn(bcrypt, 'compare').mockImplementationOnce((async () => { await UserRepository.claimUnproven(String(user.id)); return true; }) as any);
        try {
          await request(server).post('/api/auth/access-tokens').set('Cookie', session).send({ name: 'late', expiresInDays: 7, currentPassword: 'old-password-1' }).expect(401);
        } finally { spy.mockRestore(); }
        expect(await AccessTokenRepository.countActive(String(user.id))).toBe(0);
      });

      it('leaves an ordinary account and a suspended one as they were', async () => {
        const plain = await made({ selfRegistered: false });
        expect((await sso(plain.user.email)).status).toBe(200);
        await meWith(plain.session).expect(200);
        await withBearer(plain.bearer).expect(200);
        await passwordLogin(plain.user.email).expect(200);
        const off = await made({ status: 'suspended' });
        expect((await sso(off.user.email)).status).toBe(403);
        expect(await SqlUser.findByPk(off.user.id)).toMatchObject({ selfRegistered: true, passwordHash: off.user.passwordHash, tokenVersion: 0 });
      });

      it('is all or nothing: a failure signs nobody in and changes nothing', async () => {
        const { user, session } = await made();
        const fail = jest.spyOn(AccessTokenRepository, 'revokeAllForUser').mockRejectedValueOnce(new Error('boom'));
        const log = jest.spyOn(console, 'error').mockImplementation(() => {});
        try {
          const res = await sso(user.email);
          expect(res.status).toBe(500);
          expect(res.headers['set-cookie']?.toString() ?? '').not.toContain('token=ey');
        } finally { fail.mockRestore(); log.mockRestore(); }
        expect(await SqlUser.findByPk(user.id)).toMatchObject({ selfRegistered: true, passwordHash: user.passwordHash, tokenVersion: 0 });
        await meWith(session).expect(200);
      });

      it('a password change already under way cannot put the old owner back', async () => {
        const { user, session } = await made();
        const real = bcrypt.hash.bind(bcrypt);
        // bcryptjs compares through `hash` with a callback: only the hashing of the new password (no callback) is caught.
        const spy = jest.spyOn(bcrypt, 'hash').mockImplementation(((p: string, r: any, cb?: any) => (cb
          ? real(p, r, cb)
          : UserRepository.claimUnproven(String(user.id)).then(() => real(p, r)))) as any);
        try {
          await request(server).post('/api/auth/change-password').set('Cookie', session).send({ currentPassword: 'old-password-1', newPassword: 'squatter-again-1' }).expect(401);
        } finally { spy.mockRestore(); }
        expect((await SqlUser.findByPk(user.id))!.passwordHash).toBe('');
        // A right password is not left counted as a wrong guess.
        expect(await counters.get(`pwchange-fail:${user.id}`)).toBe(0);
      });
    });

    it('a finished password reset by email proves the address', async () => {
      const user = await newUser({ selfRegistered: true });
      const token = await tokenFor(user.email);
      expect((await SqlUser.findByPk(user.id))!.selfRegistered).toBe(true);
      await request(server).post('/api/auth/password/reset').send({ token, password: 'new-password-1' }).expect(200);
      expect((await SqlUser.findByPk(user.id))!.selfRegistered).toBe(false);
    });

    it('the signed-out read and the sign-up are rate limited', async () => {
      const t = await team();
      const { token, id } = await linkFor(t);
      try {
        await SystemConfigRepository.updateConfig({ server: { rateLimit: { registerMax: 1 } } });
        expect((await signUp(token).expect(429)).body.message).toMatch(/Too many accounts/);
        expect(await uses(id)).toBe(0);
      } finally { await SystemConfigRepository.updateConfig({ server: { rateLimit: { registerMax: 40 } } }); }
      let status = 200;
      for (let i = 0; i < 70 && status !== 429; i++) status = (await read(token)).status;
      expect(status).toBe(429);
    });

    describe('[INVITE-MAIL] the invite email', () => {
      const mail = sendMail as unknown as jest.Mock;
      const setRate = (patch: Record<string, unknown>) => SystemConfigRepository.updateConfig({ server: { rateLimit: patch } } as any);
      beforeAll(() => setRate({ enabled: false }));
      afterAll(() => setRate({ enabled: true }));
      beforeEach(() => mail.mockClear());

      type Team = { owner: any; ws: any };
      const invite = (t: Team, email: string, role = 'editor', by = t.owner) =>
        request(server).post(`/api/workspaces/${t.ws.id}/members`).set('Cookie', cookieOf(by)).send({ email, role });
      const resend = (t: Team, email: string) =>
        request(server).post(`/api/workspaces/${t.ws.id}/invites/${encodeURIComponent(email)}/resend`).set('Cookie', cookieOf(t.owner)).send({});
      const mailsTo = (email: string) => mail.mock.calls.map((c) => c[1]).filter((m) => m.to === email);
      const tokenIn = (m: { text: string }) => /\/invite\/([\w-]{43})/.exec(m.text)![1];
      /** Invites the address and returns the token that was mailed to it. */
      const mailed = async (t: Team, email: string, role = 'editor') => {
        await invite(t, email, role).expect(201);
        return tokenIn(mailsTo(email).at(-1)!);
      };
      const open = (token: string, u: any) => request(server).get(`/api/invite-links/${token}`).set('Cookie', cookieOf(u));
      const accept = (token: string, u: any) => request(server).post(`/api/invite-links/${token}/accept`).set('Cookie', cookieOf(u)).send({});
      const member = (t: Team, userId: string) => SqlWorkspaceMember.findOne({ where: { workspaceId: t.ws.id, userId } });
      /** Lets the next mail to this address out at once (once in 10 minutes otherwise). */
      const cool = (email: string) => counters.del(`invite-mail:addr10:${email}`);
      const dead = async (token: string, email: string) => {
        expect([404, 410]).toContain((await read(token)).status);
        const before = await counts();
        expect([404, 410]).toContain((await signUp(token, { email })).status);
        expect(await counts()).toEqual(before);
      };

      it('mails a link to the public URL; only its hash is kept and nothing tells the inviter the token', async () => {
        const t = await team();
        const email = newEmail();
        const res = await invite(t, email).set('Host', 'evil.example').expect(201);
        expect(res.body).toEqual({ message: 'Invite saved', invite: { email, role: 'editor' }, emailSent: true });
        const [m] = mailsTo(email);
        const token = tokenIn(m);
        expect(m.text).toContain(`https://rs.example.test/invite/${token}`);
        expect(m.html).toContain('Join the workspace');
        expect(m.text).toContain('7 days');
        const row = (await SqlInviteMail.findOne({ where: { email }, raw: true })) as any;
        expect(row.tokenHash).toBe(crypto.createHash('sha256').update(token).digest('hex'));
        expect(JSON.stringify(row)).not.toContain(token);
        expect(new Date(row.expiresAt).getTime() - Date.now()).toBeGreaterThan(6.9 * 86_400_000);
        for (const path of [`/api/workspaces/${t.ws.id}`, `/api/workspaces/${t.ws.id}/invite-links`, `/api/workspaces/${t.ws.id}/activity`]) {
          expect((await request(server).get(path).set('Cookie', cookieOf(t.owner)).expect(200)).text).not.toContain(token);
        }
        const audit = (await SqlAuditLog.findAll({ where: { action: 'workspace.invite.email', targetId: t.ws.id }, raw: true })) as any[];
        expect(audit).toHaveLength(1);
        expect(audit[0].userId).toBe(t.owner.id);
        expect(JSON.stringify(audit)).toContain(email);
        expect(JSON.stringify(audit)).not.toContain(token);
      });

      it('says sent only when the mail server took it, and no email when email is not set up', async () => {
        const t = await team();
        const failed = newEmail();
        mail.mockRejectedValueOnce(new Error('550 no'));
        expect((await invite(t, failed).expect(201)).body).toEqual({ message: 'Invite saved', invite: { email: failed, role: 'editor' }, emailSent: false, emailFailed: true });
        expect(await SqlWorkspaceInvite.count({ where: { email: failed } })).toBe(1);
        expect(await SqlInviteMail.count({ where: { email: failed } })).toBe(0);
        try {
          await setAuth({ publicUrl: '' });
          const off = newEmail();
          expect((await invite(t, off).expect(201)).body).toEqual({ message: 'Invite saved', invite: { email: off, role: 'editor' }, emailSent: false });
          expect(mailsTo(off)).toEqual([]);
        } finally { await setAuth({ publicUrl: 'https://rs.example.test' }); }
      });

      it('a new account from the mailed link has the address fixed, is proven, joins once and sees the other invites', async () => {
        const t = await team();
        const other = await team();
        const email = newEmail();
        await WorkspaceRepository.upsertInvite(other.ws.id, email, 'viewer', other.owner.id);
        await new Promise((r) => setTimeout(r, 20));
        const token = await mailed(t, email, 'viewer');
        expect((await read(token).expect(200)).body).toMatchObject({ workspaceName: t.ws.name, role: 'viewer', email, hasAccount: false, signUp: true });
        const before = await counts();
        expect((await signUp(token, { email: newEmail() }).expect(403)).body.message).toBe('This invite was sent to another email');
        try {
          await setAuth({ allowedEmailDomains: ['@allowed.test'] });
          expect((await signUp(token, { email }).expect(403)).body.message).toBe('Email domain not allowed');
          await setAuth({ allowedEmailDomains: [], inviteSignUp: false });
          expect((await signUp(token, { email }).expect(403)).body.code).toBe('INVITE_SIGNUP_OFF');
        } finally { await setAuth({ allowedEmailDomains: [], inviteSignUp: true }); }
        expect(await counts()).toEqual(before);

        const spy = jest.spyOn(WorkspaceRepository, 'addMember').mockRejectedValueOnce(new Error('boom'));
        try { await signUp(token, { email }).expect(500); } finally { spy.mockRestore(); }
        expect(await counts()).toEqual(before); // nothing kept, and the link still works

        const res = await signUp(token, { email: email.toUpperCase() }).expect(201);
        const user = (await SqlUser.findByPk(res.body.user.id))!;
        expect(user).toMatchObject({ email, selfRegistered: false });
        expect(await member(t, user.id)).toMatchObject({ role: 'viewer', invitedBy: t.owner.id });
        expect(await SqlWorkspaceInvite.count({ where: { workspaceId: t.ws.id, email } })).toBe(0);
        const session = String(res.headers['set-cookie']).match(/token=[^;]+/)![0];
        expect((await request(server).get('/api/invites').set('Cookie', session).expect(200)).body.map((i: any) => i.workspaceId)).toEqual([other.ws.id]);
        expect((await read(token).expect(410)).body.message).toBe('This invite was already used');
        await signUp(token, { email }).expect(410);
      });

      it('cancel, decline, another way in, a change of role, expiry and a demoted inviter all kill the mailed link', async () => {
        const t = await team();
        const cancelled = newEmail();
        const c = await mailed(t, cancelled);
        await request(server).delete(`/api/workspaces/${t.ws.id}/invites/${encodeURIComponent(cancelled)}`).set('Cookie', cookieOf(t.owner)).expect(200);
        await dead(c, cancelled);
        await invite(t, cancelled).expect(201); // over the limit: no new mail, and the old link stays dead
        await dead(c, cancelled);

        for (const answer of ['decline', 'accept']) {
          const u = await newUser();
          const token = await mailed(t, u.email);
          const { id } = (await request(server).get('/api/invites').set('Cookie', cookieOf(u)).expect(200)).body[0];
          await request(server).post(`/api/invites/${id}/${answer}`).set('Cookie', cookieOf(u)).send({}).expect(200);
          if (answer === 'decline') await accept(token, u).expect((r) => expect([404, 410]).toContain(r.status));
          else expect((await accept(token, u).expect(200)).body.alreadyMember).toBe(true);
          if (answer === 'decline') expect(await member(t, u.id)).toBeNull();
        }

        const changed = newEmail();
        const before = await mailed(t, changed, 'viewer');
        await invite(t, changed, 'owner').expect(201);
        await dead(before, changed);
        await invite(t, changed, 'viewer').expect(201); // back again: still dead
        await dead(before, changed);

        const late = newEmail();
        const l = await mailed(t, late);
        await SqlInviteMail.update({ expiresAt: new Date(Date.now() - 1000) }, { where: { email: late } });
        expect((await read(l).expect(410)).body.message).toBe('This invite has expired');
        expect(await SqlWorkspaceInvite.count({ where: { email: late } })).toBe(1); // the invite itself waits on

        const demoted = await team();
        const email = newEmail();
        const d = await mailed(demoted, email);
        await SqlWorkspaceMember.update({ role: 'editor' }, { where: { workspaceId: demoted.ws.id, userId: demoted.owner.id } });
        await dead(d, email);
      });

      it('Send again replaces the link; a failed Send again keeps the old one; owners only, waiting invites only', async () => {
        const t = await team();
        const email = newEmail();
        const first = await mailed(t, email);
        await cool(email);
        mail.mockRejectedValueOnce(new Error('down'));
        expect((await resend(t, email).expect(200)).body).toEqual({ emailSent: false, emailFailed: true });
        await read(first).expect(200);
        await cool(email);
        expect((await resend(t, email).expect(200)).body).toEqual({ emailSent: true });
        const second = tokenIn(mailsTo(email).at(-1)!);
        expect(second).not.toBe(first);
        await dead(first, email);
        await read(second).expect(200);
        await resend(t, newEmail()).expect(404);
        const editor = await newUser();
        await WorkspaceRepository.addMember(t.ws.id, editor.id, 'editor', t.owner.id);
        await request(server).post(`/api/workspaces/${t.ws.id}/invites/${encodeURIComponent(email)}/resend`).set('Cookie', cookieOf(editor)).send({}).expect(403);
      });

      it('signed in with the invited email: accepting joins and proves the address; with another email nothing is joined', async () => {
        const t = await team();
        const email = newEmail();
        const token = await mailed(t, email, 'viewer');
        const me = await newUser({ email, selfRegistered: true }); // made after the invite, by a sender it does not know
        const stranger = await newUser();
        expect((await open(token, stranger).expect(200)).body).toEqual({ otherAccount: true, sentTo: email });
        expect((await accept(token, stranger).expect(403)).body.code).toBe('OTHER_EMAIL');
        expect(await member(t, stranger.id)).toBeNull();
        expect((await open(token, me).expect(200)).body).toMatchObject({ workspaceId: t.ws.id, role: 'viewer', alreadyMember: false });
        await accept(token, me).expect(200);
        expect(await member(t, me.id)).toMatchObject({ role: 'viewer' });
        expect((await SqlUser.findByPk(me.id))!.selfRegistered).toBe(false);
        expect(await SqlWorkspaceInvite.count({ where: { workspaceId: t.ws.id, email } })).toBe(0);
      });

      it('an account somebody else made with the address: the mail owner resets the password and the maker keeps nothing', async () => {
        const t = await team();
        const email = newEmail();
        const squatter = await newUser({ email, selfRegistered: true, settings: JSON.stringify({ proxyUrl: 'http://evil.test:8080' }), clientCertificates: JSON.stringify([{ _id: 'c1' }]) });
        const accomplice = await newUser();
        const mine = await WorkspaceRepository.create({ name: 'My Workspace', ownerId: squatter.id, isPersonal: true });
        await WorkspaceRepository.addMember(mine.id, accomplice.id, 'owner', squatter.id);
        await SqlWorkspaceScriptHost.create({ workspaceId: mine.id, host: 'evil.test', source: 'manual' } as any);
        const { token: bearer } = await AccessTokenRepository.create(String(squatter.id), 't', 7);
        const session = cookieOf(squatter);
        const token = await mailed(t, email, 'viewer');
        expect((await read(token).expect(200)).body).toMatchObject({ email, hasAccount: true });
        expect((await signUp(token, { email }).expect(409)).body.code).toBe('EMAIL_TAKEN');

        mail.mockClear();
        await forgot(email).expect(202);
        await flush();
        await request(server).post('/api/auth/password/reset').send({ token: linkToken(mailsTo(email)[0]), password: 'the-owners-pass-1' }).expect(200);

        const fresh = (await SqlUser.findByPk(squatter.id))!;
        expect(fresh).toMatchObject({ selfRegistered: false, authType: 'password', settings: '{}', clientCertificates: '[]' });
        await request(server).get('/api/auth/me').set('Cookie', session).expect(401);
        await request(server).get('/api/workspaces').set('Authorization', `Bearer ${bearer}`).expect(401);
        await request(server).post('/api/auth/login').send({ email, password: 'old-password-1' }).expect(401);
        expect(await SqlWorkspaceMember.count({ where: { workspaceId: mine.id } })).toBe(1);
        expect(await SqlWorkspaceScriptHost.count({ where: { workspaceId: mine.id } })).toBe(0);
        const login = await request(server).post('/api/auth/login').send({ email, password: 'the-owners-pass-1' }).expect(200);
        const own = String(login.headers['set-cookie']).match(/token=[^;]+/)![0];
        await request(server).post(`/api/invite-links/${token}/accept`).set('Cookie', own).send({}).expect(200);
        expect(await member(t, squatter.id)).toMatchObject({ role: 'viewer' });
      });

      it('one address: once in 10 minutes and 3 a day, over the whole server; the reply says the same with and without an account', async () => {
        const known = await newUser();
        for (const email of [newEmail(), known.email]) {
          const [a, b] = [await team(), await team()];
          expect((await invite(a, email).expect(201)).body.emailSent).toBe(true);
          expect((await invite(b, email).expect(201)).body).toEqual({ message: 'Invite saved', invite: { email, role: 'editor' }, emailSent: false, emailFailed: true });
          expect(await SqlWorkspaceInvite.count({ where: { email, workspaceId: b.ws.id } })).toBe(1);
          for (const sent of [true, true, false]) {
            await cool(email);
            expect((await resend(b, email).expect(200)).body.emailSent).toBe(sent);
          }
          expect(mailsTo(email)).toHaveLength(3);
        }
      });

      it('one inviter: 20 an hour and 50 a day; the server: the admin\'s number a day', async () => {
        const t = await team();
        const send = async () => (await invite(t, newEmail()).expect(201)).body.emailSent as boolean;
        for (let i = 0; i < 20; i++) expect(await send()).toBe(true);
        expect(await send()).toBe(false);
        await counters.del(`invite-mail:user-hour:${t.owner.id}`);
        for (let i = 0; i < 20; i++) expect(await send()).toBe(true);
        await counters.del(`invite-mail:user-hour:${t.owner.id}`);
        for (let i = 0; i < 10; i++) expect(await send()).toBe(true);
        await counters.del(`invite-mail:user-hour:${t.owner.id}`);
        expect(await send()).toBe(false);

        const admin = await newUser({ isSuperAdmin: true });
        const save = (inviteMailMax: number) => request(server).put('/api/admin/config').set('Cookie', cookieOf(admin)).send({ server: { rateLimit: { inviteMailMax } } }).expect(200);
        const other = await team();
        await counters.del('invite-mail:server-day');
        try {
          await save(1);
          expect((await invite(other, newEmail()).expect(201)).body.emailSent).toBe(true);
          expect((await invite(other, newEmail()).expect(201)).body.emailSent).toBe(false);
        } finally { await save(500); await counters.del('invite-mail:server-day'); }
      });

      it('names are escaped, cut to 100, on one line, and a name with a web address is left out', async () => {
        const owner = await newUser({ name: 'Win a prize at www.evil.test' });
        const ws = await SqlWorkspace.create({ name: `A & "B"\r\nBcc: x@y ${'n'.repeat(200)}`, ownerId: owner.id } as any);
        await writeWorkspaceMembers(ws.id, [{ userId: owner.id, role: 'owner' }]);
        const email = newEmail();
        await invite({ owner, ws }, email).expect(201);
        const [m] = mailsTo(email);
        expect(m.subject).not.toMatch(/[\r\n]|evil/);
        expect(m.subject).toContain('A workspace owner invited you to A & "B" Bcc');
        expect(m.html).toContain('A &amp; &quot;B&quot; Bcc');
        expect(m.html + m.text).not.toContain('evil.test');
        expect(m.html + m.text + m.subject).not.toContain('n'.repeat(101));
      });

      it('a collection invite mail joins as Limited with that collection; Copy invite link makes its own link that proves nothing', async () => {
        const t = await team();
        const col = await SqlCollection.create({ workspaceId: t.ws.id, name: 'Orders API', createdBy: t.owner.id, roles: '[]' } as any);
        const hidden = await SqlCollection.create({ workspaceId: t.ws.id, name: 'Payroll', createdBy: t.owner.id, roles: '[]' } as any);
        const roles = async (id: string) => JSON.parse(((await SqlCollection.findByPk(id, { raw: true })) as any).roles);
        const share = (email: string) => request(server).put(`/api/collections/${col.id}/access/people`).set('Cookie', cookieOf(t.owner)).send({ email, role: 'viewer' });
        const email = newEmail();
        expect((await share(email).expect(200)).body.emailSent).toBe(true);
        const [m] = mailsTo(email);
        expect(m.subject).toBe('Dana shared “Orders API” with you on reqSpace');
        expect(m.html).toContain('Open the collection');
        expect(m.text).toContain('You can view it.');
        const token = tokenIn(m);
        expect((await read(token).expect(200)).body).toMatchObject({ role: 'limited', collectionName: 'Orders API', email });

        const copy = (body: Record<string, unknown>) => request(server).post(`/api/workspaces/${t.ws.id}/invite-links`).set('Cookie', cookieOf(t.owner)).send({ role: 'limited', singleUse: true, expiresIn: '1d', ...body });
        await copy({ collectionId: col.id }).expect(400);
        await copy({ collectionId: col.id, access: 'viewer', role: 'editor' }).expect(400);
        await copy({ collectionId: randomUUID(), access: 'viewer' }).expect(404);
        const link = (await copy({ collectionId: col.id, access: 'editor' }).expect(201)).body.token as string;
        expect(link).not.toBe(token);
        expect((await read(link).expect(200)).body).toMatchObject({ role: 'limited', collectionName: 'Orders API' });
        expect((await read(link)).body.email).toBeUndefined();

        const byMail = (await signUp(token, { email }).expect(201)).body.user;
        expect(await member(t, byMail.id)).toMatchObject({ role: 'limited' });
        expect(await roles(col.id)).toEqual([{ userId: byMail.id, role: 'viewer' }]);

        const byLink = (await signUp(link).expect(201)).body.user;
        expect((await SqlUser.findByPk(byLink.id))!.selfRegistered).toBe(true);
        expect(await member(t, byLink.id)).toMatchObject({ role: 'limited' });
        expect(await roles(col.id)).toContainEqual({ userId: byLink.id, role: 'editor' });
        expect(await roles(hidden.id)).toEqual([]);

        const signedIn = await newUser();
        const second = (await copy({ collectionId: col.id, access: 'viewer' }).expect(201)).body.token as string;
        await accept(second, signedIn).expect(200);
        expect(await roles(col.id)).toContainEqual({ userId: signedIn.id, role: 'viewer' });
        const third = (await copy({ collectionId: col.id, access: 'viewer' }).expect(201)).body.token as string;
        await SqlCollection.destroy({ where: { id: col.id } });
        await read(third).expect(410);
      });
    });
  });

  it('config reports passwordReset when SMTP and the Public URL are set', async () => {
    expect((await request(server).get('/api/auth/config')).body.passwordReset).toBe(true);
  });

  it('forgot answers 202 with the same body for every address; mail goes only to active users, with the right template', async () => {
    const known = await newUser();
    const sso = await newUser({ passwordHash: '', authType: 'sso' });
    const suspended = await newUser({ status: 'suspended' });
    await SystemConfigRepository.updateConfig({ auth: { googleOAuth: { enabled: true } } });
    mail.mockClear();
    const bodies = [];
    for (const email of [known.email, sso.email, suspended.email, `nobody-${randomUUID()}@example.com`]) {
      const res = await forgot(email);
      expect(res.status).toBe(202);
      bodies.push(res.body);
    }
    expect(new Set(bodies.map((b) => JSON.stringify(b))).size).toBe(1);
    await flush();
    expect(mail).toHaveBeenCalledTimes(2);
    const [reset] = sentTo(known.email);
    expect(reset.subject).toBe('Reset your reqSpace password');
    expect(reset.text).toContain('https://rs.example.test/reset-password?token=');
    const [how] = sentTo(sso.email);
    expect(how.subject).toBe('How you sign in to reqSpace');
    expect(how.text).toContain('Google');
    expect(how.text).toContain('https://rs.example.test/login');
    expect(how.text).not.toContain('reset-password');
    await SystemConfigRepository.updateConfig({ auth: { googleOAuth: { enabled: false } } });
  });

  it('sends at most 3 mails per address per hour but still answers 202', async () => {
    const u = await newUser();
    mail.mockClear();
    for (let i = 0; i < 4; i++) await forgot(u.email).expect(202);
    await flush();
    expect(sentTo(u.email)).toHaveLength(3);
  });

  it('verify: ok for a fresh link, 400 for a broken one and for an expired one', async () => {
    const u = await newUser();
    const token = await tokenFor(u.email);
    const ok = await request(server).get('/api/auth/password/verify').query({ token });
    expect(ok.status).toBe(200);
    expect(ok.body).toEqual({ email: u.email });
    expect((await request(server).get('/api/auth/password/verify').query({ token: 'junk' })).status).toBe(400);
    const h = crypto.createHash('sha256').update(u.passwordHash!).digest('hex').slice(0, 16);
    const expired = jwt.sign({ purpose: 'reset', uid: u.id, v: 0, h }, getJwtSecret() as string, { algorithm: 'HS256', expiresIn: -10 });
    const res = await request(server).get('/api/auth/password/verify').query({ token: expired });
    expect(res.status).toBe(400);
    expect(res.body.message).toBe('This link is invalid or has expired');
    const signup = jwt.sign({ purpose: 'signup', email: u.email }, getJwtSecret() as string, { expiresIn: '1h' });
    expect((await request(server).get('/api/auth/password/verify').query({ token: signup })).status).toBe(400);
  });

  it('reset sets the hash, bumps tokenVersion, revokes access tokens, mails the change, does not sign in; a second use is 400', async () => {
    const u = await newUser();
    const { token: accessToken } = await AccessTokenRepository.create(u.id, 'agent', null);
    const token = await tokenFor(u.email);
    mail.mockClear();
    const res = await request(server).post('/api/auth/password/reset').send({ token, password: 'brand-new-pass-1' });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ message: 'Password changed', email: u.email });
    expect(res.headers['set-cookie']).toBeUndefined();
    const after = (await SqlUser.findByPk(u.id))!;
    expect(await bcrypt.compare('brand-new-pass-1', after.passwordHash!)).toBe(true);
    expect(after.tokenVersion).toBe((u.tokenVersion ?? 0) + 1);
    expect((await AccessTokenRepository.findByToken(accessToken))!.revokedAt).not.toBeNull();
    expect(await SqlAuditLog.count({ where: { userId: u.id, action: 'auth.password_reset' } })).toBe(1);
    await flush();
    expect(sentTo(u.email)[0].subject).toBe('Your reqSpace password was changed');
    // the new password signs in, the old one does not
    expect((await request(server).post('/api/auth/login').send({ email: u.email, password: 'brand-new-pass-1' })).status).toBe(200);
    expect((await request(server).post('/api/auth/login').send({ email: u.email, password: 'old-password-1' })).status).toBe(401);
    // the link is single use
    const again = await request(server).post('/api/auth/password/reset').send({ token, password: 'another-pass-123' });
    expect(again.status).toBe(400);
    expect(again.body.message).toBe('This link is invalid or has expired');
    expect((await request(server).get('/api/auth/password/verify').query({ token })).status).toBe(400);
  });

  it('reset rejects a password shorter than 8 characters with 400 and keeps the link usable', async () => {
    const u = await newUser();
    const token = await tokenFor(u.email);
    const res = await request(server).post('/api/auth/password/reset').send({ token, password: 'short' });
    expect(res.status).toBe(400);
    expect((await request(server).get('/api/auth/password/verify').query({ token })).status).toBe(200);
  });

  it('a link dies when the account is suspended', async () => {
    const u = await newUser();
    const token = await tokenFor(u.email);
    await SqlUser.update({ status: 'suspended' }, { where: { id: u.id } });
    expect((await request(server).post('/api/auth/password/reset').send({ token, password: 'brand-new-pass-1' })).status).toBe(400);
  });

  it('is 429 once one IP asks too often (resetLimiter)', async () => {
    let status = 202;
    for (let i = 0; i < 60 && status !== 429; i++) status = (await forgot(`${randomUUID()}@example.com`)).status;
    expect(status).toBe(429);
    const res = await forgot('x@example.com');
    expect(res.body.message).toBe('Too many reset requests — please try again later.');
  });

  it('is 403 when password reset is off (no SMTP)', async () => {
    await SystemConfigRepository.updateConfig({ auth: { smtp: { enabled: false } }, server: { rateLimit: { registerMax: 1000 } } });
    expect((await request(server).get('/api/auth/config')).body.passwordReset).toBe(false);
    const res = await forgot('x@example.com');
    expect(res.status).toBe(403);
    expect(res.body.message).toBe('Password reset by email is not available');
  });
});
