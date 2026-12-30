import { describe, it, expect, vi, beforeEach } from 'vitest';

const { apiGet, apiPost, apiPut, apiDelete, toArray, bulkPut } = vi.hoisted(() => ({
  apiPut: vi.fn(),
  apiGet: vi.fn(),
  apiDelete: vi.fn(() => Promise.resolve({})),
  apiPost: vi.fn(),
  toArray: vi.fn(),
  bulkPut: vi.fn(),
}));

const socketHandlers = vi.hoisted(() => ({} as Record<string, (p: any) => unknown>));
vi.mock('socket.io-client', () => ({ io: () => ({ on: (e: string, fn: (p: any) => unknown) => { socketHandlers[e] = fn; }, onAny: () => {}, emit: () => {}, connect: () => {}, disconnect: () => {} }) }));
vi.mock('../api/axios', () => ({ default: { get: apiGet, post: apiPost, put: apiPut, delete: apiDelete } }));

const table = (rows: () => unknown) => ({
  where: () => ({
    equals: (id: string) => ({ toArray: () => rows(), delete: async () => 0, _id: id }),
    anyOf: () => ({ toArray: async () => [], delete: async () => 0 }),
  }),
  bulkPut,
  delete: async () => 0,
  update: async () => 0,
});

vi.mock('../db', () => ({
  db: {
    collections: {
      where: () => ({
        equals: (workspaceId: string) => ({ toArray: () => toArray(workspaceId), delete: async () => 0 }),
      }),
      bulkPut,
      put: async () => {},
    },
    folders: table(() => []),
    requests: table(() => []),
    transaction: async (_m: string, ..._a: unknown[]) => { const fn = _a[_a.length - 1] as () => Promise<void>; await fn(); },
  },
}));

import { useCollectionStore } from './collectionStore';
import { useAuthStore } from './authStore';
import { useToastStore } from './toastStore';
import { useInviteStore, joinedHere } from './inviteStore';
import { createElement, act } from 'react';
import { createRoot } from 'react-dom/client';
import { SocketSync } from '../components/common/SocketSync';

const tree = (collections: unknown[]) => ({ data: { collections, folders: [], requests: [] } });

function flush() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

describe('loadWorkspace', () => {
  beforeEach(() => {
    apiGet.mockReset();
    toArray.mockReset();
    bulkPut.mockReset();
    bulkPut.mockResolvedValue(undefined);
    toArray.mockResolvedValue([]);
    useCollectionStore.setState({
      collections: [],
      foldersByCollection: {},
      requestsByFolder: {},
      openCollectionIds: new Set(),
    });
  });

  it('applies server tree when the IndexedDB read never resolves', async () => {
    toArray.mockReturnValue(new Promise(() => {}));
    apiGet.mockResolvedValue(tree([{ _id: 'c1', name: 'Test Collection', order: 0 }]));

    await useCollectionStore.getState().loadWorkspace('ws-1');

    expect(apiGet).toHaveBeenCalledWith('/workspaces/ws-1/tree', { params: { full: 1 } });
    expect(useCollectionStore.getState().collections).toEqual([
      { _id: 'c1', name: 'Test Collection', order: 0 },
    ]);
  });

  it('does not let an older loadWorkspace overwrite a newer workspace', async () => {
    let resolveOldHttp: (value: unknown) => void = () => {};
    const oldHttp = new Promise((resolve) => { resolveOldHttp = resolve; });
    apiGet.mockImplementation((url: string) => {
      if (url === '/workspaces/ws-old/tree') return oldHttp;
      if (url === '/workspaces/ws-new/tree') return Promise.resolve(tree([{ _id: 'new-col', name: 'New', order: 0 }]));
      return Promise.reject(new Error(`unexpected ${url}`));
    });

    const oldLoad = useCollectionStore.getState().loadWorkspace('ws-old');
    await useCollectionStore.getState().loadWorkspace('ws-new');
    expect(useCollectionStore.getState().collections.map((c) => c._id)).toEqual(['new-col']);

    resolveOldHttp(tree([{ _id: 'old-server', name: 'Old', order: 0 }]));
    await oldLoad;
    await flush();

    expect(useCollectionStore.getState().collections.map((c) => c._id)).toEqual(['new-col']);
  });

  it('keeps open folders when reloading the same workspace', async () => {
    apiGet.mockResolvedValue({
      data: {
        collections: [{ _id: 'c1', name: 'Test Collection', order: 0 }],
        folders: [{ _id: 'f1', name: 'Folder', order: 0, collectionId: 'c1', parentFolderId: null }],
        requests: [],
      },
    });

    await useCollectionStore.getState().loadWorkspace('ws-same');
    useCollectionStore.setState({ openCollectionIds: new Set(['c1']) });
    await useCollectionStore.getState().loadWorkspace('ws-same');

    const state = useCollectionStore.getState();
    expect(state.collections.map((c) => c._id)).toEqual(['c1']);
    expect((state.foldersByCollection.c1 as any[]).map((f: any) => f._id)).toEqual(['f1']);
    expect([...state.openCollectionIds]).toEqual(['c1']);
  });
});

