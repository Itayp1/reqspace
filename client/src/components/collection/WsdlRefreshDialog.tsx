import { useEffect, useMemo, useState } from 'react';
import { create } from 'zustand';
import { X, Loader2, TriangleAlert, CircleCheck, RefreshCw, Info } from 'lucide-react';
import api from '../../api/axios';
import { DialogPanel } from '../ui/Dialog';
import { ModalOverlay } from '../common/ModalOverlay';
import { useEscape } from '../../hooks/useEscape';
import { useToastStore } from '../../store/toastStore';
import { collectWsdlBundle, decodeXmlBytes, isLocalAddress } from '../../utils/wsdlBundle';
import { useCollectionSchemas } from './SoapOperationPicker';
import { FilePicker } from '../common/FilePicker';

/** Opens "Refresh WSDL…" for a collection (and a schema of it, when known). Mounted once in App. */
export const useWsdlRefresh = create<{ target: { collectionId: string; schemaId?: string } | null; open: (collectionId: string, schemaId?: string) => void; close: () => void }>((set) => ({
  target: null,
  open: (collectionId, schemaId) => set({ target: { collectionId, schemaId } }),
  close: () => set({ target: null }),
}));

/** Open tabs with unsaved edits a teammate's refresh changed underneath: the stored version waits for "Load". */
export const useRefreshBanner = create<{ byTab: Record<string, { by: string; request: any }>; put: (tabId: string, v: { by: string; request: any }) => void; drop: (tabId: string) => void }>((set) => ({
  byTab: {},
  put: (tabId, v) => set((s) => ({ byTab: { ...s.byTab, [tabId]: v } })),
  drop: (tabId) => set((s) => { const { [tabId]: _gone, ...rest } = s.byTab; return { byTab: rest }; }),
}));

type Mode = 'url' | 'file' | 'paste';
type Decision = 'overwrite' | 'keep' | 'new';
type Filter = 'all' | 'changed' | 'added' | 'removed' | 'same';
interface OpChange { kind: string; label: string; from?: string; to?: string; text?: string }
interface OpDiff { key: string; oldKey: string | null; service: string; port: string; name: string; status: 'changed' | 'added' | 'removed' | 'same'; changes: OpChange[]; renamedFrom?: string }
interface PortDiff { service: string; port: string; oldAddress: string | null; newAddress: string | null; addressChanged: boolean }
interface ReqReview { id: string; name: string; operation: string; oldKey: string | null; newKey: string | null; status: OpDiff['status'] | 'gone'; edited: boolean; editedParts: string[]; urlIsOldAddress: boolean; updatedAt?: string | null; currentBody?: string; generatedBody?: string; keptBody?: string;
  /** Removed operations: what the request holds; confirmDelete: Delete needs this request confirmed. */
  scripts?: boolean; snapshots?: number; confirmDelete?: boolean;
  /** Overwrite keeping values: the body could not be read (nothing kept) / elements with values that have no place. */
  valuesLost?: boolean; valuesDropped?: string[] }
interface Preview { previewId: string; baseSha256: string; name: string; sourceUrl: string | null; counts: Record<Filter, number>; ports: PortDiff[]; operations: OpDiff[]; requests: ReqReview[]; warnings: { message: string }[] }
interface Options { keepValues: boolean; keepHeaders: boolean; createNew: boolean; endpoints: boolean; removed: 'delete' | 'mark' | 'obsolete'; backup: boolean }

const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;
const REMOVED_LABEL = { delete: 'deleted', mark: 'marked “Not in WSDL”', obsolete: 'moved to Obsolete' } as const;
const btn = 'h-8 px-3 inline-flex items-center gap-1.5 rounded text-sm outline-none focus-visible:ring-2 focus-visible:ring-focus disabled:opacity-50';
const NOTHING_CHANGED = 'Nothing was changed: the stored WSDL, Validate and your requests are as they were.';

