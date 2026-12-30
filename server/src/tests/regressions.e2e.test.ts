/**
 * Regression tests for the faults fixed in the 2026-10-14 review. Each block
 * names the bug it pins; every one of these failed (404, 400, wrong data or
 * orphaned rows) before the fix.
 *
 * Runs against a live server like the other *.e2e tests
 * (`node scripts/run-server-e2e.js`).
 */
export {};
const port = process.env.TEST_PORT || process.env.PORT || 3005;
const BASE_URL = `http://127.0.0.1:${port}`;
jest.setTimeout(60_000);

type Json = any;

async function call(method: string, path: string, cookie: string, body?: unknown, headers: Record<string, string> = {}): Promise<{ status: number; data: Json }> {
  const res = await fetch(`${BASE_URL}/api${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...(cookie ? { cookie } : {}), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let data: Json = text;
  try { data = text ? JSON.parse(text) : null; } catch { /* not json */ }
  return { status: res.status, data };
}

async function login(email: string, password: string): Promise<string> {
  const res = await fetch(`${BASE_URL}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  if (res.status !== 200) throw new Error(`login ${email} -> ${res.status}`);
  return res.headers.get('set-cookie')!.split(';')[0];
}

// Self-registration is closed by default, so users are created the way an admin would:
// create (single-use password), log in, then replace that password.
async function register(name: string, email: string): Promise<{ cookie: string; id: string }> {
  const created = await call('POST', '/admin/users', admin, { name, email, password: 'temp-password-1' });
  if (created.status !== 201) throw new Error(`create ${email} -> ${created.status} ${JSON.stringify(created.data)}`);
  const first = await login(email, 'temp-password-1');
  const changed = await call('POST', '/auth/change-password', first, { newPassword: 'password123' });
  if (changed.status !== 200) throw new Error(`change-password ${email} -> ${changed.status}`);
  return { cookie: await login(email, 'password123'), id: created.data.user?.id ?? created.data._id ?? created.data.id };
}

const ts = Date.now();
let admin = '';

beforeAll(async () => {
  for (let i = 0; i < 30; i++) {
    try {
      const res = await fetch(`${BASE_URL}/api/health`);
      if (res.status === 200) break;
    } catch { /* not up yet */ }
    await new Promise(r => setTimeout(r, 1000));
  }
  admin = await login('admin', 'admin123456');
});

async function newWorkspace(cookie: string, name: string): Promise<string> {
  const r = await call('POST', '/workspaces', cookie, { name });
  expect(r.status).toBe(201);
  return r.data._id;
}

describe('admin user management (routes were missing: every button 404d)', () => {
  it('promotes, revokes, suspends, reactivates and deletes a user', async () => {
    const u = await register('Managed User', `managed_${ts}@example.com`);

    let r = await call('POST', `/admin/users/${u.id}/promote`, admin, {});
    expect(r.status).toBe(200);
    expect(r.data.isSuperAdmin).toBe(true);
    expect(r.data.passwordHash).toBeUndefined();

    r = await call('POST', `/admin/users/${u.id}/revoke`, admin, {});
    expect(r.status).toBe(200);
    expect(r.data.isSuperAdmin).toBe(false);

    r = await call('POST', `/admin/users/${u.id}/suspend`, admin, { suspended: true });
    expect(r.status).toBe(200);
    expect(r.data.status).toBe('suspended');
    // A suspended account loses its session on the next request.
    expect((await call('GET', '/auth/me', u.cookie)).status).toBe(401);

    r = await call('POST', `/admin/users/${u.id}/suspend`, admin, { suspended: false });
    expect(r.data.status).toBe('active');

    r = await call('DELETE', `/admin/users/${u.id}`, admin);
    expect(r.status).toBe(200);
    expect(r.data.workspacesDeleted).toBe(1); // their personal workspace
    const users = await call('GET', '/admin/users?limit=200', admin);
    expect(users.data.users.some((x: Json) => x._id === u.id)).toBe(false);
  });

  it('lists admin workspaces by scope (team / personal / all) with counts that follow q, and pages with a cursor', async () => {
    const u = await register(`Scope Owner ${ts}`, `scope_owner_${ts}@example.com`);
    const team = await newWorkspace(u.cookie, `Scope Team ${ts}`);
    const team2 = await newWorkspace(u.cookie, `Scope Team Two ${ts}`);
    const q = encodeURIComponent(`scope_owner_${ts}`); // matches by owner email
    const all = await call('GET', `/admin/workspaces?scope=all&q=${q}`, admin);
    expect(all.data.counts).toEqual({ team: 2, personal: 1 });
    expect(all.data.workspaces).toHaveLength(3);
    const t = await call('GET', `/admin/workspaces?scope=team&q=${q}`, admin);
    expect(t.data.workspaces.map((w: Json) => w._id).sort()).toEqual([team, team2].sort());
    expect(t.data.workspaces.every((w: Json) => !w.isPersonal)).toBe(true);
    expect(t.data.counts).toEqual({ team: 2, personal: 1 }); // counts ignore scope
    const p = await call('GET', `/admin/workspaces?scope=personal&q=${q}`, admin);
    expect(p.data.workspaces).toHaveLength(1);
    expect(p.data.workspaces[0].isPersonal).toBe(true);
    // q also matches the workspace name; counts follow q
    const byName = await call('GET', `/admin/workspaces?scope=team&q=${encodeURIComponent(`Scope Team Two ${ts}`)}`, admin);
    expect(byName.data.workspaces.map((w: Json) => w._id)).toEqual([team2]);
    expect(byName.data.counts).toEqual({ team: 1, personal: 0 });
    // cursor paging
    const page1 = await call('GET', `/admin/workspaces?scope=all&q=${q}&limit=2`, admin);
    expect(page1.data.workspaces).toHaveLength(2);
    expect(page1.data.nextCursor).toBeTruthy();
    const page2 = await call('GET', `/admin/workspaces?scope=all&q=${q}&limit=2&cursor=${page1.data.nextCursor}`, admin);
    expect(page2.data.workspaces).toHaveLength(1);
    expect(page2.data.nextCursor).toBeNull();
    // without scope the endpoint still lists everything
    expect((await call('GET', `/admin/workspaces?q=${q}`, admin)).data.workspaces).toHaveLength(3);
  });

  it('refuses to act on yourself or remove the last super admin', async () => {
    const me = await call('GET', '/auth/me', admin);
    expect((await call('POST', `/admin/users/${me.data.id}/revoke`, admin, {})).status).toBe(400);
    expect((await call('POST', `/admin/users/${me.data.id}/suspend`, admin, { suspended: true })).status).toBe(400);
    expect((await call('DELETE', `/admin/users/${me.data.id}`, admin)).status).toBe(400);
    expect((await call('POST', '/admin/users/not-a-uuid/promote', admin, {})).status).toBe(400);
  });

  it('transfers a workspace of a deleted owner to the admin when chosen', async () => {
    const owner = await register('Owner To Delete', `owner_del_${ts}@example.com`);
    const wsId = await newWorkspace(owner.cookie, `Solo WS ${ts}`);
    expect((await call('POST', `/workspaces/${wsId}/collections`, owner.cookie, { name: 'Content' })).status).toBe(201);
    expect((await call('DELETE', `/admin/users/${owner.id}`, admin)).status).toBe(409);
    const plan = await call('GET', `/admin/users/${owner.id}/deletion-preview`, admin);
    expect(plan.data.decide.map((w: Json) => w._id)).toEqual([wsId]);
    const r = await call('DELETE', `/admin/users/${owner.id}`, admin, { transferWorkspaceIds: [wsId], deleteWorkspaceIds: [] });
    expect(r.data.workspacesTransferred).toBe(1);
    const ws = await call('GET', `/workspaces/${wsId}`, admin);
    expect(ws.status).toBe(200);
    const me = await call('GET', '/auth/me', admin);
    expect(ws.data.ownerId).toBe(me.data.id);
    expect(ws.data.members.some((m: Json) => (m.userId?._id ?? m.userId) === me.data.id && m.role === 'owner')).toBe(true);
  });

  it('non-admins get 403', async () => {
    const u = await register('Plain User', `plain_${ts}@example.com`);
    expect((await call('POST', `/admin/users/${u.id}/promote`, u.cookie, {})).status).toBe(403);
  });
});

describe('admin config keeps SMTP and Google OAuth (they were stripped by the schema)', () => {
  it('stores smtp + googleOAuth and masks the secrets on read', async () => {
    const r = await call('PUT', '/admin/config', admin, {
      auth: {
        smtp: { enabled: true, host: 'smtp.example.test', port: 2525, user: 'mailer', pass: 's3cret', fromAddress: 'noreply@example.test' },
        googleOAuth: { enabled: false, clientId: `client-${ts}`, clientSecret: 'g-secret' },
      },
    });
    expect(r.status).toBe(200);
    const cfg = await call('GET', '/admin/config', admin);
    expect(cfg.data.auth.smtp.host).toBe('smtp.example.test');
    expect(cfg.data.auth.smtp.port).toBe(2525);
    expect(cfg.data.auth.smtp.pass).not.toBe('s3cret');
    expect(cfg.data.auth.googleOAuth.clientId).toBe(`client-${ts}`);
    expect(cfg.data.auth.googleOAuth.clientSecret).not.toBe('g-secret');

    // Echoing the masked value back leaves the stored secret alone.
    await call('PUT', '/admin/config', admin, { auth: { smtp: { pass: cfg.data.auth.smtp.pass } } });
    const again = await call('GET', '/admin/config', admin);
    expect(again.data.auth.smtp.pass).toBe(cfg.data.auth.smtp.pass);

    // Leave SMTP off: a ready mail server turns sign-up email-first and later suites register by password.
    await call('PUT', '/admin/config', admin, { auth: { smtp: { enabled: false } } });
  });

  it('SMTP test reports an unreachable server as a 400 with the reason', async () => {
    // A private target is refused up front (Q9.2) unless an admin allows it (Q8.6).
    const blocked = await call('POST', '/admin/test-smtp', admin, { host: '127.0.0.1', port: 1, user: '', pass: '' });
    expect(blocked.status).toBe(400);
    expect(String(blocked.data.message)).toMatch(/private network/);

    await call('PUT', '/admin/config', admin, { proxy: { allowPrivateTargets: true } });
    try {
      const r = await call('POST', '/admin/test-smtp', admin, { host: '127.0.0.1', port: 1, user: '', pass: '' });
      expect(r.status).toBe(400);
      expect(String(r.data.message)).toMatch(/SMTP connection failed/);
    } finally {
      await call('PUT', '/admin/config', admin, { proxy: { allowPrivateTargets: false } });
    }
  });
});

describe('environment duplicate (route was missing)', () => {
  it('duplicates into the same workspace and copies into another one', async () => {
    const u = await register('Env User', `env_dup_${ts}@example.com`);
    const wsA = await newWorkspace(u.cookie, `Env A ${ts}`);
    const wsB = await newWorkspace(u.cookie, `Env B ${ts}`);
    const env = await call('POST', `/workspaces/${wsA}/environments`, u.cookie, {
      name: 'Staging', variables: [{ key: 'host', initialValue: 'a', currentValue: 'a', enabled: true }],
    });
    expect(env.status).toBe(201);

    const dup = await call('POST', `/environments/${env.data._id}/duplicate`, u.cookie, {});
    expect(dup.status).toBe(201);
    expect(dup.data.name).toBe('Staging (Copy)');
    expect(dup.data.workspaceId).toBe(wsA);
    expect(dup.data.variables[0].key).toBe('host');

    const copy = await call('POST', `/environments/${env.data._id}/duplicate`, u.cookie, { workspaceId: wsB });
    expect(copy.status).toBe(201);
    expect(copy.data.workspaceId).toBe(wsB);
    const listB = await call('GET', `/workspaces/${wsB}/environments`, u.cookie);
    expect(listB.data.map((e: Json) => e.name)).toContain('Staging (Copy)');
  });

  it('R5-ENV-SAME-NAME: a same-named create gets a unique name; a rename to a taken name is refused', async () => {
    const u = await register('Env Name User', `env_name_${ts}@example.com`);
    const ws = await newWorkspace(u.cookie, `Env Name ${ts}`);
    const a = await call('POST', `/workspaces/${ws}/environments`, u.cookie, { name: 'Mock local', variables: [] });
    const b = await call('POST', `/workspaces/${ws}/environments`, u.cookie, { name: 'Mock local', variables: [] });
    expect(a.data.name).toBe('Mock local');
    expect(b.status).toBe(201);
    expect(b.data.name).toBe('Mock local (2)');
    const clash = await call('PUT', `/environments/${b.data._id}`, u.cookie, { name: 'Mock local' });
    expect(clash.status).toBe(409);
    expect(clash.data.message).toMatch(/already/i);
    const same = await call('PUT', `/environments/${b.data._id}`, u.cookie, { name: 'Mock local (2)' });
    expect(same.status).toBe(200);
  });

  it('needs editor rights on the target workspace', async () => {
    const owner = await register('Env Owner', `env_owner_${ts}@example.com`);
    const outsider = await register('Env Outsider', `env_out_${ts}@example.com`);
    const ws = await newWorkspace(owner.cookie, `Env Owner WS ${ts}`);
    const env = await call('POST', `/workspaces/${ws}/environments`, owner.cookie, { name: 'Prod', variables: [] });
    const outsiderWs = await newWorkspace(outsider.cookie, `Outsider WS ${ts}`);
    // Cannot read the source...
    expect((await call('POST', `/environments/${env.data._id}/duplicate`, outsider.cookie, { workspaceId: outsiderWs })).status).toBe(403);
    // ...and cannot write into a workspace they are not in.
    expect((await call('POST', `/environments/${env.data._id}/duplicate`, owner.cookie, { workspaceId: outsiderWs })).status).toBe(403);
  });
});

describe('cascading deletes (subtrees and workspaces used to leave orphans)', () => {
  it('deleting a folder removes nested folders and every request inside them', async () => {
    const u = await register('Cascade User', `cascade_${ts}@example.com`);
    const ws = await newWorkspace(u.cookie, `Cascade WS ${ts}`);
    const col = (await call('POST', `/workspaces/${ws}/collections`, u.cookie, { name: 'C' })).data;
    const top = (await call('POST', `/collections/${col._id}/folders`, u.cookie, { name: 'top' })).data;
    const mid = (await call('POST', `/collections/${col._id}/folders`, u.cookie, { name: 'mid', parentFolderId: top._id })).data;
    const leaf = (await call('POST', `/collections/${col._id}/folders`, u.cookie, { name: 'leaf', parentFolderId: mid._id })).data;
    await call('POST', `/collections/${col._id}/requests`, u.cookie, { name: 'in leaf', method: 'GET', url: 'https://x.test/leaf', folderId: leaf._id });
    await call('POST', `/collections/${col._id}/requests`, u.cookie, { name: 'in mid', method: 'GET', url: 'https://x.test/mid', folderId: mid._id });
    await call('POST', `/collections/${col._id}/requests`, u.cookie, { name: 'at root', method: 'GET', url: 'https://x.test/root' });

    expect((await call('DELETE', `/folders/${top._id}`, u.cookie)).status).toBe(200);

    const folders = await call('GET', `/collections/${col._id}/folders`, u.cookie);
    expect(folders.data).toHaveLength(0);
    const requests = await call('GET', `/collections/${col._id}/requests`, u.cookie);
    expect(requests.data.map((r: Json) => r.name)).toEqual(['at root']);

    // The orphans used to resurface in share links.
    const share = await call('POST', `/share/collection/${col._id}`, u.cookie, { expiresInDays: 1, accessCode: { enabled: false } });
    const shared = await call('GET', `/share/${share.data.shortId}`, '');
    expect(shared.data.requests.map((r: Json) => r.name)).toEqual(['at root']);
  });

  it('deleting a workspace removes its collections, folders, requests and environments', async () => {
    const u = await register('WS Cascade', `ws_cascade_${ts}@example.com`);
    const ws = await newWorkspace(u.cookie, `Doomed WS ${ts}`);
    const col = (await call('POST', `/workspaces/${ws}/collections`, u.cookie, { name: 'C' })).data;
    const folder = (await call('POST', `/collections/${col._id}/folders`, u.cookie, { name: 'f' })).data;
    const req = (await call('POST', `/collections/${col._id}/requests`, u.cookie, { name: 'r', method: 'GET', url: 'https://x.test', folderId: folder._id })).data;
    await call('POST', `/workspaces/${ws}/environments`, u.cookie, { name: 'E', variables: [] });

    expect((await call('DELETE', `/workspaces/${ws}`, admin)).status).toBe(200);
    // Superadmin bypasses membership, so these reach the lookups themselves.
    expect((await call('GET', `/requests/${req._id}`, admin)).status).toBe(404);
    // A 30s id->workspace cache can still route this for a moment; either way
    // there must be nothing left behind it.
    const folders = await call('GET', `/collections/${col._id}/folders`, admin);
    expect(folders.status === 404 || (Array.isArray(folders.data) && folders.data.length === 0)).toBe(true);
    const envs = await call('GET', `/workspaces/${ws}/environments`, admin);
    expect(envs.data).toEqual([]);
  });

  it('rejects a folderId / parentFolderId from another collection', async () => {
    const u = await register('Parent Check', `parent_${ts}@example.com`);
    const ws = await newWorkspace(u.cookie, `Parent WS ${ts}`);
    const a = (await call('POST', `/workspaces/${ws}/collections`, u.cookie, { name: 'A' })).data;
    const b = (await call('POST', `/workspaces/${ws}/collections`, u.cookie, { name: 'B' })).data;
    const fb = (await call('POST', `/collections/${b._id}/folders`, u.cookie, { name: 'fb' })).data;
    expect((await call('POST', `/collections/${a._id}/requests`, u.cookie, { name: 'x', method: 'GET', url: '', folderId: fb._id })).status).toBe(400);
    expect((await call('POST', `/collections/${a._id}/folders`, u.cookie, { name: 'x', parentFolderId: fb._id })).status).toBe(400);
  });
});

describe('request saves tolerate client-side row extras (they were rejected with 400)', () => {
  it('drops a form-data File placeholder and imported _id keys instead of failing', async () => {
    const u = await register('Save User', `save_${ts}@example.com`);
    const ws = await newWorkspace(u.cookie, `Save WS ${ts}`);
    const col = (await call('POST', `/workspaces/${ws}/collections`, u.cookie, { name: 'C' })).data;
    const req = (await call('POST', `/collections/${col._id}/requests`, u.cookie, { name: 'r', method: 'POST', url: 'https://x.test' })).data;
    const r = await call('PUT', `/requests/${req._id}`, u.cookie, {
      headers: [{ key: 'Content-Type', value: 'text/xml', enabled: true, _id: 'abc' }],
      body: { mode: 'form-data', formData: [{ key: 'upload', value: '', enabled: true, type: 'file', file: {} }] },
    });
    expect(r.status).toBe(200);
    expect(r.data.headers[0]).toEqual({ key: 'Content-Type', value: 'text/xml', enabled: true });
    expect(r.data.body.formData[0].file).toBeUndefined();
  });
});

describe('WS-Security auth is saved, and shared without literal credentials', () => {
  it('accepts it on a collection and a request; the public page gets placeholders and the choices', async () => {
    const u = await register('Wsse User', `wsse_${ts}@example.com`);
    const ws = await newWorkspace(u.cookie, `Wsse WS ${ts}`);
    const auth = { type: 'wsse', wsse: { username: 'acme', password: '{{pw}}', passwordType: 'digest', nonce: true, timestamp: true, ttl: '60' } };
    const col = (await call('POST', `/workspaces/${ws}/collections`, u.cookie, { name: 'Bank' })).data;
    expect((await call('PUT', `/collections/${col._id}`, u.cookie, { auth })).data.auth).toEqual(auth);
    const req = await call('POST', `/collections/${col._id}/requests`, u.cookie, { name: 'R', method: 'POST', url: 'http://x.test', auth: { type: 'inherit' } });
    expect(req.status).toBeLessThan(300);
    const share = await call('POST', `/share/collection/${col._id}`, u.cookie, { expiresInDays: 1, accessCode: { enabled: false } });
    const shared = await call('GET', `/share/${share.data.shortId}`, '');
    expect(shared.data.requests[0].auth).toEqual({ type: 'wsse', wsse: { ...auth.wsse, username: '' } });
  });
});

describe('collection import keeps the whole tree (it used to create GET https://example.com stubs)', () => {
  it('imports folders, nesting, methods, urls, params, headers, bodies, auth and scripts', async () => {
    const u = await register('Import User', `import_${ts}@example.com`);
    const ws = await newWorkspace(u.cookie, `Import WS ${ts}`);
    const postman = {
      info: { name: 'Pet Store', schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json' },
      variable: [{ key: 'baseUrl', value: 'https://pets.test' }],
      auth: { type: 'bearer', bearer: [{ key: 'token', value: 'col-token' }] },
      event: [{ listen: 'prerequest', script: { exec: ['console.log("col pre")'] } }],
      item: [
        {
          name: 'Pets',
          item: [
            {
              name: 'Create pet',
              event: [{ listen: 'test', script: { exec: ['pm.test("ok", () => {})', '// 2nd line'] } }],
              request: {
                method: 'POST',
                url: { raw: '{{baseUrl}}/pets?verbose=1', query: [{ key: 'verbose', value: '1' }] },
                header: [{ key: 'X-Trace', value: 't1' }, { key: 'X-Off', value: 'no', disabled: true }],
                body: { mode: 'raw', raw: '{"name":"rex"}', options: { raw: { language: 'json' } } },
              },
            },
            { name: 'Nested', item: [{ name: 'Form', request: { method: 'PUT', url: 'https://pets.test/form', body: { mode: 'urlencoded', urlencoded: [{ key: 'a', value: 'b' }] }, auth: { type: 'noauth' } } }] },
          ],
        },
        { name: 'Health', request: { method: 'GET', url: 'https://pets.test/health', auth: { type: 'apikey', apikey: [{ key: 'key', value: 'X-Key' }, { key: 'value', value: 'k1' }, { key: 'in', value: 'header' }] } } },
      ],
    };
    const r = await call('POST', '/collections/import', u.cookie, { workspaceId: ws, collection: postman });
    expect(r.status).toBe(200);
    expect(r.data.folders).toBe(2);
    expect(r.data.requests).toBe(3);
    const colId = r.data.collectionId;

    const tree = await call('GET', `/workspaces/${ws}/tree?full=1`, u.cookie);
    const col = tree.data.collections.find((c: Json) => c._id === colId);
    expect(col.name).toBe('Pet Store');
    expect(col.variables).toEqual([{ key: 'baseUrl', value: 'https://pets.test', enabled: true }]);
    expect(col.auth).toEqual({ type: 'bearer', bearer: { token: 'col-token' } });
    expect(col.preRequestScript).toBe('console.log("col pre")');

    const pets = tree.data.folders.find((f: Json) => f.name === 'Pets');
    const nested = tree.data.folders.find((f: Json) => f.name === 'Nested');
    expect(pets.parentFolderId).toBeNull();
    expect(nested.parentFolderId).toBe(pets._id);

    const create = tree.data.requests.find((q: Json) => q.name === 'Create pet');
    expect(create.folderId).toBe(pets._id);
    expect(create.method).toBe('POST');
    expect(create.url).toBe('{{baseUrl}}/pets?verbose=1');
    expect(create.params).toEqual([{ key: 'verbose', value: '1', enabled: true }]);
    expect(create.headers).toEqual([{ key: 'X-Trace', value: 't1', enabled: true }, { key: 'X-Off', value: 'no', enabled: false }]);
    expect(create.body).toEqual({ mode: 'raw', raw: '{"name":"rex"}', rawLanguage: 'json' });
    expect(create.auth).toEqual({ type: 'inherit' });
    expect(create.testScript).toBe('pm.test("ok", () => {})\n// 2nd line');

    const form = tree.data.requests.find((q: Json) => q.name === 'Form');
    expect(form.folderId).toBe(nested._id);
    expect(form.auth).toEqual({ type: 'none' });
    expect(form.body).toEqual({ mode: 'urlencoded', urlencoded: [{ key: 'a', value: 'b', enabled: true }] });

    const health = tree.data.requests.find((q: Json) => q.name === 'Health');
    expect(health.folderId).toBeNull();
    expect(health.auth).toEqual({ type: 'apikey', apikey: { key: 'X-Key', value: 'k1', in: 'header' } });
  });

  it('round-trips through export', async () => {
    const u = await register('Roundtrip User', `roundtrip_${ts}@example.com`);
    const ws = await newWorkspace(u.cookie, `Roundtrip WS ${ts}`);
    const col = (await call('POST', `/workspaces/${ws}/collections`, u.cookie, { name: 'RT' })).data;
    const f = (await call('POST', `/collections/${col._id}/folders`, u.cookie, { name: 'F' })).data;
    await call('POST', `/collections/${col._id}/requests`, u.cookie, {
      name: 'deep', method: 'PATCH', url: 'https://rt.test/x', folderId: f._id,
      headers: [{ key: 'A', value: '1', enabled: true }],
      body: { mode: 'graphql', graphql: { query: '{ me { id } }', variables: '{}' } },
      preRequestScript: 'pm.variables.set("a", 1)',
    });
    const exported = await call('GET', `/collections/${col._id}/export?includeSecrets=true`, u.cookie);
    expect(exported.data.info.schema).toContain('schema.getpostman.com');
    const imported = await call('POST', '/collections/import', u.cookie, { workspaceId: ws, collection: exported.data });
    expect(imported.status).toBe(200);
    const tree = await call('GET', `/workspaces/${ws}/tree?full=1`, u.cookie);
    const copies = tree.data.requests.filter((q: Json) => q.name === 'deep');
    expect(copies).toHaveLength(2);
    const copy = copies.find((q: Json) => q.collectionId === imported.data.collectionId);
    expect(copy.method).toBe('PATCH');
    expect(copy.body.graphql.query).toBe('{ me { id } }');
    expect(copy.preRequestScript).toBe('pm.variables.set("a", 1)');
    expect(copy.headers).toEqual([{ key: 'A', value: '1', enabled: true }]);
  });

  it('rejects something that is not a collection with a 400', async () => {
    const u = await register('Bad Import', `bad_import_${ts}@example.com`);
    const ws = await newWorkspace(u.cookie, `Bad Import WS ${ts}`);
    const r = await call('POST', '/collections/import', u.cookie, { workspaceId: ws, collection: { hello: 'world' } });
    expect(r.status).toBe(400);
  });
});

describe('misc', () => {
  it('history list survives non-numeric paging params and caps the page size', async () => {
    const u = await register('History User', `hist_${ts}@example.com`);
    const ws = await newWorkspace(u.cookie, `Hist WS ${ts}`);
    expect((await call('GET', `/workspaces/${ws}/history?limit=abc&page=xyz`, u.cookie)).status).toBe(200);
    expect((await call('GET', `/workspaces/${ws}/history?limit=999999`, u.cookie)).status).toBe(200);
  });

  it('GET /admin/errors filters by `since`', async () => {
    const before = new Date(Date.now() - 1000).toISOString();
    await fetch(`${BASE_URL}/api/errors`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind: 'window.error', message: `since-filter-probe-${ts}` }),
    });
    await new Promise(r => setTimeout(r, 300));
    const after = await call('GET', `/admin/errors?since=${encodeURIComponent(before)}&q=since-filter-probe-${ts}`, admin);
    expect(after.data.groups.length).toBe(1);
    const future = await call('GET', `/admin/errors?since=${encodeURIComponent(new Date(Date.now() + 60_000).toISOString())}&q=since-filter-probe-${ts}`, admin);
    expect(future.data.groups.length).toBe(0);
    await call('DELETE', `/admin/errors/${after.data.groups[0].fingerprint}`, admin);
  });

  it('admin audit log names the user and the target', async () => {
    const r = await call('GET', '/admin/logs', admin);
    expect(r.status).toBe(200);
    const withUser = r.data.logs.find((l: Json) => typeof l.userId === 'object');
    expect(withUser.userId.name).toBeTruthy();
  });
});import { v4 as uuidv4 } from 'uuid';

