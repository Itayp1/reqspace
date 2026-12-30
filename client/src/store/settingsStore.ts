import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import { onUserScopeChange, userScopedStorage } from './userScope';
import api from '../api/axios';
import { useToastStore } from './toastStore';
import type { WatchItem } from '../utils/watch';

export interface GlobalSettings {
  followRedirects: boolean;
  verifySsl: boolean;
  encodeUrl: boolean;
  timeout: number; // ms, 0 = no timeout
  proxyEnabled: boolean;
  /** 'none' (default), 'system' (the operating system's proxy) or 'custom' (proxyUrl). Older saves only have proxyEnabled. */
  proxyMode?: 'none' | 'system' | 'custom';
  proxyUrl: string;
  /** 'all' (default): every request; 'domains': only the hosts in proxyDomains. */
  proxyScope?: 'all' | 'domains';
  proxyDomains?: string; // comma-separated hosts the proxy is used for when proxyScope is 'domains'
  noProxy?: string; // comma-separated hosts that bypass the proxy
  proxyAuthEnabled: boolean;
  proxyUsername?: string;
  proxyPassword?: string;
  saveHistory: boolean;
  sendCookies?: boolean; // auto-attach cookies from the Cookie Jar (default false)
  shortcuts: {
    search: string;
    save: string;
    send: string;
    validate: string;
    validateResponse?: string;
    saveSnapshot?: string;
    addTest?: string;
    objectToJson?: string;
    moveTabLeft?: string;
    moveTabRight?: string;
    newTab?: string;
    closeTab?: string;
    nextTab?: string;
    prevTab?: string;
  };
  /** Most request tabs open at once (5-50); opening one more asks which to close. */
  maxOpenTabs?: number;
  /** Validate responses of WSDL-linked requests after every send (a request can override it). Off by default. */
  validateResponses?: boolean;
  /** Picking a text variable from the {{ list in a JSON body puts quotes around it. On unless turned off. */
  quoteTextVariables?: boolean;
  collectionSort?: Record<string, CollectionSort>; // per workspace id
  /** Favorite collection ids per workspace id (the key keeps its old name, so collections pinned before are favorites). */
  pinnedCollections?: Record<string, string[]>;
  /** Favorite request ids per workspace id. */
  favoriteRequests?: Record<string, string[]>;
  /** Watch panel: the watched variables per workspace id. Names and sources only, never values. */
  watchedVariables?: Record<string, WatchItem[]>;
}

export type CollectionSort = 'manual' | 'created' | 'updated' | 'name';

interface SettingsStore {
  settings: GlobalSettings;
  updateSettings: (settings: Partial<GlobalSettings>) => void;
  /** Counts the changes the server has accepted, for the "Saved" sign. */
  savedAt: number;
  setSettings: (settings: GlobalSettings) => void;
}

/** A proxy URL must be absolute http(s)://host[:port] (P3.2). */
export const isValidProxyUrl = (value: string): boolean => {
  try {
    const u = new URL(value.trim());
    return (u.protocol === 'http:' || u.protocol === 'https:') && !!u.hostname;
  } catch {
    return false;
  }
};

export const proxyModeOf = (s: Pick<GlobalSettings, 'proxyEnabled' | 'proxyMode'>): 'none' | 'system' | 'custom' =>
  s.proxyMode ?? (s.proxyEnabled ? 'custom' : 'none');

export const getLocalProxyConfig = () => {
  const settings = useSettingsStore.getState().settings;
  const mode = proxyModeOf(settings);
  if (mode === 'none') return undefined;
  if (mode === 'custom' && (!settings.proxyUrl || !isValidProxyUrl(settings.proxyUrl))) return undefined;
  return {
    // 'system': the transport asks the operating system which proxy to use (the desktop app does; a browser already does).
    ...(mode === 'system' ? { system: true } : { url: settings.proxyUrl.trim() }),
    noProxy: settings.noProxy,
    domains: settings.proxyScope === 'domains' ? settings.proxyDomains || '' : undefined,
    authEnabled: settings.proxyAuthEnabled,
    username: settings.proxyUsername,
    password: settings.proxyPassword,
  };
};

export const DEFAULT_MAX_OPEN_TABS = 20;
/** The tab limit in force: the user's setting, kept within 5-50 (the server enforces the same range). */
export const getMaxOpenTabs = (): number => {
  const n = Math.trunc(Number(useSettingsStore.getState().settings.maxOpenTabs ?? DEFAULT_MAX_OPEN_TABS));
  return Number.isFinite(n) ? Math.min(Math.max(n, 5), 50) : DEFAULT_MAX_OPEN_TABS;
};