/** What Apply will do, counted the way the server applies it. */
function planOf(p: Preview, dec: Record<string, Decision>, o: Options, skip: Set<string>, confirmed: Set<string>) {
  const n = { updated: 0, created: 0, kept: 0, removed: 0, protected: 0, endpoints: 0, snapshots: 0 };
  for (const r of p.requests) {
    if (r.status === 'gone') continue;
    if (r.status === 'removed') { n.removed++; if (o.removed === 'delete' && r.confirmDelete && !confirmed.has(r.id)) n.protected++; continue; }
    if (o.endpoints && r.urlIsOldAddress) n.endpoints++;
    if (r.status !== 'changed') continue;
    const d = r.edited ? dec[r.id] ?? 'overwrite' : 'update';
    if (d === 'update' || d === 'overwrite') { n.updated++; if (d === 'overwrite' && o.backup) n.snapshots++; }
    else if (d === 'new') n.created++;
    else n.kept++;
  }
  if (o.createNew) n.created += p.operations.filter((x) => x.status === 'added' && !skip.has(x.key)).length;
  return n;
}

export function WsdlRefreshHost() {
  const target = useWsdlRefresh((s) => s.target);
  if (!target) return null;
  return <WsdlRefreshDialog key={`${target.collectionId}:${target.schemaId ?? ''}`} collectionId={target.collectionId} schemaId={target.schemaId} onClose={() => useWsdlRefresh.getState().close()} />;
}