describe("regressions.e2e", () => {

});

describe("sec1.e2e", () => {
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
});

describe("sec11.e2e", () => {
const port = process.env.TEST_PORT || process.env.PORT || 3005;
const BASE_URL = `http://127.0.0.1:${port}`;

describe('SEC-11: OAuth state / CSRF', () => {
  it('GET /api/auth/state should set oauth_state cookie and return state', async () => {
    const res = await fetch(`${BASE_URL}/api/auth/state`);
    expect(res.status).toBe(200);
    const data = await res.json() as any;
    expect(typeof data.state).toBe('string');
    expect(data.state).toHaveLength(64);

    const cookies = res.headers.get('set-cookie') || '';
    expect(cookies).toContain('oauth_state_');
    expect(cookies).toContain('HttpOnly');
    expect(cookies).toContain('SameSite=Lax');
  });

  it('POST /api/auth/google should reject missing state', async () => {
    const res = await fetch(`${BASE_URL}/api/auth/google`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: 'dummycode', redirectUri: 'http://localhost:5173/auth/google/callback' })
    });
    expect(res.status).toBe(400); // Because state is required by Zod schema
  });

  it('POST /api/auth/google should reject invalid state', async () => {
    // Generate valid payload but no cookie
    const res = await fetch(`${BASE_URL}/api/auth/google`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: 'dummycode', redirectUri: 'http://localhost:5173/auth/google/callback', state: '0'.repeat(64) })
    });
    // Will fail OAuth state validation
    expect(res.status).toBe(403);
    const data = await res.json() as any;
    expect(data.message).toBe('Invalid or expired OAuth state');
  });
});
});

