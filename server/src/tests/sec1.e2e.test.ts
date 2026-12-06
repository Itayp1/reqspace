import { v4 as uuidv4 } from 'uuid';

const port = process.env.TEST_PORT || process.env.PORT || 3005;
const BASE_URL = `http://127.0.0.1:${port}`;

describe('SEC-1: Self-registered users are not superadmins', () => {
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

  let adminCookie = '';
  const setSelfRegistration = async (on: boolean) => {
    const login = await fetch(`${BASE_URL}/api/auth/login`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'admin', password: 'admin123456' }),
    });
    adminCookie = login.headers.get('set-cookie')?.split(';')[0] || '';
    const r = await fetch(`${BASE_URL}/api/admin/config`, {
      method: 'PUT', headers: { 'Content-Type': 'application/json', cookie: adminCookie },
      body: JSON.stringify({ auth: { allowSelfRegistration: on } }),
    });
    expect(r.status).toBe(200);
  };
  const register = (email: string) => fetch(`${BASE_URL}/api/auth/register`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Bob Outsider', email, password: 'Password123!' }),
  });

  it('refuses registration while self-registration is off (the default)', async () => {
    await setSelfRegistration(false);
    expect((await register(`closed.${uuidv4()}@example.com`)).status).toBe(403);
  });

  it('should register a user with isSuperAdmin=false and verify they cannot access admin routes', async () => {
    await setSelfRegistration(true);
    const res = await register(testEmail);

    expect(res.status).toBe(201);
    const body = await res.json() as any;
    expect(body.user.isSuperAdmin).toBe(false);

    cookie = res.headers.get('set-cookie')?.split(';')[0] || '';
    
    const adminRes = await fetch(`${BASE_URL}/api/admin/users`, {
      headers: { 'Cookie': cookie }
    });
    
    expect(adminRes.status).toBe(403);
  });

  afterAll(async () => { await setSelfRegistration(false); });
});
