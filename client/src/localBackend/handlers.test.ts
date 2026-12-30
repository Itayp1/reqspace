import { describe, it, expect } from 'vitest';
import { createBackup, restoreBackup, countLocal, describeCounts, deleteLocalData, buildImportPayload } from './backup';
import { createLocalBackend, HISTORY_LIMIT, autoName, LOCAL_WORKSPACE_ID, type LocalStore, type LocalTable } from './handlers';

function setup() {
  const tables = new Map<LocalTable, Map<string, any>>();
  const t = (n: LocalTable) => { if (!tables.has(n)) tables.set(n, new Map()); return tables.get(n)!; };
  const store: LocalStore = {
    all: async (n) => [...t(n).values()].map((r) => ({ ...r })),
    get: async (n, id) => { const r = t(n).get(id); return r ? { ...r } : undefined; },
    put: async (n, row) => { t(n).set(row._id, { ...row }); },
    del: async (n, id) => { t(n).delete(id); },
    tx: (fn) => fn(),
  };
  let i = 0;
  let tick = 0;
  // A clock that moves on, so "newest first" has an order to follow.
  const be = createLocalBackend(store, () => new Date(Date.UTC(2026, 0, 1, 0, 0, ++tick)).toISOString(), () => `id${++i}`);
  const call = (method: string, path: string, body?: any, session?: string, query?: Record<string, unknown>) => be.handle({ method, path, body, session, query });
  return { call, store };
}
const WS = `/workspaces/${LOCAL_WORKSPACE_ID}`;

