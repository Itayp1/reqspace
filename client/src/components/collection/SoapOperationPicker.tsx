import { useEffect, useMemo, useRef, useState } from 'react';
import { create } from 'zustand';
import { X, Search, Info, FileUp, RotateCw, TriangleAlert } from 'lucide-react';
import api from '../../api/axios';
import { DialogPanel } from '../ui/Dialog';
import { ModalOverlay } from '../common/ModalOverlay';
import { useEscape } from '../../hooks/useEscape';
import { useCollectionStore, type Folder, type ApiRequest } from '../../store/collectionStore';
import { useRequestStore } from '../../store/requestStore';
import { useToastStore } from '../../store/toastStore';

export interface StoredSchema { id: string; name: string; sourceUrl?: string | null; sourceKind?: string | null; refreshedAt?: string | null; refreshedBy?: string | null; operationCount?: number }

/**
 * The WSDLs stored with each collection, loaded when a collection is expanded, and the operation keys of each
 * (a linked request whose operation is not among them is "Not in WSDL").
 */
export const useCollectionSchemas = create<{ byCollection: Record<string, StoredSchema[]>; opKeys: Record<string, string[]>; fileCounts: Record<string, number>; load: (collectionId: string) => Promise<void> }>((set) => ({
  byCollection: {},
  opKeys: {},
  fileCounts: {},
  load: async (collectionId) => {
    try {
      const res = await api.get(`/collections/${collectionId}/schemas`);
      const list: StoredSchema[] = (res.data as any[]).map((x) => ({ id: x.id ?? x._id, name: x.name, sourceUrl: x.sourceUrl ?? null, sourceKind: x.sourceKind ?? null, refreshedAt: x.refreshedAt ?? null, refreshedBy: x.refreshedBy ?? null, operationCount: x.operationCount }));
      set((s) => ({ byCollection: { ...s.byCollection, [collectionId]: list } }));
      const keys = await Promise.all(list.map((x) => api.get(`/schemas/${x.id}/operations`).then((r) => {
        const out: string[] = [];
        for (const sv of r.data?.services ?? []) for (const p of sv.ports ?? []) for (const o of p.operations ?? []) out.push(o.key);
        return [x.id, out, Number(r.data?.files ?? 0)] as const;
      }).catch(() => null)));
      const ok = keys.filter((k): k is readonly [string, string[], number] => !!k);
      set((s) => ({ opKeys: { ...s.opKeys, ...Object.fromEntries(ok.map(([id, k]) => [id, k])) }, fileCounts: { ...s.fileCounts, ...Object.fromEntries(ok.map(([id, , n]) => [id, n])) } }));
    } catch { /* no menu item then */ }
  },
}));

/** A linked request whose operation the stored WSDL no longer has (null: not known yet). */
export const notInWsdl = (keys: string[] | undefined, operation: string): boolean | null =>
  !keys ? null : !keys.some((k) => k === operation || k.endsWith(`/${operation}`));

interface Op { key: string; name: string; soapAction: string; style: 'document' | 'rpc'; use?: 'literal' | 'encoded'; input: { ns: string; local: string } | null; output: { ns: string; local: string } | null; oneWay: boolean; faults: string[] }
interface Ops { id: string; name: string; services: { name: string; ports: { name: string; soapVersion: string; address: string; operations: Op[] }[] }[] }

/** Every folder of a collection, depth first, with its path ("QuoteService / QuoteSoap"). */
function folderPaths(collectionId: string): { id: string; path: string; name: string }[] {
  const byParent = useCollectionStore.getState().foldersByCollection;
  const out: { id: string; path: string; name: string }[] = [];
  const walk = (key: string, prefix: string) => {
    const list = byParent[key];
    if (!Array.isArray(list)) return;
    for (const f of list as Folder[]) {
      if (f.collectionId !== collectionId) continue;
      const path = prefix ? `${prefix} / ${f.name}` : f.name;
      out.push({ id: f._id, path, name: f.name });
      walk(f._id, path);
    }
  };
  walk(collectionId, '');
  return out;
}

/** Requests already linked to an operation, in the folder a new one would go to. */
function existingCount(collectionId: string, key: string, port: string, target: string): number {
  const folders = folderPaths(collectionId);
  const inFolder = (folderId: string | null | undefined) =>
    target === 'auto' ? !!folderId && folders.find((f) => f.id === folderId)?.name === port
      : target === 'root' ? !folderId : folderId === target;
  let n = 0;
  for (const list of Object.values(useCollectionStore.getState().requestsByFolder)) {
    if (!Array.isArray(list)) continue;
    for (const r of list as ApiRequest[]) {
      const link = (r as any).settings?.schema;
      if (r.collectionId === collectionId && link && (link.operation === key || key.endsWith(`/${link.operation}`)) && inFolder(r.folderId)) n++;
    }
  }
  return n;
}