function WsdlRefreshDialog({ collectionId, schemaId: initial, onClose }: { collectionId: string; schemaId?: string; onClose: () => void }) {
  const schemas = useCollectionSchemas((s) => s.byCollection[collectionId]);
  useEffect(() => { if (!schemas) void useCollectionSchemas.getState().load(collectionId); }, [collectionId, schemas]);
  const [schemaId, setSchemaId] = useState(initial ?? schemas?.[0]?.id ?? '');
  useEffect(() => { if (!schemaId && schemas?.[0]) setSchemaId(schemas[0].id); }, [schemas, schemaId]);
  const schema = schemas?.find((s) => s.id === schemaId);

  const [step, setStep] = useState<'source' | 'same' | 'review' | 'done'>('source');
  const [mode, setMode] = useState<Mode | null>(null);
  const effMode: Mode = mode ?? (schema?.sourceUrl ? 'url' : 'file');
  const [url, setUrl] = useState<string | null>(null);
  const effUrl = url ?? schema?.sourceUrl ?? '';
  const [saveUrl, setSaveUrl] = useState(true);
  const [text, setText] = useState('');
  const [upload, setUpload] = useState<{ name: string; content: string }[]>([]);
  const [remote, setRemote] = useState<string[]>([]);
  const [allowRemote, setAllowRemote] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [preview, setPreview] = useState<Preview | null>(null);
  const [filter, setFilter] = useState<Filter>('all');
  const [dec, setDec] = useState<Record<string, Decision>>({});
  const [diffOpen, setDiffOpen] = useState<Record<string, boolean>>({});
  const [skip, setSkip] = useState<Set<string>>(new Set());
  const [confirmed, setConfirmed] = useState<Set<string>>(new Set());
  const [opts, setOpts] = useState<Options>({ keepValues: true, keepHeaders: true, createNew: true, endpoints: true, removed: 'mark', backup: true });
  const [result, setResult] = useState<ReturnType<typeof planOf> & { removedMode: Options['removed']; backupName?: string } | null>(null);
  useEscape(() => { if (!busy) onClose(); });

  // UX P2-14: nothing to check until there is a URL, a pasted document or a file.
  const hasInput = effMode === 'url' ? !!effUrl.trim() : effMode === 'paste' ? !!text.trim() : upload.length > 0;
  const reloadSchemas = () => useCollectionSchemas.getState().load(collectionId);

  const check = async () => {
    if (!schema) return;
    setError(''); setBusy(true);
    try {
      if (effMode === 'url' && !/^https?:\/\//i.test(effUrl.trim())) throw new Error('Enter an http:// or https:// URL of the WSDL');
      if (effMode === 'paste' && !text.trim()) throw new Error('Paste the WSDL document');
      if (effMode === 'file' && !upload.length) throw new Error('Choose the WSDL file');
      const allowHosts = allowRemote ? remote.map((u) => { try { return new URL(u).host; } catch { return ''; } }) : [];
      // Fetched from this machine (never by the server), like Import.
      const main = effMode === 'file' ? upload.find((f) => /\.wsdl$/i.test(f.name)) ?? upload[0] : null;
      const { files, failed, remote: found } = await collectWsdlBundle(effMode === 'url' ? { url: effUrl.trim(), allowHosts }
        : effMode === 'paste' ? { text, name: 'service.wsdl', allowHosts }
        : { text: main!.content, name: main!.name, extras: upload.filter((f) => f !== main), allowHosts });
      if (found.length) {
        setRemote((prev) => Array.from(new Set([...prev, ...found])));
        setAllowRemote(false);
        throw new Error(`This WSDL imports ${found.length === 1 ? 'a file' : `${found.length} files`} from other hosts. Check "Fetch them from this machine" to load them, or upload them with the WSDL.`);
      }
      if (failed.length) throw new Error(failed.map((f) => f.reason).join('; '));
      const res = await api.post(`/schemas/${schema.id}/refresh/preview`, { main: 'f0', files, sourceKind: effMode, ...(effMode === 'url' ? { sourceUrl: effUrl.trim() } : {}) });
      if (res.data.same) {
        if (effMode === 'url' && saveUrl && effUrl.trim() !== (schema.sourceUrl ?? '')) await api.patch(`/schemas/${schema.id}`, { sourceUrl: effUrl.trim() }).catch(() => {});
        void reloadSchemas();
        setStep('same');
        return;
      }
      setPreview(res.data);
      setDec({}); setSkip(new Set()); setConfirmed(new Set()); setFilter('all');
      setStep('review');
    } catch (e: any) {
      const d = e?.response?.data;
      const missing = d?.missingImports?.length ? ` Missing: ${d.missingImports.join(', ')}.` : '';
      setError(`${d?.message || e?.message || 'Could not read the WSDL'}.${missing} ${NOTHING_CHANGED}`.replace(/\.\./g, '.'));
    } finally { setBusy(false); }
  };

  const plan = useMemo(() => (preview ? planOf(preview, dec, opts, skip, confirmed) : null), [preview, dec, opts, skip, confirmed]);

  const apply = async () => {
    if (!preview || !schema || !plan) return;
    setError(''); setBusy(true);
    try {
      const decisions: Record<string, Decision | 'delete'> = {};
      for (const r of preview.requests) if (r.edited && r.status === 'changed') decisions[r.id] = dec[r.id] ?? 'overwrite';
      for (const id of confirmed) decisions[id] = 'delete';
      const res = await api.post(`/schemas/${schema.id}/refresh/apply`, {
        previewId: preview.previewId, baseSha256: preview.baseSha256, decisions, options: opts, skipCreate: [...skip],
        saveSourceUrl: effMode === 'url' && saveUrl,
        // RF-8: what was reviewed; a request a teammate changed since is refused (409).
        requests: preview.requests.map((r) => ({ id: r.id, updatedAt: r.updatedAt ?? null })),
      });
      const s = res.data.summary;
      setResult({ ...plan, ...s, backupName: res.data.backupName });
      setStep('done');
      void reloadSchemas();
      // What happened to requests of removed operations is part of it (UX P3: the marked count).
      const gone = s.removed - s.protected;
      const marked = (s.removedMode === 'mark' ? gone : 0) + s.protected;
      const extra = [...(marked ? [`${marked} ${REMOVED_LABEL.mark}`] : []), ...(gone && s.removedMode !== 'mark' ? [`${gone} ${REMOVED_LABEL[s.removedMode as Options['removed']]}`] : [])];
      useToastStore.getState().addToast('success', `${schema.name} WSDL refreshed · ${[`${s.updated} updated`, `${s.created} created`, ...extra].join(', ')}`);
    } catch (e: any) {
      const d = e?.response?.data;
      setError(e?.response?.status === 409 ? `${d?.message || 'This review is out of date.'} ${NOTHING_CHANGED}` : `${d?.message || e?.message || 'Apply failed'}. ${NOTHING_CHANGED}`);
    } finally { setBusy(false); }
  };

  const onFiles = async (list: FileList | null) => {
    if (!list) return;
    setUpload(await Promise.all(Array.from(list).map(async (f) => ({ name: f.name, content: decodeXmlBytes(await f.arrayBuffer()) }))));
    setRemote([]);
  };

  const errorBox = error && (
    <div role="alert" data-testid="wsdl-refresh-error" className="mx-4 mt-3 flex items-start gap-2 rounded border border-danger/40 bg-danger-subtle p-2.5 text-[13px] text-text">
      <TriangleAlert size={16} className="text-danger shrink-0 mt-0.5" aria-hidden="true" /><span className="min-w-0 break-words">{error}</span>
    </div>
  );
  const title = step === 'done' ? 'WSDL refreshed' : step === 'review' ? 'Review changes' : 'Refresh WSDL';
  const sub = `${schema?.name ?? ''}${step === 'source' ? ' · step 1 of 3: source' : step === 'review' ? ' · step 2 of 3: review' : ''}`;

  return (
    <ModalOverlay onClick={() => { if (!busy && step !== 'review') onClose(); }}>
      <DialogPanel role="dialog" aria-modal="true" aria-label={title} data-testid="wsdl-refresh-dialog" onClick={(e) => e.stopPropagation()}
        className={`${step === 'review' ? 'max-w-4xl' : 'max-w-xl'} max-h-[90vh]`}>
        <div className="flex items-center justify-between px-4 py-3 border-b border-border">
          <div className="min-w-0">
            <h2 className="text-base font-semibold flex items-center gap-2"><RefreshCw size={16} aria-hidden="true" />{title}</h2>
            <p className="text-xs text-text-muted truncate">{sub}</p>
          </div>
          <button type="button" aria-label="Close" disabled={busy} onClick={onClose} className="hit rounded text-text-muted hover:text-text hover:bg-hover"><X size={16} aria-hidden="true" /></button>
        </div>

        {step === 'source' && (<>
          <div className="p-4 flex flex-col gap-3 overflow-y-auto text-sm">
            {(schemas?.length ?? 0) > 1 && (
              <label className="flex flex-col gap-1">
                <span className="text-xs text-text-muted">WSDL</span>
                <select data-testid="wsdl-refresh-schema" value={schemaId} onChange={(e) => { setSchemaId(e.target.value); setUrl(null); setMode(null); }} className="h-8 px-2 rounded border border-border bg-background">
                  {schemas!.map((s) => <option key={s.id} value={s.id} dir="auto">{s.name}</option>)}
                </select>
              </label>
            )}
            <fieldset className="flex gap-4" aria-label="Get the new WSDL from">
              {(['url', 'file', 'paste'] as Mode[]).map((m) => (
                <label key={m} className="inline-flex items-center gap-1.5">
                  <input type="radio" name="wsdl-refresh-mode" data-testid={`wsdl-refresh-mode-${m}`} checked={effMode === m} onChange={() => { setMode(m); setRemote([]); setError(''); }} />
                  {m === 'url' ? 'From URL' : m === 'file' ? 'Upload file' : 'Paste'}
                </label>
              ))}
            </fieldset>
            {effMode === 'url' && (<>
              <input data-testid="wsdl-refresh-url" type="url" value={effUrl} onChange={(e) => { setUrl(e.target.value); setRemote([]); }} placeholder="https://host/service?wsdl"
                className="h-8 px-2 rounded border border-border bg-background font-mono text-[13px]" aria-label="WSDL URL" />
              <label className="inline-flex items-center gap-1.5 text-xs">
                <input type="checkbox" data-testid="wsdl-refresh-save-url" checked={saveUrl} onChange={(e) => setSaveUrl(e.target.checked)} />
                Save this URL as the source of the WSDL
              </label>
              {isLocalAddress(effUrl.trim()) && <p data-testid="wsdl-refresh-local-url" role="note" className="text-xs text-warning">This is a local or private network address: it is fetched from this machine.</p>}
              <p className="text-xs text-text-muted">Fetched from this machine, like Import: the server never fetches it.</p>
            </>)}
            {effMode === 'file' && (
              <FilePicker id="wsdl-refresh-file" testId="wsdl-refresh-file" multiple accept=".wsdl,.xsd,.xml,text/xml" label="WSDL file and its imports" onChange={(e) => { void onFiles(e.target.files); }} />
            )}
            {effMode === 'paste' && (
              <textarea data-testid="wsdl-refresh-paste" value={text} onChange={(e) => { setText(e.target.value); setRemote([]); }} rows={8} placeholder="<definitions ...>"
                className="p-2 rounded border border-border bg-background font-mono text-xs" aria-label="WSDL document" />
            )}
            {remote.length > 0 && (
              <div className="bg-warning-subtle border border-warning/40 rounded p-3 text-xs">
                <p className="font-semibold">This WSDL imports {remote.length === 1 ? 'a file' : `${remote.length} files`} from other hosts</p>
                <ul className="mt-1">{remote.map((u) => <li key={u} className="font-mono truncate" title={u}>{u}{isLocalAddress(u) && <span className="ml-1.5 font-sans text-warning">(local or private network address)</span>}</li>)}</ul>
                <label className="mt-2 flex items-center gap-2"><input type="checkbox" data-testid="wsdl-refresh-allow-remote" checked={allowRemote} onChange={(e) => setAllowRemote(e.target.checked)} />Fetch them from this machine</label>
              </div>
            )}
            {busy && <p data-testid="wsdl-refresh-progress" role="status" className="inline-flex items-center gap-1.5 text-xs text-text-muted"><Loader2 size={14} className="animate-spin" aria-hidden="true" />Fetching and comparing…</p>}
          </div>
          {errorBox}
          <div className="px-4 py-3 border-t border-border flex justify-end gap-2 mt-3">
            <button type="button" data-testid="wsdl-refresh-cancel" onClick={onClose} disabled={busy} className={`${btn} hover:bg-hover`}>Cancel</button>
            <button type="button" data-testid="wsdl-refresh-check" onClick={() => { void check(); }} disabled={busy || !schema || !hasInput} className={`${btn} bg-primary-strong text-white hover:bg-primary-strong-hover`}>Check for changes</button>
          </div>
        </>)}

        {step === 'same' && (<>
          <div data-testid="wsdl-refresh-up-to-date" className="p-4 flex items-start gap-2 text-sm">
            <CircleCheck size={18} className="text-success shrink-0" aria-hidden="true" />
            <div><p className="font-semibold">Already up to date</p><p className="text-text-muted">The WSDL is the same as the stored copy. Nothing changed; Last refreshed is set to now.</p></div>
          </div>
          <div className="px-4 py-3 border-t border-border flex justify-end"><button type="button" onClick={onClose} className={`${btn} bg-primary-strong text-white`}>Close</button></div>
        </>)}

        {step === 'review' && preview && plan && (<>
          <div className="flex-1 min-h-0 overflow-y-auto text-sm">
            {preview.ports.filter((p) => p.addressChanged).map((p) => (
              <div key={`${p.service}/${p.port}`} data-testid="wsdl-refresh-address-change" className="mx-4 mt-3 rounded border border-info/40 bg-info-subtle p-2.5 text-xs">
                <Info size={14} className="inline mr-1 text-info" aria-hidden="true" />Endpoint of {p.service} / {p.port}: <span className="font-mono">{p.oldAddress ?? '—'}</span> → <span className="font-mono">{p.newAddress ?? '—'}</span>
              </div>
            ))}
            {preview.warnings?.map((w, i) => <p key={i} className="mx-4 mt-2 text-xs text-warning">{w.message}</p>)}
            <div role="group" aria-label="Show" className="flex flex-wrap gap-1 px-4 pt-3">
              {(['all', 'changed', 'added', 'removed', 'same'] as Filter[]).map((f) => (
                <button key={f} type="button" data-testid={`wsdl-refresh-filter-${f}`} aria-pressed={filter === f} onClick={() => setFilter(f)}
                  className={`h-7 px-2.5 rounded-full text-xs border ${filter === f ? 'border-primary bg-primary/10 text-text' : 'border-border text-text-muted hover:bg-hover'}`}>
                  {f[0].toUpperCase() + f.slice(1)} <span className="tabular-nums">{f === 'all' ? preview.operations.length : preview.counts[f] ?? 0}</span>
                </button>
              ))}
            </div>
            <ul className="px-4 py-2 flex flex-col gap-2">
              {preview.operations.filter((o) => filter === 'all' || o.status === filter).map((o) => {
                const reqs = preview.requests.filter((r) => (o.status === 'removed' ? r.oldKey === (o.oldKey ?? o.key) && r.status === 'removed' : r.newKey === o.key && r.status !== 'removed'));
                return (
                  <li key={`${o.status}:${o.key}`} data-testid="wsdl-refresh-op" data-op={o.key} data-status={o.status} className="rounded border border-border p-2 [content-visibility:auto] [contain-intrinsic-size:auto_64px]">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className={`text-2xs uppercase font-semibold px-1.5 rounded ${o.status === 'changed' ? 'bg-warning-subtle text-warning' : o.status === 'added' ? 'bg-success-subtle text-success' : o.status === 'removed' ? 'bg-danger-subtle text-danger' : 'bg-surface text-text-muted'}`}>{o.status}</span>
                      <span dir="auto" className="font-mono text-[13px] break-all">{o.name}</span><span className="text-xs text-text-muted break-all">{o.service} / {o.port}</span>
                      {o.renamedFrom && <span data-testid="wsdl-refresh-renamed" className="text-xs text-text-muted break-all">(was {o.renamedFrom.replace('/', ' / ')}: its requests follow it)</span>}
                      {o.status === 'added' && (
                        <label className="ml-auto inline-flex items-center gap-1.5 text-xs">
                          <input type="checkbox" data-testid="wsdl-refresh-create-op" disabled={!opts.createNew} checked={opts.createNew && !skip.has(o.key)}
                            onChange={(e) => setSkip((s) => { const n = new Set(s); if (e.target.checked) n.delete(o.key); else n.add(o.key); return n; })} />Create a request
                        </label>
                      )}
                    </div>
                    {o.changes?.length > 0 && (
                      <ul className="mt-1 ml-1 text-xs text-text-muted break-all">
                        {o.changes.map((c, i) => <li key={i}>{c.label}{c.from !== undefined || c.to !== undefined ? <>: <span className="font-mono">{c.from || '—'}</span> → <span className="font-mono text-text">{c.to || '—'}</span></> : c.text ? `: ${c.text}` : ''}</li>)}
                      </ul>
                    )}
                    {reqs.length > 0 && (
                      <ul className="mt-1.5 flex flex-col gap-1">
                        {reqs.map((r) => (
                          <li key={r.id} data-testid="wsdl-refresh-request" data-request-id={r.id} className="rounded bg-surface px-2 py-1.5 text-xs">
                            <div className="flex flex-wrap items-center gap-2">
                              <span dir="auto" className="font-medium text-text break-all">{r.name}</span>
                              {o.status === 'removed' ? (opts.removed === 'delete' && r.confirmDelete ? (<>
                                <span className={confirmed.has(r.id) ? 'text-danger' : 'text-text-muted'}>{confirmed.has(r.id) ? 'Will be deleted with its saved responses; cannot be undone' : 'Holds your work: kept, marked “Not in WSDL”'}
                                  {' '}({[r.edited && 'edited', r.scripts && 'scripts', r.snapshots ? plural(r.snapshots, 'saved response') : ''].filter(Boolean).join(', ')})</span>
                                <label className="ml-auto inline-flex items-center gap-1.5 text-danger">
                                  <input type="checkbox" data-testid="wsdl-refresh-confirm-delete" checked={confirmed.has(r.id)}
                                    onChange={(e) => setConfirmed((c) => { const n = new Set(c); if (e.target.checked) n.add(r.id); else n.delete(r.id); return n; })} />Delete it anyway
                                </label>
                              </>) : (
                                <span className={opts.removed === 'delete' ? 'text-danger' : 'text-text-muted'}>{opts.removed === 'delete' ? 'Will be deleted; cannot be undone' : opts.removed === 'mark' ? 'Kept, marked “Not in WSDL”' : 'Moved to “Obsolete”'}</span>
                              )) : o.status !== 'changed' ? (
                                <span className="text-text-muted">{r.urlIsOldAddress && opts.endpoints ? 'Endpoint URL updated' : 'No change'}</span>
                              ) : !r.edited ? (
                                <span data-testid="wsdl-refresh-auto" className="text-text-muted">Not edited since import · updated automatically</span>
                              ) : (<>
                                <span className="text-warning">Edited since import{r.editedParts?.length ? `: ${r.editedParts.join(', ')}` : ''}</span>
                                <span data-testid="wsdl-refresh-decision" role="group" aria-label={`What to do with ${r.name}`} className="ml-auto inline-flex rounded border border-border overflow-hidden">
                                  {([['overwrite', 'Overwrite'], ['keep', 'Keep mine'], ['new', 'Create new']] as [Decision, string][]).map(([d, label]) => (
                                    <button key={d} type="button" data-testid={`wsdl-refresh-decision-${d}`} aria-pressed={(dec[r.id] ?? 'overwrite') === d} onClick={() => setDec((x) => ({ ...x, [r.id]: d }))}
                                      className={`px-2 h-6 pointer-coarse:h-11 ${(dec[r.id] ?? 'overwrite') === d ? 'bg-primary-strong text-white' : 'hover:bg-hover'}`}>{label}</button>
                                  ))}
                                </span>
                                {opts.keepValues && (dec[r.id] ?? 'overwrite') === 'overwrite' && (r.valuesLost || !!r.valuesDropped?.length) && (
                                  <span data-testid="wsdl-refresh-values-warning" className="basis-full text-warning">
                                    {r.valuesLost ? 'Values could not be kept: the body is not well-formed XML, so Overwrite puts the new sample in its place.' : `Not kept (no place in the new sample): ${r.valuesDropped!.join(', ')}`}
                                  </span>
                                )}
                                <button type="button" data-testid="wsdl-refresh-show-diff" aria-expanded={!!diffOpen[r.id]} onClick={() => setDiffOpen((x) => ({ ...x, [r.id]: !x[r.id] }))} className="hit underline text-text-muted hover:text-text">{diffOpen[r.id] ? 'Hide' : 'Show'} body diff</button>
                              </>)}
                            </div>
                            {diffOpen[r.id] && (
                              <div className="mt-1.5 grid grid-cols-1 sm:grid-cols-2 gap-2">
                                <div><p className="text-text-muted">Now</p><pre className="max-h-48 overflow-auto rounded border border-border bg-background p-1.5 font-mono text-2xs whitespace-pre-wrap">{r.currentBody}</pre></div>
                                <div><p className="text-text-muted">After Overwrite{opts.keepValues ? ' (values kept)' : ''}</p><pre className="max-h-48 overflow-auto rounded border border-border bg-background p-1.5 font-mono text-2xs whitespace-pre-wrap">{opts.keepValues ? r.keptBody : r.generatedBody}</pre></div>
                              </div>
                            )}
                          </li>
                        ))}
                      </ul>
                    )}
                  </li>
                );
              })}
            </ul>
            <section data-testid="wsdl-refresh-options" aria-label="Options" className="mx-4 mb-3 rounded border border-border p-3 flex flex-col gap-2 text-xs">
              <label className="inline-flex items-center gap-2">Edited requests:
                <select data-testid="wsdl-refresh-bulk" value="" onChange={(e) => {
                  const d = e.target.value as Decision; if (!d) return;
                  setDec(Object.fromEntries(preview.requests.filter((r) => r.edited && r.status === 'changed').map((r) => [r.id, d])));
                }} className="h-7 px-1 rounded border border-border bg-background">
                  <option value="">Set all to…</option><option value="overwrite">Overwrite</option><option value="keep">Keep mine</option><option value="new">Create new</option>
                </select>
              </label>
              {([['keepValues', 'keep-values', 'Keep existing values (copy them into elements that still exist)'], ['keepHeaders', 'keep-headers', 'Keep my headers (SOAPAction and Content-Type are updated)'],
                ['createNew', 'create-new', 'Create requests for new operations'], ['endpoints', 'endpoints', 'Move endpoint URLs to the new address (only URLs still equal to the old address)'],
                ['backup', 'backup', 'Save a copy of each request before overwriting it (as a saved response named “Before WSDL refresh”)']] as [keyof Options, string, string][]).map(([k, id, label]) => (
                <label key={k} className="inline-flex items-start gap-2">
                  <input type="checkbox" className="shrink-0 mt-0.5" data-testid={`wsdl-refresh-opt-${id}`} checked={!!opts[k]} onChange={(e) => setOpts((o) => ({ ...o, [k]: e.target.checked }))} />{label}
                </label>
              ))}
              {/* SOAP-REFRESH-DEFAULT: requests of removed operations are kept and marked unless the user picks Delete; no removed ones, no choice. */}
              {plan.removed > 0 && <label className="inline-flex items-center gap-2">Requests of removed operations:
                <select data-testid="wsdl-refresh-opt-removed" value={opts.removed} onChange={(e) => setOpts((o) => ({ ...o, removed: e.target.value as Options['removed'] }))} className="h-7 px-1 rounded border border-border bg-background">
                  <option value="mark">Keep, mark “Not in WSDL”</option><option value="obsolete">Move to “Obsolete” folder</option><option value="delete">Delete</option>
                </select>
              </label>}
              {plan.removed > 0 && opts.removed === 'delete' && plan.removed > plan.protected && <p className="text-danger inline-flex items-center gap-1.5"><TriangleAlert size={14} aria-hidden="true" />Deleted requests and their saved responses cannot be restored.</p>}
              {plan.removed > 0 && opts.removed === 'delete' && plan.protected > 0 && <p className="text-text-muted">{plural(plan.protected, 'request')} with edits, scripts or saved responses {plan.protected === 1 ? 'is' : 'are'} kept and marked “Not in WSDL” unless you check “Delete it anyway”.</p>}
            </section>
          </div>
          {errorBox}
          <div className="px-4 py-3 border-t border-border flex flex-wrap items-center gap-2">
            <span data-testid="wsdl-refresh-summary-line" aria-live="polite" className="text-xs text-text-muted mr-auto">
              {[`${plan.updated} updated`, `${plan.created} created`, `${plan.kept} kept`, ...(plan.removed - plan.protected ? [`${plan.removed - plan.protected} ${REMOVED_LABEL[opts.removed]}`] : []), ...(plan.protected ? [`${plan.protected} ${REMOVED_LABEL.mark}`] : []),
                ...(plan.endpoints ? [plural(plan.endpoints, 'endpoint URL')] : []), ...(plan.snapshots ? [plural(plan.snapshots, 'saved response')] : []), 'schema replaced'].join(' · ')}
            </span>
            <button type="button" onClick={() => { setStep('source'); setError(''); }} disabled={busy} className={`${btn} hover:bg-hover`}>Back</button>
            <button type="button" data-testid="wsdl-refresh-apply" onClick={() => { void apply(); }} disabled={busy}
              aria-label={`Apply changes to ${plan.updated + plan.created + plan.kept + plan.removed} requests`} className={`${btn} bg-primary-strong text-white hover:bg-primary-strong-hover`}>
              {busy && <Loader2 size={14} className="animate-spin" aria-hidden="true" />}{busy ? 'Applying…' : 'Apply changes'}
            </button>
          </div>
        </>)}

        {step === 'done' && result && (<>
          <div data-testid="wsdl-refresh-result" className="p-4 text-sm flex flex-col gap-2">
            <p className="font-semibold inline-flex items-center gap-2"><CircleCheck size={18} className="text-success" aria-hidden="true" />The collection now matches the new WSDL.</p>
            <ul className="list-disc pl-5 text-[13px]">
              <li>{plural(result.updated, 'request')} updated, {result.created} created, {result.kept} kept as they were</li>
              {result.removed - result.protected > 0 && <li>{plural(result.removed - result.protected, 'request')} of removed operations {REMOVED_LABEL[result.removedMode]}</li>}
              {result.protected > 0 && <li>{plural(result.protected, 'request')} of removed operations kept (edits, scripts or saved responses), {REMOVED_LABEL.mark}</li>}
              {(result as any).valuesNotKept > 0 && <li className="text-warning">{plural((result as any).valuesNotKept, 'request')} overwritten without its values (the body was not well-formed XML)</li>}
              {result.endpoints > 0 && <li>{plural(result.endpoints, 'endpoint URL')} set to the new address</li>}
              {result.snapshots > 0 && <li>{plural(result.snapshots, 'response')} saved (named “{result.backupName ?? 'Before WSDL refresh'}”)</li>}
              <li>Validate now uses the new schema · members see the changes live</li>
            </ul>
          </div>
          <div className="px-4 py-3 border-t border-border flex justify-end"><button type="button" data-testid="wsdl-refresh-done" onClick={onClose} className={`${btn} bg-primary-strong text-white`}>Done</button></div>
        </>)}
      </DialogPanel>
    </ModalOverlay>
  );
}