describe('loadWorkspace with an unchanged tree ETag', () => {
  const res = (etag: string) => ({ ...tree([{ _id: 'c1', name: 'One', order: 0 }]), headers: { etag } });

  it('keeps the store and skips the IndexedDB write, until the store or the ETag changes', async () => {
    apiGet.mockReset(); toArray.mockReset(); toArray.mockResolvedValue([{ _id: 'c1', name: 'One', order: 0 }]);
    bulkPut.mockReset();
    apiGet.mockResolvedValue(res('"a"'));
    await useCollectionStore.getState().loadWorkspace('ws-etag');
    await new Promise((r) => setTimeout(r, 20));
    const first = useCollectionStore.getState().requestsByFolder;
    bulkPut.mockClear();

    await useCollectionStore.getState().loadWorkspace('ws-etag');
    await new Promise((r) => setTimeout(r, 20));
    expect(useCollectionStore.getState().requestsByFolder).toBe(first);
    expect(bulkPut).not.toHaveBeenCalled();

    // An optimistic edit the server refused: the reload must still put the stored name back.
    useCollectionStore.setState({ collections: [{ _id: 'c1', name: 'Renamed', order: 0 } as any] });
    await useCollectionStore.getState().loadWorkspace('ws-etag');
    expect(useCollectionStore.getState().collections[0].name).toBe('One');
  });
});

describe('collectionStore.testCollectionVisible', () => {
const workspaceId = 'ws-test-collection';
const testCollection = { _id: 'col-1', name: 'Test Collection', order: 0 };

describe('loadWorkspace collection visibility', () => {
  beforeEach(() => {
    apiGet.mockReset();
    toArray.mockReset();
    bulkPut.mockReset();
    bulkPut.mockResolvedValue(undefined);
    toArray.mockResolvedValue([]);
    useCollectionStore.setState({
      collections: [],
      foldersByCollection: {},
      requestsByFolder: {},
      openCollectionIds: new Set(),
    });
  });

  it('shows Test Collection when IndexedDB returns an empty list for the workspace', async () => {
    apiGet.mockResolvedValue(tree([testCollection]));

    await useCollectionStore.getState().loadWorkspace(workspaceId);

    expect(apiGet).toHaveBeenCalledWith(`/workspaces/${workspaceId}/tree`, { params: { full: 1 } });
    expect(useCollectionStore.getState().collections).toEqual([testCollection]);
  });
});
});

describe('EXPLORE-R2-COUNT: a live delete takes the whole subtree out of the store', () => {
  const R = (id: string, folderId: string | null) => ({ _id: id, name: id, collectionId: 'c1', folderId } as any);
  const seed = () => useCollectionStore.setState({
    collections: [{ _id: 'c1', name: 'C' } as any],
    foldersByCollection: { c1: [{ _id: 'f1' } as any], f1: [{ _id: 'f2' } as any], f2: [] },
    requestsByFolder: { c1: [R('r0', null)], f1: [R('r1', 'f1')], f2: [R('r2', 'f2'), R('r3', 'f2')] },
  });
  const count = () => Object.values(useCollectionStore.getState().requestsByFolder).reduce((n, r) => n + (Array.isArray(r) ? r.length : 0), 0);

  it('a folder delete drops its sub-folders and their requests (the home counter read 3 with 1 left)', () => {
    seed();
    useCollectionStore.getState().applyFolderDeleted('f1');
    expect(count()).toBe(1);
    expect(Object.keys(useCollectionStore.getState().foldersByCollection).sort()).toEqual(['c1']);
  });

  it('a collection delete drops every folder of it', () => {
    seed();
    useCollectionStore.getState().applyCollectionDeleted('c1');
    expect(count()).toBe(0);
    expect(useCollectionStore.getState().foldersByCollection).toEqual({});
  });
});

