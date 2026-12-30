import { useMemo } from 'react';
import { remapWait } from '../../../server/src/utils/waitConnection';
import { create } from 'zustand';
import api from '../api/axios';
import { useToastStore } from './toastStore';
import { useAuthStore } from './authStore';
import { toRequestPayload } from '../utils/requestPayload';

/** R5-TOAST-NO-NAME: stands for a collection whose name is unknown (see quotedName in utils/collectionAccess). */
export const NAMELESS_COLLECTION = '(unnamed collection)';

const runWhenIdle = (fn: () => void) =>
  typeof requestIdleCallback === 'function' ? requestIdleCallback(fn, { timeout: 2000 }) : setTimeout(fn, 0);

// The server broadcasts create/duplicate events to every socket in the
// workspace, including the one that made the REST call — so the client that
// just created an item can also receive its own creation as a socket echo
// a moment later. Append-only reducers must dedupe by id or a lucky race
// renders the same item twice.
function appendUnique<T extends { _id: string }>(arr: T[] | undefined, item: T): T[] {
  const base = Array.isArray(arr) ? arr : [];
  return base.some(x => x._id === item._id) ? base : [...base, item];
}

// Appending to a bucket that was never fetched would create a partial list
// that the lazy loader then treats as complete, hiding the rest.
function appendIfLoaded<T extends { _id: string }>(arr: T[] | 'loading' | undefined, item: T): T[] | 'loading' | undefined {
  return Array.isArray(arr) ? appendUnique(arr, item) : arr;
}

export interface CollectionItem {
  _id: string;
  name: string;
  order: number;
}

export interface Collection extends CollectionItem {
  variables: any[];
  /** Sent by the tree: this collection is synced from a source, and why that last failed. */
  isFork?: boolean;
  forkSyncError?: string | null;
  /** Collection access: the caller's access on it (absent: the workspace role). */
  access?: 'everyone';
  myRole?: 'viewer' | 'editor' | 'owner';
  /** The environments attached to it, default first (docs/plans/collection-environment-spec.md). */
  environmentIds?: string[];
  workspaceId?: string;
  preRequestScript?: string;
  testScript?: string;
  auth?: any; // Inherit Auth Support
  createdAt?: string;
  updatedAt?: string;
  /** Settings version (bumped by every settings save) and who saved it last, from live updates. */
  version?: number;
  updatedByName?: string;
}

export interface Folder extends CollectionItem {
  collectionId: string;
  parentFolderId: string | null;
  preRequestScript?: string;
  testScript?: string;
  auth?: any; // Inherit Auth Support
  description?: string;
  version?: number;
  updatedByName?: string;
}

export interface ApiRequest extends CollectionItem {
  collectionId: string;
  folderId: string | null;
  method: string;
  url?: string;
  updatedAt?: any;
}

interface CollectionStore {
  collections: Collection[];
  foldersByCollection: Record<string, Folder[] | 'loading'>;
  requestsByFolder: Record<string, ApiRequest[] | 'loading'>;
  openCollectionIds: Set<string>;

  // Basic setters
  setCollections: (collections: Collection[]) => void;
  setFoldersByCollection: (folders: Record<string, Folder[] | 'loading'>) => void;
  setRequestsByFolder: (requests: Record<string, ApiRequest[] | 'loading'>) => void;

  // Open/close tree nodes
  toggleCollectionOpen: (id: string) => void;
  openCollection: (id: string) => void;
  /** Where "New request / New folder" puts things: a collection or folder id last chosen, per workspace, for this session. */
  chosenPlaces: Record<string, string>;
  choosePlace: (workspaceId: string, id: string) => void;
  /** Opens or closes a collection or folder (openCollectionIds holds both). */
  setOpen: (id: string, open: boolean) => void;

  // Fetch
  loadWorkspace: (workspaceId: string) => Promise<void>;
  loadCollectionChildren: (collectionId: string) => Promise<void>;
  refreshCollectionChildren: (collectionId: string) => Promise<void>;
  loadFolderChildren: (collectionId: string, folderId: string) => Promise<void>;

  // Collection CRUD
  createCollection: (workspaceId: string, name: string) => Promise<Collection>;
  renameCollection: (id: string, name: string) => Promise<void>;
  deleteCollection: (id: string) => Promise<void>;
  duplicateCollection: (id: string, workspaceId: string) => Promise<void>;

  // Folder CRUD
  createFolder: (collectionId: string, name: string, parentFolderId?: string) => Promise<Folder>;
  renameFolder: (id: string, name: string) => Promise<void>;
  deleteFolder: (id: string) => Promise<void>;
  duplicateFolder: (id: string, collectionId: string, parentFolderId?: string | null) => Promise<void>;

  // Request CRUD
  createRequest: (collectionId: string, name: string, folderId?: string) => Promise<ApiRequest>;
  renameRequest: (id: string, name: string) => Promise<void>;
  deleteRequest: (id: string) => Promise<void>;
  duplicateRequest: (id: string) => Promise<void>;
  // Copy / paste in the tree: the copied request (session only, cleared on a workspace switch).
  copiedRequest: { id: string; name: string } | null;
  copyRequest: (id: string) => void;
  pasteRequest: (collectionId: string, folderId: string | null) => Promise<ApiRequest | undefined>;
  moveRequest: (id: string, newCollectionId: string, newFolderId: string | null) => Promise<void>;
  moveFolder: (folderId: string, newCollectionId: string, newParentFolderId: string | null) => Promise<void>;
  reorderItems: (type: 'collection' | 'folder' | 'request', items: { id: string; order: number }[]) => Promise<void>;

  // Socket reducers
  applyCollectionUpserted: (collection: Collection) => void;
  applyForkDetached: (id: string) => void;
  applyCollectionDeleted: (id: string) => void;
  applyFolderUpserted: (folder: Folder) => void;
  applyFolderDeleted: (id: string) => void;
  applyRequestUpserted: (request: ApiRequest) => void;
  applyRequestDeleted: (id: string) => void;
  applyWorkspaceReordered: (payload: { collections?: Collection[], folders?: Folder[], requests?: ApiRequest[] }) => void;
}

// Several loads can be in flight at once: login selects a default workspace,
// then the test (or the user) switches to another before the first response
// arrives. A late response must not replace the collection list of the
// workspace that is current now.
let workspaceLoadSeq = 0;
let loadedWorkspaceId: string | null = null;
let loadingWorkspaceId: string | null = null;
// The last server tree put in the store. While the store still holds those very objects, a reload that
// answers the same ETag has nothing to apply or to write to IndexedDB (every window focus reloads).
let applied: { etag: string; state: Pick<CollectionStore, 'collections' | 'foldersByCollection' | 'requestsByFolder'> } | null = null;

/** A tree request for this workspace is on the wire (the socket's first connect then has nothing to add). */
export const isWorkspaceLoading = (workspaceId: string) => loadingWorkspaceId === workspaceId;

const byOrder = (a: CollectionItem, b: CollectionItem) => (a.order || 0) - (b.order || 0);

// Every collection and folder gets a bucket, empty or not: an absent bucket
// means "not fetched", and loadCollectionChildren/loadFolderChildren would
// hit the network for it.
function buildTree(collections: Collection[], folders: Folder[], requests: ApiRequest[]) {
  const foldersByCollection: Record<string, Folder[]> = {};
  const requestsByFolder: Record<string, ApiRequest[]> = {};
  for (const c of collections) { foldersByCollection[c._id] = []; requestsByFolder[c._id] = []; }
  for (const f of folders) { foldersByCollection[f._id] = []; requestsByFolder[f._id] = []; }
  for (const f of folders) (foldersByCollection[f.parentFolderId || f.collectionId] ??= []).push(f);
  for (const r of requests) (requestsByFolder[r.folderId || r.collectionId] ??= []).push(r);
  for (const arr of Object.values(foldersByCollection)) arr.sort(byOrder);
  for (const arr of Object.values(requestsByFolder)) arr.sort(byOrder);
  return { foldersByCollection, requestsByFolder };
}

