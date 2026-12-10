import { test, expect, API_URL } from '../fixtures';
import { selectWorkspace, expectWorkspaceListed, registerUser, apiAs, treeNode, activeWorkspaceId, openNewWorkspace } from '../helpers';
import { io } from 'socket.io-client';


// SOCK-1: a socket event must mutate the observer's store in place — no
// HTTP. Before this task, SocketSync.tsx's handleUpdate refetched the whole
// tree (fetchCollectionsData) on every structural event; renaming a single
// collection cost every other viewer a full 1+2N request storm (PERF-1).
test('a rename from another user updates the sidebar with zero HTTP requests', async ({ browser }) => {
  const contextA = await browser.newContext();
  const contextB = await browser.newContext();
  const pageA = await contextA.newPage();
  const pageB = await contextB.newPage();

  const timestamp = Date.now();
  const emailA = await registerUser(pageA, 'sockA', 'Sock A');
  const emailB = await registerUser(pageB, 'sockB', 'Sock B');

  const wsName = `Sock WS ${timestamp}`;
  await openNewWorkspace(pageA);
  await pageA.getByTestId('prompt-input').fill(wsName);
  await pageA.getByTestId('prompt-submit').click();
  await expectWorkspaceListed(pageA, wsName);

  await pageA.getByTestId('new-collection-empty-btn').click();
  await pageA.getByTestId('prompt-input').fill('Sock Collection');
  await pageA.getByTestId('prompt-input').press('Enter');
  await expect(pageA.getByTestId('node-Sock Collection')).toBeVisible();

  await pageA.getByTestId('workspace-settings-btn').click();
  await pageA.getByTestId('workspace-members-tab').click();
  await pageA.getByTestId('user-autocomplete-input').fill(emailB);
  await pageA.getByTestId('workspace-invite-btn').click();
  await expect(pageA.getByTestId('invite-email').filter({ hasText: emailB })).toBeVisible();
  await pageA.getByTestId('close-workspace-modal').click();

  await pageB.reload();
  await expectWorkspaceListed(pageB, wsName);
  // FIX-9: fetchCollectionsData applies whichever response lands last with
  // no staleness guard. Switching workspace before the mount effect's fetch
  // for B's own default workspace has settled lets the two race, and the
  // default's (empty) result can win and clobber "Sock WS"'s data. Wait for
  // the mount fetch to settle first so only one fetch is ever in flight.
  await expect(pageB.getByText(/no collections yet/i).or(pageB.getByTestId('node-container').first())).toBeVisible();
  await selectWorkspace(pageB, { label: wsName });
  await expect(pageB.getByTestId('node-Sock Collection')).toBeVisible();
  // The workspace switch's own fetchCollectionsData issues per-collection
  // folder/request fetches after the collections list itself resolves (and
  // React StrictMode double-invokes the effect in dev) — wait for that to
  // fully settle before counting, or this test would flag its own initial
  // load, not a socket-triggered refetch.
  await pageB.waitForLoadState('networkidle');

  // Only start counting once B has finished loading the workspace it just
  // switched into — everything before this point is legitimate initial-load
  // traffic, not what this test is about.
  const requestsAfterLoad: string[] = [];
  pageB.on('request', (req) => {
    const url = req.url();
    if (req.method() === 'GET' && (/\/collections(\?|$)/.test(url) || /\/collections\/[^/]+\/(folders|requests)$/.test(url) || /\/workspaces\/[^/]+\/tree$/.test(url))) {
      requestsAfterLoad.push(`${req.method()} ${url}`);
    }
  });

  await pageA.getByTestId('node-Sock Collection').dblclick();
  await pageA.getByTestId('inline-rename-input').fill('Renamed Sock Collection');
  await pageA.keyboard.press('Enter');

  await expect(pageB.getByTestId('node-Renamed Sock Collection')).toBeVisible({ timeout: 15000 });

  expect(requestsAfterLoad).toEqual([]);

  await contextA.close();
  await contextB.close();
});