describe('EXPLORE-R3-MOVE-TAB: a request moved by someone else moves its open tab too', () => {
  it('the tab and the active request take the new collection and folder (breadcrumb, Bulk edit label, next save)', async () => {
    const { useRequestStore } = await import('./requestStore');
    const tab = { tabId: 'r1', _id: 'r1', name: 'Req', collectionId: 'c1', folderId: 'f1', isDirty: true } as any;
    useRequestStore.setState({ tabs: [tab], activeTabId: 'r1', activeRequest: { ...tab } });
    useCollectionStore.getState().applyRequestUpserted({ _id: 'r1', name: 'Req', collectionId: 'c2', folderId: 'f2' } as any);
    await flush();
    const s = useRequestStore.getState();
    expect(s.tabs[0]).toMatchObject({ collectionId: 'c2', folderId: 'f2', isDirty: true });
    expect(s.activeRequest).toMatchObject({ collectionId: 'c2', folderId: 'f2' });
  });
});

describe('EXPLORE-R3-CLOSED-TOAST: a teammate deletes a folder with open tabs inside', () => {
  it('the clean tabs close with one info toast for the whole delete; the unsaved tab stays', async () => {
    const { useRequestStore } = await import('./requestStore');
    const { useToastStore } = await import('./toastStore');
    useToastStore.setState({ toasts: [] });
    const t = (id: string, isDirty = false) => ({ tabId: id, _id: id, name: `Req ${id}`, collectionId: 'c1', folderId: 'f1', isDirty } as any);
    useRequestStore.setState({ tabs: [t('a'), t('b'), t('d', true)], activeTabId: 'd', activeRequest: t('d', true) });
    apiGet.mockReset();
    apiGet.mockRejectedValue({ response: { status: 404 } });
    useCollectionStore.getState().applyFolderDeleted('f1');
    // Wait for the work, not a fixed number of ticks: under a loaded full run 5 ticks were sometimes not enough.
    await vi.waitFor(() => {
      expect(useRequestStore.getState().tabs.map((x) => x._id)).toEqual(['d']);
      const closed = useToastStore.getState().toasts.filter((x) => /closed/.test(x.message));
      expect(closed.map((x) => x.message)).toEqual(['2 tabs were closed because their requests were deleted: “Req a”, “Req b”']);
    });
  });
});

describe('EXPLORE-R3-EMPTY-503: a failed tree load never shows as an empty workspace', () => {
  const fail = (status?: number) => Object.assign(new Error('fail'), { isAxiosError: true, response: status ? { status, data: { dbType: 'sqlite', dbError: 'down' } } : undefined });
  const listen = () => {
    const seen: any[] = [];
    const on = (e: Event) => seen.push((e as CustomEvent).detail);
    window.addEventListener('server-unavailable', on);
    return { seen, off: () => window.removeEventListener('server-unavailable', on) };
  };
  beforeEach(() => {
    apiGet.mockReset();
    toArray.mockReset();
    toArray.mockResolvedValue([]);
    useCollectionStore.setState({ collections: [], foldersByCollection: {}, requestsByFolder: {}, openCollectionIds: new Set() });
  });

  it('a 503 asks for the connection error screen', async () => {
    const l = listen();
    apiGet.mockRejectedValue(fail(503));
    await useCollectionStore.getState().loadWorkspace('ws-503');
    l.off();
    expect(l.seen).toEqual([expect.objectContaining({ dbType: 'sqlite', dbError: 'down' })]);
  });

  it('an unreachable server with nothing loaded asks for it too; with a tree on screen it does not', async () => {
    const l = listen();
    apiGet.mockRejectedValue(fail());
    await useCollectionStore.getState().loadWorkspace('ws-down');
    expect(l.seen).toHaveLength(1);
    useCollectionStore.setState({ collections: [{ _id: 'c1', name: 'C' } as any] });
    await useCollectionStore.getState().loadWorkspace('ws-down');
    l.off();
    expect(l.seen).toHaveLength(1);
  });

  it('[UX-D1] an offline browser does not blame the server; the tree loads when the network is back', async () => {
    const l = listen();
    const onLine = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    apiGet.mockRejectedValue(fail());
    await useCollectionStore.getState().loadWorkspace('ws-off');
    expect(l.seen).toHaveLength(0);
    onLine.mockRestore();
    const before = apiGet.mock.calls.length;
    window.dispatchEvent(new Event('online'));
    await vi.waitFor(() => expect(apiGet.mock.calls.length).toBeGreaterThan(before));
    l.off();
  });
});

