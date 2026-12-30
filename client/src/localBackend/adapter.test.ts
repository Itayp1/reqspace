import { describe, it, expect, vi } from 'vitest';
import type { InternalAxiosRequestConfig } from 'axios';
import { goesToNetwork, guestAdapter } from './adapter';
import { useToastStore } from '../store/toastStore';
import { useLocalStorageInfo, dismissNotice, dismissedNotices, forgetDismissals } from './storage';

// A browser that refuses every write (quota) or that holds a newer database than this code.
let failure: Error | null = null;
vi.mock('./db', () => ({
  dexieStore: {
    all: async () => { if (failure) throw failure; return []; },
    get: async () => undefined,
    put: async () => { if (failure) throw failure; },
    del: async () => {},
    tx: async (fn: () => Promise<unknown>) => { if (failure) throw failure; return fn(); },
  },
}));

// Every call a signed-out visitor's pages make must still reach the server in guest mode.
describe('guest network allow-list', () => {
  it.each([
    ['get', '/health'], ['post', '/errors'], ['get', '/bootstrap/status'], ['get', '/auth/config'], ['get', '/auth/me'],
    ['post', '/auth/login'], ['post', '/auth/setup'], ['post', '/auth/register/request'], ['get', '/auth/register/verify?token=x'],
    ['post', '/auth/register/complete'], ['post', '/auth/google'], ['post', '/auth/custom'],
    ['get', '/share/abc123'], ['post', '/share/abc123/unlock'], ['get', '/share/abc123/snapshots/k1'], ['get', '/invite-links/tok'],
    ['get', '/invite-links/tok/signup'], ['post', '/invite-links/tok/signup'],
  ])('%s %s goes to the network', (m, url) => expect(goesToNetwork(url, m)).toBe(true));

  it.each([
    ['get', '/workspaces'], ['put', '/auth/settings'], ['post', '/auth/access-tokens'], ['post', '/auth/certificates'], ['post', '/auth/change-password'],
    ['get', '/share/mine'], ['post', '/share/collection/c1'], ['get', '/share/collection/c1/links'], ['delete', '/share/abc123'],
    ['post', '/share/abc123/fork'], ['post', '/share/abc123/reset'], ['post', '/invite-links/tok/accept'], ['get', '/admin/config'],
    ['post', '/workspaces/local/history'], ['post', '/workspaces/w1/import-local'], ['get', '/history/h1'], ['post', '/requests/r1/snapshots'], ['post', '/collections/import'], ['get', '/collections/c1/export'],
  ])('%s %s stays local', (m, url) => expect(goesToNetwork(url, m)).toBe(false));
});

describe('guest write failures', () => {
  const call = (method: string, url: string, data?: unknown) =>
    guestAdapter({ method, url, data: data ? JSON.stringify(data) : undefined, headers: { get: () => undefined } } as unknown as InternalAxiosRequestConfig);

  it('tells the guest when a write is refused, and rethrows so nothing looks saved', async () => {
    failure = new DOMException('full', 'QuotaExceededError');
    await expect(call('post', '/workspaces/local/collections', { name: 'Big' })).rejects.toThrow();
    const t = useToastStore.getState().toasts.at(-1)!;
    expect(t.type).toBe('error');
    expect(t.title).toBe('Couldn\'t save “Big”');
    expect(t.action?.testId).toBe('toast-open-local');
    failure = null;
  });

  it('asks this tab to reload when the database is newer than its code', async () => {
    failure = Object.assign(new Error('newer'), { name: 'VersionError' });
    await expect(call('get', '/workspaces/local/tree')).rejects.toThrow();
    expect(useLocalStorageInfo.getState().outdated).toBe(true);
    failure = null;
  });
});

describe('dismissed notices', () => {
  it('"first" stays dismissed, "safari" returns after 7 days, "full" and "private" last one browser session', () => {
    vi.useFakeTimers();
    try {
      forgetDismissals();
      for (const k of ['first', 'safari', 'full', 'private']) dismissNotice(k);
      expect(dismissedNotices().sort()).toEqual(['first', 'full', 'private', 'safari']);
      vi.advanceTimersByTime(6 * 24 * 3600 * 1000);
      expect(dismissedNotices()).toContain('safari');
      vi.advanceTimersByTime(2 * 24 * 3600 * 1000);
      expect(dismissedNotices().sort()).toEqual(['first', 'full', 'private']);
      // a new browser session: sessionStorage is gone, localStorage stays
      sessionStorage.clear();
      expect(dismissedNotices()).toEqual(['first']);
      forgetDismissals();
      expect(dismissedNotices()).toEqual([]);
    } finally { vi.useRealTimers(); }
  });
});

describe('R4-LIMITED-TOAST: a refusal by workspace role reads in plain language', () => {
  it('"Requires viewer role (your role: limited)" is never shown raw', async () => {
    const { default: api } = await import('../api/axios');
    useToastStore.setState({ toasts: [] });
    const refuse = async (config: InternalAxiosRequestConfig) => Promise.reject(Object.assign(new Error('Request failed with status code 403'), {
      isAxiosError: true, config, response: { status: 403, data: { message: 'Requires viewer role (your role: limited)' }, headers: {}, config },
    }));
    await api.get('/workspaces/w1/activity', { adapter: refuse }).catch(() => {});
    const shown = useToastStore.getState().toasts.map((t) => `${t.title ?? ''} ${t.message}`);
    expect(shown.join('|')).not.toMatch(/Requires|your role:/);
    expect(shown).toEqual([expect.stringMatching(/limited member/i)]);
  });
});
