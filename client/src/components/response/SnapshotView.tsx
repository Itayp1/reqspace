import { useEffect, useState } from 'react';
import { Camera, History, GitCompare, Loader2 } from 'lucide-react';
import api from '../../api/axios';
import { useRequestStore, type ActiveRequest } from '../../store/requestStore';
import { useCollectionStore } from '../../store/collectionStore';
import { useToastStore } from '../../store/toastStore';
import { useSnapshotStore, SNAPSHOT_MASK, type SnapshotRecord, type SnapshotSummary } from '../../store/snapshotStore';
import { toRequestPayload } from '../../utils/requestPayload';
import { useCanEdit, getMethodColor } from '../collection/CollectionExplorer';
import { ResponseViewer } from './ResponseViewer';

/** The full snapshot; fetched again when its summary changes (rename from another tab or user). */
export function useSnapshotRecord(id: string | undefined) {
  const summary = useSnapshotStore((s) => (id ? s.byId[id] : undefined));
  const [rec, setRec] = useState<SnapshotRecord | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!id) return;
    let live = true;
    api.get(`/snapshots/${id}`).then((r) => { if (live) { setRec(r.data); setError(null); } })
      .catch((e) => { if (live) setError(e?.response?.status === 404 ? 'This snapshot was deleted.' : 'The snapshot could not be loaded.'); });
    return () => { live = false; };
  }, [id, summary?.updatedAt]);
  return { rec: rec && summary ? { ...rec, ...summary } : rec, error };
}

/** The WSDL link of the request a snapshot belongs to (from the tree). */
const linkOf = (requestId: string): { id: string; operation: string } | undefined => {
  for (const list of Object.values(useCollectionStore.getState().requestsByFolder)) {
    if (!Array.isArray(list)) continue;
    const r = (list as any[]).find((x) => x._id === requestId);
    if (r) return r.settings?.schema;
  }
  return undefined;
};

/** `snap` with masked values (••••••) replaced by what `cur` holds at the same place (rows matched by key). */
function keepMasked(snap: any, cur: any): any {
  if (snap === SNAPSHOT_MASK) return typeof cur === 'string' ? cur : '';
  if (Array.isArray(snap)) {
    return snap.map((item, i) => {
      const other = Array.isArray(cur) ? (item && typeof item === 'object' && 'key' in item ? cur.find((c: any) => c?.key === item.key) : cur[i]) : undefined;
      return keepMasked(item, other);
    });
  }
  if (snap && typeof snap === 'object') {
    return Object.fromEntries(Object.entries(snap).map(([k, v]) => [k, keepMasked(v, cur && typeof cur === 'object' ? cur[k] : undefined)]));
  }
  return snap;
}

const openRequestTab = async (requestId: string): Promise<ActiveRequest | null> => {
  const rs = useRequestStore.getState();
  const tab = rs.tabs.find((t) => t._id === requestId && (t.tabType ?? 'request') === 'request');
  if (tab?.tabId) { rs.selectTab(tab.tabId); return useRequestStore.getState().activeRequest!; }
  const res = await api.get(`/requests/${requestId}`);
  // At the tab limit nothing is restored: the limit dialog decides first.
  if (!rs.setActiveRequest({ ...res.data, tabType: 'request', params: res.data.params || [], headers: res.data.headers || [], auth: res.data.auth || { type: 'none' }, body: res.data.body || { mode: 'none' } })) return null;
  return useRequestStore.getState().activeRequest!;
};

/** Puts the snapshot's request into the request's tab as unsaved changes; masked secrets keep the current values. */
export async function restoreSnapshot(id: string) {
  const toast = useToastStore.getState().addToast;
  try {
    const rec: SnapshotRecord = (await api.get(`/snapshots/${id}`)).data;
    const cur = await openRequestTab(rec.requestId);
    if (!cur) return;
    const q = rec.request;
    useRequestStore.getState().updateActiveRequest({
      method: q.method, url: q.url,
      params: keepMasked(q.params ?? [], cur.params), headers: keepMasked(q.headers ?? [], cur.headers),
      auth: keepMasked(q.auth ?? { type: 'none' }, cur.auth), body: keepMasked(q.body ?? { mode: 'none' }, cur.body),
    } as any);
    toast('success', `Restored "${rec.name}" as unsaved changes`);
  } catch (e: any) {
    toast('error', e?.response?.data?.message || 'The snapshot could not be restored');
  }
}

/** A new request next to the original, built from the snapshot's request (masked secrets: the original's values). */
export async function duplicateSnapshotAsRequest(id: string) {
  const toast = useToastStore.getState().addToast;
  try {
    const rec: SnapshotRecord = (await api.get(`/snapshots/${id}`)).data;
    const src = (await api.get(`/requests/${rec.requestId}`)).data;
    const q = rec.request;
    const merged = { ...src, method: q.method, url: q.url, params: keepMasked(q.params ?? [], src.params), headers: keepMasked(q.headers ?? [], src.headers), auth: keepMasked(q.auth ?? { type: 'none' }, src.auth), body: keepMasked(q.body ?? { mode: 'none' }, src.body) };
    const name = `${src.name} (${rec.name})`.slice(0, 200);
    const res = await api.post(`/collections/${src.collectionId}/requests`, { ...toRequestPayload({ ...merged, name }), folderId: src.folderId ?? null });
    useCollectionStore.getState().applyRequestUpserted(res.data);
    toast('success', `Created "${name}"`);
  } catch (e: any) {
    toast('error', e?.response?.data?.message || 'The request could not be created');
  }
}

export const openSnapshot = (s: Pick<SnapshotSummary, '_id' | 'name'> & { method?: string }) =>
  useRequestStore.getState().openSnapshotTab(s._id, s.name, s.method || 'GET');

