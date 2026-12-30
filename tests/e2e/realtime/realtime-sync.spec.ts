import { test, expect, API_URL, registerApi, type Page } from '../fixtures';
import { request as pwRequest } from '@playwright/test';
import { selectWorkspace, expectWorkspaceListed, registerUser, apiAs, treeNode, activeWorkspaceId, openNewWorkspace, pickOption, createCollectionUi, addViaMenu, startNewRequest, loginUi, expandNode, openNodeMenu, openEmailForm, acceptInvites, expectToast } from '../helpers';
import { io } from 'socket.io-client';
import { createHash } from 'crypto';
import { mockServer, scene, envVar } from '../scene';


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
  // The row is pending until the invitee accepts (security plan L13); they do so through the API below.
  await expect(pageA.getByTestId('invite-email').filter({ hasText: emailB }).or(pageA.getByTestId('member-email').filter({ hasText: emailB })).first()).toBeVisible();
  await acceptInvites(pageB.request);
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

  await openNodeMenu(pageA, 'Sock Collection');
  await pageA.getByTestId('action-menu-rename').click();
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
    // The row is pending until the invitee accepts (security plan L13); they do so through the API below.
    await expect(pageA.getByTestId('invite-email').filter({ hasText: emailB }).or(pageA.getByTestId('member-email').filter({ hasText: emailB })).first()).toBeVisible();
    await acceptInvites(pageB.request);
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
    await openNodeMenu(pageA, 'Sync Folder');
    await pageA.getByTestId('action-menu-rename').click();
    await pageA.getByTestId('inline-rename-input').fill('Renamed Folder');
    await pageA.keyboard.press('Enter');

    // 9. User B sees renamed folder
    await expect(pageB.getByTestId('node-Renamed Folder')).toBeVisible({ timeout: 15000 });

    // 10. Global Variables Sync
    await pageA.getByTestId('tab-environments').click();
    await pageA.getByTestId('env-globals-btn').click();
    await pageA.getByTestId('add-env-var-btn').click();
    await pageA.getByTestId('add-var-text').click();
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
  await acceptInvites(page.request);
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


// Alice has a request of a team workspace open in her tab; Bob (an editor there) can save it from his own session.
async function openTeamRequest(page: Page, prefix: string) {
  await registerUser(page, `${prefix}a`, 'Alice Editor');
  const bobEmail = `${prefix}b_${Date.now()}_${Math.floor(Math.random() * 1e5)}@example.com`;
  expect((await registerApi(await pwRequest.newContext({ baseURL: API_URL }), { name: 'Bob Editor', email: bobEmail, password: 'password123' })).ok()).toBeTruthy();
  const ws = await (await page.request.post('/api/workspaces', { data: { name: `Team ${prefix} ${Date.now()}` } })).json();
  const wsId = ws.id ?? ws._id;
  expect((await page.request.post(`/api/workspaces/${wsId}/members`, { data: { email: bobEmail, role: 'editor' } })).ok()).toBeTruthy();
  await acceptInvites(await apiAs(bobEmail));
  const col = await (await page.request.post(`/api/workspaces/${wsId}/collections`, { data: { name: 'Col26' } })).json();
  const created = await (await page.request.post(`/api/collections/${col.id ?? col._id}/requests`, { data: { name: 'Req26', method: 'GET', url: 'https://mock.test/a' } })).json();
  await page.reload();
  await selectWorkspace(page, wsId);
  await page.getByTestId('node-Col26').click();
  const loaded = page.waitForResponse(r => /\/api\/requests\/[^/]+$/.test(r.url()) && r.request().method() === 'GET');
  await page.getByTestId('node-Req26').click();
  await loaded;
  return { id: (created.id ?? created._id) as string, bob: await apiAs(bobEmail) };
}

// EXPLORE-R3-MOVE-TAB: a teammate's move left the open tab's breadcrumb and "Bulk edit … in" label on the old path until reload.
test('[EXPLORE-R3-MOVE-TAB] a request or folder moved by a teammate updates the open tab breadcrumb and Bulk edit label', async ({ page }) => {
  const { id, bob } = await openTeamRequest(page, 'movetab');
  const open = await (await bob.get(`/api/requests/${id}`)).json();
  const dest = await (await bob.post(`/api/collections/${open.collectionId}/folders`, { data: { name: 'DestFolder' } })).json();
  const outer = await (await bob.post(`/api/collections/${open.collectionId}/folders`, { data: { name: 'OuterFolder' } })).json();
  await expect(page.getByTestId('node-OuterFolder')).toBeVisible();
  const crumb = page.getByTestId('request-breadcrumb');
  await expect(crumb).not.toContainText('DestFolder');

  expect((await bob.put(`/api/requests/${id}`, { data: { folderId: dest._id } })).ok()).toBeTruthy();
  await expect(crumb).toContainText('DestFolder');
  await expect(page.getByTestId('bulk-edit-link')).toContainText('in DestFolder');

  expect((await bob.put(`/api/folders/${dest._id}`, { data: { parentFolderId: outer._id } })).ok()).toBeTruthy();
  await expect(crumb).toContainText(/OuterFolder.*DestFolder/);
  await bob.dispose();
});

// EXPLORE-R3-TRASH-LIVE: an open Recycle bin did not show a teammate's delete or restore until it was reopened.
test('[EXPLORE-R3-TRASH-LIVE] the open Recycle bin shows a teammate delete and restore live', async ({ page }) => {
  const { id, bob } = await openTeamRequest(page, 'trashlive');
  const wsId = await activeWorkspaceId(page);
  await page.getByTestId('recycle-bin-btn').click();
  const bin = page.getByRole('dialog', { name: 'Recycle bin' });
  await expect(bin.getByText('The recycle bin is empty')).toBeVisible();

  // The bin keeps collections only (BIN-COLLECTIONS-ONLY): a teammate's collection delete is the one that shows up.
  const { collectionId } = await (await bob.get(`/api/requests/${id}`)).json();
  expect((await bob.delete(`/api/collections/${collectionId}`)).ok()).toBeTruthy();
  await expect(bin.getByTestId('trash-entry').filter({ hasText: 'Col26' })).toBeVisible();

  const [entry] = await (await bob.get(`/api/workspaces/${wsId}/trash`)).json();
  expect((await bob.post(`/api/workspaces/${wsId}/trash/${entry._id}/restore`, { data: {} })).ok()).toBeTruthy();
  await expect(bin.getByText('The recycle bin is empty')).toBeVisible();
  await bob.dispose();
});