describe("sec9.e2e", () => {
// Using native Node fetch
const port = process.env.TEST_PORT || process.env.PORT || 3005;
const BASE_URL = `http://127.0.0.1:${port}`;

describe('E2E SEC-9', () => {
  let cookie = '';
  let workspaceId = '';
  let collectionId = '';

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

    const loginRes = await fetch(`${BASE_URL}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'admin', password: 'admin123456' })
    });
    cookie = loginRes.headers.get('set-cookie')?.split(';')[0] || '';
    
    // Own workspace, not a shared one — other e2e files run against the same
    // admin/DB and a shared "first workspace" collides across test files.
    const createWs = await fetch(`${BASE_URL}/api/workspaces`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', cookie },
      body: JSON.stringify({ name: `SEC-9 Test Workspace ${Date.now()}` })
    });
    const ws = await createWs.json() as any;
    workspaceId = ws.id || ws._id;

    const colRes = await fetch(`${BASE_URL}/api/workspaces/${workspaceId}/collections`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', cookie },
      body: JSON.stringify({ name: 'SEC9 Collection' })
    });
    const col = await colRes.json() as any;
    collectionId = col.id || col._id;
  });

  it('rejects unknown fields like foreign workspaceId', async () => {
    const res = await fetch(`${BASE_URL}/api/collections/${collectionId}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', cookie },
      body: JSON.stringify({ name: 'x', workspaceId: '<other>' })
    });
    expect(res.status).toBe(400);
    const data = await res.json() as any;
    expect(data.message).toBe('Invalid request body');
    expect(data.issues[0].code).toBe('unrecognized_keys');
  });
});
});

