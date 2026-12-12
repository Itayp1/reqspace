/**
 * The guest-mode "server": the same routes, response shapes, version counter and 409 STALE answer as the real API,
 * answered from the browser's own storage. A route that is not here answers 501 GUEST_UNAVAILABLE (see adapter.ts).
 * Delete is permanent: guests have no recycle bin.
 */
export type LocalTable = 'collections' | 'folders' | 'requests' | 'environments' | 'kv';

/** Storage behind the handlers: Dexie in the app (db.ts), a Map in the unit tests. */
export interface LocalStore {
  all(t: LocalTable): Promise<any[]>;
  get(t: LocalTable, id: string): Promise<any | undefined>;
  put(t: LocalTable, row: any): Promise<void>;
  del(t: LocalTable, id: string): Promise<void>;
  /** Everything inside commits together or not at all. */
  tx<T>(fn: () => Promise<T>): Promise<T>;
}

export interface LocalCall {
  method: string;
  /** Path under /api, without the query string. */
  path: string;
  query?: Record<string, unknown>;
  body?: any;
  /** The caller's X-Client-Session (writes only). */
  session?: string;
}
export interface LocalReply { status: number; data: any }

export const GUEST_ID = 'guest';
export const LOCAL_WORKSPACE_ID = 'local';
export const LOCAL_WORKSPACE = { _id: LOCAL_WORKSPACE_ID, id: LOCAL_WORKSPACE_ID, name: 'Local workspace', myRole: 'owner', isPersonal: true };

const SETTINGS_KEYS = ['followRedirects', 'verifySsl', 'sendNoCacheHeader', 'encodeUrl', 'timeout', 'proxyEnabled', 'proxyUrl', 'proxyScope', 'proxyDomains', 'noProxy', 'proxyAuthEnabled', 'proxyUsername', 'proxyPassword', 'saveHistory', 'sendCookies', 'shortcuts', 'collectionSort', 'pinnedCollections', 'favoriteRequests', 'validateResponses', 'maxOpenTabs', 'quoteTextVariables'];
const REQUEST_FIELDS = ['name', 'method', 'url', 'params', 'headers', 'auth', 'body', 'settings', 'preRequestScript', 'testScript', 'description', 'folderId', 'order'];

const ok = (data: any, status = 200): LocalReply => ({ status, data });
const fail = (status: number, message: string, extra: object = {}): LocalReply => ({ status, data: { message, ...extra } });
const byOrder = (a: any, b: any) => (a.order ?? 0) - (b.order ?? 0);
const pick = (src: any, keys: string[]) => Object.fromEntries(keys.filter((k) => src?.[k] !== undefined).map((k) => [k, src[k]]));

type Handler = (c: LocalCall, p: string[]) => Promise<LocalReply>;