// "<base>", then "<base> 2", "<base> 3"... until the name is free among the
// siblings, so repeated copies never end up with identical names.
export function uniqueName(base: string, taken: Iterable<string>): string {
  const names = new Set(taken);
  if (!names.has(base)) return base;
  const m = base.match(/^(.*) \(Copy\)$/);
  for (let n = 2; ; n++) {
    const candidate = m ? `${m[1]} (Copy ${n})` : `${base} ${n}`;
    if (!names.has(candidate)) return candidate;
  }
}

function requestCopyPayload(source: any, name: string, folderId: string | null) {
  return { ...toRequestPayload({ ...source, name }), folderId };
}

// Optimistic edits (rename / delete) change the tree before the server
// answers. When the server says no, reload the workspace so the tree shows
// what is really stored instead of an edit that never happened.
function resyncAfterFailure(action: string) {
  return (err: any) => {
    console.error(err);
    if (err?.response?.status !== 403) {
      const reason = err?.response?.data?.message || err?.message || 'unknown error';
      useToastStore.getState().addToast('error', `${action} failed: ${reason}`);
    }
    if (loadedWorkspaceId) void useCollectionStore.getState().loadWorkspace(loadedWorkspaceId);
  };
}

// The create endpoints reject unknown keys and explicit nulls.
function definedOnly<T extends Record<string, any>>(obj: T): Partial<T> {
  return Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined && v !== null)) as Partial<T>;
}

export function findFolder(id: string): Folder | undefined {
  for (const arr of Object.values(useCollectionStore.getState().foldersByCollection)) {
    if (Array.isArray(arr)) { const f = (arr as Folder[]).find(x => x._id === id); if (f) return f; }
  }
  return undefined;
}

function findRequest(id: string): ApiRequest | undefined {
  for (const arr of Object.values(useCollectionStore.getState().requestsByFolder)) {
    if (Array.isArray(arr)) { const r = (arr as ApiRequest[]).find(x => x._id === id); if (r) return r; }
  }
  return undefined;
}

/** "Collection › Folder › Sub-folder" for a place in the tree. */
export function placePath(collectionId: string, folderId: string | null): string {
  const names: string[] = [];
  for (let f = folderId ? findFolder(folderId) : undefined, guard = 0; f && guard < 50; f = f.parentFolderId ? findFolder(f.parentFolderId) : undefined, guard++) names.unshift(f.name);
  return [useCollectionStore.getState().collections.find(c => c._id === collectionId)?.name ?? '', ...names].join(' › ');
}

/** Deleting the copied request, or the folder / collection that holds it, clears the copy (round 2, R2-2). */
function dropCopyInside(containerId: string) {
  const copied = useCollectionStore.getState().copiedRequest;
  const r = copied && findRequest(copied.id);
  if (!copied) return;
  let inside = !r || r._id === containerId || r.collectionId === containerId;
  for (let f = r?.folderId ?? null, guard = 0; !inside && f && guard < 50; f = findFolder(f)?.parentFolderId ?? null, guard++) inside = f === containerId;
  if (inside) useCollectionStore.setState({ copiedRequest: null });
}

/** A duplicate's waits for a Kafka message point at the duplicated connections, once everything is copied. */
async function linkCopiedWaits(copies: Map<string, ApiRequest>) {
  const ids = new Map([...copies].map(([from, r]) => [from, r._id]));
  for (const r of copies.values()) {
    const before = (r as any).settings;
    const settings = remapWait(before, ids);
    if (settings !== before) await api.put(`/requests/${r._id}`, { settings });
  }
}

async function copyRequestInto(source: ApiRequest, collectionId: string, folderId: string | null, name: string, copies?: Map<string, ApiRequest>): Promise<ApiRequest> {
  // The saved responses (snapshots) come along.
  const res = await api.post(`/collections/${collectionId}/requests`, { ...requestCopyPayload(source, name, folderId), copySnapshotsFrom: source._id });
  useCollectionStore.setState((state) => {
    const parentId = res.data.folderId || res.data.collectionId;
    return { requestsByFolder: { ...state.requestsByFolder, [parentId]: appendUnique(state.requestsByFolder[parentId] as ApiRequest[], res.data) } };
  });
  copies?.set(source._id, res.data);
  return res.data;
}

async function copyFolderTree(sourceId: string, collectionId: string, parentFolderId: string | null, name: string, copies: Map<string, ApiRequest>): Promise<void> {
  const source: any = findFolder(sourceId);
  if (!source) return;
  await useCollectionStore.getState().loadFolderChildren(source.collectionId, sourceId);

  const fRes = await api.post(`/collections/${collectionId}/folders`, definedOnly({
    name, parentFolderId,
    description: source.description,
    preRequestScript: source.preRequestScript,
    testScript: source.testScript,
  }));
  let newFolder: Folder = fRes.data;
  if (source.auth) newFolder = (await api.put(`/folders/${newFolder._id}`, { auth: source.auth })).data;

  useCollectionStore.setState((state) => {
    const parentKey = newFolder.parentFolderId || newFolder.collectionId;
    return {
      foldersByCollection: {
        ...state.foldersByCollection,
        [parentKey]: appendUnique(state.foldersByCollection[parentKey] as Folder[], newFolder),
        [newFolder._id]: state.foldersByCollection[newFolder._id] ?? [],
      },
      requestsByFolder: { ...state.requestsByFolder, [newFolder._id]: state.requestsByFolder[newFolder._id] ?? [] },
    };
  });

  const { foldersByCollection, requestsByFolder } = useCollectionStore.getState();
  const requests = Array.isArray(requestsByFolder[sourceId]) ? requestsByFolder[sourceId] as ApiRequest[] : [];
  for (const req of requests) await copyRequestInto(req, collectionId, newFolder._id, req.name, copies);
  const children = Array.isArray(foldersByCollection[sourceId]) ? foldersByCollection[sourceId] as Folder[] : [];
  for (const child of children) await copyFolderTree(child._id, collectionId, newFolder._id, child.name, copies);
}

// Open tabs keep their own copy of collectionId/folderId; after a move they must follow,
// otherwise the next save sends the stale folderId and the server rejects it (400).
async function syncOpenTabsLocation() {
  const { useRequestStore } = await import('./requestStore');
  const loc = new Map<string, { collectionId: string; folderId: string | null }>();
  for (const arr of Object.values(useCollectionStore.getState().requestsByFolder)) {
    if (!Array.isArray(arr)) continue;
    for (const r of arr as ApiRequest[]) loc.set(r._id, { collectionId: r.collectionId, folderId: r.folderId ?? null });
  }
  const fix = <T extends { _id?: string; collectionId?: string; folderId?: string | null }>(t: T): T => {
    const l = t._id ? loc.get(t._id) : undefined;
    return l && (t.collectionId !== l.collectionId || (t.folderId ?? null) !== l.folderId) ? { ...t, ...l } : t;
  };
  useRequestStore.setState((s) => ({
    tabs: s.tabs.map(fix),
    activeRequest: s.activeRequest ? fix(s.activeRequest) : s.activeRequest,
  }));
}

