import { create } from 'zustand';
import { useToastStore } from '../store/toastStore';

/**
 * What the guest's browser storage is doing: protected or not, how full, and whether this tab is out of date.
 * Everything here is read by the notice bar, the Local data tab and the "reqSpace was updated" dialog.
 */
export type BrowserKind = 'private' | 'safari' | 'other';
export interface LocalStorageInfo {
  /** `navigator.storage.persisted()`: null until it has been asked. */
  persisted: boolean | null;
  used: number;
  quota: number;
  browser: BrowserKind;
  /** The database is newer than this tab's code (or another tab upgraded it): the tab must reload. */
  outdated: boolean;
}

export const useLocalStorageInfo = create<LocalStorageInfo>(() => ({ persisted: null, used: 0, quota: 0, browser: 'other', outdated: false }));
export const markOutdated = () => useLocalStorageInfo.setState({ outdated: true });

/** 90% of the browser's quota: the "almost full" warning. */
export const FULL_RATIO = 0.9;
export const usedRatio = (i: Pick<LocalStorageInfo, 'used' | 'quota'>) => (i.quota ? i.used / i.quota : 0);

/**
 * Safari (every iOS browser is Safari underneath) deletes script-written data after 7 days without a visit.
 * A private window is guessed from its small quota: browsers give no direct answer.
 */
export function detectBrowser(quota: number, ua = navigator.userAgent): BrowserKind {
  if (quota > 0 && quota < 150 * 1024 * 1024) return 'private';
  const safari = /Safari\//.test(ua) && !/Chrome\/|Chromium\/|CriOS|FxiOS|Edg\/|Android/.test(ua);
  return safari || /iPhone|iPad|iPod/.test(ua) ? 'safari' : 'other';
}

export async function refreshStorageInfo(): Promise<void> {
  const s = navigator.storage;
  if (!s?.estimate) return;
  try {
    const [{ usage = 0, quota = 0 }, persisted] = await Promise.all([s.estimate(), s.persisted?.() ?? Promise.resolve(false)]);
    useLocalStorageInfo.setState({ used: usage, quota, persisted, browser: detectBrowser(quota) });
  } catch { /* estimate unavailable: the panel shows what it has */ }
}

/** Asks the browser to keep the data (no pop-up in most browsers: it decides on its own signals). Returns the answer. */
export async function askPersist(): Promise<boolean> {
  let granted = false;
  try { granted = (await navigator.storage?.persist?.()) ?? false; } catch { /* refused */ }
  useLocalStorageInfo.setState({ persisted: granted });
  return granted;
}

let asked = false;
const CHANNEL = 'reqspace-local';
let channel: BroadcastChannel | null = null;
const bc = () => (channel ??= typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel(CHANNEL));

/** After a guest write: ask the browser to protect the data (once), refresh the meter, and tell the other tabs. */
export function afterGuestWrite(): void {
  if (!asked) { asked = true; void askPersist().then(refreshStorageInfo); } else void refreshStorageInfo();
  bc()?.postMessage('changed');
}

/** Other tabs of this browser changed the data: `onChange` reloads what is on screen. Returns the unsubscribe. */
export function onOtherTabChange(onChange: () => void): () => void {
  const c = bc();
  if (!c) return () => {};
  let timer: ReturnType<typeof setTimeout> | undefined;
  const h = () => { clearTimeout(timer); timer = setTimeout(onChange, 150); };
  c.addEventListener('message', h);
  return () => { clearTimeout(timer); c.removeEventListener('message', h); };
}

/** A write the browser refused (storage full, or any IndexedDB error): the change is not saved, and the guest is told. */
export function reportSaveFailure(what: string): void {
  useToastStore.getState().addToast('error', 'Browser storage is full. Export a backup and clear old history, or save to an account.',
    { label: 'Open Local data', testId: 'toast-open-local', run: () => window.dispatchEvent(new CustomEvent('open-settings', { detail: { tab: 'local' } })) },
    `Couldn't save "${what}"`);
}

/** A database newer than this code cannot be opened: Dexie says VersionError, or DatabaseClosedError after a `versionchange`. */
export const isVersionProblem = (err: unknown) => ['VersionError', 'DatabaseClosedError'].includes((err as any)?.name);

/**
 * How long a dismissed notice stays dismissed: "first" for good, "safari" for 7 days (localStorage), "full" until the next
 * browser session and "private" for that window only (sessionStorage). "Delete local data" forgets them all.
 */
const DISMISS_KEY = 'reqspace-notice-dismissed';
const SESSION_KINDS = ['full', 'private'];
const SAFARI_REMINDER_MS = 7 * 24 * 3600 * 1000;
const readDismissed = (area: Storage): Record<string, number> => {
  try {
    const v = JSON.parse(area.getItem(DISMISS_KEY) || '{}');
    // Older builds kept a plain list of kinds, all permanent.
    return Array.isArray(v) ? Object.fromEntries(v.map((k) => [k, Date.now()])) : v && typeof v === 'object' ? v : {};
  } catch { return {}; }
};
export const dismissedNotices = (): string[] => {
  const now = Date.now();
  const saved = readDismissed(localStorage);
  const local = Object.keys(saved).filter((k) => !SESSION_KINDS.includes(k) && (k !== 'safari' || now - saved[k] < SAFARI_REMINDER_MS));
  return [...local, ...Object.keys(readDismissed(sessionStorage)).filter((k) => SESSION_KINDS.includes(k))];
};
export const dismissNotice = (kind: string) => {
  try {
    const area = SESSION_KINDS.includes(kind) ? sessionStorage : localStorage;
    area.setItem(DISMISS_KEY, JSON.stringify({ ...readDismissed(area), [kind]: Date.now() }));
  } catch { /* locked down */ }
};
export const forgetDismissals = () => { try { localStorage.removeItem(DISMISS_KEY); sessionStorage.removeItem(DISMISS_KEY); } catch { /* locked down */ } };