export function createLocalBackend(store: LocalStore, clock: () => string = () => new Date().toISOString(), newId: () => string = () => crypto.randomUUID()) {
  const withId = (row: any) => ({ ...row, id: row._id });
  const stamp = (c: LocalCall) => ({ updatedBy: GUEST_ID, updatedBySession: c.session ?? null });
  /** Same rule as the server: the version the editor saw, or a newer one this same session wrote. */
  const isStale = (cur: any, baseVersion: unknown, c: LocalCall) =>
    baseVersion !== undefined && (cur.version ?? 0) !== baseVersion && !(c.session && cur.updatedBy === GUEST_ID && cur.updatedBySession === c.session);

  const children = async (t: LocalTable, key: string, id: string, pred: (r: any) => boolean = () => true) =>
    (await store.all(t)).filter((r) => r[key] === id && pred(r));
  const countIn = async (t: LocalTable, collectionId: string, parent: string | null, key: 'folderId' | 'parentFolderId') =>
    (await store.all(t)).filter((r) => r.collectionId === collectionId && (r[key] ?? null) === parent).length;

  // ── collections ──
  const createCollection = async (body: any): Promise<any> => {
    const now = clock();
    const row = withId({
      _id: newId(), workspaceId: LOCAL_WORKSPACE_ID, name: body.name, description: body.description || '', variables: body.variables || [],
      auth: body.auth || { type: 'none' }, preRequestScript: body.preRequestScript || '', testScript: body.testScript || '', roles: [],
      order: (await store.all('collections')).length, createdBy: GUEST_ID, createdAt: now, updatedAt: now,
    });
    await store.put('collections', row);
    return row;
  };
  const removeFolderTree = async (folderId: string) => {
    const kids = await children('folders', 'parentFolderId', folderId);
    for (const f of kids) await removeFolderTree(f._id);
    for (const r of await children('requests', 'folderId', folderId)) await store.del('requests', r._id);
    await store.del('folders', folderId);
  };

  // ── requests ──
  const newRequest = async (collectionId: string, body: any): Promise<any> => {
    const now = clock();
    const row = withId({
      _id: newId(), collectionId, folderId: body.folderId ?? null, name: body.name || 'New Request', method: body.method || 'GET', url: body.url ?? '',
      params: body.params || [], headers: body.headers || [], auth: body.auth || { type: 'none' }, body: body.body || { mode: 'none' },
      settings: body.settings || {}, preRequestScript: body.preRequestScript || '', testScript: body.testScript || '', description: body.description || '',
      order: body.order ?? await countIn('requests', collectionId, body.folderId ?? null, 'folderId'), comments: [],
      createdBy: GUEST_ID, updatedBy: GUEST_ID, updatedBySession: null, version: 0, createdAt: now, updatedAt: now,
    });
    await store.put('requests', row);
    return row;
  };

  // ── environments ──
  const envNow = (env: any, c: LocalCall, variables: any[], extra: object = {}) =>
    ({ ...env, ...extra, variables, ...stamp(c), version: (env.version ?? 0) + 1, updatedAt: clock() });

  const routes: Array<[string, RegExp, Handler]> = [];
  const on = (method: string, pattern: string, h: Handler) =>
    routes.push([method, new RegExp('^' + pattern.replace(/:\w+/g, '([^/]+)') + '$'), h]);

  on('GET', '/workspaces', async () => ok([LOCAL_WORKSPACE]));
  on('GET', '/workspaces/:id', async (_c, [id]) => (id === LOCAL_WORKSPACE_ID ? ok(LOCAL_WORKSPACE) : fail(404, 'Workspace not found')));
  on('GET', '/workspaces/:id/tree', async () => {
    const collections = (await store.all('collections')).sort(byOrder);
    return ok({ collections, folders: await store.all('folders'), requests: await store.all('requests') });
  });
  on('GET', '/workspaces/:id/collections', async () => ok((await store.all('collections')).sort(byOrder)));
  on('POST', '/workspaces/:id/collections', async (c) => (c.body?.name ? ok(await createCollection(c.body), 201) : fail(400, 'name required')));
  // Before '/collections/:id', which would take 'reorder' for an id.
  on('PUT', '/collections/reorder', async (c) => {
    const table: LocalTable = c.body.type === 'collection' ? 'collections' : c.body.type === 'folder' ? 'folders' : 'requests';
    await store.tx(async () => {
      for (const { id, order } of c.body.items ?? []) {
        const row = await store.get(table, id);
        if (row) await store.put(table, { ...row, order });
      }
    });
    return ok({ message: 'Reordered' });
  });
  on('PUT', '/collections/:id', async (c, [id]) => {
    const cur = await store.get('collections', id);
    if (!cur) return fail(404, 'Collection not found');
    const next = { ...cur, ...pick(c.body, ['name', 'description', 'variables', 'auth', 'preRequestScript', 'testScript', 'order']), updatedAt: clock() };
    await store.put('collections', next);
    return ok(next);
  });
  on('DELETE', '/collections/:id', async (_c, [id]) => {
    await store.tx(async () => {
      for (const f of await children('folders', 'collectionId', id)) await store.del('folders', f._id);
      for (const r of await children('requests', 'collectionId', id)) await store.del('requests', r._id);
      await store.del('collections', id);
    });
    return ok({ message: 'Collection deleted' });
  });

  /**
   * "My requests" (prototype 18a-18d), a route only guests have: the first Save with no collection creates the
   * collection and the request in one transaction. The request is named from its method and URL path.
   */
  on('POST', '/workspaces/:id/my-requests', async (c) => ok(await store.tx(async () => {
    const collection = await createCollection({ name: 'My requests' });
    const request = await newRequest(collection._id, { ...c.body, folderId: null, name: autoName(c.body?.method || 'GET', c.body?.url || '') });
    return { collection, request };
  }), 201));

  // ── folders ──
  on('GET', '/collections/:id/folders', async (_c, [id]) => ok((await children('folders', 'collectionId', id)).sort(byOrder)));
  on('POST', '/collections/:id/folders', async (c, [collectionId]) => {
    const { name, parentFolderId = null } = c.body ?? {};
    if (!name) return fail(400, 'name required');
    if (parentFolderId) {
      const parent = await store.get('folders', parentFolderId);
      if (!parent || parent.collectionId !== collectionId) return fail(400, 'Parent folder must be in this collection');
    }
    const row = withId({
      _id: newId(), collectionId, parentFolderId, name, description: c.body.description || '', auth: { type: 'inherit' },
      scripts: {}, preRequestScript: c.body.preRequestScript || '', testScript: c.body.testScript || '',
      order: await countIn('folders', collectionId, parentFolderId, 'parentFolderId'), createdAt: clock(), updatedAt: clock(),
    });
    await store.put('folders', row);
    return ok(row, 201);
  });
  on('PUT', '/folders/:id', async (c, [id]) => store.tx(async () => {
    const cur = await store.get('folders', id);
    if (!cur) return fail(404, 'Folder not found');
    const { parentFolderId, collectionId } = c.body;
    const patch: any = pick(c.body, ['name', 'description', 'parentFolderId', 'auth', 'preRequestScript', 'testScript', 'order']);
    const dest: string = collectionId ?? cur.collectionId;
    const collectionChanged = dest !== cur.collectionId;
    const parentChanged = parentFolderId !== undefined && (parentFolderId ?? null) !== (cur.parentFolderId ?? null);
    const subtree: string[] = [];
    if (collectionChanged || parentChanged) {
      const all = await children('folders', 'collectionId', cur.collectionId);
      const queue = [cur._id];
      while (queue.length) {
        const fid = queue.shift()!;
        subtree.push(fid);
        for (const f of all) if (f.parentFolderId === fid) queue.push(f._id);
      }
      if (parentFolderId) {
        if (subtree.includes(parentFolderId)) return fail(400, 'A folder cannot be moved into itself');
        const parent = await store.get('folders', parentFolderId);
        if (!parent || parent.collectionId !== dest) return fail(400, 'Parent folder must be in the target collection');
      }
      if (collectionChanged) patch.collectionId = dest;
      if (c.body.order === undefined) patch.order = await countIn('folders', dest, parentFolderId !== undefined ? (parentFolderId ?? null) : (cur.parentFolderId ?? null), 'parentFolderId');
    }
    const next = { ...cur, ...patch, updatedAt: clock() };
    await store.put('folders', next);
    if (collectionChanged) {
      for (const fid of subtree) {
        if (fid !== id) await store.put('folders', { ...(await store.get('folders', fid)), collectionId: dest });
        for (const r of await children('requests', 'folderId', fid)) await store.put('requests', { ...r, collectionId: dest });
      }
    }
    return ok(next);
  }));
  on('DELETE', '/folders/:id', async (_c, [id]) => {
    await store.tx(() => removeFolderTree(id));
    return ok({ message: 'Folder deleted' });
  });

  // ── requests ──
  on('GET', '/collections/:id/requests', async (_c, [id]) => ok((await children('requests', 'collectionId', id)).sort(byOrder)));
  on('POST', '/collections/:id/requests', async (c, [collectionId]) => {
    if (!(await store.get('collections', collectionId))) return fail(404, 'Collection not found');
    if (c.body?.folderId) {
      const folder = await store.get('folders', c.body.folderId);
      if (!folder || folder.collectionId !== collectionId) return fail(400, 'Folder must be in this collection');
    }
    // copySnapshotsFrom is ignored: guests have no saved responses.
    return ok(await newRequest(collectionId, c.body ?? {}), 201);
  });
  on('GET', '/requests/:id', async (_c, [id]) => {
    const r = await store.get('requests', id);
    return r ? ok(r) : fail(404, 'Request not found');
  });
  on('PUT', '/requests/:id', async (c, [id]) => store.tx(async () => {
    const cur = await store.get('requests', id);
    if (!cur) return fail(404, 'Request not found');
    const patch: any = pick(c.body, REQUEST_FIELDS);
    const dest: string = c.body.collectionId ?? cur.collectionId;
    const collectionChanged = dest !== cur.collectionId;
    const folderChanged = c.body.folderId !== undefined && (c.body.folderId ?? null) !== (cur.folderId ?? null);
    if (collectionChanged || folderChanged) {
      if (collectionChanged && !(await store.get('collections', dest))) return fail(404, 'Collection not found');
      if (c.body.folderId) {
        const folder = await store.get('folders', c.body.folderId);
        if (!folder || folder.collectionId !== dest) return fail(400, 'Folder must be in the target collection');
      }
      const destFolder = c.body.folderId !== undefined ? (c.body.folderId ?? null) : (collectionChanged ? null : cur.folderId ?? null);
      if (collectionChanged) { patch.collectionId = dest; patch.folderId = destFolder; }
      if (c.body.order === undefined) patch.order = await countIn('requests', dest, destFolder, 'folderId');
    }
    // A pure move is not a content change: no version bump, no updatedAt.
    const locationOnly = Object.keys(patch).every((k) => k === 'collectionId' || k === 'folderId' || k === 'order');
    if (!locationOnly && isStale(cur, c.body.baseVersion, c)) {
      return fail(409, 'A newer version of this request was saved elsewhere.', { code: 'STALE', current: cur });
    }
    const next = locationOnly ? { ...cur, ...patch } : { ...cur, ...patch, ...stamp(c), version: (cur.version ?? 0) + 1, updatedAt: clock() };
    await store.put('requests', next);
    return ok(next);
  }));
  on('DELETE', '/requests/:id', async (_c, [id]) => {
    await store.del('requests', id);
    return ok({ message: 'Request deleted' });
  });

  // ── environments ──
  on('GET', '/workspaces/:id/environments', async () => ok((await store.all('environments')).sort((a, b) => a.name.localeCompare(b.name))));
  on('POST', '/workspaces/:id/environments', async (c) => {
    const now = clock();
    const row = withId({ _id: newId(), workspaceId: LOCAL_WORKSPACE_ID, name: c.body.name, variables: c.body.variables || [], createdBy: GUEST_ID, version: 0, updatedBy: null, updatedBySession: null, createdAt: now, updatedAt: now });
    await store.put('environments', row);
    return ok(row, 201);
  });
  on('PUT', '/environments/:id', async (c, [id]) => {
    const cur = await store.get('environments', id);
    if (!cur) return fail(404, 'Not found');
    if (isStale(cur, c.body.baseVersion, c)) return fail(409, 'A newer version was saved', { code: 'STALE', current: cur });
    const next = envNow(cur, c, c.body.variables ?? cur.variables, c.body.name !== undefined ? { name: c.body.name } : {});
    await store.put('environments', next);
    return ok(next);
  });
  on('POST', '/environments/:id/duplicate', async (_c, [id]) => {
    const src = await store.get('environments', id);
    if (!src) return fail(404, 'Environment not found');
    const taken = new Set((await store.all('environments')).map((e) => e.name));
    let name = `${src.name} (Copy)`;
    for (let n = 2; taken.has(name); n++) name = `${src.name} (Copy ${n})`;
    const now = clock();
    const row = withId({ _id: newId(), workspaceId: LOCAL_WORKSPACE_ID, name, variables: src.variables || [], createdBy: GUEST_ID, version: 0, updatedBy: null, updatedBySession: null, createdAt: now, updatedAt: now });
    await store.put('environments', row);
    return ok(row, 201);
  });
  on('DELETE', '/environments/:id', async (_c, [id]) => {
    await store.del('environments', id);
    return ok(null, 204);
  });
  const globalRow = async () => (await store.get('kv', 'globalEnvironment')) ?? withId({ _id: 'globalEnvironment', workspaceId: LOCAL_WORKSPACE_ID, name: 'Globals (Common)', variables: [], version: 0, updatedBy: null, updatedBySession: null });
  on('GET', '/workspaces/:id/global-environment', async () => ok(await globalRow()));
  on('PUT', '/workspaces/:id/global-environment', async (c) => {
    const cur = await globalRow();
    if (isStale(cur, c.body.baseVersion, c)) return fail(409, 'A newer version was saved', { code: 'STALE', current: cur });
    const next = envNow(cur, c, c.body.variables ?? []);
    await store.put('kv', next);
    return ok(next);
  });

  // Read-only lists of features that arrive in a later phase or need an account: empty, so the tree loads quietly.
  on('GET', '/collections/:id/schemas', async () => ok([]));
  on('GET', '/workspaces/:id/snapshots', async () => ok([]));

  // ── profile variables and settings ──
  on('GET', '/user-profile-variables', async () => ok({ variables: (await store.get('kv', 'profileVariables'))?.variables ?? [] }));
  on('PUT', '/user-profile-variables', async (c) => {
    const variables = c.body?.variables ?? [];
    await store.put('kv', { _id: 'profileVariables', variables });
    return ok({ variables });
  });
  // Guest only (the server has no such route): what the guest saved, read back when the app opens.
  on('GET', '/auth/settings', async () => {
    const { _id, ...settings } = (await store.get('kv', 'settings')) ?? { _id: 'settings' };
    return ok(settings);
  });
  on('PUT', '/auth/settings', async (c) => {
    const cur = (await store.get('kv', 'settings')) ?? { _id: 'settings' };
    const next = { ...cur, ...pick(c.body, SETTINGS_KEYS) };
    await store.put('kv', next);
    const { _id, ...settings } = next;
    return ok(settings);
  });

  return {
    async handle(c: LocalCall): Promise<LocalReply> {
      const method = c.method.toUpperCase();
      for (const [m, re, h] of routes) {
        const hit = m === method ? re.exec(c.path) : null;
        if (hit) return h(c, hit.slice(1).map(decodeURIComponent));
      }
      return unavailable(c);
    },
  };
}

export const unavailable = (c: Pick<LocalCall, 'method' | 'path'>): LocalReply =>
  fail(501, 'This needs an account.', { code: 'GUEST_UNAVAILABLE', route: `${c.method.toUpperCase()} ${c.path}` });

/** "GET /users" from a method and a URL; an empty URL keeps the default name. */
export function autoName(method: string, url: string): string {
  const u = url.trim();
  if (!u) return 'New Request';
  const path = u.replace(/^\{\{[^}]+\}\}/, '').replace(/^[a-z]+:\/\/[^/]+/i, '').split(/[?#]/)[0] || '/';
  return `${method} ${path}`;
}