describe('R4-LIMITED-STALE-TAB: a restored tab of a collection the user can no longer open', () => {
  it('after the tree loads, a clean tab closes and a dirty one stays marked without Save; tabs of open collections stay', async () => {
    const { useRequestStore } = await import('./requestStore');
    const { useToastStore } = await import('./toastStore');
    useToastStore.setState({ toasts: [] });
    const t = (id: string, collectionId: string, isDirty = false) => ({ tabId: id, _id: id, name: `Req ${id}`, collectionId, folderId: null, isDirty } as any);
    useRequestStore.setState({ tabs: [t('gone', 'shut'), t('draft', 'shut', true), t('mine', 'c1'), t('moved', 'old')], activeTabId: 'draft', activeRequest: t('draft', 'shut', true) });
    useCollectionStore.setState({ collections: [{ _id: 'shut', name: 'Salaries' } as any] });
    apiGet.mockReset();
    toArray.mockReset();
    toArray.mockResolvedValue([]);
    apiGet.mockImplementation((url: string) => {
      if (url.endsWith('/tree')) return Promise.resolve(tree([{ _id: 'c1', name: 'Open', order: 0 }]));
      if (url === '/requests/moved') return Promise.resolve({ data: { _id: 'moved', collectionId: 'c1' } });
      return Promise.reject({ response: { status: 404 } });
    });
    await useCollectionStore.getState().loadWorkspace('ws-stale');
    for (let i = 0; i < 5; i++) await flush();
    const s = useRequestStore.getState();
    expect(s.tabs.map((x) => x._id)).toEqual(['draft', 'mine', 'moved']);
    expect(s.tabs[0].lostAccess).toBe('Salaries');
    expect(s.activeRequest?.lostAccess).toBe('Salaries');
    expect(s.tabs[1].lostAccess).toBeUndefined();
    expect(useToastStore.getState().toasts.some((x) => /no longer have access to “Salaries”/.test(`${x.title ?? ''} ${x.message}`))).toBe(true);
  });
});

describe('R4-DUP-ACCESS: a duplicate keeps who can open the original', () => {
  it('a copy in the same workspace asks the server to keep the access; a copy into another workspace does not', async () => {
    apiGet.mockReset();
    toArray.mockReset();
    toArray.mockResolvedValue([]);
    apiGet.mockResolvedValue(tree([{ _id: 'pay', name: 'Payroll', order: 0, access: 'everyone' }]));
    await useCollectionStore.getState().loadWorkspace('ws-dup');
    apiPost.mockReset();
    apiPost.mockResolvedValue({ data: { _id: 'copy', name: 'Copy of Payroll' } });
    await useCollectionStore.getState().duplicateCollection('pay', 'ws-dup');
    expect(apiPost).toHaveBeenCalledWith('/workspaces/ws-dup/collections', expect.objectContaining({ name: 'Copy of Payroll', copyAccessFrom: 'pay' }));
    apiPost.mockClear();
    await useCollectionStore.getState().duplicateCollection('pay', 'ws-other');
    expect(apiPost.mock.calls[0][1].copyAccessFrom).toBeUndefined();
  });
});