describe('local backend', () => {
  it('lists the one local workspace', async () => {
    const { call } = setup();
    const r = await call('GET', '/workspaces');
    expect(r.data).toHaveLength(1);
    expect(r.data[0].name).toBe('Local workspace');
  });

  it('creates collection, folder and request, and returns them in the tree', async () => {
    const { call } = setup();
    const col = (await call('POST', `${WS}/collections`, { name: 'C' })).data;
    const folder = (await call('POST', `/collections/${col._id}/folders`, { name: 'F' })).data;
    const req = (await call('POST', `/collections/${col._id}/requests`, { name: 'R', method: 'GET', url: 'x', folderId: folder._id })).data;
    expect(req.version).toBe(0);
    expect(req.id).toBe(req._id);
    const tree = (await call('GET', `${WS}/tree`)).data;
    expect(JSON.stringify(tree)).toContain(req._id);
  });

  it('bumps the version on a content edit and answers 409 STALE for an old baseVersion', async () => {
    const { call } = setup();
    const col = (await call('POST', `${WS}/collections`, { name: 'C' })).data;
    const req = (await call('POST', `/collections/${col._id}/requests`, { name: 'R' })).data;
    const a = await call('PUT', `/requests/${req._id}`, { name: 'A', baseVersion: 0 }, 's1');
    expect(a.data.version).toBe(1);
    const stale = await call('PUT', `/requests/${req._id}`, { name: 'B', baseVersion: 0 }, 's2');
    expect(stale.status).toBe(409);
    expect(stale.data.code).toBe('STALE');
    expect(stale.data.current.name).toBe('A');
    // the same session may keep saving on top of its own write
    expect((await call('PUT', `/requests/${req._id}`, { name: 'C', baseVersion: 0 }, 's1')).status).toBe(200);
  });

  it('a move is silent: no version bump', async () => {
    const { call } = setup();
    const c1 = (await call('POST', `${WS}/collections`, { name: 'C1' })).data;
    const c2 = (await call('POST', `${WS}/collections`, { name: 'C2' })).data;
    const req = (await call('POST', `/collections/${c1._id}/requests`, { name: 'R' })).data;
    const moved = (await call('PUT', `/requests/${req._id}`, { collectionId: c2._id })).data;
    expect(moved.collectionId).toBe(c2._id);
    expect(moved.folderId ?? null).toBeNull();
    expect(moved.version).toBe(0);
  });

  it('moves a folder with its subtree and refuses moving it into itself', async () => {
    const { call } = setup();
    const c1 = (await call('POST', `${WS}/collections`, { name: 'C1' })).data;
    const c2 = (await call('POST', `${WS}/collections`, { name: 'C2' })).data;
    const f = (await call('POST', `/collections/${c1._id}/folders`, { name: 'F' })).data;
    const sub = (await call('POST', `/collections/${c1._id}/folders`, { name: 'S', parentFolderId: f._id })).data;
    const req = (await call('POST', `/collections/${c1._id}/requests`, { name: 'R', folderId: sub._id })).data;
    expect((await call('PUT', `/folders/${f._id}`, { parentFolderId: sub._id })).status).toBe(400);
    await call('PUT', `/folders/${f._id}`, { collectionId: c2._id });
    expect((await call('GET', `/requests/${req._id}`)).data.collectionId).toBe(c2._id);
    expect((await call('GET', `/collections/${c2._id}/folders`)).data).toHaveLength(2);
  });

  it('deletes a collection with everything inside, permanently', async () => {
    const { call } = setup();
    const col = (await call('POST', `${WS}/collections`, { name: 'C' })).data;
    const req = (await call('POST', `/collections/${col._id}/requests`, { name: 'R' })).data;
    await call('DELETE', `/collections/${col._id}`);
    expect((await call('GET', `/requests/${req._id}`)).status).toBe(404);
  });

  it('reorders collections', async () => {
    const { call } = setup();
    const a = (await call('POST', `${WS}/collections`, { name: 'A' })).data;
    const b = (await call('POST', `${WS}/collections`, { name: 'B' })).data;
    await call('PUT', '/collections/reorder', { type: 'collection', items: [{ id: b._id, order: 0 }, { id: a._id, order: 1 }] });
    const list = (await call('GET', `${WS}/collections`)).data;
    expect(list.map((c: any) => c.name)).toEqual(['B', 'A']);
  });

  it('duplicates an environment with "(Copy)", "(Copy 2)" names', async () => {
    const { call } = setup();
    const env = (await call('POST', `${WS}/environments`, { name: 'Dev', variables: [] })).data;
    expect((await call('POST', `/environments/${env._id}/duplicate`)).data.name).toBe('Dev (Copy)');
    expect((await call('POST', `/environments/${env._id}/duplicate`)).data.name).toBe('Dev (Copy 2)');
  });

  it('COLLECTION-ENV: attaches environments to a collection (default first); deleting one detaches it', async () => {
    const { call, store } = setup();
    const col = (await call('POST', `${WS}/collections`, { name: 'C' })).data;
    const dev = (await call('POST', `${WS}/environments`, { name: 'dev', variables: [] })).data;
    const stg = (await call('POST', `${WS}/environments`, { name: 'staging', variables: [] })).data;
    const r = await call('PUT', `/collections/${col._id}/environments`, { environmentIds: [stg._id, dev._id, stg._id] });
    expect(r.data.environmentIds).toEqual([stg._id, dev._id]);
    expect((await call('PUT', `/collections/${col._id}/environments`, { environmentIds: ['nope'] })).status).toBe(404);
    expect((await call('PUT', `/collections/${col._id}/environments`, { environmentIds: Array.from({ length: 11 }, (_, i) => `e${i}`) })).status).toBe(400);
    await call('DELETE', `/environments/${stg._id}`);
    expect((await store.get('collections', col._id))!.environmentIds).toEqual([dev._id]);
  });

  it('creates the global environment on first read and answers STALE on an old baseVersion', async () => {
    const { call } = setup();
    const g = (await call('GET', `${WS}/global-environment`)).data;
    expect(g.name).toBe('Global');
    await call('PUT', `${WS}/global-environment`, { variables: [{ key: 'a', value: '1' }], baseVersion: 0 }, 's1');
    const stale = await call('PUT', `${WS}/global-environment`, { variables: [], baseVersion: 0 }, 's2');
    expect(stale.status).toBe(409);
  });

  it('answers 501 GUEST_UNAVAILABLE for a route it does not have', async () => {
    const { call } = setup();
    const r = await call('GET', `${WS}/members`);
    expect(r.status).toBe(501);
    expect(r.data.code).toBe('GUEST_UNAVAILABLE');
  });

  it('first save creates "My requests" and the request together', async () => {
    const { call } = setup();
    const r = await call('POST', `${WS}/my-requests`, { method: 'POST', url: 'https://api.test.com/users/1?x=1' });
    expect(r.status).toBe(201);
    expect(r.data.collection.name).toBe('My requests');
    expect(r.data.request.name).toBe('POST /users/1');
    expect(r.data.request.collectionId).toBe(r.data.collection._id);
  });

  it('autoName', () => {
    expect(autoName('GET', '')).toBe('New request');
    expect(autoName('GET', '{{base}}/a/b?q=1#h')).toBe('GET /a/b');
    expect(autoName('PUT', 'https://x.com')).toBe('PUT /');
  });
});

describe('local backend: guest settings and public-route allow-list', () => {
  it('reads back the settings a guest saved, and only the known keys', async () => {
    const { call } = setup();
    expect((await call('GET', '/auth/settings')).data).toEqual({});
    await call('PUT', '/auth/settings', { followRedirects: false, pinnedCollections: { local: ['c1'] }, evil: 1 });
    expect((await call('GET', '/auth/settings')).data).toEqual({ followRedirects: false, pinnedCollections: { local: ['c1'] } });
  });
});

const entry = (url: string, body = 'ok', status = 200) => ({
  requestSnapshot: { method: 'GET', url, headers: { a: 'b' } }, responseBody: body, responseStatus: status, responseStatusText: 'OK', responseHeaders: {}, responseTime: 5, responseSize: body.length,
});
const snap = (name = 'S', body = '{"a":1}') => ({
  name, request: { method: 'GET', url: 'u', params: [], headers: [], auth: { type: 'none' }, body: { mode: 'none' } },
  response: { status: 200, statusText: 'OK', headers: {}, body, responseTime: 1, size: body.length },
});

