import { test, expect, type APIRequestContext, type Page } from '../fixtures';
import { apiAsAdmin } from '../helpers';
import { makeUser, newCtx, makeWorkspace } from './invite-helpers';
test.describe('Share links and forks (API + share page)', () => {
  // these tests provoke 4xx/handled failures on purpose; the app records them in fperrors
  test.use({ allowFpErrors: [/server-auth|status code 40[013]|Error parsing data file/] });

  let seq = 0;
  const uniq = (p: string) => `${p}_${Date.now()}_${seq++}_${Math.floor(Math.random() * 1e5)}`;
  const idOf = (o: any) => (o.id ?? o._id) as string;

  async function newUser(prefix: string) {
    const u = await makeUser(prefix);
    const wsList = await (await u.ctx.get('/api/workspaces')).json();
    const ws = wsList.find((w: any) => w.isPersonal) ?? wsList[0];
    return { ...u, wsId: idOf(ws) };
  }

  /** Login rate limit (15/15min per IP) makes UI logins unusable here: reuse the API session cookie instead. */
  async function loginUi(page: Page, u: { ctx: APIRequestContext }) {
    await page.context().addCookies((await u.ctx.storageState()).cookies);
    // The server's CSRF check only whitelists the client origin; the browser page runs on its own port.
    await page.context().route('**/api/**', async (r) => {
      if (r.request().method() === 'GET') return r.fallback();
      // The page may close mid-flight; an unhandled rejection here fails the whole run outside any test.
      try { const res = await r.fetch({ headers: { ...r.request().headers(), origin: new URL(page.url()).origin } }); await r.fulfill({ response: res }); } catch { /* page closed */ }
    });
    await page.goto('/');
    await expect(page.getByTestId('workspace-select')).toBeVisible();
  }

  async function mkCollection(ctx: APIRequestContext, wsId: string, name: string, reqs: Array<Record<string, any>> = []) {
    const col = await (await ctx.post(`/api/workspaces/${wsId}/collections`, { data: { name } })).json();
    const out: any[] = [];
    for (const r of reqs) {
      const res = await ctx.post(`/api/collections/${idOf(col)}/requests`, { data: { method: 'GET', ...r } });
      expect(res.ok(), 'create request ' + (await res.text())).toBeTruthy();
      out.push(await res.json());
    }
    return { colId: idOf(col), reqs: out };
  }

  async function share(ctx: APIRequestContext, colId: string) {
    const res = await ctx.post(`/api/share/collection/${colId}`, { data: { expiresInDays: 7, accessCode: { enabled: false } } });
    expect(res.ok(), await res.text()).toBeTruthy();
    const b = await res.json();
    return (b.shortId ?? b.url?.split('/').pop()) as string;
  }

  test('[M1.2] public share view does not leak secrets from the URL query or auth', async () => {
    const u = await newUser('m12');
    const { colId } = await mkCollection(u.ctx, u.wsId, 'Shared', [{
      name: 'S', url: 'http://x.test/a?access_token=SUPERSECRET&q=1',
      auth: { type: 'bearer', bearer: { token: 'BEARERSECRET' } },
      headers: [{ key: 'Authorization', value: 'Bearer HDRSECRET', enabled: true }],
    }]);
    const id = await share(u.ctx, colId);
    const text = await (await (await newCtx()).get(`/api/share/${id}`)).text();
    for (const s of ['SUPERSECRET', 'BEARERSECRET', 'HDRSECRET']) expect(text, s).not.toContain(s);
  });

  test('[M1.3] anonymous holder of a share link cannot write', async () => {
    const u = await newUser('m13');
    const { colId, reqs } = await mkCollection(u.ctx, u.wsId, 'Shared', [{ name: 'S', url: 'http://x.test' }]);
    const id = await share(u.ctx, colId);
    const a = await newCtx();
    expect((await a.put(`/api/requests/${idOf(reqs[0])}`, { data: { name: 'hacked' } })).status()).toBe(401);
    expect((await a.delete(`/api/share/${id}`)).status()).toBe(401);
    expect((await a.post(`/api/share/collection/${colId}`, { data: { expiresInDays: 7 } })).status()).toBe(401);
  });

  test('[M1.3b] BUG-03: share links of a collection can be listed after the dialog closes', async () => {
    const u = await newUser('m13b');
    const { colId } = await mkCollection(u.ctx, u.wsId, 'Shared');
    const id = await share(u.ctx, colId);
    const res = await u.ctx.get(`/api/share/collection/${colId}/links`);
    expect(res.status()).toBe(200);
    expect(JSON.stringify(await res.json())).toContain(id);
  });

  test('[SEC-SHARE1] a workspace owner can revoke a link made by an editor, and absurd expiry is rejected', async () => {
    const owner = await newUser('sh1o');
    const editor = await newUser('sh1e');
    const wsId = await makeWorkspace(owner.ctx);
    expect((await owner.ctx.post(`/api/workspaces/${wsId}/members`, { data: { email: editor.email, role: 'editor' } })).status()).toBe(201);
    await editor.ctx.get('/api/workspaces'); // pending invite becomes a membership on the invitee's next request
    const { colId } = await mkCollection(owner.ctx, wsId, 'Shared');
    const id = await share(editor.ctx, colId);
    const bad = await editor.ctx.post(`/api/share/collection/${colId}`, { data: { expiresInDays: 1e9 } });
    expect(bad.status()).toBe(400);
    const links = await (await owner.ctx.get(`/api/share/collection/${colId}/links`)).json();
    expect(links.find((l: any) => l.shortId === id)?.canRevoke).toBe(true);
    expect((await owner.ctx.delete(`/api/share/${id}`)).status()).toBe(200);
  });

  test('[SHARE-create] expiry must be 1, 7 or 30 days; the response has no token', async () => {
    const u = await newUser('shc1');
    const { colId } = await mkCollection(u.ctx, u.wsId, 'Shared');
    const url = `/api/share/collection/${colId}`;
    for (const data of [{}, { expiresInDays: null }, { expiresInDays: 2 }, { expiresInDays: 365 }, { expiresInDays: 7, extra: 1 }]) {
      expect((await u.ctx.post(url, { data })).status(), JSON.stringify(data)).toBe(400);
    }
    for (const days of [1, 7, 30]) {
      const res = await u.ctx.post(url, { data: { expiresInDays: days, label: 'for Acme' } });
      expect(res.status(), await res.text()).toBe(200);
      const body = await res.json();
      expect(body.token).toBeUndefined();
      expect(body.label).toBe('for Acme');
      const ms = new Date(body.expiresAt).getTime() - Date.now();
      expect(Math.abs(ms - days * 86_400_000)).toBeLessThan(60_000);
    }
  });

  test('[SHARE-create] variable modes: environment copies values server-side, secrets need the opt-in, blank means ask', async () => {
    const u = await newUser('shc2');
    const { colId } = await mkCollection(u.ctx, u.wsId, 'Shared');
    const other = await newUser('shc2x');
    const mkEnv = async (ctx: APIRequestContext, wsId: string) => idOf(await (await ctx.post(`/api/workspaces/${wsId}/environments`, { data: { name: 'QA', variables: [
      { key: 'baseUrl', value: 'https://qa.example.test', type: 'default', enabled: true },
      { key: 'apiKey', value: 'SECRETVALUE', type: 'secret', enabled: true },
    ] } })).json());
    const envId = await mkEnv(u.ctx, u.wsId);
    const url = `/api/share/collection/${colId}`;
    const items = [{ key: 'baseUrl' }, { key: 'apiKey' }, { key: 'phone' }, { key: 'dropped', include: false }];

    const noOptIn = await (await u.ctx.post(url, { data: { expiresInDays: 7, variables: { mode: 'environment', environmentId: envId, items } } })).json();
    expect(noOptIn.envMode).toBe('environment');
    expect(noOptIn.variableKeys).toEqual(['baseUrl', 'apiKey', 'phone']);
    expect([noOptIn.variablesSet, noOptIn.variablesAsked]).toEqual([1, 2]); // the secret stays with the recipient

    const optIn = await (await u.ctx.post(url, { data: { expiresInDays: 7, variables: { mode: 'environment', environmentId: envId, items, allowSecretKeys: ['apiKey'] } } })).json();
    expect([optIn.variablesSet, optIn.variablesAsked]).toEqual([2, 1]);

    const custom = await (await u.ctx.post(url, { data: { expiresInDays: 1, variables: { mode: 'custom', items: [{ key: 'tenant', value: 't-1' }, { key: 'pw', prompt: true, value: 'ignored' }] } } })).json();
    expect(custom.envMode).toBe('custom');
    expect([custom.variablesSet, custom.variablesAsked]).toEqual([1, 1]);

    // An environment of another workspace must look like it does not exist.
    const foreignEnv = await mkEnv(other.ctx, other.wsId);
    const foreign = await u.ctx.post(url, { data: { expiresInDays: 7, variables: { mode: 'environment', environmentId: foreignEnv, items } } });
    expect(foreign.status()).toBe(404);
    expect((await u.ctx.post(url, { data: { expiresInDays: 7, variables: { mode: 'environment', items } } })).status()).toBe(400);
  });

  test('[SHARE-create] a collection holds at most 20 active links; the 409 names the count', async () => {
    const u = await newUser('shc3');
    const { colId } = await mkCollection(u.ctx, u.wsId, 'Shared');
    for (let i = 0; i < 20; i++) expect((await u.ctx.post(`/api/share/collection/${colId}`, { data: { expiresInDays: 1 } })).status()).toBe(200);
    const over = await u.ctx.post(`/api/share/collection/${colId}`, { data: { expiresInDays: 1 } });
    expect(over.status()).toBe(409);
    const body = await over.json();
    expect(body.count).toBe(20);
    expect(body.message).toContain('20');
  });

  test('[SHARE-public] the public view carries variables, usedVariables, body, params and placeholder-only auth, with no-store headers', async () => {
    const u = await newUser('shp1');
    const { colId } = await mkCollection(u.ctx, u.wsId, 'Shared', [
      {
        name: 'Login', method: 'POST', url: '{{baseUrl}}/login?phone={{phone}}&api_key=LITERALKEY',
        params: [{ key: 'phone', value: '{{phone}}', enabled: true }, { key: 'api_key', value: 'LITERALKEY', enabled: true }],
        headers: [
          { key: 'Authorization', value: 'Bearer {{token}}', enabled: true },
          { key: 'X-Api-Key', value: 'LITERALHEADER', enabled: true },
          { key: 'X-Trace', value: 'trace-1', enabled: true },
        ],
        auth: { type: 'bearer', bearer: { token: '{{token}}' } },
        body: { mode: 'raw', rawLanguage: 'json', raw: '{"phone":"{{phone}}","password":"{{password}}","secret":"LITERALBODY","note":"hi"}' },
        preRequestScript: 'console.log("SCRIPTSECRET")',
      },
      { name: 'Basic', url: '{{baseUrl}}/b', auth: { type: 'basic', basic: { username: 'bob', password: 'LITERALPW' } } },
    ]);
    const env = idOf(await (await u.ctx.post(`/api/workspaces/${u.wsId}/environments`, { data: { name: 'QA', variables: [
      { key: 'baseUrl', value: 'https://qa.example.test', type: 'default', enabled: true },
      { key: 'token', value: 'TOKENVALUE', type: 'secret', enabled: true },
    ] } })).json());
    const created = await (await u.ctx.post(`/api/share/collection/${colId}`, { data: { expiresInDays: 7, accessCode: { enabled: false }, variables: {
      mode: 'environment', environmentId: env, allowSecretKeys: ['token'],
      items: [{ key: 'baseUrl' }, { key: 'token' }, { key: 'phone' }, { key: 'password', prompt: true }],
    } } })).json();

    const anon = await newCtx();
    const res = await anon.get(`/api/share/${created.shortId}`);
    expect(res.status()).toBe(200);
    expect(res.headers()['cache-control']).toContain('no-store');
    expect(res.headers()['referrer-policy']).toBe('no-referrer');
    expect(res.headers()['x-robots-tag']).toContain('noindex');
    const body = await res.json();
    expect(body.variables).toEqual([
      { key: 'baseUrl', value: 'https://qa.example.test', secret: false },
      { key: 'token', value: 'TOKENVALUE', secret: true },
      { key: 'phone', value: null, secret: false },
      { key: 'password', value: null, secret: false },
    ]);
    expect(body.usedVariables).toEqual(['baseUrl', 'password', 'phone', 'token']);
    const login = body.requests.find((r: any) => r.name === 'Login');
    expect(login.headers.map((h: any) => h.key).sort()).toEqual(['Authorization', 'X-Trace']);
    expect(login.auth).toEqual({ type: 'bearer', bearer: { token: '{{token}}' } });
    expect(login.params.find((p: any) => p.key === 'phone').value).toBe('{{phone}}');
    expect(login.params.find((p: any) => p.key === 'api_key').value).toBe('');
    expect(JSON.parse(login.body.raw)).toEqual({ phone: '{{phone}}', password: '{{password}}', secret: '', note: 'hi' });
    expect(body.requests.find((r: any) => r.name === 'Basic').auth).toEqual({ type: 'basic' });
    const text = JSON.stringify(body);
    for (const leaked of ['LITERALKEY', 'LITERALHEADER', 'LITERALBODY', 'LITERALPW', 'SCRIPTSECRET']) expect(text, leaked).not.toContain(leaked);

    // A link with no variables still answers, with empty lists.
    const plain = await (await anon.get(`/api/share/${await share(u.ctx, colId)}`)).json();
    expect(plain.variables).toEqual([]);
  });

  test('[SHARE-public] expired, unknown and creator-lost-access links all answer the same 404', async () => {
    const owner = await newUser('shp2o');
    const editor = await newUser('shp2e');
    const wsId = await makeWorkspace(owner.ctx);
    expect((await owner.ctx.post(`/api/workspaces/${wsId}/members`, { data: { email: editor.email, role: 'editor' } })).status()).toBe(201);
    await editor.ctx.get('/api/workspaces');
    const { colId } = await mkCollection(owner.ctx, wsId, 'Shared', [{ name: 'S', url: 'http://x.test' }]);
    const anon = await newCtx();
    const gone = await (await anon.get('/api/share/aaaaaaaaaaaaaaaaaaaa')).json();

    // The editor's link works, then stops when the editor is demoted to viewer; the owner's own link is unaffected.
    const byEditor = await share(editor.ctx, colId);
    const byOwner = await share(owner.ctx, colId);
    expect((await anon.get(`/api/share/${byEditor}`)).status()).toBe(200);
    expect((await owner.ctx.put(`/api/workspaces/${wsId}/members/${editor.id}`, { data: { role: 'viewer' } })).ok()).toBeTruthy();
    const demoted = await anon.get(`/api/share/${byEditor}`);
    expect(demoted.status()).toBe(404);
    expect(await demoted.json()).toEqual(gone);
    expect((await anon.get(`/api/share/${byOwner}`)).status()).toBe(200);

    // Promoted again the link works (nothing was deleted); removed from the workspace it is gone again.
    expect((await owner.ctx.put(`/api/workspaces/${wsId}/members/${editor.id}`, { data: { role: 'editor' } })).ok()).toBeTruthy();
    expect((await anon.get(`/api/share/${byEditor}`)).status()).toBe(200);
    expect((await owner.ctx.delete(`/api/workspaces/${wsId}/members/${editor.id}`)).ok()).toBeTruthy();
    expect((await anon.get(`/api/share/${byEditor}`)).status()).toBe(404);
    expect((await owner.ctx.post(`/api/share/${byEditor}/fork`, { data: { workspaceId: wsId } })).status()).toBe(404);
  });

  test('[SHARE-code] the access code gates the link, 3 wrong codes lock it for everyone, the creator unlocks or re-codes it', async () => {
    const u = await newUser('shcode');
    const { colId } = await mkCollection(u.ctx, u.wsId, 'Shared', [{ name: 'S', url: 'http://x.test' }]);
    const anon = await newCtx();
    const created = await (await u.ctx.post(`/api/share/collection/${colId}`, { data: { expiresInDays: 7 } })).json();
    expect(created.accessCode).toMatch(/^\d{6}$/);
    expect(created.url).not.toContain(created.accessCode);
    const id = created.shortId;
    const unlock = (code: string) => anon.post(`/api/share/${id}/unlock`, { data: { code } });

    // The gate shows the real attempt numbers and never the collection.
    const gate = await (await anon.get(`/api/share/${id}`)).json();
    expect(gate).toEqual({ requiresCode: true, locked: false, attemptsLeft: 3, attemptsUsed: 0, maxAttempts: 3 });
    const wrong = created.accessCode === '000000' ? '111111' : '000000';
    const w1 = await unlock(wrong);
    expect(w1.status()).toBe(401);
    expect(await w1.json()).toMatchObject({ attemptsUsed: 1, maxAttempts: 3, attemptsLeft: 2, locked: false });
    // A reload (new request) sees the server's count, not a client one.
    expect(await (await anon.get(`/api/share/${id}`)).json()).toMatchObject({ attemptsUsed: 1, maxAttempts: 3 });
    expect((await unlock(wrong)).status()).toBe(401);
    const w3 = await unlock(wrong);
    expect(w3.status()).toBe(423);
    expect(await w3.json()).toMatchObject({ locked: true, attemptsUsed: 3 });
    expect((await unlock(created.accessCode)).status()).toBe(423);
    expect(await (await anon.get(`/api/share/${id}`)).json()).toMatchObject({ requiresCode: true, locked: true });

    // The list shows it as locked; unlock lets the right code in.
    const row = (await (await u.ctx.get(`/api/share/collection/${colId}/links`)).json()).find((l: any) => l.shortId === id);
    expect(row).toMatchObject({ hasCode: true, locked: true });
    expect(JSON.stringify(row)).not.toContain(created.accessCode);
    expect((await u.ctx.post(`/api/share/${id}/reset`, { data: { action: 'unlock' } })).status()).toBe(200);
    const ok = await unlock(created.accessCode);
    expect(ok.status()).toBe(200);
    const { token } = await ok.json();
    const opened = await anon.get(`/api/share/${id}`, { headers: { 'x-share-token': token } });
    expect((await opened.json()).collection.name).toBe('Shared');

    // New code voids the old code and the old token; only the creator side may reset.
    expect((await anon.post(`/api/share/${id}/reset`, { data: { action: 'unlock' } })).status()).toBe(401);
    const fresh = await (await u.ctx.post(`/api/share/${id}/reset`, { data: { action: 'new-code', code: 'fresh-code-9' } })).json();
    expect(fresh.accessCode).toBe('fresh-code-9');
    expect(await (await anon.get(`/api/share/${id}`, { headers: { 'x-share-token': token } })).json()).toMatchObject({ requiresCode: true });
    expect((await unlock(created.accessCode)).status()).toBe(401);
    expect((await unlock('fresh-code-9')).status()).toBe(200);

    // Neither code reaches the audit log; the lock, unlock and reset are recorded.
    const activity = await (await u.ctx.get(`/api/workspaces/${u.wsId}/activity?limit=200`)).json();
    const text = JSON.stringify(activity);
    expect(text).not.toContain(created.accessCode);
    expect(text).not.toContain('fresh-code-9');
    const actions = activity.map((a: any) => a.action);
    for (const a of ['share.create', 'share.locked', 'share.unlock', 'share.code_reset']) expect(actions, a).toContain(a);

    // Own code, bad own code, and "anyone with the link".
    const own = await (await u.ctx.post(`/api/share/collection/${colId}`, { data: { expiresInDays: 1, accessCode: { code: 'abc-1234' } } })).json();
    expect(own.accessCode).toBe('abc-1234');
    expect((await u.ctx.post(`/api/share/collection/${colId}`, { data: { expiresInDays: 1, accessCode: { code: 'abc' } } })).status()).toBe(400);
    const open = await (await u.ctx.post(`/api/share/collection/${colId}`, { data: { expiresInDays: 1, accessCode: { enabled: false } } })).json();
    expect(open.accessCode).toBeNull();
    const direct = await (await anon.get(`/api/share/${open.shortId}`)).json();
    expect(direct.requiresCode).toBe(false);
    expect(direct.collection.name).toBe('Shared');
  });

  test('[SHARE-env] environment mode shares the effective value (current, else initial) and creator and recipient counts agree', async () => {
    const u = await newUser('shenv');
    const { colId } = await mkCollection(u.ctx, u.wsId, 'EnvShared', [{ name: 'S', url: '{{baseUrl}}/x/{{plan}}?p={{phone}}' }]);
    const envId = idOf(await (await u.ctx.post(`/api/workspaces/${u.wsId}/environments`, { data: { name: 'QA', variables: [
      { key: 'baseUrl', initialValue: 'https://qa.example.test', currentValue: '', enabled: true },
      { key: 'plan', initialValue: 'free', currentValue: 'pro', enabled: true },
      { key: 'phone', initialValue: '', currentValue: '', enabled: true },
    ] } })).json());
    const made = await (await u.ctx.post(`/api/share/collection/${colId}`, { data: { expiresInDays: 7, accessCode: { enabled: false }, variables: {
      mode: 'environment', environmentId: envId, items: [{ key: 'baseUrl' }, { key: 'plan' }, { key: 'phone' }],
    } } })).json();
    const anon = await (await newCtx()).get(`/api/share/${made.shortId}`);
    const body = await anon.json();
    expect(body.variables).toEqual([
      { key: 'baseUrl', value: 'https://qa.example.test', secret: false },
      { key: 'plan', value: 'pro', secret: false },
      { key: 'phone', value: null, secret: false },
    ]);
    // One source for the counts: the link's variables plus the names the requests use.
    expect(made).toMatchObject({ variablesSet: 2, variablesAsked: 1 });
    const list = await (await u.ctx.get(`/api/share/collection/${colId}/links`)).json();
    expect(list.find((l: any) => l.shortId === made.shortId)).toMatchObject({ variablesSet: 2, variablesAsked: 1 });
    const unsetNeeded = body.variables.filter((v: any) => !v.value).length + body.usedVariables.filter((n: string) => !body.variables.some((v: any) => v.key === n)).length;
    expect(unsetNeeded).toBe(made.variablesAsked);

    // A request that uses a name the link does not list is counted on both sides.
    const { colId: col2 } = await mkCollection(u.ctx, u.wsId, 'Extra', [{ name: 'S', url: '{{baseUrl}}/{{other}}' }]);
    const m2 = await (await u.ctx.post(`/api/share/collection/${col2}`, { data: { expiresInDays: 7, accessCode: { enabled: false }, variables: { mode: 'custom', items: [{ key: 'baseUrl', value: 'https://a.test' }] } } })).json();
    expect(m2).toMatchObject({ variablesSet: 1, variablesAsked: 1 });
    expect((await (await u.ctx.get('/api/share/mine')).json()).find((l: any) => l.shortId === m2.shortId)).toMatchObject({ variablesAsked: 1 });
  });

  test('[SHARE-mine] My links and the collection list show names and counts, never values; revoke is audited; creator-lost links show inactive', async () => {
    const owner = await newUser('shm1o');
    const editor = await newUser('shm1e');
    const wsId = await makeWorkspace(owner.ctx);
    expect((await owner.ctx.post(`/api/workspaces/${wsId}/members`, { data: { email: editor.email, role: 'editor' } })).status()).toBe(201);
    await editor.ctx.get('/api/workspaces');
    const { colId } = await mkCollection(owner.ctx, wsId, 'Shared', [{ name: 'S', url: '{{host}}/x' }]);
    const made = await (await editor.ctx.post(`/api/share/collection/${colId}`, { data: { expiresInDays: 7, label: 'for Acme', accessCode: { enabled: false }, variables: {
      mode: 'custom', items: [{ key: 'host', value: 'https://TOPSECRETHOST.test' }, { key: 'phone', prompt: true }],
    } } })).json();

    const mine = await (await editor.ctx.get('/api/share/mine')).json();
    const row = mine.find((l: any) => l.shortId === made.shortId);
    expect(row).toMatchObject({ label: 'for Acme', collectionName: 'Shared', variableKeys: ['host', 'phone'], variablesSet: 1, variablesAsked: 1, inactive: false, accessCount: 0 });
    expect(JSON.stringify(mine)).not.toContain('TOPSECRETHOST');
    expect((await owner.ctx.get('/api/share/mine')).status()).toBe(200);
    expect((await (await owner.ctx.get('/api/share/mine')).json()).some((l: any) => l.shortId === made.shortId)).toBe(false);

    const list = await (await owner.ctx.get(`/api/share/collection/${colId}/links`)).json();
    expect(list.find((l: any) => l.shortId === made.shortId)).toMatchObject({ inactive: false, mine: false, canRevoke: true, variablesSet: 1 });
    expect(JSON.stringify(list)).not.toContain('TOPSECRETHOST');

    // The creator is demoted: the link is inactive, still listed for the owner, who can still delete it.
    expect((await owner.ctx.put(`/api/workspaces/${wsId}/members/${editor.id}`, { data: { role: 'viewer' } })).ok()).toBeTruthy();
    const after = await (await owner.ctx.get(`/api/share/collection/${colId}/links`)).json();
    expect(after.find((l: any) => l.shortId === made.shortId)).toMatchObject({ inactive: true });
    expect((await owner.ctx.delete(`/api/share/${made.shortId}`)).status()).toBe(200);
    expect((await owner.ctx.delete(`/api/share/${made.shortId}`)).status()).toBe(404);
    const activity = await (await owner.ctx.get(`/api/workspaces/${wsId}/activity?limit=200`)).json();
    expect(activity.map((a: any) => a.action)).toEqual(expect.arrayContaining(['share.create', 'share.revoke']));
    expect(JSON.stringify(activity)).not.toContain('TOPSECRETHOST');
  });

  test('[SEC-SHARE2] share ids are long and unguessable (120 bits); short legacy ids are not served', async () => {
    const u = await newUser('sh2');
    const { colId } = await mkCollection(u.ctx, u.wsId, 'Shared');
    const id = await share(u.ctx, colId);
    expect(id).toMatch(/^[A-Za-z0-9_-]{20}$/);
    expect((await u.ctx.get(`/api/share/${id}`)).status()).toBe(200);
    expect((await u.ctx.get('/api/share/0123456789ab')).status()).toBe(404);
  });

  test('[M1.7] invalid share ids (NUL byte, long, SQLi, traversal) answer 404, never 500', async () => {
    const a = await newCtx();
    for (const bad of ['%00', 'a'.repeat(1000), '%27%20OR%201=1--', '%2e%2e%2fadmin', 'zz%00zz']) {
      const res = await a.get(`/api/share/${bad}`);
      // A NUL byte in the path is rejected up front as a 400 (server/src/index.ts); the rest are plain 404s.
      // What this guards is "never 500".
      expect([400, 404], bad).toContain(res.status());
    }
  });

  test('[M1.14] share page shows a Fork button to a logged-in user and forks', async ({ page }) => {
    const u = await newUser('m114');
    const { colId } = await mkCollection(u.ctx, u.wsId, 'Shared', [{ name: 'S', url: 'http://x.test' }]);
    const id = await share(u.ctx, colId);
    await loginUi(page, u);
    await page.goto(`/share/${id}`);
    await expect(page.getByTestId('share-page-fork')).toBeVisible();
    await page.getByTestId('share-page-fork').click();
    await expect.poll(async () => (await (await u.ctx.get(`/api/workspaces/${u.wsId}/collections`)).json()).length).toBe(2);
  });

  test('[M2.6] a second fork of the same source collection succeeds (no 500)', async () => {
    const u = await newUser('m26');
    const w1 = await (await u.ctx.post('/api/workspaces', { data: { name: uniq('team') } })).json();
    const { colId } = await mkCollection(u.ctx, idOf(w1), 'Src', [{ name: 'S', url: 'http://x.test' }]);
    for (let i = 0; i < 2; i++) {
      const res = await u.ctx.post(`/api/collections/${colId}/fork`, { data: { targetWorkspaceId: u.wsId, name: `Fork ${i}` } });
      expect(res.status(), await res.text()).toBe(201);
    }
  });

  test('[M3.1] fork options work from a team workspace into the admin personal workspace', async () => {
    const admin = await apiAsAdmin();
    const wsList = await (await admin.get('/api/workspaces')).json();
    const personal = wsList.find((w: any) => w.isPersonal);
    expect(personal, 'admin has a personal workspace').toBeTruthy();
    const team = await (await admin.post('/api/workspaces', { data: { name: uniq('team') } })).json();
    const { colId } = await mkCollection(admin, idOf(team), 'TeamSrc', [{ name: 'S', url: 'http://x.test' }]);
    const res = await admin.post(`/api/collections/${colId}/fork`, { data: { targetWorkspaceId: idOf(personal), name: uniq('forkM31') } });
    expect(res.status(), await res.text()).toBe(201);
  });

  // A saved response ("snapshot") with its secrets kept (sealed) and a credential response header.
  const snapshotPayload = (name: string, includeSecrets: boolean) => ({
    name, description: 'kept', includeSecrets,
    request: { method: 'GET', url: 'http://x.test/a?access_token=SNAPQUERY', headers: [{ key: 'Authorization', value: 'Bearer SNAPSECRET', enabled: true }, { key: 'X-Trace', value: 't-1', enabled: true }], auth: { type: 'bearer', bearer: { token: 'SNAPBEARER' } } },
    response: { status: 200, statusText: 'OK', headers: { 'content-type': 'application/json', 'set-cookie': 'sid=SNAPCOOKIE' }, body: '{"ok":true}', responseTime: 5, size: 11 },
  });

  test('[SNAPSHOTS-FORK] a fork copies saved responses: the owner keeps sealed secrets, a viewer gets them masked', async () => {
    const owner = await newUser('snapfo');
    const viewer = await newUser('snapfv');
    const team = await makeWorkspace(owner.ctx, uniq('snap team'));
    expect((await owner.ctx.post(`/api/workspaces/${team}/members`, { data: { email: viewer.email, role: 'viewer' } })).ok()).toBeTruthy();
    const { colId, reqs } = await mkCollection(owner.ctx, team, 'SnapSrc', [{ name: 'S', url: 'http://x.test/a' }]);
    const saved = await owner.ctx.post(`/api/requests/${idOf(reqs[0])}/snapshots`, { data: snapshotPayload('Kept secrets', true) });
    expect(saved.status(), await saved.text()).toBe(201);

    const forkInto = async (u: typeof owner) => {
      const res = await u.ctx.post(`/api/collections/${colId}/fork`, { data: { targetWorkspaceId: u.wsId, name: uniq('snapfork') } });
      expect(res.status(), await res.text()).toBe(201);
      const forkColId = idOf((await res.json()).fork.collection);
      const forkReq = (await (await u.ctx.get(`/api/collections/${forkColId}/requests`)).json())[0];
      const list = await (await u.ctx.get(`/api/workspaces/${u.wsId}/snapshots`)).json();
      const mine = list.filter((s: any) => s.requestId === idOf(forkReq));
      expect(mine.map((s: any) => s.name)).toEqual(['Kept secrets']);
      return (await u.ctx.get(`/api/snapshots/${idOf(mine[0])}`)).json();
    };
    const own = await forkInto(owner);
    expect(own.secretsIncluded).toBe(true);
    expect(own.description).toBe('kept');
    expect(own.request.headers.find((h: any) => h.key === 'Authorization').value).toBe('Bearer SNAPSECRET');
    expect(own.response.body).toBe('{"ok":true}');

    const theirs = await forkInto(viewer);
    expect(theirs.secretsIncluded).toBe(false);
    const text = JSON.stringify(theirs);
    for (const s of ['SNAPSECRET', 'SNAPBEARER', 'SNAPCOOKIE', 'SNAPQUERY']) expect(text, s).not.toContain(s);
    expect(theirs.request.headers.find((h: any) => h.key === 'X-Trace').value).toBe('t-1');
  });

  test('[SNAPSHOTS-SHARE] the public view lists saved responses read-only, without any secret or sealed value', async () => {
    const u = await newUser('snapsh');
    const { colId, reqs } = await mkCollection(u.ctx, u.wsId, 'SnapShared', [{ name: 'S', url: 'http://x.test/a' }]);
    expect((await u.ctx.post(`/api/requests/${idOf(reqs[0])}/snapshots`, { data: snapshotPayload('Happy', true) })).status()).toBe(201);
    const id = await share(u.ctx, colId);
    const anon = await newCtx();
    const view = await (await anon.get(`/api/share/${id}`)).json();
    const snaps = view.requests[0].snapshots;
    expect(snaps).toHaveLength(1);
    expect(snaps[0]).toMatchObject({ name: 'Happy', description: 'kept', status: 200 });
    expect(snaps[0].id ?? snaps[0]._id).toBeUndefined(); // no internal ids, a per-link key instead
    const detail = await anon.get(`/api/share/${id}/snapshots/${snaps[0].key}`);
    expect(detail.status(), await detail.text()).toBe(200);
    const d = await detail.json();
    expect(d.response.body).toBe('{"ok":true}');
    expect(d.request.headers.map((h: any) => h.key)).toEqual(['X-Trace']);
    const all = JSON.stringify(view) + JSON.stringify(d);
    for (const s of ['SNAPSECRET', 'SNAPBEARER', 'SNAPCOOKIE', 'SNAPQUERY', 'v1.gcm.', 'createdBy']) expect(all, s).not.toContain(s);
    // A key of another link (or a made-up one) is not found.
    expect((await anon.get(`/api/share/${id}/snapshots/nope`)).status()).toBe(404);
  });

  test('SN-1 / SN-2 masked snapshots and the public view leave out every credential: resolved URL, header-auth, OAuth fields, userinfo, token-like headers, wsse:Password, JSON secrets', async () => {
    const u = await newUser('snapsn');
    const { colId, reqs } = await mkCollection(u.ctx, u.wsId, 'SnapMasked', [{ name: 'S', url: 'http://x.test/a' }]);
    const payload = {
      name: 'Masked', includeSecrets: false,
      request: {
        method: 'POST', url: 'https://SNUSER:SNPASS@x.test/a', resolvedUrl: 'http://internal-SNHOST.corp:8080/a',
        headers: [{ key: 'X-Amz-Security-Token', value: 'SNAMZ', enabled: true }, { key: 'X-Auth', value: 'SNXAUTH', enabled: true }, { key: 'Ocp-Apim-Subscription-Key', value: 'SNAPIM', enabled: true }, { key: 'X-Trace', value: 't-1', enabled: true }],
        auth: { type: 'oauth2', header: { key: 'X-Key', value: 'SNHDRAUTH' }, oauth2: { password: 'SNOAPW', codeVerifier: 'SNVERIFIER', clientSecret: 'SNCLIENT', clientId: 'public-id' } },
        body: { mode: 'raw', raw: '<s:Envelope xmlns:s="urn:s"><s:Header><wsse:Security xmlns:wsse="urn:w"><wsse:Password Type="t">SNWSSE</wsse:Password></wsse:Security></s:Header></s:Envelope>' },
      },
      response: { status: 200, statusText: 'OK', headers: { 'content-type': 'application/json', 'x-token': 'SNXTOKEN' }, body: '{"ok":true,"access_token":"SNRESPTOKEN","password":"SNRESPPW"}', responseTime: 5, size: 11 },
    };
    const saved = await u.ctx.post(`/api/requests/${idOf(reqs[0])}/snapshots`, { data: payload });
    expect(saved.status(), await saved.text()).toBe(201);
    const stored = JSON.stringify(await (await u.ctx.get(`/api/snapshots/${idOf(await saved.json())}`)).json());
    for (const s of ['SNUSER', 'SNPASS', 'SNAMZ', 'SNXAUTH', 'SNAPIM', 'SNHDRAUTH', 'SNOAPW', 'SNVERIFIER', 'SNCLIENT', 'SNWSSE', 'SNXTOKEN']) expect(stored, s).not.toContain(s);
    expect(stored).toContain('t-1');
    expect(stored).toContain('public-id');
    // A snapshot that kept its secrets is still published without them.
    expect((await u.ctx.post(`/api/requests/${idOf(reqs[0])}/snapshots`, { data: { ...payload, name: 'Kept', includeSecrets: true } })).status()).toBe(201);
    const id = await share(u.ctx, colId);
    const anon = await newCtx();
    const view = await (await anon.get(`/api/share/${id}`)).json();
    let all = JSON.stringify(view);
    for (const s of view.requests[0].snapshots) all += JSON.stringify(await (await anon.get(`/api/share/${id}/snapshots/${s.key}`)).json());
    for (const s of ['SNHOST', 'SNUSER', 'SNPASS', 'SNXTOKEN', 'SNRESPTOKEN', 'SNRESPPW', 'SNWSSE', 'SNAMZ', 'resolvedUrl']) expect(all, s).not.toContain(s);
    expect(all).toContain('ok\\":true');
  });
});