describe('R4-FALSE-DELETED: deleting a folder touches only the tabs of requests that were in it', () => {
  it('a dirty tab of a collection the user lost (404) is not called deleted when an unrelated folder goes', async () => {
    const { useRequestStore } = await import('./requestStore');
    const { useToastStore } = await import('./toastStore');
    useToastStore.setState({ toasts: [] });
    useCollectionStore.setState({
      collections: [{ _id: 'c1', name: 'C' } as any],
      foldersByCollection: { c1: [{ _id: 'f1', collectionId: 'c1' } as any], f1: [] },
      requestsByFolder: { c1: [], f1: [{ _id: 'in', collectionId: 'c1', folderId: 'f1' } as any] },
    });
    const t = (id: string, collectionId: string, folderId: string | null, extra: object = {}) => ({ tabId: id, _id: id, name: id === 'lost' ? 'Salaries' : `Req ${id}`, collectionId, folderId, isDirty: true, ...extra } as any);
    useRequestStore.setState({ tabs: [t('in', 'c1', 'f1'), t('lost', 'pay', null, { lostAccess: 'Payroll' }), t('gone', 'pay2', null)], activeTabId: 'in', activeRequest: t('in', 'c1', 'f1') });
    apiGet.mockReset();
    apiGet.mockRejectedValue({ response: { status: 404 } });
    useCollectionStore.getState().applyFolderDeleted('f1');
    for (let i = 0; i < 5; i++) await flush();
    const said = useToastStore.getState().toasts.map((x) => x.message).join('|');
    // R6-DUP-DELETED-NOTICE: "in" is the open tab, so its deleted banner says it (no toast).
    expect(useRequestStore.getState().tabs.find((x) => x.tabId === 'in')?.deletedRemotely).toBe(true);
    expect(said).not.toContain('“Req in” was deleted');
    expect(said).not.toContain('Salaries');
    expect(said).not.toContain('Req gone');
  });
});

describe('R4-DENY-TEXT: why Save is refused names the real reason', () => {
  it('a workspace editor on a view-only collection hears about the collection; a workspace viewer about the workspace', async () => {
    const { saveDeniedText } = await import('../utils/collectionAccess');
    expect(saveDeniedText('editor', 'Payroll')).toBe('You can only view “Payroll”. Copy this request to a collection you can edit?');
    expect(saveDeniedText('limited', 'Payroll')).toBe('You can only view “Payroll”. Copy this request to a collection you can edit?');
    expect(saveDeniedText('editor', 'Payroll', 'Payroll')).toBe('You no longer have access to “Payroll”. Copy this request to a collection you can edit?');
    expect(saveDeniedText('viewer', 'Payroll')).toBe('You can only view this workspace. Copy this request to your own workspace?');
  });
});

describe('R5-STALE-BANNER-DELETED / R5-TOAST-NO-NAME', () => {
  it('a remote delete of a conflicted dirty tab drops the newer-version banner and marks the tab deleted', async () => {
    const { useRequestStore } = await import('./requestStore');
    const { useConflictBanner } = await import('./conflictStore');
    const tab = { tabId: 't1', _id: 'r1', name: 'R1', collectionId: 'c1', folderId: null, isDirty: true, isConflicted: true } as any;
    useRequestStore.setState({ tabs: [tab], activeTabId: 't1', activeRequest: tab });
    useConflictBanner.getState().put('t1', { by: 'Ann', server: { _id: 'r1' } as any });
    useCollectionStore.setState({ requestsByFolder: { c1: [{ _id: 'r1', collectionId: 'c1' } as any] } });
    useCollectionStore.getState().applyRequestDeleted('r1');
    for (let i = 0; i < 5; i++) await flush();
    expect(useConflictBanner.getState().byTab['t1']).toBeUndefined();
    expect(useRequestStore.getState().tabs[0].deletedRemotely).toBe(true);
    expect(useRequestStore.getState().activeRequest?.deletedRemotely).toBe(true);
  });

  it('R6-DUP-DELETED-NOTICE: a remote delete of the open dirty tab shows the banner only, no toast with the same text', async () => {
    const { useRequestStore } = await import('./requestStore');
    const { useToastStore } = await import('./toastStore');
    useToastStore.setState({ toasts: [] });
    const tab = { tabId: 't9', _id: 'r9', name: 'R9', collectionId: 'c1', folderId: null, isDirty: true } as any;
    useRequestStore.setState({ tabs: [tab], activeTabId: 't9', activeRequest: tab });
    useCollectionStore.setState({ requestsByFolder: { c1: [{ _id: 'r9', collectionId: 'c1' } as any] } });
    useCollectionStore.getState().applyRequestDeleted('r9');
    for (let i = 0; i < 5; i++) await flush();
    expect(useRequestStore.getState().activeRequest?.deletedRemotely).toBe(true);
    expect(useToastStore.getState().toasts.filter((x) => /was deleted/.test(x.message))).toHaveLength(0);
  });

  it('an unknown collection name is not quoted as "its collection"', async () => {
    const { saveDeniedText } = await import('../utils/collectionAccess');
    const { NAMELESS_COLLECTION } = await import('./collectionStore');
    expect(saveDeniedText('editor', 'x', NAMELESS_COLLECTION)).toBe('You no longer have access to a collection. Copy this request to a collection you can edit?');
  });
});

