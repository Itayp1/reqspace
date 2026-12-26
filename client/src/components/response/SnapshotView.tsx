import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { useShallow } from 'zustand/react/shallow';
import { Bookmark, History, GitCompare, Loader2, ArrowLeft, ChevronDown, ChevronRight } from 'lucide-react';
import api from '../../api/axios';
import { useRequestStore, type ActiveRequest } from '../../store/requestStore';
import { useCollectionStore } from '../../store/collectionStore';
import { useToastStore } from '../../store/toastStore';
import { useSnapshotStore, snapshotsOf, SNAPSHOT_MASK, type SnapshotRecord, type SnapshotSummary } from '../../store/snapshotStore';
import { toRequestPayload } from '../../utils/requestPayload';
import { useCanEdit, getMethodColor, ActionMenu, forRole } from '../collection/CollectionExplorer';
import { ConfirmModal } from '../common/ConfirmModal';
import { SnapshotDialog } from './SnapshotDialog';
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
      .catch((e) => { if (live) setError(e?.response?.status === 404 ? 'This saved response was deleted.' : 'The saved response could not be loaded.'); });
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
    toast('error', e?.response?.data?.message || 'The saved response could not be restored');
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

// Same format as the WSDL tab's "Last refreshed" (GroupEditModal fmtWhen): Dec 10, 2026, 10:25 AM.
const fmtDate = (iso: string) => { try { return new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit' }); } catch { return iso; } };

const savedLine = (rec: SnapshotRecord) =>
  `Saved ${fmtDate(rec.createdAt)}${rec.createdByName ? ` by ${rec.createdByName}` : ''} · read-only${rec.secretsIncluded ? ' · includes secret values' : ''}`;

/** The request of a saved response as it was sent (read-only). */
function SavedRequestDetails({ rec }: { rec: SnapshotRecord }) {
  const q = rec.request;
  const headers = (q.headers ?? []).filter((h: any) => h?.key);
  const params = (q.params ?? []).filter((p: any) => p?.key);
  const bodyText = q.body?.mode === 'raw' ? q.body.raw ?? '' : q.body?.mode && q.body.mode !== 'none' ? JSON.stringify(q.body[q.body.mode] ?? q.body, null, 2) : '';
  return (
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
  );
}

const CompareButton = () => (
  <button type="button" data-testid="snapshot-compare" disabled title="Compare with the current response (coming later)"
    className="inline-flex max-sm:hidden items-center gap-1 px-2.5 py-1 rounded border border-border text-xs opacity-50 cursor-not-allowed"><GitCompare size={13} aria-hidden="true" />Compare</button>
);

/** Top half of a saved-response editor tab (tabs opened before saved responses moved into the response pane). */
export function SnapshotRequestPane({ snapshotId }: { snapshotId: string }) {
  const { rec, error } = useSnapshotRecord(snapshotId);
  const canEdit = useCanEdit();
  if (error) return <div className="p-6 text-sm text-text-muted" role="status">{error}</div>;
  if (!rec) return <div className="p-6 text-sm text-text-muted flex items-center gap-2" role="status"><Loader2 size={14} className="animate-spin" aria-hidden="true" />Loading saved response…</div>;
  return (
    <div className="flex-1 flex flex-col min-h-0 overflow-auto">
      <div data-testid="snapshot-banner" role="note" className="flex flex-wrap items-start gap-3 px-4 py-2.5 border-b border-border bg-surface text-sm">
        <Bookmark size={16} className="mt-0.5 text-text-muted" aria-hidden="true" />
        <div className="flex-1 min-w-0">
          <div dir="auto" className="font-semibold truncate text-left">{rec.name}</div>
          <div className="text-xs text-text-muted">{savedLine(rec)}</div>
          {rec.description && <p dir="auto" data-testid="snapshot-description" className="mt-1 text-xs whitespace-pre-wrap text-left">{rec.description}</p>}
        </div>
        <div className="flex gap-2">
          {canEdit && (
            <button type="button" data-testid="snapshot-restore" onClick={() => void restoreSnapshot(rec._id)} title="Put this request into the request's tab as unsaved changes"
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-border hover:bg-hover text-xs"><History size={13} aria-hidden="true" />Restore request</button>
          )}
          <CompareButton />
        </div>
      </div>
      <SavedRequestDetails rec={rec} />
    </div>
  );
}

/** Bottom half of a snapshot tab: the saved response, read-only; WSDL validation works on it. */
export function SnapshotResponsePane({ snapshotId }: { snapshotId: string }) {
  const { rec } = useSnapshotRecord(snapshotId);
  return rec ? <SavedResponseBody rec={rec} /> : null;
}

function SavedResponseBody({ rec }: { rec: SnapshotRecord }) {
  const r = rec.response;
  const headers: Record<string, string> = Object.fromEntries(Object.entries(r.headers || {}).map(([k, v]) => [k, Array.isArray(v) ? v.join(', ') : String(v)]));
  return (
    <ResponseViewer snapshot={{
      id: rec._id, schema: linkOf(rec.requestId),
      response: { status: r.status, statusText: r.statusText || '', headers, body: r.body ?? '', responseTime: r.responseTime, size: r.size },
    }} />
  );
}

export const relativeTime = (iso: string) => {
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return 'now';
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86400)}d`;
};

const statusTone = (s: SnapshotSummary) => (s.isSample ? 'text-text-muted' : s.status >= 400 || s.status === 0 ? 'text-danger' : 'text-success');

/** One saved response opened inside the Saved responses tab: banner, the request as sent (folded) and the response. */
function OpenedSavedResponse({ id, onBack }: { id: string; onBack: () => void }) {
  const { rec, error } = useSnapshotRecord(id);
  const canEdit = useCanEdit();
  const [descOpen, setDescOpen] = useState(false);
  const [reqOpen, setReqOpen] = useState(false);
  const back = (
    <button type="button" data-testid="saved-response-back" onClick={onBack}
      className="shrink-0 inline-flex items-center gap-1 px-2 py-1 pointer-coarse:min-h-8 rounded border border-border hover:bg-hover text-xs"><ArrowLeft size={13} aria-hidden="true" />All saved</button>
  );
  if (error || !rec) {
    return (
      <div className="p-4 flex items-center gap-3 text-sm text-text-muted" role="status">
        {back}{error ?? <><Loader2 size={14} className="animate-spin" aria-hidden="true" />Loading saved response…</>}
      </div>
    );
  }
  return (
    <div data-testid="saved-response-view" className="flex flex-col h-full min-h-0 min-w-0 overflow-y-auto">
      {/* Two lines on desktop: name (and the description, one line until tapped); status and the read-only line. */}
      <div data-testid="snapshot-banner" role="note" className="shrink-0 flex flex-wrap items-center gap-x-3 gap-y-1.5 px-3 py-1.5 border-b border-border bg-surface text-sm">
        {back}
        <div className="flex-1 min-w-[12rem]">
          <div className="flex items-baseline gap-2 min-w-0">
            <span dir="auto" className="font-semibold truncate text-left shrink-0 max-w-[60%]" title={rec.name}>{rec.name}</span>
            {rec.description && !descOpen && (
              <button type="button" dir="auto" data-testid="snapshot-description" aria-expanded={false} title="Show the whole description" onClick={() => setDescOpen(true)}
                className="flex-1 min-w-0 truncate text-left text-xs text-text-muted cursor-pointer rounded focus:outline-none focus-visible:ring-2 focus-visible:ring-focus">{rec.description}</button>
            )}
          </div>
          <div className="text-xs text-text-muted truncate">
            <span className={`font-mono font-semibold ${statusTone(rec)}`}>{rec.isSample ? 'Sample' : `${rec.status}${rec.statusText ? ` ${rec.statusText}` : ''}`}</span> · {savedLine(rec)}
          </div>
          {rec.description && descOpen && (
            <button type="button" dir="auto" data-testid="snapshot-description" aria-expanded={true} title="Show one line" onClick={() => setDescOpen(false)}
              className="block w-full mt-1 text-xs whitespace-pre-wrap text-left cursor-pointer max-h-32 overflow-y-auto rounded focus:outline-none focus-visible:ring-2 focus-visible:ring-focus">{rec.description}</button>
          )}
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="button" data-testid="saved-response-request-toggle" aria-expanded={reqOpen} onClick={() => setReqOpen((o) => !o)}
            className="inline-flex items-center gap-1 px-2.5 py-1 pointer-coarse:min-h-8 rounded border border-border hover:bg-hover text-xs">
            {reqOpen ? <ChevronDown size={13} aria-hidden="true" /> : <ChevronRight size={13} aria-hidden="true" />}Request as sent</button>
          {canEdit && (
            <button type="button" data-testid="snapshot-restore" onClick={() => void restoreSnapshot(rec._id)} title="Put this request into the request's tab as unsaved changes"
              className="inline-flex items-center gap-1 px-2.5 py-1 pointer-coarse:min-h-8 rounded border border-border hover:bg-hover text-xs"><History size={13} aria-hidden="true" />Restore request</button>
          )}
          <CompareButton />
        </div>
      </div>
      {reqOpen && <div data-testid="saved-response-request" className="shrink-0 border-b border-border"><SavedRequestDetails rec={rec} /></div>}
      <div className="flex-1 min-h-72 flex min-w-0">
        <SavedResponseBody rec={rec} />
      </div>
    </div>
  );
}

/** The Saved responses tab of the response pane: the responses saved under this request. */
export function SavedResponsesPanel({ requestId, requestName }: { requestId: string; requestName: string }) {
  const items = useSnapshotStore(useShallow((s) => snapshotsOf(s.byId, requestId)));
  const [openId, setOpenId] = useState<string | null>(null);
  const [edit, setEdit] = useState<SnapshotSummary | null>(null);
  const [del, setDel] = useState<SnapshotSummary | null>(null);
  const canEdit = useCanEdit();
  // Deleted here or elsewhere while open: back to the list.
  useEffect(() => { if (openId && !items.some((s) => s._id === openId)) setOpenId(null); }, [items, openId]);
  const menu = (s: SnapshotSummary) => forRole(canEdit, [
    { label: 'Open', onClick: () => setOpenId(s._id) },
    { label: 'Restore request', onClick: () => { void restoreSnapshot(s._id); } },
    { label: 'Duplicate as request', onClick: () => { void duplicateSnapshotAsRequest(s._id); } },
    { label: 'Rename', separator: true, onClick: () => setEdit(s) },
    { label: 'Delete', danger: true, onClick: () => setDel(s) },
  ]);
  const modals = createPortal(<>
    {edit && <SnapshotDialog edit={edit} onClose={() => setEdit(null)} />}
    {del && (
      <ConfirmModal title="Delete saved response" message={<>Delete "<bdi className="font-semibold text-text">{del.name}</bdi>"? This cannot be undone.</>}
        onCancel={() => setDel(null)}
        onConfirm={async () => {
          const s = del; setDel(null);
          try { await api.delete(`/snapshots/${s._id}`); useSnapshotStore.getState().remove(s._id); }
          catch (e: any) { useToastStore.getState().addToast('error', e?.response?.data?.message || 'The saved response could not be deleted'); }
        }} />
    )}
  </>, document.body);
  if (openId) return <>{<OpenedSavedResponse key={openId} id={openId} onBack={() => setOpenId(null)} />}{modals}</>;
  return (
    <div data-testid="saved-responses-panel" className="flex flex-col h-full min-h-0">
      <p className="shrink-0 px-3 py-2 text-xs text-text-muted border-b border-border flex items-center gap-1 min-w-0">
        <span className="shrink-0">Saved with this request:</span>
        <span dir="auto" className="font-medium text-text truncate min-w-0">{requestName}</span>
      </p>
      {items.length === 0 ? (
        <div data-testid="saved-responses-empty" className="flex-1 flex flex-col items-center justify-center gap-1 p-6 text-center text-sm text-text-muted">
          <Bookmark size={20} aria-hidden="true" />
          <p>No saved responses for this request yet.</p>
          {canEdit && <p className="text-xs">Use <strong className="font-medium text-text">Save response</strong> in the response bar to keep one here.</p>}
        </div>
      ) : (
        <ul aria-label={`Saved responses of ${requestName}`} className="flex-1 min-h-0 overflow-y-auto p-1">
          {items.map((s) => (
            <li key={s._id} data-testid="snapshot-node" title={s.description || undefined}
              onClick={() => setOpenId(s._id)}
              className="group flex items-center gap-2 px-2 py-1.5 pointer-coarse:min-h-11 rounded cursor-pointer hover:bg-hover text-sm">
              <span className={`font-mono text-xs font-semibold w-9 text-right shrink-0 tabular-nums ${statusTone(s)}`}>{s.isSample ? 'SMP' : s.status}</span>
              {/* The click reaches the row's handler; the button is what the keyboard can press. */}
              <button type="button" dir="auto" className="flex-1 min-w-0 truncate text-left text-text rounded focus:outline-none focus-visible:ring-2 focus-visible:ring-focus">{s.name}</button>
              <span className="shrink-0 text-xs tabular-nums text-text-muted" title={fmtDate(s.createdAt)}>{relativeTime(s.createdAt)}</span>
              <span className="opacity-60 group-hover:opacity-100 pointer-coarse:opacity-100 shrink-0"><ActionMenu name={s.name} options={() => menu(s)} /></span>
            </li>
          ))}
        </ul>
      )}
      {modals}
    </div>
  );
}