/** FILE-VARS: a file variable saved by a teammate shows up live, and the event carries its description only. */
test('[FILE-VARS] a teammate adds a file variable: the open editor shows it, and the socket event has no file content', async ({ page, browser }) => {
  const ts = Date.now();
  // What the observer's sockets receive (registered before the app connects).
  const frames: string[] = [];
  page.on('websocket', (ws) => ws.on('framereceived', (f) => frames.push(String(f.payload))));
  page.on('response', (r) => { if (r.url().includes('/socket.io/')) r.text().then((t) => frames.push(t)).catch(() => {}); }); // before the upgrade to a websocket
  const emailB = await registerUser(page, 'file_observer', 'Observer');
  const ctxA = await browser.newContext();
  const pageA = await ctxA.newPage();
  const emailA = await registerUser(pageA, 'file_actor', 'Actor');
  await ctxA.close();

  const a = await apiAs(emailA);
  const ws = await (await a.post('/api/workspaces', { data: { name: `File WS ${ts}` } })).json();
  expect((await a.post(`/api/workspaces/${ws._id}/members`, { data: { email: emailB, role: 'editor' } })).status()).toBe(201);
  await acceptInvites(page.request);
  await page.reload();
  await selectWorkspace(page, ws._id);
  await page.getByTestId('tab-environments').click();
  await page.getByTestId('env-globals-btn').click();
  await expect(page.getByTestId('env-save-help')).toBeVisible();

  // The actor uploads the bytes and saves the variable (what the editor does).
  const content = 'SECRET-FILE-CONTENT-' + 'x'.repeat(2000);
  const sha256 = createHash('sha256').update(content).digest('hex');
  expect((await a.put(`/api/workspaces/${ws._id}/files/${sha256}`, { data: Buffer.from(content), headers: { 'Content-Type': 'application/octet-stream', 'X-File-Type': 'text/plain' } })).ok()).toBeTruthy();
  expect((await a.patch(`/api/workspaces/${ws._id}/global-environment/variables`, { data: { key: 'terms', set: { key: 'terms', enabled: true, file: { sha256, name: 'terms.txt', contentType: 'text/plain', mode: 'asis' } } } })).ok()).toBeTruthy();

  const row = page.getByTestId('env-file-row-terms');
  await expect(row).toContainText('terms.txt', { timeout: 15000 });
  await expect(row.getByTestId('var-size')).toHaveText('2 KB');
  await expect(row.getByTestId('var-sha')).toHaveText(`sha ${sha256.slice(0, 8)}`);
  await expect(row.locator('[aria-pressed="true"]')).toHaveText('as is');
  await expect(page.getByTestId('conflict-indicator')).toHaveCount(0);

  const event = frames.find((f) => f.includes('environment:updated') && f.includes('terms.txt'));
  expect(event, 'the environment:updated event').toBeTruthy();
  expect(event).toContain(sha256);
  expect(frames.join('\n')).not.toContain('SECRET-FILE-CONTENT');
  expect(frames.join('\n')).not.toContain(Buffer.from(content).toString('base64').slice(0, 40));

  // Removed by the teammate: gone here too.
  expect((await a.patch(`/api/workspaces/${ws._id}/global-environment/variables`, { data: { key: 'terms', remove: true } })).ok()).toBeTruthy();
  await expect(row).toHaveCount(0, { timeout: 15000 });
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
  await acceptInvites(page.request);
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

/** Find and replace by a teammate: a clean tab follows, a tab with unsaved edits gets a banner, one toast. */
test('a teammate find and replace: toast, clean tab updates, banner instead of overwriting unsaved edits', async ({ page, browser }) => {
  const emailB = await registerUser(page, 'fr_observer', 'Observer');
  const ctxA = await browser.newContext();
  const emailA = await registerUser(await ctxA.newPage(), 'fr_actor', 'Dana Replace');
  await ctxA.close();
  const a = await apiAs(emailA);
  const ws = await (await a.post('/api/workspaces', { data: { name: `FR WS ${Date.now()}` } })).json();
  expect((await a.post(`/api/workspaces/${ws._id}/members`, { data: { email: emailB, role: 'editor' } })).status()).toBe(201);
  await acceptInvites(page.request);
  const col = await (await a.post(`/api/workspaces/${ws._id}/collections`, { data: { name: 'LiveFR' } })).json();
  for (const name of ['CleanOne', 'DirtyOne']) {
    await a.post(`/api/collections/${col._id}/requests`, { data: { name, method: 'GET', url: `http://old.example.test/${name}` } });
  }

  await page.reload();
  await selectWorkspace(page, ws._id);
  await page.getByTestId('node-LiveFR').click();
  for (const name of ['CleanOne', 'DirtyOne']) {
    const loaded = page.waitForResponse((r) => /\/api\/requests\/[^/]+$/.test(r.url()) && r.request().method() === 'GET');
    await page.getByTestId(`node-${name}`).click();
    await loaded;
  }
  await page.getByTestId('request-url-input').fill('http://old.example.test/local-edit');
  await page.waitForLoadState('networkidle');

  const preview = await (await a.post(`/api/collections/${col._id}/find-replace/preview`, { data: { target: 'url', op: { kind: 'text', find: 'old.example', replace: 'new.example', matchCase: false, wholeWord: false, regex: false } } })).json();
  const res = await a.post(`/api/collections/${col._id}/find-replace/apply`, { data: { previewId: preview.previewId } });
  expect(res.status(), await res.text()).toBe(200);

  await expect(page.getByTestId('toast-info').filter({ hasText: 'Dana Replace replaced 2 matches in LiveFR' })).toBeVisible({ timeout: 15000 });
  const banner = page.getByTestId('bulk-replace-banner');
  await expect(banner).toContainText('Find and replace changed this request.');
  await expect(page.getByTestId('request-url-input')).toHaveValue('http://old.example.test/local-edit');
  await banner.getByRole('button', { name: 'Load new version' }).click();
  await expect(banner).toHaveCount(0);
  await expect(page.getByTestId('request-url-input')).toHaveValue('http://new.example.test/DirtyOne');
  await page.getByTestId('node-CleanOne').click();
  await expect(page.getByTestId('request-url-input')).toHaveValue('http://new.example.test/CleanOne');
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
    // Delete collection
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
  await acceptInvites(viewer.ctx);
  // Presence goes to the people who can open the request's collection, so it names a real request.
  const col = await (await owner.ctx.post(`/api/workspaces/${wsId}/collections`, { data: { name: 'L3' } })).json();
  const made = await (await owner.ctx.post(`/api/collections/${col._id ?? col.id}/requests`, { data: { name: 'r', method: 'GET', url: 'http://x.test' } })).json();
  const requestId = (made._id ?? made.id) as string;

  const connect = (cookie: string) => io(API_URL, { path: '/ws', extraHeaders: { Cookie: cookie }, transports: ['websocket'], reconnection: false });
  const a = connect(owner.cookie);
  const b = connect(viewer.cookie);
  try {
    await Promise.all([a, b].map(s => new Promise<void>(r => s.on('connect', () => r()))));
    a.emit('join:workspace', wsId);
    b.emit('join:workspace', wsId);
    await new Promise(r => setTimeout(r, 700));
    const got = new Promise<any>(resolve => a.on('presence:open', resolve));
    b.emit('presence:open', { workspaceId: wsId, requestId, user: { id: owner.id, name: 'Owner (spoofed)', email: 'ceo@corp.test' } });
    const payload = await Promise.race([got, new Promise(r => setTimeout(() => r(null), 3000))]) as any;
    expect(payload, 'presence relayed').toMatchObject({ requestId });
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

// FOCUS-TREE: every window focus (back from DevTools, a click into the page before Send) reloaded the whole tree.
test('[FOCUS-TREE] coming back to the window after a short switch does not reload the tree', async ({ page }) => {
  await registerUser(page, 'focustree', 'Focus Tree');
  await page.waitForLoadState('networkidle');
  const treeLoads: string[] = [];
  page.on('request', (req) => { if (req.method() === 'GET' && /\/workspaces\/[^/]+\/tree/.test(req.url())) treeLoads.push(req.url()); });

  await page.evaluate(() => { window.dispatchEvent(new Event('blur')); window.dispatchEvent(new Event('focus')); });
  await page.waitForTimeout(1500);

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

// BUG-1: the reconnect refresh read the Globals from the environments list, which never holds them, and nulled them.
test('[BUG-1] global variables survive a socket reconnect', async ({ page }) => {
  const seen = await mockServer(page);
  let live: { page: any; server: any } | null = null;
  await page.routeWebSocket(/\/ws\/\?EIO=/, (ws) => {
    const server = ws.connectToServer();
    live = { page: ws, server };
  });
  const { wsId } = await scene(page, { url: 'https://mock.test/x?g={{gk}}' });
  expect((await page.request.put(`/api/workspaces/${wsId}/global-environment`, { data: { variables: [envVar('gk', 'gv')] }, headers: { origin: new URL(page.url()).origin } })).ok()).toBeTruthy();
  await page.reload();
  await expandNode(page, 'Col');
  await page.getByTestId('node-Req').click();
  await page.waitForLoadState('networkidle');

  const refreshed = page.waitForResponse((r) => /\/environments$/.test(r.url()), { timeout: 20000 });
  live!.server.close();
  live!.page.close();
  await refreshed;
  await page.waitForTimeout(500); // the store takes the answer

  await page.getByTestId('request-send-btn').click();
  await expect.poll(() => seen.map((r) => r.url)).toEqual(['https://mock.test/x?g=gv']);
});

// BUG-3: SocketSync looked for a tab by tabId === request id; a tab saved from "New request" keeps its random tabId.
test('[BUG-3] a tab saved from New request receives live updates', async ({ page }) => {
  await registerUser(page, 'bug3', 'Bug Three');
  await createCollectionUi(page, 'B3Col');
  await page.getByTestId('new-tab-btn').click();
  await page.getByTestId('request-url-input').fill('https://mock.test/mine');
  await page.getByTestId('request-save-btn').click();
  const created = page.waitForResponse((r) => /\/requests$/.test(r.url()) && r.request().method() === 'POST');
  await page.getByTestId('save-req-name-input').fill('B3Req');
  await page.getByTestId('save-req-submit-btn').locator('xpath=ancestor::form').getByRole('button', { name: 'B3Col', exact: true }).click(); // nothing is preselected (EXPLORE-R3-SAVEPICK)
  await page.getByTestId('save-req-submit-btn').click();
  const saved = await (await created).json();
  await expect(page.getByTestId('dirty-indicator')).toHaveCount(0);

  // Another session saves it (no client-session header).
  expect((await page.request.put(`/api/requests/${saved._id}`, { data: { url: 'https://mock.test/theirs' }, headers: { origin: new URL(page.url()).origin } })).ok()).toBeTruthy();
  await expect(page.getByTestId('request-url-input')).toHaveValue('https://mock.test/theirs');
});

test.describe("realtime-conflict", () => {
test.describe('Conflict Resolution', () => {
  test('User B gets overwrite prompt when saving an outdated request', async ({ browser }) => {
    const contextA = await browser.newContext();
    const contextB = await browser.newContext();
    
    const pageA = await contextA.newPage();
    const pageB = await contextB.newPage();
    
    const timestamp = Date.now();

    // 1. Register User B
    const emailB = await registerUser(pageB, 'userB', 'User B');
    
    // 2. Register User A
    const emailA = await registerUser(pageA, 'userA', 'User A');

    // 3. User A creates Workspace (custom in-app modal, not a native dialog)
    await openNewWorkspace(pageA);
    await pageA.getByTestId('prompt-input').fill(`WS_${timestamp}`);
    await pageA.getByTestId('prompt-submit').click();
    await expectWorkspaceListed(pageA, `WS_${timestamp}`);

    // 4. User A invites User B
    await pageA.getByTestId('workspace-settings-btn').click();
    await pageA.getByTestId('workspace-members-tab').click();
    await pageA.getByTestId('user-autocomplete-input').fill(emailB);
    // Invite role defaults to 'viewer' — User B needs to edit and save the
    // request later in this test, which a viewer can't do.
    await pickOption(pageA, 'workspace-invite-role', { value: 'editor' });
    await pageA.getByTestId('workspace-invite-btn').click();
    // The row is pending until the invitee accepts (security plan L13); they do so through the API below.
    await expect(pageA.getByTestId('invite-email').filter({ hasText: emailB }).or(pageA.getByTestId('member-email').filter({ hasText: emailB })).first()).toBeVisible();
    await acceptInvites(pageB.request);
    await pageA.getByTestId('close-workspace-modal').click();

    // 5. User B switches to the workspace
    await pageB.reload();
    await expectWorkspaceListed(pageB, `WS_${timestamp}`);
    await selectWorkspace(pageB, { label: `WS_${timestamp}` });

    // 6. User A creates and saves a request. The save modal can't create a
    // collection itself (its "Save to..." list is just "No collections
    // found." when empty and the submit button stays disabled) — the
    // collection has to exist first, created the same way collection.spec.ts
    // does it: via the sidebar's own new-collection flow.
    await pageA.getByTestId('new-collection-empty-btn').click();
    await pageA.getByTestId('prompt-input').fill('Conflict Collection');
    await pageA.getByTestId('prompt-input').press('Enter');
    await expect(pageA.getByTestId('node-Conflict Collection')).toBeVisible();

    await pageA.getByTestId('new-tab-btn').click();
    await pageA.getByTestId('request-url-input').fill('https://httpbin.org/get');
    await pageA.getByTestId('request-save-btn').click();
    await pageA.getByTestId('save-req-name-input').fill('Conflict Request');
    await pageA.getByTestId('save-req-submit-btn').locator('xpath=ancestor::form').getByRole('button', { name: 'Conflict Collection', exact: true }).click(); // nothing is preselected (EXPLORE-R3-SAVEPICK)
    await pageA.getByTestId('save-req-submit-btn').click();

    // 7. User B opens the request. The collection socket-synced in collapsed
    // (a freshly-loaded page starts every collection closed), so it has to
    // be expanded before its child request is in the DOM at all.
    await expect(pageB.getByTestId('node-Conflict Collection')).toBeVisible({ timeout: 15000 });
    await pageB.getByTestId('node-Conflict Collection').click();
    await expect(pageB.getByTestId('node-Conflict Request')).toBeVisible({ timeout: 15000 });
    // Clicking the node applies a fallback (no updatedAt) instantly, then a
    // background GET /requests/:id fills in updatedAt — conflict detection
    // compares updatedAt, so it silently no-ops if that fetch hasn't landed
    // yet when User A's edit arrives. Wait for it explicitly.
    const fullRequestLoaded = pageB.waitForResponse(resp =>
      /\/api\/requests\/[^/]+$/.test(resp.url()) && resp.request().method() === 'GET'
    );
    await pageB.getByTestId('node-Conflict Request').click();
    await fullRequestLoaded;
    // Sidebar panel switches (tab-environments, tab-history) also match this
    // prefix but carry role="tab" — the request tabs don't.
    await expect(pageB.locator('[data-testid^="tab-"]:not([role="tab"])')).toContainText('Conflict Request');

    // 7b. User B has unsaved local edits - only then is a newer server version a conflict (otherwise it is applied silently).
    await pageB.getByTestId('request-url-input').fill('https://httpbin.org/local-edit');

    // 8. User A edits the request and saves
    await pageA.getByTestId('request-url-input').fill('https://httpbin.org/post');
    await pageA.getByTestId('request-save-btn').click();

    // 9. Wait for User B to receive the socket update and show conflict
    await expect(pageB.getByTestId('conflict-indicator')).toBeVisible({ timeout: 15000 });
    
    // 10. User B edits their version, tries to save. The conflict prompt is
    // a custom in-app modal (ConfirmModal), not a native browser dialog.
    await pageB.getByTestId('request-url-input').fill('https://httpbin.org/put');
    await pageB.getByTestId('request-save-btn').click();

    await expect(pageB.locator('#confirm-modal-description')).toContainText('newer version of this request exists');
    await pageB.getByTestId('confirm-cancel-btn').click();

    // Clean up
    await contextA.close();
    await contextB.close();
  });
});



// QA-26 / QA-39: the conflict dialog must say who updated the request and when.
test('[QA-26] conflict dialog names the other editor and when they saved', async ({ page }) => {
  const { id, bob } = await openTeamRequest(page, 'qa26');
  // Local edits first so the tab is dirty when the teammate's change arrives
  await page.getByTestId('request-url-input').fill('https://mock.test/local');
  expect((await bob.put(`/api/requests/${id}`, { data: { url: 'https://mock.test/elsewhere' } })).ok()).toBeTruthy();
  await expect(page.getByTestId('conflict-indicator')).toBeVisible({ timeout: 15000 });

  await page.getByTestId('request-save-btn').click();
  const msg = page.locator('#confirm-modal-description');
  await expect(msg).toContainText('updated by Bob Editor');
  await expect(msg).toContainText('last saved');
  await expect(msg).not.toContainText('Alice Editor');
});

// CONFLICT-SESSION: the client session of this browser profile (one id in localStorage, sent as X-Client-Session).
const sessionHeader = async (page: Page) => ({ 'X-Client-Session': (await page.evaluate(() => localStorage.getItem('reqspace-client-session'))) ?? 'none' });

// CONFLICT-SESSION (owner decision): a newer version saved by this same browser profile / app (another window or tab
// of it) is never a conflict: no conflict icon, no dialog, the save goes through (last write wins).
test('a newer version saved from another window of the same session is not a conflict', async ({ page }) => {
  const { id } = await openTeamRequest(page, 'ownwin');
  await page.getByTestId('request-url-input').fill('https://mock.test/this-window');
  // Another window of the same browser profile saves: same user, same client session.
  expect((await page.request.put(`/api/requests/${id}`, { data: { url: 'https://mock.test/other-window' }, headers: await sessionHeader(page) })).ok()).toBeTruthy();
  await page.waitForTimeout(1500); // the socket event has arrived
  await expect(page.getByTestId('conflict-indicator')).toHaveCount(0);

  await page.getByTestId('request-save-btn').click();
  await expect.poll(async () => (await (await page.request.get(`/api/requests/${id}`)).json()).url).toBe('https://mock.test/this-window');
  await expect(page.getByText('Conflict detected')).toHaveCount(0);
  await expect(page.getByTestId('dirty-indicator')).toHaveCount(0);
});

// ...but the same user in another session (the Electron app, another device or browser) still conflicts, live and on save.
test('a newer version saved by the same user in another session is a conflict', async ({ page, browser }) => {
  const email = await registerUser(page, 'othersess', 'Sam Two');
  await createCollectionUi(page, 'OsCol');
  await addViaMenu(page, 'OsCol', 'new-request', 'OsReq');
  await treeNode(page, 'OsReq').click();
  const ctx2 = await browser.newContext();
  const page2 = await ctx2.newPage();
  await loginUi(page2, email);
  await expect(page2.getByTestId('node-OsCol')).toBeVisible();
  if (!(await page2.getByTestId('node-OsReq').isVisible())) await page2.getByTestId('node-OsCol').click();
  await treeNode(page2, 'OsReq').click();

  await page.getByTestId('request-url-input').fill('https://mock.test/device-1');
  await page2.getByTestId('request-url-input').fill('https://mock.test/device-2');
  await page2.getByTestId('request-save-btn').click();
  await expect(page2.getByTestId('dirty-indicator')).toHaveCount(0);

  await expect(page.getByTestId('conflict-indicator')).toBeVisible({ timeout: 15000 });
  // CONFLICT-UX P2c: it was this user, from another session: say so instead of naming them like a teammate.
  const you = 'you in another browser, the desktop app or another device';
  await expect(page.getByTestId('conflict-banner')).toContainText(`A newer version was saved by ${you}`);
  await page.getByTestId('request-save-btn').click();
  await expect(page.getByText('Conflict detected')).toBeVisible();
  await expect(page.locator('#confirm-modal-description')).toContainText(`updated by ${you}`);
  await ctx2.close();
});

// CONFLICT-UX P2b: a conflicted tab can always recover: a banner names who saved and offers the server version; the
// conflict dialog offers it too; both ask before discarding local edits. Getting the buffer back to the server version
// clears the mark.
test('a teammate saves under my edits: the banner names them and Load server version discards my edits after a confirm', async ({ page }) => {
  const { id, bob } = await openTeamRequest(page, 'cuxbanner');
  await page.getByTestId('request-url-input').fill('https://mock.test/local');
  expect((await bob.put(`/api/requests/${id}`, { data: { url: 'https://mock.test/elsewhere' } })).ok()).toBeTruthy();
  const banner = page.getByTestId('conflict-banner');
  await expect(banner).toContainText('A newer version was saved by Bob Editor', { timeout: 15000 });
  await banner.getByTestId('conflict-banner-load').click();
  await expect(page.locator('#confirm-modal-description')).toContainText('unsaved edits');
  await page.getByTestId('confirm-btn').click();
  await expect(page.getByTestId('request-url-input')).toHaveValue('https://mock.test/elsewhere');
  await expect(page.getByTestId('conflict-indicator')).toHaveCount(0);
  await expect(page.getByTestId('dirty-indicator')).toHaveCount(0);
  await expect(banner).toHaveCount(0);
  // The tab is based on the server version now: the next save is not a conflict.
  await page.getByTestId('request-url-input').fill('https://mock.test/after-load');
  await page.getByTestId('request-save-btn').click();
  await expect.poll(async () => (await (await page.request.get(`/api/requests/${id}`)).json()).url).toBe('https://mock.test/after-load');
  await expect(page.getByText('Conflict detected')).toHaveCount(0);
});

test('the conflict dialog offers Load server version; Cancel leaves the banner to recover later', async ({ page }) => {
  const { id, bob } = await openTeamRequest(page, 'cuxdialog');
  await page.getByTestId('request-url-input').fill('https://mock.test/local');
  expect((await bob.put(`/api/requests/${id}`, { data: { url: 'https://mock.test/elsewhere' } })).ok()).toBeTruthy();
  await expect(page.getByTestId('conflict-indicator')).toBeVisible({ timeout: 15000 });
  await expect(page.getByTestId('conflict-banner-keep')).toBeVisible();
  await page.getByTestId('conflict-banner-keep').click();
  await expect(page.getByTestId('conflict-banner')).toHaveCount(0);

  await page.getByTestId('request-save-btn').click();
  await expect(page.getByText('Conflict detected')).toBeVisible();
  await page.getByTestId('confirm-cancel-btn').click();
  await expect(page.getByTestId('conflict-banner')).toBeVisible();
  await page.getByTestId('request-save-btn').click();
  await page.getByTestId('confirm-extra-btn').click(); // Load server version
  await page.getByTestId('confirm-btn').click(); // discard my edits
  await expect(page.getByTestId('request-url-input')).toHaveValue('https://mock.test/elsewhere');
  await expect(page.getByTestId('conflict-indicator')).toHaveCount(0);
});

// CONFLICT-RELOAD: the server version a conflicted tab remembers was memory-only; after a reload the tab kept its
// warning and edits but lost the banner and the self-clearing.
test('after a reload a conflicted tab still shows the banner and clears when it matches the server', async ({ page }) => {
  const { id, bob } = await openTeamRequest(page, 'cuxreload');
  await page.getByTestId('request-url-input').fill('https://mock.test/local');
  expect((await bob.put(`/api/requests/${id}`, { data: { url: 'https://mock.test/elsewhere' } })).ok()).toBeTruthy();
  await expect(page.getByTestId('conflict-banner')).toBeVisible({ timeout: 15000 });
  await page.reload();
  await expect(page.getByTestId('request-url-input')).toHaveValue('https://mock.test/local');
  await expect(page.getByTestId('conflict-indicator')).toBeVisible();
  await expect(page.getByTestId('conflict-banner')).toContainText('A newer version was saved by Bob Editor');
  await page.getByTestId('request-url-input').fill('https://mock.test/elsewhere');
  await expect(page.getByTestId('conflict-indicator')).toHaveCount(0);
  await expect(page.getByTestId('dirty-indicator')).toHaveCount(0);
});

// UX-1230-1: Overwrite sent the whole tab, so a change the teammate had made to another part was deleted without a word.
test('[UX-1230-1] a teammate changed another part: Save keeps both without asking', async ({ page }) => {
  const { id, bob } = await openTeamRequest(page, 'mergeparts');
  await page.getByTestId('request-url-input').fill('https://mock.test/mine');
  expect((await bob.put(`/api/requests/${id}`, { data: { testScript: '// by bob', headers: [{ key: 'X-Bob', value: '1', enabled: true }] } })).ok()).toBeTruthy();
  await expect(page.getByTestId('conflict-indicator')).toBeVisible({ timeout: 15000 });
  await page.getByTestId('request-save-btn').click();
  await expect(page.getByText('Your changes were saved together with a newer version by Bob Editor (Headers, Tests).')).toBeVisible();
  await expect(page.getByText('Conflict detected')).toHaveCount(0);
  await expect(page.getByTestId('conflict-indicator')).toHaveCount(0);
  await expect(page.getByTestId('dirty-indicator')).toHaveCount(0);
  const saved = await (await page.request.get(`/api/requests/${id}`)).json();
  expect([saved.url, saved.testScript, saved.headers[0]?.key]).toEqual(['https://mock.test/mine', '// by bob', 'X-Bob']);
  await page.getByTestId('req-tab-headers').click();
  await expect(page.getByTestId('kv-key-0')).toHaveValue('X-Bob'); // the open tab has it too
  await bob.dispose();
});

test('[UX-1230-1] both changed the URL: the dialog shows only that, and Overwrite keeps their other changes', async ({ page }) => {
  const { id, bob } = await openTeamRequest(page, 'mergeclash');
  await page.getByTestId('request-url-input').fill('https://mock.test/mine');
  expect((await bob.put(`/api/requests/${id}`, { data: { url: 'https://mock.test/bob', testScript: '// by bob' } })).ok()).toBeTruthy();
  await expect(page.getByTestId('conflict-indicator')).toBeVisible({ timeout: 15000 });
  await page.getByTestId('request-save-btn').click();
  const diff = page.getByTestId('conflict-diff');
  await expect(diff).toContainText('https://mock.test/bob');
  await expect(diff).not.toContainText('// by bob');
  await expect(page.locator('#confirm-modal-description')).toContainText('their other changes (Tests) are kept');
  await page.getByTestId('confirm-btn').click();
  await expect.poll(async () => { const r = await (await page.request.get(`/api/requests/${id}`)).json(); return [r.url, r.testScript]; }).toEqual(['https://mock.test/mine', '// by bob']);
  await bob.dispose();
});

test('typing the server version back clears the conflict mark', async ({ page }) => {
  const { id, bob } = await openTeamRequest(page, 'cuxsame');
  await page.getByTestId('request-url-input').fill('https://mock.test/local');
  expect((await bob.put(`/api/requests/${id}`, { data: { url: 'https://mock.test/elsewhere' } })).ok()).toBeTruthy();
  await expect(page.getByTestId('conflict-indicator')).toBeVisible({ timeout: 15000 });
  await page.getByTestId('request-url-input').fill('https://mock.test/elsewhere');
  await expect(page.getByTestId('conflict-indicator')).toHaveCount(0);
  await expect(page.getByTestId('dirty-indicator')).toHaveCount(0);
});

// CONFLICT-SESSION: "Keep my edits" after a WSDL refresh this same session applied does not mark the tab conflicted.
for (const own of [true, false]) test(own ? 'keeping my edits after my own WSDL refresh is not a conflict'
  : 'my WSDL refresh from another browser or the desktop app says so, and keeping my edits marks a conflict', async ({ page }) => {
  await registerUser(page, own ? 'ownrefresh' : 'othrefresh');
  const wsId = await activeWorkspaceId(page);
  const wsdl = (action: string) => `<?xml version="1.0"?><wsdl:definitions xmlns:wsdl="http://schemas.xmlsoap.org/wsdl/" xmlns:soap="http://schemas.xmlsoap.org/wsdl/soap/" xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:q="urn:own" targetNamespace="urn:own" name="OwnSvc">
  <wsdl:types><xs:schema targetNamespace="urn:own" elementFormDefault="qualified"><xs:element name="Get"><xs:complexType><xs:sequence><xs:element name="id" type="xs:string"/></xs:sequence></xs:complexType></xs:element></xs:schema></wsdl:types>
  <wsdl:message name="In"><wsdl:part name="parameters" element="q:Get"/></wsdl:message>
  <wsdl:portType name="PT"><wsdl:operation name="Get"><wsdl:input message="q:In"/></wsdl:operation></wsdl:portType>
  <wsdl:binding name="B" type="q:PT"><soap:binding style="document" transport="http://schemas.xmlsoap.org/soap/http"/><wsdl:operation name="Get"><soap:operation soapAction="${action}"/><wsdl:input><soap:body use="literal"/></wsdl:input></wsdl:operation></wsdl:binding>
  <wsdl:service name="OS"><wsdl:port name="OP" binding="q:B"><soap:address location="http://own.example.test/q"/></wsdl:port></wsdl:service></wsdl:definitions>`;
  const imp = await page.request.post('/api/import/wsdl', { data: { workspaceId: wsId, main: 'f0', files: [{ id: 'f0', name: 'o.wsdl', content: wsdl('urn:Get') }] } });
  expect(imp.ok(), await imp.text()).toBeTruthy();
  const { schemaId } = await imp.json();
  await page.reload();
  await treeNode(page, 'OwnSvc').click();
  await treeNode(page, 'OS').click();
  await treeNode(page, 'OP').click();
  const loaded = page.waitForResponse((r) => /\/api\/requests\/[^/]+$/.test(r.url()) && r.request().method() === 'GET');
  await page.getByTestId('node-Get').click();
  await loaded;
  await page.getByTestId('request-url-input').fill('http://own.example.test/local-edit');

  // This session refreshes the WSDL (as the Refresh WSDL dialog would, with this browser's session).
  const headers = own ? await sessionHeader(page) : {};
  const p = await (await page.request.post(`/api/schemas/${schemaId}/refresh/preview`, { data: { main: 'f0', files: [{ id: 'f0', name: 'o.wsdl', content: wsdl('urn:v2/Get') }] }, headers })).json();
  const res = await page.request.post(`/api/schemas/${schemaId}/refresh/apply`, { data: { previewId: p.previewId, baseSha256: p.baseSha256 }, headers });
  expect(res.status(), await res.text()).toBe(200);

  await expect(page.getByTestId('request-refreshed-banner')).toContainText(own ? 'You refreshed the WSDL' : 'You (in another browser or the desktop app) refreshed the WSDL');
  await page.getByTestId('request-refreshed-keep').click();
  await expect(page.getByTestId('request-refreshed-banner')).toHaveCount(0);
  await expect(page.getByTestId('conflict-indicator')).toHaveCount(own ? 0 : 1);
  await expect(page.getByTestId('request-url-input')).toHaveValue('http://own.example.test/local-edit');
});

test('[D8.3] user B with a clean open tab gets user A saved change silently (no conflict)', async ({ page, browser }) => {
  const emailA = await registerUser(page, 'd83a');
  const ctxB = await browser.newContext();
  const pageB = await ctxB.newPage();
  const emailB = await registerUser(pageB, 'd83b');
  const a = await apiAs(emailA);
  const ws = await (await a.post('/api/workspaces', { data: { name: `D83 ${Date.now()}` } })).json();
  const wsId = ws.id ?? ws._id;
  const col = await (await a.post(`/api/workspaces/${wsId}/collections`, { data: { name: 'D83Col' } })).json();
  const colId = col.id ?? col._id;
  const reqRes = await a.post(`/api/collections/${colId}/requests`, { data: { name: 'D83Req', method: 'GET', url: 'http://localhost/one', folderId: null } });
  expect(reqRes.ok(), await reqRes.text()).toBeTruthy();
  const created = (await reqRes.json()) as any;
  const rid = created.id ?? created._id;
  expect((await a.post(`/api/workspaces/${wsId}/members`, { data: { email: emailB, role: 'editor' } })).ok()).toBeTruthy();
  await acceptInvites(pageB.request);

  await pageB.reload();
  await selectWorkspace(pageB, wsId);
  await pageB.getByTestId('node-D83Col').click();
  const loaded = pageB.waitForResponse((r) => /\/api\/requests\/[^/]+$/.test(r.url()) && r.request().method() === 'GET');
  await pageB.getByTestId('node-D83Req').click();
  await loaded;
  await expect(pageB.getByTestId('request-url-input')).toHaveValue('http://localhost/one');

  const put = await a.put(`/api/requests/${rid}`, { data: { url: 'http://localhost/two' } });
  expect(put.ok(), await put.text()).toBeTruthy();

  await expect(pageB.getByTestId('request-url-input')).toHaveValue('http://localhost/two', { timeout: 15000 });
  await expect(pageB.getByTestId('conflict-indicator')).toHaveCount(0);
  await ctxB.close();
});

// SAVE-ECHO: on a slow network the echo of an earlier save arrived after the next one and put the older text back.
test('[SAVE-ECHO] a late echo of my earlier save does not put the older text back', async ({ page }) => {
  let hold = false;
  const echoes: Array<() => void> = [];
  const responses: Array<() => void> = [];
  await page.routeWebSocket(/\/ws\//, (ws) => {
    const server = ws.connectToServer();
    server.onMessage((m) => {
      if (hold && String(m).includes('request:updated')) echoes.push(() => ws.send(m));
      else ws.send(m);
    });
  });
  const { id } = await openTeamRequest(page, 'saveecho');
  await page.route(`**/api/requests/${id}`, async (route) => {
    if (route.request().method() !== 'PUT') return route.continue();
    const response = await route.fetch();
    responses.push(() => void route.fulfill({ response }));
  });
  hold = true;
  const url = page.getByTestId('request-url-input');
  await url.fill('https://mock.test/first');
  await page.keyboard.press('Control+s');
  await expect.poll(() => echoes.length).toBe(1);
  await url.fill('https://mock.test/second');
  await page.keyboard.press('Control+s');
  await expect.poll(() => responses.length).toBe(2);

  echoes[0](); // the first save's echo, late
  await page.waitForTimeout(500);
  await expect(url).toHaveValue('https://mock.test/second', { timeout: 100 });

  responses.forEach((release) => release());
  echoes.slice(1).forEach((release) => release());
  await expect(url).toHaveValue('https://mock.test/second');
  await expect(page.getByTestId('dirty-indicator')).toHaveCount(0);
});

// DELETE-DRAFT: a teammate deleting a request closed my tab and threw my unsaved edits away without a word.
test.describe('save after delete', () => {
  test.use({ allowFpErrors: [/status code 404/] }); // the Save after the delete is answered 404 on purpose

test('[DELETE-DRAFT] a request deleted by a teammate keeps my unsaved tab and offers to save it as new', async ({ page }) => {
  const { id, bob } = await openTeamRequest(page, 'deldraft');
  const url = page.getByTestId('request-url-input');
  await url.fill('https://mock.test/my-draft');
  expect((await bob.delete(`/api/requests/${id}`)).ok()).toBeTruthy();
  await expect(page.getByTestId('node-Req26')).toHaveCount(0, { timeout: 15000 });
  // R6-DUP-DELETED-NOTICE: the open tab says it in its banner; no toast repeats it.
  await expect(page.getByTestId('deleted-banner')).toBeVisible();
  await expect(url).toHaveValue('https://mock.test/my-draft');

  await page.getByTestId('request-save-btn').click();
  await expect(page.locator('#confirm-modal-description')).toContainText('Save your version as a new request?');
  // EXPLORE-R3-DEL-SAVE: the dialog says it all; no toast repeats it at the same time.
  await expect(page.getByText('This request no longer exists')).toHaveCount(0);
});
});

// FOLDER-DELETE-TABS: deleting a folder or collection left the tabs of its requests open, pointing at nothing.
for (const what of ['folder', 'collection'] as const) {
  test(`[FOLDER-DELETE-TABS] a ${what} deleted by a teammate closes its clean tabs and keeps the unsaved one`, async ({ page }) => {
    const { id, bob } = await openTeamRequest(page, `del${what}`);
    const open = await (await bob.get(`/api/requests/${id}`)).json();
    const folder = await (await bob.post(`/api/collections/${open.collectionId}/folders`, { data: { name: 'Gone' } })).json();
    for (const name of ['CleanOne', 'DraftOne']) {
      await bob.post(`/api/collections/${open.collectionId}/requests`, { data: { name, folderId: folder._id, method: 'GET', url: `https://mock.test/${name}` } });
    }
    await page.getByTestId('node-Gone').click();
    await page.getByTestId('node-CleanOne').click();
    await expect(page.getByTestId('request-url-input')).toHaveValue('https://mock.test/CleanOne');
    await page.getByTestId('node-DraftOne').click();
    await expect(page.getByTestId('request-url-input')).toHaveValue('https://mock.test/DraftOne');
    await page.getByTestId('request-url-input').fill('https://mock.test/unsaved');

    const target = what === 'folder' ? `/api/folders/${folder._id}` : `/api/collections/${open.collectionId}`;
    expect((await bob.delete(target)).ok()).toBeTruthy();
    await expect(page.getByTestId('deleted-banner')).toBeVisible({ timeout: 15000 });
    await expect(page.getByTestId('request-url-input')).toHaveValue('https://mock.test/unsaved');
    await expect(page.getByRole('tab', { name: /CleanOne/ })).toHaveCount(0);
    // The request outside the folder stays; one in a deleted collection goes with it.
    await expect(page.getByRole('tab', { name: /Req26/ })).toHaveCount(what === 'folder' ? 1 : 0);
    // EXPLORE-R3-CLOSED-TOAST: the clean tabs say why they closed, in one toast for the whole delete.
    await expectToast(page, 'info', what === 'folder'
      ? '“CleanOne” was closed: it was deleted.'
      : /2 tabs were closed because their requests were deleted: .*CleanOne/);
  });
}

// FOLDER-DELETE-TABS-SELF: the member who deleted the folder kept its tabs open (they asked for the gone request: 404).
test('[FOLDER-DELETE-TABS] deleting a folder closes your own tabs of the requests inside it, at any depth', async ({ page }) => {
  await registerUser(page, 'delself');
  await createCollectionUi(page, 'DsCol');
  await addViaMenu(page, 'DsCol', 'new-folder', 'DsOuter');
  await addViaMenu(page, 'DsOuter', 'new-folder', 'DsInner');
  await addViaMenu(page, 'DsInner', 'new-request', 'DsDeep');
  await addViaMenu(page, 'DsCol', 'new-request', 'DsKeep');
  for (const name of ['DsDeep', 'DsKeep']) {
    await treeNode(page, name).click();
    await expect(page.getByRole('tab', { name: new RegExp(name) })).toHaveCount(1);
  }
  const gone: string[] = [];
  page.on('response', r => { if (r.status() === 404 && /\/api\/requests\//.test(r.url())) gone.push(r.url()); });

  await openNodeMenu(page, 'DsOuter');
  await page.getByTestId('action-menu-delete').click();
  const deleted = page.waitForResponse(r => /\/api\/folders\//.test(r.url()) && r.request().method() === 'DELETE');
  await page.getByTestId('confirm-btn').click();
  await deleted;
  await expect(page.getByRole('tab', { name: /DsDeep/ })).toHaveCount(0);
  await expect(page.getByRole('tab', { name: /DsKeep/ })).toHaveCount(1);
  await page.waitForTimeout(1000);
  expect(gone).toEqual([]);
  // EXPLORE-R3-CLOSED-TOAST: your own delete needs no "was closed" toast.
  await expect(page.getByText(/was closed: it was deleted|tabs were closed because/)).toHaveCount(0);
});

// SAVE-FALSE-CONFLICT-2: after a clean tab silently took another window's save, Ctrl+Z brought back the
// tab's own older text, and the next Ctrl+S overwrote the other window's change with no conflict prompt.
test('undo cannot step back past a version taken from another window', async ({ page, browser }) => {
  const email = await registerUser(page, 'undoremote');
  await createCollectionUi(page, 'UrCol');
  await addViaMenu(page, 'UrCol', 'new-request', 'UrReq');
  await treeNode(page, 'UrReq').click();
  const url = page.getByTestId('request-url-input');
  const put = page.waitForResponse(r => /\/api\/requests\/[^/]+$/.test(r.url()) && r.request().method() === 'PUT');
  await page.waitForTimeout(600); // past the undo-coalescing window: this edit is an undo step
  await url.fill('{{host}}/mine');
  await page.keyboard.press('Control+s');
  await put;
  await expect(page.getByTestId('dirty-indicator')).toHaveCount(0);

  // Window 2 of the same user saves the request.
  const ctx2 = await browser.newContext();
  const page2 = await ctx2.newPage();
  await loginUi(page2, email);
  await expect(page2.getByTestId('node-UrCol')).toBeVisible();
  if (!(await page2.getByTestId('node-UrReq').isVisible())) await page2.getByTestId('node-UrCol').click();
  await treeNode(page2, 'UrReq').click();
  await expect(page2.getByTestId('request-url-input')).toHaveValue('{{host}}/mine');
  await page2.getByTestId('request-url-input').fill('{{host}}/teammate');
  await page2.getByTestId('request-save-btn').click();
  await expect(page2.getByTestId('dirty-indicator')).toHaveCount(0);

  // Window 1 had no edits, so it took the new version silently.
  await expect(url).toHaveValue('{{host}}/teammate', { timeout: 15000 });
  await page.waitForTimeout(600);
  await url.click();
  await page.keyboard.press('Control+z');
  await expect(url).toHaveValue('{{host}}/teammate');
  await ctx2.close();
});
});

test.describe("request-comments", () => {
/**
 * Request comments had no coverage, and Delete never worked: the server
 * stores each comment under `id`, the editor read `comment._id`, so the
 * request went to `/comments/undefined` and 404'd silently. Other people's
 * comments were also all rendered as the literal word "User".
 *
 * Everything here is re-checked after `page.reload()`, so a comment has to
 * have reached the server rather than just the local tab state.
 *
 * `@` mentions (FEAT-5.2) are not shipped and are not covered.
 */
test.describe('Request comments', () => {
  test.describe.configure({ mode: 'serial' });

  const ts = Date.now();
  const OWNER = `commentowner_${ts}@example.com`;
  const COLLECTION = `Comment Collection ${ts}`;

  async function openTheRequest(page: Page) {
    await expect(page.getByTestId(`node-${COLLECTION}`)).toBeVisible();
    await expandNode(page, COLLECTION);
    await page.getByTestId('node-Commented Request').click();
    await page.getByTestId('req-tab-comments').click();
  }

  test('a comment survives a reload and shows its author', async ({ page }) => {
    await registerUser(page, 'comment', 'Comment Owner', OWNER);

    await page.getByTestId('new-collection-empty-btn').click();
    await page.getByTestId('prompt-input').fill(COLLECTION);
    await page.getByTestId('prompt-input').press('Enter');
    const col = page.locator('[data-testid="node-container"]', { has: page.getByTestId(`node-${COLLECTION}`) });
    await expect(col).toBeVisible();
    await col.hover();
    await startNewRequest(page, col);
    await page.getByTestId('prompt-input').fill('Commented Request');
    await page.getByTestId('prompt-input').press('Enter');
    await page.getByTestId('node-Commented Request').click();

    await page.getByTestId('req-tab-comments').click();
    await expect(page.getByText('No comments yet. Start the conversation!')).toBeVisible();

    await page.getByTestId('comment-input').fill('First observation');
    await page.getByTestId('comment-submit-btn').click();
    await expect(page.getByTestId('comment-item')).toHaveCount(1);
    await expect(page.getByTestId('comment-text')).toHaveText('First observation');

    // The important half: it came back from the server, not from this tab.
    await page.reload();
    await openTheRequest(page);
    await expect(page.getByTestId('comment-item')).toHaveCount(1);
    await expect(page.getByTestId('comment-text')).toHaveText('First observation');
    await expect(page.getByTestId('comment-author')).toHaveText('You');
  });

  test('a second comment is appended and both persist', async ({ page }) => {
    await page.goto('/login');
    await openEmailForm(page);
    await page.getByTestId('login-email').fill(OWNER);
    await page.getByTestId('login-password').fill('password123');
    await page.getByTestId('login-submit').click();
    await openTheRequest(page);

    await page.getByTestId('comment-input').fill('Second observation');
    await page.getByTestId('comment-submit-btn').click();
    await expect(page.getByTestId('comment-item')).toHaveCount(2);
    // The composer clears on success.
    await expect(page.getByTestId('comment-input')).toHaveValue('');

    await page.reload();
    await openTheRequest(page);
    const texts = page.getByTestId('comment-text');
    await expect(texts).toHaveCount(2);
    await expect(texts.nth(0)).toHaveText('First observation');
    await expect(texts.nth(1)).toHaveText('Second observation');
  });

  test('deleting a comment really removes it server-side', async ({ page }) => {
    await page.goto('/login');
    await openEmailForm(page);
    await page.getByTestId('login-email').fill(OWNER);
    await page.getByTestId('login-password').fill('password123');
    await page.getByTestId('login-submit').click();
    await openTheRequest(page);
    await expect(page.getByTestId('comment-item')).toHaveCount(2);

    // Watch the DELETE: it used to go to /comments/undefined and 404.
    const deletePromise = page.waitForResponse(
      (r) => /\/comments\/[^/]+$/.test(r.url()) && r.request().method() === 'DELETE'
    );
    const first = page.getByTestId('comment-item').first();
    await first.hover();
    await first.getByTestId('comment-delete-btn').click();
    const deleteRes = await deletePromise;
    expect(deleteRes.status()).toBe(200);
    expect(deleteRes.url()).not.toContain('undefined');

    await expect(page.getByTestId('comment-item')).toHaveCount(1);

    await page.reload();
    await openTheRequest(page);
    await expect(page.getByTestId('comment-item')).toHaveCount(1);
    await expect(page.getByTestId('comment-text')).toHaveText('Second observation');
  });

  test('a teammate sees the real author name, and cannot delete it', async ({ browser }) => {
    const ownerCtx = await browser.newContext();
    const owner = await ownerCtx.newPage();
    await owner.goto('/login');
    await openEmailForm(owner);
    await owner.getByTestId('login-email').fill(OWNER);
    await owner.getByTestId('login-password').fill('password123');
    await owner.getByTestId('login-submit').click();
    await expect(owner.getByTestId('workspace-select')).toBeVisible();
    const workspaceId = await activeWorkspaceId(owner);

    // A second user, invited as an editor so they can open the request.
    const mateCtx = await browser.newContext();
    const mate = await mateCtx.newPage();
    const mateEmail = await registerUser(mate, 'commentmate', 'Comment Mate');

    await owner.getByTestId('workspace-settings-btn').click();
    await owner.getByTestId('workspace-members-tab').click();
    await owner.getByTestId('user-autocomplete-input').fill(mateEmail);
    await pickOption(owner, 'workspace-invite-role', { value: 'editor' });
    await owner.getByTestId('workspace-invite-btn').click();
    // The row is pending until the invitee accepts (security plan L13); they do so through the API below.
    await expect(owner.getByTestId('invite-email').filter({ hasText: mateEmail }).or(owner.getByTestId('member-email').filter({ hasText: mateEmail })).first()).toBeVisible();
    await acceptInvites(mate.request);
    await owner.getByTestId('close-workspace-modal').click();

    // The teammate reloads into the shared workspace and reads the comment.
    await mate.reload();
    await selectWorkspace(mate, workspaceId);
    await expect(mate.getByTestId(`node-${COLLECTION}`)).toBeVisible();
    await mate.getByTestId(`node-${COLLECTION}`).click();
    await mate.getByTestId('node-Commented Request').click();
    await mate.getByTestId('req-tab-comments').click();

    // The owner's name, not the literal word "User".
    await expect(mate.getByTestId('comment-author')).toHaveText('Comment Owner');
    // Someone else's comment offers no delete button.
    await mate.getByTestId('comment-item').first().hover();
    await expect(mate.getByTestId('comment-delete-btn')).toHaveCount(0);

    // And the teammate's own comment shows as "You" to them, under their name
    // to the owner.
    await mate.getByTestId('comment-input').fill('Mate here');
    await mate.getByTestId('comment-submit-btn').click();
    await expect(mate.getByTestId('comment-item')).toHaveCount(2);

    await owner.reload();
    await expect(owner.getByTestId(`node-${COLLECTION}`)).toBeVisible();
    await owner.getByTestId(`node-${COLLECTION}`).click();
    await owner.getByTestId('node-Commented Request').click();
    await owner.getByTestId('req-tab-comments').click();
    await expect(owner.getByTestId('comment-author').nth(1)).toHaveText('Comment Mate');

    await ownerCtx.close();
    await mateCtx.close();
  });

  // Posting a comment used to bump the request's updatedAt on the server and
  // mark the tab dirty, so the author's very next Save raised "A newer version
  // of this request exists on the server" — a conflict with their own comment.
  test('posting a comment leaves the tab clean, and the next save raises no conflict', async ({ page }) => {
    await page.goto('/login');
    await openEmailForm(page);
    await page.getByTestId('login-email').fill(OWNER);
    await page.getByTestId('login-password').fill('password123');
    await page.getByTestId('login-submit').click();
    await openTheRequest(page);

    await page.getByTestId('comment-input').fill('No conflict please');
    await page.getByTestId('comment-submit-btn').click();
    await expect(page.getByTestId('comment-text').filter({ hasText: 'No conflict please' })).toBeVisible();
    await expect(page.getByTestId('dirty-indicator')).toHaveCount(0);

    await page.getByTestId('request-url-input').fill('https://after-comment.example.test');
    const put = page.waitForResponse(r => /\/api\/requests\/[^/]+$/.test(r.url()) && r.request().method() === 'PUT');
    await page.getByTestId('request-save-btn').click();
    expect((await put).status()).toBe(200);
    await expect(page.getByText('Conflict detected')).toHaveCount(0);
    await expect(page.getByTestId('dirty-indicator')).toHaveCount(0);
  });
});


// QA-46: a comment added in browser B was not shown live in browser A (Comments tab open).
test('a comment posted in another browser appears live in the open Comments tab', async ({ page, browser }) => {
  const email = await registerUser(page, 'qa46');
  await createCollectionUi(page, 'QA46 Col');
  await addViaMenu(page, 'QA46 Col', 'new-request', 'QA46 Req');
  await page.getByTestId('node-QA46 Req').click();
  await page.getByTestId('req-tab-comments').click();
  await expect(page.getByTestId('comment-item')).toHaveCount(0);

  const ctxB = await browser.newContext();
  const pageB = await ctxB.newPage();
  await loginUi(pageB, email);
  await pageB.getByTestId('node-QA46 Col').click();
  await pageB.getByTestId('node-QA46 Req').click();
  await pageB.getByTestId('req-tab-comments').click();
  await pageB.getByTestId('comment-input').fill('from browser B');
  await pageB.getByTestId('comment-submit-btn').click();
  await expect(pageB.getByTestId('comment-item')).toHaveCount(1);

  // No reload in A.
  await expect(page.getByTestId('comment-text')).toHaveText('from browser B');
  await ctxB.close();
});
});

test('[SCRIPT-HOSTS] a host a teammate allows appears in an open Script hosts tab without a reload', async ({ page, browser }) => {
  const emailB = await registerUser(page, 'hosts_observer', 'Observer');
  const ctxA = await browser.newContext();
  const emailA = await registerUser(await ctxA.newPage(), 'hosts_actor', 'Actor');
  await ctxA.close();
  const a = await apiAs(emailA);
  const ws = await (await a.post('/api/workspaces', { data: { name: `Hosts RT ${Date.now()}` } })).json();
  expect((await a.post(`/api/workspaces/${ws._id}/members`, { data: { email: emailB, role: 'editor' } })).status()).toBe(201);
  await acceptInvites(page.request);
  await page.reload();
  await selectWorkspace(page, ws._id);
  await page.getByTestId('workspace-settings-btn').click();
  await page.getByTestId('workspace-script-hosts-tab').click();
  await expect(page.getByTestId('script-hosts-empty')).toBeVisible();
  expect((await a.post(`/api/workspaces/${ws._id}/script-hosts`, { data: { host: 'teammate.example.test' } })).status()).toBe(201);
  await expect(page.getByTestId('script-host-row').filter({ hasText: 'teammate.example.test' })).toBeVisible();
});