describe('R6-OWN-DELETE-UNSAVED / R6-CLEAN-TAB-REMOTE-DELETE', () => {
  const t = (id: string, isDirty = false) => ({ tabId: id, _id: id, name: `Req ${id}`, collectionId: 'c1', folderId: 'f1', isDirty } as any);
  it('deleting your own folder keeps a tab with unsaved changes (marked deleted) and closes the clean one', async () => {
    const { useRequestStore } = await import('./requestStore');
    const { useToastStore } = await import('./toastStore');
    useToastStore.setState({ toasts: [] });
    useRequestStore.setState({ tabs: [t('a'), t('d', true)], activeTabId: 'd', activeRequest: t('d', true) });
    useCollectionStore.setState({
      foldersByCollection: { c1: [{ _id: 'f1', collectionId: 'c1' } as any], f1: [] },
      requestsByFolder: { f1: [{ _id: 'a' } as any, { _id: 'd' } as any] },
    });
    await useCollectionStore.getState().deleteFolder('f1');
    await vi.waitFor(() => {
      expect(useRequestStore.getState().tabs.map((x) => x._id)).toEqual(['d']);
      expect(useRequestStore.getState().tabs[0].deletedRemotely).toBe(true);
    });
    // R6-DUP-DELETED-NOTICE: the active tab shows the deleted banner, so no toast repeats it.
    expect(useToastStore.getState().toasts.some((x) => /unsaved changes are still in its tab/.test(x.message))).toBe(false);
  });

  it('a clean tab closed by a colleague deleting its request says so in one toast', async () => {
    const { useRequestStore } = await import('./requestStore');
    const { useToastStore } = await import('./toastStore');
    useToastStore.setState({ toasts: [] });
    useRequestStore.setState({ tabs: [t('a')], activeTabId: 'a', activeRequest: t('a') });
    useCollectionStore.getState().applyRequestDeleted('a');
    await vi.waitFor(() => expect(useRequestStore.getState().tabs).toEqual([]));
    expect(useToastStore.getState().toasts.map((x) => x.message)).toEqual(['“Req a” was deleted by someone else.']);
  });
});

describe('R6-OWN-DELETE-UNSAVED: the delete confirm counts the unsaved tabs that stay', () => {
  it('says nothing for none and counts them for a folder with unsaved tabs', async () => {
    const { unsavedTabsNote } = await import('./collectionStore');
    useCollectionStore.setState({ foldersByCollection: { c1: [{ _id: 'f1' } as any], f1: [] }, requestsByFolder: { f1: [{ _id: 'a' } as any, { _id: 'b' } as any] } });
    expect(unsavedTabsNote('f1', [{ _id: 'a', isDirty: false }])).toBe('');
    expect(unsavedTabsNote('f1', [{ _id: 'a', isDirty: true }, { _id: 'b', isDirty: true }, { _id: 'z', isDirty: true }]))
      .toBe(' 2 open tabs with unsaved changes stay open, so you can save them as new requests.');
    expect(unsavedTabsNote('f1', [{ _id: 'a', isDirty: true }])).toBe(' 1 open tab with unsaved changes stays open, so you can save it as a new request.');
  });
});

