import { describe, it, expect } from 'vitest';
import { createLocalBackend, autoName, LOCAL_WORKSPACE_ID, type LocalStore, type LocalTable } from './handlers';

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
  const be = createLocalBackend(store, () => '2026-01-01T00:00:00.000Z', () => `id${++i}`);
  const call = (method: string, path: string, body?: any, session?: string) => be.handle({ method, path, body, session });
  return { call };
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

  it('creates the global environment on first read and answers STALE on an old baseVersion', async () => {
    const { call } = setup();
    const g = (await call('GET', `${WS}/global-environment`)).data;
    expect(g.name).toBe('Globals (Common)');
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
    expect(autoName('GET', '')).toBe('New Request');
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
