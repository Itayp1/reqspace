import { describe, it, expect, beforeEach, vi } from 'vitest';
import { useRequestStore, savedContent, suggestTabsToClose, leastRecentlyUsedToClose, type ActiveRequest } from './requestStore';
import { useSettingsStore } from './settingsStore';
import { useToastStore } from './toastStore';
import { switchUserScope, flushDeferredWrites } from './userScope';
import { getClientSession, isOwnVersion } from '../utils/clientSession';
import { mergeEdits, mergeRows } from '../utils/mergeEdits';

switchUserScope('u-test');

describe('requestStore', () => {
  beforeEach(() => {
    localStorage.removeItem('request-storage:u-test');
    useRequestStore.setState({ tabs: [], activeTabId: null, activeRequest: null });
  });

  it('strips secrets on persist', () => {
    useRequestStore.getState().newTab();
    const req = useRequestStore.getState().activeRequest;
    if (req) {
      useRequestStore.getState().updateActiveRequest({
        auth: { type: 'bearer', bearer: { token: 'supersecret' } },
        headers: [{ key: 'Authorization', value: 'Bearer supersecret', enabled: true, type: 'text' }]
      });
    }

    flushDeferredWrites();
    const persistedStr = localStorage.getItem('request-storage:u-test');
    expect(persistedStr).toBeDefined();
    if (persistedStr) {
      const persisted = JSON.parse(persistedStr);
      const tab = persisted.state.tabs[0];
      expect(tab.auth.type).toBe('bearer');
      expect(tab.auth.bearer).toBeUndefined();
      expect(tab.headers.find((h: any) => h.key === 'Authorization')?.value).toBe('');
    }
  });

  it('[UX-1230-12] keeps {{variable}} credentials in every auth type and auth header, still strips literal ones', () => {
    useRequestStore.getState().newTab();
    const stored = (updates: Partial<ActiveRequest>) => {
      useRequestStore.getState().updateActiveRequest(updates);
      flushDeferredWrites();
      return JSON.parse(localStorage.getItem('request-storage:u-test')!).state.tabs[0];
    };
    const auths: any[] = [
      { type: 'bearer', bearer: { token: '{{token}}', prefix: 'Token' } },
      { type: 'basic', basic: { username: 'admin', password: '{{pw}}' } },
      { type: 'apikey', apikey: { key: 'X-Key', value: '{{key}}', in: 'query' } },
      { type: 'oauth2', oauth2: { token: 'Bearer-{{token}}' } },
      { type: 'ntlm', ntlm: { username: 'alice', password: '{{pw}}' } },
    ];
    for (const auth of auths) expect(stored({ auth }).auth).toEqual(auth);
    expect(stored({ auth: { type: 'basic', basic: { username: '{{user}}', password: 'hunter2' } } }).auth.basic).toEqual({ username: '{{user}}', password: '' });
    expect(stored({ auth: { type: 'oauth2', oauth2: { token: '{{t}}', clientSecret: 'literal' } } }).auth.oauth2).toEqual({ token: '{{t}}', clientSecret: '' });
    const headers = [
      { key: 'Authorization', value: 'Bearer {{token}}', enabled: true },
      { key: 'X-Api-Key', value: 'literal', enabled: true },
    ];
    expect(stored({ headers }).headers.map((h: any) => h.value)).toEqual(['Bearer {{token}}', '']);
  });

  it('[UX-1230-26] a new tab puts the focus in the URL field; opening an existing request does not', async () => {
    await new Promise((r) => setTimeout(r, 10)); // earlier new tabs have had their focus
    const url = document.createElement('textarea');
    url.dataset.testid = 'request-url-input';
    document.body.appendChild(url);
    useRequestStore.getState().setActiveRequest({ _id: 'r1', name: 'R', method: 'GET', url: '', params: [], headers: [], auth: { type: 'none' }, body: { mode: 'none' } });
    await new Promise((r) => setTimeout(r, 10));
    expect(document.activeElement).not.toBe(url);
    useRequestStore.getState().newTab();
    await new Promise((r) => setTimeout(r, 10));
    expect(document.activeElement).toBe(url);
    url.remove();
  });

  it('writes the tabs once per pause, and pagehide writes the last edit', () => {
    useRequestStore.getState().newTab();
    flushDeferredWrites();
    const write = vi.spyOn(Storage.prototype, 'setItem');
    try {
      for (const url of ['h', 'ht', 'htt', 'http']) useRequestStore.getState().updateActiveRequest({ url });
      expect(write.mock.calls.filter(([k]) => k === 'request-storage:u-test')).toHaveLength(0);
      window.dispatchEvent(new Event('pagehide'));
      expect(write.mock.calls.filter(([k]) => k === 'request-storage:u-test')).toHaveLength(1);
      expect(JSON.parse(localStorage.getItem('request-storage:u-test')!).state.tabs[0].url).toBe('http');
    } finally {
      write.mockRestore();
    }
  });

  it('keeps open tabs per user and never shows them to another user', () => {
    useRequestStore.getState().newTab();
    expect(useRequestStore.getState().tabs).toHaveLength(1);
    flushDeferredWrites();
    expect(localStorage.getItem('request-storage:u-test')).toBeTruthy();

    switchUserScope('u-other');
    expect(useRequestStore.getState().tabs).toHaveLength(0);

    useRequestStore.getState().newTab();
    useRequestStore.getState().newTab();
    flushDeferredWrites();
    expect(JSON.parse(localStorage.getItem('request-storage:u-other')!).state.tabs).toHaveLength(2);

    switchUserScope('u-test');
    expect(useRequestStore.getState().tabs).toHaveLength(1);
  });
});

