import { loginSchema, registerSchema } from '../schemas/auth.schemas';
import { fetchIdentity } from '../utils/oauthProviders';

const PERSONAL_TID = '9188040d-6c67-4c5b-b112-36a304b66dad';
const FOREIGN_TID = '11111111-2222-3333-4444-555555555555';

// Runs the Microsoft branch of fetchIdentity against a fake token endpoint whose id_token carries `claims`.
async function microsoftIdentity(tenantId: string | undefined, claims: Record<string, unknown>) {
  const id_token = 'h.' + Buffer.from(JSON.stringify({ aud: 'cid', ...claims })).toString('base64url') + '.s';
  const realFetch = global.fetch;
  global.fetch = jest.fn(async () => ({ json: async () => ({ id_token }) })) as any;
  try {
    return await fetchIdentity('microsoft', { enabled: true, clientId: 'cid', clientSecret: 's', tenantId }, 'code', 'http://x/cb');
  } finally {
    global.fetch = realFetch;
  }
}

describe('SEC14 Microsoft sign-in email trust', () => {
  it.each([
    ['undefined tenant', undefined],
    ['common', 'common'],
    ['organizations', 'organizations'],
  ])('rejects an unverified email on %s', async (_label, tenantId) => {
    await expect(microsoftIdentity(tenantId, { email: 'victim@corp.com', tid: FOREIGN_TID })).rejects.toThrow('email not verified');
  });

  it.each([true, 'true', 1])('accepts an email with xms_edov=%p on common', async (xms_edov) => {
    const id = await microsoftIdentity('common', { email: 'a@corp.com', tid: FOREIGN_TID, xms_edov });
    expect(id.email).toBe('a@corp.com');
  });

  it('accepts a personal Microsoft account (personal tid) on common', async () => {
    const id = await microsoftIdentity('common', { email: 'me@outlook.com', tid: PERSONAL_TID });
    expect(id.email).toBe('me@outlook.com');
  });

  it('accepts an unverified email on common when the admin turned requireVerifiedEmail off', async () => {
    const id_token = 'h.' + Buffer.from(JSON.stringify({ aud: 'cid', email: 'c@corp.com', tid: FOREIGN_TID })).toString('base64url') + '.s';
    const realFetch = global.fetch;
    global.fetch = jest.fn(async () => ({ json: async () => ({ id_token }) })) as any;
    try {
      const cfg = { enabled: true, clientId: 'cid', clientSecret: 's', tenantId: 'common' };
      await expect(fetchIdentity('microsoft', cfg, 'code', 'http://x/cb')).rejects.toThrow('email not verified');
      expect((await fetchIdentity('microsoft', { ...cfg, requireVerifiedEmail: false }, 'code', 'http://x/cb')).email).toBe('c@corp.com');
    } finally {
      global.fetch = realFetch;
    }
  });

  it('accepts any email from a specific tenant without xms_edov', async () => {
    const id = await microsoftIdentity(FOREIGN_TID, { email: 'b@corp.com', tid: FOREIGN_TID });
    expect(id.email).toBe('b@corp.com');
  });
});


describe('loginSchema email handling', () => {
  it('trims surrounding spaces (A1.6)', () => {
    const r = loginSchema.safeParse({ email: '  a@b.com  ', password: 'x' });
    expect(r.success && r.data.email).toBe('a@b.com');
  });
  it('accepts a bare username', () => {
    expect(loginSchema.safeParse({ email: 'admin', password: 'x' }).success).toBe(true);
  });
  it.each(['a@', '@b.com', 'a@b'])('rejects malformed email %s (A1.7)', (email) => {
    expect(loginSchema.safeParse({ email, password: 'x' }).success).toBe(false);
  });
});

describe('registerSchema', () => {
  it('trims email and name, rejects overlong names (A2.5)', () => {
    const ok = registerSchema.safeParse({ name: ' Bob ', email: ' b@c.com ', password: '12345678' });
    expect(ok.success && ok.data.email).toBe('b@c.com');
    expect(ok.success && ok.data.name).toBe('Bob');
    expect(registerSchema.safeParse({ name: 'n'.repeat(3000), email: 'b@c.com', password: '12345678' }).success).toBe(false);
  });
});