// ── SEC05 (moved from sec-sec05.spec.ts) ──
{
  const idOf = (o: any) => (o.id ?? o._id) as string;
  let seq = 0;
  const uniq = (p: string) => `${p}_${Date.now()}_${seq++}_${Math.floor(Math.random() * 1e5)}`;

  async function personalWs(ctx: APIRequestContext): Promise<string> {
    const list = await (await ctx.get('/api/workspaces')).json();
    return idOf(list.find((w: any) => w.isPersonal));
  }

  async function forkRequestsText(ctx: APIRequestContext, forkColId: string): Promise<string> {
    return (await ctx.get(`/api/collections/${forkColId}/requests`)).text();
  }

  test.describe('SEC05: a fork stops syncing once its owner lost access to the source', () => {
    test('a removed fork owner gets no new source requests, while a source request reaches the fork before removal', async () => {
      const owner = await makeUser('sec05own');
      const forker = await makeUser('sec05fork');
      const sharedWs = await makeWorkspace(owner.ctx, uniq('sec05 shared'));
      const forkerWs = await personalWs(forker.ctx);

      const col = await (await owner.ctx.post(`/api/workspaces/${sharedWs}/collections`, { data: { name: uniq('src') } })).json();
      const colId = idOf(col);

      // The forker becomes a viewer of the shared workspace, then forks it into their own personal one.
      const invited = await owner.ctx.post(`/api/workspaces/${sharedWs}/members`, { data: { email: forker.email, role: 'viewer' } });
      expect(invited.ok(), await invited.text()).toBeTruthy();
      const fork = await forker.ctx.post(`/api/collections/${colId}/fork`, { data: { targetWorkspaceId: forkerWs, name: uniq('fork') } });
      expect(fork.status(), await fork.text()).toBe(201);
      const forkColId = idOf((await fork.json()).fork.collection);

      // Legit case: while the forker still has access, a new source request reaches the fork.
      const legitName = uniq('legit');
      const r1 = await owner.ctx.post(`/api/collections/${colId}/requests`, { data: { method: 'GET', name: legitName, url: 'http://x.test/legit' } });
      expect(r1.ok(), await r1.text()).toBeTruthy();
      await expect.poll(() => forkRequestsText(forker.ctx, forkColId), { timeout: 15000 }).toContain(legitName);

      // The owner removes the forker from the shared workspace.
      const removed = await owner.ctx.delete(`/api/workspaces/${sharedWs}/members/${forker.id}`);
      expect(removed.ok(), await removed.text()).toBeTruthy();

      // A new source request carrying a token must not be synced into the fork any more.
      const token = uniq('SEC05TOKEN');
      const r2 = await owner.ctx.post(`/api/collections/${colId}/requests`, {
        data: { method: 'GET', name: uniq('secret'), url: `http://x.test/secret?access_token=${token}` },
      });
      expect(r2.ok(), await r2.text()).toBeTruthy();
      await new Promise(r => setTimeout(r, 4000));

      expect(await forkRequestsText(forker.ctx, forkColId)).not.toContain(token);
    });
  });

  // FORK-DETACH: when the fork's source goes away (workspace or collection deleted) or its owner loses
  // read access, the fork is not deleted: it is detached and becomes a regular collection, with an audit entry.
  test.describe('FORK-DETACH: a fork whose source is gone or unreadable becomes a regular collection', () => {
    test.use({ allowFpErrors: [/status code 40[34]/] });

    /** Owner's shared workspace with a collection (folder + request + saved response) and an environment; forker forks it with the environment. */
    async function forkedSetup(prefix: string, opts: { role?: 'viewer' | 'editor'; isPublic?: boolean } = {}) {
      const owner = await makeUser(`${prefix}o`);
      const forker = await makeUser(`${prefix}f`);
      const sharedWs = await makeWorkspace(owner.ctx, uniq(`${prefix} shared`));
      if (opts.isPublic) expect((await owner.ctx.put(`/api/workspaces/${sharedWs}`, { data: { isPublic: true } })).ok()).toBeTruthy();
      else {
        const inv = await owner.ctx.post(`/api/workspaces/${sharedWs}/members`, { data: { email: forker.email, role: opts.role ?? 'editor' } });
        expect(inv.ok(), await inv.text()).toBeTruthy();
      }
      const colId = idOf(await (await owner.ctx.post(`/api/workspaces/${sharedWs}/collections`, { data: { name: uniq('src') } })).json());
      const folder = await (await owner.ctx.post(`/api/collections/${colId}/folders`, { data: { name: 'Kept Folder' } })).json();
      const req = await owner.ctx.post(`/api/collections/${colId}/requests`, { data: { method: 'GET', name: 'Kept Request', url: 'http://x.test/kept', folderId: idOf(folder) } });
      expect(req.ok(), await req.text()).toBeTruthy();
      const snap = await owner.ctx.post(`/api/requests/${idOf(await req.json())}/snapshots`, {
        data: { name: 'Kept Snapshot', includeSecrets: false, request: { method: 'GET', url: 'http://x.test/kept', headers: [] }, response: { status: 200, statusText: 'OK', headers: {}, body: 'ok', responseTime: 1, size: 2 } },
      });
      expect(snap.status(), await snap.text()).toBe(201);
      const env = await owner.ctx.post(`/api/workspaces/${sharedWs}/environments`, { data: { name: 'Kept Env', variables: [] } });
      expect(env.ok(), await env.text()).toBeTruthy();

      const forkerWs = await personalWs(forker.ctx);
      const fork = await forker.ctx.post(`/api/collections/${colId}/fork`, { data: { targetWorkspaceId: forkerWs, name: uniq('fork'), copyEnvironmentId: idOf(await env.json()) } });
      expect(fork.status(), await fork.text()).toBe(201);
      const forkColId = idOf((await fork.json()).fork.collection);
      expect((await (await forker.ctx.get(`/api/collections/${forkColId}/fork-status`)).json()).isFork).toBe(true);
      return { owner, forker, sharedWs, colId, forkerWs, forkColId };
    }

    /** The fork kept everything and is a regular collection now, with a detach audit entry for the given reason. */
    async function expectDetached(s: Awaited<ReturnType<typeof forkedSetup>>, reason: string) {
      const { forker, forkerWs, forkColId } = s;
      const status = await forker.ctx.get(`/api/collections/${forkColId}/fork-status`);
      expect(status.status()).toBe(200);
      expect(await status.json()).toMatchObject({ isFork: false, sourceCollectionId: null, lastSyncError: null });

      const cols = await (await forker.ctx.get(`/api/workspaces/${forkerWs}/collections`)).json();
      expect(cols.map(idOf)).toContain(forkColId);
      const folders = await (await forker.ctx.get(`/api/collections/${forkColId}/folders`)).json();
      expect(folders.map((f: any) => f.name)).toEqual(['Kept Folder']);
      const reqs = await (await forker.ctx.get(`/api/collections/${forkColId}/requests`)).json();
      expect(reqs.map((r: any) => r.name)).toEqual(['Kept Request']);
      const snaps = await (await forker.ctx.get(`/api/workspaces/${forkerWs}/snapshots`)).json();
      expect(snaps.filter((x: any) => x.requestId === idOf(reqs[0])).map((x: any) => x.name)).toEqual(['Kept Snapshot']);
      const envs = await (await forker.ctx.get(`/api/workspaces/${forkerWs}/environments`)).json();
      expect(envs.map((e: any) => e.name)).toContain('Kept Env (Fork)');

      await expect.poll(async () => {
        const acts = await (await forker.ctx.get(`/api/workspaces/${forkerWs}/activity`)).json();
        return acts.filter((a: any) => a.action === 'collection.fork_detach' && a.details?.collectionId === forkColId).map((a: any) => a.details.reason);
      }).toEqual([reason]);
    }

    test('the source workspace is deleted', async () => {
      const s = await forkedSetup('fdws');
      expect((await s.owner.ctx.delete(`/api/workspaces/${s.sharedWs}`)).ok()).toBeTruthy();
      await expectDetached(s, 'source-deleted');
    });

    test('the source collection is deleted', async () => {
      const s = await forkedSetup('fdcol');
      expect((await s.owner.ctx.delete(`/api/collections/${s.colId}`)).ok()).toBeTruthy();
      await expectDetached(s, 'source-deleted');
    });

    test('the fork owner is removed from the source workspace', async () => {
      const s = await forkedSetup('fdrm');
      expect((await s.owner.ctx.delete(`/api/workspaces/${s.sharedWs}/members/${s.forker.id}`)).ok()).toBeTruthy();
      await expectDetached(s, 'access-lost');
    });

    test('the fork owner leaves the source workspace', async () => {
      const s = await forkedSetup('fdleave');
      expect((await s.forker.ctx.delete(`/api/workspaces/${s.sharedWs}/members/${s.forker.id}`)).ok()).toBeTruthy();
      await expectDetached(s, 'access-lost');
    });

    test('a public source workspace the fork owner is not a member of is made private', async () => {
      const s = await forkedSetup('fdpriv', { isPublic: true });
      expect((await s.owner.ctx.put(`/api/workspaces/${s.sharedWs}`, { data: { isPublic: false } })).ok()).toBeTruthy();
      await expectDetached(s, 'access-lost');
    });

    test('a role change that keeps read access keeps the fork linked; a manual detach is audited', async () => {
      const s = await forkedSetup('fdrole');
      expect((await s.owner.ctx.put(`/api/workspaces/${s.sharedWs}/members/${s.forker.id}`, { data: { role: 'viewer' } })).ok()).toBeTruthy();
      expect((await (await s.forker.ctx.get(`/api/collections/${s.forkColId}/fork-status`)).json()).isFork).toBe(true);
      expect((await s.forker.ctx.delete(`/api/collections/${s.forkColId}/fork`)).ok()).toBeTruthy();
      await expectDetached(s, 'manual');
      // Idempotent: a second detach finds nothing to detach and adds no audit entry.
      expect((await s.forker.ctx.delete(`/api/collections/${s.forkColId}/fork`)).status()).toBe(404);
    });
  });
}