describe("requestStore.dirtyEdits", () => {
describe('requestStore dirty edits', () => {
  beforeEach(() => {
    localStorage.clear();
    useRequestStore.setState({
      tabs: [],
      activeTabId: null,
      activeRequest: null,
      activeResponse: null,
      responsesByTab: {},
    });
  });

  it('keeps a second edit on a dirty tab after switching away and back', () => {
    useRequestStore.getState().newTab();
    const firstId = useRequestStore.getState().activeTabId!;
    useRequestStore.getState().updateActiveRequest({ url: 'https://one.example' });
    useRequestStore.getState().updateActiveRequest({ url: 'https://two.example' });

    useRequestStore.getState().newTab();
    useRequestStore.getState().selectTab(firstId);

    const restored = useRequestStore.getState().activeRequest;
    expect(restored?.url).toBe('https://two.example');
    expect(useRequestStore.getState().tabs.find(t => t.tabId === firstId)?.url).toBe('https://two.example');
  });
});
});

describe("requestStore.saveMeta", () => {
describe('requestStore save metadata', () => {
  beforeEach(() => {
    localStorage.clear();
    useRequestStore.setState({
      tabs: [],
      activeTabId: null,
      activeRequest: null,
      activeResponse: null,
      responsesByTab: {},
    });
  });

  it('does not re-dirty the tab when a save writes updatedAt', () => {
    useRequestStore.getState().newTab();
    useRequestStore.getState().updateActiveRequest({ url: 'https://one.example' });
    expect(useRequestStore.getState().activeRequest?.isDirty).toBe(true);

    useRequestStore.getState().markSaved();
    useRequestStore.getState().updateActiveRequest({
      updatedAt: 1767225600000,
      isConflicted: false,
      isDirty: false,
    });

    const req = useRequestStore.getState().activeRequest!;
    expect(req.isDirty).toBe(false);
    expect(req.url).toBe('https://one.example');
    expect(req.updatedAt).toBe(1767225600000);

    const tab = useRequestStore.getState().tabs.find(t => t.tabId === req.tabId)!;
    expect(tab.isDirty).toBe(false);
    expect(tab.updatedAt).toBe(1767225600000);
  });

  // SAVE-FALSE-CONFLICT-2: a save's metadata write (updatedAt / isDirty) added an empty undo step.
  it('a metadata-only update adds no undo step', () => {
    let now = 1_000_000;
    const spy = vi.spyOn(Date, 'now').mockImplementation(() => now);
    try {
      const s = () => useRequestStore.getState();
      s().newTab();
      now += 1000; s().updateActiveRequest({ url: 'https://a.example' });
      now += 1000; s().updateActiveRequest({ updatedAt: 1767225600000, isConflicted: false, isDirty: false });
      now += 1000; s().updateActiveRequest({ url: 'https://ab.example' });
      s().undo();
      expect(s().activeRequest?.url).toBe('https://a.example');
      s().undo();
      expect(s().activeRequest?.url).toBe('');
    } finally {
      spy.mockRestore();
    }
  });

  // SAVE-ECHO-FLAKE: two saves in flight, the later one answered first; the older answer must not re-mark the tab unsaved.
  it('an older save answered after a newer one leaves the tab clean at the newer version', () => {
    const s = () => useRequestStore.getState();
    s().newTab();
    const tabId = s().activeTabId!;
    s().updateActiveRequest({ url: '/first', version: 1 });
    s().markSaved(true);
    const first = s().activeRequest!;
    s().updateActiveRequest({ url: '/second' });
    s().markSaved(true);
    const second = s().activeRequest!;
    s().confirmSaved(tabId, second, { version: 3 });
    s().confirmSaved(tabId, first, { version: 2 });
    expect(s().activeRequest?.isDirty).toBe(false);
    expect(s().activeRequest?.version).toBe(3);
    expect(s().tabs.find(t => t.tabId === tabId)?.isDirty).toBe(false);
  });

  // UNDO-DEAD-STEP: the socket echo of our own save (same text) added an undo step equal to the current text.
  it('the echo of our own save and an unchanged update add no undo step', () => {
    let now = 1_000_000;
    const spy = vi.spyOn(Date, 'now').mockImplementation(() => now);
    try {
      const s = () => useRequestStore.getState();
      s().newTab();
      const tabId = s().activeTabId!;
      now += 1000; s().updateActiveRequest({ url: '/a' });
      now += 1000; s().updateActiveRequest({ url: '/a/b' });
      s().markSaved(true);
      now += 1000; s().takeServerVersion(tabId, { url: '/a/b', updatedAt: 1767225600000, isConflicted: false, isDirty: false });
      now += 1000; s().updateActiveRequest({ url: '/a/b' });
      now += 1000; s().updateActiveRequest({ url: '/a/b/c' });
      s().undo();
      expect(s().activeRequest?.url).toBe('/a/b');
      s().undo();
      expect(s().activeRequest?.url).toBe('/a');
    } finally {
      spy.mockRestore();
    }
  });

  // R4-STALE-DIRTY: Get updates on a synced copy passed the stored row (no isDirty) and the clean tab read as edited.
  it('a clean tab that takes a newer server version stays clean', () => {
    const s = () => useRequestStore.getState();
    s().newTab();
    const tabId = s().activeTabId!;
    s().updateActiveRequest({ url: '/old' });
    s().markSaved(true);
    s().takeServerVersion(tabId, { url: '/new', version: 2 });
    expect(s().activeRequest?.url).toBe('/new');
    expect(s().activeRequest?.isDirty).toBe(false);
    expect(s().tabs.find(t => t.tabId === tabId)?.isDirty).toBe(false);
  });
});
});