test.describe('WebSocket Advanced Sync', () => {
  test('Folder rename and Global variables sync between users', async ({ browser }) => {
    const contextA = await browser.newContext();
    const contextB = await browser.newContext();
    
    const pageA = await contextA.newPage();
    const pageB = await contextB.newPage();
    
    const timestamp = Date.now();

    // 1. Register User B
    const emailB = await registerUser(pageB, 'userB', 'User B');
    
    // 2. Register User A
    const emailA = await registerUser(pageA, 'userA', 'User A');

    // 3. User A creates Workspace
    await openNewWorkspace(pageA);
    await pageA.getByTestId('prompt-input').fill(`WS_${timestamp}`);
    await pageA.getByTestId('prompt-submit').click();
    await expectWorkspaceListed(pageA, `WS_${timestamp}`);

    // 4. User A invites User B
    await pageA.getByTestId('workspace-settings-btn').click();
    await pageA.getByTestId('workspace-members-tab').click();
    await pageA.getByTestId('user-autocomplete-input').fill(emailB);
    await pageA.getByTestId('workspace-invite-btn').click();
    await expect(pageA.getByTestId('invite-email').filter({ hasText: emailB })).toBeVisible();
    await pageA.getByTestId('close-workspace-modal').click();

    // 5. User B switches to the workspace
    await pageB.reload();
    await expectWorkspaceListed(pageB, `WS_${timestamp}`);
    await selectWorkspace(pageB, { label: `WS_${timestamp}` });

    // 6. User A creates a Collection and Folder
    await pageA.getByTestId('new-collection-empty-btn').click();
    await pageA.getByTestId('prompt-input').fill('Sync Collection');
    await pageA.getByTestId('prompt-input').press('Enter');
    await expect(pageA.getByTestId('node-Sync Collection')).toBeVisible();

    await pageA.getByTestId('node-Sync Collection').hover();
    await pageA.locator('[data-testid="node-container"]', { has: pageA.getByTestId('node-Sync Collection') }).getByTestId('action-menu-btn').click();
    await pageA.getByTestId('action-menu-new-folder').click();
    await pageA.getByTestId('prompt-input').fill('Sync Folder');
    await pageA.getByTestId('prompt-input').press('Enter');
    
    await expect(pageA.getByTestId('node-Sync Folder')).toBeVisible();

    // 7. User B sees the folder
    await expect(pageB.getByTestId('node-Sync Collection')).toBeVisible({ timeout: 15000 });
    await pageB.getByTestId('node-Sync Collection').click();
    await expect(pageB.getByTestId('node-Sync Folder')).toBeVisible({ timeout: 15000 });

    // 8. User A renames the folder
    await pageA.getByTestId('node-Sync Folder').dblclick();
    await pageA.getByTestId('inline-rename-input').fill('Renamed Folder');
    await pageA.keyboard.press('Enter');

    // 9. User B sees renamed folder
    await expect(pageB.getByTestId('node-Renamed Folder')).toBeVisible({ timeout: 15000 });

    // 10. Global Variables Sync
    await pageA.getByTestId('tab-environments').click();
    await pageA.getByTestId('env-globals-btn').click();
    await pageA.getByTestId('add-env-var-btn').click();
    await pageA.getByTestId('env-var-key-0').fill('GlobalKey');
    await pageA.getByTestId('env-var-current-0').fill('GlobalVal');
    await pageA.getByTestId('env-save-btn').click();

    await pageB.getByTestId('tab-environments').click();
    await pageB.getByTestId('env-globals-btn').click();
    await expect(pageB.getByTestId('env-var-key-0')).toHaveValue('GlobalKey', { timeout: 15000 });
    await expect(pageB.getByTestId('env-var-current-0')).toHaveValue('GlobalVal', { timeout: 15000 });

    // Clean up
    await contextA.close();
    await contextB.close();
  });
});


