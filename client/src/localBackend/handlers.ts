/**
 * The guest-mode "server": the same routes, response shapes, version counter and 409 STALE answer as the real API,
 * answered from the browser's own storage. A route that is not here answers 501 GUEST_UNAVAILABLE (see adapter.ts).
 * Delete is permanent: guests have no recycle bin.
 */
import { parsePostmanCollection, toPostmanCollection, ImportError } from '../../../server/src/utils/postmanCollection';
import { parseCurl } from '../../../server/src/utils/curlParser';
import { parseRawHttp } from '../../../server/src/utils/rawHttp';
import { sanitizeRequestSnapshot } from '../../../server/src/utils/historySnapshot';
import { MAX_SNAPSHOTS_PER_REQUEST, maskSnapshot, sanitizeSnapshot, type SnapshotInput } from '../../../server/src/utils/snapshotSanitize';
import { copyFields, planCopyUpdate, type ShareOrigin } from '../utils/shareDrafts';
import { pickEnvSettings } from '../../../server/src/utils/envSettings';
import { placeOf, samePlace, type ConnectionPlace } from '../../../server/src/utils/waitConnection';

export type LocalTable = 'collections' | 'folders' | 'requests' | 'environments' | 'kv' | 'history' | 'snapshots';

/** History keeps the last 500 requests; a body is cut at 10 KB (the server's default `history.maxRequestBodyKB`). */
export const HISTORY_LIMIT = 500;
export const HISTORY_BODY_BYTES = 10 * 1024;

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

const SETTINGS_KEYS = ['followRedirects', 'verifySsl', 'sendNoCacheHeader', 'encodeUrl', 'timeout', 'proxyEnabled', 'proxyMode', 'proxyUrl', 'proxyScope', 'proxyDomains', 'noProxy', 'proxyAuthEnabled', 'proxyUsername', 'proxyPassword', 'saveHistory', 'sendCookies', 'shortcuts', 'collectionSort', 'pinnedCollections', 'favoriteRequests', 'validateResponses', 'maxOpenTabs', 'quoteTextVariables', 'watchedVariables'];
const REQUEST_FIELDS = ['name', 'method', 'url', 'params', 'headers', 'auth', 'body', 'settings', 'preRequestScript', 'testScript', 'description', 'folderId', 'order'];

