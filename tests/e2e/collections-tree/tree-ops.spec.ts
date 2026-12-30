import { test, expect, API_URL, registerApi } from '../fixtures';
import { request as pwRequest, type APIRequestContext, type Page } from '@playwright/test';
import { registerUser, createCollectionUi, addViaMenu, openNodeMenu, treeNode, apiAs, startNewRequest, selectWorkspace, expandNode } from '../helpers';

/**
 * Sidebar tree operations that were broken or untested:
 *
 *  - Deleting a request that sits inside a folder asked to "Delete Folder" and
 *    sent DELETE /folders/<request id>; nothing was ever removed.
 *  - Deleting a folder removed only one level; requests in its subfolders
 *    stayed in the database and resurfaced in share links, forks and the runner.
 *  - Clicking a request that was already open in a tab overwrote that tab's
 *    unsaved edits with the stored copy.
 *  - A save the server rejected still showed as saved.
 */
test.describe('Tree operations', () => {
  let email = '';

  test.beforeEach(async ({ page }) => {
    email = await registerUser(page, 'tree');
  });

  test('a request inside a folder can be deleted, and stays deleted after a reload', async ({ page }) => {
    await createCollectionUi(page, 'Tree Col');
    await addViaMenu(page, 'Tree Col', 'new-folder', 'Box');
    await treeNode(page, 'Box').click();
    await startNewRequest(page, 'Box');
    await page.getByTestId('prompt-input').fill('Inside Box');
    await page.getByTestId('prompt-input').press('Enter');
    await expect(page.getByTestId('node-Inside Box')).toBeVisible();

    await openNodeMenu(page, 'Inside Box');
    await page.getByTestId('action-menu-delete').click();
    await expect(page.getByText('Delete request', { exact: true })).toBeVisible();
    const del = page.waitForResponse(r => /\/api\/requests\//.test(r.url()) && r.request().method() === 'DELETE');
    await page.getByTestId('confirm-btn').click();
    expect((await del).status()).toBe(200);
    await expect(page.getByTestId('node-Inside Box')).toHaveCount(0);

    await page.reload();
    await expandNode(page, 'Tree Col');
    await expandNode(page, 'Box');
    await expect(page.getByTestId('node-Box')).toBeVisible();
    await expect(page.getByTestId('node-Inside Box')).toHaveCount(0);
  });

  test('[UI-F04] "Add request" row only in empty folders; folder rows have a hover "+"; long names stay on one line', async ({ page }) => {
    const long = 'A very long collection name that would wrap over several lines';
    await createCollectionUi(page, long);
    await expect(treeNode(page, long)).toBeVisible();
    expect((await treeNode(page, long).boundingBox())!.height).toBeLessThan(40);
    await addViaMenu(page, long, 'new-folder', 'Empty Box');
    await treeNode(page, 'Empty Box').click();
    await expect(page.locator('[data-testid="add-request-row"]:visible')).toHaveCount(1);
    // R6-GHOST-ADD-ROW: it is an affordance (dashed, italic), not a request row named "Add request".
    await expect(page.locator('[data-testid="add-request-row"]:visible')).toHaveClass(/border-dashed/);
    await expect(page.locator('[data-testid="add-request-row"]:visible span')).toHaveClass(/italic/);
    // quick "+" on the folder row opens the inline name input inside it
    await treeNode(page, 'Empty Box').hover();
    await treeNode(page, 'Empty Box').getByTestId('add-request-btn').click();
    await page.getByTestId('prompt-input').fill('First');
    await page.getByTestId('prompt-input').press('Enter');
    await expect(page.getByTestId('node-First')).toBeVisible();
    // the folder and the collection now hold something: no filler rows
    await expect(page.locator('[data-testid="add-request-row"]:visible')).toHaveCount(0);
  });

  test('deleting a folder removes its subfolders and every request inside them', async ({ page }) => {
    await createCollectionUi(page, 'Cascade Col');
    await addViaMenu(page, 'Cascade Col', 'new-request', 'Root Req');
    await addViaMenu(page, 'Cascade Col', 'new-folder', 'Outer');
    await treeNode(page, 'Outer').click();
    await openNodeMenu(page, 'Outer');
    await page.getByTestId('action-menu-new-folder').click();
    await page.getByTestId('prompt-input').fill('Inner');
    await page.getByTestId('prompt-input').press('Enter');
    await expect(page.getByTestId('node-Inner')).toBeVisible();
    await treeNode(page, 'Inner').click();
    await startNewRequest(page, 'Inner');
    await page.getByTestId('prompt-input').fill('Deep Req');
    await page.getByTestId('prompt-input').press('Enter');
    await expect(page.getByTestId('node-Deep Req')).toBeVisible();

    await openNodeMenu(page, 'Outer');
    await page.getByTestId('action-menu-delete').click();
    const del = page.waitForResponse(r => /\/api\/folders\//.test(r.url()) && r.request().method() === 'DELETE');
    await page.getByTestId('confirm-btn').click();
    expect((await del).status()).toBe(200);
    await expect(page.getByTestId('node-Outer')).toHaveCount(0);

    // Nothing of the subtree is left on the server.
    const api = await apiAs(email);
    const workspaces = await (await api.get('/api/workspaces')).json();
    // Public workspaces of other users are listed too, so pick our own personal one explicitly.
    const me = await (await api.get('/api/auth/me')).json();
    const own = workspaces.find((w: any) => w.isPersonal && String(w.ownerId) === String(me.id));
    const tree = await (await api.get(`/api/workspaces/${own._id}/tree?full=1`)).json();
    expect(tree.folders).toEqual([]);
    expect(tree.requests.map((r: any) => r.name)).toEqual(['Root Req']);
    await api.dispose();
  });

  test('the sidebar filter narrows collections by request name', async ({ page }) => {
    await createCollectionUi(page, 'Filter One');
    await addViaMenu(page, 'Filter One', 'new-request', 'needle-request');
    await createCollectionUi(page, 'Filter Two');
    await page.getByPlaceholder('Filter requests…').fill('needle');
    await expect(page.getByTestId('node-Filter One')).toBeVisible();
    await expect(page.getByTestId('node-needle-request')).toBeVisible();
    await expect(page.getByTestId('node-Filter Two')).toHaveCount(0);
    await page.getByPlaceholder('Filter requests…').fill('no-such-thing');
    await expect(page.getByText('No results for “no-such-thing”')).toBeVisible();
    // UI-FILTER-OVERFLOW: the input shrinks, so the clear button never leaves the filter row.
    const input = page.getByPlaceholder('Filter requests…');
    await expect(input).toHaveCSS('min-width', '0px');
    const row = (await input.locator('xpath=..').boundingBox())!;
    const clear = (await page.getByRole('button', { name: 'Clear filter' }).boundingBox())!;
    expect(clear.x + clear.width).toBeLessThanOrEqual(row.x + row.width + 0.5);
  });

  test('a folder dragged onto another folder moves there and stays after a reload', async ({ page }) => {
    await createCollectionUi(page, 'Drag Col');
    await addViaMenu(page, 'Drag Col', 'new-folder', 'Target');
    await addViaMenu(page, 'Drag Col', 'new-folder', 'Mover');

    const put = page.waitForResponse(r => /\/api\/folders\//.test(r.url()) && r.request().method() === 'PUT');
    await page.dragAndDrop('[data-testid="node-Mover"]', '[data-testid="node-Target"]');
    expect((await put).status()).toBe(200);

    await page.reload();
    await expandNode(page, 'Drag Col');
    await expandNode(page, 'Target'); // opened by the drop and remembered (R2-12, R3-5)
    await expect(treeNode(page, 'Target').locator('xpath=following-sibling::div[1]').getByTestId('node-Mover')).toBeVisible();
  });

  test('a folder dragged onto another collection moves there and stays after a reload', async ({ page }) => {
    await createCollectionUi(page, 'Src Col');
    await createCollectionUi(page, 'Dst Col');
    await addViaMenu(page, 'Src Col', 'new-folder', 'Traveler');

    const put = page.waitForResponse(r => /\/api\/folders\//.test(r.url()) && r.request().method() === 'PUT');
    await page.dragAndDrop('[data-testid="node-Traveler"]', '[data-testid="node-Dst Col"]');
    expect((await put).status()).toBe(200);

    await page.reload();
    await expandNode(page, 'Dst Col');
    await expect(page.getByTestId('node-Traveler')).toBeVisible();
    await expandNode(page, 'Src Col');
    await expect(page.getByTestId('node-Traveler')).toHaveCount(1);
  });

  test('a folder with a subfolder and a request keeps them when dragged to another collection', async ({ page }) => {
    await createCollectionUi(page, 'Src2');
    await createCollectionUi(page, 'Dst2');
    await addViaMenu(page, 'Src2', 'new-folder', 'Parent');
    await treeNode(page, 'Parent').click();
    await openNodeMenu(page, 'Parent');
    await page.getByTestId('action-menu-new-folder').click();
    await page.getByTestId('prompt-input').fill('Child');
    await page.getByTestId('prompt-input').press('Enter');
    await treeNode(page, 'Child').click();
    await startNewRequest(page, 'Child');
    await page.getByTestId('prompt-input').fill('Deep Req');
    await page.getByTestId('prompt-input').press('Enter');
    await expect(page.getByTestId('node-Deep Req')).toBeVisible();

    const put = page.waitForResponse(r => /\/api\/folders\//.test(r.url()) && r.request().method() === 'PUT');
    await page.dragAndDrop('[data-testid="node-Parent"]', '[data-testid="node-Dst2"]');
    expect((await put).status()).toBe(200);

    await page.reload();
    await expandNode(page, 'Src2');
    await expect(treeNode(page, 'Src2').locator('xpath=following-sibling::div[1]').getByTestId('node-Parent')).toHaveCount(0);
    await expandNode(page, 'Dst2');
    await expandNode(page, 'Parent');
    await expandNode(page, 'Child');
    await expect(page.getByTestId('node-Deep Req')).toBeVisible();
  });
});

// QA-44: dragging a request onto a sibling request reorders it and the order persists.
test('[QA-44] drag request onto sibling reorders and persists', async ({ page }) => {
  await registerUser(page, 'qa44');
  const wsList = await (await page.request.get('/api/workspaces')).json();
  const list = Array.isArray(wsList) ? wsList : wsList.workspaces;
  const ws = list.find((w: any) => w.isPersonal) ?? list[0];
  const col = await (await page.request.post(`/api/workspaces/${ws.id ?? ws._id}/collections`, { data: { name: 'Col44' } })).json();
  const cid = col.id ?? col._id;
  for (const [i, name] of ['R-A', 'R-B', 'R-C'].entries()) {
    await page.request.post(`/api/collections/${cid}/requests`, { data: { name, method: 'GET', url: 'https://mock.test/x', order: i } });
  }
  await page.reload();
  await page.getByTestId('node-Col44').click();
  await expect(page.getByTestId('node-R-C')).toBeVisible();

  await page.getByTestId('node-R-C').dragTo(page.getByTestId('node-R-A'));

  await expect(async () => {
    const reqs: any[] = await (await page.request.get(`/api/collections/${cid}/requests`)).json();
    expect(reqs.sort((a, b) => a.order - b.order).map(r => r.name)).toEqual(['R-C', 'R-A', 'R-B']);
  }).toPass();
});

// R5-FOLDER-PLUS / R5-DRAG-OPENS-TAB
test('the folder "+" focuses the new-request name; a drag-and-drop move does not open a tab', async ({ page }) => {
  await registerUser(page, 'r5plus');
  const wsList = await (await page.request.get('/api/workspaces')).json();
  const ws = (Array.isArray(wsList) ? wsList : wsList.workspaces).find((w: any) => w.isPersonal);
  const col = await (await page.request.post(`/api/workspaces/${ws.id ?? ws._id}/collections`, { data: { name: 'R5 Col' } })).json();
  const cid = col.id ?? col._id;
  await page.request.post(`/api/collections/${cid}/folders`, { data: { name: 'R5 Folder' } });
  await page.request.post(`/api/collections/${cid}/requests`, { data: { name: 'R5 Open', method: 'GET', url: 'https://mock.test/a' } });
  await page.request.post(`/api/collections/${cid}/requests`, { data: { name: 'R5 Moved', method: 'GET', url: 'https://mock.test/b' } });
  await page.reload();
  await page.getByTestId('node-R5 Col').click();
  await expect(page.getByTestId('node-R5 Moved')).toBeVisible();
  // Drag: no tab opens for the moved request.
  await page.getByTestId('node-R5 Moved').dragTo(page.getByTestId('node-R5 Folder'));
  await expect(page.getByTestId('node-R5 Moved')).toBeVisible();
  await expect(page.locator('[data-testid^="tab-"]').filter({ hasText: 'R5 Moved' })).toHaveCount(0);
  // Folder "+" while another request is open: the name input has focus, typing does not reach the editor.
  await treeNode(page, 'R5 Open').click();
  await startNewRequest(page, 'R5 Folder');
  await expect(page.getByTestId('prompt-input')).toBeFocused();
});

test.describe('Tree tabs, filter and duplicate (UI)', () => {
  test.use({ allowFpErrors: [/Network Error/] });

  const idOf = (o: any): string => o.id ?? o._id;

  async function seedTreeUser(page: Page, prefix: string) {
    const email = await registerUser(page, prefix);
    const api = await apiAs(email);
    const wsList = await (await api.get('/api/workspaces')).json();
    const ws = wsList.find((w: any) => w.isPersonal) ?? wsList[0];
    return { email, api, wsId: idOf(ws) };
  }
  const tabs = (page: Page, text: string) => page.locator('[data-testid^="tab-"]').filter({ hasText: text });
  const menuItem = (page: Page, re: RegExp) => page.locator('[data-testid^="action-menu-"]', { hasText: re }).first();

  test('[C2.4] renaming a request in the tree updates its open tab title', async ({ page }) => {
    const { api, wsId } = await seedTreeUser(page, 'c24');
    const col = await (await api.post(`/api/workspaces/${wsId}/collections`, { data: { name: 'C24' } })).json();
    await api.post(`/api/collections/${idOf(col)}/requests`, { data: { name: 'OldReq', method: 'GET', url: 'https://c24.test' } });
    await page.reload();
    await treeNode(page, 'C24').click();
    await page.getByTestId('node-OldReq').click();
    await expect(tabs(page, 'OldReq')).toHaveCount(1);
    await treeNode(page, 'OldReq').dblclick();
    await page.getByTestId('inline-rename-input').fill('NewReq');
    await page.getByTestId('inline-rename-input').press('Enter');
    await expect(page.getByTestId('node-NewReq')).toBeVisible();
    await expect(tabs(page, 'NewReq')).toHaveCount(1);
    await expect(tabs(page, 'OldReq')).toHaveCount(0);
  });

  test('double-clicking a collection or folder only toggles it twice, it never starts a rename', async ({ page }) => {
    const { api, wsId } = await seedTreeUser(page, 'dblf');
    const col = await (await api.post(`/api/workspaces/${wsId}/collections`, { data: { name: 'DblCol' } })).json();
    await api.post(`/api/collections/${idOf(col)}/folders`, { data: { name: 'DblFolder' } });
    await page.reload();
    await treeNode(page, 'DblCol').click();
    await expect(page.getByTestId('node-DblFolder')).toBeVisible();
    await treeNode(page, 'DblFolder').dblclick();
    await expect(page.getByTestId('inline-rename-input')).toHaveCount(0);
    await treeNode(page, 'DblCol').dblclick();
    await expect(page.getByTestId('inline-rename-input')).toHaveCount(0);
    await expect(page.getByTestId('node-DblFolder')).toBeVisible();
  });

  test('[C3.1] deleting a request closes (or marks) its open tab, so Save cannot 404', async ({ page }) => {
    const { api, wsId } = await seedTreeUser(page, 'c31');
    const col = await (await api.post(`/api/workspaces/${wsId}/collections`, { data: { name: 'C31' } })).json();
    await api.post(`/api/collections/${idOf(col)}/requests`, { data: { name: 'Doomed', method: 'GET', url: 'https://c31.test' } });
    await page.reload();
    await treeNode(page, 'C31').click();
    await page.getByTestId('node-Doomed').click();
    await expect(tabs(page, 'Doomed')).toHaveCount(1);
    await openNodeMenu(page, 'Doomed');
    await menuItem(page, /delete/i).click();
    await page.getByTestId('confirm-btn').click();
    await expect(page.getByTestId('node-Doomed')).toHaveCount(0);
    await expect(tabs(page, 'Doomed')).toHaveCount(0);
  });

  test('[C7.1] filter shows the matching request inside an auto-opened folder, and nothing unrelated', async ({ page }) => {
    const { api, wsId } = await seedTreeUser(page, 'c71');
    const col = await (await api.post(`/api/workspaces/${wsId}/collections`, { data: { name: 'C71' } })).json();
    const folder = await (await api.post(`/api/collections/${idOf(col)}/folders`, { data: { name: 'F1' } })).json();
    await api.post(`/api/collections/${idOf(col)}/requests`, { data: { name: 'copy me', method: 'GET', url: 'https://a.test', folderId: idOf(folder) } });
    await api.post(`/api/collections/${idOf(col)}/requests`, { data: { name: 'Health', method: 'GET', url: 'https://health.test' } });
    await page.reload();
    await page.getByPlaceholder('Filter requests…').fill('copy');
    await expect(page.getByTestId('node-copy me')).toBeVisible();
    await expect(page.getByTestId('node-Health')).toHaveCount(0);
  });

  test('[C7.2] tree filter is case-insensitive', async ({ page }) => {
    const { api, wsId } = await seedTreeUser(page, 'c72');
    const col = await (await api.post(`/api/workspaces/${wsId}/collections`, { data: { name: 'C72' } })).json();
    await api.post(`/api/collections/${idOf(col)}/requests`, { data: { name: 'lowercasereq', method: 'GET', url: 'https://l.test' } });
    await page.reload();
    await page.getByPlaceholder('Filter requests…').fill('LOWERCASE');
    await expect(page.getByTestId('node-lowercasereq')).toBeVisible();
  });

  test('[C7.6] typing in the filter of a large tree stays responsive (<200ms per keystroke)', async ({ page }) => {
    test.setTimeout(240_000);
    const { api, wsId } = await seedTreeUser(page, 'c76');
    const items = Array.from({ length: 2000 }, (_, i) => ({ name: `bulk request ${i}`, request: { method: 'GET', url: { raw: `https://bulk.test/${i}` } } }));
    const imp = await api.post('/api/collections/import', {
      data: { workspaceId: wsId, collection: { info: { name: 'Big', schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json' }, item: items } },
    });
    expect(imp.ok(), await imp.text()).toBeTruthy();
    await page.reload();
    await treeNode(page, 'Big').click();
    await expect(page.getByTestId('node-bulk request 5')).toBeVisible();
    const lat = await page.evaluate(async () => {
      // Mounting 2000 rows keeps the main thread busy (long tasks) for ~1-2s after the first row is visible. Wait for
      // a quiet period first, otherwise that settling work lands on a random keystroke and is counted as filter latency.
      await new Promise<void>(resolve => {
        let quiet = setTimeout(resolve, 600);
        const cap = setTimeout(resolve, 8000);
        new PerformanceObserver(() => { clearTimeout(quiet); quiet = setTimeout(() => { clearTimeout(cap); resolve(); }, 600); }).observe({ entryTypes: ['longtask'] });
      });
      const el = document.querySelector('input[placeholder="Filter requests…"]') as HTMLInputElement;
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      const times: number[] = [];
      let v = '';
      for (const ch of 'bulk req') {
        v += ch;
        const t0 = performance.now();
        setter.call(el, v);
        el.dispatchEvent(new Event('input', { bubbles: true }));
        await new Promise(r => requestAnimationFrame(() => setTimeout(r, 0)));
        times.push(performance.now() - t0);
        await new Promise(r => setTimeout(r, 250));
      }
      return times;
    });
    const max = Math.max(...lat);
    expect(max, `latencies ${lat.map(x => Math.round(x)).join(',')}`).toBeLessThan(200);
  });

  test('[C10.4] duplicating a request twice yields distinct names', async ({ page }) => {
    const { api, wsId } = await seedTreeUser(page, 'c104');
    const col = await (await api.post(`/api/workspaces/${wsId}/collections`, { data: { name: 'C104' } })).json();
    await api.post(`/api/collections/${idOf(col)}/requests`, { data: { name: 'GetUser', method: 'GET', url: 'https://u.test' } });
    await page.reload();
    await treeNode(page, 'C104').click();
    for (let i = 0; i < 2; i++) {
      await openNodeMenu(page, 'GetUser');
      await menuItem(page, /duplicate/i).click();
      await expect(page.locator('[data-testid^="node-GetUser"]')).toHaveCount(i + 2);
    }
    const names = await page.locator('[data-testid^="node-GetUser"]').evaluateAll(els => els.map(e => e.getAttribute('data-testid')));
    expect(new Set(names).size).toBe(names.length);
  });
});

test.describe('Tree operations (API)', () => {
  // these tests provoke 4xx/handled failures on purpose; the app records them in fperrors
  test.use({ allowFpErrors: [/server-auth|status code 40[013]/] });

  let seq = 0;
  const uniq = (p: string) => `${p}_${Date.now()}_${seq++}_${Math.floor(Math.random() * 1e5)}`;
  const ip = () => `10.${200 + (seq % 50)}.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250) + 1}`;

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

  async function newWorkspace(ctx: APIRequestContext, name = uniq('ws')) {
    const res = await ctx.post('/api/workspaces', { data: { name } });
    expect(res.ok(), 'create workspace').toBeTruthy();
    const ws = await res.json();
    return (ws.id ?? ws._id) as string;
  }


  test('[C2.2] renaming to an empty / whitespace-only name is rejected', async () => {
    const { ctx } = await newUser('c22');
    const wsId = await newWorkspace(ctx);
    const col = await (await ctx.post(`/api/workspaces/${wsId}/collections`, { data: { name: 'C' } })).json();
    const colId = col.id ?? col._id;
    expect((await ctx.put(`/api/collections/${colId}`, { data: { name: '   ' } })).status()).toBe(400);
    expect((await ctx.post(`/api/workspaces/${wsId}/collections`, { data: { name: '   ' } })).status()).toBe(400);
  });

  test('[C3.5] deleting a request nested in a folder and one at the root both work', async () => {
    const { ctx } = await newUser('c35');
    const wsId = await newWorkspace(ctx);
    const col = await (await ctx.post(`/api/workspaces/${wsId}/collections`, { data: { name: 'C' } })).json();
    const colId = col.id ?? col._id;
    const folder = await (await ctx.post(`/api/collections/${colId}/folders`, { data: { name: 'F' } })).json();
    const nested = await (await ctx.post(`/api/collections/${colId}/requests`, { data: { name: 'N', method: 'GET', url: 'http://x', folderId: folder.id ?? folder._id } })).json();
    const root = await (await ctx.post(`/api/collections/${colId}/requests`, { data: { name: 'R', method: 'GET', url: 'http://x' } })).json();
    expect((await ctx.delete(`/api/requests/${nested.id ?? nested._id}`)).status()).toBe(200);
    expect((await ctx.delete(`/api/requests/${root.id ?? root._id}`)).status()).toBe(200);
    expect((await ctx.get(`/api/requests/${nested.id ?? nested._id}`)).status()).toBe(404);
  });

  test('[SCALE-2] the tree answers 304 with no body for an unchanged tree, and a new ETag after an edit', async () => {
    const { ctx } = await newUser('sc2');
    const wsId = await newWorkspace(ctx);
    const col = await (await ctx.post(`/api/workspaces/${wsId}/collections`, { data: { name: 'C' } })).json();
    const colId = col.id ?? col._id;
    const req = await (await ctx.post(`/api/collections/${colId}/requests`, { data: { name: 'R', method: 'GET', url: 'http://x' } })).json();
    const url = `/api/workspaces/${wsId}/tree?full=1`;

    const first = await ctx.get(url);
    expect(first.status()).toBe(200);
    const etag = first.headers()['etag'];
    expect(etag).toMatch(/^"/); // strong
    expect(first.headers()['cache-control']).toMatch(/no-cache/);

    const again = await ctx.get(url, { headers: { 'If-None-Match': etag } });
    expect(again.status()).toBe(304);
    expect((await again.body()).length).toBe(0);

    expect((await ctx.put(`/api/requests/${req.id ?? req._id}`, { data: { name: 'R2' } })).ok()).toBeTruthy();
    const changed = await ctx.get(url, { headers: { 'If-None-Match': etag } });
    expect(changed.status()).toBe(200);
    expect(changed.headers()['etag']).not.toBe(etag);
    expect((await changed.json()).requests[0].name).toBe('R2');
  });

  test('[SCALE-2] another user never gets a 304 from someone else ETag', async () => {
    const owner = await newUser('sc2o');
    const other = await newUser('sc2x');
    const wsId = await newWorkspace(owner.ctx);
    const url = `/api/workspaces/${wsId}/tree?full=1`;
    const etag = (await owner.ctx.get(url)).headers()['etag'];
    expect(etag).toBeTruthy();
    expect((await other.ctx.get(url, { headers: { 'If-None-Match': etag } })).status()).toBe(403);
  });
});

test.describe("collection-menu", () => {
// Creates a collection named `name` in the user's personal workspace through the API and reloads.
async function seedCollection(page: import('@playwright/test').Page, name: string) {
  const wsList = await (await page.request.get('/api/workspaces')).json();
  const list = Array.isArray(wsList) ? wsList : wsList.workspaces;
  const ws = list.find((w: any) => w.isPersonal) ?? list[0];
  const wsId = ws.id ?? ws._id;
  expect((await page.request.post(`/api/workspaces/${wsId}/collections`, { data: { name } })).ok()).toBeTruthy();
  await page.reload();
  await expect(page.getByTestId('workspace-select')).toBeVisible();
}

// QA-62: the collection menu is one flat list and "Edit" does not say what it edits.
test('QA-62: collection menu is grouped with separators and Edit is named', async ({ page }) => {
  await registerUser(page, 'qa62', 'Menu User');

  await page.getByTestId('new-collection-empty-btn').click();
  await page.getByTestId('prompt-input').fill('Menu Col');
  await page.getByTestId('prompt-submit').click();

  const node = page.locator('[data-testid="node-container"]', { has: page.getByTestId('node-Menu Col') });
  await node.hover();
  await node.getByTestId('action-menu-btn').click();

  const menu = page.getByRole('menu', { name: 'Actions for Menu Col' });
  await expect(menu.getByRole('separator').first()).toBeVisible();
  expect(await menu.getByRole('separator').count()).toBeGreaterThanOrEqual(3);
  await expect(menu.getByRole('menuitem', { name: 'Settings…' })).toBeVisible();
  await expect(menu.getByRole('menuitem', { name: 'Edit', exact: true })).toHaveCount(0);
});

// QA-03/04/61/62: the item menu groups its actions, names "Edit Settings", and truncated tree names have a tooltip.
test('collection menu is grouped with separators and names Edit Settings', async ({ page }) => {
  await registerUser(page, 'treemenu');
  await createCollectionUi(page, 'Menu Col With A Very Long Name That Will Be Truncated In The Sidebar');
  const name = 'Menu Col With A Very Long Name That Will Be Truncated In The Sidebar';
  await expect(page.getByTestId(`node-${name}`)).toHaveAttribute('title', name);
  await openNodeMenu(page, name);
  await expect(page.getByTestId('action-menu-edit-settings')).toBeVisible();
  await expect(page.getByTestId('action-menu-separator').first()).toBeVisible();
  await expect(page.getByRole('menu')).toHaveCSS('opacity', '1');
});

test.describe('Collection menu and sort', () => {
  test('the collection menu offers New request, not Sort A-Z or Fork to Workspace; so does a folder menu', async ({ page }) => {
    await registerUser(page, 'colmenu');
    await createCollectionUi(page, 'Menu Col');
    await openNodeMenu(page, 'Menu Col');
    await expect(page.getByTestId('action-menu-duplicate')).toBeVisible();
    await expect(page.getByTestId('action-menu-copy-to-workspace')).toBeVisible();
    await expect(page.getByTestId('action-menu-new-request')).toBeVisible();
    for (const gone of ['sort-a-z', 'fork-to-workspace', 'duplicate-/-fork']) {
      await expect(page.getByTestId(`action-menu-${gone}`)).toHaveCount(0);
    }
    await page.keyboard.press('Escape');

    await addViaMenu(page, 'Menu Col', 'new-folder', 'Menu Folder');
    await openNodeMenu(page, 'Menu Folder');
    await expect(page.getByTestId('action-menu-new-folder')).toBeVisible();
    await expect(page.getByTestId('action-menu-new-request')).toBeVisible();
    await expect(page.getByTestId('action-menu-sort-a-z')).toHaveCount(0);
  });

});

test('a right-click menu closes when you right-click elsewhere or the window loses focus', async ({ page }) => {
  await registerUser(page, 'ctxopen');
  await seedCollection(page, 'Col');

  const menu = page.getByRole('menu');
  await page.getByTestId('node-Col').click({ button: 'right' });
  await expect(menu).toBeVisible();

  // Right-click on an area that has no menu of its own: the native menu would open, ours must close.
  await page.mouse.click(900, 10, { button: 'right' });
  await expect(menu).toBeHidden();

  // Window loses focus (alt-tab, click into an iframe).
  await page.getByTestId('node-Col').click({ button: 'right' });
  await expect(menu).toBeVisible();
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  await expect(menu).toBeHidden();
});

test('the gear next to a collection opens its settings without right-click', async ({ page }) => {
  await registerUser(page, 'gear');
  await seedCollection(page, 'Col');

  await page.getByTestId('node-Col').hover();
  await page.getByTestId('settings-Col').click();
  await expect(page.getByRole('dialog', { name: 'Settings: Col' })).toBeVisible();
  await expect(page.getByTestId('group-edit-variables-tab')).toBeVisible();
  // UX-J3: a real tab strip, and "Add variable" is a button.
  await page.getByTestId('group-edit-variables-tab').click();
  await expect(page.getByRole('tab', { name: /Variables/ })).toHaveAttribute('aria-selected', 'true');
  await page.getByRole('button', { name: 'Add variable' }).press('Enter');
  await expect(page.getByRole('textbox', { name: 'Variable, row 1' })).toBeVisible();
});

test('"Validate against WSDL" is in the menu of a WSDL-imported request only, and runs the check on the Body tab', async ({ page }) => {
  await registerUser(page, 'vmenu');
  const wsdl = `<?xml version="1.0"?><wsdl:definitions xmlns:wsdl="http://schemas.xmlsoap.org/wsdl/" xmlns:soap="http://schemas.xmlsoap.org/wsdl/soap/" xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:q="urn:q" targetNamespace="urn:q" name="Svc">
  <wsdl:types><xs:schema targetNamespace="urn:q" elementFormDefault="qualified"><xs:element name="Ping"><xs:complexType><xs:sequence><xs:element name="n" type="xs:int"/></xs:sequence></xs:complexType></xs:element></xs:schema></wsdl:types>
  <wsdl:message name="In"><wsdl:part name="parameters" element="q:Ping"/></wsdl:message>
  <wsdl:portType name="PT"><wsdl:operation name="Ping"><wsdl:input message="q:In"/></wsdl:operation></wsdl:portType>
  <wsdl:binding name="B" type="q:PT"><soap:binding style="document" transport="http://schemas.xmlsoap.org/soap/http"/><wsdl:operation name="Ping"><soap:operation soapAction="urn:q#Ping"/><wsdl:input><soap:body use="literal"/></wsdl:input></wsdl:operation></wsdl:binding>
  <wsdl:service name="S"><wsdl:port name="B" binding="q:B"><soap:address location="http://example.test/q"/></wsdl:port></wsdl:service></wsdl:definitions>`;
  const wsList = await (await page.request.get('/api/workspaces')).json();
  const wsId = (wsList.find((w: any) => w.isPersonal) ?? wsList[0])._id;
  const imp = await page.request.post('/api/import/wsdl', { data: { workspaceId: wsId, main: 'f0', files: [{ id: 'f0', name: 's.wsdl', content: wsdl }] } });
  expect(imp.ok(), await imp.text()).toBeTruthy();
  await seedCollection(page, 'Plain');
  await page.reload();
  await page.getByTestId('node-Svc').click();
  await page.getByTestId('node-S').click();
  await page.getByTestId('node-B').click();
  await page.getByTestId('node-Ping').click({ button: 'right' });
  await expect(page.getByTestId('context-menu-validate')).toBeVisible();
  await page.getByTestId('context-menu-validate').click();
  await expect(page.getByTestId('validation-summary')).toBeVisible({ timeout: 30000 });
  // UX P2-6: a fresh request passes as generated.
  await expect(page.getByTestId('validation-summary')).toContainText('Valid against B · Ping');

  await page.getByTestId('node-Plain').click({ button: 'right' });
  await expect(page.getByTestId('context-menu-validate')).toHaveCount(0);
});

/** SOAP-NEW-REQ: "New SOAP request…" on a collection (or folder) with a stored WSDL opens the operation picker. */
test('"New SOAP request…" picks operations of the stored WSDL and creates linked requests @electron', async ({ page }) => {
  await registerUser(page, 'soapnew');
  const wsdl = `<?xml version="1.0"?><wsdl:definitions xmlns:wsdl="http://schemas.xmlsoap.org/wsdl/" xmlns:soap="http://schemas.xmlsoap.org/wsdl/soap/" xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:q="urn:q" targetNamespace="urn:q" name="Svc">
  <wsdl:types><xs:schema targetNamespace="urn:q" elementFormDefault="qualified"><xs:element name="Ping"><xs:complexType><xs:sequence><xs:element name="n" type="xs:int"/></xs:sequence></xs:complexType></xs:element><xs:element name="Echo"><xs:complexType><xs:sequence><xs:element name="s" type="xs:string"/></xs:sequence></xs:complexType></xs:element><xs:element name="EchoResponse"><xs:complexType><xs:sequence><xs:element name="s" type="xs:string"/></xs:sequence></xs:complexType></xs:element></xs:schema></wsdl:types>
  <wsdl:message name="In"><wsdl:part name="parameters" element="q:Ping"/></wsdl:message>
  <wsdl:message name="EIn"><wsdl:part name="parameters" element="q:Echo"/></wsdl:message>
  <wsdl:message name="EOut"><wsdl:part name="parameters" element="q:EchoResponse"/></wsdl:message>
  <wsdl:portType name="PT"><wsdl:operation name="Ping"><wsdl:input message="q:In"/></wsdl:operation><wsdl:operation name="Echo"><wsdl:input message="q:EIn"/><wsdl:output message="q:EOut"/></wsdl:operation></wsdl:portType>
  <wsdl:binding name="B" type="q:PT"><soap:binding style="document" transport="http://schemas.xmlsoap.org/soap/http"/><wsdl:operation name="Ping"><soap:operation soapAction="urn:q#Ping"/><wsdl:input><soap:body use="literal"/></wsdl:input></wsdl:operation><wsdl:operation name="Echo"><soap:operation soapAction="urn:q#Echo"/><wsdl:input><soap:body use="literal"/></wsdl:input><wsdl:output><soap:body use="literal"/></wsdl:output></wsdl:operation></wsdl:binding>
  <wsdl:service name="S"><wsdl:port name="B" binding="q:B"><soap:address location="http://example.test/q"/></wsdl:port></wsdl:service></wsdl:definitions>`;
  const wsList = await (await page.request.get('/api/workspaces')).json();
  const wsId = (wsList.find((w: any) => w.isPersonal) ?? wsList[0])._id;
  const imp = await page.request.post('/api/import/wsdl', { data: { workspaceId: wsId, main: 'f0', files: [{ id: 'f0', name: 's.wsdl', content: wsdl }] } });
  expect(imp.ok(), await imp.text()).toBeTruthy();
  await seedCollection(page, 'Plain');
  await page.reload();
  await page.getByTestId('node-Svc').click();
  await page.getByTestId('node-S').click();
  await page.getByTestId('node-B').click();
  await page.getByTestId('node-Svc').click({ button: 'right' });
  await page.getByTestId('context-menu-new-soap-request').click();
  const picker = page.getByTestId('soap-op-picker');
  await expect(picker.getByTestId('soap-op-row')).toHaveCount(2);
  await expect(picker.getByTestId('soap-op-version')).toHaveText('SOAP 1.1');
  await expect(picker.getByTestId('soap-op-schema')).toHaveCount(0); // one WSDL: no picker for it
  await expect(picker.locator('[data-op$="#Ping"]')).toContainText('one-way');
  await expect(picker.locator('[data-op$="#Ping"]')).toContainText('1 in folder');
  await expect(picker.locator('[data-op$="#Echo"]')).toContainText('out tns:EchoResponse');
  await expect(picker.getByTestId('soap-op-target')).toHaveValue('auto');
  await picker.getByTestId('soap-op-search').fill('zzz');
  await expect(picker.getByTestId('soap-op-empty')).toBeVisible();
  await picker.getByTestId('soap-op-search').fill('urn:q#Echo');
  await expect(picker.getByTestId('soap-op-row')).toHaveCount(1);
  await picker.getByTestId('soap-op-search').fill('');
  await expect(picker.getByTestId('soap-op-create')).toBeDisabled();
  await picker.locator('[data-op$="#Ping"] input').check();
  await expect(picker.getByTestId('soap-op-name')).toHaveValue('Ping (2)');
  await picker.getByTestId('soap-op-create').click();
  await expect(picker).toHaveCount(0);
  await expect(page.getByTestId('node-Ping (2)')).toBeVisible();
  await expect(page.getByTestId('request-url-input')).toContainText('http://example.test/q');
  // From a folder: it is the default target; several operations at once go there (keyboard: arrows + Space).
  await page.getByTestId('node-B').click({ button: 'right' });
  await page.getByTestId('context-menu-new-soap-request').click();
  await expect(picker.getByTestId('soap-op-target').locator('option:checked')).toHaveText('S / B');
  await expect(picker.getByTestId('soap-op-row')).toHaveCount(2);
  await expect(picker.getByTestId('soap-op-search')).toBeFocused();
  await picker.getByTestId('soap-op-search').press('ArrowDown');
  await page.keyboard.press('Space');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Space');
  await expect(picker.getByTestId('soap-op-create')).toHaveText('Create 2 requests');
  await picker.getByTestId('soap-op-create').click();
  await expect(page.getByTestId('toast-success').filter({ hasText: 'Created 2 requests' })).toBeVisible();
  await expect(page.getByTestId('node-Ping (3)')).toBeVisible();
  await expect(page.getByTestId('node-Echo (2)')).toBeVisible();
  // A collection without a WSDL has no such item.
  await page.getByTestId('node-Plain').click({ button: 'right' });
  await expect(page.getByTestId('context-menu-new-soap-request')).toHaveCount(0);
});

/** "New SOAP request…" used to show only after the collection had been expanded once in the session. */
test('"New SOAP request…" is offered on a WSDL collection that was never expanded', async ({ page }) => {
  await registerUser(page, 'soapnx');
  const wsdl = `<?xml version="1.0"?><wsdl:definitions xmlns:wsdl="http://schemas.xmlsoap.org/wsdl/" xmlns:soap="http://schemas.xmlsoap.org/wsdl/soap/" xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:q="urn:q" targetNamespace="urn:q" name="Svc">
  <wsdl:types><xs:schema targetNamespace="urn:q" elementFormDefault="qualified"><xs:element name="Ping"><xs:complexType><xs:sequence><xs:element name="n" type="xs:int"/></xs:sequence></xs:complexType></xs:element></xs:schema></wsdl:types>
  <wsdl:message name="In"><wsdl:part name="parameters" element="q:Ping"/></wsdl:message>
  <wsdl:portType name="PT"><wsdl:operation name="Ping"><wsdl:input message="q:In"/></wsdl:operation></wsdl:portType>
  <wsdl:binding name="B" type="q:PT"><soap:binding style="document" transport="http://schemas.xmlsoap.org/soap/http"/><wsdl:operation name="Ping"><soap:operation soapAction="urn:q#Ping"/><wsdl:input><soap:body use="literal"/></wsdl:input></wsdl:operation></wsdl:binding>
  <wsdl:service name="S"><wsdl:port name="B" binding="q:B"><soap:address location="http://example.test/q"/></wsdl:port></wsdl:service></wsdl:definitions>`;
  const wsList = await (await page.request.get('/api/workspaces')).json();
  const wsId = (wsList.find((w: any) => w.isPersonal) ?? wsList[0])._id;
  const imp = await page.request.post('/api/import/wsdl', { data: { workspaceId: wsId, main: 'f0', files: [{ id: 'f0', name: 's.wsdl', content: wsdl }] } });
  expect(imp.ok(), await imp.text()).toBeTruthy();
  await seedCollection(page, 'Plain');
  await expect(page.getByTestId('node-S')).toHaveCount(0); // still collapsed
  await page.getByTestId('node-Svc').click({ button: 'right' });
  await expect(page.getByTestId('context-menu-new-soap-request')).toBeVisible();
  await page.getByTestId('context-menu-new-soap-request').click();
  await expect(page.getByTestId('soap-op-picker').getByTestId('soap-op-row')).toHaveCount(1);
  await page.getByTestId('soap-op-cancel').click();
  await page.getByTestId('node-Plain').click({ button: 'right' });
  await expect(page.getByTestId('context-menu-new-soap-request')).toHaveCount(0);
});

/** UX P2-16 + P3: picker load errors (Retry; a missing WSDL offers Import), the selection count, the toast, the Body tab. */
test.describe('SOAP operation picker states', () => {
// The 500 below is provoked on purpose.
test.use({ allowFpErrors: [/status code 500/] });
test('the SOAP operation picker: Retry on a load error, Import WSDL… when it is gone; hidden selections are said; Created N requests in S / B; a single request opens on Body', async ({ page }) => {
  await registerUser(page, 'soappick');
  const wsdl = `<?xml version="1.0"?><wsdl:definitions xmlns:wsdl="http://schemas.xmlsoap.org/wsdl/" xmlns:soap="http://schemas.xmlsoap.org/wsdl/soap/" xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:q="urn:q" targetNamespace="urn:q" name="Svc">
  <wsdl:types><xs:schema targetNamespace="urn:q" elementFormDefault="qualified"><xs:element name="Ping" type="xs:int"/><xs:element name="Echo" type="xs:string"/></xs:schema></wsdl:types>
  <wsdl:message name="In"><wsdl:part name="parameters" element="q:Ping"/></wsdl:message><wsdl:message name="EIn"><wsdl:part name="parameters" element="q:Echo"/></wsdl:message>
  <wsdl:portType name="PT"><wsdl:operation name="Ping"><wsdl:input message="q:In"/></wsdl:operation><wsdl:operation name="Echo"><wsdl:input message="q:EIn"/></wsdl:operation></wsdl:portType>
  <wsdl:binding name="B" type="q:PT"><soap:binding style="document" transport="http://schemas.xmlsoap.org/soap/http"/><wsdl:operation name="Ping"><soap:operation soapAction="urn:q#Ping"/><wsdl:input><soap:body use="literal"/></wsdl:input></wsdl:operation><wsdl:operation name="Echo"><soap:operation soapAction="urn:q#Echo"/><wsdl:input><soap:body use="literal"/></wsdl:input></wsdl:operation></wsdl:binding>
  <wsdl:service name="S"><wsdl:port name="B" binding="q:B"><soap:address location="http://example.test/q"/></wsdl:port></wsdl:service></wsdl:definitions>`;
  const wsList = await (await page.request.get('/api/workspaces')).json();
  const wsId = (wsList.find((w: any) => w.isPersonal) ?? wsList[0])._id;
  expect((await page.request.post('/api/import/wsdl', { data: { workspaceId: wsId, main: 'f0', files: [{ id: 'f0', name: 's.wsdl', content: wsdl }] } })).ok()).toBeTruthy();
  await page.reload();
  const picker = page.getByTestId('soap-op-picker');
  const openPicker = async () => { await page.getByTestId('node-Svc').click({ button: 'right' }); await page.getByTestId('context-menu-new-soap-request').click(); };
  // A server error is not "the WSDL is gone": its own state, with Retry.
  let fail = 500;
  await page.route(/\/api\/schemas\/[^/]+\/operations$/, (route) => (fail ? route.fulfill({ status: fail, contentType: 'application/json', body: '{"message":"boom"}' }) : route.fallback()));
  await openPicker();
  await expect(picker.getByTestId('soap-op-error')).toContainText('could not be loaded');
  await expect(picker.getByTestId('soap-op-schema-missing')).toHaveCount(0);
  fail = 0;
  await picker.getByTestId('soap-op-retry').click();
  await expect(picker.getByTestId('soap-op-row')).toHaveCount(2);
  await picker.getByTestId('soap-op-cancel').click();
  // 404: the WSDL is gone; Import WSDL… opens the import on the WSDL tab.
  fail = 404;
  await openPicker();
  await expect(picker.getByTestId('soap-op-schema-missing')).toBeVisible();
  await picker.getByTestId('soap-op-import-wsdl').click();
  await expect(picker).toHaveCount(0);
  await expect(page.getByTestId('import-wsdl-text')).toBeVisible();
  await page.keyboard.press('Escape');
  fail = 0;
  // A selection hidden by the search is still counted, and the footer says so.
  await openPicker();
  await expect(picker.getByTestId('soap-op-search')).toHaveAttribute('placeholder', /…$/);
  // One focus ring (the field's border), not a second outline on the input inside it.
  await picker.getByTestId('soap-op-search').focus();
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Tab');
  await expect(picker.getByTestId('soap-op-search')).toBeFocused();
  expect(await picker.getByTestId('soap-op-search').evaluate((el) => getComputedStyle(el).outlineStyle)).toBe('none');
  await picker.locator('[data-op$="#Ping"] input').check();
  await picker.getByTestId('soap-op-search').fill('Echo');
  await expect(picker.getByTestId('soap-op-selected')).toHaveText('1 selected (1 hidden by the search)');
  await picker.getByTestId('soap-op-search').fill('');
  await picker.locator('[data-op$="#Echo"] input').check();
  await picker.getByTestId('soap-op-create').click();
  await expect(page.getByTestId('toast-success').filter({ hasText: 'Created 2 requests in S / B' })).toBeVisible();
  // One request: it opens on the Body tab (the sample body is what to edit).
  await openPicker();
  await picker.locator('[data-op$="#Echo"] input').check();
  await picker.getByTestId('soap-op-create').click();
  await expect(page.getByTestId('req-tab-body')).toHaveAttribute('aria-selected', 'true');
});
});

/** UX P1-4: on a phone the picker rows keep the operation name readable; the checkbox is a 24px target. */
test('the SOAP operation picker shows full operation names at 375px', async ({ page }) => {
  await registerUser(page, 'soapphone');
  const op = 'GetCustomerAccountStatementHistory';
  const wsdl = `<?xml version="1.0"?><wsdl:definitions xmlns:wsdl="http://schemas.xmlsoap.org/wsdl/" xmlns:soap="http://schemas.xmlsoap.org/wsdl/soap/" xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:q="urn:q" targetNamespace="urn:q" name="PSvc">
  <wsdl:types><xs:schema targetNamespace="urn:q" elementFormDefault="qualified"><xs:element name="${op}Request"><xs:complexType><xs:sequence><xs:element name="n" type="xs:int"/></xs:sequence></xs:complexType></xs:element><xs:element name="${op}Response" type="xs:string"/></xs:schema></wsdl:types>
  <wsdl:message name="In"><wsdl:part name="parameters" element="q:${op}Request"/></wsdl:message><wsdl:message name="Out"><wsdl:part name="parameters" element="q:${op}Response"/></wsdl:message>
  <wsdl:portType name="PT"><wsdl:operation name="${op}"><wsdl:input message="q:In"/><wsdl:output message="q:Out"/></wsdl:operation></wsdl:portType>
  <wsdl:binding name="B" type="q:PT"><soap:binding style="document" transport="http://schemas.xmlsoap.org/soap/http"/><wsdl:operation name="${op}"><soap:operation soapAction="http://example.test/very/long/action/${op}"/><wsdl:input><soap:body use="literal"/></wsdl:input><wsdl:output><soap:body use="literal"/></wsdl:output></wsdl:operation></wsdl:binding>
  <wsdl:service name="S"><wsdl:port name="B" binding="q:B"><soap:address location="http://example.test/q"/></wsdl:port></wsdl:service></wsdl:definitions>`;
  const wsList = await (await page.request.get('/api/workspaces')).json();
  const wsId = (wsList.find((w: any) => w.isPersonal) ?? wsList[0])._id;
  expect((await page.request.post('/api/import/wsdl', { data: { workspaceId: wsId, main: 'f0', files: [{ id: 'f0', name: 's.wsdl', content: wsdl }] } })).ok()).toBeTruthy();
  await page.reload();
  await page.getByTestId('node-PSvc').click({ button: 'right' });
  await page.getByTestId('context-menu-new-soap-request').click();
  await page.setViewportSize({ width: 375, height: 812 });
  const row = page.getByTestId('soap-op-picker').getByTestId('soap-op-row');
  await expect(row).toHaveCount(1);
  const name = row.getByTestId('soap-op-row-name');
  await expect(name).toHaveText(op);
  expect(await name.evaluate((el) => el.scrollWidth <= el.clientWidth + 1), 'name not cut').toBe(true);
  const box = await row.locator('input[type=checkbox]').boundingBox();
  expect(Math.min(box!.width, box!.height)).toBeGreaterThanOrEqual(24);
  expect(await row.evaluate((el) => el.scrollWidth <= el.clientWidth + 1), 'row does not overflow').toBe(true);
  // Tapping the meta line toggles the row.
  await row.locator('[id^="om-"]').click();
  await expect(row.locator('input[type=checkbox]')).toBeChecked();
});

/** WSDL-REFRESH: "Refresh WSDL…" sits after "New SOAP request…" on a WSDL collection and its service/port folders. */
test('"Refresh WSDL…" is in the menu of a WSDL collection and its folders, after "New SOAP request…"', async ({ page }) => {
  await registerUser(page, 'wsdlrefreshmenu');
  const wsdl = `<?xml version="1.0"?><wsdl:definitions xmlns:wsdl="http://schemas.xmlsoap.org/wsdl/" xmlns:soap="http://schemas.xmlsoap.org/wsdl/soap/" xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:q="urn:q" targetNamespace="urn:q" name="RSvc">
  <wsdl:types><xs:schema targetNamespace="urn:q" elementFormDefault="qualified"><xs:element name="Ping" type="xs:string"/></xs:schema></wsdl:types>
  <wsdl:message name="In"><wsdl:part name="parameters" element="q:Ping"/></wsdl:message>
  <wsdl:portType name="PT"><wsdl:operation name="Ping"><wsdl:input message="q:In"/></wsdl:operation></wsdl:portType>
  <wsdl:binding name="B" type="q:PT"><soap:binding style="document" transport="http://schemas.xmlsoap.org/soap/http"/><wsdl:operation name="Ping"><soap:operation soapAction="urn:q#Ping"/><wsdl:input><soap:body use="literal"/></wsdl:input></wsdl:operation></wsdl:binding>
  <wsdl:service name="RS"><wsdl:port name="RP" binding="q:B"><soap:address location="http://example.test/q"/></wsdl:port></wsdl:service></wsdl:definitions>`;
  const wsList = await (await page.request.get('/api/workspaces')).json();
  const wsId = (wsList.find((w: any) => w.isPersonal) ?? wsList[0])._id;
  expect((await page.request.post('/api/import/wsdl', { data: { workspaceId: wsId, main: 'f0', files: [{ id: 'f0', name: 'r.wsdl', content: wsdl }] } })).ok()).toBeTruthy();
  await seedCollection(page, 'PlainR');
  await page.getByTestId('node-RSvc').click();
  await page.getByTestId('node-RS').click();
  for (const node of ['RSvc', 'RS', 'RP']) {
    await page.getByTestId(`node-${node}`).click({ button: 'right' });
    const items = page.getByRole('menuitem');
    await expect(page.getByTestId('context-menu-refresh-wsdl')).toBeVisible();
    const labels = await items.allTextContents();
    expect(labels.findIndex((l) => l.includes('Refresh WSDL')), node).toBe(labels.findIndex((l) => l.includes('New SOAP request')) + 1);
    await page.keyboard.press('Escape');
  }
  await page.getByTestId('node-RSvc').click({ button: 'right' });
  await page.getByTestId('context-menu-refresh-wsdl').click();
  await expect(page.getByTestId('wsdl-refresh-dialog')).toBeVisible();
  await page.getByTestId('wsdl-refresh-cancel').click();
  await expect(page.getByTestId('wsdl-refresh-dialog')).toHaveCount(0);
  await page.getByTestId('node-PlainR').click({ button: 'right' });
  await expect(page.getByTestId('context-menu-refresh-wsdl')).toHaveCount(0);
});
});

test.describe('Find and replace', () => {
  /** FRCol with "FR Root" at the top and "FR Nested" inside FRFolder, both on old.example.test. */
  async function seed(page: import('@playwright/test').Page) {
    await registerUser(page, 'findreplace');
    const wss = await (await page.request.get('/api/workspaces')).json();
    const wsId = (wss.find((w: any) => w.isPersonal) ?? wss[0])._id;
    const col = await (await page.request.post(`/api/workspaces/${wsId}/collections`, { data: { name: 'FRCol' } })).json();
    const folder = await (await page.request.post(`/api/collections/${col._id}/folders`, { data: { name: 'FRFolder' } })).json();
    const make = async (data: object) => {
      const res = await page.request.post(`/api/collections/${col._id}/requests`, { data });
      expect(res.ok(), await res.text()).toBeTruthy();
      return (await res.json())._id as string;
    };
    const header = { key: 'X-Old', value: '1', enabled: true };
    const root = await make({ name: 'FR Root', method: 'GET', url: 'http://old.example.test/a', headers: [header] });
    const nested = await make({ name: 'FR Nested', method: 'GET', url: 'http://old.example.test/b', folderId: folder._id, headers: [header] });
    await page.reload();
    await page.getByTestId('node-FRCol').click();
    await expect(page.getByTestId('node-FRFolder')).toBeVisible();
    const stored = async (id: string) => (await page.request.get(`/api/requests/${id}`)).json();
    return { root, nested, stored };
  }
  const menu = async (page: import('@playwright/test').Page, node: string, item: 'find-replace' | 'bulk-edit') => {
    await page.getByTestId(`node-${node}`).click({ button: 'right' });
    await page.getByTestId('context-menu-find-replace').click();
    await expect(page.getByTestId('find-replace-dialog')).toBeVisible();
    // One menu item (UX-1230-30): set / add / remove is the dialog's second tab.
    if (item === 'bulk-edit') await page.getByTestId('fr-tab-bulk').click();
  };

  test('the menu item reaches both tabs of the dialog; URL text: dismiss, replace one, then Replace All after a confirm', async ({ page }) => {
    const { root, nested, stored } = await seed(page);
    const dialog = page.getByTestId('find-replace-dialog');
    for (const node of ['FRCol', 'FRFolder']) {
      // UX-F-t: the dialog is "Find and replace" everywhere.
      await page.getByTestId(`node-${node}`).click({ button: 'right' });
      await expect(page.getByTestId('context-menu-find-replace')).toHaveText('Find and replace…');
      await expect(page.getByTestId('context-menu-bulk-edit')).toHaveCount(0);
      await page.keyboard.press('Escape');
      await menu(page, node, 'bulk-edit');
      await expect(dialog.getByTestId('fr-tab-bulk')).toHaveText('Find and replace fields (set, add, remove)');
      await expect(dialog.getByTestId('bulk-pick-headers')).toBeVisible();
      await page.keyboard.press('Escape'); // empty form: closes at once
      await expect(dialog).toHaveCount(0);
      await menu(page, node, 'find-replace');
      await expect(dialog.getByLabel('Find', { exact: true })).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(dialog).toHaveCount(0);
    }

    await menu(page, 'FRCol', 'find-replace');
    await dialog.getByLabel('Find', { exact: true }).fill('old.example.test');
    await dialog.getByLabel('Replace with').fill('new.example.test');
    const count = dialog.getByTestId('fr-count');
    await expect(count).toHaveText('2 matches in 2 requests');

    await dialog.getByRole('button', { name: 'Dismiss match' }).first().click();
    await expect(count).toHaveText('1 match in 1 request');
    await dialog.getByRole('button', { name: 'Show again' }).click();
    await expect(count).toHaveText('2 matches in 2 requests');

    // A dismissal survives the new search that follows a single Replace.
    await dialog.getByRole('region', { name: 'FR Nested' }).getByRole('button', { name: 'Dismiss match' }).click();
    await dialog.getByRole('region', { name: 'FR Root' }).getByRole('button', { name: /^Replace: / }).click();
    await expect(count).toHaveText('0 matches in 0 requests');
    await expect(dialog.getByTestId('fr-replace-all')).toBeDisabled();
    await dialog.getByRole('button', { name: 'Show again' }).click();
    await expect(count).toHaveText('1 match in 1 request');
    expect((await stored(root)).url).toBe('http://new.example.test/a');
    expect((await stored(nested)).url).toBe('http://old.example.test/b');

    await dialog.getByTestId('fr-replace-all').click();
    const confirm = page.getByTestId('fr-confirm');
    await expect(confirm).toContainText('Replace 1 match in 1 request');
    await expect(confirm).toContainText('This cannot be undone.');
    await expect(confirm.getByTestId('confirm-cancel-btn')).toBeFocused();
    await page.keyboard.press('Escape'); // closes only the confirm
    await expect(confirm).toHaveCount(0);
    await expect(dialog).toBeVisible();
    await dialog.getByTestId('fr-replace-all').click();
    await confirm.getByTestId('confirm-btn').click();
    await expect(dialog.getByText('No results', { exact: true })).toBeVisible();
    expect((await stored(nested)).url).toBe('http://new.example.test/b');

    await page.keyboard.press('Escape'); // typed values: nothing is saved here, so it closes at once
    await expect(page.getByText('Discard your changes?')).toHaveCount(0);
    await expect(dialog).toHaveCount(0);
  });

  test('bulk edit: folder scope, query add and reset, headers reset, set auth, add a snippet', async ({ page }) => {
    const { root, nested, stored } = await seed(page);
    const dialog = page.getByTestId('find-replace-dialog');
    const apply = async () => {
      await expect(dialog.getByTestId('fr-apply')).toHaveText('Apply to 1 request');
      await dialog.getByTestId('fr-apply').click();
      await page.getByTestId('fr-confirm').getByTestId('confirm-btn').click();
      await expect(page.getByTestId('fr-confirm')).toHaveCount(0);
    };
    await menu(page, 'FRFolder', 'bulk-edit');

    await dialog.getByTestId('bulk-pick-query').click();
    await dialog.getByLabel('Param name').fill('limit');
    await dialog.getByLabel('Value', { exact: true }).fill('5');
    await apply();
    await expect.poll(async () => (await stored(nested)).url).toBe('http://old.example.test/b?limit=5');
    await dialog.getByRole('button', { name: 'Reset all' }).click();
    await apply();
    await expect.poll(async () => (await stored(nested)).url).toBe('http://old.example.test/b');

    await dialog.getByRole('radio', { name: 'Headers' }).click();
    await apply();
    await expect.poll(async () => (await stored(nested)).headers.length).toBe(0);

    await dialog.getByRole('radio', { name: 'Auth' }).click();
    await dialog.getByRole('textbox', { name: 'Token' }).fill('{{token}}');
    await apply();
    await expect.poll(async () => (await stored(nested)).auth.bearer?.token).toBe('{{token}}');

    await dialog.getByRole('radio', { name: 'Tests' }).click();
    await dialog.getByLabel('Code to add').fill('console.log("added")');
    await apply();
    await expect.poll(async () => (await stored(nested)).testScript).toBe('console.log("added")');

    // Everything stayed inside the folder.
    const outside = await stored(root);
    expect(outside.url).toBe('http://old.example.test/a');
    expect(outside.headers).toHaveLength(1);
    expect(outside.testScript || '').toBe('');
  });

  test('on a phone the bulk edit sheet takes the full screen width', async ({ page }) => {
    await seed(page);
    await menu(page, 'FRCol', 'bulk-edit');
    await page.setViewportSize({ width: 375, height: 812 });
    const dialog = page.getByTestId('find-replace-dialog');
    await dialog.getByTestId('bulk-pick-query').click();
    // An empty wrapper next to the panel took half the bottom-sheet row.
    await expect.poll(async () => (await dialog.boundingBox())!.width).toBe(375);
    await expect.poll(() => dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  });
});

// FOLDER-CYCLE: two opposite moves at once both passed the "not into itself" check, and both folders left the tree.
test('[FOLDER-CYCLE] moving two folders into each other at the same moment keeps both reachable', async ({ page }) => {
  await registerUser(page, 'foldercycle');
  const api = page.request;
  const ws = (await (await api.get('/api/workspaces')).json())[0]._id;
  const col = (await (await api.post(`/api/workspaces/${ws}/collections`, { data: { name: 'Cycle' } })).json())._id;
  const mk = async (name: string) => (await (await api.post(`/api/collections/${col}/folders`, { data: { name } })).json())._id;
  for (let i = 0; i < 3; i++) {
    const a = await mk(`a${i}`), b = await mk(`b${i}`);
    const moves = await Promise.all([
      api.put(`/api/folders/${a}`, { data: { parentFolderId: b } }),
      api.put(`/api/folders/${b}`, { data: { parentFolderId: a } }),
    ]);
    expect(moves.map(r => r.status()).sort()).toEqual([200, 400]);
  }
});

// DESCRIPTIONS (docs/plans/descriptions-spec.md): Description is the first tab of Edit settings, which opens on it.
test.describe('[DESCRIPTIONS] collection and folder description in Edit settings', () => {
  const idOf = (o: any): string => o.id ?? o._id;
  async function seedDocs(page: Page) {
    await registerUser(page, 'grpdesc');
    const ws = (await (await page.request.get('/api/workspaces')).json()).find((w: any) => w.isPersonal);
    const col = await (await page.request.post(`/api/workspaces/${idOf(ws)}/collections`, { data: { name: 'Orders API' } })).json();
    const folder = await (await page.request.post(`/api/collections/${idOf(col)}/folders`, { data: { name: 'Payments' } })).json();
    await page.reload();
    await expect(page.getByTestId('node-Orders API')).toBeVisible();
    return { wsId: idOf(ws), colId: idOf(col), folderId: idOf(folder) };
  }
  const collectionDescription = async (page: Page, wsId: string, colId: string) =>
    (await (await page.request.get(`/api/workspaces/${wsId}/collections`)).json()).find((c: any) => idOf(c) === colId)?.description ?? '';
  const folderDescription = async (page: Page, colId: string, folderId: string) =>
    (await (await page.request.get(`/api/collections/${colId}/folders`)).json()).find((f: any) => idOf(f) === folderId)?.description ?? '';

  test('Edit settings opens on Description; a collection description is written, previewed and saved with Save or Cmd/Ctrl+S', async ({ page }) => {
    const { wsId, colId } = await seedDocs(page);
    await openNodeMenu(page, 'Orders API');
    await page.getByTestId('action-menu-edit-settings').click();
    const dialog = page.getByRole('dialog', { name: 'Settings: Orders API' });
    // Description first, before Variables.
    const first = dialog.locator('[data-testid="group-tab-Description"], [data-testid="group-edit-variables-tab"]').first();
    await expect(first).toHaveAttribute('data-testid', 'group-tab-Description');
    const input = dialog.getByTestId('group-desc-input');
    await expect(input).toBeVisible(); // empty: opens in Write
    await expect(input).toHaveAttribute('placeholder', 'Add a description so people know what this collection is for.');
    await expect(dialog.getByTestId('group-unsaved')).toHaveCount(0);
    await input.fill('# Orders API\n\n1. Pick the `dev` environment.\n2. Fill in `token`.\n\n| Code | Meaning |\n|---|:---:|\n| 201 | Created |');
    await expect(dialog.getByTestId('group-unsaved')).toHaveText('Unsaved changes');
    await dialog.getByTestId('group-desc-preview-tab').click();
    const drawn = dialog.getByTestId('group-desc-preview');
    await expect(drawn.locator('h1')).toHaveText('Orders API');
    await expect(drawn.locator('ol li')).toHaveCount(2);
    await expect(drawn.locator('table th').nth(1)).toHaveText('Meaning');
    await dialog.getByTestId('group-edit-save-btn').click();
    await expect(dialog).toHaveCount(0);
    await expect.poll(() => collectionDescription(page, wsId, colId)).toContain('# Orders API');

    // Opened again: Preview (there is text); Cmd/Ctrl+S saves the dialog.
    await openNodeMenu(page, 'Orders API');
    await page.getByTestId('action-menu-edit-settings').click();
    await expect(dialog.getByTestId('group-desc-preview').locator('h1')).toHaveText('Orders API');
    await dialog.getByTestId('group-desc-write').click();
    await dialog.getByTestId('group-desc-input').fill('Short intro.');
    await page.keyboard.press('Control+s');
    await expect(dialog).toHaveCount(0);
    await expect.poll(() => collectionDescription(page, wsId, colId)).toBe('Short intro.');
  });

  test('closing a folder\'s Edit settings with unsaved changes asks Discard changes?; Keep editing keeps the text, Discard drops it', async ({ page }) => {
    const { colId, folderId } = await seedDocs(page);
    await expandNode(page, 'Orders API');
    await openNodeMenu(page, 'Payments');
    await page.getByTestId('action-menu-edit-settings').click();
    const dialog = page.getByRole('dialog', { name: 'Settings: Payments' });
    await expect(dialog.getByTestId('group-desc-input')).toHaveAttribute('placeholder', 'Add a description so people know what this folder is for.');
    // Nothing changed: it closes at once.
    await dialog.getByTestId('group-edit-cancel').click();
    await expect(dialog).toHaveCount(0);

    await openNodeMenu(page, 'Payments');
    await page.getByTestId('action-menu-edit-settings').click();
    await dialog.getByTestId('group-desc-input').fill('All payment calls.');
    const ask = page.getByTestId('discard-dialog');
    for (const close of [
      () => dialog.getByTestId('group-edit-cancel').click(),
      () => dialog.getByRole('button', { name: 'Close' }).click(),
      () => page.keyboard.press('Escape'),
    ]) {
      await close();
      await expect(ask).toContainText('Discard changes?');
      await expect(ask).toContainText('Your changes to Payments are not saved.');
      await ask.getByTestId('discard-keep').click();
      await expect(ask).toHaveCount(0);
      await expect(dialog.getByTestId('group-desc-input')).toHaveValue('All payment calls.');
    }
    // Escape on the question is Keep editing too.
    await dialog.getByTestId('group-edit-cancel').click();
    await page.keyboard.press('Escape');
    await expect(ask).toHaveCount(0);
    await expect(dialog).toBeVisible();
    await dialog.getByTestId('group-edit-cancel').click();
    await ask.getByTestId('discard-confirm').click();
    await expect(dialog).toHaveCount(0);
    expect(await folderDescription(page, colId, folderId)).toBe('');
  });

  // R5-SETTINGS-LOST-UPDATE / R5-SETTINGS-STALE-DRAFT / R5-DOT-MEANING
  test('a settings dialog shows the newer-version banner after another save, Save asks instead of overwriting, and reopening drops the draft', async ({ page }) => {
    const { wsId, colId } = await seedDocs(page);
    await openNodeMenu(page, 'Orders API');
    await page.getByTestId('action-menu-edit-settings').click();
    const dialog = page.getByRole('dialog', { name: 'Settings: Orders API' });
    await dialog.getByTestId('group-desc-input').fill('My draft');
    // Someone else saves settings meanwhile (no baseVersion = an unversioned writer, like another tool).
    expect((await page.request.put(`/api/collections/${colId}`, { data: { description: 'Theirs' } })).status()).toBe(200);
    await expect(dialog.getByTestId('group-conflict-banner')).toContainText('A newer version was saved by');
    await expect(dialog.getByTestId('group-desc-input')).toHaveValue('My draft');
    await expect(dialog.getByTestId('group-conflict-banner')).toContainText('Saving asks before replacing it.');
    // R6-SETTINGS-KEEP-OVERWRITE: Keep my edits only hides the banner; Save still asks before replacing Theirs.
    await dialog.getByTestId('group-conflict-keep').click();
    await expect(dialog.getByTestId('group-conflict-banner')).toHaveCount(0);
    await dialog.getByTestId('group-edit-save-btn').click();
    await expect(page.getByText('A newer version of these settings exists on the server')).toBeVisible();
    await page.getByTestId('confirm-cancel-btn').click();
    expect(await collectionDescription(page, wsId, colId)).toBe('Theirs');
    await dialog.getByTestId('group-edit-save-btn').click();
    await page.getByRole('button', { name: 'Load server version' }).click();
    await expect(page.getByText('Your unsaved edits in this dialog will be discarded')).toBeVisible();
    await page.getByTestId('confirm-btn').click();
    await expect(dialog.getByTestId('group-desc-preview')).toContainText('Theirs');
    // Load server version replaces the draft (already loaded above; the banner is gone, so only check the end state).
    // The loaded text opens in Preview (like any saved description).
    await expect(dialog.getByTestId('group-desc-preview')).toContainText('Theirs');
    await expect(dialog.getByTestId('group-conflict-banner')).toHaveCount(0);
    // A tab marker is never the unsaved dot.
    await expect(dialog.getByTestId('group-tab-Description')).not.toContainText('●');
    // Discard drops the draft: reopening shows the server text.
    await dialog.getByTestId('group-desc-write').click();
    await dialog.getByTestId('group-desc-input').fill('Unsaved again');
    await dialog.getByTestId('group-edit-cancel').click();
    await page.getByTestId('discard-confirm').click();
    await openNodeMenu(page, 'Orders API');
    await page.getByTestId('action-menu-edit-settings').click();
    await expect(dialog.getByTestId('group-desc-preview')).toContainText('Theirs');
    expect(await collectionDescription(page, wsId, colId)).toBe('Theirs');
  });

  // R6-SETTINGS-KEEP-OVERWRITE: a dialog nobody edited follows the newer version instead of showing a false banner
  test('an untouched settings dialog loads the newer version saved meanwhile, with a notice and no conflict banner', async ({ page }) => {
    const { wsId, colId } = await seedDocs(page);
    await openNodeMenu(page, 'Orders API');
    await page.getByTestId('action-menu-edit-settings').click();
    const dialog = page.getByRole('dialog', { name: 'Settings: Orders API' });
    expect((await page.request.put(`/api/collections/${colId}`, { data: { description: 'Bob wrote this' } })).status()).toBe(200);
    await expect(dialog.getByTestId('group-updated-notice')).toContainText('Loaded the newer version saved by');
    await expect(dialog.getByTestId('group-conflict-banner')).toHaveCount(0);
    await expect(dialog.getByTestId('group-desc-preview')).toContainText('Bob wrote this');
    await expect(dialog.getByTestId('group-unsaved')).toHaveCount(0);
    await dialog.getByTestId('group-updated-dismiss').click();
    await expect(dialog.getByTestId('group-updated-notice')).toHaveCount(0);
    // Save with nothing changed closes and leaves Bob's text.
    await dialog.getByTestId('group-edit-save-btn').click();
    await expect(dialog).toHaveCount(0);
    expect(await collectionDescription(page, wsId, colId)).toBe('Bob wrote this');
  });

  test('View Documentation shows "No description yet." and Add a description to an editor, which opens Edit settings on Description', async ({ page }) => {
    const { colId, folderId } = await seedDocs(page);
    await openNodeMenu(page, 'Orders API');
    await page.getByTestId('action-menu-view-documentation').click();
    const docs = page.getByTestId('documentation-modal');
    await expect(docs.getByTestId(`docs-empty-${colId}`)).toContainText('No description yet.');
    await expect(docs.getByTestId(`docs-empty-${folderId}`)).toContainText('No description yet.');
    await docs.getByTestId(`docs-add-${folderId}`).click();
    await expect(docs).toHaveCount(0);
    const dialog = page.getByRole('dialog', { name: 'Settings: Payments' });
    await dialog.getByTestId('group-desc-input').fill('Refunds and **charges**.');
    await dialog.getByTestId('group-edit-save-btn').click();
    await expect(dialog).toHaveCount(0);
    await expect.poll(() => folderDescription(page, colId, folderId)).toBe('Refunds and **charges**.');
    await openNodeMenu(page, 'Orders API');
    await page.getByTestId('action-menu-view-documentation').click();
    await expect(docs.getByTestId('doc-folder-Payments').getByTestId('doc-folder-description').locator('strong')).toHaveText('charges');
    await expect(docs.getByTestId(`docs-empty-${folderId}`)).toHaveCount(0);
  });

  test('over 100,000 characters Edit settings does not save, says why and shows the Description tab', async ({ page }) => {
    const { wsId, colId } = await seedDocs(page);
    await openNodeMenu(page, 'Orders API');
    await page.getByTestId('action-menu-edit-settings').click();
    const dialog = page.getByRole('dialog', { name: 'Settings: Orders API' });
    await dialog.getByTestId('group-desc-input').fill('a'.repeat(100_001));
    await expect(dialog.getByTestId('group-desc-count')).toHaveText('Too long: 100,001 / 100,000. Shorten it to save.');
    await dialog.getByTestId('group-edit-variables-tab').click();
    await dialog.getByTestId('group-edit-save-btn').click();
    await expect(page.getByTestId('toast-error').filter({ hasText: 'The description is longer than 100,000 characters.' })).toBeVisible();
    await expect(dialog).toBeVisible();
    await expect(dialog.getByTestId('group-desc-input')).toBeVisible(); // back on the Description tab
    expect(await collectionDescription(page, wsId, colId)).toBe('');
  });
});

test.describe('a failed move says so (UX-A9)', () => {
  test.use({ allowFpErrors: [/status code 500/] });
  test('[UX-A9] dragging a request into a folder that the server refuses shows why', async ({ page }) => {
    await registerUser(page, 'a9move');
    await createCollectionUi(page, 'Move Col');
    await addViaMenu(page, 'Move Col', 'new-folder', 'Target');
    await addViaMenu(page, 'Move Col', 'new-request', 'Mover');
    await page.route(/\/api\/requests\/[^/?]+$/, (r) => (r.request().method() === 'PUT' ? r.fulfill({ status: 500, json: { message: 'Database is busy' } }) : r.fallback()));
    await treeNode(page, 'Mover').dragTo(treeNode(page, 'Target'));
    const toast = page.getByTestId('toast-error');
    await expect(toast).toContainText('Could not move “Mover”');
    await expect(toast).toContainText('Database is busy');
  });
});

// UX-E3: a visible "New request / New folder" at the end of the tree (tree-new-item-prototype.html, option C).
test('[UX-E3] the buttons at the end of the tree create into the chosen place', async ({ page }) => {
  await registerUser(page, 'treenew');
  const area = page.getByTestId('tree-new');
  await expect(area.getByTestId('tree-new-caption')).toHaveText('a new collection “My requests”');
  await area.getByTestId('tree-new-folder').click();
  await page.getByTestId('tree-new-input').fill('Payments');
  await page.getByTestId('tree-new-input').press('Enter');
  await expect(treeNode(page, 'Payments')).toBeVisible();
  // The new folder is the place now.
  await expect(area.getByTestId('tree-new-caption')).toHaveText('My requests › Payments');
  await area.getByTestId('tree-new-request').click();
  await page.getByTestId('tree-new-input').fill('Charge');
  await page.getByTestId('tree-new-input').press('Enter');
  await expect(treeNode(page, 'Charge')).toBeVisible();
  await area.getByTestId('tree-new-where').click();
  await page.getByRole('menuitemradio', { name: 'My requests' }).click();
  await expect(area.getByTestId('tree-new-caption')).toHaveText('My requests');
});

// UX-1230-11 / 28: a new or imported collection is open and takes new items; a new tab does not move the target.
test('[UX-1230-11] a created or imported collection is where "New request" goes', async ({ page }) => {
  await registerUser(page, 'treetarget');
  await createCollectionUi(page, 'First');
  await treeNode(page, 'First').click(); // the user last chose First
  const caption = page.getByTestId('tree-new').getByTestId('tree-new-caption');
  await createCollectionUi(page, 'Second');
  await expect(treeNode(page, 'Second')).toHaveAttribute('data-open', 'true');
  await expect(caption).toHaveText('Second');
  await page.getByTestId('new-tab-btn').click();
  await expect(caption).toHaveText('Second');

  await page.getByTestId('import-btn').click();
  await page.getByTestId('import-tab-wsdl').click();
  await page.getByTestId('import-wsdl-text').fill(`<wsdl:definitions xmlns:wsdl="http://schemas.xmlsoap.org/wsdl/" xmlns:soap="http://schemas.xmlsoap.org/wsdl/soap/" xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:q="urn:t" targetNamespace="urn:t" name="LastSvc">
    <wsdl:types><xs:schema targetNamespace="urn:t"><xs:element name="Ping" type="xs:string"/></xs:schema></wsdl:types>
    <wsdl:message name="In"><wsdl:part name="p" element="q:Ping"/></wsdl:message>
    <wsdl:portType name="PT"><wsdl:operation name="Ping"><wsdl:input message="q:In"/></wsdl:operation></wsdl:portType>
    <wsdl:binding name="B" type="q:PT"><soap:binding style="document" transport="http://schemas.xmlsoap.org/soap/http"/><wsdl:operation name="Ping"><soap:operation soapAction="urn:Ping"/><wsdl:input><soap:body use="literal"/></wsdl:input></wsdl:operation></wsdl:binding>
    <wsdl:service name="S"><wsdl:port name="P" binding="q:B"><soap:address location="http://t.test/s"/></wsdl:port></wsdl:service></wsdl:definitions>`);
  await page.getByTestId('import-submit').click();
  await expect(treeNode(page, 'LastSvc')).toHaveAttribute('data-open', 'true');
  await expect(caption).toHaveText('LastSvc');
  // UX-1230-28: it lands at the end of the tree, not second.
  await expect(page.getByRole('treeitem', { name: /, collection$/ })).toHaveText([/First/, /Second/, /LastSvc/]);
});

// UX-E4: the quick list row has the request's menu; every removal offers Undo; "Show in collection" reaches the request.
test('[UX-E4] the favorite request row has the full menu, shows its request in the tree, and removal can be undone', async ({ page }) => {
  await registerUser(page, 'favmenu');
  await createCollectionUi(page, 'Fav Col');
  await addViaMenu(page, 'Fav Col', 'new-folder', 'Deep');
  await treeNode(page, 'Deep').click();
  await startNewRequest(page, 'Deep');
  await page.getByTestId('prompt-input').fill('Starred');
  await page.getByTestId('prompt-input').press('Enter');
  await openNodeMenu(page, 'Starred');
  await page.getByTestId('action-menu-add-to-favorites').click();
  await expect(page.getByTestId('node-container').filter({ hasText: 'Starred' })).toHaveAttribute('data-flash', 'true');
  await treeNode(page, 'Fav Col').click(); // collapse

  const row = page.getByTestId('favorite-row');
  await row.click({ button: 'right' });
  for (const item of ['Show in collection', 'Remove from favorites', 'Rename', 'Duplicate', 'Delete']) {
    await expect(page.getByRole('menuitem', { name: item })).toBeVisible();
  }
  await page.getByRole('menuitem', { name: 'Show in collection' }).click();
  await expect(treeNode(page, 'Starred')).toBeVisible();

  await row.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Remove from favorites' }).click();
  await expect(row).toHaveCount(0);
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(row).toHaveCount(1);
});

// UX-E9: collections look different from folders, no chevron that does nothing, and the delete question counts folders.
test('[UX-E9] tree details: collection icon, filtering, folder delete count', async ({ page }) => {
  await registerUser(page, 'treee9');
  await page.getByTestId('tree-new-folder').click();
  await page.getByTestId('tree-new-input').fill('Outer');
  await page.getByTestId('tree-new-input').press('Enter');
  await openNodeMenu(page, 'Outer');
  await page.getByRole('menuitem', { name: 'New folder' }).click();
  await page.getByLabel('Folder name').fill('Inner');
  await page.getByLabel('Folder name').press('Enter');
  await expect(treeNode(page, 'Inner')).toBeVisible();
  await expect(page.getByTestId('collection-icon')).toHaveCount(1);
  await page.getByLabel('Filter requests').fill('Inner');
  await expect(treeNode(page, 'Outer').locator('svg.lucide-chevron-down, svg.lucide-chevron-right')).toHaveCount(0);
  await page.getByLabel('Clear filter').click();
  await openNodeMenu(page, 'Outer');
  await page.getByRole('menuitem', { name: 'Delete' }).click();
  await expect(page.getByRole('alertdialog')).toContainText('with 1 folder?');
});