// Same format as the WSDL tab's "Last refreshed" (GroupEditModal fmtWhen): Dec 10, 2026, 10:25 AM.
const fmtDate = (iso: string) => { try { return new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit' }); } catch { return iso; } };

/** Top half of a snapshot tab: banner and the request as it was sent (read-only). */
export function SnapshotRequestPane({ snapshotId }: { snapshotId: string }) {
  const { rec, error } = useSnapshotRecord(snapshotId);
  const canEdit = useCanEdit();
  if (error) return <div className="p-6 text-sm text-text-muted" role="status">{error}</div>;
  if (!rec) return <div className="p-6 text-sm text-text-muted flex items-center gap-2" role="status"><Loader2 size={14} className="animate-spin" aria-hidden="true" />Loading snapshot…</div>;
  const q = rec.request;
  const headers = (q.headers ?? []).filter((h: any) => h?.key);
  const params = (q.params ?? []).filter((p: any) => p?.key);
  const bodyText = q.body?.mode === 'raw' ? q.body.raw ?? '' : q.body?.mode && q.body.mode !== 'none' ? JSON.stringify(q.body[q.body.mode] ?? q.body, null, 2) : '';
  return (
    <div className="flex-1 flex flex-col min-h-0 overflow-auto">
      <div data-testid="snapshot-banner" role="note" className="flex flex-wrap items-start gap-3 px-4 py-2.5 border-b border-border bg-surface text-sm">
        <Camera size={16} className="mt-0.5 text-text-muted" aria-hidden="true" />
        <div className="flex-1 min-w-0">
          <div className="font-semibold truncate">{rec.name}{rec.isSample && <span className="ml-2 text-2xs font-mono px-1 rounded border border-dashed border-border text-text-muted">SAMPLE</span>}</div>
          <div className="text-xs text-text-muted">Saved {fmtDate(rec.createdAt)}{rec.createdByName ? ` by ${rec.createdByName}` : ''} · read-only{rec.secretsIncluded ? ' · includes secret values' : ''}</div>
          {rec.description && <p data-testid="snapshot-description" className="mt-1 text-xs whitespace-pre-wrap">{rec.description}</p>}
        </div>
        <div className="flex gap-2">
          {canEdit && (
            <button type="button" data-testid="snapshot-restore" onClick={() => void restoreSnapshot(rec._id)} title="Put this request into the request's tab as unsaved changes"
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-border hover:bg-hover text-xs"><History size={13} aria-hidden="true" />Restore</button>
          )}
          <button type="button" data-testid="snapshot-compare" disabled title="Compare with the current response (coming later)"
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-border text-xs opacity-50 cursor-not-allowed"><GitCompare size={13} aria-hidden="true" />Compare</button>
        </div>
      </div>
      <div className="p-4 flex flex-col gap-3 text-sm">
        <div className="flex items-center gap-2 font-mono text-xs min-w-0">
          <span className={`font-bold ${getMethodColor(q.method)}`}>{q.method}</span>
          <span data-testid="snapshot-request-url" className="truncate" title={q.url}>{q.url}</span>
        </div>
        {q.resolvedUrl && q.resolvedUrl !== q.url && (
          <div className="text-xs text-text-muted font-mono truncate" title={q.resolvedUrl}>Resolved: <span data-testid="snapshot-request-resolved-url">{q.resolvedUrl}</span></div>
        )}
        {params.length > 0 && (
          <table className="text-xs font-mono border border-border rounded w-full"><tbody>
            {params.map((p: any, i: number) => <tr key={i} className="border-b border-border/60"><td className="px-2 py-1 w-1/3">{p.key}</td><td className="px-2 py-1 break-all">{p.value}</td></tr>)}
          </tbody></table>
        )}
        <div>
          <h3 className="text-xs font-semibold text-text-muted mb-1">Headers</h3>
          <table data-testid="snapshot-request-headers" className="text-xs font-mono border border-border rounded w-full"><tbody>
            {headers.length === 0 && <tr><td className="px-2 py-1 text-text-muted">No headers</td></tr>}
            {headers.map((h: any, i: number) => <tr key={i} className="border-b border-border/60"><td className="px-2 py-1 w-1/3">{h.key}</td><td className="px-2 py-1 break-all">{h.value}</td></tr>)}
          </tbody></table>
        </div>
        {q.auth?.type && q.auth.type !== 'none' && q.auth.type !== 'inherit' && <div className="text-xs text-text-muted">Auth: {q.auth.type}</div>}
        {bodyText && (
          <div>
            <h3 className="text-xs font-semibold text-text-muted mb-1">Body</h3>
            <pre data-testid="snapshot-request-body" className="text-xs font-mono bg-surface border border-border rounded p-2 overflow-auto max-h-64 whitespace-pre-wrap">{bodyText}</pre>
          </div>
        )}
      </div>
    </div>
  );
}

/** Bottom half of a snapshot tab: the saved response, read-only; WSDL validation works on it. */
export function SnapshotResponsePane({ snapshotId }: { snapshotId: string }) {
  const { rec } = useSnapshotRecord(snapshotId);
  if (!rec) return null;
  const r = rec.response;
  const headers: Record<string, string> = Object.fromEntries(Object.entries(r.headers || {}).map(([k, v]) => [k, Array.isArray(v) ? v.join(', ') : String(v)]));
  return (
    <ResponseViewer snapshot={{
      id: rec._id, schema: linkOf(rec.requestId),
      response: { status: r.status, statusText: r.statusText || '', headers, body: r.body ?? '', responseTime: r.responseTime, size: r.size },
    }} />
  );
}