// ── SEC06 (moved from sec-sec06.spec.ts) ──
{
  // SEC06: forking a collection with copyEnvironmentId copied the source
  // environment's variables raw, so a viewer of the source workspace received
  // the secret values in the fork they own.
  test.describe('SEC06: fork with an environment masks secrets for viewers', () => {
    const idOf = (o: any) => (o.id ?? o._id) as string;

    const VARIABLES = [
      { key: 'API_TOKEN', initialValue: 'SEC06SECRET', currentValue: 'SEC06SECRET', isSecret: true, enabled: true },
      { key: 'BASE_URL', initialValue: 'https://plain.test', currentValue: 'https://plain.test', isSecret: false, enabled: true },
    ];

    /** Owner of a team workspace with one collection, one environment, and a viewer and personal workspace of their own. */
    async function setup(prefix: string) {
      const owner = await makeUser(`${prefix}o`);
      const viewer = await makeUser(`${prefix}v`);
      const wsId = idOf(await (await owner.ctx.post('/api/workspaces', { data: { name: `SEC06 ${prefix} ${Date.now()}` } })).json());
      const addViewer = await owner.ctx.post(`/api/workspaces/${wsId}/members`, { data: { email: viewer.email, role: 'viewer' } });
      expect(addViewer.status(), await addViewer.text()).toBe(201);

      const colRes = await owner.ctx.post(`/api/workspaces/${wsId}/collections`, { data: { name: 'SEC06 source' } });
      expect(colRes.ok(), await colRes.text()).toBeTruthy();
      const colId = idOf(await colRes.json());

      const envRes = await owner.ctx.post(`/api/workspaces/${wsId}/environments`, { data: { name: 'SEC06 env', variables: VARIABLES } });
      expect(envRes.ok(), await envRes.text()).toBeTruthy();
      const envId = idOf(await envRes.json());

      const wsList = await (await viewer.ctx.get('/api/workspaces')).json();
      const viewerPersonalId = idOf(wsList.find((w: any) => w.isPersonal));
      return { owner, viewer, wsId, colId, envId, viewerPersonalId };
    }

    /** Reads the environment copy created by the fork, from the target workspace. */
    async function forkedEnvVariables(ctx: APIRequestContext, wsId: string) {
      const envs = await (await ctx.get(`/api/workspaces/${wsId}/environments`)).json();
      const copy = envs.find((e: any) => e.name === 'SEC06 env (Fork)');
      expect(copy, 'environment copy exists in the fork target').toBeTruthy();
      return copy.variables as Array<Record<string, any>>;
    }

    test('a viewer who forks with an environment gets empty secret values, not the stored secret', async () => {
      const { viewer, colId, envId, viewerPersonalId } = await setup('sec06a');
      const res = await viewer.ctx.post(`/api/collections/${colId}/fork`, {
        data: { targetWorkspaceId: viewerPersonalId, name: 'SEC06 viewer fork', copyEnvironmentId: envId },
      });
      expect(res.status(), await res.text()).toBe(201);

      const vars = await forkedEnvVariables(viewer.ctx, viewerPersonalId);
      const secret = vars.find((v) => v.key === 'API_TOKEN');
      expect(secret, 'secret variable is still listed').toBeTruthy();
      for (const f of ['initialValue', 'currentValue']) expect(secret![f], f).toBe('');
      expect(JSON.stringify(vars)).not.toContain('SEC06SECRET');
    });

    test('a viewer who forks with an environment still gets the non-secret values', async () => {
      const { viewer, colId, envId, viewerPersonalId } = await setup('sec06b');
      const res = await viewer.ctx.post(`/api/collections/${colId}/fork`, {
        data: { targetWorkspaceId: viewerPersonalId, name: 'SEC06 viewer plain', copyEnvironmentId: envId },
      });
      expect(res.status(), await res.text()).toBe(201);

      const vars = await forkedEnvVariables(viewer.ctx, viewerPersonalId);
      const plain = vars.find((v) => v.key === 'BASE_URL');
      expect(plain?.initialValue).toBe('https://plain.test');
      expect(plain?.currentValue).toBe('https://plain.test');
    });

    test('the owner of the source workspace keeps the secret values in the fork', async () => {
      const { owner, colId, envId } = await setup('sec06c');
      const personal = idOf((await (await owner.ctx.get('/api/workspaces')).json()).find((w: any) => w.isPersonal));
      const res = await owner.ctx.post(`/api/collections/${colId}/fork`, {
        data: { targetWorkspaceId: personal, name: 'SEC06 owner fork', copyEnvironmentId: envId },
      });
      expect(res.status(), await res.text()).toBe(201);

      const vars = await forkedEnvVariables(owner.ctx, personal);
      const secret = vars.find((v) => v.key === 'API_TOKEN');
      expect(secret?.initialValue).toBe('SEC06SECRET');
      expect(secret?.currentValue).toBe('SEC06SECRET');
    });
  });
}
