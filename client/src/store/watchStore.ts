import { create } from 'zustand';
import { useSettingsStore } from './settingsStore';
import { watchId, type WatchItem } from '../utils/watch';

// Below 1000 px the Watch panel is an overlay, like the sidebar, and always starts closed.
const narrow = typeof window === 'undefined' ? undefined : window.matchMedia?.('(max-width: 999px)');
export const WATCH_MIN = 240, WATCH_MAX = 480;
const clamp = (n: number) => Math.round(Math.min(WATCH_MAX, Math.max(WATCH_MIN, n)));
const read = (key: string) => { try { return localStorage.getItem(key); } catch { return null; } };
const write = (key: string, value: string) => { try { localStorage.setItem(key, value); } catch { /* not remembered */ } };

interface WatchStore {
  /** Open beside the request; remembered on this device. */
  open: boolean;
  /** Open over it on a narrow screen; not remembered. */
  over: boolean;
  narrow: boolean;
  width: number;
  setOpen: (on: boolean) => void;
  setWidth: (width: number) => void;
}

export const useWatchStore = create<WatchStore>((set, get) => ({
  open: read('watchOpen') === '1',
  over: false,
  narrow: !!narrow?.matches,
  width: clamp(Number(read('watchWidth')) || 300),
  setOpen: (on) => {
    if (get().narrow) { set({ over: on }); return; }
    set({ open: on });
    write('watchOpen', on ? '1' : '0');
  },
  setWidth: (width) => { set({ width: clamp(width) }); write('watchWidth', String(clamp(width))); },
}));
narrow?.addEventListener?.('change', () => useWatchStore.setState({ narrow: narrow.matches, over: false }));

export const isWatchOpen = (s: WatchStore) => (s.narrow ? s.over : s.open);

const NONE: WatchItem[] = [];
/** The watched variables of a workspace. Personal: they travel with the user's settings. */
export const useWatched = (workspaceId?: string): WatchItem[] => useSettingsStore((s) => (workspaceId ? s.settings.watchedVariables?.[workspaceId] : undefined)) ?? NONE;

export function setWatched(workspaceId: string, change: (list: WatchItem[]) => WatchItem[]) {
  const map = useSettingsStore.getState().settings.watchedVariables ?? {};
  const seen = new Set<string>();
  const list = change(map[workspaceId] ?? []).filter((it) => !seen.has(watchId(it)) && seen.add(watchId(it)));
  useSettingsStore.getState().updateSettings({ watchedVariables: { ...map, [workspaceId]: list } });
}