const qn = (q: { local: string } | null) => (q ? `tns:${q.local}` : '');

/**
 * "New SOAP request…": pick operations of a stored WSDL and create linked requests (URL, headers and a sample body,
 * as the import makes them). From a folder the requests go into it; from the collection into each port's folder.
 */
export function SoapOperationPicker({ collectionId, folderId, onClose }: { collectionId: string; folderId?: string | null; onClose: () => void }) {
  const schemas = useCollectionSchemas((s) => s.byCollection[collectionId]);
  const [schemaId, setSchemaId] = useState<string | null>(schemas?.[0]?.id ?? null);
  const [ops, setOps] = useState<Ops | null>(null);
  const [missing, setMissing] = useState(false);
  // UX P2-16: a load error that is not a 404 (the WSDL is still there): its own state, with Retry.
  const [loadError, setLoadError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [q, setQ] = useState('');
  const [sel, setSel] = useState<string[]>([]);
  const [target, setTarget] = useState<string>(folderId ?? 'auto');
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const trigger = useRef<Element | null>(document.activeElement);
  const close = () => { onClose(); (trigger.current as HTMLElement | null)?.focus?.(); };
  useEscape(busy ? undefined : close);
  const toast = useToastStore((s) => s.addToast);

  useEffect(() => { if (!schemas) void useCollectionSchemas.getState().load(collectionId); }, [collectionId, schemas]);
  useEffect(() => { if (!schemaId && schemas?.length) setSchemaId(schemas[0].id); if (schemas && !schemas.length) setMissing(true); }, [schemas, schemaId]);
  useEffect(() => {
    if (!schemaId) return;
    let live = true;
    setOps(null); setMissing(false); setLoadError(''); setSel([]);
    api.get(`/schemas/${schemaId}/operations`).then((r) => { if (live) setOps(r.data); })
      .catch((e) => { if (live) { if (e?.response?.status === 404) setMissing(true); else setLoadError(e?.response?.data?.message || e?.message || 'Network error'); } });
    return () => { live = false; };
  }, [schemaId, attempt]);
  useEffect(() => { searchRef.current?.focus(); }, [ops]);

  const groups = useMemo(() => {
    if (!ops) return [];
    const needle = q.trim().toLowerCase();
    const hit = (o: Op) => !needle || [o.name, o.soapAction, o.input?.local, o.output?.local, ...o.faults].some((x) => x && x.toLowerCase().includes(needle));
    return ops.services.flatMap((s) => s.ports.map((p) => ({ svc: s.name, port: p, ops: p.operations.filter(hit) }))).filter((g) => g.ops.length);
  }, [ops, q]);
  const allOps = useMemo(() => groups.flatMap((g) => g.ops.map((o) => ({ o, port: g.port.name }))), [groups]);
  const one = sel.length === 1 ? allOps.find((x) => x.o.key === sel[0]) : undefined;
  // Selected rows the search hides are still created: the footer says so.
  const hiddenSel = sel.filter((k) => !allOps.some((x) => x.o.key === k)).length;
  const dup = one ? existingCount(collectionId, one.o.key, one.port, target) : 0;
  const defName = one ? (dup ? `${one.o.name} (${dup + 1})` : one.o.name) : '';
  const folders = useMemo(() => folderPaths(collectionId), [collectionId]);
  const collectionName = useCollectionStore.getState().collections.find((c) => c._id === collectionId)?.name ?? 'Collection';
  const scope = folderId ? `Folder ${folders.find((f) => f.id === folderId)?.path ?? ''}` : `Collection ${collectionName}`;

  const toggle = (key: string, on?: boolean) => { setSel((s) => ((on ?? !s.includes(key)) ? (s.includes(key) ? s : [...s, key]) : s.filter((k) => k !== key))); setName(''); };

  const createRequests = async (keys = sel) => {
    if (!keys.length || !schemaId || busy) return;
    setBusy(true);
    try {
      const res = await api.post(`/schemas/${schemaId}/requests`, {
        operations: keys, folderId: target === 'auto' ? 'auto' : target === 'root' ? null : target,
        ...(keys.length === 1 && name.trim() ? { name: name.trim() } : {}),
      });
      const cs = useCollectionStore.getState();
      for (const f of res.data.folders as Folder[]) cs.applyFolderUpserted(f);
      for (const r of res.data.requests as ApiRequest[]) cs.applyRequestUpserted(r);
      cs.openCollection(collectionId);
      const created = res.data.requests as any[];
      onClose();
      if (created.length === 1) {
        const r = created[0];
        // The sample body is what to fill in: open on Body.
        useRequestStore.getState().setActiveRequest({ ...r, tabType: 'request', params: r.params || [], headers: r.headers || [], auth: r.auth || { type: 'none' }, body: r.body || { mode: 'none' } }, {
          createdNote: `Request "${r.name}" created - not opened (tab limit)`,
          onOpen: () => setTimeout(() => window.dispatchEvent(new CustomEvent('select-request-tab', { detail: 'Body' })), 0),
        });
      } else {
        const { revealState } = await import('./CollectionExplorer');
        // Open each target folder and the folders above it.
        const all = [...(res.data.folders as Folder[]), ...Object.values(useCollectionStore.getState().foldersByCollection).flatMap((l) => (Array.isArray(l) ? l : []))];
        for (const r of created) {
          let f: string | null | undefined = r.folderId;
          for (let guard = 0; f && guard < 50; guard++) { revealState.open.add(f); f = all.find((x) => x._id === f)?.parentFolderId; }
        }
        window.dispatchEvent(new CustomEvent('reveal-in-tree'));
        // Where they went: "in S / B" (one port), else the folder or the collection.
        const ports = [...new Set(keys.map((k) => ops?.services.flatMap((sv) => sv.ports.filter((p) => p.operations.some((o) => o.key === k)).map((p) => `${sv.name} / ${p.name}`))[0] ?? ''))];
        const where = target === 'auto' ? (ports.length === 1 ? ports[0] : `${ports.length} port folders`) : target === 'root' ? collectionName : folders.find((f) => f.id === target)?.path ?? collectionName;
        toast('success', `Created ${created.length} requests in ${where}`);
      }
    } catch (e: any) {
      setBusy(false);
      toast('error', e?.response?.data?.message || 'The requests could not be created');
    }
  };

  const onListKey = (e: React.KeyboardEvent) => {
    const ins = [...(listRef.current?.querySelectorAll<HTMLInputElement>('input[type=checkbox]') ?? [])];
    const k = ins.indexOf(e.target as HTMLInputElement);
    if (k < 0) return;
    if (e.key === 'ArrowDown') { e.preventDefault(); ins[Math.min(k + 1, ins.length - 1)].focus(); }
    if (e.key === 'ArrowUp') { e.preventDefault(); if (k) ins[k - 1].focus(); else searchRef.current?.focus(); }
    if (e.key === 'Enter') { e.preventDefault(); const key = (e.target as HTMLInputElement).dataset.key!; void createRequests(sel.length ? sel : [key]); }
  };

  return (
    <ModalOverlay className="max-sm:items-end" onMouseDown={(e) => { if (e.target === e.currentTarget && !busy) close(); }}>
      <DialogPanel role="dialog" aria-modal="true" aria-labelledby="soap-op-title" data-testid="soap-op-picker" className="max-w-[640px] h-[min(640px,90dvh)] max-sm:rounded-b-none">
        <div className="flex items-start justify-between gap-3 px-4 py-3 border-b border-border">
          <div className="min-w-0">
            <h2 id="soap-op-title" className="font-semibold">New SOAP request</h2>
            <p className="text-xs text-text-muted truncate">From <span className="font-mono">{ops?.name ?? schemas?.find((s) => s.id === schemaId)?.name ?? '…'}</span> · {scope}</p>
          </div>
          <button type="button" data-testid="soap-op-close" aria-label="Close" onClick={close} className="p-1 rounded hover:bg-hover"><X size={16} aria-hidden="true" /></button>
        </div>
        <div className="flex gap-2 px-4 py-2 border-b border-border">
          <div className="flex-1 flex items-center gap-1.5 border border-border rounded px-2 focus-within:border-focus focus-within:ring-2 focus-within:ring-focus bg-background">
            <Search size={14} className="text-text-muted" aria-hidden="true" />
            <input ref={searchRef} type="search" data-testid="soap-op-search" aria-label="Search operations" placeholder="Search operations, elements, SOAPAction…"
              value={q} disabled={missing || !!loadError} onChange={(e) => setQ(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'ArrowDown') { e.preventDefault(); listRef.current?.querySelector<HTMLInputElement>('input[type=checkbox]')?.focus(); }
                if (e.key === 'Enter' && sel.length) { e.preventDefault(); void createRequests(); }
              }}
              className="flex-1 bg-transparent outline-none focus-visible:outline-none! py-1.5 text-sm" />
          </div>
          {(schemas?.length ?? 0) > 1 && (
            <select data-testid="soap-op-schema" aria-label="WSDL" value={schemaId ?? ''} onChange={(e) => setSchemaId(e.target.value)}
              className="border border-border rounded px-2 text-sm bg-background">
              {schemas!.map((s) => <option key={s.id} value={s.id} dir="auto">{s.name}</option>)}
            </select>
          )}
        </div>
        <div ref={listRef} onKeyDown={onListKey} aria-label="Operations" className="flex-1 overflow-y-auto px-2 py-2 min-h-0">
          {missing ? (
            <div data-testid="soap-op-schema-missing" className="flex flex-col items-center text-center gap-1.5 py-10 text-sm text-text-muted">
              <Info size={18} aria-hidden="true" />
              <b className="text-text">The WSDL is no longer stored with this collection</b>
              Import it again to create SOAP requests from its operations.
              <button type="button" data-testid="soap-op-import-wsdl" onClick={() => { close(); window.dispatchEvent(new CustomEvent('open-import', { detail: { tab: 'wsdl' } })); }}
                className="mt-2 h-8 px-3 inline-flex items-center gap-1.5 rounded border border-border bg-surface text-text hover:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"><FileUp size={14} aria-hidden="true" />Import WSDL…</button>
            </div>
          ) : loadError ? (
            <div data-testid="soap-op-error" role="alert" className="flex flex-col items-center text-center gap-1.5 py-10 text-sm text-text-muted">
              <TriangleAlert size={18} className="text-danger" aria-hidden="true" />
              <b className="text-text">The operations could not be loaded</b>
              {loadError}
              <button type="button" data-testid="soap-op-retry" onClick={() => setAttempt((n) => n + 1)}
                className="mt-2 h-8 px-3 inline-flex items-center gap-1.5 rounded border border-border bg-surface text-text hover:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"><RotateCw size={14} aria-hidden="true" />Retry</button>
            </div>
          ) : !ops ? (
            <div aria-busy="true" aria-label="Loading operations" className="flex flex-col gap-2 p-2">
              {Array.from({ length: 5 }, (_, i) => <div key={i} className="h-10 rounded bg-hover animate-pulse" />)}
            </div>
          ) : !groups.length ? (
            <div data-testid="soap-op-empty" className="flex flex-col items-center text-center gap-2 py-10 text-sm text-text-muted">
              <Search size={18} aria-hidden="true" />
              No operation matches “{q}”.
              <button type="button" className="px-2 py-1 rounded border border-border hover:bg-hover" onClick={() => { setQ(''); searchRef.current?.focus(); }}>Clear search</button>
            </div>
          ) : groups.map((g) => {
            const keys = g.ops.map((o) => o.key);
            const allSel = keys.every((k) => sel.includes(k));
            const gid = `soap-g-${g.svc}-${g.port.name}`.replace(/[^\w-]/g, '_');
            return (
              <div key={`${g.svc}/${g.port.name}`} role="group" aria-labelledby={gid} className="mb-3">
                <div className="flex items-center gap-2 px-2 py-1 text-xs">
                  <span id={gid} dir="auto" className="font-semibold">{g.svc} / {g.port.name}</span>
                  <span data-testid="soap-op-version" className={`px-1.5 rounded ${g.port.soapVersion === '1.2' ? 'bg-info-subtle text-info' : 'bg-hover text-text-muted'}`}>SOAP {g.port.soapVersion}</span>
                  <span className="font-mono text-text-muted truncate min-w-0 flex-1" title={g.port.address}>{g.port.address}</span>
                  <button type="button" className="text-primary-strong dark:text-primary hover:underline shrink-0" aria-label={`${allSel ? 'Clear' : 'Select all'} operations of ${g.port.name}`}
                    onClick={() => { setSel((s) => (allSel ? s.filter((k) => !keys.includes(k)) : [...new Set([...s, ...keys])])); setName(''); }}>
                    {allSel ? 'Clear' : `Select all ${g.ops.length}`}
                  </button>
                </div>
                {g.ops.map((o) => {
                  const ex = existingCount(collectionId, o.key, g.port.name, target);
                  const mid = `om-${o.key}`.replace(/[^\w-]/g, '_');
                  return (
                    <label key={o.key} data-testid="soap-op-row" data-op={o.key} onDoubleClick={() => void createRequests([o.key])}
                      className={`grid grid-cols-[auto_minmax(0,1fr)_auto] gap-x-2 items-center px-2 py-1.5 rounded cursor-pointer text-sm ${sel.includes(o.key) ? 'bg-primary/10' : 'hover:bg-hover'}`}>
                      {/* A 24px target: the box itself plus the label around it (tapping the meta line toggles too). */}
                      <input type="checkbox" data-key={o.key} checked={sel.includes(o.key)} onChange={(e) => toggle(o.key, e.target.checked)} aria-describedby={mid} className="size-6 sm:size-4 m-0" />
                      <span data-testid="soap-op-row-name" dir="auto" className="font-medium break-words min-w-0">{o.name}</span>
                      <span className="flex flex-wrap justify-end gap-1 text-2xs">
                        {o.use === 'encoded' ? <span className="px-1 rounded bg-warning-subtle text-warning" title="SOAP encoding: the body cannot be validated">rpc · encoded</span>
                          : o.style === 'rpc' ? <span className="px-1 rounded bg-hover text-text-muted">rpc</span> : null}
                        {o.oneWay && <span className="px-1 rounded bg-hover text-text-muted" title="No output message">one-way</span>}
                        {ex > 0 && <span className="px-1 rounded border border-border text-text-muted" title="Requests for this operation already there">{ex} in folder</span>}
                      </span>
                      <span id={mid} className="col-span-full sm:col-start-2 sm:col-span-2 flex flex-wrap gap-x-3 text-xs text-text-muted min-w-0">
                        {o.input && <span className="min-w-0">in <span className="font-mono break-all">{qn(o.input)}</span></span>}
                        {o.output && <span className="min-w-0">out <span className="font-mono break-all">{qn(o.output)}</span></span>}
                        {o.faults.length > 0 && <span className="min-w-0">faults <span className="font-mono break-all">{o.faults.join(', ')}</span></span>}
                        <span className="min-w-0">{g.port.soapVersion === '1.2' ? 'action' : 'SOAPAction'} <span className="font-mono break-all">"{o.soapAction}"</span></span>
                      </span>
                    </label>
                  );
                })}
              </div>
            );
          })}
        </div>
        <div className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-2 items-center px-4 py-2 border-t border-border text-sm">
          <label htmlFor="soap-op-target">Save in</label>
          <select id="soap-op-target" data-testid="soap-op-target" value={target} onChange={(e) => setTarget(e.target.value)} className="border border-border rounded px-2 py-1 bg-background min-w-0">
            <option value="auto">Each operation's port folder</option>
            {folders.map((f) => <option key={f.id} value={f.id}>{f.path}</option>)}
            <option value="root">Collection root</option>
          </select>
          {one && (
            <>
              <label htmlFor="soap-op-name">Name</label>
              <input id="soap-op-name" data-testid="soap-op-name" dir="auto" value={name || defName} onChange={(e) => setName(e.target.value)} maxLength={200}
                className="border border-border rounded px-2 py-1 bg-background min-w-0" />
              {dup > 0 && <span className="col-span-2 text-xs text-text-muted"><bdi>{one.o.name}</bdi> already exists there; this one is saved as a new request next to it.</span>}
            </>
          )}
        </div>
        <div className="flex items-center gap-2 px-4 py-3 border-t border-border">
          <span data-testid="soap-op-selected" className="flex-1 text-xs text-text-muted" aria-live="polite">{sel.length ? `${sel.length} selected${hiddenSel ? ` (${hiddenSel} hidden by the search)` : ''}` : 'Select one or more operations, or double-click one to create it'}</span>
          <button type="button" data-testid="soap-op-cancel" onClick={close} disabled={busy} className="disabled:opacity-50 px-3 py-1.5 rounded border border-border hover:bg-hover text-sm">Cancel</button>
          <button type="button" data-testid="soap-op-create" disabled={!sel.length || busy} onClick={() => void createRequests()}
            className="px-3 py-1.5 rounded bg-primary-strong text-white text-sm font-medium disabled:opacity-50">
            {busy ? 'Creating…' : sel.length > 1 ? `Create ${sel.length} requests` : 'Create request'}
          </button>
        </div>
      </DialogPanel>
    </ModalOverlay>
  );
}