describe('local backend: history', () => {
  it('lists newest first with the list-row shape, filters, and returns the full entry by id', async () => {
    const { call } = setup();
    await call('POST', `${WS}/history`, entry('/one'));
    await call('POST', `${WS}/history`, entry('/two', 'x', 404));
    const list = (await call('GET', `${WS}/history`)).data;
    expect(list.total).toBe(2);
    expect(list.items.map((h: any) => h.url)).toEqual(['/two', '/one']);
    expect(list.items[0].responseSnapshot).toEqual({ status: 404 });
    expect(list.items[0].requestSnapshot.headers).toBeUndefined();
    expect((await call('GET', `${WS}/history`, undefined, undefined, { status: '404' })).data.total).toBe(1);
    const one = (await call('GET', `/history/${list.items[1]._id}`)).data;
    expect(one.requestSnapshot.headers).toEqual({ a: 'b' });
    expect(one.responseSnapshot.body).toBe('ok');
  });

  it('keeps the last 500 entries', async () => {
    const { call, store } = setup();
    for (let n = 0; n < HISTORY_LIMIT + 3; n++) await call('POST', `${WS}/history`, entry(`/${n}`));
    const rows = await store.all('history');
    expect(rows).toHaveLength(HISTORY_LIMIT);
    expect(rows.some((r) => r.url === '/0')).toBe(false);
    expect(rows.some((r) => r.url === `/${HISTORY_LIMIT + 2}`)).toBe(true);
  });

  it('cuts a long response body at 10 KB and records nothing when saveHistory is off', async () => {
    const { call } = setup();
    await call('POST', `${WS}/history`, entry('/big', 'x'.repeat(20 * 1024)));
    const id = (await call('GET', `${WS}/history`)).data.items[0]._id;
    const full = (await call('GET', `/history/${id}`)).data;
    expect(full.responseSnapshot.bodyTruncated).toBe(true);
    expect(full.responseSnapshot.body.length).toBeLessThan(10 * 1024 + 20);
    await call('PUT', '/auth/settings', { saveHistory: false });
    await call('POST', `${WS}/history`, entry('/off'));
    expect((await call('GET', `${WS}/history`)).data.total).toBe(1);
  });

  it('deletes one entry, clears all (400 without a workspace), and saves an entry as a request once', async () => {
    const { call } = setup();
    await call('POST', `${WS}/history`, entry('/a'));
    await call('POST', `${WS}/history`, entry('/b'));
    const [b, a] = (await call('GET', `${WS}/history`)).data.items;
    const col = (await call('POST', `${WS}/collections`, { name: 'C' })).data;
    const saved = await call('POST', `/history/${a._id}/save`, { collectionId: col._id, name: 'A' });
    expect(saved.status).toBe(201);
    expect(saved.data.url).toBe('/a');
    expect(saved.data.headers).toEqual([{ key: 'a', value: 'b', enabled: true }]);
    expect((await call('POST', `/history/${a._id}/save`, { collectionId: col._id, name: 'A' })).status).toBe(200);
    expect((await call('DELETE', `/history/${b._id}`)).status).toBe(200);
    expect((await call('DELETE', '/history')).status).toBe(400);
    expect((await call('DELETE', '/history', undefined, undefined, { workspaceId: 'local' })).status).toBe(200);
    expect((await call('GET', `${WS}/history`)).data.total).toBe(0);
  });
});