const ok = (data: any, status = 200): LocalReply => ({ status, data });
const fail = (status: number, message: string, extra: object = {}): LocalReply => ({ status, data: { message, ...extra } });
const newestFirst = (a: any, b: any) => String(b.createdAt).localeCompare(String(a.createdAt));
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
  /** A request's saved responses go with it. */
  const dropRequest = async (id: string) => {
    for (const s of await children('snapshots', 'requestId', id)) await store.del('snapshots', s._id);
    await store.del('requests', id);
  };
  const removeFolderTree = async (folderId: string) => {
    const kids = await children('folders', 'parentFolderId', folderId);
    for (const f of kids) await removeFolderTree(f._id);
    for (const r of await children('requests', 'folderId', folderId)) await dropRequest(r._id);
    await store.del('folders', folderId);
  };
  /** A request that changes collection takes its saved responses along. */
  const moveSnapshots = async (requestId: string, collectionId: string) => {
    for (const s of await children('snapshots', 'requestId', requestId)) await store.put('snapshots', { ...s, collectionId });
  };

  // ── saved responses (snapshots) ──
  const snapshotSummary = ({ request: _q, response: _r, ...summary }: any) => summary;
  /** The row the server stores for a saved response: secrets masked unless kept, body capped at 512 KB. */
  const snapshotRow = (where: { requestId: string; collectionId: string }, input: SnapshotInput) => {
    const s = sanitizeSnapshot(input);
    const now = clock();
    const status = Math.trunc(Number(input.response.status) || 0);
    const responseTime = Math.max(0, Math.round(Number(input.response.responseTime) || 0));
    const size = Math.max(0, Math.round(Number(input.response.size) || 0));
    const statusText = String(input.response.statusText ?? '').slice(0, 200);
    return withId({
      _id: newId(), ...where, workspaceId: LOCAL_WORKSPACE_ID,
      name: String(input.name).trim().slice(0, 120) || 'Snapshot', description: input.description?.trim() || null,
      status, statusText, isSample: !!input.isSample, secretsIncluded: s.secretsIncluded, bodyTruncated: s.bodyTruncated, binary: s.binary,
      responseTime, responseSize: size, createdBy: GUEST_ID, createdByName: null, createdAt: now, updatedAt: now,
      request: s.request,
      response: { status, statusText, headers: s.responseHeaders, body: s.responseBody, responseTime, size, bodyTruncated: s.bodyTruncated, binary: s.binary },
    });
  };
  /** Duplicate / copy: every saved response of one request, in the same order, under another. */
  const copySnapshots = async (fromRequestId: string, to: { requestId: string; collectionId: string }) => {
    const src = (await children('snapshots', 'requestId', fromRequestId)).sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
    for (const s of src) await store.put('snapshots', withId({ ...s, _id: newId(), ...to }));
  };

  // ── requests ──
  const newRequest = async (collectionId: string, body: any): Promise<any> => {
    const now = clock();
    const row = withId({
      _id: newId(), collectionId, folderId: body.folderId ?? null, name: body.name || 'New request', method: body.method || 'GET', url: body.url ?? '',
      params: body.params || [], headers: body.headers || [], auth: body.auth || { type: 'inherit' }, body: body.body || { mode: 'none' },
      settings: body.settings || {}, preRequestScript: body.preRequestScript || '', testScript: body.testScript || '', description: body.description || '',
      order: body.order ?? await countIn('requests', collectionId, body.folderId ?? null, 'folderId'), comments: [],
      createdBy: GUEST_ID, updatedBy: GUEST_ID, updatedBySession: null, version: 0, createdAt: now, updatedAt: now,
      ...pick(body, ['shareKey', 'shareBase', 'shareName', 'shareParts']), // a copy of a shared link's request (share-copy)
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
  // Environments attached to a collection (collection-environment-spec): the ordered list, default first.
  on('PUT', '/collections/:id/environments', async (c, [id]) => {
    const cur = await store.get('collections', id);
    if (!cur) return fail(404, 'Collection not found');
    const ids: string[] = [...new Set<string>(Array.isArray(c.body?.environmentIds) ? c.body.environmentIds : [])];
    if (ids.length > 10) return fail(400, 'Up to 10 environments per collection');
    for (const e of ids) if (!(await store.get('environments', e))) return fail(404, 'Environment not found');
    const next = { ...cur, environmentIds: ids, updatedAt: clock() };
    await store.put('collections', next);
    return ok(next);
  });
  on('DELETE', '/collections/:id', async (_c, [id]) => {
    await store.tx(async () => {
      for (const f of await children('folders', 'collectionId', id)) await store.del('folders', f._id);
      for (const r of await children('requests', 'collectionId', id)) await store.del('requests', r._id);
      for (const sn of await children('snapshots', 'collectionId', id)) await store.del('snapshots', sn._id);
      await store.del('collections', id);
    });
    return ok({ message: 'Collection deleted' });
  });

  // ── a copy of a shared link that follows it (public-link-clarity §3, option B; plan phase 1) ──
  /** The copy's folder for a shared folder `key`, made (with its parents) if the copy has none yet. */
  const copyFolder = async (collectionId: string, view: any, key: number | null | undefined, made: Map<number, string>): Promise<string | null> => {
    if (key == null) return null;
    if (made.has(key)) return made.get(key)!;
    const have = (await children('folders', 'collectionId', collectionId)).find((f) => f.shareKey === key);
    if (have) { made.set(key, have._id); return have._id; }
    const f = (view.folders ?? []).find((x: any) => x.key === key);
    if (!f) return null;
    const parentFolderId = await copyFolder(collectionId, view, f.parent, made);
    const row = withId({ _id: newId(), collectionId, parentFolderId, name: f.name, description: f.description || '', auth: { type: 'inherit' }, scripts: {}, preRequestScript: '', testScript: '', order: f.order ?? 0, shareKey: key, createdAt: clock(), updatedAt: clock() });
    await store.put('folders', row);
    made.set(key, row._id);
    return row._id;
  };
  const viewKeys = (view: any) => (view.requests ?? []).map((r: any) => r.key).filter(Boolean);
  /**
   * Servers on the link (public-link-clarity §4): each becomes an environment named after it, holding the host variable
   * and the link's other values the page shows (secrets and files stay out). It remembers which copy and server it is.
   */
  const serverEnvs = async (collectionId: string, view: any) => {
    const servers: any[] = Array.isArray(view.servers) ? view.servers : [];
    const hostVar = String(view.hostVariable || 'baseUrl');
    const others = (view.variables ?? []).filter((v: any) => v?.key && v.key !== hostVar && v.value && !v.secret && !v.notShared)
      .map((v: any) => ({ key: v.key, value: String(v.value), initialValue: String(v.value), enabled: true, type: 'default' }));
    const out: any[] = [];
    const put = async (name: string, variables: any[], shareServer?: string) => {
      const now = clock();
      const row = withId({ _id: newId(), workspaceId: LOCAL_WORKSPACE_ID, name, variables,
        shareCopyOf: collectionId, ...(shareServer ? { shareServer } : {}), createdBy: GUEST_ID, version: 0, updatedBy: null, updatedBySession: null, createdAt: now, updatedAt: now });
      await store.put('environments', row);
      out.push(row);
    };
    for (const srv of servers) await put(String(srv.name), [{ key: hostVar, value: String(srv.address), initialValue: String(srv.address), enabled: true, type: 'default' }, ...others], String(srv.name));
    // EXPLORE-R3-NOSRVVARS: no servers, but values the link shares (baseUrl among them): one environment, named after the link.
    if (!servers.length) {
      const all = (view.variables ?? []).filter((v: any) => v?.key && v.value && !v.secret && !v.notShared)
        .map((v: any) => ({ key: v.key, value: String(v.value), initialValue: String(v.value), enabled: true, type: 'default' }));
      if (all.length) await put(String(view.environmentName || view.note || view.collection.name), all);
    }
    // The default server comes first: the first attached environment is the collection's default.
    const isDefault = (e: any) => servers.some((x: any) => x.default && x.name === e.shareServer);
    return out.sort((a, b) => Number(isDefault(b)) - Number(isDefault(a)));
  };
  on('POST', '/workspaces/:id/share-copy', async (c) => {
    const { view, origin } = c.body ?? {};
    if (!view?.collection?.name || !origin?.shortId) return fail(400, 'view and origin required');
    return ok(await store.tx(async () => {
      const now = clock();
      const shareOrigin: ShareOrigin = { shortId: origin.shortId, v: String(view.version ?? ''), savedAt: now, updatedAt: now, sharedBy: view.sharedBy ?? null, keys: viewKeys(view) };
      const created = { ...(await createCollection({ name: view.collection.name, description: view.collection.description || '' })), shareOrigin: { ...shareOrigin, description: view.collection.description || '' } };
      await store.put('collections', created);
      const collection = created;
      const made = new Map<number, string>();
      for (const f of view.folders ?? []) await copyFolder(collection._id, view, f.key, made);
      for (const r of view.requests ?? []) await newRequest(collection._id, { ...copyFields(r), folderId: await copyFolder(collection._id, view, r.folder, made), order: r.order ?? 0 });
      const environments = await serverEnvs(collection._id, view);
      // R6-SYNC-ENV-ATTACH: the copied environments are attached to the copy, like the link had them.
      const attached = environments.length ? { ...collection, environmentIds: environments.map((e: any) => e._id) } : collection;
      if (environments.length) await store.put('collections', attached);
      return { ...attached, environments };
    }), 201);
  });
  /** `dryRun` answers what Get updates would do; without it the copy takes the link's view (never on its own). */
  on('POST', '/collections/:id/share-update', async (c, [id]) => {
    const col = await store.get('collections', id);
    if (!col?.shareOrigin) return fail(404, 'Not a copy of a shared link');
    const view = c.body?.view;
    if (!Array.isArray(view?.requests)) return fail(400, 'view required');
    const rows = await children('requests', 'collectionId', id);
    const plan = planCopyUpdate(rows, col.shareOrigin.keys, view);
    const answer = { changes: plan.changes, kept: plan.kept, conflicts: plan.conflicts };
    if (c.body.dryRun) return ok(answer);
    const collection = await store.tx(async () => {
      const now = clock();
      const made = new Map<number, string>();
      for (const { row, fields } of plan.update) await store.put('requests', { ...row, ...fields, ...stamp(c), version: (row.version ?? 0) + 1, updatedAt: now });
      for (const req of plan.add) await newRequest(id, { ...copyFields(req), folderId: await copyFolder(id, view, req.folder, made), order: req.order ?? 0 });
      for (const row of plan.remove) await dropRequest(row._id);
      // Kept as the guest has it; the next change upstream is compared with this version of the link.
      for (const { row, req } of plan.keep) {
        const { shareKey: _k, shareBase: _b, shareName: _n, shareParts: _p, ...detached } = row;
        await store.put('requests', req ? { ...row, shareBase: copyFields(req).shareBase, shareName: String(req.name ?? ''), shareParts: copyFields(req).shareParts } : detached);
      }
      // A server whose address changed on the link updates its environment's host variable.
      const hostVar = String(view.hostVariable || 'baseUrl');
      for (const env of (await store.all('environments')).filter((e: any) => e.shareCopyOf === id)) {
        const srv = (Array.isArray(view.servers) ? view.servers : []).find((x: any) => x.name === env.shareServer);
        const v = (env.variables ?? []).find((x: any) => x.key === hostVar);
        if (!srv || !v || (v.initialValue ?? v.value) === srv.address) continue;
        await store.put('environments', envNow(env, c, env.variables.map((x: any) => (x === v ? { ...x, value: srv.address, initialValue: srv.address } : x))));
      }
      // R6-SYNC-DESCRIPTION: the link's description, unless the copy's was edited here since the last sync (the name stays the guest's).
      const linkDesc = String(view.collection?.description ?? '');
      const synced = col.shareOrigin.description ?? col.description ?? '';
      const description = view.collection && (col.description ?? '') === synced ? linkDesc : col.description;
      const next = { ...col, description, shareOrigin: { ...col.shareOrigin, description: linkDesc, v: String(view.version ?? ''), updatedAt: now, sharedBy: view.sharedBy ?? col.shareOrigin.sharedBy ?? null, keys: viewKeys(view) } };
      await store.put('collections', next);
      return next;
    });
    return ok({ ...answer, collection });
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
        for (const r of await children('requests', 'folderId', fid)) { await store.put('requests', { ...r, collectionId: dest }); await moveSnapshots(r._id, dest); }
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
    const { copySnapshotsFrom } = c.body ?? {};
    return store.tx(async () => {
      const row = await newRequest(collectionId, c.body ?? {});
      if (copySnapshotsFrom) await copySnapshots(copySnapshotsFrom, { requestId: row._id, collectionId });
      return ok(row, 201);
    });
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
      if (collectionChanged) { patch.collectionId = dest; patch.folderId = destFolder; await moveSnapshots(id, dest); }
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
    await store.tx(() => dropRequest(id));
    return ok({ message: 'Request deleted' });
  });

  // ── environments ──
  on('GET', '/workspaces/:id/environments', async () => ok((await store.all('environments')).sort((a, b) => a.name.localeCompare(b.name))));
  on('POST', '/workspaces/:id/environments', async (c) => {
    const now = clock();
    const row = withId({ _id: newId(), workspaceId: LOCAL_WORKSPACE_ID, name: c.body.name, variables: c.body.variables || [], ...pickEnvSettings(c.body), createdBy: GUEST_ID, version: 0, updatedBy: null, updatedBySession: null, createdAt: now, updatedAt: now });
    await store.put('environments', row);
    return ok(row, 201);
  });
  on('PUT', '/environments/:id', async (c, [id]) => {
    const cur = await store.get('environments', id);
    if (!cur) return fail(404, 'Not found');
    const settings = { ...('color' in c.body ? { color: c.body.color } : {}), ...('askBeforeSend' in c.body ? { askBeforeSend: c.body.askBeforeSend } : {}) };
    // The settings alone keep the version, as on the server.
    if (c.body.name === undefined && !c.body.variables) {
      const next = { ...cur, ...settings };
      await store.put('environments', next);
      return ok(next);
    }
    if (isStale(cur, c.body.baseVersion, c)) return fail(409, 'A newer version was saved', { code: 'STALE', current: cur });
    const next = envNow(cur, c, c.body.variables ?? cur.variables, { ...settings, ...(c.body.name !== undefined ? { name: c.body.name } : {}) });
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
    const row = withId({ _id: newId(), workspaceId: LOCAL_WORKSPACE_ID, name, variables: src.variables || [], ...pickEnvSettings(src), createdBy: GUEST_ID, version: 0, updatedBy: null, updatedBySession: null, createdAt: now, updatedAt: now });
    await store.put('environments', row);
    return ok(row, 201);
  });
  on('DELETE', '/environments/:id', async (_c, [id]) => {
    await store.tx(async () => {
      // It leaves every collection it was attached to.
      for (const col of await store.all('collections')) {
        if (Array.isArray(col.environmentIds) && col.environmentIds.includes(id)) await store.put('collections', { ...col, environmentIds: col.environmentIds.filter((x: string) => x !== id) });
      }
      await store.del('environments', id);
    });
    return ok(null, 204);
  });
  const globalRow = async () => (await store.get('kv', 'globalEnvironment')) ?? withId({ _id: 'globalEnvironment', workspaceId: LOCAL_WORKSPACE_ID, name: 'Global', variables: [], version: 0, updatedBy: null, updatedBySession: null });
  on('GET', '/workspaces/:id/global-environment', async () => ok(await globalRow()));
  on('PUT', '/workspaces/:id/global-environment', async (c) => {
    const cur = await globalRow();
    if (isStale(cur, c.body.baseVersion, c)) return fail(409, 'A newer version was saved', { code: 'STALE', current: cur });
    const next = envNow(cur, c, c.body.variables ?? []);
    await store.put('kv', next);
    return ok(next);
  });

  // WSDL documents need an account: an empty list, so the tree loads quietly.
  on('GET', '/collections/:id/schemas', async () => ok([]));

  // ── saved responses ──
  on('GET', '/workspaces/:id/snapshots', async () => ok((await store.all('snapshots')).map(snapshotSummary).sort(newestFirst)));
  on('GET', '/snapshots/:id', async (_c, [id]) => {
    const s = await store.get('snapshots', id);
    return s ? ok(s) : fail(404, 'Saved response not found');
  });
  on('POST', '/requests/:id/snapshots', async (c, [requestId]) => store.tx(async () => {
    const request = await store.get('requests', requestId);
    if (!request) return fail(404, 'Request not found');
    if ((await children('snapshots', 'requestId', requestId)).length >= MAX_SNAPSHOTS_PER_REQUEST) {
      return fail(409, `${request.name} already has ${MAX_SNAPSHOTS_PER_REQUEST} saved responses, the most a request keeps. Delete one to save another.`, { code: 'SNAPSHOT_LIMIT', limit: MAX_SNAPSHOTS_PER_REQUEST });
    }
    const row = snapshotRow({ requestId, collectionId: request.collectionId }, c.body);
    await store.put('snapshots', row);
    return ok(row, 201);
  }));
  on('PATCH', '/snapshots/:id', async (c, [id]) => {
    const cur = await store.get('snapshots', id);
    if (!cur) return fail(404, 'Saved response not found');
    const { name, description } = c.body ?? {};
    const next = {
      ...cur,
      ...(name !== undefined ? { name: String(name).trim().slice(0, 120) || cur.name } : {}),
      ...(description !== undefined ? { description: description?.trim() || null } : {}),
      updatedAt: clock(),
    };
    await store.put('snapshots', next);
    return ok(next);
  });
  on('DELETE', '/snapshots/:id', async (_c, [id]) => {
    if (!(await store.get('snapshots', id))) return fail(404, 'Saved response not found');
    await store.del('snapshots', id);
    return ok({ message: 'Saved response deleted' });
  });

  // ── history (the last HISTORY_LIMIT requests) ──
  /** A list row: only what the lists show; headers and bodies come from GET /history/:id. */
  const historyRow = ({ requestSnapshot: q, responseSnapshot: _r, ...rest }: any) =>
    ({ ...rest, requestSnapshot: { method: q.method, url: q.url, rawUrl: q.rawUrl, name: q.name, requestId: q.requestId }, responseSnapshot: { status: rest.statusCode } });
  on('POST', '/workspaces/:id/history', async (c) => {
    const b = c.body ?? {};
    if (!b.requestSnapshot || typeof b.responseBody !== 'string') return fail(400, 'Invalid history entry');
    if ((await store.get('kv', 'settings'))?.saveHistory === false) return ok({ message: 'History saved' }, 201);
    let body: string = b.responseBody;
    let bodyTruncated = false;
    if (new TextEncoder().encode(body).length > HISTORY_BODY_BYTES) { body = body.substring(0, HISTORY_BODY_BYTES) + '... [truncated]'; bodyTruncated = true; }
    const { rawBody: _serverOnly, ...sent } = b.requestSnapshot; // the server's masking uses it; History here does not
    const requestSnapshot = sanitizeRequestSnapshot(sent, HISTORY_BODY_BYTES);
    const now = clock();
    await store.tx(async () => {
      await store.put('history', withId({
        _id: newId(), workspaceId: LOCAL_WORKSPACE_ID, userId: GUEST_ID, method: String(requestSnapshot.method || 'GET'), url: String(requestSnapshot.url || ''),
        statusCode: b.responseStatus, duration: b.responseTime, responseSizeBytes: b.responseSize, createdAt: now, updatedAt: now,
        requestSnapshot,
        responseSnapshot: { status: b.responseStatus, statusText: b.responseStatusText, headers: b.responseHeaders, body, bodyTruncated, responseTime: b.responseTime, size: b.responseSize, testResults: b.testResults ?? [] },
      }));
      // The oldest entries go first; the one just saved always stays.
      for (const old of (await store.all('history')).sort(newestFirst).slice(HISTORY_LIMIT)) await store.del('history', old._id);
    });
    return ok({ message: 'History saved' }, 201);
  });
  on('GET', '/workspaces/:id/history', async (c) => {
    const { method, status } = (c.query ?? {}) as Record<string, string>;
    const page = Math.max(1, Math.floor(Number(c.query?.page)) || 1);
    const limit = Math.min(200, Math.max(1, Math.floor(Number(c.query?.limit)) || 50));
    const rows = (await store.all('history'))
      .filter((h) => (!method || h.method === String(method).toUpperCase()) && (!status || !Number.isFinite(+status) || h.statusCode === +status))
      .sort(newestFirst);
    return ok({ items: rows.slice((page - 1) * limit, page * limit).map(historyRow), total: rows.length });
  });
  on('GET', '/history/:id', async (_c, [id]) => {
    const h = await store.get('history', id);
    return h ? ok(h) : fail(404, 'Not found');
  });
  on('DELETE', '/history/:id', async (_c, [id]) => {
    if (!(await store.get('history', id))) return fail(404, 'Not found');
    await store.del('history', id);
    return ok({ message: 'Deleted' });
  });
  const clearHistory = async (): Promise<LocalReply> => {
    await store.tx(async () => { for (const h of await store.all('history')) await store.del('history', h._id); });
    return ok({ message: 'History cleared' });
  };
  on('DELETE', '/history', async (c) => (c.query?.workspaceId ? clearHistory() : fail(400, 'workspaceId is required')));
  on('DELETE', '/workspaces/:id/history', async () => clearHistory());
  on('POST', '/history/:id/save', async (c, [id]) => store.tx(async () => {
    const item = await store.get('history', id);
    if (!item) return fail(404, 'Not found');
    const { collectionId, folderId = null, name } = c.body ?? {};
    if (!collectionId) return fail(400, 'collectionId required');
    if (!(await store.get('collections', collectionId))) return fail(404, 'Not found');
    if (folderId) {
      const folder = await store.get('folders', folderId);
      if (!folder || folder.collectionId !== collectionId) return fail(404, 'Not found');
    }
    const q = item.requestSnapshot;
    const reqName = name || q.url;
    // Saving the same entry into the same place again returns the request made the first time.
    const existing = (await children('requests', 'collectionId', collectionId)).find((r) => (r.folderId ?? null) === folderId && r.name === reqName && r.method === q.method && r.url === q.url);
    if (existing) return ok(existing);
    return ok(await newRequest(collectionId, {
      folderId, name: reqName, method: q.method, url: q.url,
      headers: Object.entries(q.headers ?? {}).map(([key, value]) => ({ key, value: String(value), enabled: true })),
      params: q.params ?? [], body: { mode: 'raw', raw: q.body ?? '' },
    }), 201);
  }));

  // ── import and export (the server's own parsers and serializers) ──
  on('POST', '/collections/import', async (c) => {
    let parsed;
    try { parsed = parsePostmanCollection(c.body?.collection); } catch (err) {
      if (err instanceof ImportError) return fail(400, err.message);
      throw err;
    }
    return store.tx(async () => {
      // Importing the same file twice must not leave two collections with one name.
      const taken = new Set((await store.all('collections')).map((x) => x.name));
      let name = parsed.name;
      for (let n = 2; taken.has(name); n++) name = `${parsed.name} (${n})`;
      const col = await createCollection({ name, description: parsed.description, variables: parsed.variables, auth: parsed.auth, preRequestScript: parsed.preRequestScript, testScript: parsed.testScript });
      let folders = 0, requests = 0, unlinked = 0;
      // Waits for a Kafka message, linked to their connection once every request has its id.
      const waits: Array<{ row: any; connection: ConnectionPlace }> = [];
      const addLevel = async (items: typeof parsed.items, parentFolderId: string | null) => {
        let folderOrder = 0, requestOrder = 0;
        for (const node of items) {
          if (node.kind === 'folder') {
            const now = clock();
            const f = withId({ _id: newId(), collectionId: col._id, parentFolderId, name: node.name, description: node.description, auth: node.auth, scripts: {}, preRequestScript: node.preRequestScript, testScript: node.testScript, order: folderOrder++, createdAt: now, updatedAt: now });
            await store.put('folders', f);
            folders++;
            await addLevel(node.items, f._id);
          } else {
            // A WSDL link needs the document, which only an account keeps.
            if (node.schemaLink) unlinked++;
            const r = await newRequest(col._id, { ...node, folderId: parentFolderId, order: requestOrder++ });
            if (node.waitConnection) waits.push({ row: r, connection: node.waitConnection });
            requests++;
            for (const ex of node.examples) await store.put('snapshots', snapshotRow({ requestId: r._id, collectionId: col._id }, ex as SnapshotInput));
          }
        }
      };
      await addLevel(parsed.items, null);
      if (waits.length) {
        const [allFolders, allRequests, collections] = await Promise.all([store.all('folders'), store.all('requests'), store.all('collections')]);
        // The connection from the file first, else one of the same name and place already here.
        const places = allRequests.filter((r) => r.method === 'KAFKA').map((r) => ({
          r, place: placeOf(r.name, r.folderId, allFolders, r.collectionId === col._id ? parsed.name : collections.find((x) => x._id === r.collectionId)?.name ?? ''),
        })).sort((a, b) => Number(b.r.collectionId === col._id) - Number(a.r.collectionId === col._id));
        for (const { row, connection } of waits) {
          const found = places.find((p) => samePlace(p.place, connection));
          if (found) await store.put('requests', { ...row, settings: { ...row.settings, waitForMessage: { ...row.settings.waitForMessage, connectionId: found.r._id } } });
        }
      }
      const warnings = unlinked ? [`${unlinked} request(s) were imported without their WSDL link: WSDL needs an account`] : [];
      return ok({ collectionId: col._id, collection: col, folders, requests, warnings });
    });
  });
  on('GET', '/collections/:id/export', async (c, [id]) => {
    const collection = await store.get('collections', id);
    if (!collection) return fail(404, 'Not found');
    const includeSecrets = c.query?.includeSecrets === 'true';
    const snapshots = (await children('snapshots', 'collectionId', id)).sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt))).map((sn) => {
      if (includeSecrets) return sn;
      const m = maskSnapshot(sn.request, sn.response.headers, sn.response.body);
      return { ...sn, request: m.request, response: { ...sn.response, headers: m.headers, body: m.body } };
    });
    const allFolders = await store.all('folders'), collections = await store.all('collections');
    const connections = new Map((await store.all('requests')).filter((r) => r.method === 'KAFKA')
      .map((r) => [String(r._id), placeOf(r.name, r.folderId, allFolders, collections.find((x) => x._id === r.collectionId)?.name ?? '')]));
    return ok(toPostmanCollection(collection, await children('folders', 'collectionId', id), await children('requests', 'collectionId', id), { includeSecrets, snapshots, schemas: [], connections }));
  });
  on('POST', '/requests/import/curl', async (c) => (typeof c.body?.curl === 'string' && c.body.curl ? ok({ name: 'Imported cURL', ...parseCurl(c.body.curl) }) : fail(400, 'curl string required')));
  on('POST', '/requests/import/raw-http', async (c) => {
    if (typeof c.body?.raw !== 'string' || !c.body.raw) return fail(400, 'raw HTTP string required');
    const parsed = parseRawHttp(c.body.raw);
    return parsed ? ok({ name: 'Imported raw HTTP', ...parsed }) : fail(400, 'Empty input');
  });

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
  if (!u) return 'New request';
  const path = u.replace(/^\{\{[^}]+\}\}/, '').replace(/^[a-z]+:\/\/[^/]+/i, '').split(/[?#]/)[0] || '/';
  return `${method} ${path}`;
}