/**
 * A move made by one user must show up for everyone else as a move, not a
 * copy. The socket reducers used to add the item to its new parent without
 * taking it out of the old one, so collaborators saw it in both places until
 * they reloaded.
 */
test('a request and a folder moved by a teammate appear once, in their new place', async ({ page, browser }) => {
  const ts = Date.now();
  // User B (the observer) uses the page; User A works through the API.
  const emailB = await registerUser(page, 'move_observer', 'Observer');
  const ctxA = await browser.newContext();
  const pageA = await ctxA.newPage();
  const emailA = await registerUser(pageA, 'move_actor', 'Actor');
  await ctxA.close();

  const a = await apiAs(emailA);
  const ws = await (await a.post('/api/workspaces', { data: { name: `Move WS ${ts}` } })).json();
  expect((await a.post(`/api/workspaces/${ws._id}/members`, { data: { email: emailB, role: 'editor' } })).status()).toBe(201);
  const col = await (await a.post(`/api/workspaces/${ws._id}/collections`, { data: { name: 'Move Col' } })).json();
  const from = await (await a.post(`/api/collections/${col._id}/folders`, { data: { name: 'From Folder' } })).json();
  const to = await (await a.post(`/api/collections/${col._id}/folders`, { data: { name: 'To Folder' } })).json();
  const sub = await (await a.post(`/api/collections/${col._id}/folders`, { data: { name: 'Sub Folder', parentFolderId: from._id } })).json();
  const req = await (await a.post(`/api/collections/${col._id}/requests`, { data: { name: 'Traveller', method: 'GET', url: 'https://move.example.test', folderId: from._id } })).json();

  await page.reload();
  await selectWorkspace(page, ws._id);
  await treeNode(page, 'Move Col').click();
  await treeNode(page, 'From Folder').click();
  await treeNode(page, 'To Folder').click();
  await expect(page.getByTestId('node-Traveller')).toHaveCount(1);
  await expect(page.getByTestId('node-Sub Folder')).toHaveCount(1);

  // Move the request; the observer sees it leave one folder and enter the other.
  expect((await a.put(`/api/requests/${req._id}`, { data: { folderId: to._id } })).status()).toBe(200);
  // The innermost subtree wrapper that holds the To Folder row (the
  // collection's wrapper contains it too, and comes first in the DOM).
  const toFolder = page.locator('div.select-none', { has: page.getByTestId('node-To Folder') }).last();
  await expect(toFolder.getByTestId('node-Traveller')).toBeVisible();
  await expect(page.getByTestId('node-Traveller')).toHaveCount(1);

  // Same for a folder.
  expect((await a.put(`/api/folders/${sub._id}`, { data: { parentFolderId: to._id } })).status()).toBe(200);
  await expect(toFolder.getByTestId('node-Sub Folder')).toBeVisible();
  await expect(page.getByTestId('node-Sub Folder')).toHaveCount(1);
  await a.dispose();
});