describe('local backend: saved responses', () => {
  it('saves, lists summaries, reads, renames and deletes', async () => {
    const { call } = setup();
    const col = (await call('POST', `${WS}/collections`, { name: 'C' })).data;
    const req = (await call('POST', `/collections/${col._id}/requests`, { name: 'R' })).data;
    const made = await call('POST', `/requests/${req._id}/snapshots`, snap('first'));
    expect(made.status).toBe(201);
    expect(made.data.collectionId).toBe(col._id);
    const list = (await call('GET', `${WS}/snapshots`)).data;
    expect(list).toHaveLength(1);
    expect(list[0].response).toBeUndefined();
    expect((await call('GET', `/snapshots/${made.data._id}`)).data.response.body).toBe('{"a":1}');
    expect((await call('PATCH', `/snapshots/${made.data._id}`, { name: 'second' })).data.name).toBe('second');
    expect((await call('DELETE', `/snapshots/${made.data._id}`)).status).toBe(200);
    expect((await call('GET', `/snapshots/${made.data._id}`)).status).toBe(404);
  });

  it('stops at 50 per request with SNAPSHOT_LIMIT, and caps the body at 512 KB', async () => {
    const { call } = setup();
    const col = (await call('POST', `${WS}/collections`, { name: 'C' })).data;
    const req = (await call('POST', `/collections/${col._id}/requests`, { name: 'R' })).data;
    const big = (await call('POST', `/requests/${req._id}/snapshots`, snap('big', 'y'.repeat(600 * 1024)))).data;
    expect(big.bodyTruncated).toBe(true);
    expect(big.response.body.length).toBeLessThanOrEqual(512 * 1024);
    for (let n = 1; n < 50; n++) await call('POST', `/requests/${req._id}/snapshots`, snap(`s${n}`));
    const over = await call('POST', `/requests/${req._id}/snapshots`, snap('one too many'));
    expect(over.status).toBe(409);
    expect(over.data.code).toBe('SNAPSHOT_LIMIT');
  });

  it('copies on duplicate, follows a move, and goes with its request, folder and collection', async () => {
    const { call, store } = setup();
    const a = (await call('POST', `${WS}/collections`, { name: 'A' })).data;
    const b = (await call('POST', `${WS}/collections`, { name: 'B' })).data;
    const folder = (await call('POST', `/collections/${a._id}/folders`, { name: 'F' })).data;
    const req = (await call('POST', `/collections/${a._id}/requests`, { name: 'R', folderId: folder._id })).data;
    await call('POST', `/requests/${req._id}/snapshots`, snap('one'));
    const copy = (await call('POST', `/collections/${b._id}/requests`, { name: 'R copy', copySnapshotsFrom: req._id })).data;
    const rows = await store.all('snapshots');
    expect(rows).toHaveLength(2);
    expect(rows.find((r) => r.requestId === copy._id)?.collectionId).toBe(b._id);
    await call('PUT', `/requests/${req._id}`, { collectionId: b._id });
    expect((await store.all('snapshots')).every((r) => r.collectionId === b._id)).toBe(true);
    await call('DELETE', `/requests/${copy._id}`);
    expect(await store.all('snapshots')).toHaveLength(1);
    await call('DELETE', `/collections/${b._id}`);
    expect(await store.all('snapshots')).toHaveLength(0);
  });
});

describe('local backend: import and export', () => {
  it('exports a collection and imports it back with folders, requests and saved responses', async () => {
    const { call } = setup();
    const col = (await call('POST', `${WS}/collections`, { name: 'Shop' })).data;
    const folder = (await call('POST', `/collections/${col._id}/folders`, { name: 'Orders' })).data;
    const req = (await call('POST', `/collections/${col._id}/requests`, { name: 'List', method: 'POST', url: 'https://x.test/orders', folderId: folder._id })).data;
    await call('POST', `/requests/${req._id}/snapshots`, snap('ok'));
    const file = (await call('GET', `/collections/${col._id}/export`, undefined, undefined, { includeSecrets: 'true' })).data;
    expect(file.info.name).toBe('Shop');
    const back = (await call('POST', '/collections/import', { workspaceId: 'local', collection: file })).data;
    expect(back.collection.name).toBe('Shop (2)');
    expect([back.folders, back.requests]).toEqual([1, 1]);
    const tree = (await call('GET', `${WS}/tree`)).data;
    const r = tree.requests.find((x: any) => x.collectionId === back.collectionId);
    expect([r.name, r.method, r.url]).toEqual(['List', 'POST', 'https://x.test/orders']);
    expect(r.folderId).toBe(tree.folders.find((f: any) => f.collectionId === back.collectionId)._id);
    expect((await call('GET', `${WS}/snapshots`)).data).toHaveLength(2);
  });

  it('rejects a file that is not a collection, and parses cURL and raw HTTP', async () => {
    const { call } = setup();
    expect((await call('POST', '/collections/import', { workspaceId: 'local', collection: { nope: 1 } })).status).toBe(400);
    const curl = (await call('POST', '/requests/import/curl', { curl: "curl -X POST https://a.test/x -H 'A: b' -d 'q=1'" })).data;
    expect([curl.method, curl.url]).toEqual(['POST', 'https://a.test/x']);
    const raw = (await call('POST', '/requests/import/raw-http', { raw: 'GET /p HTTP/1.1\nHost: a.test\n\n' })).data;
    expect(raw.method).toBe('GET');
    expect((await call('POST', '/requests/import/raw-http', { raw: '' })).status).toBe(400);
  });
});

