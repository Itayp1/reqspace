import { validate } from '../middleware/validate';
import { updateSettingsSchema, changePasswordSchema, loginSchema, registerSchema } from '../schemas/auth.schemas';
import { fetchIdentity } from '../utils/oauthProviders';
import { updateConfigSchema } from '../schemas/admin.schemas';
import request from 'supertest';
import { app } from '../index';

function run(schema: any, body: unknown) {
  let status = 200;
  let passed = false;
  const req: any = { body };
  const res: any = { status: (s: number) => { status = s; return res; }, json: () => res };
  validate(schema)(req, res, () => { passed = true; });
  return { status, passed, body: req.body };
}

it('keeps unknown keys through a passthrough schema (the route drops them)', () => {
  const r = run(updateSettingsSchema, { timeout: 5, somethingElse: 1 });
  expect(r.passed).toBe(true);
  expect(r.body.somethingElse).toBe(1);
});

it('TABS-LIMIT: maxOpenTabs is a whole number from 5 to 50', () => {
  for (const v of [5, 20, 50]) expect(run(updateSettingsSchema, { maxOpenTabs: v }).passed).toBe(true);
  for (const v of [4, 51, 20.5, '20']) expect(run(updateSettingsSchema, { maxOpenTabs: v }).status).toBe(400);
});

it('WATCH: watchedVariables holds names and sources only, never a value', () => {
  const list = (item: object) => ({ watchedVariables: { ws1: [item] } });
  expect(run(updateSettingsSchema, list({ scope: 'profile', key: 'token' })).passed).toBe(true);
  expect(run(updateSettingsSchema, list({ scope: 'collection', key: 'host', collectionId: 'c1' })).passed).toBe(true);
  expect(run(updateSettingsSchema, list({ scope: 'profile', key: 'token', value: 'x' })).status).toBe(400);
  expect(run(updateSettingsSchema, list({ scope: 'other', key: 'token' })).status).toBe(400);
});

it('forces every other object schema to be strict', () => {
  expect(run(changePasswordSchema, { newPassword: 'long-enough-1', extra: 1 }).status).toBe(400);
});

describe("authSchemas", () => {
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
});

describe("changePasswordSchema", () => {
// TEST-1 trap: the forced first-login password change (mustChangePassword)
// is exempt from proving the current password — see routes/auth.ts's
// handler. Making currentPassword required in the schema rejects that
// request with 400 before the handler's own exemption ever runs, which
// breaks both ForcePasswordChangeModal.tsx (which only ever sends
// newPassword) and the Playwright/e2e fixtures that walk the seeded
// admin/admin superadmin through it.
describe('changePasswordSchema', () => {
  it('allows a bare newPassword (the forced first-login change)', () => {
    const result = changePasswordSchema.safeParse({ newPassword: 'admin123456' });
    expect(result.success).toBe(true);
  });

  it('still accepts currentPassword when provided (the normal change)', () => {
    const result = changePasswordSchema.safeParse({ currentPassword: 'old', newPassword: 'admin123456' });
    expect(result.success).toBe(true);
  });

  it('still requires newPassword', () => {
    const result = changePasswordSchema.safeParse({ currentPassword: 'old' });
    expect(result.success).toBe(false);
  });
});
});

describe("adminConfigSchema", () => {
// AdminPage.saveConfig PUTs the whole config document (minus id/timestamps).
// validate() re-parses that body with .strict(). Nested keys missing from the
// schema are stripped, so the handler merges a partial document and the
// settings form's SMTP, Google OAuth, and proxy credential edits never persist.
const uiPayload = {
  auth: {
    mode: 'login' as const,
    headerName: 'X-Auth-User',
    allowedEmailDomains: [] as string[],
    jwtTtlDays: 7,
    jwtRefreshHoursBeforeExpiry: 24,
    googleOAuth: { enabled: true, clientId: 'cid', clientSecret: 'csecret' },
    smtp: {
      enabled: true,
      host: 'smtp.example.com',
      port: 587,
      user: 'mailer',
      pass: 'secret',
      fromAddress: 'noreply@example.com',
    },
  },
  history: { maxRequestBodyKB: 5120, maxTotalPerUserMB: 25, cleanupPolicy: 'fifo' as const },
  proxy: {
    allowPrivateTargets: false,
  },
};

describe('updateConfigSchema', () => {
  it('keeps the admin settings payload the UI saves', () => {
    const parsed = updateConfigSchema.strict().safeParse(uiPayload);
    expect(parsed.success).toBe(true);
    if (!parsed.success) return;
    expect(parsed.data.auth?.smtp).toEqual(uiPayload.auth.smtp);
    expect(parsed.data.auth?.googleOAuth).toEqual(uiPayload.auth.googleOAuth);
    expect(parsed.data.auth?.allowedEmailDomains).toEqual([]);
    expect(parsed.data.history).toEqual(uiPayload.history);
    expect(parsed.data.proxy).toEqual(uiPayload.proxy);
  });

  it('still accepts a partial auth update', () => {
    const parsed = updateConfigSchema.strict().safeParse({ auth: { allowedEmailDomains: ['@example.test'] } });
    expect(parsed.success).toBe(true);
  });

  it('drops the retired allowSelfRegistration setting', () => {
    const parsed = updateConfigSchema.strict().safeParse({ auth: { allowSelfRegistration: true } });
    expect(parsed.success && parsed.data.auth).not.toHaveProperty('allowSelfRegistration');
  });
});
});

describe("sec9", () => {
describe('SEC-9: Zod validation', () => {
  it('every POST/PUT/PATCH route must have validate middleware', () => {
    const stack = app._router.stack;
    const routes: { method: string, path: string, middlewares: string[] }[] = [];
    
    // Express internals traversal
    function traverse(layer: any, prefix = '') {
      if (layer.route) {
        const methods = Object.keys(layer.route.methods).filter(m => ['post', 'put', 'patch'].includes(m));
        if (methods.length > 0) {
          const mws = layer.route.stack.map((s: any) => s.name);
          for (const m of methods) {
            routes.push({ method: m, path: prefix + layer.route.path, middlewares: mws });
          }
        }
      } else if (layer.name === 'router' && layer.handle.stack) {
        const p = prefix + (layer.regexp.source !== '^\\/?$' ? layer.regexp.source.replace('^\\/', '/').replace('\\/?(?=\\/|$)', '').replace(/\\\//g, '/') : '');
        layer.handle.stack.forEach((l: any) => traverse(l, p));
      }
    }
    
    stack.forEach((l: any) => traverse(l));
    
    const missing = routes.filter(r => !r.middlewares.some(m => m === 'validateMiddleware'));
    
    // There might be some routes like POST /logout which we skipped, but wait, I added validate(z.any()) to logout!
    if (missing.length > 0) {
      throw new Error('The following routes are missing Zod validation:\n' + missing.map(r => `${r.method} ${r.path}`).join('\n'));
    }
    expect(missing.length).toBe(0);
  });
});
});