/** WSDL-REFRESH: a teammate's refresh reaches the other members live; an open tab with unsaved edits is not overwritten. */
test('a teammate refreshes the WSDL: toast, "Not in WSDL" badge, and a banner instead of overwriting unsaved edits', async ({ page, browser }) => {
  const ts = Date.now();
  const op = (name: string, action: string, msg: string) => ({ pt: `<wsdl:operation name="${name}"><wsdl:input message="q:${msg}"/></wsdl:operation>`, b: `<wsdl:operation name="${name}"><soap:operation soapAction="${action}"/><wsdl:input><soap:body use="literal"/></wsdl:input></wsdl:operation>` });
  const wsdl = (v2: boolean) => {
    const ops = [op('GetQuote', v2 ? 'urn:v2/GetQuote' : 'urn:GetQuote', 'QIn'), ...(v2 ? [] : [op('GetLegacy', 'urn:GetLegacy', 'LIn')])];
    return `<?xml version="1.0"?><wsdl:definitions xmlns:wsdl="http://schemas.xmlsoap.org/wsdl/" xmlns:soap="http://schemas.xmlsoap.org/wsdl/soap/" xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:q="urn:rq" targetNamespace="urn:rq" name="LiveSvc">
  <wsdl:types><xs:schema targetNamespace="urn:rq" elementFormDefault="qualified"><xs:element name="GetQuote"><xs:complexType><xs:sequence><xs:element name="symbol" type="xs:string"/>${v2 ? '<xs:element name="currency" type="xs:string" minOccurs="0"/>' : ''}</xs:sequence></xs:complexType></xs:element><xs:element name="Legacy" type="xs:string"/></xs:schema></wsdl:types>
  <wsdl:message name="QIn"><wsdl:part name="parameters" element="q:GetQuote"/></wsdl:message><wsdl:message name="LIn"><wsdl:part name="parameters" element="q:Legacy"/></wsdl:message>
  <wsdl:portType name="PT">${ops.map((x) => x.pt).join('')}</wsdl:portType>
  <wsdl:binding name="B" type="q:PT"><soap:binding style="document" transport="http://schemas.xmlsoap.org/soap/http"/>${ops.map((x) => x.b).join('')}</wsdl:binding>
  <wsdl:service name="LS"><wsdl:port name="LP" binding="q:B"><soap:address location="http://live.example.test/q"/></wsdl:port></wsdl:service></wsdl:definitions>`;
  };
  const emailB = await registerUser(page, 'refresh_observer', 'Observer');
  const ctxA = await browser.newContext();
  const pageA = await ctxA.newPage();
  const emailA = await registerUser(pageA, 'refresh_actor', 'Dana Refresh');
  await ctxA.close();
  const a = await apiAs(emailA);
  const ws = await (await a.post('/api/workspaces', { data: { name: `Refresh WS ${ts}` } })).json();
  expect((await a.post(`/api/workspaces/${ws._id}/members`, { data: { email: emailB, role: 'editor' } })).status()).toBe(201);
  const imp = await a.post('/api/import/wsdl', { data: { workspaceId: ws._id, main: 'f0', files: [{ id: 'f0', name: 'l.wsdl', content: wsdl(false) }] } });
  expect(imp.ok(), await imp.text()).toBeTruthy();
  const { schemaId } = await imp.json();

  await page.reload();
  await selectWorkspace(page, ws._id);
  await treeNode(page, 'LiveSvc').click();
  await treeNode(page, 'LS').click();
  await treeNode(page, 'LP').click();
  const loaded = page.waitForResponse((r) => /\/api\/requests\/[^/]+$/.test(r.url()) && r.request().method() === 'GET');
  await page.getByTestId('node-GetQuote').click();
  await loaded;
  await page.getByTestId('request-url-input').fill('http://live.example.test/local-edit');
  await page.waitForLoadState('networkidle');

  const p = await (await a.post(`/api/schemas/${schemaId}/refresh/preview`, { data: { main: 'f0', files: [{ id: 'f0', name: 'l.wsdl', content: wsdl(true) }] } })).json();
  const res = await a.post(`/api/schemas/${schemaId}/refresh/apply`, { data: { previewId: p.previewId, baseSha256: p.baseSha256, options: { removed: 'mark' } } });
  expect(res.status(), await res.text()).toBe(200);

  await expect(page.getByTestId('toast-info').filter({ hasText: 'Dana Refresh refreshed the LiveSvc WSDL' })).toBeVisible({ timeout: 15000 });
  await expect(treeNode(page, 'GetLegacy').getByTestId('request-not-in-wsdl')).toBeVisible();
  const banner = page.getByTestId('request-refreshed-banner');
  await expect(banner).toContainText('Dana Refresh');
  await expect(page.getByTestId('request-url-input')).toHaveValue('http://live.example.test/local-edit');
  await page.getByTestId('request-refreshed-reload').click();
  await expect(banner).toHaveCount(0);
  await expect(page.getByTestId('request-url-input')).toHaveValue('http://live.example.test/q');
  await page.getByTestId('req-tab-body').click();
  await expect(page.locator('.monaco-editor').first()).toContainText('currency');
  await a.dispose();
});