// Saves go out one at a time, each carrying the latest full settings, so a slow earlier PUT can't land last and overwrite a newer one.
let saveChain: Promise<unknown> = Promise.resolve();

export const useSettingsStore = create<SettingsStore>()(
  persist(
    (set) => ({
      settings: {
        followRedirects: true,
        verifySsl: false,
        encodeUrl: true,
        timeout: 0,
        proxyEnabled: false,
        proxyMode: 'none',
        proxyUrl: 'http://127.0.0.1:8080',
        proxyScope: 'all',
        proxyDomains: '',
        noProxy: '',
        proxyAuthEnabled: false,
        proxyUsername: '',
        proxyPassword: '',
        saveHistory: true,
        sendCookies: false,
        shortcuts: {
          search: 'ctrl+k',
          save: 'ctrl+s',
          send: 'ctrl+enter',
          validate: 'alt+shift+enter',
          validateResponse: 'alt+shift+r',
          saveSnapshot: 'alt+shift+s',
          objectToJson: 'alt+shift+j',
          moveTabLeft: 'alt+shift+pageup',
          moveTabRight: 'alt+shift+pagedown',
          newTab: 'alt+shift+n',
          closeTab: 'alt+shift+w',
          nextTab: 'alt+pagedown',
          prevTab: 'alt+pageup',
        },
        maxOpenTabs: DEFAULT_MAX_OPEN_TABS,
      },
      savedAt: 0,
      setSettings: (settings) => set((state) => ({ settings: { ...state.settings, ...settings } })),
      updateSettings: (newSettings) => set((state) => {
        const next = { ...state.settings, ...newSettings };
        // Timeout is a whole number of ms in 0..1h; the server enforces the same range (P2.2).
        if ('timeout' in newSettings) {
          const t = Math.trunc(Number(next.timeout));
          next.timeout = Number.isFinite(t) ? Math.min(Math.max(t, 0), 3600000) : 0;
        }
        const previous = state.settings;
        saveChain = saveChain.then(() => api.put('/auth/settings', useSettingsStore.getState().settings)).then(() => useSettingsStore.setState((s) => ({ savedAt: s.savedAt + 1 }))).catch((err) => {
          console.error(err);
          // Don't leave the UI looking saved when the server rejected / never got it (P2.4):
          // roll back just the keys this call changed and tell the user.
          const rollback: Record<string, unknown> = {};
          for (const k of Object.keys(newSettings)) rollback[k] = (previous as any)[k];
          useSettingsStore.setState((s) => ({ settings: { ...s.settings, ...rollback } }));
          useToastStore.getState().addToast('error', err?.response?.data?.message || 'Failed to save settings - the change was not saved');
        });
        return { settings: next };
      }),
    }),
    { 
      name: 'reqspace-global-settings',
      storage: createJSONStorage(() => userScopedStorage),
      // Older persisted states lack newer keys (e.g. saveHistory, timeout); a
      // shallow merge would replace the defaults object and leave them undefined.
      merge: (persisted: any, current) => ({
        ...current,
        settings: { ...current.settings, ...(persisted?.settings || {}) },
      }),
      partialize: (state) => {
        const { proxyPassword, ...safeSettings } = state.settings;
        return { settings: safeSettings } as any;
      }
    }
  )
);

onUserScopeChange((prev) => {
  if (prev) useSettingsStore.setState(useSettingsStore.getInitialState(), true);
  void useSettingsStore.persist.rehydrate();
});

/** Favorites are personal: per user (the settings) and per workspace. */
export type FavoriteKind = 'collection' | 'request';
const favKey = (kind: FavoriteKind): 'pinnedCollections' | 'favoriteRequests' => (kind === 'collection' ? 'pinnedCollections' : 'favoriteRequests');

/** The favorite ids of a kind in a workspace. */
export const useFavoriteIds = (kind: FavoriteKind, workspaceId?: string | null): string[] => {
  const ids = useSettingsStore((st) => (workspaceId ? st.settings[favKey(kind)]?.[workspaceId] : undefined));
  return ids ?? NO_IDS;
};
const NO_IDS: string[] = [];

export const toggleFavorite = (kind: FavoriteKind, workspaceId: string | null | undefined, id: string) => {
  if (!workspaceId) return;
  const key = favKey(kind);
  const map = useSettingsStore.getState().settings[key] ?? {};
  const ids = map[workspaceId] ?? [];
  const next = ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id];
  useSettingsStore.getState().updateSettings({ [key]: { ...map, [workspaceId]: next } });
};