describe('backup', () => {
  it('restores everything into an empty store, then adds (never replaces) into a used one', async () => {
    const a = setup();
    const col = (await a.call('POST', `${WS}/collections`, { name: 'C' })).data;
    const folder = (await a.call('POST', `/collections/${col._id}/folders`, { name: 'F' })).data;
    const req = (await a.call('POST', `/collections/${col._id}/requests`, { name: 'R', folderId: folder._id })).data;
    await a.call('POST', `/requests/${req._id}/snapshots`, snap());
    await a.call('POST', `${WS}/environments`, { name: 'E', variables: [] });
    await a.call('PUT', `${WS}/global-environment`, { variables: [{ key: 'g', value: '1' }] });
    await a.call('POST', `${WS}/history`, entry('/h'));
    await a.call('PUT', '/auth/settings', { timeout: 5 });
    const file = JSON.parse(JSON.stringify(await createBackup(a.store)));

    const b = setup();
    await b.call('PUT', `${WS}/global-environment`, { variables: [{ key: 'g', value: 'mine' }, { key: 'h', value: '2' }] });
    const added = await restoreBackup(b.store, file, () => crypto.randomUUID());
    expect(added).toEqual({ collections: 1, requests: 1, environments: 1, history: 1 });
    const tree = (await b.call('GET', `${WS}/tree`)).data;
    expect(tree.requests[0].folderId).toBe(tree.folders[0]._id);
    expect(tree.requests[0].collectionId).toBe(tree.collections[0]._id);
    expect((await b.store.all('snapshots'))[0].requestId).toBe(tree.requests[0]._id);
    expect((await b.call('GET', `${WS}/global-environment`)).data.variables).toEqual([{ key: 'g', value: 'mine' }, { key: 'h', value: '2' }]);
    // the same file again: a second copy, the first one untouched
    await restoreBackup(b.store, file, () => crypto.randomUUID());
    expect((await b.store.all('collections')).map((c) => c.name).sort()).toEqual(['C', 'C (2)']);
    expect(describeCounts(await countLocal(b.store))).toBe('2 collections, 2 requests, 2 environments and 2 history entries');
  });

  it('restoring a backup keeps favorites and pins pointing at the restored rows, added to the ones already here', async () => {
    const a = setup();
    const col = (await a.call('POST', `${WS}/collections`, { name: 'C' })).data;
    const req = (await a.call('POST', `/collections/${col._id}/requests`, { name: 'R' })).data;
    await a.call('PUT', '/auth/settings', { favoriteRequests: { [LOCAL_WORKSPACE_ID]: [req._id] }, pinnedCollections: { [LOCAL_WORKSPACE_ID]: [col._id] } });
    const file = JSON.parse(JSON.stringify(await createBackup(a.store)));

    const b = setup();
    await b.call('PUT', '/auth/settings', { favoriteRequests: { [LOCAL_WORKSPACE_ID]: ['mine'] } });
    await restoreBackup(b.store, file, () => crypto.randomUUID());
    const tree = (await b.call('GET', `${WS}/tree`)).data;
    const settings = (await b.call('GET', '/auth/settings')).data;
    expect(settings.favoriteRequests[LOCAL_WORKSPACE_ID]).toEqual(['mine', tree.requests[0]._id]);
    expect(settings.pinnedCollections[LOCAL_WORKSPACE_ID]).toEqual([tree.collections[0]._id]);
  });

  it('refuses a file that is not a backup, and deleteLocalData empties every table', async () => {
    const { call, store } = setup();
    await expect(restoreBackup(store, { format: 'other' })).rejects.toThrow('not a reqSpace backup');
    await call('POST', `${WS}/collections`, { name: 'C' });
    await call('PUT', '/auth/settings', { timeout: 5 });
    await deleteLocalData(store);
    expect(describeCounts(await countLocal(store))).toBeNull();
    expect((await call('GET', '/auth/settings')).data).toEqual({});
  });

  it('builds the import-local payload: guest ids kept, only the fields the server accepts, newest history first', async () => {
    const { call, store } = setup();
    const col = (await call('POST', `${WS}/collections`, { name: 'C' })).data;
    const folder = (await call('POST', `/collections/${col._id}/folders`, { name: 'F' })).data;
    const req = (await call('POST', `/collections/${col._id}/requests`, { name: 'R', method: 'POST', url: 'u', folderId: folder._id })).data;
    await call('POST', `/requests/${req._id}/snapshots`, { name: 'S', request: { method: 'POST', url: 'u' }, response: { status: 200, statusText: 'OK', headers: {}, body: 'hi', responseTime: 5, size: 2 } });
    await call('POST', `${WS}/environments`, { name: 'E', variables: [{ key: 'a', value: '1' }] });
    await call('PUT', `${WS}/global-environment`, { variables: [{ key: 'g', value: '1' }, { value: 'no key' }] });
    await call('PUT', '/auth/settings', { timeout: 5 });
    const p = await buildImportPayload(store, 'm1');
    expect(p.migrationId).toBe('m1');
    expect(p.collections[0]).toMatchObject({ id: col._id, name: 'C' });
    expect(p.folders[0]).toMatchObject({ id: folder._id, collectionId: col._id, parentFolderId: null });
    expect(p.requests[0]).toMatchObject({ id: req._id, collectionId: col._id, folderId: folder._id, method: 'POST' });
    expect(p.snapshots[0]).toMatchObject({ requestId: req._id, includeSecrets: false, response: { status: 200, body: 'hi' } });
    expect(p.environments).toEqual([expect.objectContaining({ name: 'E', variables: [{ key: 'a', value: '1' }] })]);
    expect(p.globalVariables).toEqual([{ key: 'g', value: '1' }]);
    expect(p.settings).toEqual({ timeout: 5 });
    // None of the bookkeeping fields a strict server schema would refuse.
    for (const row of [...p.collections, ...p.folders, ...p.requests, ...p.snapshots, ...p.environments]) expect(row).not.toHaveProperty('_id');
    for (const row of [...p.requests, ...p.collections]) expect(row).not.toHaveProperty('workspaceId');
    expect(p.requests[0]).not.toHaveProperty('version');
  });
});

