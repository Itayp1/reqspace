import { test, expect, API_URL, registerApi } from '../fixtures';
import { request as pwRequest, type APIRequestContext, type Page } from '@playwright/test';
import { io, type Socket } from 'socket.io-client';
import { registerUser, apiAs, apiAsAdmin, treeNode, selectWorkspace, expandNode, acceptInvites } from '../helpers';
test.describe('workspace access over the socket', () => {
  let seq = 0;
  const uniq = (p: string) => `${p}_${Date.now()}_${seq++}_${Math.floor(Math.random() * 1e5)}`;
  const ip = () => `10.${150 + (seq % 50)}.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250) + 1}`;

  async function anon(): Promise<APIRequestContext> {
    return pwRequest.newContext({ baseURL: API_URL, extraHTTPHeaders: { 'X-Forwarded-For': ip() } });
  }

  async function newUser(prefix: string) {
    const email = `${uniq(prefix)}@example.com`;
    const ctx = await anon();
    const res = await registerApi(ctx, { name: 'QA User', email, password: 'password123' });
    expect(res.status(), 'register').toBe(201);
    const body = await res.json();
    return { ctx, email, id: (body.user?.id ?? body.user?._id) as string };
  }

  const idOf = (o: any): string => o.id ?? o._id;

  /** Logs in over HTTP and returns the Cookie header for a socket.io handshake. */
  async function cookieFor(email: string, password = 'password123'): Promise<string> {
    const res = await fetch(`${API_URL}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': ip() },
      body: JSON.stringify({ email, password }),
    });
    expect(res.ok, 'login for socket').toBeTruthy();
    const setCookies = (res.headers as any).getSetCookie?.() as string[] | undefined;
    return (setCookies || [res.headers.get('set-cookie') || '']).map(c => c.split(';')[0]).join('; ');
  }

  async function connectSocket(cookie: string, workspaceId?: string): Promise<Socket> {
    const socket = io(API_URL, { path: '/ws', extraHeaders: { Cookie: cookie }, transports: ['websocket'], reconnection: false });
    await new Promise<void>((resolve, reject) => {
      socket.on('connect', () => resolve());
      socket.on('connect_error', reject);
    });
    if (workspaceId) {
      socket.emit('join:workspace', workspaceId);
      await new Promise(r => setTimeout(r, 500));
    }
    return socket;
  }

  async function seedWorkspace(owner: APIRequestContext, name = uniq('ws')) {
    const res = await owner.post('/api/workspaces', { data: { name } });
    expect(res.ok(), 'create workspace').toBeTruthy();
    return idOf(await res.json());
  }

  test.describe('A — auth & accounts (UI / sockets)', () => {
    test.use({ allowFpErrors: [/Network Error/] });

    test('[A9.3] suspending a user disconnects their live WebSocket', async () => {
      const owner = await newUser('a93o');
      const victim = await newUser('a93v');
      const wsId = await seedWorkspace(owner.ctx);
      expect((await owner.ctx.post(`/api/workspaces/${wsId}/members`, { data: { email: victim.email, role: 'viewer' } })).status()).toBe(201);
      await acceptInvites(victim.ctx);
      const sock = await connectSocket(await cookieFor(victim.email), wsId);
      try {
        let disconnected = false;
        sock.on('disconnect', () => { disconnected = true; });
        const admin = await apiAsAdmin();
        const res = await admin.post(`/api/admin/users/${victim.id}/suspend`, { data: { suspended: true } });
        expect(res.ok(), 'suspend').toBeTruthy();
        await expect.poll(() => disconnected, { timeout: 5000 }).toBe(true);
      } finally {
        sock.close();
      }
    });
  });

  test.describe('B — workspaces realtime / UI', () => {
    test('[B1.7/B3.3] deleting a workspace moves its connected members away and tells them', async ({ page }) => {
      const owner = await newUser('b17o');
      const memberEmail = await registerUser(page, 'b17m');
      const wsName = uniq('Doomed');
      const wsId = await seedWorkspace(owner.ctx, wsName);
      expect((await owner.ctx.post(`/api/workspaces/${wsId}/members`, { data: { email: memberEmail, role: 'editor' } })).status()).toBe(201);
      await acceptInvites(page.request);
      await page.reload();
      await selectWorkspace(page, wsId);
      await expect(page.getByTestId('workspace-select')).toHaveAttribute('data-value', wsId);
      await page.waitForTimeout(800); // let the socket join the room

      expect((await owner.ctx.delete(`/api/workspaces/${wsId}`)).status()).toBe(200);

      await expect(page.getByTestId('toast-info').filter({ hasText: /deleted/i }).first()).toBeVisible();
      await expect(page.getByTestId('workspace-select')).not.toHaveAttribute('data-value', wsId);
      await page.getByTestId('workspace-select').click();
      await expect(page.getByTestId(`workspace-option-${wsId}`)).toHaveCount(0);
      await page.keyboard.press('Escape');
    });

    test('[B2.1] renaming a workspace updates other members live', async ({ page }) => {
      const owner = await newUser('b21o');
      const memberEmail = await registerUser(page, 'b21m');
      const wsId = await seedWorkspace(owner.ctx, uniq('OldName'));
      expect((await owner.ctx.post(`/api/workspaces/${wsId}/members`, { data: { email: memberEmail, role: 'editor' } })).status()).toBe(201);
      await acceptInvites(page.request);
      await page.reload();
      await selectWorkspace(page, wsId);
      await page.waitForTimeout(800);
      const newName = uniq('Renamed');
      expect((await owner.ctx.put(`/api/workspaces/${wsId}`, { data: { name: newName } })).status()).toBe(200);
      await page.getByTestId('workspace-select').click();
      await expect(page.getByTestId(`workspace-option-${wsId}`)).toHaveText(newName);
      await page.keyboard.press('Escape');
    });

    test('[B6.6] a removed member socket stops receiving workspace events', async () => {
      const owner = await newUser('b66o');
      const member = await newUser('b66m');
      const wsId = await seedWorkspace(owner.ctx);
      expect((await owner.ctx.post(`/api/workspaces/${wsId}/members`, { data: { email: member.email, role: 'editor' } })).status()).toBe(201);
      await acceptInvites(member.ctx);
      const col = await (await owner.ctx.post(`/api/workspaces/${wsId}/collections`, { data: { name: 'C' } })).json();
      const sock = await connectSocket(await cookieFor(member.email), wsId);
      try {
        const got: string[] = [];
        sock.on('request:created', () => got.push('request:created'));
        expect((await owner.ctx.delete(`/api/workspaces/${wsId}/members/${member.id}`)).ok()).toBeTruthy();
        await new Promise(r => setTimeout(r, 500));
        const r = await owner.ctx.post(`/api/collections/${idOf(col)}/requests`, { data: { name: 'after-removal', method: 'GET', url: 'https://x.test' } });
        expect(r.ok()).toBeTruthy();
        await new Promise(r2 => setTimeout(r2, 1000));
        expect(got).toEqual([]);
      } finally {
        sock.close();
      }
    });

    test('[SEC-IDOR1] making a public workspace private drops sockets of non-members', async () => {
      const owner = await newUser('i1o');
      const outsider = await newUser('i1x');
      const wsId = idOf(await (await owner.ctx.post('/api/workspaces', { data: { name: uniq('pub'), isPublic: true } })).json());
      const col = await (await owner.ctx.post(`/api/workspaces/${wsId}/collections`, { data: { name: 'C' } })).json();
      const sock = await connectSocket(await cookieFor(outsider.email), wsId);
      try {
        const got: string[] = [];
        sock.on('request:created', () => got.push('request:created'));
        expect((await owner.ctx.put(`/api/workspaces/${wsId}`, { data: { isPublic: false } })).ok()).toBeTruthy();
        await new Promise(r => setTimeout(r, 500));
        expect((await owner.ctx.post(`/api/collections/${idOf(col)}/requests`, { data: { name: 'after-private', method: 'GET', url: 'https://x.test' } })).ok()).toBeTruthy();
        await new Promise(r => setTimeout(r, 1000));
        expect(got).toEqual([]);
      } finally {
        sock.close();
      }
    });

    test('[SEC-M1] a websocket from a foreign Origin is refused; the same Origin still connects', async () => {
      const owner = await newUser('m1o');
      const member = await newUser('m1m');
      const wsId = await seedWorkspace(owner.ctx);
      expect((await owner.ctx.post(`/api/workspaces/${wsId}/members`, { data: { email: member.email, role: 'viewer' } })).status()).toBe(201);
      await acceptInvites(member.ctx);
      const cookie = await cookieFor(member.email);
      const evil = io(API_URL, { path: '/ws', extraHeaders: { Cookie: cookie, Origin: 'https://evil.example' }, transports: ['websocket'], reconnection: false });
      try {
        const outcome = await Promise.race([
          new Promise<string>((r) => { evil.on('connect', () => r('connected')); evil.on('connect_error', () => r('refused')); }),
          new Promise<string>((r) => setTimeout(() => r('timeout'), 4000)),
        ]);
        expect(outcome).toBe('refused');
      } finally { evil.close(); }
      const ok = io(API_URL, { path: '/ws', extraHeaders: { Cookie: cookie, Origin: API_URL }, transports: ['websocket'], reconnection: false });
      try {
        await new Promise<void>((res, rej) => { ok.on('connect', () => res()); ok.on('connect_error', rej); });
      } finally { ok.close(); }
    });

    test('[SEC-M2] revoking a super admin drops their sockets from workspaces they are not a member of', async () => {
      const owner = await newUser('m2o');
      const promoted = await newUser('m2p');
      const wsId = await seedWorkspace(owner.ctx);
      const col = await (await owner.ctx.post(`/api/workspaces/${wsId}/collections`, { data: { name: 'C' } })).json();
      const admin = await apiAsAdmin();
      expect((await admin.post(`/api/admin/users/${promoted.id}/promote`, { data: {} })).ok(), 'promote').toBeTruthy();
      const sock = await connectSocket(await cookieFor(promoted.email), wsId);
      try {
        const got: string[] = [];
        sock.on('request:created', () => got.push('request:created'));
        expect((await admin.post(`/api/admin/users/${promoted.id}/revoke`, { data: {} })).ok(), 'revoke').toBeTruthy();
        await new Promise(r => setTimeout(r, 500));
        expect((await owner.ctx.post(`/api/collections/${idOf(col)}/requests`, { data: { name: 'after-revoke', method: 'GET', url: 'https://x.test' } })).ok()).toBeTruthy();
        await new Promise(r => setTimeout(r, 1000));
        expect(got).toEqual([]);
      } finally { sock.close(); }
    });

    test('[RT-M1] a revoked super admin\'s tab reconnects instead of being closed for good', async () => {
      const promoted = await newUser('m1p');
      const admin = await apiAsAdmin();
      expect((await admin.post(`/api/admin/users/${promoted.id}/promote`, { data: {} })).ok(), 'promote').toBeTruthy();
      const sock = io(API_URL, { path: '/ws', extraHeaders: { Cookie: await cookieFor(promoted.email) }, transports: ['websocket'], reconnectionDelay: 100 });
      try {
        await expect.poll(() => sock.connected).toBe(true);
        const reasons: string[] = [];
        sock.on('disconnect', (r) => reasons.push(r));
        expect((await admin.post(`/api/admin/users/${promoted.id}/revoke`, { data: {} })).ok(), 'revoke').toBeTruthy();
        await expect.poll(() => reasons.length, { timeout: 5000 }).toBeGreaterThan(0);
        expect(reasons[0]).not.toBe('io server disconnect');
        await expect.poll(() => sock.connected, { timeout: 10000 }).toBe(true);
      } finally { sock.close(); }
    });

    test('[SEC12] a logged-out token opens no socket, and its live socket is dropped', async () => {
      const owner = await newUser('sec12o');
      const member = await newUser('sec12m');
      const wsId = await seedWorkspace(owner.ctx);
      expect((await owner.ctx.post(`/api/workspaces/${wsId}/members`, { data: { email: member.email, role: 'editor' } })).status()).toBe(201);
      await acceptInvites(member.ctx);
      const col = await (await owner.ctx.post(`/api/workspaces/${wsId}/collections`, { data: { name: 'C' } })).json();
      const oldCookie = await cookieFor(member.email);
      const before = await connectSocket(oldCookie, wsId);
      const socks: Socket[] = [before];
      try {
        let beforeDropped = false;
        before.on('disconnect', () => { beforeDropped = true; });
        const out = await fetch(`${API_URL}/api/auth/logout`, { method: 'POST', headers: { Cookie: oldCookie } });
        expect(out.ok, 'logout').toBeTruthy();
        await expect.poll(() => beforeDropped, { timeout: 5000 }).toBe(true);

        // the logged-out token must not be able to open a new socket that receives workspace events
        const stale = io(API_URL, { path: '/ws', extraHeaders: { Cookie: oldCookie }, transports: ['websocket'], reconnection: false });
        socks.push(stale);
        const got: string[] = [];
        let staleDropped = false;
        stale.on('request:created', () => got.push('request:created'));
        stale.on('disconnect', () => { staleDropped = true; });
        stale.on('connect_error', () => { staleDropped = true; });
        stale.on('connect', () => stale.emit('join:workspace', wsId));
        await new Promise(r => setTimeout(r, 500));
        const r = await owner.ctx.post(`/api/collections/${idOf(col)}/requests`, { data: { name: 'after-logout', method: 'GET', url: 'https://x.test' } });
        expect(r.ok()).toBeTruthy();
        await new Promise(r2 => setTimeout(r2, 1000));
        expect(got).toEqual([]);
        expect(staleDropped, 'stale socket dropped').toBe(true);

        // a fresh login still gets live events
        const fresh = await connectSocket(await cookieFor(member.email), wsId);
        socks.push(fresh);
        const freshGot: string[] = [];
        fresh.on('request:created', () => freshGot.push('request:created'));
        const r3 = await owner.ctx.post(`/api/collections/${idOf(col)}/requests`, { data: { name: 'after-login', method: 'GET', url: 'https://x.test' } });
        expect(r3.ok()).toBeTruthy();
        await expect.poll(() => freshGot.length, { timeout: 5000 }).toBe(1);
      } finally {
        socks.forEach(s => s.close());
      }
    });

    test('[WS-DEL-BROADCAST] deleting a workspace reaches members who are not in its room', async () => {
      const owner = await newUser('wdbo');
      const member = await newUser('wdbm');
      const outsider = await newUser('wdbx');
      const wsId = await seedWorkspace(owner.ctx);
      expect((await owner.ctx.post(`/api/workspaces/${wsId}/members`, { data: { email: member.email, role: 'viewer' } })).status()).toBe(201);
      await acceptInvites(member.ctx);
      // Connected but never joined to the workspace room, like a client whose active workspace is another one.
      const mSock = await connectSocket(await cookieFor(member.email));
      const xSock = await connectSocket(await cookieFor(outsider.email));
      try {
        const mGot: string[] = [], xGot: string[] = [];
        mSock.on('workspace:deleted', (p: any) => mGot.push(p.workspaceId));
        xSock.on('workspace:deleted', (p: any) => xGot.push(p.workspaceId));
        expect((await owner.ctx.delete(`/api/workspaces/${wsId}`)).ok()).toBeTruthy();
        await expect.poll(() => mGot).toEqual([wsId]);
        await new Promise(r => setTimeout(r, 500));
        expect(xGot, 'a private workspace is not announced to outsiders').toEqual([]);
      } finally {
        mSock.disconnect(); xSock.disconnect();
      }
    });

    test('[WS-DEL-BROADCAST] a public workspace of a removed user reaches every connected client', async () => {
      const owner = await newUser('wdpo');
      const outsider = await newUser('wdpx');
      const wsId = idOf(await (await owner.ctx.post('/api/workspaces', { data: { name: uniq('pub'), isPublic: true } })).json());
      const xSock = await connectSocket(await cookieFor(outsider.email));
      try {
        const got: string[] = [];
        xSock.on('workspace:deleted', (p: any) => got.push(p.workspaceId));
        const admin = await apiAsAdmin();
        expect((await admin.delete(`/api/admin/users/${owner.id}`)).ok()).toBeTruthy();
        await expect.poll(() => got).toEqual([wsId]);
      } finally {
        xSock.disconnect();
      }
    });
  });

});

test.describe('realtime access changes', () => {
  // these tests provoke 4xx/handled failures on purpose; the app records them in fperrors
  test.use({ allowFpErrors: [/server-auth|status code 40[0134]/] }); // 404: a collection access was taken away

  async function setup(browser: any, page: Page, role: 'viewer' | 'editor') {
    const ownerEmail = await registerUser(page, 'n112own');
    const owner = await apiAs(ownerEmail);
    const ws = await (await owner.post('/api/workspaces', { data: { name: `N112 ${Date.now()}` } })).json();
    const wsId: string = ws.id ?? ws._id;
    await owner.post(`/api/workspaces/${wsId}/collections`, { data: { name: 'Live Col' } });
    const mctx = await browser.newContext();
    const mpage = await mctx.newPage();
    const memberEmail = await registerUser(mpage, 'n112mem');
    expect((await owner.post(`/api/workspaces/${wsId}/members`, { data: { email: memberEmail, role } })).ok()).toBeTruthy();
    const member = await apiAs(memberEmail);
    await acceptInvites(member);
    const me = await (await member.get('/api/auth/me')).json();
    const memberId: string = me.user?.id ?? me.user?._id ?? me.id ?? me._id;
    await mpage.reload();
    await selectWorkspace(mpage, wsId);
    await expect(treeNode(mpage, 'Live Col')).toBeVisible();
    return { owner, wsId, mpage, mctx, memberId };
  }

  test('[N1.12] removing a member is pushed live: the removed member loses the workspace without reloading', async ({ page, browser }) => {
    const { owner, wsId, mpage, mctx, memberId } = await setup(browser, page, 'editor');
    const res = await owner.delete(`/api/workspaces/${wsId}/members/${memberId}`);
    expect(res.ok()).toBeTruthy();
    await expect(treeNode(mpage, 'Live Col')).toHaveCount(0, { timeout: 8000 });
    await mpage.getByTestId('workspace-select').click();
    await expect(mpage.getByTestId(`workspace-option-${wsId}`)).toHaveCount(0);
    await mpage.keyboard.press('Escape');
    // [UX-M3] the notice names the workspace and where they are now, and stays.
    await expect(mpage.getByTestId('toast-info').filter({ hasText: /You were removed from “N112 \d+”\. You are now in .+\./ })).toBeVisible();
    await mctx.close();
  });

  test('[N1.12] a role change is pushed live to the member', async ({ page, browser }) => {
    const { owner, wsId, mpage, mctx, memberId } = await setup(browser, page, 'viewer');
    const res = await owner.put(`/api/workspaces/${wsId}/members/${memberId}`, { data: { role: 'editor' } });
    expect(res.ok()).toBeTruthy();
    await expect(mpage.getByTestId('toast-info').filter({ hasText: /role .* is now editor/i }).first()).toBeVisible({ timeout: 8000 });
    await mctx.close();
  });

  // COLLECTION-ACCESS (docs/plans/collection-access-spec.md): access changes on one collection reach the person live.
  const colId = async (owner: APIRequestContext, wsId: string, name: string) =>
    ((await (await owner.get(`/api/workspaces/${wsId}/collections`)).json()) as any[]).find((c) => c.name === name)._id as string;

  test('[COLLECTION-ACCESS] taking a limited member\'s grant away removes the collection live; a tab with unsaved changes stays, marked, without Save', async ({ page, browser }) => {
    const { owner, wsId, mpage, mctx, memberId } = await setup(browser, page, 'editor');
    const col = await colId(owner, wsId, 'Live Col');
    expect((await owner.post(`/api/collections/${col}/requests`, { data: { name: 'Charge', method: 'GET', url: 'https://x.test/a' } })).ok()).toBeTruthy();
    // ACCESS-ONLY-RAISE: collections cannot be hidden from full members, so the member is limited and has one grant.
    expect((await owner.put(`/api/workspaces/${wsId}/members/${memberId}`, { data: { role: 'limited' } })).ok()).toBeTruthy();
    expect((await owner.put(`/api/collections/${col}/access/people`, { data: { userId: memberId, role: 'editor' } })).ok()).toBeTruthy();
    await expect(treeNode(mpage, 'Live Col')).toBeVisible({ timeout: 8000 });
    await expandNode(mpage, 'Live Col');
    await mpage.getByTestId('node-Charge').click();
    await mpage.getByTestId('request-url-input').fill('https://x.test/edited');
    expect((await owner.put(`/api/collections/${col}/access/people`, { data: { userId: memberId, role: null } })).ok()).toBeTruthy();
    await expect(treeNode(mpage, 'Live Col')).toHaveCount(0, { timeout: 8000 });
    await expect(mpage.getByTestId('toast-info').filter({ hasText: 'You no longer have access to “Live Col”' }).first()).toBeVisible();
    await expect(mpage.getByTestId('lost-banner')).toHaveText('You no longer have access to “Live Col”. Your unsaved changes stay in this tab until you close it.');
    await expect(mpage.getByTestId('request-save-btn')).toHaveCount(0);
    await mctx.close();
  });

  test('[COLLECTION-ACCESS] a limited member sees a collection appear when it is shared, and loses Save when set to Can view', async ({ page, browser }) => {
    const { owner, wsId, mpage, mctx, memberId } = await setup(browser, page, 'editor');
    expect((await owner.post(`/api/workspaces/${wsId}/collections`, { data: { name: 'Partner Col' } })).ok()).toBeTruthy();
    expect((await owner.put(`/api/workspaces/${wsId}/members/${memberId}`, { data: { role: 'limited' } })).ok()).toBeTruthy();
    // To Limited: the tree reloads with nothing shared yet.
    await expect(treeNode(mpage, 'Live Col')).toHaveCount(0, { timeout: 8000 });
    await expect(mpage.getByTestId('tree-empty')).toContainText('Collections shared with you show up here. Ask a workspace owner to share one.');
    await expect(mpage.getByTestId('me-role')).toHaveText('Limited');
    await expect(mpage.getByTestId('workspace-share-btn')).toHaveCount(0);
    const col = await colId(owner, wsId, 'Partner Col');
    expect((await owner.post(`/api/collections/${col}/requests`, { data: { name: 'Ping', method: 'GET', url: 'https://x.test/p' } })).ok()).toBeTruthy();
    expect((await owner.put(`/api/collections/${col}/access/people`, { data: { userId: memberId, role: 'editor' } })).ok()).toBeTruthy();
    await expect(treeNode(mpage, 'Partner Col')).toBeVisible({ timeout: 8000 });
    await expect(mpage.getByTestId('toast-success').filter({ hasText: '“Partner Col” was shared with you' }).first()).toBeVisible();
    await expect(treeNode(mpage, 'Live Col')).toHaveCount(0);
    await expandNode(mpage, 'Partner Col');
    await mpage.getByTestId('node-Ping').click();
    await expect(mpage.getByTestId('request-save-btn')).toBeVisible();
    expect((await owner.put(`/api/collections/${col}/access/people`, { data: { userId: memberId, role: 'viewer' } })).ok()).toBeTruthy();
    await expect(mpage.getByTestId('toast-info').filter({ hasText: 'You can now only view “Partner Col”' }).first()).toBeVisible({ timeout: 8000 });
    await expect(mpage.getByTestId('request-save-btn')).toHaveCount(0);
    await expect(mpage.getByTestId('crumb-view-only')).toBeVisible();
    await expect(mpage.getByTestId(`col-viewonly-${col}`)).toBeVisible();
    await mctx.close();
  });

  test('[R4-REMOVE-ROW] a limited member taken out of the list keeps a dirty tab behind the banner and gets the toast', async ({ page, browser }) => {
    const { owner, wsId, mpage, mctx, memberId } = await setup(browser, page, 'editor');
    expect((await owner.post(`/api/workspaces/${wsId}/collections`, { data: { name: 'Payroll' } })).ok()).toBeTruthy();
    expect((await owner.put(`/api/workspaces/${wsId}/members/${memberId}`, { data: { role: 'limited' } })).ok()).toBeTruthy();
    const col = await colId(owner, wsId, 'Payroll');
    expect((await owner.post(`/api/collections/${col}/requests`, { data: { name: 'Salaries', method: 'GET', url: 'https://x.test/s' } })).ok()).toBeTruthy();
    expect((await owner.put(`/api/collections/${col}/access/people`, { data: { userId: memberId, role: 'editor' } })).ok()).toBeTruthy();
    await expect(treeNode(mpage, 'Payroll')).toBeVisible({ timeout: 8000 });
    await expandNode(mpage, 'Payroll');
    await mpage.getByTestId('node-Salaries').click();
    await mpage.getByTestId('request-url-input').fill('https://x.test/edited');
    expect((await owner.put(`/api/collections/${col}/access/people`, { data: { userId: memberId, role: null } })).ok()).toBeTruthy();
    await expect(treeNode(mpage, 'Payroll')).toHaveCount(0, { timeout: 8000 });
    await expect(mpage.getByTestId('toast-info').filter({ hasText: 'You no longer have access to “Payroll”' }).first()).toBeVisible();
    await expect(mpage.getByTestId('lost-banner')).toBeVisible();
    await expect(mpage.getByTestId('request-url-input')).toHaveValue('https://x.test/edited');
    await mctx.close();
  });

  test('[R4-LIMITED-TOAST] made limited with Workspace settings open: no raw role toast, and no Activity tab', async ({ page, browser }) => {
    const { owner, wsId, mpage, mctx, memberId } = await setup(browser, page, 'editor');
    await mpage.getByTestId('workspace-settings-btn').click();
    await mpage.getByTestId('workspace-activity-tab').click();
    expect((await owner.put(`/api/workspaces/${wsId}/members/${memberId}`, { data: { role: 'limited' } })).ok()).toBeTruthy();
    await expect(mpage.getByTestId('workspace-activity-tab')).toHaveCount(0, { timeout: 8000 });
    await expect(mpage.getByTestId('workspace-general-tab')).toHaveAttribute('aria-selected', 'true');
    await expect(mpage.getByText(/Requires \w+ role/)).toHaveCount(0);
    await expect(mpage.getByTestId('toast-error')).toHaveCount(0);
    // R4-LIMITED-UI: no Recycle bin for a limited member either.
    await mpage.getByTestId('close-workspace-modal').click();
    await expect(mpage.getByTestId('recycle-bin-btn')).toHaveCount(0);
    await mctx.close();
  });

  test('[COLLECTION-ACCESS] events of a collection do not reach a limited member who is not in its list', async ({ page, browser }) => {
    const { owner, wsId, mpage, mctx, memberId } = await setup(browser, page, 'editor');
    expect((await owner.post(`/api/workspaces/${wsId}/collections`, { data: { name: 'Secret Col' } })).ok()).toBeTruthy();
    await expect(treeNode(mpage, 'Secret Col')).toBeVisible({ timeout: 8000 });
    const col = await colId(owner, wsId, 'Secret Col');
    // ACCESS-ONLY-RAISE: nothing is hidden from full members; a limited member without a grant sees none of it.
    expect((await owner.put(`/api/workspaces/${wsId}/members/${memberId}`, { data: { role: 'limited' } })).ok()).toBeTruthy();
    await expect(treeNode(mpage, 'Secret Col')).toHaveCount(0, { timeout: 8000 });
    // Changes inside it, and a new collection, never show up for them.
    expect((await owner.put(`/api/collections/${col}`, { data: { name: 'Secret Renamed' } })).ok()).toBeTruthy();
    expect((await owner.post(`/api/collections/${col}/requests`, { data: { name: 'Hidden req', method: 'GET', url: 'https://x.test/h' } })).ok()).toBeTruthy();
    expect((await owner.post(`/api/workspaces/${wsId}/collections`, { data: { name: 'Another Col' } })).ok()).toBeTruthy();
    await expect(mpage.getByTestId('node-Hidden req')).toHaveCount(0);
    await expect(treeNode(mpage, 'Secret Renamed')).toHaveCount(0);
    await expect(treeNode(mpage, 'Another Col')).toHaveCount(0);
    await expect(treeNode(mpage, 'Live Col')).toHaveCount(0);
    await mctx.close();
  });

  test('[COLLECTION-ENV] a limited member gains an attached environment live and loses it on detach, its tab closing', async ({ page, browser }) => {
    const { owner, wsId, mpage, mctx, memberId } = await setup(browser, page, 'editor');
    const col = await colId(owner, wsId, 'Live Col');
    const env = await (await owner.post(`/api/workspaces/${wsId}/environments`, { data: { name: 'dev', variables: [{ key: 'apiKey', value: 's3cret', initialValue: 's3cret', isSecret: true, enabled: true }] } })).json();
    const other = await (await owner.post(`/api/workspaces/${wsId}/environments`, { data: { name: 'prod', variables: [] } })).json();
    expect((await owner.put(`/api/workspaces/${wsId}/members/${memberId}`, { data: { role: 'limited' } })).ok()).toBeTruthy();
    expect((await owner.put(`/api/collections/${col}/access/people`, { data: { userId: memberId, role: 'viewer' } })).ok()).toBeTruthy();
    await expect(treeNode(mpage, 'Live Col')).toBeVisible({ timeout: 8000 });
    await mpage.getByTestId('tab-environments').click();
    await expect(mpage.getByTestId('side-env-empty')).toContainText('No environments shared with you');

    expect((await owner.put(`/api/collections/${col}/environments`, { data: { environmentIds: [env._id] } })).ok()).toBeTruthy();
    await expect(mpage.getByTestId('toast-info').filter({ hasText: 'It was attached to Live Col.' }).first()).toBeVisible({ timeout: 8000 });
    await expect(mpage.getByTestId('env-node-dev')).toBeVisible();
    await expect(mpage.getByTestId('env-node-prod')).toHaveCount(0);
    // Read like a viewer: the secret's value never reaches them.
    const seen = (await (await mctx.request.get(`${API_URL}/api/workspaces/${wsId}/environments`)).json()) as any[];
    expect(seen.map((e) => e.name)).toEqual(['dev']);
    expect(JSON.stringify(seen)).not.toContain('s3cret');
    expect(seen.some((e) => e._id === other._id)).toBe(false);
    await mpage.getByTestId('env-node-dev').click();

    expect((await owner.put(`/api/collections/${col}/environments`, { data: { environmentIds: [] } })).ok()).toBeTruthy();
    await expect(mpage.getByTestId('toast-info').filter({ hasText: 'It was detached from Live Col.' }).first()).toBeVisible({ timeout: 8000 });
    await expect(mpage.getByTestId('env-node-dev')).toHaveCount(0);
    await expect(mpage.getByTestId('side-env-empty')).toBeVisible();
    await mctx.close();
  });
});

// ── SEC02 (moved from sec-sec02.spec.ts) ──
{
  // SEC02: socket handlers in server/src/index.ts destructured or concatenated
  // whatever payload a client sent. A payload of `undefined` / `null` or an object
  // with a broken toString threw inside the handler, which is an uncaught exception
  // and takes the whole server down. Any anonymous socket could do this.

  let seq = 0;
  const ip = () => `10.${200 + (seq++ % 40)}.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250) + 1}`;

  function anon(): Promise<APIRequestContext> {
    return pwRequest.newContext({ baseURL: API_URL, extraHTTPHeaders: { 'X-Forwarded-For': ip() } });
  }

  async function connect(cookie?: string): Promise<Socket> {
    const socket = io(API_URL, {
      path: '/ws',
      transports: ['websocket'],
      reconnection: false,
      extraHeaders: cookie ? { Cookie: cookie } : undefined,
    });
    await new Promise<void>((resolve, reject) => {
      socket.on('connect', () => resolve());
      socket.on('connect_error', reject);
    });
    return socket;
  }

  test.describe('SEC02 socket handlers survive malformed payloads', () => {
    // Legitimate case that must keep working: a logged-in member's valid
    // presence event still reaches the other sockets of the workspace room.
    test('a valid presence:open from a member still reaches the other member socket', async () => {
      const ctx = await anon();
      const email = `sec02_${Date.now()}_${seq++}@example.com`;
      const reg = await registerApi(ctx, { name: 'SEC02 User', email, password: 'password123' });
      expect(reg.status(), 'register').toBe(201);
      const login = await ctx.post('/api/auth/login', { data: { email, password: 'password123' } });
      expect(login.ok(), 'login').toBeTruthy();
      const setCookies = (login.headers() as any)['set-cookie'] as string | string[] | undefined;
      const cookie = (Array.isArray(setCookies) ? setCookies : [setCookies ?? ''])
        .map((c) => c.split(';')[0])
        .join('; ');
      const created = await ctx.post('/api/workspaces', { data: { name: `SEC02 WS ${Date.now()}` } });
      expect(created.ok(), 'create workspace').toBeTruthy();
      const body = await created.json();
      const workspaceId = (body.id ?? body._id) as string;
      // Presence goes to the people who can open the request's collection, so it names a real request.
      const col = await (await ctx.post(`/api/workspaces/${workspaceId}/collections`, { data: { name: 'SEC02' } })).json();
      const req = await (await ctx.post(`/api/collections/${col._id ?? col.id}/requests`, { data: { name: 'r', method: 'GET', url: 'http://x.test' } })).json();
      const requestId = (req._id ?? req.id) as string;

      const sender = await connect(cookie);
      const receiver = await connect(cookie);
      sender.emit('join:workspace', workspaceId);
      receiver.emit('join:workspace', workspaceId);
      await new Promise((r) => setTimeout(r, 500));

      const received = new Promise<any>((resolve) => receiver.on('presence:open', resolve));
      sender.emit('presence:open', { workspaceId, requestId, user: { name: 'SEC02 User' } });
      const payload = await Promise.race([received, new Promise((r) => setTimeout(() => r(null), 3000))]);

      sender.disconnect();
      receiver.disconnect();
      await ctx.dispose();
      expect(payload, 'valid presence event relayed to the workspace room').toMatchObject({ requestId });
    });

    // Secure behaviour: an anonymous socket sending malformed payloads must not
    // crash the server.
    test('anonymous socket with malformed payloads does not crash the server', async () => {
      const socket = await connect();
      socket.emit('presence:open');                    // no argument: destructuring undefined
      socket.emit('presence:close', null);             // null: destructuring null
      socket.emit('leave:workspace', { toString: 1 }); // broken toString: string concat throws
      await new Promise((r) => setTimeout(r, 2000));

      const ctx = await anon();
      // A dead server refuses the connection: report that as status 0 so the failure is an assertion.
      const status = await ctx.get('/api/health').then((r) => r.status()).catch(() => 0);
      await ctx.dispose();
      socket.disconnect();
      expect(status, 'server still answers /api/health after malformed socket events').toBe(200);
    });
  });
}

// ── SEC07 (moved from sec-sec07.spec.ts) ──
{
  // SEC07: environment socket events must not carry secret values to viewers.
  // The owner creates and updates an environment with a secret; a viewer joined
  // to the workspace room must receive the events, but never the secret value.

  const SECRET_CREATE = 'SEC07-SECRET-CREATED-9f3a';
  const SECRET_UPDATE = 'SEC07-SECRET-UPDATED-7c1e';

  async function newUser(request: any, prefix: string) {
    const email = `${prefix}_${Date.now()}_${Math.floor(Math.random() * 1e6)}@example.com`;
    const forwarded = { 'X-Forwarded-For': `10.251.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250) + 1}` };
    const ctx = await pwRequest.newContext({ baseURL: API_URL, extraHTTPHeaders: forwarded });
    const res = await registerApi(ctx, { name: prefix, email, password: 'password123' });
    expect(res.ok(), `register ${email}: ${res.status()} ${await res.text()}`).toBeTruthy();
    const cookie = (await ctx.storageState()).cookies.map(c => `${c.name}=${c.value}`).join('; ');
    await ctx.dispose();
    const wsRes = await request.get(`${API_URL}/api/workspaces`, { headers: { Cookie: cookie, ...forwarded } });
    const wsId = (await wsRes.json())[0]._id as string;
    return { email, cookie, wsId, forwarded };
  }

  test('secret values are not broadcast to a viewer on environment events', async ({ request }) => {
    const owner = await newUser(request, 'sec07owner');
    const viewer = await newUser(request, 'sec07viewer');

    const add = await request.post(`${API_URL}/api/workspaces/${owner.wsId}/members`, {
      data: { email: viewer.email, role: 'viewer' },
      headers: { Cookie: owner.cookie, ...owner.forwarded },
    });
    expect(add.ok(), `add viewer: ${add.status()} ${await add.text()}`).toBeTruthy();
    await acceptInvites(await apiAs(viewer.email));
    // A pending invite becomes a membership on the invitee's next authenticated request.
    const accept = await request.get(`${API_URL}/api/workspaces`, { headers: { Cookie: viewer.cookie, ...viewer.forwarded } });
    expect(accept.ok()).toBeTruthy();

    const received: { event: string; payload: unknown }[] = [];
    const socket: Socket = io(API_URL, {
      path: '/ws',
      extraHeaders: { Cookie: viewer.cookie },
      transports: ['websocket'],
    });
    for (const evt of ['environment:created', 'environment:updated', 'environment:deleted']) {
      socket.on(evt, (payload: unknown) => received.push({ event: evt, payload }));
    }
    await new Promise<void>((resolve, reject) => {
      socket.on('connect', () => {
        socket.emit('join:workspace', owner.wsId);
        setTimeout(resolve, 500); // join is checked server-side before the room is entered
      });
      socket.on('connect_error', reject);
    });

    const ownerHeaders = { Cookie: owner.cookie, ...owner.forwarded };
    const created = await request.post(`${API_URL}/api/workspaces/${owner.wsId}/environments`, {
      data: { name: 'SEC07 Env', variables: [{ key: 'token', value: SECRET_CREATE, isSecret: true, enabled: true }] },
      headers: ownerHeaders,
    });
    expect(created.status()).toBe(201);
    const envId = (await created.json())._id as string;

    const updated = await request.put(`${API_URL}/api/environments/${envId}`, {
      data: { name: 'SEC07 Env renamed', variables: [{ key: 'token', value: SECRET_UPDATE, isSecret: true, enabled: true }] },
      headers: ownerHeaders,
    });
    expect(updated.status()).toBe(200);

    // Legit case: the viewer still receives both events.
    await expect.poll(() => received.filter(r => r.event.startsWith('environment:')).length, { timeout: 5000 })
      .toBeGreaterThanOrEqual(2);

    // Secure case: no event the viewer received contains either secret value.
    const wire = JSON.stringify(received);
    expect(wire).not.toContain(SECRET_CREATE);
    expect(wire).not.toContain(SECRET_UPDATE);

    // Legit case: the owner's own GET still returns the real value.
    const got = await request.get(`${API_URL}/api/workspaces/${owner.wsId}/environments`, { headers: ownerHeaders });
    const env = (await got.json()).find((e: any) => e._id === envId);
    expect(env.variables[0].value).toBe(SECRET_UPDATE);

    socket.disconnect();
  });
}
