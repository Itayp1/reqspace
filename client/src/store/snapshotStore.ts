import { fileVariables } from '../utils/variables';
import { create } from 'zustand';
import api from '../api/axios';
import { useAuthStore } from './authStore';
import { useCollectionStore } from './collectionStore';
import { useEnvironmentStore } from './environmentStore';
import { resolveAllVariables, resolveWithSource } from '../utils/variables';
import { toRequestPayload } from '../utils/requestPayload';
import type { ActiveRequest, ResponseData } from './requestStore';

/** Snapshots ("Save to request"): a saved request + response under a request, listed in the tree. */
export interface SnapshotSummary {
  _id: string; id: string; requestId: string; collectionId: string;
  name: string; description: string | null; status: number; statusText: string | null;
  isSample: boolean; secretsIncluded: boolean; bodyTruncated: boolean; binary: boolean;
  responseTime: number; responseSize: number;
  createdBy: string; createdByName: string | null; createdAt: string; updatedAt: string;
}

export interface SnapshotRecord extends SnapshotSummary {
  request: { method: string; url: string; resolvedUrl?: string; params?: any[]; headers?: any[]; auth?: any; body?: any };
  response: { status: number; statusText: string | null; headers: Record<string, string | string[]>; body: string | null; responseTime: number; size: number; bodyTruncated: boolean; binary: boolean };
}

export const SNAPSHOT_MASK = '••••••';
export const MAX_SNAPSHOT_BODY_BYTES = 512 * 1024;

interface State {
  workspaceId: string | null;
  byId: Record<string, SnapshotSummary>;
  load: (workspaceId: string) => Promise<void>;
  upsert: (s: SnapshotSummary) => void;
  remove: (id: string) => void;
  removeForRequest: (requestId: string) => void;
}

export const useSnapshotStore = create<State>((set, get) => ({
  workspaceId: null,
  byId: {},
  load: async (workspaceId) => {
    set({ workspaceId, byId: get().workspaceId === workspaceId ? get().byId : {} });
    try {
      const res = await api.get(`/workspaces/${workspaceId}/snapshots`);
      if (get().workspaceId !== workspaceId) return;
      set({ byId: Object.fromEntries((res.data as SnapshotSummary[]).map((s) => [s._id, s])) });
    } catch { /* the tree simply shows no snapshots */ }
  },
  upsert: (s) => set((st) => ({ byId: { ...st.byId, [s._id]: { ...st.byId[s._id], ...s } } })),
  remove: (id) => set((st) => { const { [id]: _gone, ...rest } = st.byId; return { byId: rest }; }),
  removeForRequest: (requestId) => set((st) => ({ byId: Object.fromEntries(Object.entries(st.byId).filter(([, s]) => s.requestId !== requestId)) })),
}));

/** Newest first. */
export const snapshotsOf = (byId: Record<string, SnapshotSummary>, requestId: string) =>
  Object.values(byId).filter((s) => s.requestId === requestId).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));

// Reload whenever the active workspace changes.
let lastWs: string | null = null;
useAuthStore.subscribe((st) => {
  const id = st.activeWorkspace?._id ?? null;
  if (id === lastWs) return;
  lastWs = id;
  if (id) void useSnapshotStore.getState().load(id);
  else useSnapshotStore.setState({ workspaceId: null, byId: {} });
});

/** `{{vars}}` resolved, except secret ones (they stay written as `{{name}}`). */
export function resolveNonSecret(text: string, collectionId?: string, url = false): string {
  const col = collectionId ? (useCollectionStore.getState().collections.find((c) => c._id === collectionId) as any) : null;
  const colSecret = new Set<string>((col?.variables ?? []).filter((v: any) => v.type === 'secret' || v.isSecret).map((v: any) => v.key));
  // keep applies at every nesting level, so a secret inside another variable's value stays {{name}} too.
  return resolveAllVariables(text || '', collectionId, undefined, undefined, { url, keep: (n) => colSecret.has(n) || !!resolveWithSource(n, collectionId)[0]?.secret });
}

const byteLength = (s: string) => new Blob([s]).size;