// A request renamed or deleted in the tree must be reflected in its open tab:
// the tab title follows the new name (unsaved edits are untouched) and a tab of
// a deleted request is closed so it cannot be "saved" back as a 404.
async function syncOpenTabsRequest(id: string, change: { name: string; collectionId?: string; folderId?: string | null } | 'deleted' | 'deleted-remotely', toastClean = false) {
  const { useRequestStore } = await import('./requestStore');
  const state = useRequestStore.getState();
  const isTarget = (t: { _id?: string; tabType?: string }) => t._id === id && t.tabType !== 'environment';
  if (change === 'deleted' || change === 'deleted-remotely') {
    const { canEditCollection } = await import('../utils/collectionAccess');
    for (const t of state.tabs.filter(isTarget)) {
      // DELETE-DRAFT: someone else's delete never throws unsaved edits away; Save then offers "Save as new".
      if (change === 'deleted-remotely' && t.isDirty) {
        if (t.deletedRemotely) continue; // already marked (own delete, then its echo)
        // The "newer version" banner no longer applies: the deleted banner replaces it.
        if (t.tabId) { const { useConflictBanner } = await import('./conflictStore'); useConflictBanner.getState().drop(t.tabId); }
        const mark = <T extends { _id?: string; tabType?: string } | null>(x: T): T => (x && isTarget(x) ? { ...x, deletedRemotely: true } : x);
        useRequestStore.setState((s) => ({ tabs: s.tabs.map(mark), activeRequest: mark(s.activeRequest) }));
        // R6-DUP-DELETED-NOTICE: the open tab already shows this in its deleted banner, so no toast then.
        const bannerShown = state.activeRequest?.tabId === t.tabId && !t.lostAccess;
        // R4-FALSE-DELETED: a view-only tab has no Save, so the toast does not offer it.
        if (!bannerShown) useToastStore.getState().addToast('info', canEditCollection(t.collectionId) && !t.lostAccess
          ? `“${t.name}” was deleted. Your unsaved changes are still in its tab; Save keeps them as a new request.`
          : `“${t.name}” was deleted. Your unsaved changes stay in its tab until you close it.`);
      } else if (t.tabId) {
        // R6-CLEAN-TAB-REMOTE-DELETE: a clean tab no longer vanishes without a word. The event does not say who.
        if (toastClean && !t.lostAccess) useToastStore.getState().addToast('info', `“${t.name}” was deleted by someone else.`);
        state.closeTab(t.tabId);
      }
    }
    return;
  }
  // EXPLORE-R3-MOVE-TAB: a move by someone else carries the new place; the tab follows it (breadcrumb, Bulk edit, next save).
  const moved = (t: { collectionId?: string; folderId?: string | null }) =>
    !!change.collectionId && change.folderId !== undefined && (t.collectionId !== change.collectionId || (t.folderId ?? null) !== (change.folderId ?? null));
  const rename = <T extends { _id?: string; tabType?: string; name: string; collectionId?: string; folderId?: string | null }>(t: T): T => {
    if (!isTarget(t)) return t;
    const next = { ...t };
    if (change.name && t.name !== change.name) next.name = change.name;
    if (moved(t)) { next.collectionId = change.collectionId; next.folderId = change.folderId ?? null; }
    return next.name !== t.name || moved(t) ? next : t;
  };
  useRequestStore.setState((s) => ({
    tabs: s.tabs.map(rename),
    activeRequest: s.activeRequest ? rename(s.activeRequest) : s.activeRequest,
  }));
}

/** R6-OWN-DELETE-UNSAVED: the delete confirm says how many open tabs with unsaved changes survive it ('' for none). */
export function unsavedTabsNote(rootId: string, tabs: { _id?: string; isDirty?: boolean; tabType?: string }[]): string {
  const ids = new Set(requestIdsUnder(rootId, useCollectionStore.getState()));
  const n = tabs.filter((t) => t.isDirty && t._id && t.tabType !== 'environment' && ids.has(t._id)).length;
  return n ? ` ${n} open tab${n === 1 ? '' : 's'} with unsaved changes stay${n === 1 ? 's' : ''} open, so you can save ${n === 1 ? 'it' : 'them'} as ${n === 1 ? 'a new request' : 'new requests'}.` : '';
}

/** FOLDER-REQUEST-FOR-GOOD: the loaded requests under a folder, at any depth (the folder delete confirm counts them). */
export function requestCountUnder(rootId: string): number {
  return requestIdsUnder(rootId, useCollectionStore.getState()).length;
}

/** The loaded sub-folders under a folder, at any depth (the folder delete confirm counts them). */
export function folderCountUnder(rootId: string): number {
  return subtreeIds(rootId, useCollectionStore.getState().foldersByCollection).length - 1;
}

/** FOLDER-REQUEST-FOR-GOOD: the part of a folder or request delete confirm after the name. Nothing goes to the recycle bin. */
export function forGoodDeleteTail(requestCount: number, folderCount = 0): string {
  const inside = [[requestCount, 'request'], [folderCount, 'folder']].filter(([n]) => n).map(([n, what]) => `${n} ${what}${n === 1 ? '' : 's'}`).join(' and ');
  return `${inside && ` with ${inside}`}? It is deleted for good: it does not go to the recycle bin.`;
}

/** Ids of the loaded requests under a collection or folder, at any depth (read before the store drops them). */
/** The id and every folder id below it (a collection or a folder). */
function subtreeIds(rootId: string, foldersByCollection: CollectionStore['foldersByCollection']): string[] {
  const out = [rootId];
  for (let i = 0; i < out.length && out.length < 10000; i++) {
    const kids = foldersByCollection[out[i]];
    if (Array.isArray(kids)) for (const f of kids) if (!out.includes(f._id)) out.push(f._id);
  }
  return out;
}

function requestIdsUnder(rootId: string, state: Pick<CollectionStore, 'foldersByCollection' | 'requestsByFolder'>): string[] {
  const ids: string[] = [];
  const stack = [rootId];
  while (stack.length) {
    const id = stack.pop()!;
    const reqs = state.requestsByFolder[id];
    if (Array.isArray(reqs)) for (const r of reqs as ApiRequest[]) ids.push(r._id);
    const folders = state.foldersByCollection[id];
    if (Array.isArray(folders)) for (const f of folders as Folder[]) stack.push(f._id);
  }
  return ids;
}

/** Folders and collections this client deleted itself: their echo closes tabs without a toast. */
const ownTreeDeletes = new Set<string>();

/** FOLDER-DELETE-TABS: a folder or collection is gone; ask the server which open requests went with it. */
async function syncTabsAfterTreeDelete(id: string, home?: string) {
  const own = ownTreeDeletes.delete(id);
  const { useRequestStore } = await import('./requestStore');
  const closed: string[] = [];
  await Promise.all(useRequestStore.getState().tabs.map(async (t) => {
    const rid = t._id;
    if (!rid || t.tabType === 'environment') return;
    // R4-FALSE-DELETED: only the collection the deleted item was in (when known); a tab of a collection this user can
    // no longer open also answers 404, and it was not deleted.
    if (t.lostAccess || (home && t.collectionId !== home)) return;
    try { await api.get(`/requests/${rid}`); } catch (e: any) {
      if (e?.response?.status !== 404) return;
      // EXPLORE-R3-CLOSED-TOAST: a clean tab no longer disappears silently (a dirty one has its own toast).
      for (const x of useRequestStore.getState().tabs) if (x._id === rid && x.tabType !== 'environment' && !x.isDirty) closed.push(x.name);
      await syncOpenTabsRequest(rid, 'deleted-remotely');
    }
  }));
  if (own || !closed.length) return;
  useToastStore.getState().addToast('info', closed.length === 1
    ? `“${closed[0]}” was closed: it was deleted.`
    : `${closed.length} tabs were closed because their requests were deleted: ${closed.map((n) => `“${n}”`).join(', ')}`);
}

/**
 * This user can no longer open a collection (collection-access-spec): its clean tabs close, a tab with unsaved changes
 * stays, marked, without Save, until the user closes it; one toast says so.
 */
export async function loseCollectionAccess(collectionId: string, name: string, toast = 'A workspace owner changed who can open it.') {
  const { useRequestStore } = await import('./requestStore');
  const ofIt = (t: { collectionId?: string; tabType?: string } | null) => !!t && t.collectionId === collectionId && t.tabType !== 'environment';
  const rs = useRequestStore.getState();
  for (const t of rs.tabs.filter((x) => ofIt(x) && !x.isDirty)) if (t.tabId) rs.closeTab(t.tabId);
  const mark = <T extends { collectionId?: string; tabType?: string } | null>(t: T): T => (ofIt(t) ? { ...t, lostAccess: name } : t);
  useRequestStore.setState((st) => ({ tabs: st.tabs.map(mark), activeRequest: mark(st.activeRequest) }));
  useCollectionStore.setState((st) => ({ collections: st.collections.filter((c) => c._id !== collectionId) }));
  useToastStore.getState().addToast('info', toast, undefined, `You no longer have access to ${!name || name === NAMELESS_COLLECTION ? 'a collection' : `“${name}”`}`);
}