test.describe('Socket events coverage', () => {
  test('Cover all 13 event families via direct socket connection', async ({ request, baseURL }) => {
    // 1. Login as admin and get cookie
    // We will override baseURL for API calls
    const apiUrl = API_URL + '/api';
    let res = await request.post(`${apiUrl}/auth/login`, {
      data: { email: 'admin', password: 'admin123456' }
    });
    if (!res.ok()) {
      res = await request.post(`${apiUrl}/auth/login`, {
        data: { email: 'admin', password: 'admin123456' }
      });
    }
    if (!res.ok()) {
      throw new Error('Admin login failed: ' + await res.text());
    }
    // The login now sets several cookies (token + logged_in flag); send them back as one Cookie header.
    const cookieHeader = res.headersArray().filter(h => h.name.toLowerCase() === 'set-cookie').map(h => h.value.split(';')[0]).join('; ');
    
    // Get workspaces
    const wsRes = await request.get(`${apiUrl}/workspaces`, { headers: { Cookie: cookieHeader } });
    const wsList = await wsRes.json();
    const wsId = wsList[0]._id;
    
    // 2. Connect socket
    const socket = io(API_URL, {
      path: '/ws',
      extraHeaders: { Cookie: cookieHeader },
      transports: ['websocket']
    });

    await new Promise<void>(resolve => {
      socket.on('connect', () => {
        socket.emit('join:workspace', wsId);
        setTimeout(resolve, 500); // Give server time to check auth and join room
      });
    });

    const receivedEvents = new Set<string>();
    const expectedEvents = [
      'collection:created', 'collection:updated', 'collection:deleted',
      'folder:created', 'folder:updated', 'folder:deleted',
      'request:created', 'request:updated', 'request:deleted',
      'workspace:reordered',
      'environment:created', 'environment:updated', 'environment:deleted'
    ];

    expectedEvents.forEach(evt => {
      socket.on(evt, () => receivedEvents.add(evt));
    });

    // 3. Trigger events
    const headers = { Cookie: cookieHeader };
    // Create Environment
    let envRes = await request.post(`${apiUrl}/workspaces/${wsId}/environments`, { data: { name: 'E1' }, headers });
    const envId = (await envRes.json())._id;
    // Update Environment
    await request.put(`${apiUrl}/environments/${envId}`, { data: { name: 'E2' }, headers });
    // Delete Environment
    await request.delete(`${apiUrl}/environments/${envId}`, { headers });

    // Create Collection
    let colRes = await request.post(`${apiUrl}/workspaces/${wsId}/collections`, { data: { name: 'C1' }, headers });
    const colId = (await colRes.json())._id;
    // Update Collection
    await request.put(`${apiUrl}/collections/${colId}`, { data: { name: 'C2' }, headers });

    // Create Folder
    let folRes = await request.post(`${apiUrl}/collections/${colId}/folders`, { data: { name: 'F1' }, headers });
    const folId = (await folRes.json())._id;
    // Update Folder
    await request.put(`${apiUrl}/folders/${folId}`, { data: { name: 'F2' }, headers });

    // Create Request
    let reqRes = await request.post(`${apiUrl}/collections/${colId}/requests`, { data: { name: 'R1', method: 'GET', folderId: folId, url: 'https://example.com' }, headers });
    const reqId = (await reqRes.json())._id;
    // Update Request
    await request.put(`${apiUrl}/requests/${reqId}`, { data: { name: 'R2', method: 'POST' }, headers });
    
    // Reorder
    await request.put(`${apiUrl}/collections/reorder`, { 
      data: { type: 'request', items: [{ id: reqId, order: 1 }] }, headers 
    });

    // Delete Request
    await request.delete(`${apiUrl}/requests/${reqId}`, { headers });
    // Delete Folder
    await request.delete(`${apiUrl}/folders/${folId}`, { headers });
    // Delete Collection
    await request.delete(`${apiUrl}/collections/${colId}`, { headers });

    // 4. Wait a bit for events to arrive
    await new Promise(r => setTimeout(r, 1000));
    socket.disconnect();

    console.log('receivedEvents:', Array.from(receivedEvents));

    // 5. Assert all expected events were received
    for (const evt of expectedEvents) {
      expect(receivedEvents.has(evt), `Expected socket to receive event: ${evt}`).toBeTruthy();
    }
  });
});