/** Cuts a body to the 512 KB a snapshot keeps (the server enforces it too). */
function capBody(body: string): string {
  if (byteLength(body) <= MAX_SNAPSHOT_BODY_BYTES) return body;
  let lo = 0, hi = body.length;
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (byteLength(body.slice(0, mid)) <= MAX_SNAPSHOT_BODY_BYTES) lo = mid; else hi = mid - 1; }
  return body.slice(0, lo);
}

/** Values of the secret variables in scope (collection, environment, globals, profile) with their names, longest first. */
function secretValues(collectionId?: string): [string, string][] {
  const out = new Map<string, string>();
  const add = (vars: any[] | undefined) => {
    for (const v of vars ?? []) {
      if (!v?.key || !(v.type === 'secret' || v.isSecret)) continue;
      // Very short values ("1", "on") would replace ordinary text.
      for (const x of [v.value, v.currentValue, v.initialValue]) if (typeof x === 'string' && x.length >= 4 && !out.has(x)) out.set(x, v.key);
    }
  };
  const col = collectionId ? (useCollectionStore.getState().collections.find((c) => c._id === collectionId) as any) : null;
  const { environments, activeEnvironmentId, globalEnvironment, userProfileVariables } = useEnvironmentStore.getState();
  add(col?.variables);
  add(userProfileVariables as any[]);
  add(environments.find((e) => e._id === activeEnvironmentId)?.variables as any[]);
  add(globalEnvironment?.variables as any[]);
  return [...out].sort((a, b) => b[0].length - a[0].length);
}

/** Every string in `v` with secret variable values written back as `{{name}}`. */
function maskSecretValues<T>(v: T, secrets: [string, string][]): T {
  if (!secrets.length) return v;
  if (typeof v === 'string') return secrets.reduce((s, [value, name]) => s.split(value).join(`{{${name}}}`), v as string) as any;
  if (Array.isArray(v)) return v.map((x) => maskSecretValues(x, secrets)) as any;
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, maskSecretValues(x, secrets)])) as any;
  return v;
}

/** Saves the request as written and its response under the request. */
export async function saveSnapshot(req: ActiveRequest, res: ResponseData, opts: { name: string; description?: string; includeSecrets: boolean; isSample?: boolean }): Promise<SnapshotRecord> {
  let p: any = toRequestPayload(req as any);
  // Without "Include secret values", a secret variable's value written out in the URL, a header or the body is saved as {{name}}.
  if (!opts.includeSecrets) p = { ...p, ...maskSecretValues({ url: p.url, params: p.params, headers: p.headers, auth: p.auth, body: p.body }, secretValues(req.collectionId)) };
  // A file that came from a variable: the saved response keeps the exact file that was sent (name, size, sha256).
  const files = fileVariables(req.collectionId);
  const sent = (e: any, nameField: 'value' | 'filename') => { const f = e?.var ? files.get(e.var) : undefined; return f ? { ...e, [nameField]: f.name, size: f.size, ...(f.sha256 ? { sha256: f.sha256 } : {}) } : e; };
  if (p.body?.formData) p = { ...p, body: { ...p.body, formData: p.body.formData.map((i: any) => sent(i, 'value')) } };
  if (p.body?.binary) p = { ...p, body: { ...p.body, binary: sent(p.body.binary, 'filename') } };
  const body = res.isBase64 ? '' : capBody(String(res.body ?? ''));
  const headers: Record<string, string | string[]> = {};
  for (const [k, v] of Object.entries(res.headers || {})) headers[k] = Array.isArray(v) ? v.map(String) : String(v);
  const created = await api.post(`/requests/${req._id}/snapshots`, {
    name: opts.name, ...(opts.description ? { description: opts.description } : {}), includeSecrets: opts.includeSecrets, isSample: !!opts.isSample,
    request: { method: p.method, url: p.url, resolvedUrl: resolveNonSecret(p.url, req.collectionId, true), params: p.params, headers: p.headers, auth: p.auth, body: p.body },
    response: { status: res.status, statusText: res.statusText || '', headers, body, isBase64: !!res.isBase64, responseTime: Math.max(0, res.responseTime || 0), size: Math.max(0, res.size || 0) },
  });
  useSnapshotStore.getState().upsert(created.data);
  return created.data;
}
