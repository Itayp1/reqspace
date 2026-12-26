import { test, expect, type APIRequestContext, type Page, API_URL, request as pwRequest, registerApi } from '../fixtures';
import { apiAsAdmin, registerUser, createCollectionUi, openNodeMenu, startNewRequest, expandNode, acceptInvites } from '../helpers';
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

  test('[DOCS-HTML] the documentation export is for workspace members only and leaves secrets out', async () => {
    const u = await newUser('docsx');
    const { colId } = await mkCollection(u.ctx, u.wsId, 'DocsX', [{
      name: 'S', url: 'http://x.test/a?access_token=QSECRET', auth: { type: 'bearer', bearer: { token: 'BEARERSECRET' } },
      body: { mode: 'raw', rawLanguage: 'json', raw: '{"sku":"PEN-1","card":{"number":"4111 1111 1111 1111","cvv":"CVV987"},"ref":"4111111111111112"}' },
    }]);
    const res = await u.ctx.get(`/api/share/collection/${colId}/docs-export`);
    expect(res.status()).toBe(200);
    const text = await res.text();
    // Card numbers (Luhn-valid digits) and card codes are secrets too; other long numbers stay.
    for (const s of ['QSECRET', 'BEARERSECRET', '4111 1111 1111 1111', 'CVV987']) expect(text, s).not.toContain(s);
    expect(text).toContain('PEN-1');
    expect(text).toContain('4111111111111112');
    const doc = await res.json();
    expect(doc.requests[0].name).toBe('S');
    // A removed value becomes a {{name}} the reader fills in (a share link keeps it empty).
    expect(doc.requests[0].url).toBe('http://x.test/a?access_token={{access_token}}');
    expect(doc.requests[0].body.raw).toContain('"number": "{{number}}"');
    expect(doc.variables.map((v: any) => v.key)).toEqual(expect.arrayContaining(['access_token', 'number', 'cvv']));
    expect(doc.variables.find((v: any) => v.key === 'access_token').secret).toBe(true);
    const stranger = await newUser('docsy');
    expect((await stranger.ctx.get(`/api/share/collection/${colId}/docs-export`)).status()).toBe(404);
    expect((await (await newCtx()).get(`/api/share/collection/${colId}/docs-export`)).status()).toBe(401);
    // A folder id from elsewhere is not found; a real one limits the export to that folder.
    expect((await u.ctx.get(`/api/share/collection/${colId}/docs-export?folderId=nope`)).status()).toBe(404);
    const fol = await (await u.ctx.post(`/api/collections/${colId}/folders`, { data: { name: 'F' } })).json();
    await u.ctx.post(`/api/collections/${colId}/requests`, { data: { name: 'InF', method: 'GET', url: 'http://x.test/f', folderId: idOf(fol) } });
    const onlyF = await (await u.ctx.get(`/api/share/collection/${colId}/docs-export?folderId=${idOf(fol)}`)).json();
    expect(onlyF.requests.map((r: any) => r.name)).toEqual(['InF']);
    expect(onlyF.requests[0].folder).toBeNull();
  });

  test('[EXPLORE-R3-DESC] the public view and the docs export carry folder descriptions (none when empty)', async () => {
    const u = await newUser('desc');
    const { colId } = await mkCollection(u.ctx, u.wsId, 'Described');
    const fol = await (await u.ctx.post(`/api/collections/${colId}/folders`, { data: { name: 'Orders', description: 'Everything about orders.\nRead first.' } })).json();
    const sub = await (await u.ctx.post(`/api/collections/${colId}/folders`, { data: { name: 'Plain', parentFolderId: idOf(fol) } })).json();
    await u.ctx.post(`/api/collections/${colId}/requests`, { data: { name: 'Get order', method: 'GET', url: 'http://x.test/o', folderId: idOf(sub), description: 'Returns one order.' } });
    const view = await (await (await newCtx()).get(`/api/share/${await share(u.ctx, colId)}`)).json();
    expect(view.folders.find((f: any) => f.name === 'Orders').description).toBe('Everything about orders.\nRead first.');
    expect(view.folders.find((f: any) => f.name === 'Plain')).not.toHaveProperty('description');
    expect(view.requests[0].description).toBe('Returns one order.');
    const doc = await (await u.ctx.get(`/api/share/collection/${colId}/docs-export`)).json();
    expect(doc.folders.find((f: any) => f.name === 'Orders').description).toBe('Everything about orders.\nRead first.');
    // A folder's own export: its description is the top level's.
    const onlyF = await (await u.ctx.get(`/api/share/collection/${colId}/docs-export?folderId=${idOf(fol)}`)).json();
    expect(onlyF.collection.description).toBe('Everything about orders.\nRead first.');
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
    await acceptInvites(editor.ctx);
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
        params: [{ key: 'phone', value: '{{phone}}', enabled: true, description: 'Customer phone, E.164' }, { key: 'api_key', value: 'LITERALKEY', enabled: true }],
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
    // A param's description is documentation for the reader: it is shared.
    expect(login.params.find((p: any) => p.key === 'phone').description).toBe('Customer phone, E.164');
    expect(login.params.find((p: any) => p.key === 'api_key').value).toBe('');
    expect(JSON.parse(login.body.raw)).toEqual({ phone: '{{phone}}', password: '{{password}}', secret: '', note: 'hi' });
    expect(body.requests.find((r: any) => r.name === 'Basic').auth).toEqual({ type: 'basic' });
    const text = JSON.stringify(body);
    for (const leaked of ['LITERALKEY', 'LITERALHEADER', 'LITERALBODY', 'LITERALPW', 'SCRIPTSECRET']) expect(text, leaked).not.toContain(leaked);

    // A link with no variables still answers, with empty lists.
    const plain = await (await anon.get(`/api/share/${await share(u.ctx, colId)}`)).json();
    expect(plain.variables).toEqual([]);
  });

  // EXPLORE-R2-SHARE-AUTH: a request that inherits the collection's Bearer showed "No Auth" on the page and never asked for the token.
  test('[SHARE-public] a request that inherits auth shows its folder\'s or collection\'s auth (placeholders only), and a fork keeps it', async () => {
    const u = await newUser('shpinh');
    const { colId } = await mkCollection(u.ctx, u.wsId, 'Inh', []);
    expect((await u.ctx.put(`/api/collections/${colId}`, { data: { auth: { type: 'bearer', bearer: { token: '{{token}}' } } } })).ok()).toBeTruthy();
    const folder = idOf(await (await u.ctx.post(`/api/collections/${colId}/folders`, { data: { name: 'Admin' } })).json());
    expect((await u.ctx.put(`/api/folders/${folder}`, { data: { auth: { type: 'basic', basic: { username: '{{user}}', password: 'LITERALPW' } } } })).ok()).toBeTruthy();
    for (const r of [{ name: 'Top', url: 'https://o.test/a' }, { name: 'Inner', url: 'https://o.test/b', folderId: folder }, { name: 'Own', url: 'https://o.test/c', auth: { type: 'none' } }]) {
      expect((await u.ctx.post(`/api/collections/${colId}/requests`, { data: { method: 'GET', ...r } })).ok()).toBeTruthy();
    }
    const shortId = await share(u.ctx, colId);
    const view = await (await (await newCtx()).get(`/api/share/${shortId}`)).json();
    const byName = (n: string) => view.requests.find((r: any) => r.name === n);
    expect(byName('Top')).toMatchObject({ auth: { type: 'bearer', bearer: { token: '{{token}}' } }, authFrom: 'collection' });
    expect(byName('Inner')).toMatchObject({ auth: { type: 'basic', basic: { username: '{{user}}' } }, authFrom: 'folder' });
    expect(byName('Own').auth).toEqual({ type: 'none' });
    expect(byName('Own').authFrom).toBeUndefined();
    expect(view.usedVariables).toEqual(expect.arrayContaining(['token', 'user']));
    expect(JSON.stringify(view)).not.toContain('LITERALPW');

    const v = await newUser('shpinh2');
    const fork = await v.ctx.post(`/api/share/${shortId}/fork`, { data: { workspaceId: v.wsId } });
    expect(fork.ok(), await fork.text()).toBeTruthy();
    const { collectionId } = await fork.json();
    const tree = await (await v.ctx.get(`/api/workspaces/${v.wsId}/tree?full=1`)).json();
    const reqs = tree.requests.filter((r: any) => String(r.collectionId) === String(collectionId));
    expect(reqs.find((r: any) => r.name === 'Top').auth).toEqual({ type: 'bearer', bearer: { token: '{{token}}' } });
  });

  test('[SHARE-public] expired, unknown and creator-lost-access links all answer the same 404', async () => {
    const owner = await newUser('shp2o');
    const editor = await newUser('shp2e');
    const wsId = await makeWorkspace(owner.ctx);
    expect((await owner.ctx.post(`/api/workspaces/${wsId}/members`, { data: { email: editor.email, role: 'editor' } })).status()).toBe(201);
    await acceptInvites(editor.ctx);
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

  test('[SHARE-version] the page polls a version: it changes with what the page shows (not with a hidden secret), answers 404 once revoked and 403 without the code, and does not count as a visit', async () => {
    const u = await newUser('shver');
    const { colId, reqs } = await mkCollection(u.ctx, u.wsId, 'Shared', [{ name: 'S', url: 'http://x.test/a', headers: [{ key: 'Authorization', value: 'Bearer ONE', enabled: true }] }]);
    const id = await share(u.ctx, colId);
    const anon = await newCtx();
    const version = async () => {
      const res = await anon.get(`/api/share/${id}/version`);
      expect(res.status()).toBe(200);
      expect(res.headers()['cache-control']).toBe('no-store');
      return (await res.json()) as { v: string; pollAfterMs: number };
    };
    const first = await version();
    expect(first.pollAfterMs).toBe(30000);
    expect((await (await anon.get(`/api/share/${id}`)).json()).version).toBe(first.v);
    const visits = async () => (await (await u.ctx.get(`/api/share/collection/${colId}/links`)).json()).find((l: any) => l.shortId === id).accessCount;
    const counted = await visits();
    for (let i = 0; i < 3; i++) expect((await version()).v).toBe(first.v);
    expect(await visits()).toBe(counted);

    // The Authorization header never reaches the page, so changing it changes nothing there.
    expect((await u.ctx.put(`/api/requests/${idOf(reqs[0])}`, { data: { headers: [{ key: 'Authorization', value: 'Bearer TWO', enabled: true }] } })).ok()).toBeTruthy();
    expect((await version()).v).toBe(first.v);
    expect((await u.ctx.put(`/api/requests/${idOf(reqs[0])}`, { data: { name: 'S renamed' } })).ok()).toBeTruthy();
    const renamed = await version();
    expect(renamed.v).not.toBe(first.v);
    expect((await (await anon.get(`/api/share/${id}`)).json()).version).toBe(renamed.v);

    const coded = await (await u.ctx.post(`/api/share/collection/${colId}`, { data: { expiresInDays: 7 } })).json();
    expect((await anon.get(`/api/share/${coded.shortId}/version`)).status()).toBe(403);
    const { token } = await (await anon.post(`/api/share/${coded.shortId}/unlock`, { data: { code: coded.accessCode } })).json();
    expect((await anon.get(`/api/share/${coded.shortId}/version`, { headers: { 'x-share-token': token } })).status()).toBe(200);

    expect((await u.ctx.delete(`/api/share/${id}`)).ok()).toBeTruthy();
    expect((await anon.get(`/api/share/${id}/version`)).status()).toBe(404);
  });

  test('[SHARE-code][R4-LINK-LOCK] the access code gates the link, 3 wrong codes make that network wait, the creator re-codes it', async () => {
    const u = await newUser('shcode');
    const { colId } = await mkCollection(u.ctx, u.wsId, 'Shared', [{ name: 'S', url: 'http://x.test' }]);
    const anon = await newCtx();
    const created = await (await u.ctx.post(`/api/share/collection/${colId}`, { data: { expiresInDays: 7 } })).json();
    expect(created.accessCode).toMatch(/^\d{6}$/);
    expect(created.url).not.toContain(created.accessCode);
    const id = created.shortId;
    const unlock = (code: string, client = 'visitor-browser-a') => anon.post(`/api/share/${id}/unlock`, { data: { code }, headers: { 'x-share-client': client } });

    // The gate shows the real attempt numbers and never the collection.
    const gate = await (await anon.get(`/api/share/${id}`)).json();
    expect(gate).toMatchObject({ requiresCode: true, locked: false, attemptsLeft: 3, attemptsUsed: 0, maxAttempts: 3, collectionName: 'Shared' });
    expect(gate.requests).toBeUndefined();
    const wrong = created.accessCode === '000000' ? '111111' : '000000';
    const w1 = await unlock(wrong);
    expect(w1.status()).toBe(401);
    expect(await w1.json()).toMatchObject({ attemptsUsed: 1, maxAttempts: 3, attemptsLeft: 2, locked: false });
    // A reload (new request) sees the server's count, not a client one.
    expect(await (await anon.get(`/api/share/${id}`, { headers: { 'x-share-client': 'visitor-browser-a' } })).json()).toMatchObject({ attemptsUsed: 1, maxAttempts: 3 });
    expect((await unlock(wrong)).status()).toBe(401);
    const w3 = await unlock(wrong);
    expect(w3.status()).toBe(429);
    expect(await w3.json()).toMatchObject({ locked: false, blocked: true });
    // That visitor waits, the right code included; another visitor is not affected and the link never locks.
    expect((await unlock(created.accessCode)).status()).toBe(429);
    // R5-SHARE-CODE-BYPASS: another browser id from the same network waits too; the link itself is never locked.
    expect((await unlock(wrong, 'visitor-browser-b')).status()).toBe(429);
    expect(await (await anon.get(`/api/share/${id}`, { headers: { 'x-share-client': 'visitor-browser-b' } })).json()).toMatchObject({ requiresCode: true, locked: false, blocked: true });

    // The owner's list shows the wrong codes tried, never the code; the reset lifts the wait.
    const row = (await (await u.ctx.get(`/api/share/collection/${colId}/links`)).json()).find((l: any) => l.shortId === id);
    expect(row).toMatchObject({ hasCode: true, locked: false, failedAttempts: 3 });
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
    for (const a of ['share.create', 'share.code-blocked', 'share.unlock', 'share.code_reset']) expect(actions, a).toContain(a);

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
    await acceptInvites(editor.ctx);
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

  // SHARE-COPY (public-link-clarity §3, option A for a fork): the page and the fork say it is a snapshot of the link.
  test('[M1.14] [SHARE-COPY] a fork says it does not get the sharer\'s later updates, and its bar opens the link', async ({ page }) => {
    const sharer = await newUser('m114s');
    const { colId } = await mkCollection(sharer.ctx, sharer.wsId, 'Snapshot Src', [{ name: 'Snap Req', url: 'http://x.test' }]);
    const id = await share(sharer.ctx, colId);
    const u = await newUser('m114f');
    await loginUi(page, u);
    await page.goto(`/share/${id}`);
    await expect(page.getByTestId('share-copy-help')).toContainText('A one-time copy: it won’t change when');
    await expect(page.getByTestId('share-copy-help')).toContainText('This link always shows the latest version.');
    await expect(page.getByTestId('share-page-fork')).toHaveText(/Save a snapshot to my workspace/);
    await page.getByTestId('share-page-fork').click();
    await expect(page.getByText('It won’t get later updates from this link.')).toBeVisible();
    await expandNode(page, 'Snapshot Src');
    await page.getByTestId('node-Snap Req').click();
    const bar = page.getByTestId('copy-info');
    await expect(bar).toContainText(/^Snapshot of .+ link, saved on .+\. It doesn’t get their later updates\./);
    await expect(page.getByTestId('copy-follow-icon')).toHaveCount(0);
    await page.getByTestId('copy-open-link').click();
    await expect(page).toHaveURL(new RegExp(`/share/${id}$`));
    await expect(page.getByTestId('shared-collection-name')).toHaveText('Snapshot Src');
  });

  // EXPLORE-FORK: "Save a snapshot to my workspace" (was "Fork to my workspace") from a link made a flat copy with no folders, params, body or auth.
  test('[SHARE-fork] a fork from a link keeps folders, params, body and placeholder auth, and still leaves secrets out', async () => {
    const owner = await newUser('shfk1');
    const { colId } = await mkCollection(owner.ctx, owner.wsId, 'ForkSrc');
    const outer = await (await owner.ctx.post(`/api/collections/${colId}/folders`, { data: { name: 'Orders' } })).json();
    const inner = await (await owner.ctx.post(`/api/collections/${colId}/folders`, { data: { name: 'Refunds', parentFolderId: idOf(outer) } })).json();
    const mk = (data: Record<string, any>) => owner.ctx.post(`/api/collections/${colId}/requests`, { data: { method: 'GET', ...data } });
    await mk({
      name: 'Refund', method: 'POST', url: 'https://o.test/refunds?dry=1&api_key=LITERALKEY', folderId: idOf(inner),
      params: [{ key: 'dry', value: '1', enabled: true, description: 'Validate only' }, { key: 'api_key', value: 'LITERALKEY', enabled: true }],
      body: { mode: 'raw', rawLanguage: 'json', raw: '{"amount":5,"secret":"LITERALBODY"}' },
      auth: { type: 'bearer', bearer: { token: '{{token}}' } },
    });
    await mk({ name: 'Root', url: 'https://o.test/root', auth: { type: 'basic', basic: { username: 'u', password: 'LITERALPW' } } });
    const id = await share(owner.ctx, colId);

    const visitor = await newUser('shfk2');
    const forked = await visitor.ctx.post(`/api/share/${id}/fork`, { data: { workspaceId: visitor.wsId } });
    expect(forked.ok(), await forked.text()).toBeTruthy();
    const { collectionId } = await forked.json();
    const tree = await (await visitor.ctx.get(`/api/workspaces/${visitor.wsId}/tree?full=1`)).json();
    const folders = tree.folders.filter((f: any) => String(f.collectionId) === String(collectionId));
    const reqs = tree.requests.filter((r: any) => String(r.collectionId) === String(collectionId));
    const fOuter = folders.find((f: any) => f.name === 'Orders');
    const fInner = folders.find((f: any) => f.name === 'Refunds');
    expect(fOuter && fInner, 'folders copied').toBeTruthy();
    expect(String(fInner.parentFolderId)).toBe(String(idOf(fOuter)));
    const refund = reqs.find((r: any) => r.name === 'Refund');
    expect(String(refund.folderId)).toBe(String(idOf(fInner)));
    expect(refund.params.find((p: any) => p.key === 'dry')).toMatchObject({ value: '1', description: 'Validate only' });
    expect(refund.params.find((p: any) => p.key === 'api_key').value).toBe('');
    expect(JSON.parse(refund.body.raw)).toEqual({ amount: 5, secret: '' });
    expect(refund.auth).toEqual({ type: 'bearer', bearer: { token: '{{token}}' } });
    expect(reqs.find((r: any) => r.name === 'Root').folderId ?? null).toBeNull();
    const text = JSON.stringify(reqs);
    for (const leaked of ['LITERALKEY', 'LITERALBODY', 'LITERALPW']) expect(text, leaked).not.toContain(leaked);
  });

  // EXPLORE-R3-FORKVALUES: a snapshot of a link with no servers lost the values the link shares (baseUrl), so Send asked for them.
  test('a snapshot of a link with no servers keeps the shared values in one environment, never a secret', async () => {
    const owner = await newUser('shfv1');
    const { colId } = await mkCollection(owner.ctx, owner.wsId, 'Values Src');
    await owner.ctx.post(`/api/collections/${colId}/requests`, { data: { name: 'List', method: 'GET', url: '{{baseUrl}}/pets' } });
    const made = await owner.ctx.post(`/api/share/collection/${colId}`, { data: { expiresInDays: 7, accessCode: { enabled: false }, label: 'Pets docs',
      variables: { mode: 'custom', items: [{ key: 'baseUrl', value: 'https://pets.example.test' }, { key: 'token', value: 'SECRETVALUE', secret: true }] } } });
    expect(made.ok(), await made.text()).toBeTruthy();
    const b = await made.json();
    const id = (b.shortId ?? b.url?.split('/').pop()) as string;
    const visitor = await newUser('shfv2');
    const forked = await visitor.ctx.post(`/api/share/${id}/fork`, { data: { workspaceId: visitor.wsId } });
    expect(forked.ok(), await forked.text()).toBeTruthy();
    expect((await forked.json()).environments.map((e: any) => e.name)).toEqual(['Pets docs']);
    const envs = await (await visitor.ctx.get(`/api/workspaces/${visitor.wsId}/environments`)).json();
    const env = envs.find((e: any) => e.name === 'Pets docs');
    expect(env.variables.map((v: any) => [v.key, v.initialValue])).toEqual([['baseUrl', 'https://pets.example.test']]);
    expect(JSON.stringify(envs)).not.toContain('SECRETVALUE');
  });

  // SHARE-SERVERS (public-link-clarity §4): Test and Production on one link.
  test('[SHARE-SERVERS] a link stores 1-3 checked servers (an environment\'s baseUrl read at creation, never a secret), the view lists them, and a fork makes one environment per server', async () => {
    const u = await newUser('shsrv');
    const { colId } = await mkCollection(u.ctx, u.wsId, 'Orders API', [{ name: 'Get order', url: '{{baseUrl}}/orders/7' }]);
    const mkEnv = async (name: string, variables: any[]) => idOf(await (await u.ctx.post(`/api/workspaces/${u.wsId}/environments`, { data: { name, variables } })).json());
    const prodEnv = await mkEnv('Production', [{ key: 'baseUrl', initialValue: 'https://api.acme.test/', enabled: true, type: 'default' }]);
    const secretEnv = await mkEnv('Vault', [{ key: 'baseUrl', initialValue: 'https://hidden.acme.test', enabled: true, type: 'secret' }]);
    const create = (servers: any, extra: Record<string, any> = {}) => u.ctx.post(`/api/share/collection/${colId}`, { data: { expiresInDays: 7, accessCode: { enabled: false }, servers, ...extra } });
    const test1 = { name: 'Test', address: 'https://test.api.acme.test' };

    // Refused: 4 servers, two defaults, the same name twice, no address, a non-web address, a secret baseUrl, another workspace's environment.
    expect((await create({ items: [1, 2, 3, 4].map(i => ({ name: 'S' + i, address: 'https://s.test' })) })).status()).toBe(400);
    expect((await create({ items: [{ ...test1, default: true }, { name: 'B', address: 'https://b.test', default: true }] })).status()).toBe(400);
    expect((await create({ items: [test1, { ...test1, name: 'test' }] })).status()).toBe(400);
    expect((await create({ items: [{ name: 'Nowhere' }] })).status()).toBe(400);
    expect((await create({ items: [{ name: 'Bad', address: 'ftp://x.test' }] })).status()).toBe(400);
    expect((await create({ items: [{ name: 'Long'.repeat(11), address: 'https://x.test' }] })).status()).toBe(400);
    const secretRes = await create({ items: [test1, { name: 'Vault', environmentId: secretEnv }] });
    expect(secretRes.status()).toBe(400);
    expect(await secretRes.text()).not.toContain('hidden.acme.test');
    const other = await newUser('shsrv2');
    const foreignEnv = idOf(await (await other.ctx.post(`/api/workspaces/${other.wsId}/environments`, { data: { name: 'X', variables: [{ key: 'baseUrl', initialValue: 'https://x.test', enabled: true }] } })).json());
    expect((await create({ items: [test1, { name: 'X', environmentId: foreignEnv }] })).status()).toBe(404);

    const res = await create({ items: [{ ...test1, address: 'https://user:pw@test.api.acme.test/' }, { name: 'Production', environmentId: prodEnv, live: true }] }, { variables: { mode: 'custom', items: [{ key: 'tenant', value: 'acme' }, { key: 'token', value: 'S3CRET', secret: true }], allowSecretKeys: ['token'] } });
    expect(res.ok(), await res.text()).toBeTruthy();
    const link = await res.json();
    const anon = await newCtx();
    const view = await (await anon.get(`/api/share/${link.shortId}`)).json();
    expect(view.hostVariable).toBe('baseUrl');
    // The first server is the default when none is picked; no user:pass@, no trailing slash; the environment's value as it was.
    expect(view.servers).toEqual([
      { name: 'Test', address: 'https://test.api.acme.test', live: false, default: true },
      { name: 'Production', address: 'https://api.acme.test', live: true, default: false },
    ]);
    // Read at creation: a later edit of the environment does not change the link.
    expect((await u.ctx.put(`/api/environments/${prodEnv}`, { data: { variables: [{ key: 'baseUrl', initialValue: 'https://moved.acme.test', enabled: true }] } })).ok()).toBeTruthy();
    expect((await (await anon.get(`/api/share/${link.shortId}`)).json()).servers[1].address).toBe('https://api.acme.test');

    // A link without servers has no servers key, so its version is what it was before servers existed.
    const plain = await (await anon.get(`/api/share/${await share(u.ctx, colId)}`)).json();
    expect('servers' in plain || 'hostVariable' in plain).toBe(false);

    // Fork: one environment per server, holding baseUrl and the link's other values; the secret stays out.
    const visitor = await newUser('shsrv3');
    const forked = await visitor.ctx.post(`/api/share/${link.shortId}/fork`, { data: { workspaceId: visitor.wsId } });
    expect(forked.ok(), await forked.text()).toBeTruthy();
    expect((await forked.json()).environments.map((e: any) => e.name)).toEqual(['Test', 'Production']);
    const envs = await (await visitor.ctx.get(`/api/workspaces/${visitor.wsId}/environments`)).json();
    const prod = envs.find((e: any) => e.name === 'Production');
    expect(prod.variables.map((v: any) => [v.key, v.initialValue])).toEqual([['baseUrl', 'https://api.acme.test'], ['tenant', 'acme']]);
    expect(JSON.stringify(envs)).not.toContain('S3CRET');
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
    await acceptInvites(viewer.ctx);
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
      await acceptInvites(forker.ctx);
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
        await acceptInvites(forker.ctx);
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
      await acceptInvites(viewer.ctx);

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

test.describe("share-links", () => {
test.describe('Share Links', () => {
  test('should generate a link, strip sensitive data for anonymous view, and handle revocation', async ({ page, context, request }) => {
    const ts = Date.now();
    await registerUser(page, 'share', 'Test User');

    // Create a new collection
    await page.getByTestId('new-collection-empty-btn').click();
    await page.getByTestId('prompt-input').fill('Test Collection Share ' + ts);
    await page.getByTestId('prompt-input').press('Enter');
    
    // Create a request with sensitive data
    const colNode = page.locator('[data-testid="node-container"]', { has: page.getByTestId('node-Test Collection Share ' + ts) });
    await expect(colNode).toBeVisible();
    await colNode.hover();
    await startNewRequest(page, colNode);
    await page.getByTestId('prompt-input').fill('Share Request');
    await page.getByTestId('prompt-input').press('Enter');

    // Creating the request expands the collection. Do not click the collection
    // row — that toggles it shut before the new request is in the tree.
    await expect(page.getByTestId('prompt-input')).toBeHidden();
    const requestNode = page.getByTestId('node-Share Request');
    await expect(requestNode).toBeVisible();
    await requestNode.click();

    await page.getByTestId('request-url-input').fill('https://example.com');

    // Add Auth (Bearer token)
    await page.getByTestId('req-tab-authorization').click();
    await page.getByTestId('auth-type-select').selectOption('bearer');
    await page.getByTestId('auth-bearer-token').fill('super-secret-token-123');
    
    // Add Test Script
    await page.getByTestId('req-tab-tests').click();
    await page.getByTestId('monaco-editor-container').locator('.monaco-editor').first().click();
    await page.keyboard.press('ControlOrMeta+A');
    await page.evaluate((text) => navigator.clipboard.writeText(text), 'pm.test("leak", function() { pm.expect(1).to.eql(1); });');
    await page.keyboard.press('ControlOrMeta+V');
    
    await expect(page.locator('.view-lines')).toContainText('leak');

    await page.getByTestId('request-save-btn').click();

    // Open context menu for the collection
    await colNode.hover();
    await colNode.getByTestId('action-menu-btn').click();
    await page.getByTestId('action-menu-share').click();
    await page.getByTestId('share-tab-link').click(); // Share opens on People (collection access)

    // Verify modal is open
    const modal = page.getByTestId('share-link-modal');
    await expect(modal).toBeVisible();

    // "Anyone with the link" skips the access code, so the plain API read below needs no code.
    await page.getByTestId('share-link-require-code').uncheck();
    const generateBtn = page.getByTestId('share-link-generate-btn');
    await generateBtn.click();

    // Verify result is generated
    const resultInput = page.getByTestId('share-link-result');
    await expect(resultInput).toBeVisible();
    const linkVal = await resultInput.inputValue();
    expect(linkVal.length).toBeGreaterThan(0);
    
    const urlObj = new URL(linkVal);
    const shortId = urlObj.pathname.split('/').pop();
    
    const anonymousContext = await context.browser()!.newContext();
    const anonymousRequest = anonymousContext.request;
    
    const shareResponse = await anonymousRequest.get(`/api/share/${shortId}`);
    expect(shareResponse.status()).toBe(200);
    const shareData = await shareResponse.json();
    
    // Verify collection data is returned
    expect(shareData.collection.name).toBe('Test Collection Share ' + ts);
    
    // Verify sensitive data is stripped
    const reqData = shareData.requests[0];
    expect(reqData.name).toBe('Share Request');
    expect(reqData.auth?.type).toBe('bearer'); // Type is kept
    expect(reqData.auth?.bearer?.length).toBeFalsy(); // Token should be stripped
    expect(reqData.auth?.token).toBeUndefined();
    expect(reqData.testScript).toBeUndefined(); // Scripts should be stripped
    expect(reqData.preRequestScript).toBeUndefined();

    // Revoke the link. The click fires DELETE /share/:shortId without the
    // test being able to see it finish, so wait on the response — asserting
    // the 404 straight after the click raced the delete and got a 200.
    const revokePromise = page.waitForResponse(
      (res) => res.url().includes(`/share/${shortId}`) && res.request().method() === 'DELETE'
    );
    await page.getByTestId('share-result-active-links').click();
    await page.getByTestId('share-link-existing-revoke').click();
    await page.getByRole('button', { name: 'Revoke link', exact: true }).click();
    expect((await revokePromise).status()).toBe(200);

    // Assert revocation returns 404
    const revokedResponse = await anonymousRequest.get(`/api/share/${shortId}`);
    expect(revokedResponse.status()).toBe(404);
  });
});

/** UX (QA-56): the share dialog says what a link exposes, before generating it. */
test('Share dialog states what is and is not shared', async ({ page }) => {
  await registerUser(page, 'uxshare');
  await createCollectionUi(page, 'ShareCol');
  await openNodeMenu(page, 'ShareCol');
  await page.getByTestId('action-menu-share').click();
  await page.getByTestId('share-tab-link').click(); // Share opens on People (collection access)
  await page.getByText('What’s shared?').click();
  const note = page.getByTestId('share-link-exposure');
  await expect(note).toContainText('Shared:');
  await expect(note).toContainText('Not shared:');
  await expect(note).toContainText('environment values');
  // SN-1: saved responses go out with the link.
  await expect(page.getByTestId('share-snapshots-notice')).toContainText('Saved responses');
});

test.describe('Share link M1.4', () => {
  // these tests provoke 4xx/handled failures on purpose; the app records them in fperrors
  test.use({ allowFpErrors: [/server-auth|status code 40[013]/] });

  /**
   * M1.4 / finding 159. MANUAL_TEST_PLAN.md records a product DECISION: there is intentionally no
   * server-side proxy (shareProxyRouter) for the share page; requests run in the viewer's browser/extension.
   * So there is no product bug to fix and no SSRF surface to test. The closest meaningful test pins that
   * decision: the share link grants no server-side execution (no anonymous proxy that could reach
   * internal addresses) and the public payload is purely descriptive data.
   * This test passes both before and after (no code change was needed).
   */
  let seq = 0;
  const ip = () => `10.${200 + (seq++ % 50)}.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250) + 1}`;
  const idOf = (o: any) => (o.id ?? o._id) as string;
  async function anon(): Promise<APIRequestContext> {
    return pwRequest.newContext({ baseURL: API_URL, extraHTTPHeaders: { 'X-Forwarded-For': ip() } });
  }

  test('[M1.4] share link exposes no server-side request execution (no proxy, so no SSRF surface)', async ({ baseURL }) => {
    const owner = await anon();
    const email = `m14_${Date.now()}_${Math.floor(Math.random() * 1e5)}@example.com`;
    expect((await registerApi(owner, { name: 'QA', email, password: 'password123' })).status()).toBe(201);
    const wsList = await (await owner.get('/api/workspaces')).json();
    const wsId = idOf(wsList.find((w: any) => w.isPersonal) ?? wsList[0]);
    const col = await (await owner.post(`/api/workspaces/${wsId}/collections`, { data: { name: 'M14 col' } })).json();
    const rq = await owner.post(`/api/collections/${idOf(col)}/requests`, { data: { method: 'GET', name: 'internal', url: 'http://127.0.0.1:1/admin' } });
    expect(rq.ok()).toBeTruthy();
    const link = await (await owner.post(`/api/share/collection/${idOf(col)}`, { data: { expiresInDays: 7, accessCode: { enabled: false } } })).json();

    const viewer = await anon();
    const view = await viewer.get(`/api/share/${link.shortId}`);
    expect(view.status()).toBe(200);
    const body = await view.json();
    // Descriptive data only: nothing that tells the page to execute through the server.
    expect(JSON.stringify(body)).not.toMatch(/proxy|execute/i);

    // No anonymous (or owner) server-side execution endpoint hangs off the share link.
    for (const path of ['proxy', 'execute', 'run', 'send']) {
      for (const ctx of [viewer, owner]) {
        const res = await ctx.post(`/api/share/${link.shortId}/${path}`, {
          data: { method: 'GET', url: 'http://127.0.0.1:1/admin' },
          headers: { origin: new URL(baseURL!).origin },
        });
        expect([401, 403, 404], `${path} -> ${res.status()}`).toContain(res.status());
        expect(res.status()).not.toBeLessThan(400);
      }
    }
  });
});

test('BUG-03: an existing share link is still visible (and revocable) after the dialog is reopened', async ({ page }) => {
  await registerUser(page, 'bugshare');
  await createCollectionUi(page, 'Shared Later');
  await openNodeMenu(page, 'Shared Later');
  await page.getByTestId('action-menu-share').click();
  await page.getByTestId('share-tab-link').click(); // Share opens on People (collection access)
  await page.getByTestId('share-link-generate-btn').click();
  await expect(page.getByTestId('share-link-result')).toBeVisible();
  // The code is on by default and shown once, next to the link.
  await expect(page.getByTestId('share-link-code')).toHaveText(/^\d{6}$/);
  await page.getByTestId('share-link-modal').getByRole('button', { name: 'Done' }).click();

  await openNodeMenu(page, 'Shared Later');
  await page.getByTestId('action-menu-share').click();
  await page.getByTestId('share-tab-link').click(); // Share opens on People (collection access)
  await expect(page.getByTestId('share-link-modal')).toBeVisible();
  // The "Active links" tab lists links created earlier and lets the owner revoke them, after a confirmation.
  await page.getByTestId('share-tab-active').click();
  await expect(page.getByTestId('share-link-existing-row')).toHaveCount(1);
  await page.getByTestId('share-link-existing-revoke').click();
  await page.getByRole('button', { name: 'Revoke link', exact: true }).last().click();
  await expect(page.getByTestId('share-link-existing-row')).toHaveCount(0);
});

test('[SHARE-dialog] creator picks expiry and variables; a secret needs a confirmation; My shared links lists the link without values', async ({ page }) => {
  await registerUser(page, 'sharevars');
  await createCollectionUi(page, 'Vars Shared');
  await openNodeMenu(page, 'Vars Shared');
  await page.getByTestId('action-menu-share').click();
  await page.getByTestId('share-tab-link').click(); // Share opens on People (collection access)

  await page.getByTestId('share-expiry-30').check();
  await expect(page.getByTestId('share-link-modal').getByText(/Ends on/)).toBeVisible();
  await page.getByTestId('share-label').fill('for QA');
  await page.getByTestId('share-vars-custom').check();
  await page.getByTestId('share-var-new').fill('baseUrl');
  await page.getByTestId('share-var-new').press('Enter');
  await page.getByTestId('share-var-new').fill('apiToken');
  await page.getByTestId('share-var-new').press('Enter');
  await page.getByTestId('share-var-value-baseUrl').fill('https://qa.example.test');
  await page.getByTestId('share-var-value-apiToken').fill('TOPSECRET123');
  await expect(page.getByTestId('share-vars-summary')).toHaveText('Shares 2 values · Recipient fills in 0');
  await page.getByTestId('share-var-include-apiToken').uncheck();
  await expect(page.getByTestId('share-vars-summary')).toHaveText('Shares 1 value · Recipient fills in 0');
  // A secret with a value is shared only after a yes.
  await page.getByTestId('share-var-include-apiToken').click();
  await expect(page.getByText('Share a secret value?')).toBeVisible();
  await page.getByRole('button', { name: 'Cancel' }).last().click();
  await expect(page.getByTestId('share-var-include-apiToken')).not.toBeChecked();

  const created = page.waitForResponse(r => /\/api\/share\/collection\/[^/]+$/.test(r.url()) && r.request().method() === 'POST');
  await page.getByTestId('share-link-generate-btn').click();
  const body = (await created).request().postDataJSON();
  expect(body.expiresInDays).toBe(30);
  expect(body.label).toBe('for QA');
  expect(body.variables.allowSecretKeys).toEqual([]);
  await expect(page.getByTestId('share-link-code')).toBeVisible();
  await page.getByTestId('share-link-modal').getByRole('button', { name: 'Done' }).click();

  await page.getByTestId('settings-btn').click();
  await page.getByTestId('settings-tab-shared').click();
  const row = page.getByTestId('my-share-link-row');
  await expect(row).toHaveCount(1);
  await expect(row).toContainText('Vars Shared');
  await expect(page.getByRole('dialog', { name: 'Global Settings' })).not.toContainText('qa.example.test');
  // The link is named by its note, Status says Active, and the opened column is a relative "last opened".
  await expect(row).toContainText('for QA');
  await expect(row).toContainText('Vars Shared');
  await expect(row.getByTestId('share-link-status')).toHaveText('Active');
  await expect(row).toContainText('last opened Never');
  // At 1440 and 1280 the buttons sit on one row and nothing is clipped or scrolls sideways.
  for (const width of [1440, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    const layout = await row.evaluate((tr) => {
      const box = tr.parentElement!.getBoundingClientRect();
      const bs = [...tr.querySelectorAll('button')];
      const tops = new Set(bs.map(b => Math.round(b.getBoundingClientRect().top)));
      const clipped = bs.filter(b => b.scrollWidth > b.clientWidth || b.getBoundingClientRect().right > box.right + 0.5).map(b => b.textContent);
      return { rows: tops.size, clipped, scrolls: tr.parentElement!.scrollWidth > tr.parentElement!.clientWidth };
    });
    expect(layout, `at ${width}px`).toEqual({ rows: 1, clipped: [], scrolls: false });
  }
  await row.getByTestId('my-share-link-revoke').click();
  // The confirmation names the note, the collection and the expiry, not only the last characters.
  await expect(page.getByText('Revoke “for QA”?')).toBeVisible();
  await expect(page.getByText(/The link “for QA” for “Vars Shared” \(expires .*ending …/)).toBeVisible();
  await page.getByRole('button', { name: 'Revoke link', exact: true }).last().click();
  await expect(page.getByTestId('my-share-links-empty')).toBeVisible();
});

test.describe('[SHARE-ux] creator dialog and link lists', () => {
  // wrong codes on purpose: the lock needs three of them
  test.use({ allowFpErrors: [/status code 40[134]|status code 423|responded (40[134]|423)/] });

  test('the code is a checkbox that starts checked; unchecking warns and makes a link with no code; Generate stays in view with a long environment; the revoke confirm names the note', async ({ page }) => {
    await registerUser(page, 'shareux');
    await page.setViewportSize({ width: 1440, height: 900 });
    const wsId = (await (await page.request.get('/api/workspaces')).json())[0]._id as string;
    await page.request.post(`/api/workspaces/${wsId}/environments`, {
      headers: { origin: new URL(page.url()).origin },
      data: { name: 'QA', variables: ['baseUrl', 'plan', 'region', 'tenant', 'user', 'locale'].map(k => ({ key: k, initialValue: k + '-v', currentValue: '', enabled: true })) },
    });
    await createCollectionUi(page, 'UxShared');
    await openNodeMenu(page, 'UxShared');
    await page.getByTestId('action-menu-share').click();
    await page.getByTestId('share-tab-link').click(); // Share opens on People (collection access)

    const code = page.getByTestId('share-link-require-code');
    await expect(code).toBeChecked();
    await expect(page.getByTestId('share-code-hint')).toContainText('After 3 wrong codes, that visitor waits');
    await page.getByTestId('share-vars-environment').click();
    await page.getByTestId('share-env-select').selectOption({ label: 'QA' });
    await expect(page.getByTestId('share-var-row')).toHaveCount(6);
    // The footer is outside the scroller: Generate is on screen without scrolling.
    await expect(page.getByTestId('share-link-generate-btn')).toBeInViewport();
    await expect(page.getByTestId('share-var-value-baseUrl')).toHaveValue('baseUrl-v'); // initial value used (current is empty)

    await code.uncheck();
    await expect(page.getByTestId('share-code-hint')).toContainText('Anyone who has the link can open it');
    await expect(page.getByTestId('share-code-hint')).toHaveClass(/text-delete/);
    await expect(page.getByTestId('share-link-code-input')).toHaveCount(0);
    await code.check();
    await page.getByTestId('share-label').fill('Signup flow for Acme');
    await page.getByTestId('share-link-generate-btn').click();
    await expect(page.getByTestId('share-link-code')).toHaveText(/^\d{6}$/);
    // No one-click revoke beside Done; the way out is Active links, and its confirm names the link.
    await expect(page.getByTestId('share-link-revoke-btn')).toHaveCount(0);
    await page.getByTestId('share-result-active-links').click();
    await page.getByTestId('share-link-existing-revoke').click();
    await expect(page.getByText('Revoke “Signup flow for Acme”?')).toBeVisible();
    await page.getByRole('button', { name: 'Cancel' }).last().click();
  });

  test('[R4-LINK-LOCK] wrong codes never lock a link: the owner sees how many were tried, and New code answers in the row', async ({ page, browser }) => {
    await registerUser(page, 'shareux2');
    await createCollectionUi(page, 'LockedCol');
    await openNodeMenu(page, 'LockedCol');
    await page.getByTestId('action-menu-share').click();
    await page.getByTestId('share-tab-link').click(); // Share opens on People (collection access)
    await page.getByTestId('share-link-generate-btn').click();
    const shortId = new URL(await page.getByTestId('share-link-result').inputValue()).pathname.split('/').pop()!;
    await page.getByTestId('share-link-modal').getByRole('button', { name: 'Done' }).click();
    const anon = await pwRequest.newContext({ baseURL: API_URL });
    for (const c of ['x1', 'x2', 'x3']) await anon.post(`/api/share/${shortId}/unlock`, { data: { code: c } });

    await openNodeMenu(page, 'LockedCol');
    await page.getByTestId('action-menu-share').click();
    await page.getByTestId('share-tab-link').click(); // Share opens on People (collection access)
    await expect(page.getByTestId('share-active-locked')).toHaveCount(0);
    await page.getByTestId('share-tab-active').click();
    await expect(page.getByTestId('share-link-wrong-codes')).toContainText('3 wrong codes tried');
    await expect(page.getByTestId('share-link-locked')).toHaveCount(0);
    await page.getByTestId('share-link-existing-new-code').click();
    await expect(page.getByTestId('share-link-existing-new-code-value')).toContainText('The old code no longer works.');
    await anon.dispose();
  });

  test('[SHARE-SERVERS] the sharer adds a typed Test and a Production environment, makes Test the default, fixes the request written with Test\'s address, and the link carries both', async ({ page }) => {
    await registerUser(page, 'sharesrv');
    const origin = { origin: new URL(page.url()).origin };
    const wsId = (await (await page.request.get('/api/workspaces')).json())[0]._id as string;
    await page.request.post(`/api/workspaces/${wsId}/environments`, { headers: origin, data: { name: 'Production', variables: [{ key: 'baseUrl', initialValue: 'https://api.acme.test', enabled: true }] } });
    const col = await (await page.request.post(`/api/workspaces/${wsId}/collections`, { headers: origin, data: { name: 'Orders API' } })).json();
    const colId = col._id ?? col.id;
    for (const [name, url] of [['Get order', '{{baseUrl}}/orders/7'], ['Login', 'https://test.api.acme.test/login'], ['Health', 'https://status.acme.test/health']]) {
      expect((await page.request.post(`/api/collections/${colId}/requests`, { headers: origin, data: { name, method: 'GET', url } })).ok()).toBeTruthy();
    }
    await page.reload();
    await openNodeMenu(page, 'Orders API');
    await page.getByTestId('action-menu-share').click();
    await page.getByTestId('share-tab-link').click(); // Share opens on People (collection access)
    await page.getByTestId('share-link-require-code').uncheck();
    const box = page.getByTestId('dlg-servers');
    await expect(box).toContainText('Add servers to let the visitor choose where requests go, e.g. Test and Production.');
    await page.getByTestId('dlg-server-add').click();
    await expect(page.getByTestId('dlg-server-name-0')).toBeVisible();
    await page.getByTestId('dlg-server-name-0').fill('Test');
    await page.getByTestId('dlg-server-value-0').fill('https://test.api.acme.test');
    await page.getByTestId('dlg-server-add').click();
    await page.getByTestId('dlg-server-src-1').selectOption({ label: 'From environment: Production' });
    await expect(page.getByTestId('dlg-server-name-1')).toHaveValue('Production'); // named after the environment
    await expect(page.getByTestId('dlg-server-value-1')).toHaveValue('https://api.acme.test');
    await expect(page.getByTestId('dlg-server-value-1')).toHaveAttribute('readonly', '');
    await expect(page.getByTestId('dlg-server-live-1')).toBeChecked(); // prod: ask visitors before sending
    await expect(page.getByTestId('dlg-server-live-0')).not.toBeChecked();
    await expect(page.getByTestId('dlg-server-default-0')).toBeChecked();
    await expect(page.getByTestId('dlg-server-coverage')).toHaveText('Each server sets {{baseUrl}}. It changes 1 of 3 requests.');
    const hard = page.getByTestId('dlg-server-hardcoded');
    await expect(hard).toContainText('2 requests don’t use {{baseUrl}}, so the server choice won’t change them:');
    await expect(hard).toContainText('Login · https://test.api.acme.test/login (same address as Test)');
    await page.getByTestId('dlg-server-fix').click();
    await expect(page.getByText('Login now uses {{baseUrl}}')).toBeVisible();
    await expect(page.getByTestId('dlg-server-coverage')).toHaveText('Each server sets {{baseUrl}}. It changes 2 of 3 requests.');
    await expect(hard).toContainText('1 request doesn’t use {{baseUrl}}');
    await expect(page.getByTestId('dlg-server-fix')).toHaveCount(0); // Health is on another host: listed, not rewritten
    const saved = await (await page.request.get(`/api/collections/${colId}/requests`)).json();
    expect(saved.find((r: any) => r.name === 'Login').url).toBe('{{baseUrl}}/login');

    const created = page.waitForResponse(r => /\/api\/share\/collection\/[^/]+$/.test(r.url()) && r.request().method() === 'POST');
    await page.getByTestId('share-link-generate-btn').click();
    const link = await (await created).json();
    expect(link.servers).toEqual([
      { name: 'Test', address: 'https://test.api.acme.test', live: false, default: true },
      { name: 'Production', address: 'https://api.acme.test', live: true, default: false },
    ]);
  });
});

test('[SHARE-asked] the creator summary counts variables the requests use but the creator left out, like the recipient sees', async ({ page }) => {
  await registerUser(page, 'shareasked');
  const ws = (await (await page.request.get('/api/workspaces')).json()).find((w: any) => w.isPersonal);
  const wsId = ws._id ?? ws.id;
  const col = await (await page.request.post(`/api/workspaces/${wsId}/collections`, { data: { name: 'Counts' } })).json();
  expect((await page.request.post(`/api/collections/${col._id ?? col.id}/requests`, { data: { name: 'R', method: 'GET', url: '{{baseUrl}}/x?p={{plan}}&k={{apiKey}}' } })).ok()).toBeTruthy();
  await page.reload();
  await openNodeMenu(page, 'Counts');
  await page.getByTestId('action-menu-share').click();
  await page.getByTestId('share-tab-link').click(); // Share opens on People (collection access)
  await page.getByTestId('share-vars-custom').check();
  await page.getByTestId('share-var-new').fill('baseUrl');
  await page.getByTestId('share-var-new').press('Enter');
  await page.getByTestId('share-var-value-baseUrl').fill('https://qa.example.test');
  // plan and apiKey are used by the request but not shared: the recipient fills them in.
  await expect(page.getByTestId('share-vars-summary')).toHaveText('Shares 1 value · Recipient fills in 2 (2 not shared)');
});

test('[SHARE-labels] the value choices say what they do, and the dialog links to every public link', async ({ page }) => {
  await registerUser(page, 'sharelabels');
  await createCollectionUi(page, 'Labels');
  await openNodeMenu(page, 'Labels');
  await page.getByTestId('action-menu-share').click();
  await page.getByTestId('share-tab-link').click(); // Share opens on People (collection access)
  const modal = page.getByTestId('share-link-modal');
  await expect(modal.getByLabel(/Don't share any values/)).toBeChecked();
  await expect(modal).toContainText('The recipient fills in every variable.');
  await expect(modal.getByLabel(/Copy from an environment/)).toBeVisible();
  await expect(modal.getByLabel(/Choose values myself/)).toBeVisible();
  await expect(modal).not.toContainText('Start empty');
  await page.getByTestId('share-see-all-links').click();
  await expect(modal).toHaveCount(0);
  await expect(page.getByTestId('settings-tab-shared')).toHaveAttribute('aria-selected', 'true');
});

test('[SHARE-mobile-link] on a phone the generated link wraps, so its start is not clipped', async ({ page }) => {
  await registerUser(page, 'sharemob');
  await createCollectionUi(page, 'Mobile Link');
  await openNodeMenu(page, 'Mobile Link');
  await page.getByTestId('action-menu-share').click();
  await page.getByTestId('share-tab-link').click(); // Share opens on People (collection access)
  await page.setViewportSize({ width: 375, height: 800 }); // the dialog re-lays out as a phone sheet
  await page.getByTestId('share-link-generate-btn').click();
  const box = page.getByTestId('share-link-result');
  await expect(box).toBeVisible();
  const fit = await box.evaluate((el: HTMLTextAreaElement) => ({ across: el.scrollWidth <= el.clientWidth, down: el.scrollHeight <= el.clientHeight, top: el.scrollTop }));
  expect(fit).toEqual({ across: true, down: true, top: 0 });
  expect(await box.inputValue()).toContain('/share/');
});
});

test('[FILE-VARS] a share link lists a file variable as Not shared: its name and size, never its content or sha256; a file field never carries its file name', async () => {
  const u = await makeUser('shfv');
  const ws = (await (await u.ctx.get('/api/workspaces')).json()).find((w: any) => w.isPersonal);
  const wsId = ws.id ?? ws._id;
  const data = Buffer.from('SECRET-FILE-CONTENT');
  const sha256 = (await import('crypto')).createHash('sha256').update(data).digest('hex');
  expect((await u.ctx.put(`/api/workspaces/${wsId}/files/${sha256}`, { data, headers: { 'Content-Type': 'application/octet-stream', 'X-File-Type': 'text/plain' } })).ok()).toBeTruthy();
  const env = await (await u.ctx.post(`/api/workspaces/${wsId}/environments`, { data: { name: 'QA', variables: [
    { key: 'baseUrl', value: 'https://qa.example.test', type: 'default', enabled: true },
    { key: 'contract', type: 'file', enabled: true, file: { sha256, name: 'contract.txt', contentType: 'text/plain', mode: 'asis' } },
  ] } })).json();
  const col = await (await u.ctx.post(`/api/workspaces/${wsId}/collections`, { data: { name: 'Shared' } })).json();
  const colId = col.id ?? col._id;
  expect((await u.ctx.post(`/api/collections/${colId}/requests`, { data: { name: 'Up', method: 'POST', url: '{{baseUrl}}/up', body: { mode: 'form-data', formData: [{ key: 'doc', value: '', type: 'file', enabled: true, var: 'contract' }, { key: 'att', value: 'salary-2026-private.pdf', type: 'file', enabled: true }] } } })).ok()).toBeTruthy();
  const link = await (await u.ctx.post(`/api/share/collection/${colId}`, { data: { expiresInDays: 7, accessCode: { enabled: false }, variables: { mode: 'environment', environmentId: env._id ?? env.id, items: [{ key: 'baseUrl' }, { key: 'contract' }] } } })).json();

  const anon = await pwRequest.newContext({ baseURL: API_URL });
  try {
    const res = await anon.get(`/api/share/${link.shortId}`);
    expect(res.ok()).toBeTruthy();
    const text = await res.text();
    const page = JSON.parse(text);
    expect(page.variables).toEqual([
      { key: 'baseUrl', value: 'https://qa.example.test', secret: false },
      { key: 'contract', value: null, secret: false, file: { name: 'contract.txt', size: data.length }, notShared: true },
    ]);
    // A file field travels as its key (and the variable it is sent from): never a file name.
    expect(page.requests[0].body.formData).toEqual([{ key: 'doc', enabled: true, type: 'file', var: 'contract' }, { key: 'att', enabled: true, type: 'file' }]);
    expect(text).not.toContain('salary-2026-private.pdf');
    expect(text).not.toContain(sha256);
    expect(text).not.toContain('SECRET-FILE-CONTENT');
  } finally { await anon.dispose(); }
});
