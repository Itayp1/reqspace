import { create } from 'zustand';
import api from '../api/axios';
import { useAuthStore } from './authStore';
import { sha256Hex } from '../utils/sha256';

/**
 * Files attached to requests (form-data rows and the binary body). A request row only holds
 * `fileId` (the file picked in this tab, kept here and gone on reload) and `sha256` (the copy saved
 * on the server), so undo, duplicate and the persisted tabs can carry it as plain JSON.
 */
export interface FileRef {
  fileId?: string;
  sha256?: string;
  size?: number;
  contentType?: string;
}

export type SaveState = 'uploading' | 'saved' | 'toobig' | 'limit' | 'quota' | 'failed';
export interface LocalFile { file: File; state: SaveState; progress: number; sha256?: string; /** The storage was full: the file is this temporary variable now. */ temp?: string }
export interface FileLimits { usedBytes: number; quotaBytes: number; maxFileBytes: number; maxVariableBytes: number; maxFilesPerRequest: number }

export const DEFAULT_LIMITS: FileLimits = { usedBytes: 0, quotaBytes: 200 * 1024 * 1024, maxFileBytes: 1024 * 1024, maxVariableBytes: 6144 * 1024, maxFilesPerRequest: 5 };

/**
 * A temporary file variable `{{temp.<name>}}`: the picked File itself (never a copy), kept by this window only.
 * Not uploaded, not stored, gone on reload. A pasted base64 has no file behind it: its bytes are held as a Blob.
 */
export interface TempFile { file: File | Blob; name: string; size: number; contentType: string; mode: 'base64' | 'asis' }

interface FileState {
  /** Temporary file variables of this window, by full name (`temp.invoice`). */
  temp: Record<string, TempFile>;
  local: Record<string, LocalFile>;
  limits: FileLimits;
  quotaRefused: boolean;
  loadLimits: () => Promise<void>;
}

const workspaceId = () => useAuthStore.getState().activeWorkspace?._id;

export const useFileStore = create<FileState>((set) => ({
  temp: {},
  local: {},
  limits: DEFAULT_LIMITS,
  quotaRefused: false,
  loadLimits: async () => {
    const ws = workspaceId();
    // A limited member may not read it (403 and a red toast): the defaults stay.
    if (!ws || useAuthStore.getState().activeWorkspace?.myRole === 'limited') return;
    try { set({ limits: { ...DEFAULT_LIMITS, ...(await api.get(`/workspaces/${ws}/files`)).data } }); } catch { /* the defaults stay */ }
  },
}));

const stemOf = (fileName: string) => {
  const stem = fileName.replace(/\.[^.]+$/, '').replace(/[^A-Za-z0-9]+(.)?/g, (_, c) => (c ? c.toUpperCase() : ''));
  return stem.replace(/^[A-Z]/, (c) => c.toLowerCase()) || 'file';
};
const isText = (type: string) => /^(text\/|application\/(xml|json|soap\+xml|javascript|x-www-form-urlencoded))/.test(type);

/** The temporary variable that already holds this very file object, if any. */
export const tempOfFile = (file: Blob) => Object.entries(useFileStore.getState().temp).find(([, t]) => t.file === file)?.[0];

/** Keeps `file` for now as `{{temp.<name>}}` and returns that full name. `name` (without the prefix) defaults to the file's. */
export function addTemp(file: File | Blob, fileName: string, opts: { name?: string; mode?: 'base64' | 'asis' } = {}): string {
  const { temp } = useFileStore.getState();
  const base = `temp.${opts.name || stemOf(fileName)}`;
  let key = base;
  if (!opts.name) for (let n = 2; temp[key]; n++) key = `${base}${n}`;
  const contentType = file.type || 'application/octet-stream';
  useFileStore.setState((s) => ({ temp: { ...s.temp, [key]: { file, name: fileName, size: file.size, contentType, mode: opts.mode ?? (isText(contentType) ? 'asis' : 'base64') } } }));
  return key;
}
/** Swaps in another file for a temporary variable (the same name and text-body mode). */
export const replaceTemp = (key: string, file: File) => useFileStore.setState((s) => (s.temp[key] ? { temp: { ...s.temp, [key]: { ...s.temp[key], file, name: file.name, size: file.size, contentType: file.type || 'application/octet-stream' } } } : s));
export const removeTemp = (key: string) => useFileStore.setState((s) => { const { [key]: _gone, ...temp } = s.temp; return { temp }; });

// Logout (or another user) clears the window's temporary files.
let tempUser: string | undefined;
useAuthStore.subscribe?.((st) => { // (a test double of the store has no subscribe)
  const id = (st as any).user?.id as string | undefined;
  if (id !== tempUser && tempUser !== undefined) useFileStore.setState({ temp: {} });
  tempUser = id;
});

const patch = (id: string, p: Partial<LocalFile>) =>
  useFileStore.setState((s) => (s.local[id] ? { local: { ...s.local, [id]: { ...s.local[id], ...p } } } : s));

// Uploads the server has not confirmed, kept across reloads: the persisted tab still has their sha256.
const PENDING_KEY = 'reqspace-pending-uploads';
const pending = (): string[] => { try { return JSON.parse(localStorage.getItem(PENDING_KEY) || '[]'); } catch { return []; } };
const setPending = (key: string, on: boolean) =>
  localStorage.setItem(PENDING_KEY, JSON.stringify([...pending().filter((k) => k !== key), ...(on ? [key] : [])]));

const uploads = new Set<Promise<void>>();
/** Save waits for these, so the saved request never points at a file the server does not have yet. */
export const waitForUploads = () => Promise.all([...uploads]);