// TABS-LIMIT: move tabs, and one gate (limit, default 20) on every path that opens a new tab.
describe('requestStore tab order and limit', () => {
  const s = () => useRequestStore.getState();
  const ids = () => s().tabs.map(t => t.name);
  const open = (name: string, extra: Partial<ActiveRequest> = {}) =>
    s().setActiveRequest({ _id: `id-${name}`, name, method: 'GET', url: '', params: [], headers: [], auth: { type: 'none' }, body: { mode: 'none' }, ...extra });
  beforeEach(() => {
    localStorage.clear();
    useRequestStore.setState({ tabs: [], activeTabId: null, activeRequest: null, activeResponse: null, responsesByTab: {}, tabLimit: null });
    useSettingsStore.setState((st) => ({ settings: { ...st.settings, maxOpenTabs: 5 } }));
  });

  it('moveTab moves to a position, clamps, and ignores unknown ids and no-op moves', () => {
    ['a', 'b', 'c', 'd'].forEach(n => open(n));
    const id = (n: string) => s().tabs.find(t => t.name === n)!.tabId!;
    s().moveTab(id('a'), 2);
    expect(ids()).toEqual(['b', 'c', 'a', 'd']);
    s().moveTab(id('a'), 99);
    expect(ids()).toEqual(['b', 'c', 'd', 'a']);
    s().moveTab(id('a'), -5);
    expect(ids()).toEqual(['a', 'b', 'c', 'd']);
    const before = s().tabs;
    s().moveTab(id('a'), 0);
    s().moveTab('nope', 1);
    expect(s().tabs).toBe(before);
  });

  it('reorderTabs still works through moveTab', () => {
    ['a', 'b', 'c'].forEach(n => open(n));
    const id = (n: string) => s().tabs.find(t => t.name === n)!.tabId!;
    s().reorderTabs(id('c'), id('a'), 'before');
    expect(ids()).toEqual(['c', 'a', 'b']);
    s().reorderTabs(id('c'), id('b'), 'after');
    expect(ids()).toEqual(['a', 'b', 'c']);
  });

  const dirtyAll = () => s().tabs.forEach(t => s().updateTab(t.tabId!, { isDirty: true }));

  it('TABS-AUTOCLOSE: at the limit a new tab quietly closes the least recently used clean tab, with Reopen', () => {
    ['a', 'b', 'c', 'd', 'e'].forEach(n => open(n));
    s().selectTab(s().tabs[0].tabId!); // 'a' is now recently used
    s().updateTab(s().tabs[1].tabId!, { isDirty: true }); // 'b' has unsaved changes
    useToastStore.setState({ toasts: [] });
    expect(open('f')).toBe(true);
    expect(s().tabLimit).toBeNull();
    expect(ids()).toEqual(['a', 'b', 'd', 'e', 'f']);
    expect(s().activeRequest?.name).toBe('f');
    const toast = useToastStore.getState().toasts.at(-1)!;
    expect(toast).toMatchObject({ type: 'info', message: 'Closed c to stay under 5 tabs.' });
    // Duplicate closes the next one ('d').
    s().duplicateTab(s().tabs[0].tabId!);
    expect(ids()).toEqual(['a', 'a (Copy)', 'b', 'e', 'f']);
    // R5-RUN-TAB-TOAST: a second auto-close in a short time merges into one toast.
    const merged = useToastStore.getState().toasts.filter(t => t.message.startsWith('Closed'));
    expect(merged).toHaveLength(1);
    expect(merged[0].message).toBe('Closed 2 tabs to stay under 5 tabs.');
    // Reopen brings 'c' back (closing the next least recently used clean tab).
    toast.action!.run();
    expect(s().activeRequest?.name).toBe('c');
    expect(s().tabs).toHaveLength(5);
    expect(ids()).toContain('c');
  });

  it('at the limit with every other tab unsaved, a new tab is held for the dialog; an open one is just selected', () => {
    ['a', 'b', 'c', 'd', 'e'].forEach(n => open(n));
    dirtyAll();
    const active = s().activeTabId;
    expect(open('f')).toBe(false);
    expect(s().tabs).toHaveLength(5);
    expect(s().activeTabId).toBe(active);
    expect(s().tabLimit?.pending).toMatchObject({ kind: 'open', req: { name: 'f' } });
    useRequestStore.setState({ tabLimit: null });
    expect(open('b')).toBe(true);
    expect(s().tabLimit).toBeNull();
    expect(s().activeRequest?.name).toBe('b');
    s().newTab();
    expect(s().tabLimit?.pending.kind).toBe('open');
  });

  it('duplicateTab at the limit is gated when every other tab is unsaved', () => {
    ['a', 'b', 'c', 'd', 'e'].forEach(n => open(n));
    dirtyAll();
    s().duplicateTab(s().tabs[0].tabId!);
    expect(s().tabs).toHaveLength(5);
    expect(s().tabLimit?.pending).toEqual({ kind: 'duplicate', sourceTabId: s().tabs[0].tabId });
  });

  it('resolving the dialog closes the chosen tabs, then opens the pending item; Cancel opens nothing', () => {
    ['a', 'b', 'c', 'd', 'e'].forEach(n => open(n));
    dirtyAll();
    const onOpen = vi.fn();
    s().setActiveRequest({ _id: 'id-f', name: 'f', method: 'GET', url: '', params: [], headers: [], auth: { type: 'none' }, body: { mode: 'none' } }, { onOpen });
    s().resolveTabLimit(null);
    expect(s().tabLimit).toBeNull();
    expect(ids()).toEqual(['a', 'b', 'c', 'd', 'e']);
    expect(onOpen).not.toHaveBeenCalled();

    s().setActiveRequest({ _id: 'id-f', name: 'f', method: 'GET', url: '', params: [], headers: [], auth: { type: 'none' }, body: { mode: 'none' } }, { onOpen });
    s().resolveTabLimit([s().tabs[1].tabId!, s().tabs[2].tabId!]);
    expect(ids()).toEqual(['a', 'd', 'e', 'f']);
    expect(s().activeRequest?.name).toBe('f');
    expect(onOpen).toHaveBeenCalledTimes(1);

    // A duplicate whose source was closed in the dialog goes at the end.
    open('g');
    dirtyAll();
    s().duplicateTab(s().tabs[0].tabId!);
    s().resolveTabLimit([s().tabs[0].tabId!]);
    expect(ids()).toEqual(['d', 'e', 'f', 'g', 'a (Copy)']);
  });

  it('suggestTabsToClose skips dirty, conflicted, active and connected tabs, least recently used first', () => {
    const t = (tabId: string, lastUsedAt: number, extra: Partial<ActiveRequest> = {}) =>
      ({ tabId, name: tabId, method: 'GET', url: '', params: [], headers: [], auth: { type: 'none' }, body: { mode: 'none' }, lastUsedAt, ...extra }) as ActiveRequest & { lastUsedAt: number };
    const tabs = [t('a', 50), t('b', 10, { isDirty: true }), t('c', 20, { isConflicted: true }), t('d', 5), t('e', 30), t('f', 1, { tabType: 'connection' }), t('g', 40)];
    expect(suggestTabsToClose(tabs, 2, 'd', new Set(['f']))).toEqual(['e', 'g']);
    expect(suggestTabsToClose(tabs, 3, 'a', new Set())).toEqual(['f', 'd', 'e']);
    expect(suggestTabsToClose(tabs.filter(x => x.isDirty), 1, 'a')).toEqual([]);
  });

  it('R6-TABLIMIT-ALLDIRTY: with no clean tab to suggest, the least recently used non-active tabs are picked', () => {
    const t = (tabId: string, lastUsedAt: number) =>
      ({ tabId, name: tabId, method: 'GET', url: '', params: [], headers: [], auth: { type: 'none' }, body: { mode: 'none' }, isDirty: true, lastUsedAt }) as ActiveRequest & { lastUsedAt: number };
    const tabs = [t('a', 50), t('b', 10), t('c', 20)];
    expect(suggestTabsToClose(tabs, 1, 'a')).toEqual([]);
    expect(leastRecentlyUsedToClose(tabs, 2, 'b')).toEqual(['c', 'a']);
  });
});

