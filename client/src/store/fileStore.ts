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
export interface LocalFile { file: File; state: SaveState; progress: number; sha256?: string }
export interface FileLimits { usedBytes: number; quotaBytes: number; maxFileBytes: number; maxFilesPerRequest: number }

export const DEFAULT_LIMITS: FileLimits = { usedBytes: 0, quotaBytes: 200 * 1024 * 1024, maxFileBytes: 1024 * 1024, maxFilesPerRequest: 5 };

interface FileState {
  local: Record<string, LocalFile>;
  limits: FileLimits;
  quotaRefused: boolean;
  loadLimits: () => Promise<void>;
}

const workspaceId = () => useAuthStore.getState().activeWorkspace?._id;

export const useFileStore = create<FileState>((set) => ({
  local: {},
  limits: DEFAULT_LIMITS,
  quotaRefused: false,
  loadLimits: async () => {
    const ws = workspaceId();
    if (!ws) return;
    try { set({ limits: (await api.get(`/workspaces/${ws}/files`)).data }); } catch { /* the defaults stay */ }
  },
}));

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
    patch(id, { state: quota ? 'quota' : 'failed' });
    if (quota) useFileStore.setState({ quotaRefused: true });
  }).finally(() => { uploads.delete(run); });
  uploads.add(run);
  return run;
}

export const retryUpload = (id: string) => upload(id);

/**
 * Takes a picked or dropped file. `savedElsewhere` is how many other files of this request are saved.
 * Small files are hashed and uploaded right away; the rest stay in this tab only.
 */
export async function attachFile(file: File, savedElsewhere: number): Promise<FileRef> {
  const { limits } = useFileStore.getState();
  const fileId = Math.random().toString(36).slice(2) + Date.now().toString(36);
  const state: SaveState = file.size > limits.maxFileBytes ? 'toobig' : savedElsewhere >= limits.maxFilesPerRequest ? 'limit' : 'uploading';
  const sha256 = state === 'uploading' ? await sha256Hex(file) : undefined;
  useFileStore.setState((s) => ({ local: { ...s.local, [fileId]: { file, state, progress: 0, sha256 } } }));
  if (sha256) void upload(fileId);
  return { fileId, sha256, size: file.size, contentType: file.type || 'application/octet-stream' };
}

/** The saved copy's hash, unless the server refused this file or never got it. */
export function savedHash(ref: FileRef): string | undefined {
  const entry = ref.fileId ? useFileStore.getState().local[ref.fileId] : undefined;
  if (entry) return entry.state === 'quota' || entry.state === 'failed' ? undefined : ref.sha256;
  // Picked in this tab before a reload (only such refs have a fileId) and never confirmed.
  return ref.fileId && pending().includes(`${workspaceId()}/${ref.sha256}`) ? undefined : ref.sha256;
}

const downloaded = new Map<string, Blob>();

/** The bytes to send or download: this tab's file, else the saved copy. null = it has to be picked again. */
export async function fileBytes(ref: FileRef): Promise<Blob | null> {
  const entry = ref.fileId ? useFileStore.getState().local[ref.fileId] : undefined;
  if (entry) return entry.file;
  const ws = workspaceId();
  const hash = savedHash(ref);
  if (!hash || !ws) return null;
  const key = `${ws}/${hash}`;
  let blob = downloaded.get(key);
  if (!blob) {
    const data = (await api.get(`/workspaces/${ws}/files/${hash}`, { responseType: 'blob' })).data as Blob;
    blob = data.slice(0, data.size, ref.contentType || 'application/octet-stream');
    downloaded.set(key, blob);
  }
  return blob;
}

export const hasFile = (ref: FileRef) => !!(savedHash(ref) || (ref.fileId && useFileStore.getState().local[ref.fileId]));