describe('FOLDER-REQUEST-FOR-GOOD: a folder or request delete says it is deleted for good, and counts its requests', () => {
  it('counts the requests under a folder at any depth and words the confirm without the recycle bin', async () => {
    const { requestCountUnder, folderCountUnder, forGoodDeleteTail } = await import('./collectionStore');
    useCollectionStore.setState({
      foldersByCollection: { c1: [{ _id: 'f1' } as any], f1: [{ _id: 'f2' } as any], f2: [] },
      requestsByFolder: { f1: [{ _id: 'a' } as any], f2: [{ _id: 'b' } as any, { _id: 'c' } as any] },
    });
    expect(requestCountUnder('f1')).toBe(3);
    expect(requestCountUnder('f2')).toBe(2);
    expect(forGoodDeleteTail(0)).toBe('? It is deleted for good: it does not go to the recycle bin.');
    expect(forGoodDeleteTail(1)).toBe(' with 1 request? It is deleted for good: it does not go to the recycle bin.');
    expect(forGoodDeleteTail(3)).toBe(' with 3 requests? It is deleted for good: it does not go to the recycle bin.');
    // UX-E9: sub-folders go too, so the question counts them.
    expect(folderCountUnder('f1')).toBeGreaterThan(0);
    expect(forGoodDeleteTail(3, 1)).toBe(' with 3 requests and 1 folder? It is deleted for good: it does not go to the recycle bin.');
    expect(forGoodDeleteTail(0, 2)).toBe(' with 2 folders? It is deleted for good: it does not go to the recycle bin.');
  });
});

describe('UX-F-e: a move the server refused is taken back', () => {
  it('request move, folder move and reorder leave the tree as it was', async () => {
    const r = { _id: 'r1', collectionId: 'c1', folderId: null, order: 0 };
    const r2 = { _id: 'r2', collectionId: 'c1', folderId: null, order: 1 };
    const f = { _id: 'f1', collectionId: 'c1', parentFolderId: null, order: 0 };
    useCollectionStore.setState({ requestsByFolder: { c1: [r, r2], c2: [] } as never, foldersByCollection: { c1: [f], c2: [] } as never });
    const before = { r: useCollectionStore.getState().requestsByFolder, f: useCollectionStore.getState().foldersByCollection };
    apiPut.mockRejectedValue(new Error('403'));
    await expect(useCollectionStore.getState().moveRequest('r1', 'c2', null)).rejects.toThrow('403');
    await expect(useCollectionStore.getState().moveFolder('f1', 'c2', null)).rejects.toThrow('403');
    await expect(useCollectionStore.getState().reorderItems('request', [{ id: 'r2', order: 0 }, { id: 'r1', order: 1 }])).rejects.toThrow('403');
    expect(useCollectionStore.getState().requestsByFolder).toEqual(before.r);
    expect(useCollectionStore.getState().foldersByCollection).toEqual(before.f);
  });
});