// CONFLICT-SESSION: a version is "own" only when this user wrote it from this client session (browser profile / app).
describe('client session ownership', () => {
  it('one stable id per profile, 22-64 base64url characters', () => {
    localStorage.removeItem('reqspace-client-session');
    const id = getClientSession();
    expect(id).toMatch(/^[A-Za-z0-9_-]{22,64}$/);
    expect(getClientSession()).toBe(id);
    expect(localStorage.getItem('reqspace-client-session')).toBe(id);
  });

  it('own = same user and same session; another user, another session or no session is foreign', () => {
    const me = 'user-1';
    const s = getClientSession();
    expect(isOwnVersion({ updatedBy: me, updatedBySession: s }, me)).toBe(true);
    expect(isOwnVersion({ updatedBy: 'user-2', updatedBySession: s }, me)).toBe(false);
    expect(isOwnVersion({ updatedBy: me, updatedBySession: 'another-device-session-01' }, me)).toBe(false);
    expect(isOwnVersion({ updatedBy: me, updatedBySession: null }, me)).toBe(false);
    expect(isOwnVersion({ updatedBy: null, updatedBySession: null }, null)).toBe(false);
  });
});

// UX-1230-1: a save over a teammate's newer version put back every field, also the ones only they had changed.
describe('merging my unsaved edits with a newer server version', () => {
  const base = { name: 'Create pet', url: 'http://x', params: [], body: { mode: 'raw', raw: 'old' }, testScript: '' };
  it('keeps both when each side changed something else', () => {
    const r = mergeEdits(base, { ...base, testScript: 'mine' }, { ...base, body: { raw: 'theirs', mode: 'raw' } });
    expect(r).toEqual({ merged: { ...base, testScript: 'mine', body: { mode: 'raw', raw: 'theirs' } }, clash: [], theirs: ['body'] });
  });
  it('names what both changed, and mine wins there only', () => {
    const r = mergeEdits(base, { ...base, body: { mode: 'raw', raw: 'mine' } }, { ...base, body: { mode: 'raw', raw: 'theirs' }, name: 'New name' });
    expect(r.clash).toEqual(['body']);
    expect(r.theirs).toEqual(['name']);
    expect(r.merged).toMatchObject({ name: 'New name', body: { raw: 'mine' } });
  });
  it('the same change on both sides is no clash; the address and its params go together', () => {
    expect(mergeEdits(base, { ...base, url: 'http://y' }, { ...base, url: 'http://y' }).clash).toEqual([]);
    const r = mergeEdits(base, { ...base, url: 'http://x?a=1', params: [{ key: 'a' }] }, { ...base, url: 'http://z' }, [['url', 'params']]);
    expect(r.clash).toEqual(['url', 'params']);
    expect(r.merged).toMatchObject({ url: 'http://x?a=1', params: [{ key: 'a' }] });
  });
  it('environment rows merge by name; a repeated or unnamed row cannot be told apart', () => {
    const v = (key: string, initialValue: string) => ({ key, initialValue });
    const b = [v('a', '1'), v('b', '1'), v('gone', '1')];
    const r = mergeRows(b, [v('a', 'mine'), v('b', '1'), v('gone', '1')], [v('a', '1'), v('b', 'theirs'), v('new', '1')])!;
    expect(r.rows).toEqual([v('a', 'mine'), v('b', 'theirs'), v('new', '1')]);
    expect(r).toMatchObject({ clash: [], theirs: ['b', 'gone', 'new'] });
    expect(mergeRows(b, [v('a', 'mine')], [v('a', 'theirs'), v('b', '1'), v('gone', '1')])!.clash).toEqual(['a']);
    expect(mergeRows(b, [v('a', '1'), v('a', '2')], b)).toBeNull();
    expect(mergeRows(b, [...b, v('', 'x')], b)).toBeNull();
  });
  it('a merged save that brings their fields into the tab leaves it saved', () => {
    useRequestStore.setState({ tabs: [], activeTabId: null, activeRequest: null });
    const st = () => useRequestStore.getState();
    st().setActiveRequest({ _id: 'r8', tabId: 't8', collectionId: 'c', name: 'R', method: 'GET', url: 'http://x', params: [], headers: [], auth: { type: 'none' }, body: { mode: 'none' }, version: 1 } as any);
    st().updateActiveRequest({ url: 'http://mine' });
    st().confirmSaved('t8', { ...st().activeRequest!, testScript: '// theirs' }, { testScript: '// theirs', version: 3 });
    expect([st().activeRequest!.testScript, st().activeRequest!.isDirty, st().tabs[0].isDirty]).toEqual(['// theirs', false, false]);
  });
  it('a tab knows the version its edits started from', () => {
    useRequestStore.setState({ tabs: [], activeTabId: null, activeRequest: null });
    useRequestStore.getState().setActiveRequest({ _id: 'r9', tabId: 't9', collectionId: 'c', name: 'R', method: 'GET', url: 'http://x', params: [], headers: [], auth: { type: 'none' }, body: { mode: 'none' } } as any);
    useRequestStore.getState().updateActiveRequest({ url: 'http://mine' });
    useRequestStore.getState().markSaved(true); // a save on its way
    expect(savedContent('t9')).toMatchObject({ url: 'http://x' });
  });
});

// UX-1230-10: an imported cURL is marked Unsaved but closed without asking.
it('a request opened as unsaved stays unsaved, also after an edit is taken back', () => {
  useRequestStore.setState({ tabs: [], activeTabId: null, activeRequest: null });
  useRequestStore.getState().setActiveRequest({ name: 'GET x', method: 'GET', url: 'http://x', params: [], headers: [], auth: { type: 'none' }, body: { mode: 'none' } } as any, { unsaved: true });
  const st = () => useRequestStore.getState();
  expect(st().activeRequest!.isDirty).toBe(true);
  expect(st().tabs[0].isDirty).toBe(true);
  st().updateActiveRequest({ url: 'http://y' });
  st().updateActiveRequest({ url: 'http://x' });
  expect(st().tabs[0].isDirty).toBe(true);
});
