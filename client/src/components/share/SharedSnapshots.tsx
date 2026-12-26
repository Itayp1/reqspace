import { useState } from 'react';
import { Bookmark, ChevronRight, ChevronDown, Loader2 } from 'lucide-react';
import api from '../../api/axios';

export interface SharedSnapshotSummary {
  key: string; name: string; description: string | null; status: number; statusText: string | null;
  isSample: boolean; bodyTruncated: boolean; binary: boolean; responseTime: number; responseSize: number; createdAt: string;
}

// Same format as the app's snapshot banner and WSDL tab: Dec 10, 2026, 10:25 AM.
const fmtDate = (iso: string) => { try { return new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit' }); } catch { return iso; } };

/** One saved response, read-only: the request as it was sent (secrets left out by the server) and the response. */
function SnapshotDetail({ s, rec }: { s: SharedSnapshotSummary; rec: any }) {
  const q = rec.request ?? {};
  const headers = (q.headers ?? []).filter((h: any) => h?.key);
  const bodyText = q.body?.mode === 'raw' ? q.body.raw ?? '' : q.body?.mode && q.body.mode !== 'none' ? JSON.stringify(q.body[q.body.mode] ?? q.body, null, 2) : '';
  const r = rec.response ?? {};
  let body: string = r.body ?? '';
  try { body = JSON.stringify(JSON.parse(body), null, 2); } catch { /* not JSON: as saved */ }
  return (
    <div data-testid="shared-snapshot-view" className="mt-2 border border-border rounded bg-background text-xs">
      <div role="note" className="flex items-start gap-2 px-3 py-2 border-b border-border bg-surface">
        <Bookmark size={14} className="mt-0.5 text-text-muted" aria-hidden="true" />
        <div className="min-w-0">
          <div dir="auto" className="font-semibold truncate text-left">{s.name}</div>
          <div className="text-text-muted">Saved {fmtDate(s.createdAt)} · read-only · secret values are not shared</div>
          {s.description && <p className="mt-1 whitespace-pre-wrap">{s.description}</p>}
        </div>
      </div>
      <div className="p-3 space-y-3">
        <div className="font-mono break-all"><span className="font-bold">{q.method}</span> {q.url}</div>
        <div>
          <h4 className="font-semibold text-text-muted mb-1">Request headers</h4>
          <table data-testid="shared-snapshot-request-headers" className="font-mono border border-border rounded w-full"><tbody>
            {headers.length === 0 && <tr><td className="px-2 py-1 text-text-muted">No headers</td></tr>}
            {headers.map((h: any, i: number) => <tr key={i} className="border-b border-border/60"><td className="px-2 py-1 w-1/3">{h.key}</td><td className="px-2 py-1 break-all">{h.value}</td></tr>)}
          </tbody></table>
        </div>
        {bodyText && <pre className="font-mono bg-surface border border-border rounded p-2 overflow-auto max-h-48 whitespace-pre-wrap">{bodyText}</pre>}
        <div>
          <h4 data-testid="shared-snapshot-response-title" className="font-semibold text-text-muted mb-1">Response · {r.status} {r.statusText}{r.responseTime > 0 ? ` · ${r.responseTime} ms` : ''}</h4>
          <details>
            <summary className="cursor-pointer text-text-muted">Headers ({Object.keys(r.headers || {}).length})</summary>
            <dl className="mt-1 font-mono break-words">
              {Object.entries(r.headers || {}).map(([k, v]) => <div key={k}><dt className="inline font-semibold">{k}: </dt><dd className="inline">{Array.isArray(v) ? v.join(', ') : String(v)}</dd></div>)}
            </dl>
          </details>
          <pre data-testid="shared-snapshot-response-body" className="mt-1 font-mono bg-surface border border-border rounded p-2 overflow-auto max-h-96 whitespace-pre-wrap break-words">
            {r.binary ? '(binary body, not saved)' : body}
          </pre>
          {r.bodyTruncated && <p className="text-text-muted">Only the first 512 KB of the body were saved.</p>}
        </div>
      </div>
    </div>
  );
}

/** The saved responses of a shared request, listed under it and opened one at a time. */
export function SharedSnapshots({ shortId, snapshots, headers }: { shortId: string; snapshots: SharedSnapshotSummary[]; headers?: Record<string, string> }) {
  const [open, setOpen] = useState(false);
  const [openKey, setOpenKey] = useState<string | null>(null);
  const [recs, setRecs] = useState<Record<string, any>>({});
  const [error, setError] = useState<string | null>(null);
  if (!snapshots?.length) return null;
  const show = (key: string) => {
    setError(null);
    if (openKey === key) { setOpenKey(null); return; }
    setOpenKey(key);
    if (recs[key]) return;
    api.get(`/share/${shortId}/snapshots/${encodeURIComponent(key)}`, { headers })
      .then((r) => setRecs((m) => ({ ...m, [key]: r.data })))
      .catch(() => setError('This saved response could not be loaded.'));
  };
  return (
    <div className="px-4 py-2 border-t border-border bg-surface text-sm">
      <button type="button" data-testid="shared-snapshot-toggle" aria-expanded={open} onClick={() => setOpen((o) => !o)}
        className="inline-flex items-center gap-1.5 text-text-muted hover:text-text">
        {open ? <ChevronDown size={14} aria-hidden="true" /> : <ChevronRight size={14} aria-hidden="true" />}
        <Bookmark size={14} aria-hidden="true" />Saved responses <span className="px-1.5 rounded-full bg-hover text-xs">{snapshots.length}</span>
      </button>
      {open && (
        <ul className="mt-2 space-y-1">
          {snapshots.map((s) => (
            <li key={s.key}>
              <button type="button" data-testid="shared-snapshot-node" aria-expanded={openKey === s.key} title={s.description || undefined} onClick={() => show(s.key)}
                className="flex items-center gap-2 w-full text-left px-2 py-1 rounded hover:bg-hover">
                <span className="font-mono text-xs w-10 shrink-0">{s.isSample ? 'SMP' : s.name.startsWith(String(s.status)) ? '' : s.status}</span>
                <span dir="auto" className="truncate">{s.name}</span>
                <span className="ml-auto text-xs text-text-muted shrink-0">{fmtDate(s.createdAt)}</span>
              </button>
              {openKey === s.key && (recs[s.key] ? <SnapshotDetail s={s} rec={recs[s.key]} />
                : error ? <p role="alert" className="text-xs text-delete px-2">{error}</p>
                : <p role="status" className="text-xs text-text-muted px-2 flex items-center gap-1"><Loader2 size={12} className="animate-spin" aria-hidden="true" />Loading…</p>)}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