describe('a copy of a shared link that follows it (SHARE-COPY)', () => {
  const req = (key: string, name: string, url: string, folder: number | null = null) => ({ key, name, method: 'GET', url, params: [], headers: [], body: { mode: 'none' }, auth: { type: 'none' }, folder, order: 0 });
  const view = (v: string, requests: any[]) => ({ version: v, sharedBy: 'Dana Levi', collection: { name: 'Orders API', description: '' }, folders: [{ key: 0, name: 'F', parent: null, order: 0 }], requests });
  const copy = async (call: ReturnType<typeof setup>['call']) => {
    const col = (await call('POST', `${WS}/share-copy`, { view: view('v1', [req('a', 'A', 'https://x/a', 0), req('b', 'B', 'https://x/b'), req('c', 'C', 'https://x/c')]), origin: { shortId: 'S1' } })).data;
    const rows = async () => (await call('GET', `/collections/${col._id}/requests`)).data as any[];
    return { col, rows };
  };

  it('saves the view with folders and remembers the link and each request', async () => {
    const { call } = setup();
    const { col, rows } = await copy(call);
    expect(col.shareOrigin).toMatchObject({ shortId: 'S1', v: 'v1', sharedBy: 'Dana Levi', keys: ['a', 'b', 'c'] });
    const folders = (await call('GET', `/collections/${col._id}/folders`)).data;
    expect(folders.map((f: any) => f.name)).toEqual(['F']);
    const a = (await rows()).find((r) => r.name === 'A');
    expect(a.folderId).toBe(folders[0]._id);
    expect(a.shareKey).toBe('a');
    expect(typeof a.shareBase).toBe('string');
  });

  it('Get updates: unchanged → updated, new → added, removed → deleted, changed here → merged part by part (R4-GETUPDATES-MERGE)', async () => {
    const { call } = setup();
    const { col, rows } = await copy(call);
    const mine = (await rows()).find((r) => r.name === 'C');
    await call('PUT', `/requests/${mine._id}`, { url: 'https://mine/c', headers: [{ key: 'X-Mine', value: '1', enabled: true }] });
    const next = view('v2', [req('a', 'A2', 'https://x/a2', 0), req('c', 'C', 'https://x/c-new'), req('d', 'D', 'https://x/d')]);

    const dry = (await call('POST', `/collections/${col._id}/share-update`, { view: next, dryRun: true })).data;
    expect(dry.changes.map((c: any) => c.kind)).toEqual(['added', 'renamed', 'changed', 'changed', 'removed']);
    expect(dry.kept).toEqual([]);
    expect(dry.conflicts).toEqual(['C']); // both changed its URL
    expect((await rows()).map((r) => r.name).sort()).toEqual(['A', 'B', 'C']); // a dry run changes nothing

    const done = (await call('POST', `/collections/${col._id}/share-update`, { view: next })).data;
    expect(done.collection.shareOrigin.v).toBe('v2');
    const after = await rows();
    expect(after.map((r) => r.name).sort()).toEqual(['A2', 'C', 'D']);
    expect(after.find((r) => r.name === 'A2').url).toBe('https://x/a2');
    expect(after.find((r) => r.name === 'C').url).toBe('https://x/c-new'); // the clash takes the source
    expect(after.find((r) => r.name === 'C').headers).toEqual([{ key: 'X-Mine', value: '1', enabled: true }]); // only the guest changed them
    // The same view again has nothing left to do.
    expect((await call('POST', `/collections/${col._id}/share-update`, { view: next, dryRun: true })).data.changes).toEqual([]);
  });

  it('a request deleted in the copy is not added back; a removed one the guest changed is kept', async () => {
    const { call } = setup();
    const { col, rows } = await copy(call);
    const all = await rows();
    await call('DELETE', `/requests/${all.find((r) => r.name === 'A')._id}`);
    await call('PUT', `/requests/${all.find((r) => r.name === 'B')._id}`, { name: 'My B' });
    const next = view('v2', [req('a', 'A', 'https://x/a', 0), req('c', 'C', 'https://x/c')]);
    const done = (await call('POST', `/collections/${col._id}/share-update`, { view: next })).data;
    expect(done.kept).toEqual(['My B']);
    expect((await rows()).map((r) => r.name).sort()).toEqual(['C', 'My B']);
  });

  it('[SHARE-SERVERS] each server becomes an environment with the link\'s other values (no secrets); Get updates moves a changed address', async () => {
    const { call } = setup();
    const withServers = (v: string, prodAddress: string) => ({
      ...view(v, [req('a', 'A', '{{baseUrl}}/a')]),
      hostVariable: 'baseUrl',
      servers: [{ name: 'Test', address: 'https://test.acme.test', live: false, default: true }, { name: 'Production', address: prodAddress, live: true, default: false }],
      variables: [{ key: 'baseUrl', value: 'https://ignored.test', secret: false }, { key: 'tenant', value: 'acme', secret: false }, { key: 'token', value: 'S3CRET', secret: true }],
    });
    const col = (await call('POST', `${WS}/share-copy`, { view: withServers('v1', 'https://api.acme.test'), origin: { shortId: 'S1' } })).data;
    expect(col.environments.map((e: any) => e.name)).toEqual(['Test', 'Production']);
    const envs = (await call('GET', `${WS}/environments`)).data;
    const prod = envs.find((e: any) => e.name === 'Production');
    expect(prod.variables.map((x: any) => [x.key, x.initialValue])).toEqual([['baseUrl', 'https://api.acme.test'], ['tenant', 'acme']]);
    expect(JSON.stringify(envs)).not.toContain('S3CRET');

    await call('POST', `/collections/${col._id}/share-update`, { view: withServers('v2', 'https://api2.acme.test') });
    const after = (await call('GET', `${WS}/environments`)).data;
    expect(after.find((e: any) => e.name === 'Production').variables[0].initialValue).toBe('https://api2.acme.test');
    expect(after.find((e: any) => e.name === 'Test').variables[0].initialValue).toBe('https://test.acme.test');

    // A link without servers makes no environment.
    const plain = (await call('POST', `${WS}/share-copy`, { view: view('v1', []), origin: { shortId: 'S2' } })).data;
    expect(plain.environments).toEqual([]);
  });

  it('[EXPLORE-R3-NOSRVVARS] a link without servers brings the values it shares in one environment named after the link (no secrets, no files)', async () => {
    const { call } = setup();
    const v = { ...view('v1', [req('a', 'A', '{{baseUrl}}/a')]), note: 'Orders for partners', variables: [
      { key: 'baseUrl', value: 'https://api.acme.test', secret: false }, { key: 'token', value: 'S3CRET', secret: true },
      { key: 'cert', value: null, secret: false, notShared: true, file: { name: 'c.pem', size: 3 } }, { key: 'empty', value: null, secret: false },
    ] };
    const col = (await call('POST', `${WS}/share-copy`, { view: v, origin: { shortId: 'S3' } })).data;
    expect(col.environments.map((e: any) => e.name)).toEqual(['Orders for partners']);
    const env = (await call('GET', `${WS}/environments`)).data.find((e: any) => e.name === 'Orders for partners');
    expect(env.variables.map((x: any) => [x.key, x.initialValue])).toEqual([['baseUrl', 'https://api.acme.test']]);
    expect(env.shareCopyOf).toBe(col._id);
    expect(JSON.stringify(env)).not.toContain('S3CRET');
    // R5-SHARE-COPY-ENVNAME: a link made from an environment names the copy's environment after it.
    const fromEnv = (await call('POST', `${WS}/share-copy`, { view: { ...v, environmentName: 'Staging' }, origin: { shortId: 'S5' } })).data;
    expect(fromEnv.environments.map((e: any) => e.name)).toEqual(['Staging']);
    // No note: the environment is named after the collection.
    const named = (await call('POST', `${WS}/share-copy`, { view: { ...v, note: null }, origin: { shortId: 'S4' } })).data;
    expect(named.environments.map((e: any) => e.name)).toEqual(['Orders API']);
  });

  it('[R6-SYNC-DESCRIPTION] Get updates takes the link\'s new description unless the copy\'s was edited, and keeps the copy\'s name', async () => {
    const { call } = setup();
    const withDesc = (v: string, d: string) => ({ ...view(v, []), collection: { name: 'Orders API', description: d } });
    const col = (await call('POST', `${WS}/share-copy`, { view: withDesc('v1', 'old'), origin: { shortId: 'D1' } })).data;
    await call('PUT', `/collections/${col._id}`, { name: 'My name' });
    await call('POST', `/collections/${col._id}/share-update`, { view: withDesc('v2', 'new') });
    const after = (await call('GET', `${WS}/collections`)).data.find((c: any) => c._id === col._id);
    expect(after.description).toBe('new');
    expect(after.name).toBe('My name');
    await call('PUT', `/collections/${col._id}`, { description: 'mine' });
    await call('POST', `/collections/${col._id}/share-update`, { view: withDesc('v3', 'newer') });
    expect((await call('GET', `${WS}/collections`)).data.find((c: any) => c._id === col._id).description).toBe('mine');
  });

  it('[R6-SYNC-ENV-ATTACH] the copied environments are attached to the copy, the default server first', async () => {
    const { call } = setup();
    const v = { ...view('v1', []), hostVariable: 'baseUrl', servers: [{ name: 'Production', address: 'https://p.test', live: true, default: false }, { name: 'Test', address: 'https://t.test', live: false, default: true }], variables: [] };
    const col = (await call('POST', `${WS}/share-copy`, { view: v, origin: { shortId: 'E1' } })).data;
    const saved = (await call('GET', `${WS}/collections`)).data.find((c: any) => c._id === col._id);
    const envs = (await call('GET', `${WS}/environments`)).data;
    expect(saved.environmentIds).toEqual([envs.find((e: any) => e.name === 'Test')._id, envs.find((e: any) => e.name === 'Production')._id]);
    const one = (await call('POST', `${WS}/share-copy`, { view: { ...view('v1', []), variables: [{ key: 'baseUrl', value: 'https://x.test', secret: false }] }, origin: { shortId: 'E2' } })).data;
    expect(one.environmentIds).toHaveLength(1);
  });

  it('answers 404 for a collection that is not a copy', async () => {
    const { call } = setup();
    const col = (await call('POST', `${WS}/collections`, { name: 'C' })).data;
    expect((await call('POST', `/collections/${col._id}/share-update`, { view: view('v', []) })).status).toBe(404);
  });
});