test('[SEC-L3] presence shows the sender as the server knows them, not the identity the client claims', async () => {
  const { request: pwRequest } = await import('@playwright/test');
  const { registerApi } = await import('../fixtures');
  const mk = async (prefix: string) => {
    const ctx = await pwRequest.newContext({ baseURL: API_URL, extraHTTPHeaders: { 'X-Forwarded-For': `10.${160 + Math.floor(Math.random() * 40)}.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250) + 1}` } });
    const email = `${prefix}_${Date.now()}_${Math.floor(Math.random() * 1e5)}@example.com`;
    expect((await registerApi(ctx, { name: `${prefix} user`, email, password: 'password123' })).status()).toBe(201);
    const login = await ctx.post('/api/auth/login', { data: { email, password: 'password123' } });
    expect(login.ok()).toBeTruthy();
    const cookie = login.headersArray().filter(h => h.name.toLowerCase() === 'set-cookie').map(h => h.value.split(';')[0]).join('; ');
    const me = await (await ctx.get('/api/auth/me')).json();
    return { ctx, email, cookie, id: String(me.user?.id ?? me.user?._id ?? me.id ?? me._id) };
  };
  const owner = await mk('l3o');
  const viewer = await mk('l3v');
  const ws = await (await owner.ctx.post('/api/workspaces', { data: { name: `L3 ${Date.now()}` } })).json();
  const wsId: string = ws.id ?? ws._id;
  expect((await owner.ctx.post(`/api/workspaces/${wsId}/members`, { data: { email: viewer.email, role: 'viewer' } })).status()).toBe(201);
  await viewer.ctx.get('/api/workspaces'); // the pending invite becomes a membership

  const connect = (cookie: string) => io(API_URL, { path: '/ws', extraHeaders: { Cookie: cookie }, transports: ['websocket'], reconnection: false });
  const a = connect(owner.cookie);
  const b = connect(viewer.cookie);
  try {
    await Promise.all([a, b].map(s => new Promise<void>(r => s.on('connect', () => r()))));
    a.emit('join:workspace', wsId);
    b.emit('join:workspace', wsId);
    await new Promise(r => setTimeout(r, 700));
    const got = new Promise<any>(resolve => a.on('presence:open', resolve));
    b.emit('presence:open', { workspaceId: wsId, requestId: 'req-l3', user: { id: owner.id, name: 'Owner (spoofed)', email: 'ceo@corp.test' } });
    const payload = await Promise.race([got, new Promise(r => setTimeout(() => r(null), 3000))]) as any;
    expect(payload, 'presence relayed').toMatchObject({ requestId: 'req-l3' });
    expect(payload.user?.id).toBe(viewer.id);
    expect(JSON.stringify(payload)).not.toContain('spoofed');
    expect(JSON.stringify(payload)).not.toContain('ceo@corp.test');
  } finally {
    a.close(); b.close();
  }
});