// R4-LIMITED-STALE-TAB: a tab restored after a reload may belong to a collection this user can no longer open (it is
// not in the tree and its request answers 404). It follows the live path above.
async function dropTabsWithoutAccess(collections: Collection[], names: Map<string, string>) {
  const { useRequestStore } = await import('./requestStore');
  const visible = new Set(collections.map((c) => c._id));
  const lost = new Set<string>();
  await Promise.all(useRequestStore.getState().tabs.map(async (t) => {
    if (!t._id || !t.collectionId || t.tabType === 'environment' || t.lostAccess || visible.has(t.collectionId) || lost.has(t.collectionId)) return;
    try { await api.get(`/requests/${t._id}`); } catch (e: any) { if (e?.response?.status === 404) lost.add(t.collectionId); }
  }));
  for (const id of lost) await loseCollectionAccess(id, names.get(id) ?? NAMELESS_COLLECTION, 'Its open tabs were closed; unsaved changes stay in their tab.');
}

// R3-5: the open collections and folders are kept on this device, per user and workspace (oldest opened drop out first).
const OPEN_MAX = 1000;
const openKey = (workspaceId: string) => {
  const userId = useAuthStore.getState().user?.id;
  return userId ? `reqspace:tree-open:${userId}:${workspaceId}` : null;
};
function readOpen(workspaceId: string): Set<string> {
  const key = openKey(workspaceId);
  try {
    const ids = key ? JSON.parse(localStorage.getItem(key) || '[]') : [];
    return new Set(Array.isArray(ids) ? ids.filter((x): x is string => typeof x === 'string') : []);
  } catch { return new Set(); }
}
/** While the tree filter is on, opening and closing is not saved (the filter only shows matches). */
export const treeOpenSaving = { paused: false };