describe('environment color and "ask before sending" in guest mode (ENV-COLOR)', () => {
  it('is kept through create, a settings-only save, a rename, a duplicate, the backup and the move to an account', async () => {
    const { call, store } = setup();
    const env = (await call('POST', `${WS}/environments`, { name: 'production', variables: [], color: 'green' })).data;
    expect(env.color).toBe('green');
    const set = (await call('PUT', `/environments/${env._id}`, { color: 'red', askBeforeSend: 'changes' })).data;
    expect(set).toMatchObject({ color: 'red', askBeforeSend: 'changes', version: 0 });
    // The variables' save that was based on the version before the settings still passes, and keeps them.
    const saved = await call('PUT', `/environments/${env._id}`, { name: 'production', variables: [{ key: 'a', value: '1' }], baseVersion: 0 }, 'other');
    expect(saved.data).toMatchObject({ color: 'red', askBeforeSend: 'changes' });
    const copy = (await call('POST', `/environments/${env._id}/duplicate`)).data;
    expect(copy).toMatchObject({ color: 'red', askBeforeSend: 'changes' });

    const backup = await createBackup(store, '2026-01-01T00:00:00.000Z');
    const target = setup();
    await restoreBackup(target.store, backup, () => `r${Math.random()}`);
    expect((await target.call('GET', `${WS}/environments`)).data.map((e: any) => [e.color, e.askBeforeSend])).toEqual([['red', 'changes'], ['red', 'changes']]);
    const payload = await buildImportPayload(store, 'm');
    expect(payload.environments[0]).toMatchObject({ color: 'red', askBeforeSend: 'changes' });

    const cleared = (await call('PUT', `/environments/${env._id}`, { color: null, askBeforeSend: null })).data;
    expect([cleared.color, cleared.askBeforeSend]).toEqual([null, null]);
    expect((await buildImportPayload(store, 'm')).environments.find((e: any) => e.id === env._id)).not.toHaveProperty('color');
  });
});