// RT-M2: SocketSync's effect depended on the activeWorkspace object, so a
// rename (workspace:updated -> new object) tore the socket down, reconnected
// and reloaded the whole tree on every member's tab.
test('[RT-M2] a workspace rename does not reconnect the socket or reload the tree', async ({ page }) => {
  const email = await registerUser(page, 'rtm2', 'RT M2');
  await page.waitForLoadState('networkidle');
  const wsId = await activeWorkspaceId(page);

  const sockets: string[] = [];
  const treeLoads: string[] = [];
  page.on('websocket', (ws) => { if (/\/ws\//.test(ws.url())) sockets.push(ws.url()); });
  page.on('request', (req) => { if (req.method() === 'GET' && /\/workspaces\/[^/]+\/tree/.test(req.url())) treeLoads.push(req.url()); });

  const api = await apiAs(email);
  const res = await api.put(`${API_URL}/api/workspaces/${wsId}`, { data: { name: 'Renamed RT M2' } });
  expect(res.ok()).toBeTruthy();
  await expect(page.getByTestId('workspace-select')).toContainText('Renamed RT M2', { timeout: 15000 });
  await page.waitForTimeout(1500);

  expect(sockets).toEqual([]);
  expect(treeLoads).toEqual([]);
});

// RT-M3: a reconnect only reloaded the tree. Environments and the open clean
// tabs changed while the socket was down stayed stale (and unsaved edits must
// never be overwritten).
test('[RT-M3] after a reconnect environments and clean open tabs are refreshed, dirty tabs are kept', async ({ page }) => {
  // Proxy the app's own socket so the test can drop its events and then cut it,
  // which makes socket.io reconnect (a mocked network-offline does not close it).
  let down = false;
  let live: { page: any; server: any } | null = null;
  await page.routeWebSocket(/\/ws\/\?EIO=/, (ws) => {
    const server = ws.connectToServer();
    server.onMessage((m) => { if (!down) ws.send(m); });
    ws.onMessage((m) => server.send(m));
    live = { page: ws, server };
  });
  await registerUser(page, 'rtm3', 'RT M3');
  const ws = (await (await page.request.get('/api/workspaces')).json()).find((w: any) => w.isPersonal);
  const wsId = ws.id ?? ws._id;
  const col = await (await page.request.post(`/api/workspaces/${wsId}/collections`, { data: { name: 'M3Col' } })).json();
  const colId = col.id ?? col._id;
  const mk = async (name: string) => (await (await page.request.post(`/api/collections/${colId}/requests`, { data: { name, method: 'GET', url: `http://localhost/${name}-one` } })).json());
  const clean = await mk('M3Clean');
  const dirty = await mk('M3Dirty');
  await page.reload();
  await page.getByTestId('node-M3Col').click();
  for (const n of ['M3Clean', 'M3Dirty']) {
    const loaded = page.waitForResponse((r) => /\/api\/requests\/[^/]+$/.test(r.url()) && r.request().method() === 'GET');
    await page.getByTestId(`node-${n}`).click();
    await loaded;
  }
  // The Dirty tab is active: make a local edit, then focus the clean tab.
  await page.getByTestId('request-url-input').fill('http://localhost/local-edit');
  await page.getByTestId('node-M3Clean').click();
  await expect(page.getByTestId('request-url-input')).toHaveValue('http://localhost/M3Clean-one');
  await page.waitForLoadState('networkidle');

  // Socket down; changes happen meanwhile.
  down = true;
  expect((await page.request.put(`/api/requests/${clean.id ?? clean._id}`, { data: { url: 'http://localhost/M3Clean-two' } })).ok()).toBeTruthy();
  expect((await page.request.put(`/api/requests/${dirty.id ?? dirty._id}`, { data: { url: 'http://localhost/remote-dirty' } })).ok()).toBeTruthy();
  expect((await page.request.post(`/api/workspaces/${wsId}/environments`, { data: { name: 'M3 Offline Env', variables: [] } })).ok()).toBeTruthy();
  down = false;
  live!.server.close();
  live!.page.close();

  await expect(page.getByTestId('request-url-input')).toHaveValue('http://localhost/M3Clean-two', { timeout: 20000 });
  await page.getByTestId('env-select').click();
  await expect(page.getByTestId('env-select-list').getByText('M3 Offline Env', { exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  // The unsaved edit survives the reconnect.
  await page.getByTestId('node-M3Dirty').click();
  await expect(page.getByTestId('request-url-input')).toHaveValue('http://localhost/local-edit');
});