describe("fix1.e2e", () => {
const port = process.env.TEST_PORT || process.env.PORT || 3005;
const BASE_URL = `http://127.0.0.1:${port}`;

describe('FIX-1: Admin workspace export/import', () => {
  let cookie = '';
  let workspaceId = '';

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

    const loginRes = await fetch(`${BASE_URL}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'admin', password: 'admin123456' })
    });
    cookie = loginRes.headers.get('set-cookie')?.split(';')[0] || '';
    
    // Own workspace, not a shared one — other e2e files run against the same
    // admin/DB and a shared "first workspace" collides across test files.
    const createWs = await fetch(`${BASE_URL}/api/workspaces`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', cookie },
      body: JSON.stringify({ name: `FIX-1 Test Workspace ${Date.now()}` })
    });
    const ws = await createWs.json() as any;
    workspaceId = ws.id || ws._id;
  });

  it('exports workspace, imports to fresh workspace, and rejects dangling parentFolderId', async () => {
    // 1. Create a fresh workspace for import
    const newWsRes = await fetch(`${BASE_URL}/api/workspaces`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', cookie },
      body: JSON.stringify({ name: 'Import Target', description: 'desc' })
    });
    expect(newWsRes.status).toBe(201);
    const newWs = await newWsRes.json() as any;
    const targetWorkspaceId = newWs.id || newWs._id || newWs.workspace?.id;

    // Create a collection so the workspace isn't empty
    const colRes = await fetch(`${BASE_URL}/api/workspaces/${workspaceId}/collections`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', cookie },
      body: JSON.stringify({ name: 'Export Test Col' })
    });
    expect(colRes.status).toBe(201);

    // 2. Export original workspace
    const exportRes = await fetch(`${BASE_URL}/api/admin/export/${workspaceId}`, { headers: { cookie } });
    expect(exportRes.status).toBe(200);
    const dump = await exportRes.json() as any;

    // Add a dangling folder
    const brokenDump = JSON.parse(JSON.stringify(dump));
    brokenDump.folders = brokenDump.folders || [];
    brokenDump.folders.push({
      id: 'dummy',
      name: 'broken',
      collectionId: dump.collections[0].id,
      parentFolderId: 'dangling-123'
    });

    // 3. Import broken dump should fail with transaction rollback
    const importRes = await fetch(`${BASE_URL}/api/admin/import/${targetWorkspaceId}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', cookie },
      body: JSON.stringify(brokenDump)
    });
    expect(importRes.status).toBe(400);

    // 4. Verify target workspace is empty (transaction rolled back)
    const verifyExport = await fetch(`${BASE_URL}/api/admin/export/${targetWorkspaceId}`, { headers: { cookie } });
    const verifyDump = await verifyExport.json() as any;
    expect(verifyDump.folders?.length || 0).toBe(0);

    // 5. Import valid dump
    const importValidRes = await fetch(`${BASE_URL}/api/admin/import/${targetWorkspaceId}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', cookie },
      body: JSON.stringify(dump)
    });
    const resText = await importValidRes.text();
    console.log('VALID IMPORT RES:', resText);
    expect(importValidRes.status).toBe(200);

    // 6. Verify target workspace has identical contents
    const finalExport = await fetch(`${BASE_URL}/api/admin/export/${targetWorkspaceId}`, { headers: { cookie } });
    const finalDump = await finalExport.json() as any;
    
    expect(finalDump.collections.length).toBe(dump.collections.length);
    expect(finalDump.folders.length).toBe(dump.folders.length);
    expect(finalDump.requests.length).toBe(dump.requests.length);
    expect(finalDump.environments.length).toBe(dump.environments.length);
  });
});
});

describe("feat10.e2e", () => {
const port = process.env.TEST_PORT || process.env.PORT || 3005;
const BASE_URL = `http://127.0.0.1:${port}`;

describe('FEAT-10: Server-side collection export/import', () => {
  let cookie = '';
  let workspaceId = '';
  let collectionId = '';
  let requestId = '';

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

    const loginRes = await fetch(`${BASE_URL}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'admin', password: 'admin123456' })
    });
    cookie = loginRes.headers.get('set-cookie')?.split(';')[0] || '';
    
    // Own workspace, not a shared one — other e2e files run against the same
    // admin/DB and a shared "first workspace" collides across test files.
    const createWs = await fetch(`${BASE_URL}/api/workspaces`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', cookie },
      body: JSON.stringify({ name: `FEAT-10 Test Workspace ${Date.now()}` })
    });
    const ws = await createWs.json() as any;
    workspaceId = ws.id || ws._id;

    // Create a collection
    const colRes = await fetch(`${BASE_URL}/api/workspaces/${workspaceId}/collections`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', cookie },
      body: JSON.stringify({ name: 'FEAT-10 Collection', variables: [{ key: 'var1', value: 'val1' }] })
    });
    const col = await colRes.json() as any;
    collectionId = col._id || col.id;

    // Create a request with bearer token
    const reqRes = await fetch(`${BASE_URL}/api/collections/${collectionId}/requests`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', cookie },
      body: JSON.stringify({
        name: 'FEAT-10 Request',
        method: 'GET',
        url: 'https://example.com',
        auth: { type: 'bearer', bearer: { token: 'secret-token-123' } },
        headers: [],
        body: { mode: 'none' },
        params: []
      })
    });
    const req = await reqRes.json() as any;
    console.log('CREATE REQ:', req);
    requestId = req._id || req.id;
  });

  it('exports collection without secrets by default', async () => {
    const res = await fetch(`${BASE_URL}/api/collections/${collectionId}/export`, { headers: { cookie } });
    expect(res.status).toBe(200);
    const data = await res.json() as any;
    
    expect(data.info.name).toBe('FEAT-10 Collection');
    expect(data.variable.length).toBe(1);
    expect(data.variable[0].key).toBe('var1');
    
    const req = data.item[0];
    console.log(JSON.stringify(data, null, 2));
    expect(req.name).toBe('FEAT-10 Request');
    expect(req.request.auth.type).toBe('bearer');
    const token = req.request.auth.bearer.find((x: any) => x.key === 'token');
    expect(token.value).toBe('STRIPPED');
  });

  it('exports collection with secrets when includeSecrets=true', async () => {
    const res = await fetch(`${BASE_URL}/api/collections/${collectionId}/export?includeSecrets=true`, { headers: { cookie } });
    expect(res.status).toBe(200);
    const data = await res.json() as any;
    
    const req = data.item[0];
    const token = req.request.auth.bearer.find((x: any) => x.key === 'token');
    expect(token.value).toBe('secret-token-123');
  });

  it('imports collection and preserves the tree', async () => {
    // 1. Export the collection
    const exportRes = await fetch(`${BASE_URL}/api/collections/${collectionId}/export?includeSecrets=true`, { headers: { cookie } });
    const data = await exportRes.json();

    // 2. Create new workspace
    const newWsRes = await fetch(`${BASE_URL}/api/workspaces`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', cookie },
      body: JSON.stringify({ name: 'Import Target FEAT-10', description: 'desc' })
    });
    const newWs = await newWsRes.json() as any;
    const targetWorkspaceId = newWs.id || newWs._id || newWs.workspace?.id;

    // 3. Import collection
    const importRes = await fetch(`${BASE_URL}/api/collections/import`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', cookie },
      body: JSON.stringify({ workspaceId: targetWorkspaceId, collection: data })
    });
    expect(importRes.status).toBe(200);
    const importData = await importRes.json() as any;
    const newCollectionId = importData.collectionId;
    expect(newCollectionId).toBeDefined();

    // 4. Export the new collection and verify
    const verifyExport = await fetch(`${BASE_URL}/api/collections/${newCollectionId}/export?includeSecrets=true`, { headers: { cookie } });
    const verifyData = await verifyExport.json() as any;

    expect(verifyData.info.name).toBe('FEAT-10 Collection');
    expect(verifyData.variable.length).toBe(1);
    expect(verifyData.item.length).toBe(1);
    
    const req = verifyData.item[0];
    expect(req.name).toBe('FEAT-10 Request');
    expect(req.request.auth.type).toBe('bearer');
    const token = req.request.auth.bearer.find((x: any) => x.key === 'token');
    expect(token.value).toBe('secret-token-123');
  });
});
});

describe("share.e2e", () => {
// Using native Node fetch
const port = process.env.TEST_PORT || process.env.PORT || 3005;
const BASE_URL = `http://127.0.0.1:${port}`;

describe('E2E Share - SEC-0.6', () => {
  let cookie = '';
  let collectionId = '';
  let workspaceId = '';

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

    // Login as admin
    const loginRes = await fetch(`${BASE_URL}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'admin', password: 'admin123456' })
    });
    cookie = loginRes.headers.get('set-cookie')?.split(';')[0] || '';
    
    // Get personal workspace
    const meRes = await fetch(`${BASE_URL}/api/auth/me`, { headers: { cookie } });
    const me = await meRes.json() as any;
    
    // Own workspace, not a shared one — other e2e files run against the same
    // admin/DB and a shared "first workspace" collides across test files.
    const createWs = await fetch(`${BASE_URL}/api/workspaces`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', cookie },
      body: JSON.stringify({ name: `Share Test Workspace ${Date.now()}` })
    });
    const ws = await createWs.json() as any;
    workspaceId = ws.id || ws._id;

    // Create a collection
    const colRes = await fetch(`${BASE_URL}/api/workspaces/${workspaceId}/collections`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', cookie },
      body: JSON.stringify({ name: 'Share Test Col' })
    });
    if (colRes.status !== 201) throw new Error(await colRes.text());
    const col = await colRes.json() as any;
    collectionId = col.id || col._id;

    // Create a request with secrets and scripts
    const reqRes = await fetch(`${BASE_URL}/api/collections/${collectionId}/requests`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', cookie },
      body: JSON.stringify({
        name: 'Secret Req',
        method: 'GET',
        url: 'https://api.example.com',
        auth: { type: 'bearer', bearer: { token: 'SUPER_SECRET_TOKEN' } },
        headers: [{ key: 'Authorization', value: 'Bearer XYZ', enabled: true }],
        testScript: 'console.log("secret script");',
        preRequestScript: 'console.log("pre script");'
      })
    });
    if (reqRes.status !== 201) throw new Error(await reqRes.text());
  }, 35000);

  it('should strip sensitive fields from public share link', async () => {
    // 1. Create a share link
    const shareRes = await fetch(`${BASE_URL}/api/share/collection/${collectionId}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', cookie },
      body: JSON.stringify({ expiresInDays: 7, accessCode: { enabled: false } })
    });
    expect(shareRes.status).toBe(200);
    const shareData = await shareRes.json() as any;
    expect(shareData.shortId).toBeTruthy();

    // 2. Fetch it anonymously
    const getRes = await fetch(`${BASE_URL}/api/share/${shareData.shortId}`);
    expect(getRes.status).toBe(200);
    const getData = await getRes.json() as any;

    expect(getData.requests.length).toBe(1);
    const req = getData.requests[0];
    
    // Auth should be stripped to type only
    expect(req.auth.type).toBe('bearer');
    expect(req.auth.token).toBeUndefined();

    // Scripts should be entirely omitted
    expect(req.testScript).toBeUndefined();
    expect(req.preRequestScript).toBeUndefined();

    // Sensitive headers should be filtered out
    expect(req.headers.length).toBe(0);
  });

  it('groups requests by folder without exposing folder ids, auth or scripts (UX-023)', async () => {
    const post = (path: string, body: any) => fetch(`${BASE_URL}/api${path}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', cookie }, body: JSON.stringify(body),
    }).then(r => r.json() as any);
    const parent = await post(`/collections/${collectionId}/folders`, { name: 'Users', preRequestScript: 'secret()' });
    const child = await post(`/collections/${collectionId}/folders`, { name: 'Admin', parentFolderId: parent._id || parent.id });
    await post(`/collections/${collectionId}/requests`, { name: 'List admins', method: 'GET', url: 'https://api.example.com/admins', folderId: child._id || child.id });

    const shareData = await post(`/share/collection/${collectionId}`, { expiresInDays: 7, accessCode: { enabled: false } });
    const getData = await fetch(`${BASE_URL}/api/share/${shareData.shortId}`).then(r => r.json()) as any;

    const users = getData.folders.find((f: any) => f.name === 'Users');
    const admin = getData.folders.find((f: any) => f.name === 'Admin');
    expect(users.parent).toBeNull();
    expect(admin.parent).toBe(users.key);
    expect(Object.keys(users).sort()).toEqual(['key', 'name', 'order', 'parent']);
    expect(JSON.stringify(getData)).not.toContain(String(parent._id || parent.id));
    expect(getData.requests.find((r: any) => r.name === 'List admins').folder).toBe(admin.key);
    expect(getData.requests.find((r: any) => r.name === 'Secret Req').folder).toBeNull();
  });

  it('should allow creator to revoke link', async () => {
    // 1. Create a share link
    const shareRes = await fetch(`${BASE_URL}/api/share/collection/${collectionId}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', cookie },
      body: JSON.stringify({ expiresInDays: 7 })
    });
    const shareData = await shareRes.json() as any;

    // 2. Revoke it
    const delRes = await fetch(`${BASE_URL}/api/share/${shareData.shortId}`, {
      method: 'DELETE',
      headers: { cookie }
    });
    expect(delRes.status).toBe(200);

    // 3. Fetch it should 404
    const getRes = await fetch(`${BASE_URL}/api/share/${shareData.shortId}`);
    expect(getRes.status).toBe(404);
  });

  it('guards a link with an access code: 3 wrong codes make that visitor wait (R4-LINK-LOCK), the creator lifts it, a new code voids the old one', async () => {
    const mk = async (body: any) => (await (await fetch(`${BASE_URL}/api/share/collection/${collectionId}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', cookie }, body: JSON.stringify({ expiresInDays: 1, ...body }),
    })).json()) as any;
    const unlock = (shortId: string, code: string) => fetch(`${BASE_URL}/api/share/${shortId}/unlock`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code }),
    });
    const reset = (shortId: string, data: any) => fetch(`${BASE_URL}/api/share/${shortId}/reset`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', cookie }, body: JSON.stringify(data),
    });

    const created = await mk({});
    expect(created.accessCode).toMatch(/^\d{6}$/);
    expect(created.url).not.toContain(created.accessCode);
    const id = created.shortId;

    const gate = await (await fetch(`${BASE_URL}/api/share/${id}`)).json() as any;
    expect(gate).toEqual({ requiresCode: true, locked: false, attemptsLeft: 3, attemptsUsed: 0, maxAttempts: 3, collectionName: 'Share Test Col', sharedBy: expect.any(String) });

    const w1 = await unlock(id, '000000x');
    expect(w1.status).toBe(401);
    expect(await w1.json()).toMatchObject({ attemptsUsed: 1, maxAttempts: 3, locked: false });
    expect((await unlock(id, 'nope1')).status).toBe(401);
    const w3 = await unlock(id, 'nope2');
    expect(w3.status).toBe(429);
    expect(await w3.json()).toMatchObject({ locked: false, blocked: true });
    // This visitor waits, the right code included.
    expect((await unlock(id, created.accessCode)).status).toBe(429);

    // Creator lifts the wait: the right code now works and returns a token that opens the page.
    expect((await reset(id, { action: 'unlock' })).status).toBe(200);
    const ok = await (await unlock(id, created.accessCode)).json() as any;
    expect(ok.token).toBeTruthy();
    const open = await (await fetch(`${BASE_URL}/api/share/${id}`, { headers: { 'x-share-token': ok.token } })).json() as any;
    expect(open.collection).toBeTruthy();
    expect((await fetch(`${BASE_URL}/api/share/${id}`, { headers: { 'x-share-token': ok.token + 'x' } }).then(r => r.json()) as any).requiresCode).toBe(true);

    // New code: the old code and the old token stop working.
    const fresh = await (await reset(id, { action: 'new-code' })).json() as any;
    expect(fresh.accessCode).toMatch(/^\d{6}$/);
    expect((await fetch(`${BASE_URL}/api/share/${id}`, { headers: { 'x-share-token': ok.token } }).then(r => r.json()) as any).requiresCode).toBe(true);
    if (fresh.accessCode !== created.accessCode) expect((await unlock(id, created.accessCode)).status).toBe(401);
    expect((await unlock(id, fresh.accessCode)).status).toBe(200);

    // Own code, and no code at all.
    const own = await mk({ accessCode: { code: 'abc-1234' } });
    expect(own.accessCode).toBe('abc-1234');
    expect((await unlock(own.shortId, 'abc-1234')).status).toBe(200);
    expect((await fetch(`${BASE_URL}/api/share/collection/${collectionId}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', cookie }, body: JSON.stringify({ expiresInDays: 1, accessCode: { code: 'abc' } }),
    })).status).toBe(400);
    const open2 = await mk({ accessCode: { enabled: false } });
    expect(open2.accessCode).toBeNull();
    expect((await (await fetch(`${BASE_URL}/api/share/${open2.shortId}`)).json() as any).collection).toBeTruthy();
  });

  it('a correct code resets the wrong-attempt count; the public view returns the note and who shared it unless hidden', async () => {
    const mk = async (body: any) => (await (await fetch(`${BASE_URL}/api/share/collection/${collectionId}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', cookie }, body: JSON.stringify({ expiresInDays: 1, ...body }),
    })).json()) as any;
    const unlock = (shortId: string, code: string) => fetch(`${BASE_URL}/api/share/${shortId}/unlock`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code }),
    });
    const l = await mk({ label: 'Signup flow for Acme' });
    expect((await unlock(l.shortId, 'wrong1')).status).toBe(401);
    expect((await unlock(l.shortId, 'wrong2')).status).toBe(401);
    expect((await unlock(l.shortId, l.accessCode)).status).toBe(200);
    // Two typos, then a right code: the next fresh visitor sees a clean slate and gets 3 tries again.
    expect(await (await fetch(`${BASE_URL}/api/share/${l.shortId}`)).json()).toEqual({ requiresCode: true, locked: false, attemptsLeft: 3, attemptsUsed: 0, maxAttempts: 3, collectionName: 'Share Test Col', sharedBy: expect.any(String) });
    expect((await unlock(l.shortId, 'wrong3')).status).toBe(401);
    expect((await unlock(l.shortId, 'wrong4')).status).toBe(401);
    expect((await unlock(l.shortId, 'wrong5')).status).toBe(429);

    const open = await mk({ label: 'Signup flow for Acme', accessCode: { enabled: false } });
    const seen = await (await fetch(`${BASE_URL}/api/share/${open.shortId}`)).json() as any;
    expect(seen.note).toBe('Signup flow for Acme');
    expect(typeof seen.sharedBy).toBe('string');
    const hidden = await mk({ showName: false, accessCode: { enabled: false } });
    const seen2 = await (await fetch(`${BASE_URL}/api/share/${hidden.shortId}`)).json() as any;
    expect(seen2.sharedBy).toBeNull();
    expect(seen2.note).toBeNull();
  });

  it('gives each request a stable key that is not its id and differs per link (SHARE-EDIT)', async () => {
    const post = (path: string, body: any) => fetch(`${BASE_URL}/api${path}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', cookie }, body: JSON.stringify(body),
    }).then(r => r.json() as any);
    const a = await post(`/share/collection/${collectionId}`, { expiresInDays: 7, accessCode: { enabled: false } });
    const b = await post(`/share/collection/${collectionId}`, { expiresInDays: 7, accessCode: { enabled: false } });
    const get = (id: string) => fetch(`${BASE_URL}/api/share/${id}`).then(r => r.json()) as Promise<any>;
    const a1 = await get(a.shortId), a2 = await get(a.shortId), b1 = await get(b.shortId);
    const keys = a1.requests.map((r: any) => r.key);
    expect(keys.every((k: unknown) => typeof k === 'string' && (k as string).length === 12)).toBe(true);
    expect(new Set(keys).size).toBe(keys.length);
    expect(a2.requests.map((r: any) => r.key)).toEqual(keys); // stable
    expect(b1.requests.map((r: any) => r.key)).not.toEqual(keys); // differs per link
    const ids = (await fetch(`${BASE_URL}/api/collections/${collectionId}/requests`, { headers: { cookie } }).then(r => r.json()) as any[]).map(r => String(r._id || r.id));
    expect(ids.length).toBeGreaterThan(0);
    for (const id of ids) expect(JSON.stringify(a1)).not.toContain(id);
  });

  it('lists the variable names the requests of a collection use, for the creator summary', async () => {
    const res = await fetch(`${BASE_URL}/api/share/collection/${collectionId}/used-variables`, { headers: { cookie } });
    expect(res.status).toBe(200);
    expect(Array.isArray(await res.json())).toBe(true);
    expect((await fetch(`${BASE_URL}/api/share/collection/${collectionId}/used-variables`)).status).toBe(401);
  });

  it('[SHARE-LIVE] GET /share/:id/version: v follows what the page shows (not hidden secrets), 404 once revoked, 403 without the code', async () => {
    const col = (await call('POST', `/workspaces/${workspaceId}/collections`, cookie, { name: 'Live Col' })).data;
    const colId = col.id || col._id;
    const r1 = (await call('POST', `/collections/${colId}/requests`, cookie, { name: 'One', method: 'GET', url: 'https://api.example.com/one', headers: [{ key: 'Authorization', value: 'Bearer A', enabled: true }] })).data;
    const folder = (await call('POST', `/collections/${colId}/folders`, cookie, { name: 'Group' })).data;
    const link = (await call('POST', `/share/collection/${colId}`, cookie, { expiresInDays: 7, accessCode: { enabled: false } })).data;
    const version = async () => { const r = await call('GET', `/share/${link.shortId}/version`, ''); expect(r.status).toBe(200); return r.data; };

    const first = await version();
    expect(typeof first.v).toBe('string');
    expect(first.pollAfterMs).toBe(30000);
    expect((await version()).v).toBe(first.v); // stable
    const view = (await call('GET', `/share/${link.shortId}`, '')).data;
    expect(view.version).toBe(first.v); // the page knows which version it shows

    // A hidden secret (an Authorization header the view leaves out) changes nothing the visitor sees.
    expect((await call('PUT', `/requests/${r1._id || r1.id}`, cookie, { headers: [{ key: 'Authorization', value: 'Bearer B', enabled: true }] })).status).toBe(200);
    expect((await version()).v).toBe(first.v);

    let last = first.v;
    const changed = async () => { const { v } = await version(); expect(v).not.toBe(last); last = v; };
    const r2 = (await call('POST', `/collections/${colId}/requests`, cookie, { name: 'Two', method: 'GET', url: 'https://api.example.com/two' })).data;
    await changed(); // added
    expect((await call('PUT', `/requests/${r2._id || r2.id}`, cookie, { name: 'Two renamed' })).status).toBe(200);
    await changed(); // renamed
    expect((await call('PUT', `/folders/${folder._id || folder.id}`, cookie, { name: 'Group renamed' })).status).toBe(200);
    await changed(); // folder renamed
    expect((await call('DELETE', `/requests/${r2._id || r2.id}`, cookie)).status).toBe(200);
    await changed(); // deleted
    expect((await call('GET', `/share/${link.shortId}`, '')).data.version).toBe(last);

    // Polls do not count as visits.
    const before = (await call('GET', `/share/collection/${colId}/links`, cookie)).data.find((l: any) => l.shortId === link.shortId).accessCount;
    await version();
    expect((await call('GET', `/share/collection/${colId}/links`, cookie)).data.find((l: any) => l.shortId === link.shortId).accessCount).toBe(before);

    // A code link answers 403 without its token, 200 with it.
    const coded = (await call('POST', `/share/collection/${colId}`, cookie, { expiresInDays: 7 })).data;
    expect((await call('GET', `/share/${coded.shortId}/version`, '')).status).toBe(403);
    const token = (await call('POST', `/share/${coded.shortId}/unlock`, '', { code: coded.accessCode })).data.token;
    expect((await call('GET', `/share/${coded.shortId}/version`, '', undefined, { 'x-share-token': token })).status).toBe(200);

    // Revoked: the same 404 as an unknown link.
    expect((await call('DELETE', `/share/${link.shortId}`, cookie)).status).toBe(200);
    expect((await call('GET', `/share/${link.shortId}/version`, '')).status).toBe(404);
  });

  it('[SHARE-SERVERS] the servers are part of the public view (so of its version); a link without them looks as before', async () => {
    const col = (await call('POST', `/workspaces/${workspaceId}/collections`, cookie, { name: 'Servers Col' })).data;
    const colId = col.id || col._id;
    await call('POST', `/collections/${colId}/requests`, cookie, { name: 'Get', method: 'GET', url: '{{apiUrl}}/orders' });
    const plain = (await call('POST', `/share/collection/${colId}`, cookie, { expiresInDays: 7, accessCode: { enabled: false } })).data;
    const servers = { hostVariable: 'apiUrl', items: [{ name: 'Test', address: 'https://test.acme.test' }, { name: 'Production', address: 'https://api.acme.test', live: true, default: true }] };
    const made = await call('POST', `/share/collection/${colId}`, cookie, { expiresInDays: 7, accessCode: { enabled: false }, servers });
    expect(made.status).toBe(200);
    const a = (await call('GET', `/share/${plain.shortId}`, '')).data;
    const b = (await call('GET', `/share/${made.data.shortId}`, '')).data;
    expect(a.servers).toBeUndefined();
    expect(b.hostVariable).toBe('apiUrl');
    expect(b.servers).toEqual([{ name: 'Test', address: 'https://test.acme.test', live: false, default: false }, { name: 'Production', address: 'https://api.acme.test', live: true, default: true }]);
    expect((await call('GET', `/share/${made.data.shortId}/version`, '')).data.v).toBe(b.version);
    expect((await call('POST', `/share/collection/${colId}`, cookie, { expiresInDays: 7, servers: { items: [] } })).status).toBe(400);
  });
});
});

describe("sec10.e2e", () => {
const port = process.env.TEST_PORT || process.env.PORT || 3005;
const BASE_URL = `http://127.0.0.1:${port}`;

// These counts match the server's real ceilings (mutationMax 300, readMax 2000, the
// Settings defaults). Each test sends a distinct X-Forwarded-For, so
// the burst stays in its own bucket and does not throttle the rest of the suite.
describe('SEC-10: Rate limiting', () => {
  it('should rate limit POST requests after 300 attempts', async () => {
    // Generate a unique dummy workspace payload so we don't conflict
    const payload = JSON.stringify({ name: 'RateLimit Test', description: 'test' });
    
    let hit429 = false;
    for (let i = 0; i < 350; i++) {
      const res = await fetch(`${BASE_URL}/api/workspaces`, {
        method: 'POST',
        headers: { 
          'Content-Type': 'application/json',
          'x-forwarded-for': '10.0.0.99' 
        },
        body: payload
      });
      // Note: we might get 401 Unauthorized here because we aren't logged in,
      // but the limiter runs BEFORE auth, so we should STILL hit 429 eventually.
      if (res.status === 429) {
        hit429 = true;
        break;
      }
    }
    
    expect(hit429).toBe(true);
  }, 20000);

  it('should rate limit GET requests after 2000 attempts (high ceiling, reads included)', async () => {
    let hit429 = false;
    const batchSize = 100;
    for (let batch = 0; batch < 21 && !hit429; batch++) {
      const results = await Promise.all(
        Array.from({ length: batchSize }, () =>
          fetch(`${BASE_URL}/api/auth/config`, {
            headers: { 'x-forwarded-for': '10.0.0.100' },
          })
        )
      );
      if (results.some((res) => res.status === 429)) hit429 = true;
    }

    expect(hit429).toBe(true);
  }, 30000);
});
});

describe('find and replace / bulk edit', () => {
  // Its own per-IP write bucket, so these fixtures do not use up the suite's.
  const write = (method: string, path: string, cookie: string, body?: unknown, headers: Record<string, string> = {}) =>
    call(method, path, cookie, body, { 'x-forwarded-for': '10.88.0.1', ...headers });
  const text = (find: string, replace: string, regex = false) => ({ kind: 'text', find, replace, matchCase: false, wholeWord: false, regex });

  async function fixture() {
    const ws = (await write('POST', '/workspaces', admin, { name: `find-replace-${Date.now()}-${Math.random()}` })).data._id;
    const col = (await write('POST', `/workspaces/${ws}/collections`, admin, { name: 'Orders' })).data._id;
    await write('PUT', `/collections/${col}`, admin, { auth: { type: 'bearer', bearer: { token: 'old-collection' } }, testScript: '// old collection' });
    const folder = async (name: string, parentFolderId: string | null = null) => (await write('POST', `/collections/${col}/folders`, admin, { name, parentFolderId })).data._id;
    const v2 = await folder('v2');
    const deep = await folder('deep', v2);
    const sibling = await folder('v3');
    await write('PUT', `/folders/${v2}`, admin, { auth: { type: 'basic', basic: { username: 'old-user', password: 'old-folder' } }, preRequestScript: '// old folder' });
    const make = async (name: string, folderId: string) => (await write('POST', `/collections/${col}/requests`, admin, {
      name, folderId, method: 'GET', url: `http://old.example/${name}`, auth: { type: 'bearer', bearer: { token: 'TopSecret-old-value' } }, testScript: '// old',
    })).data._id;
    const ids = { a: await make('a', v2), b: await make('b', deep), c: await make('c', sibling) };
    const url = (action: string) => `/collections/${col}/find-replace/${action}`;
    const preview = (body: object) => write('POST', url('preview'), admin, body);
    const apply = (body: object) => write('POST', url('apply'), admin, body);
    const requests = async () => {
      const tree = (await write('GET', `/workspaces/${ws}/tree?full=1`, admin)).data;
      return { tree, byId: new Map<string, any>(tree.requests.map((r: any) => [r._id, r])) };
    };
    return { col, v2, deep, sibling, ids, preview, apply, requests };
  }

  it('changes the requests of the folder and its subfolders only, never folders or the collection, and masks secrets', async () => {
    const f = await fixture();
    const before = await f.requests();
    const p = await f.preview({ folderId: f.v2, target: 'all', op: text('old', 'new') });
    expect(p.status).toBe(200);
    expect(p.data.totals).toEqual({ matches: 6, requests: 2, unchanged: 0, scope: 2 });
    expect(p.data.items.map((i: any) => [i.name, i.path])).toEqual(expect.arrayContaining([['a', 'v2'], ['b', 'v2 / deep']]));
    expect(JSON.stringify(p.data)).not.toContain('TopSecret');
    expect(await f.apply({ previewId: p.data.previewId })).toEqual({ status: 200, data: { changed: { requests: 2, matches: 6 } } });
    const after = await f.requests();
    expect(after.byId.get(f.ids.a)).toMatchObject({ url: 'http://new.example/a', testScript: '// new', auth: { bearer: { token: 'TopSecret-new-value' } } });
    expect(after.byId.get(f.ids.b).url).toBe('http://new.example/b');
    expect(after.byId.get(f.ids.c).url).toBe('http://old.example/c');
    expect(after.tree.folders).toEqual(before.tree.folders);
    expect(after.tree.collections).toEqual(before.tree.collections);
    // A preview is applied once.
    const again = await f.apply({ previewId: p.data.previewId });
    expect([again.status, again.data.code]).toEqual([409, 'PREVIEW_EXPIRED']);
  });

  it('is all or nothing: a request saved after the search is 409 and nothing changes', async () => {
    const f = await fixture();
    const p = await f.preview({ target: 'url', op: text('old.example', 'new.example') });
    await write('PUT', `/requests/${f.ids.c}`, admin, { testScript: '// edited meanwhile' });
    const r = await f.apply({ previewId: p.data.previewId });
    expect([r.status, r.data.code]).toEqual([409, 'REQUESTS_CHANGED']);
    for (const x of (await f.requests()).byId.values()) expect(x.url).toContain('old.example');
  });

  it('replaces a single match, and answers 409 for a deleted request', async () => {
    const f = await fixture();
    let p = await f.preview({ target: 'url', op: text('e', 'E') });
    const item = p.data.items.find((i: any) => i.id === f.ids.a);
    expect((await f.apply({ previewId: p.data.previewId, include: { [f.ids.a]: [item.matches[0].matchId] } })).data).toEqual({ changed: { requests: 1, matches: 1 } });
    expect((await f.requests()).byId.get(f.ids.a).url).toBe('http://old.Example/a');
    p = await f.preview({ target: 'url', op: text('old', 'new') });
    await write('DELETE', `/requests/${f.ids.b}`, admin);
    const r = await f.apply({ previewId: p.data.previewId });
    expect([r.status, r.data.code]).toEqual([409, 'REQUESTS_CHANGED']);
  });

  const session = { 'x-client-session': 'find-replace-test-session-0001' };

  it('is 409 when a selected request was saved after the search, even by the same session', async () => {
    const f = await fixture();
    const p = await write('POST', `/collections/${f.col}/find-replace/preview`, admin, { target: 'url', op: text('old', 'new') }, session);
    await write('PUT', `/requests/${f.ids.a}`, admin, { url: 'http://old.example/old/old' }, session);
    const r = await write('POST', `/collections/${f.col}/find-replace/apply`, admin, { previewId: p.data.previewId }, session);
    expect([r.status, r.data.code]).toEqual([409, 'REQUESTS_CHANGED']);
    expect((await f.requests()).byId.get(f.ids.b).url).toBe('http://old.example/b');
  });

  it('a tab that was open before the replace cannot silently save over it, also in the same session', async () => {
    const f = await fixture();
    await write('PUT', `/requests/${f.ids.a}`, admin, { testScript: '// mine' }, session);
    const version = (await f.requests()).byId.get(f.ids.a).version;
    const p = await write('POST', `/collections/${f.col}/find-replace/preview`, admin, { target: 'url', op: text('old', 'new') }, session);
    expect((await write('POST', `/collections/${f.col}/find-replace/apply`, admin, { previewId: p.data.previewId }, session)).status).toBe(200);
    const stale = await write('PUT', `/requests/${f.ids.a}`, admin, { url: 'http://old.example/a', baseVersion: version }, session);
    expect([stale.status, stale.data.code]).toEqual([409, 'STALE']);
    expect((await f.requests()).byId.get(f.ids.a).url).toBe('http://new.example/a');
  });

  it('is 409 when a request or its folder left the chosen folder after the search', async () => {
    for (const move of ['request', 'folder']) {
      const f = await fixture();
      const p = await f.preview({ folderId: f.v2, target: 'url', op: text('old', 'new') });
      if (move === 'request') await write('PUT', `/requests/${f.ids.a}`, admin, { folderId: f.sibling });
      else expect((await write('PUT', `/folders/${f.deep}`, admin, { parentFolderId: f.sibling })).status).toBe(200);
      const r = await f.apply({ previewId: p.data.previewId });
      expect([move, r.status, r.data.code]).toEqual([move, 409, 'REQUESTS_CHANGED']);
      for (const x of (await f.requests()).byId.values()) expect(x.url).toContain('old.example');
    }
  });

  it('refuses to apply a cut preview as a whole', async () => {
    const f = await fixture();
    await write('PUT', `/requests/${f.ids.a}`, admin, { testScript: 'z'.repeat(20_001) });
    const p = await f.preview({ target: 'testScript', op: text('z', 'y') });
    expect(p.data.truncated).toBe(true);
    const r = await f.apply({ previewId: p.data.previewId });
    expect([r.status, r.data.code]).toEqual([413, 'TOO_LARGE']);
  });

  it('Set auth reports what Inherit will use and keeps new secrets out of the preview', async () => {
    const f = await fixture();
    let p = await f.preview({ target: 'auth', op: { kind: 'setAuth', auth: { type: 'inherit' }, onlyIfType: ['hasCredentials'] } });
    expect(p.data.items.find((i: any) => i.id === f.ids.b).inheritsFrom).toEqual({ type: 'basic', name: 'v2', kind: 'folder' });
    p = await f.preview({ target: 'auth', op: { kind: 'setAuth', auth: { type: 'bearer', bearer: { token: 'Brand-New-Secret' } } } });
    expect(p.data.totals.requests).toBe(3);
    expect(JSON.stringify(p.data)).not.toMatch(/Brand-New-Secret|TopSecret/);
  });

  it('refuses a foreign folder, a wrong operation, oversized input, a bad regex and a catastrophic one', async () => {
    const f = await fixture();
    const other = await fixture();
    const code = async (body: object) => { const r = await f.preview(body); return [r.status, r.data.code]; };
    expect(await code({ folderId: other.v2, target: 'url', op: text('a', 'b') })).toEqual([400, 'BAD_FOLDER']);
    expect(await code({ target: 'url', op: { kind: 'reset' } })).toEqual([400, 'BAD_OPERATION']);
    expect((await f.preview({ target: 'url', op: text('x'.repeat(1001), '') })).status).toBe(400);
    expect(await code({ target: 'url', op: text('(', '', true) })).toEqual([400, 'INVALID_REGEX']);
    await write('PUT', `/requests/${f.ids.a}`, admin, { testScript: `${'a'.repeat(60)}!` });
    expect(await code({ target: 'testScript', op: text('(a+)+$', '', true) })).toEqual([400, 'PATTERN_TIMEOUT']);
  });
});