export const useCollectionStore = create<CollectionStore>((set, get) => ({
  collections: [],
  foldersByCollection: {},
  requestsByFolder: {},
  openCollectionIds: new Set<string>(),
  chosenPlaces: {},
  choosePlace: (workspaceId, id) => set((state) => ({ chosenPlaces: { ...state.chosenPlaces, [workspaceId]: id } })),
  copiedRequest: null,

  setCollections: (collections) => set({ collections }),
  setFoldersByCollection: (foldersByCollection) => set({ foldersByCollection }),
  setRequestsByFolder: (requestsByFolder) => set({ requestsByFolder }),

  // Socket reducers implementation
  applyCollectionUpserted: (c) => set((state) => {
    const existing = state.collections.find(col => col._id === c._id);
    return existing 
      ? { collections: state.collections.map(col => col._id === c._id ? { ...col, ...c } : col) }
      : { collections: [...state.collections, c] };
  }),
  applyForkDetached: (id) => set((state) => ({
    collections: state.collections.map(c => (c._id === id ? { ...c, isFork: false, forkSyncError: null } : c)),
  })),
  applyCollectionDeleted: (id) => set((state) => {
    void syncTabsAfterTreeDelete(id, id);
    const nextF = { ...state.foldersByCollection };
    const nextR = { ...state.requestsByFolder };
    for (const k of subtreeIds(id, state.foldersByCollection)) { delete nextR[k]; delete nextF[k]; }
    return {
      collections: state.collections.filter(c => c._id !== id),
      foldersByCollection: nextF,
      requestsByFolder: nextR,
    };
  }),
  applyFolderUpserted: (f) => set((state) => {
    const parentId = f.parentFolderId || f.collectionId;
    // A move arrives as an update with a new parent; without this the folder
    // stayed in its old bucket too and showed up twice for everyone else.
    const nextF = { ...state.foldersByCollection };
    let moved = false;
    for (const key of Object.keys(nextF)) {
      const bucket = nextF[key];
      if (key !== parentId && Array.isArray(bucket) && bucket.some(x => x._id === f._id)) {
        nextF[key] = bucket.filter(x => x._id !== f._id);
        moved = true;
      }
    }
    const arr = nextF[parentId];
    if (!Array.isArray(arr)) return moved ? { foldersByCollection: nextF } : {};
    const existing = arr.find(fol => fol._id === f._id);
    nextF[parentId] = existing ? arr.map(fol => fol._id === f._id ? { ...fol, ...f } : fol) : [...arr, f].sort((a, b) => (a.order || 0) - (b.order || 0));
    nextF[f._id] = state.foldersByCollection[f._id] ?? [];
    return {
      foldersByCollection: nextF,
      requestsByFolder: { ...state.requestsByFolder, [f._id]: state.requestsByFolder[f._id] ?? [] },
    };
  }),
  applyFolderDeleted: (id) => set((state) => {
    // The folder's collection, when it is loaded here.
    const home = Object.values(state.foldersByCollection).flatMap((b) => (Array.isArray(b) ? b : [])).find((f) => f._id === id)?.collectionId;
    void syncTabsAfterTreeDelete(id, home);
    const nextF = { ...state.foldersByCollection };
    for (const key of Object.keys(nextF)) {
      if (Array.isArray(nextF[key])) {
        nextF[key] = nextF[key].filter(f => f._id !== id);
      }
    }
    const nextR = { ...state.requestsByFolder };
    // EXPLORE-R2-COUNT: the sub-folders go too, or their requests stay counted (home summary).
    for (const k of subtreeIds(id, state.foldersByCollection)) { delete nextR[k]; delete nextF[k]; }
    return { foldersByCollection: nextF, requestsByFolder: nextR };
  }),
  applyRequestUpserted: (r) => {
    if (r.name) void syncOpenTabsRequest(r._id, { name: r.name, collectionId: r.collectionId, folderId: r.folderId });
    set((state) => {
    const parentId = r.folderId || r.collectionId;
    // Same as folders: a moved request must leave its old bucket.
    const nextR = { ...state.requestsByFolder };
    let moved = false;
    for (const key of Object.keys(nextR)) {
      const bucket = nextR[key];
      if (key !== parentId && Array.isArray(bucket) && bucket.some(x => x._id === r._id)) {
        nextR[key] = bucket.filter(x => x._id !== r._id);
        moved = true;
      }
    }
    const arr = nextR[parentId];
    if (!Array.isArray(arr)) return moved ? { requestsByFolder: nextR } : {};
    const existing = arr.find(req => req._id === r._id);
    nextR[parentId] = existing ? arr.map(req => req._id === r._id ? { ...req, ...r } : req) : [...arr, r].sort((a, b) => (a.order || 0) - (b.order || 0));
    return { requestsByFolder: nextR };
    });
  },
  applyRequestDeleted: (id) => {
    void syncOpenTabsRequest(id, 'deleted-remotely', true);
    set((state) => {
    const nextR = { ...state.requestsByFolder };
    for (const key of Object.keys(nextR)) {
      if (Array.isArray(nextR[key])) {
        nextR[key] = nextR[key].filter(r => r._id !== id);
      }
    }
    return { requestsByFolder: nextR };
    });
  },
  applyWorkspaceReordered: (payload) => set((state) => {
    if (!payload) return {};
    let newState = { ...state, foldersByCollection: { ...state.foldersByCollection }, requestsByFolder: { ...state.requestsByFolder } };
    if (payload.collections) {
      const updates = new Map(payload.collections.map(c => [c._id, c]));
      newState.collections = newState.collections.map(c => updates.has(c._id) ? { ...c, ...updates.get(c._id)! } : c).sort((a, b) => (a.order || 0) - (b.order || 0));
    }
    if (payload.folders) {
      const updates = new Map(payload.folders.map(f => [f._id, f]));
      for (const key of Object.keys(newState.foldersByCollection)) {
        if (Array.isArray(newState.foldersByCollection[key])) {
           newState.foldersByCollection[key] = newState.foldersByCollection[key].map((f: any) => updates.has(f._id) ? { ...f, ...updates.get(f._id)! } : f).sort((a: any, b: any) => (a.order || 0) - (b.order || 0));
        }
      }
    }
    if (payload.requests) {
      const updates = new Map(payload.requests.map(r => [r._id, r]));
      for (const key of Object.keys(newState.requestsByFolder)) {
        if (Array.isArray(newState.requestsByFolder[key])) {
           newState.requestsByFolder[key] = newState.requestsByFolder[key].map((r: any) => updates.has(r._id) ? { ...r, ...updates.get(r._id)! } : r).sort((a: any, b: any) => (a.order || 0) - (b.order || 0));
        }
      }
    }
    return newState;
  }),

  toggleCollectionOpen: (id: string) => set((state) => {
    const next = new Set(state.openCollectionIds);
    if (next.has(id)) {
      next.delete(id);
    } else {
      next.add(id);
    }
    return { openCollectionIds: next };
  }),

  openCollection: (id: string) => set((state) => {
    if (state.openCollectionIds.has(id)) return {};
    return { openCollectionIds: new Set(state.openCollectionIds).add(id) };
  }),

  setOpen: (id, open) => {
    if (open) get().openCollection(id);
    else if (get().openCollectionIds.has(id)) get().toggleCollectionOpen(id);
  },

  loadWorkspace: async (workspaceId: string) => {
    const seq = ++workspaceLoadSeq;
    // Names of the collections shown before this load (and in the cache), for "You no longer have access to …".
    const names = new Map(get().collections.map((c) => [c._id, c.name] as const));
    if (workspaceId !== loadedWorkspaceId) set({ copiedRequest: null });
    // Start the network read before touching IndexedDB: a cold browser context
    // can leave the Dexie read pending, and awaiting it first would mean the
    // server tree never reaches the store.
    const fetchPromise = api.get(`/workspaces/${workspaceId}/tree`, { params: { full: 1 } });
    loadingWorkspaceId = workspaceId;
    const settled = () => { if (seq === workspaceLoadSeq) loadingWorkspaceId = null; };
    fetchPromise.then(settled, settled);
    let serverApplied = false;
    try {
      const { db } = await import('../db');

      const cachePromise = (async () => {
        const localCols = await db.collections.where('workspaceId').equals(workspaceId).toArray();
        const ids = localCols.map(c => c._id);
        const [localFolders, localReqs] = ids.length
          ? await Promise.all([
              db.folders.where('collectionId').anyOf(ids).toArray(),
              db.requests.where('collectionId').anyOf(ids).toArray(),
            ])
          : [[], []];
        for (const c of localCols) if (!names.has(c._id)) names.set(c._id, c.name);
        return { localCols, ids, localFolders, localReqs };
      })();

      // Paint the cached tree while the network call is in flight, but only
      // if the server has not answered first. A switch must not keep the
      // previous workspace's tree; a reload of the same workspace already
      // holds data at least as fresh as the cache. An empty cache leaves the
      // buckets absent so the lazy loaders can still fetch.
      const switching = loadedWorkspaceId !== workspaceId;
      loadedWorkspaceId = workspaceId;
      if (switching) set({ collections: [], foldersByCollection: {}, requestsByFolder: {}, openCollectionIds: readOpen(workspaceId) });
      void cachePromise.then(({ localCols, localFolders, localReqs }) => {
        if (serverApplied || seq !== workspaceLoadSeq) return;
        if (switching) {
          const cached = localFolders.length || localReqs.length
            ? buildTree(localCols, localFolders, localReqs)
            : { foldersByCollection: {}, requestsByFolder: {} };
          set({ collections: localCols, ...cached });
        } else if (!get().collections.length) {
          set({ collections: localCols });
        }
      }).catch(console.error);

      const res = await fetchPromise;
      if (seq !== workspaceLoadSeq) return;
      serverApplied = true;
      const etag: string = res.headers?.etag ?? '';
      const now = get();
      if (etag && applied?.etag === etag && now.collections === applied.state.collections
        && now.foldersByCollection === applied.state.foldersByCollection && now.requestsByFolder === applied.state.requestsByFolder) return;
      const collections: Collection[] = Array.isArray(res.data?.collections) ? res.data.collections : [];
      const folders: Folder[] = Array.isArray(res.data?.folders) ? res.data.folders : [];
      const requests: ApiRequest[] = Array.isArray(res.data?.requests) ? res.data.requests : [];
      const tree = { collections, ...buildTree(collections, folders, requests) };
      void dropTabsWithoutAccess(collections, names).catch(() => {});
      applied = { etag, state: tree };
      set(tree);
      // Saved open ids that no longer exist are dropped (R3-5).
      const known = new Set([...collections.map(c => c._id), ...folders.map(f => f._id)]);
      const open = get().openCollectionIds;
      if ([...open].some(id => !known.has(id))) set({ openCollectionIds: new Set([...open].filter(id => known.has(id))) });
      await syncOpenTabsLocation();

      // Detached: a stuck IndexedDB must not keep the server tree from reaching the UI. Started when the browser is
      // idle so the ~100 ms write of a big tree does not land on the first render.
      runWhenIdle(() => void (async () => {
      const localIds = (await cachePromise).ids;
      // Replace rather than merge, so items deleted elsewhere don't linger in
      // the cache and reappear on the next cold start.
      const ids = collections.map(c => c._id);
      await db.transaction('rw', db.collections, db.folders, db.requests, async () => {
        await db.collections.where('workspaceId').equals(workspaceId).delete();
        if (localIds.length) {
          await db.folders.where('collectionId').anyOf(localIds).delete();
          await db.requests.where('collectionId').anyOf(localIds).delete();
        }
        if (ids.length) {
          await db.folders.where('collectionId').anyOf(ids).delete();
          await db.requests.where('collectionId').anyOf(ids).delete();
        }
        await db.collections.bulkPut(collections.map((c: any) => ({ ...c, workspaceId })));
        await db.folders.bulkPut(folders);
        await db.requests.bulkPut(requests);
      });
      })().catch(console.error));
    } catch (e: any) {
      if (seq !== workspaceLoadSeq) return;
      console.error(e);
      // EXPLORE-R3-EMPTY-503: a failed load must not look like an empty workspace ("No collections yet").
      // The database is down (503), or the server is unreachable with nothing on screen: the app shows the
      // same connection error screen as at startup.
      const status: number | undefined = e?.response?.status;
      const aborted = e?.code === 'ERR_CANCELED' || e?.code === 'ECONNABORTED';
      // This computer is offline: the status bar says so, and the server is not to blame. Load again once it is back.
      if (!status && !aborted && navigator.onLine === false) {
        window.addEventListener('online', () => { if (seq === workspaceLoadSeq) void get().loadWorkspace(workspaceId); }, { once: true });
        return;
      }
      if (!serverApplied && e?.isAxiosError && !aborted && e.response?.data?.code !== 'SECRET_MISSING'
        && (status === 503 || ((!status || status >= 500) && !get().collections.length))) {
        window.dispatchEvent(new CustomEvent('server-unavailable', { detail: {
          dbType: e.response?.data?.dbType,
          dbError: e.response?.data?.dbError || (status ? undefined : 'The server could not be reached. Check that it is running.'),
        } }));
      }
    }
  },

  loadCollectionChildren: async (collectionId: string) => {
    const state = get();
    if (state.foldersByCollection[collectionId] || state.requestsByFolder[collectionId]) return;
    
    set((s) => ({
      foldersByCollection: { ...s.foldersByCollection, [collectionId]: 'loading' },
      requestsByFolder: { ...s.requestsByFolder, [collectionId]: 'loading' }
    }));

    try {
      const { db } = await import('../db');
      const localFolders = await db.folders.where('collectionId').equals(collectionId).toArray();
      const rootFolders = localFolders.filter(f => !f.parentFolderId);
      const localReqs = await db.requests.where('collectionId').equals(collectionId).filter(r => !r.folderId).toArray();
      
      if (rootFolders.length > 0 || localReqs.length > 0) {
        set((s) => ({
          foldersByCollection: { ...s.foldersByCollection, [collectionId]: rootFolders },
          requestsByFolder: { ...s.requestsByFolder, [collectionId]: localReqs }
        }));
      }

      const [fRes, rRes] = await Promise.all([
        api.get(`/collections/${collectionId}/folders`),
        api.get(`/collections/${collectionId}/requests?folderId=null`)
      ]);
      
      const newFolders = fRes.data;
      const rootFoldersNet = newFolders.filter((f: any) => !f.parentFolderId);
      
      set((s) => {
        // Also populate subfolders if they came down in the response
        const nextF = { ...s.foldersByCollection, [collectionId]: rootFoldersNet };
        const grouped = new Map<string, any[]>();
        for (const f of newFolders) {
          if (f.parentFolderId) {
             if (!grouped.has(f.parentFolderId)) grouped.set(f.parentFolderId, []);
             grouped.get(f.parentFolderId)!.push(f);
          }
        }
        for (const [pId, arr] of grouped.entries()) {
           nextF[pId] = arr;
        }
        return {
          foldersByCollection: nextF,
          requestsByFolder: { ...s.requestsByFolder, [collectionId]: rRes.data }
        };
      });

      await db.folders.bulkPut(fRes.data);
      await db.requests.bulkPut(rRes.data);
    } catch (e) {
      console.error(e);
      // Never leave the 'loading' placeholder behind, or the node spins forever.
      set((s) => {
        const nextF = { ...s.foldersByCollection };
        const nextR = { ...s.requestsByFolder };
        if (nextF[collectionId] === 'loading') delete nextF[collectionId];
        if (nextR[collectionId] === 'loading') delete nextR[collectionId];
        return { foldersByCollection: nextF, requestsByFolder: nextR };
      });
      useToastStore.getState().addToast('error', 'Failed to load collection contents');
    }
  },

  // loadCollectionChildren no-ops once a collection's children are cached, so
  // an already-open collection never sees a background change (e.g. a fork
  // auto-sync updating a folder the user isn't actively looking at) — evict
  // the cache first so the subsequent load actually hits the network.
  refreshCollectionChildren: async (collectionId: string) => {
    set((s) => {
      const foldersByCollection = { ...s.foldersByCollection };
      const requestsByFolder = { ...s.requestsByFolder };
      delete foldersByCollection[collectionId];
      delete requestsByFolder[collectionId];
      return { foldersByCollection, requestsByFolder };
    });
    await get().loadCollectionChildren(collectionId);
  },

  loadFolderChildren: async (collectionId: string, folderId: string) => {
    const state = get();
    if (state.requestsByFolder[folderId]) return;

    set((s) => ({
      requestsByFolder: { ...s.requestsByFolder, [folderId]: 'loading' }
    }));

    try {
      const { db } = await import('../db');
      const localReqs = await db.requests.where('folderId').equals(folderId).toArray();
      if (localReqs.length > 0) {
        set((s) => ({
          requestsByFolder: { ...s.requestsByFolder, [folderId]: localReqs }
        }));
      }

      const rRes = await api.get(`/collections/${collectionId}/requests?folderId=${folderId}`);
      set((s) => ({
        requestsByFolder: { ...s.requestsByFolder, [folderId]: rRes.data }
      }));
      await db.requests.bulkPut(rRes.data);
    } catch (e) {
      console.error(e);
      set((s) => {
        const nextR = { ...s.requestsByFolder };
        if (nextR[folderId] === 'loading') delete nextR[folderId];
        return { requestsByFolder: nextR };
      });
      useToastStore.getState().addToast('error', 'Failed to load folder contents');
    }
  },

  // ── Collection ──────────────────────────────────────────────────────────────

  createCollection: async (workspaceId, name) => {
    const res = await api.post(`/workspaces/${workspaceId}/collections`, { name });
    const { db } = await import('../db');
    await db.collections.put({ ...res.data, workspaceId });
    set((state) => ({ collections: appendUnique(state.collections, res.data), foldersByCollection: { ...state.foldersByCollection, [res.data._id]: [] }, requestsByFolder: { ...state.requestsByFolder, [res.data._id]: [] } }));
    get().openCollection(res.data._id);
    get().choosePlace(workspaceId, res.data._id);
    return res.data;
  },

  renameCollection: async (id, name) => {
    set((state) => ({
      collections: state.collections.map(c => c._id === id ? { ...c, name } : c)
    }));
    import('../db').then(({ db }) => db.collections.update(id, { name }));
    api.put(`/collections/${id}`, { name }).catch(resyncAfterFailure('Rename'));
  },

  deleteCollection: async (id) => {
    ownTreeDeletes.add(id);
    dropCopyInside(id);
    // The deleter's own clean tabs of requests inside it close, as they do for every other member; unsaved ones stay (R6-OWN-DELETE-UNSAVED).
    for (const rid of requestIdsUnder(id, get())) void syncOpenTabsRequest(rid, 'deleted-remotely');
    set((state) => {
      const nextF = { ...state.foldersByCollection };
      delete nextF[id];
      const nextR = { ...state.requestsByFolder };
      delete nextR[id];
      return {
        collections: state.collections.filter(c => c._id !== id),
        foldersByCollection: nextF,
        requestsByFolder: nextR,
      };
    });
    import('../db').then(async ({ db }) => {
      await db.collections.delete(id);
      await db.folders.where('collectionId').equals(id).delete();
      await db.requests.where('collectionId').equals(id).delete();
    });
    api.delete(`/collections/${id}`).catch(resyncAfterFailure('Delete'));
  },

  duplicateCollection: async (id, workspaceId) => {
    const source: any = get().collections.find(c => c._id === id);
    if (!source) return;
    await get().loadCollectionChildren(id);

    // Names already used in the target workspace (only known for the one on screen).
    const taken = workspaceId === loadedWorkspaceId ? get().collections.map(c => c.name) : [];
    const newColRes = await api.post(`/workspaces/${workspaceId}/collections`, definedOnly({
      name: uniqueName(`Copy of ${source.name}`, taken),
      description: source.description,
      variables: source.variables,
      preRequestScript: source.preRequestScript,
      testScript: source.testScript,
      // R4-DUP-ACCESS: a copy in the same workspace keeps "Who can open it" and the people list.
      copyAccessFrom: workspaceId === loadedWorkspaceId ? id : undefined,
    }));
    let newCol: Collection = newColRes.data;
    // The create endpoint doesn't accept auth, so it goes in a follow-up update.
    if (source.auth) newCol = (await api.put(`/collections/${newCol._id}`, { auth: source.auth })).data;

    // A copy into another workspace must not show up in the one on screen.
    const intoCurrent = workspaceId === loadedWorkspaceId;
    if (intoCurrent) {
      set((state) => ({
        collections: appendUnique(state.collections, newCol),
        foldersByCollection: { ...state.foldersByCollection, [newCol._id]: state.foldersByCollection[newCol._id] ?? [] },
        requestsByFolder: { ...state.requestsByFolder, [newCol._id]: state.requestsByFolder[newCol._id] ?? [] },
      }));
    }

    const { foldersByCollection, requestsByFolder } = get();
    const rootRequests = Array.isArray(requestsByFolder[id]) ? requestsByFolder[id] as ApiRequest[] : [];
    const rootFolders = Array.isArray(foldersByCollection[id]) ? foldersByCollection[id] as Folder[] : [];
    try {
      const copies = new Map<string, ApiRequest>();
      for (const req of rootRequests) await copyRequestInto(req, newCol._id, null, req.name, copies);
      for (const folder of rootFolders) await copyFolderTree(folder._id, newCol._id, null, folder.name, copies);
      await linkCopiedWaits(copies);
    } catch (err) {
      // All-or-nothing: a failure part-way must not leave a half-filled copy.
      await api.delete(`/collections/${newCol._id}`).catch(() => {});
      if (intoCurrent) get().applyCollectionDeleted(newCol._id);
      throw err;
    }
  },

  // ── Folder ──────────────────────────────────────────────────────────────────

  createFolder: async (collectionId, name, parentFolderId) => {
    const res = await api.post(`/collections/${collectionId}/folders`, { name, parentFolderId });
    const { db } = await import('../db');
    await db.folders.put(res.data);
    set((state) => {
      const parentId = res.data.parentFolderId || res.data.collectionId;
      // A new folder starts with empty buckets - an absent bucket means "not
      // fetched" and would make the first drop/expand hit the network.
      return {
        foldersByCollection: {
          ...state.foldersByCollection,
          [parentId]: appendIfLoaded(state.foldersByCollection[parentId], res.data) as Folder[],
          [res.data._id]: state.foldersByCollection[res.data._id] ?? [],
        },
        requestsByFolder: { ...state.requestsByFolder, [res.data._id]: state.requestsByFolder[res.data._id] ?? [] },
      };
    });
    get().openCollection(collectionId);
    return res.data;
  },

  renameFolder: async (id, name) => {
    set((state) => ({
      foldersByCollection: Object.fromEntries(
        Object.entries(state.foldersByCollection).map(([k, v]) => [k, Array.isArray(v) ? v.map((f: any) => f._id === id ? { ...f, name } : f) : v])
      )
    }));
    import('../db').then(({ db }) => db.folders.update(id, { name }));
    api.put(`/folders/${id}`, { name }).catch(resyncAfterFailure('Rename'));
  },

  deleteFolder: async (id) => {
    ownTreeDeletes.add(id);
    dropCopyInside(id);
    // The deleter's own clean tabs of requests inside it close, as they do for every other member; unsaved ones stay (R6-OWN-DELETE-UNSAVED).
    for (const rid of requestIdsUnder(id, get())) void syncOpenTabsRequest(rid, 'deleted-remotely');
    set((state) => {
      const nextF = { ...state.foldersByCollection };
      for (const key of Object.keys(nextF)) {
        if (Array.isArray(nextF[key])) {
          nextF[key] = (nextF[key] as Folder[]).filter(f => f._id !== id && f.parentFolderId !== id);
        }
      }
      const nextR = { ...state.requestsByFolder };
      delete nextR[id];
      return { foldersByCollection: nextF, requestsByFolder: nextR };
    });
    import('../db').then(async ({ db }) => {
      await db.folders.delete(id);
      await db.folders.where('parentFolderId').equals(id).delete();
      await db.requests.where('folderId').equals(id).delete();
    });
    api.delete(`/folders/${id}`).catch(resyncAfterFailure('Delete'));
  },

  duplicateFolder: async (id, collectionId, parentFolderId = null) => {
    const source = findFolder(id);
    if (!source) return;
    const siblings = get().foldersByCollection[parentFolderId || collectionId];
    const taken = Array.isArray(siblings) ? (siblings as Folder[]).map(f => f.name) : [];
    const copies = new Map<string, ApiRequest>();
    await copyFolderTree(id, collectionId, parentFolderId, uniqueName(`Copy of ${source.name}`, taken), copies);
    await linkCopiedWaits(copies);
  },

  // ── Request ─────────────────────────────────────────────────────────────────

  createRequest: async (collectionId, name, folderId) => {
    const res = await api.post(`/collections/${collectionId}/requests`, {
      name, folderId: folderId || null, method: 'GET', url: ''
    });
    const { db } = await import('../db');
    await db.requests.put(res.data);
    set((state) => {
      const parentId = res.data.folderId || res.data.collectionId;
      return { requestsByFolder: { ...state.requestsByFolder, [parentId]: appendIfLoaded(state.requestsByFolder[parentId], res.data) as ApiRequest[] } };
    });
    get().openCollection(collectionId);
    // Open the new request in a tab so the editor does not keep showing the previous draft.
    const { useRequestStore, focusUrlField } = await import('./requestStore');
    useRequestStore.getState().setActiveRequest({
      ...res.data,
      tabType: 'request',
      params: res.data.params || [],
      headers: res.data.headers || [],
      auth: res.data.auth || { type: 'none' },
      body: res.data.body || { mode: 'none' },
    }, { createdNote: `Request created in ${get().collections.find(c => c._id === collectionId)?.name ?? 'the collection'} - not opened (tab limit)`, onOpen: focusUrlField });
    return res.data;
  },

  renameRequest: async (id, name) => {
    if (get().copiedRequest?.id === id) set({ copiedRequest: { id, name } }); // the Paste label follows (R2-3)
    set((state) => ({
      requestsByFolder: Object.fromEntries(
        Object.entries(state.requestsByFolder).map(([k, v]) => [k, Array.isArray(v) ? v.map((req: any) => req._id === id ? { ...req, name } : req) : v])
      )
    }));
    import('../db').then(({ db }) => db.requests.update(id, { name }));
    void syncOpenTabsRequest(id, { name });
    const { useRequestStore } = await import('./requestStore');
    const wasConflicted = !!useRequestStore.getState().tabs.find(t => t.tabId === id)?.isConflicted;
    api.put(`/requests/${id}`, { name }).then((res) => {
      // The socket echo of our own rename is newer than the tab's updatedAt and, with unsaved edits,
      // flagged the tab as conflicted (red dot). Adopt the server timestamp unless it already was.
      if (wasConflicted || !res.data?.updatedAt) return;
      const adopt = <T extends { _id?: string; tabType?: string }>(t: T): T =>
        t._id === id && t.tabType !== 'environment' ? { ...t, updatedAt: res.data.updatedAt, version: res.data.version, updatedBy: res.data.updatedBy ?? null, updatedBySession: res.data.updatedBySession ?? null, isConflicted: false } : t;
      useRequestStore.setState((s) => ({
        tabs: s.tabs.map(adopt),
        activeRequest: s.activeRequest ? adopt(s.activeRequest) : s.activeRequest,
      }));
    }).catch(resyncAfterFailure('Rename'));
  },

  deleteRequest: async (id) => {
    dropCopyInside(id);
    set((state) => {
      const nextR = { ...state.requestsByFolder };
      for (const key of Object.keys(nextR)) {
        if (Array.isArray(nextR[key])) {
          nextR[key] = (nextR[key] as ApiRequest[]).filter(r => r._id !== id);
        }
      }
      return { requestsByFolder: nextR };
    });
    import('../db').then(({ db }) => db.requests.delete(id));
    void syncOpenTabsRequest(id, 'deleted');
    api.delete(`/requests/${id}`).catch(resyncAfterFailure('Delete'));
  },

  duplicateRequest: async (id) => {
    const { requestsByFolder } = get();
    let source: ApiRequest | undefined;
    for (const arr of Object.values(requestsByFolder)) {
      if (Array.isArray(arr)) { source = (arr as ApiRequest[]).find(r => r._id === id); if (source) break; }
    }
    if (!source) return;
    const siblings = requestsByFolder[source.folderId || source.collectionId];
    const taken = Array.isArray(siblings) ? (siblings as ApiRequest[]).map(r => r.name) : [];
    await copyRequestInto(source, source.collectionId, source.folderId ?? null, uniqueName(`${source.name} (Copy)`, taken));
  },

  copyRequest: (id) => {
    const source = findRequest(id);
    if (!source) return;
    set({ copiedRequest: { id, name: source.name } });
    useToastStore.getState().addToast('info', `Copied “${source.name}”. Open a folder's or collection's menu and choose Paste.`, undefined, undefined, 'tree');
  },

  pasteRequest: async (collectionId, folderId) => {
    const copied = get().copiedRequest;
    const source = copied && findRequest(copied.id);
    if (!source) {
      if (copied) { set({ copiedRequest: null }); useToastStore.getState().addToast('error', 'The copied request no longer exists.'); }
      return;
    }
    // A closed place may not be loaded yet; its names decide the new name.
    if (folderId) await get().loadFolderChildren(collectionId, folderId);
    else await get().loadCollectionChildren(collectionId);
    const siblings = get().requestsByFolder[folderId || collectionId];
    const taken = Array.isArray(siblings) ? (siblings as ApiRequest[]).map(r => r.name) : [];
    const name = taken.includes(source.name) ? uniqueName(`${source.name} (Copy)`, taken) : source.name;
    let created: ApiRequest;
    try {
      created = await copyRequestInto(source, collectionId, folderId, name);
    } catch (err: any) {
      useToastStore.getState().addToast('error', err?.response?.data?.message || 'Action failed');
      return;
    }
    useToastStore.getState().addToast('success', `Pasted “${name}” into ${placePath(collectionId, folderId)}.`, undefined, undefined, 'tree');
    return created;
  },

  moveRequest: async (id, newCollectionId, newFolderId) => {
    const { db } = await import('../db');
    const before = get().requestsByFolder;
    const was = Object.values(before).flatMap((l) => (Array.isArray(l) ? l : [])).find((r) => r._id === id);
    await db.requests.update(id, { collectionId: newCollectionId, folderId: newFolderId });
    set((state) => {
      const nextR = { ...state.requestsByFolder };
      let req: ApiRequest | undefined;
      for (const key of Object.keys(nextR)) {
        if (Array.isArray(nextR[key])) {
          const idx = (nextR[key] as ApiRequest[]).findIndex(r => r._id === id);
          if (idx !== -1) {
            req = (nextR[key] as ApiRequest[])[idx];
            nextR[key] = (nextR[key] as ApiRequest[]).filter(r => r._id !== id);
            break;
          }
        }
      }
      if (req) {
        req = { ...req, collectionId: newCollectionId, folderId: newFolderId };
        const pId = newFolderId || newCollectionId;
        if (Array.isArray(nextR[pId])) nextR[pId] = [...(nextR[pId] as ApiRequest[]), req];
        else nextR[pId] = [req];
      }
      return { requestsByFolder: nextR };
    });
    const after = get().requestsByFolder;
    await syncOpenTabsLocation();
    await orUndo(api.put(`/requests/${id}`, { collectionId: newCollectionId, folderId: newFolderId }), async () => {
      set((s) => ({ requestsByFolder: putBack(s.requestsByFolder, before, after) }));
      if (was) await db.requests.update(id, { collectionId: was.collectionId, folderId: was.folderId });
      await syncOpenTabsLocation();
    });
  },

  moveFolder: async (id, newCollectionId, newParentFolderId) => {
    const { db } = await import('../db');
    const before = { folders: get().foldersByCollection, requests: get().requestsByFolder };
    const was = Object.values(before.folders).flatMap((l) => (Array.isArray(l) ? l : [])).find((f) => f._id === id);
    await db.folders.update(id, { collectionId: newCollectionId, parentFolderId: newParentFolderId });
    set((state) => {
      const nextF = { ...state.foldersByCollection };
      let fol: Folder | undefined;
      for (const key of Object.keys(nextF)) {
        if (Array.isArray(nextF[key])) {
          const idx = (nextF[key] as Folder[]).findIndex(f => f._id === id);
          if (idx !== -1) {
            fol = (nextF[key] as Folder[])[idx];
            nextF[key] = (nextF[key] as Folder[]).filter(f => f._id !== id);
            break;
          }
        }
      }
      if (fol) {
        fol = { ...fol, collectionId: newCollectionId, parentFolderId: newParentFolderId };
        const pId = newParentFolderId || newCollectionId;
        if (Array.isArray(nextF[pId])) nextF[pId] = [...(nextF[pId] as Folder[]), fol];
        else nextF[pId] = [fol];
      }
      if (fol) {
        const subtree = new Set<string>([id]);
        const queue = [id];
        while (queue.length) {
          const cur = queue.shift()!;
          for (const arr of Object.values(nextF)) {
            if (!Array.isArray(arr)) continue;
            for (const f of arr as Folder[]) if (f.parentFolderId === cur && !subtree.has(f._id)) { subtree.add(f._id); queue.push(f._id); }
          }
        }
        for (const key of Object.keys(nextF)) {
          if (Array.isArray(nextF[key])) nextF[key] = (nextF[key] as Folder[]).map(f => subtree.has(f._id) ? { ...f, collectionId: newCollectionId } : f);
        }
        const nextR = { ...state.requestsByFolder };
        for (const key of Object.keys(nextR)) {
          if (subtree.has(key) && Array.isArray(nextR[key])) nextR[key] = (nextR[key] as ApiRequest[]).map(r => ({ ...r, collectionId: newCollectionId }));
        }
        return { foldersByCollection: nextF, requestsByFolder: nextR };
      }
      return { foldersByCollection: nextF };
    });
    const after = { folders: get().foldersByCollection, requests: get().requestsByFolder };
    await syncOpenTabsLocation();
    await orUndo(api.put(`/folders/${id}`, { collectionId: newCollectionId, parentFolderId: newParentFolderId }), async () => {
      set((s) => ({ foldersByCollection: putBack(s.foldersByCollection, before.folders, after.folders), requestsByFolder: putBack(s.requestsByFolder, before.requests, after.requests) }));
      if (was) await db.folders.update(id, { collectionId: was.collectionId, parentFolderId: was.parentFolderId });
      await syncOpenTabsLocation();
    });
  },

  reorderItems: async (type, items) => {
    const { db } = await import('../db');
    const before = { collections: get().collections, folders: get().foldersByCollection, requests: get().requestsByFolder };
    
    // Update local store
    if (type === 'collection') {
      set(state => ({
        collections: state.collections.map(c => {
          const item = items.find(i => i.id === c._id);
          return item ? { ...c, order: item.order } : c;
        }).sort((a, b) => (a.order || 0) - (b.order || 0))
      }));
      for (const item of items) await db.collections.update(item.id, { order: item.order });
    } else if (type === 'folder') {
      set(state => {
        const nextF = { ...state.foldersByCollection };
        for (const key of Object.keys(nextF)) {
          if (Array.isArray(nextF[key])) {
            nextF[key] = (nextF[key] as Folder[]).map((f: Folder) => {
              const item = items.find(i => i.id === f._id);
              return item ? { ...f, order: item.order } : f;
            }).sort((a, b) => (a.order || 0) - (b.order || 0));
          }
        }
        return { foldersByCollection: nextF };
      });
      for (const item of items) await db.folders.update(item.id, { order: item.order });
    } else if (type === 'request') {
      set(state => {
        const nextR = { ...state.requestsByFolder };
        for (const key of Object.keys(nextR)) {
          if (Array.isArray(nextR[key])) {
            nextR[key] = (nextR[key] as ApiRequest[]).map((r: ApiRequest) => {
              const item = items.find(i => i.id === r._id);
              return item ? { ...r, order: item.order } : r;
            }).sort((a, b) => (a.order || 0) - (b.order || 0));
          }
        }
        return { requestsByFolder: nextR };
      });
      for (const item of items) await db.requests.update(item.id, { order: item.order });
    }

    const after = { folders: get().foldersByCollection, requests: get().requestsByFolder };
    // Sync with backend
    await orUndo(api.put('/collections/reorder', { type, items }), async () => {
      if (type === 'collection') set({ collections: before.collections });
      else if (type === 'folder') set((s) => ({ foldersByCollection: putBack(s.foldersByCollection, before.folders, after.folders) }));
      else set((s) => ({ requestsByFolder: putBack(s.requestsByFolder, before.requests, after.requests) }));
      const rows: { _id: string; order?: number }[] = type === 'collection' ? before.collections
        : Object.values(type === 'folder' ? before.folders : before.requests).flatMap((l) => (Array.isArray(l) ? l : []));
      const table = type === 'collection' ? db.collections : type === 'folder' ? db.folders : db.requests;
      for (const item of items) await table.update(item.id, { order: rows.find((r) => r._id === item.id)?.order });
    });
  },
}));


