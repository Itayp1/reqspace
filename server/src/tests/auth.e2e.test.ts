// Using native Node fetch
import request from 'supertest';
import http from 'http';
import fs from 'fs';
import os from 'os';
import path from 'path';
import crypto, { randomUUID } from 'crypto';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { app, _setDbStatusForTest } from '../index';
import { SqlUser, SqlAccessToken, SqlAuditLog, initSqlModels } from '../db/sql-models';
import { getSequelize, initSequelize } from '../db/sequelize';
import { SystemConfigRepository } from '../repositories/SystemConfigRepository';
import { AccessTokenRepository } from '../repositories/AccessTokenRepository';
import { getJwtSecret } from '../utils/secrets';
import { sendMail } from '../utils/mailer';
import { signToken } from '../middleware/auth';

// Mail never leaves the machine: the password-reset suite below reads what would have been sent.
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
