import { v4 as uuidv4 } from 'uuid';

const port = process.env.TEST_PORT || process.env.PORT || 3005;
const BASE_URL = `http://127.0.0.1:${port}`;

describe('SEC-1: Created users are not superadmins; no password sign-up', () => {
  let cookie: string;
  const testEmail = `bob.${uuidv4()}@example.com`;

  beforeAll(async () => {
    let healthy = false;
    for (let i = 0; i < 30; i++) {
      try {
        const res = await fetch(`${BASE_URL}/api/health`);
        if (res.status === 200) { healthy = true; break; }
      } catch {}
      await new Promise(r => setTimeout(r, 1000));
    }
    if (!healthy) throw new Error('Server not healthy');
  }, 35000);

  it('has no password sign-up route', async () => {
    const res = await fetch(`${BASE_URL}/api/auth/register`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Bob Outsider', email: `closed.${uuidv4()}@example.com`, password: 'Password123!' }),
    });
    expect([401, 404]).toContain(res.status); // never 201: the route is gone
  });

  it('a user created by an admin is not a superadmin and cannot reach admin routes', async () => {
    const login = await fetch(`${BASE_URL}/api/auth/login`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'admin', password: 'admin123456' }),
    });
    const adminCookie = login.headers.get('set-cookie')?.split(';')[0] || '';
    const created = await fetch(`${BASE_URL}/api/admin/users`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', cookie: adminCookie },
      body: JSON.stringify({ name: 'Bob Outsider', email: testEmail, password: 'Password123!' }),
    });
    expect(created.status).toBe(201);
    expect(((await created.json()) as any).isSuperAdmin).toBe(false);

    const bob = await fetch(`${BASE_URL}/api/auth/login`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: testEmail, password: 'Password123!' }),
    });
    expect(bob.status).toBe(200);
    cookie = bob.headers.get('set-cookie')?.split(';')[0] || '';
    const adminRes = await fetch(`${BASE_URL}/api/admin/users`, { headers: { Cookie: cookie } });
    expect(adminRes.status).toBe(403);
  });
});