/** Puts back the lists a move rewrote (and only those), so a move the server refused is not shown as done. */
function putBack<T>(now: Record<string, T>, before: Record<string, T>, after: Record<string, T>): Record<string, T> {
  const next = { ...now };
  for (const key of Object.keys(after)) {
    if (after[key] === before[key]) continue;
    if (key in before) next[key] = before[key];
    else delete next[key];
  }
  return next;
}

/** Runs `undo` when the server call fails, then hands the error on to the caller's toast. */
async function orUndo(call: Promise<unknown>, undo: () => Promise<void>) {
  try { await call; } catch (err) { await undo().catch(() => {}); throw err; }
}

function flattenLoaded<T extends { _id: string }>(byKey: Record<string, T[] | 'loading'>): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const list of Object.values(byKey)) {
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      if (!seen.has(item._id)) { seen.add(item._id); out.push(item); }
    }
  }
  return out;
}

/**
 * Flat folder/request lists for features that scan the whole tree (search,
 * docs, move picker). The tree is lazy-loaded (PERF-2), so this only covers
 * collections/folders the user has already expanded — nodes that haven't been
 * loaded yet are not included.
 */
export function useLoadedTree(): { folders: Folder[]; requests: ApiRequest[] } {
  const foldersByCollection = useCollectionStore(s => s.foldersByCollection);
  const requestsByFolder = useCollectionStore(s => s.requestsByFolder);
  return useMemo(() => ({
    folders: flattenLoaded(foldersByCollection),
    requests: flattenLoaded(requestsByFolder),
  }), [foldersByCollection, requestsByFolder]);
}

useCollectionStore.subscribe((state, prev) => {
  if (state.openCollectionIds === prev.openCollectionIds || treeOpenSaving.paused || !loadedWorkspaceId) return;
  const key = openKey(loadedWorkspaceId);
  try { if (key) localStorage.setItem(key, JSON.stringify([...state.openCollectionIds].slice(-OPEN_MAX))); } catch { /* private mode */ }
});