// SEC-L13: workspace invites wait for an answer.
describe('invite store', () => {
  const inv = { id: 'i1', workspaceId: 'w9', workspaceName: 'Acme', role: 'editor', invitedAt: new Date().toISOString(), invitedByName: 'Dana', invitedByEmail: 'dana@acme.test' };
  const toasts = () => useToastStore.getState().toasts.map((t) => `${t.title ?? ''}|${t.message}`);
  const signIn = (user: any) => { useAuthStore.setState({ user, workspaces: [] }); useInviteStore.setState({ invites: [inv], busy: null, hidden: [], loaded: false }); };
  beforeEach(() => { apiGet.mockReset(); apiPost.mockReset(); useToastStore.setState({ toasts: [] }); });

  it('asks nothing for a guest or for the desktop app offline', async () => {
    signIn({ id: 'g', isGuest: true });
    await useInviteStore.getState().load();
    signIn({ id: 'u' });
    vi.stubGlobal('window', { electron: { desktopInfo: async () => ({ connection: 'offline' }) } });
    await useInviteStore.getState().load();
    vi.unstubAllGlobals();
    expect(apiGet).not.toHaveBeenCalled();
    expect(useInviteStore.getState().loaded).toBe(true);
  });

  it('says the invite was cancelled when accept answers INVITE_GONE', async () => {
    signIn({ id: 'u' });
    apiPost.mockRejectedValue({ response: { status: 404, data: { code: 'INVITE_GONE' } } });
    apiGet.mockResolvedValue({ data: [] });
    expect(await useInviteStore.getState().accept(inv)).toBe(false);
    expect(useInviteStore.getState().invites).toEqual([]);
    expect(toasts()).toEqual(['This invite was cancelled|Ask Dana if you still need access to “Acme”.']);
  });

  it('says you joined when the invite was already accepted in another tab', async () => {
    signIn({ id: 'u' });
    apiPost.mockRejectedValue({ response: { status: 404, data: { code: 'INVITE_GONE' } } });
    apiGet.mockImplementation(async (url: string) => ({ data: url === '/workspaces' ? [{ _id: 'w9', name: 'Acme' }] : [] }));
    await useInviteStore.getState().accept(inv);
    expect(toasts()).toEqual(['|You joined “Acme”']);
  });

  it('keeps the invite when accept cannot reach the server', async () => {
    signIn({ id: 'u' });
    apiPost.mockRejectedValue(new Error('network'));
    await useInviteStore.getState().accept(inv);
    expect(useInviteStore.getState().invites).toEqual([inv]);
    expect(useInviteStore.getState().busy).toBeNull();
    expect(toasts()).toEqual(['Could not accept the invite|Check your connection and try again.']);
  });

  it('accept adds the workspace without switching to it', async () => {
    signIn({ id: 'u' });
    apiPost.mockResolvedValue({ data: {} });
    apiGet.mockResolvedValue({ data: [{ _id: 'w9', name: 'Acme' }] });
    const before = useAuthStore.getState().activeWorkspace;
    expect(await useInviteStore.getState().accept(inv)).toBe(true);
    expect(apiPost).toHaveBeenCalledWith('/invites/i1/accept');
    expect(useAuthStore.getState().workspaces).toHaveLength(1);
    expect(useAuthStore.getState().activeWorkspace).toBe(before);
    expect(joinedHere.has('w9')).toBe(true);
  });
});

describe('[UX-1230-24] the "You were removed" notice', () => {
  const mine = { _id: 'me', name: 'Mine', isPersonal: true };
  const bob = { _id: 'bob', name: "Bob's Workspace" };
  const notices = () => useToastStore.getState().toasts.filter((t) => t.message.startsWith('You were removed'));

  async function removed() {
    (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
    apiGet.mockResolvedValue({ data: [mine] });
    useToastStore.setState({ toasts: [] });
    useAuthStore.setState({ isAuthenticated: true, user: { id: 'u1' } as any, workspaces: [bob, mine] as any, activeWorkspace: bob as any });
    const root = createRoot(document.createElement('div'));
    await act(async () => root.render(createElement(SocketSync)));
    await act(async () => { await socketHandlers['workspace:access_revoked']({ workspaceId: 'bob' }); });
    expect(notices()).toHaveLength(1);
    return root;
  }

  it('closes when the person has access again', async () => {
    const root = await removed();
    await act(async () => useAuthStore.getState().setWorkspaces([mine, bob] as any));
    expect(notices()).toHaveLength(0);
    act(() => root.unmount());
  });

  it('closes when the person switches workspace', async () => {
    const root = await removed();
    await act(async () => useAuthStore.getState().setActiveWorkspace({ _id: 'other', name: 'Other' } as any));
    expect(notices()).toHaveLength(0);
    act(() => root.unmount());
  });
});

describe('[UX-1230-11] a new collection', () => {
  it('is open and is where "New request" puts things', async () => {
    useCollectionStore.setState({ collections: [], openCollectionIds: new Set(), chosenPlaces: { 'ws-new': 'old' } });
    apiPost.mockResolvedValueOnce({ data: { _id: 'fresh', name: 'Payments' } });
    await useCollectionStore.getState().createCollection('ws-new', 'Payments');
    expect(useCollectionStore.getState().openCollectionIds.has('fresh')).toBe(true);
    expect(useCollectionStore.getState().chosenPlaces['ws-new']).toBe('fresh');
  });
});
