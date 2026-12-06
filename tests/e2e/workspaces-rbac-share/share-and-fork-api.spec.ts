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
    const res = await ctx.post(`/api/share/collection/${colId}`, { data: {} });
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
    expect((await a.post(`/api/share/collection/${colId}`, { data: {} })).status()).toBe(401);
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