function upload(id: string): Promise<void> {
  const entry = useFileStore.getState().local[id];
  const ws = workspaceId();
  if (!entry?.sha256 || !ws) return Promise.resolve();
  patch(id, { state: 'uploading', progress: 0 });
  const key = `${ws}/${entry.sha256}`;
  setPending(key, true);
  const run = api.put(`/workspaces/${ws}/files/${entry.sha256}`, entry.file, {
    headers: { 'Content-Type': 'application/octet-stream', 'X-File-Type': entry.file.type || 'application/octet-stream' },
    onUploadProgress: (e) => patch(id, { progress: Math.min(99, Math.round((e.loaded / (e.total || entry.file.size || 1)) * 100)) }),
  }).then((res) => {
    setPending(key, false);
    patch(id, { state: 'saved', progress: 100 });
    useFileStore.setState((s) => ({ limits: { ...s.limits, usedBytes: res.data?.usedBytes ?? s.limits.usedBytes } }));
  }).catch((err) => {
    const quota = err?.response?.data?.code === 'FILES_QUOTA';
    // The request cannot keep it: it becomes a temporary file of this window (the row takes the name).
    patch(id, quota ? { state: 'quota', temp: tempOfFile(entry.file) ?? addTemp(entry.file, entry.file.name) } : { state: 'failed' });
    if (quota) useFileStore.setState({ quotaRefused: true });
  }).finally(() => { uploads.delete(run); });
  uploads.add(run);
  return run;
}

export const retryUpload = (id: string) => upload(id);

/**
 * Takes a picked or dropped file. `savedElsewhere` is how many other files of this request are saved.
 * Small files are hashed and uploaded right away. A file the request cannot keep (too big, a sixth file) becomes
 * a temporary file variable of this window: the result is then `{ var: 'temp.<name>' }`.
 */
export async function attachFile(file: File, savedElsewhere: number): Promise<FileRef & { var?: string }> {
  const { limits } = useFileStore.getState();
  if (file.size > limits.maxFileBytes || savedElsewhere >= limits.maxFilesPerRequest) return { var: tempOfFile(file) ?? addTemp(file, file.name) };
  const fileId = Math.random().toString(36).slice(2) + Date.now().toString(36);
  const sha256 = await sha256Hex(file);
  useFileStore.setState((s) => ({ local: { ...s.local, [fileId]: { file, state: 'uploading', progress: 0, sha256 } } }));
  void upload(fileId);
  return { fileId, sha256, size: file.size, contentType: file.type || 'application/octet-stream' };
}

/** The saved copy's hash, unless the server refused this file or never got it. */
export function savedHash(ref: FileRef): string | undefined {
  const entry = ref.fileId ? useFileStore.getState().local[ref.fileId] : undefined;
  if (entry) return entry.state === 'quota' || entry.state === 'failed' ? undefined : ref.sha256;
  // Picked in this tab before a reload (only such refs have a fileId) and never confirmed.
  return ref.fileId && pending().includes(`${workspaceId()}/${ref.sha256}`) ? undefined : ref.sha256;
}

/** Downloaded bytes by `workspaceId/sha256`, least recently used out past 64 MB (the browser HTTP cache keeps the rest). */
export const BYTE_CACHE_MAX = 64 * 1024 * 1024;
const downloaded = new Map<string, Blob>();
let downloadedBytes = 0;
function cacheGet(key: string): Blob | undefined {
  const blob = downloaded.get(key);
  if (blob) { downloaded.delete(key); downloaded.set(key, blob); } // most recently used last
  return blob;
}
function cachePut(key: string, blob: Blob) {
  downloadedBytes += blob.size - (downloaded.get(key)?.size ?? 0);
  downloaded.delete(key);
  downloaded.set(key, blob);
  for (const [k, b] of downloaded) {
    if (downloadedBytes <= BYTE_CACHE_MAX || k === key) break;
    downloaded.delete(k);
    downloadedBytes -= b.size;
  }
}
/** For tests: what the cache holds now. */
export const byteCacheKeys = () => [...downloaded.keys()];

/** The bytes to send or download: this tab's file, else the saved copy. null = it has to be picked again. */
export async function fileBytes(ref: FileRef): Promise<Blob | null> {
  const entry = ref.fileId ? useFileStore.getState().local[ref.fileId] : undefined;
  if (entry) return entry.file;
  const ws = workspaceId();
  const hash = savedHash(ref);
  if (!hash || !ws) return null;
  const key = `${ws}/${hash}`;
  let blob = cacheGet(key);
  if (!blob) {
    const data = (await api.get(`/workspaces/${ws}/files/${hash}`, { responseType: 'blob' })).data as Blob;
    blob = data.slice(0, data.size, ref.contentType || 'application/octet-stream');
    cachePut(key, blob);
  }
  return blob;
}

/** Stores the bytes of a file variable and returns their sha256. `known` = hashes already stored (no upload). */
export async function uploadVariableFile(file: Blob, known: (sha256: string) => boolean, onProgress: (percent: number) => void): Promise<string> {
  const ws = workspaceId();
  const sha256 = await sha256Hex(file);
  if (!known(sha256)) {
    const res = await api.put(`/workspaces/${ws}/files/${sha256}`, file, {
      headers: { 'Content-Type': 'application/octet-stream', 'X-File-Type': file.type || 'application/octet-stream' },
      onUploadProgress: (e) => onProgress(Math.min(99, Math.round((e.loaded / (e.total || file.size || 1)) * 100))),
    });
    useFileStore.setState((s) => ({ limits: { ...s.limits, usedBytes: res.data?.usedBytes ?? s.limits.usedBytes } }));
  }
  cachePut(`${ws}/${sha256}`, file);
  return sha256;
}

export const hasFile = (ref: FileRef) => !!(savedHash(ref) || (ref.fileId && useFileStore.getState().local[ref.fileId]));
