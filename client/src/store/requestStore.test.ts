import { describe, it, expect, beforeEach, vi } from 'vitest';
import { useRequestStore } from './requestStore';
import { switchUserScope } from './userScope';
import { getClientSession, isOwnVersion } from '../utils/clientSession';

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

    // Force partialize/persist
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

  it('keeps open tabs per user and never shows them to another user', () => {
    useRequestStore.getState().newTab();
    expect(useRequestStore.getState().tabs).toHaveLength(1);
    expect(localStorage.getItem('request-storage:u-test')).toBeTruthy();

    switchUserScope('u-other');
    expect(useRequestStore.getState().tabs).toHaveLength(0);

    useRequestStore.getState().newTab();
    useRequestStore.getState().newTab();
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