describe('a wait for a Kafka message in guest mode (KAFKA-WAIT)', () => {
  const wait = (connectionId: string) => ({ on: true, connectionId, topic: 'orders', any: true, conditions: [], seconds: '10' });
  const source = async () => {
    const { store, call } = setup();
    const col = (await call('POST', `${WS}/collections`, { name: 'Orders' })).data;
    const post = (await call('POST', `/collections/${col._id}/requests`, { name: 'Create', method: 'POST', url: 'http://x' })).data;
    const conn = (await call('POST', `/collections/${col._id}/requests`, { name: 'Orders Kafka', method: 'KAFKA', url: 'broker:9092' })).data;
    await call('PUT', `/requests/${post._id}`, { settings: { waitForMessage: wait(conn._id) } });
    return { store, call, col, conn };
  };
  const waitsOf = async (store: LocalStore) => {
    const rows = await store.all('requests');
    return rows.filter((r) => r.settings?.waitForMessage).map((r) => ({ to: rows.find((x) => x._id === r.settings.waitForMessage.connectionId), own: r.collectionId }));
  };

  it('an exported file links the imported request to the imported connection', async () => {
    const { store, call, col, conn } = await source();
    const file = (await call('GET', `/collections/${col._id}/export`)).data;
    expect(JSON.stringify(file)).not.toContain(conn._id);
    await call('POST', '/collections/import', { workspaceId: 'local', collection: file });
    const waits = await waitsOf(store);
    expect(waits).toHaveLength(2);
    for (const w of waits) expect(w.to).toMatchObject({ name: 'Orders Kafka', collectionId: w.own });
  });

  it('a restored backup links it to the restored connection', async () => {
    const { store } = await source();
    const backup = await createBackup(store);
    await restoreBackup(store, backup, () => `r${Math.random()}`);
    const waits = await waitsOf(store);
    expect(waits).toHaveLength(2);
    expect(new Set(waits.map((w) => w.to!._id)).size).toBe(2);
    for (const w of waits) expect(w.to!.collectionId).toBe(w.own);
  });
});
