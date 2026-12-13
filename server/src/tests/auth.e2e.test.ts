// Using native Node fetch
export {};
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


