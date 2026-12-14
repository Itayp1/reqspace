import React, { useEffect, useRef, useState } from 'react';
import { X, Plus } from 'lucide-react';
import { useScrollFade } from '../common/useScrollFade';
import { ModalOverlay } from '../common/ModalOverlay';
import { useCollectionStore, type Folder } from '../../store/collectionStore';
import api from '../../api/axios';
import { ScriptEditor } from '../request/ScriptEditor';
import { AuthEditor } from '../request/AuthEditor';
import type { RequestAuth } from '../../store/requestStore';
import { useSaveShortcut } from '../../hooks/useSaveShortcut';
import { useCollectionSchemas, type StoredSchema } from './SoapOperationPicker';
import { useWsdlRefresh } from './WsdlRefreshDialog';
import { useToastStore } from '../../store/toastStore';
import { useCanEditCollection } from '../../utils/collectionAccess';
import { DescriptionEditor, DESCRIPTION_TOO_LONG, type DescriptionMode } from '../common/Description';
import { DESCRIPTION_LIMIT } from '../../utils/markdown';
import ConfirmModal from '../common/ConfirmModal';
import { confirmDiscardEdits } from '../../utils/dialog';
import { useEnvironmentStore } from '../../store/environmentStore';
import { useRequestStore } from '../../store/requestStore';
import { MAX_COLLECTION_ENVIRONMENTS, attachEnvironment, attachedEnvironments, canAttachEnvironments, detachEnvironment, makeDefaultEnvironment, definedOutsideEnvironments, missingIn, usedNamesOfCollection } from '../../utils/collectionEnvironments';

interface GroupEditModalProps {
  type: 'collection' | 'folder';
  id: string;
  name: string;
  /** Open on this tab (the Body tab's "Open WSDL source"); else Description. */
  initialTab?: 'wsdl' | 'description' | 'environments';
  onClose: () => void;
}

export const GroupEditModal: React.FC<GroupEditModalProps> = ({ type, id, name, initialTab, onClose }) => {
  // There's no flat top-level `folders` list — folders are keyed by direct
  // parent (a folder id for nested ones, else the collection id), so finding
  // one by id alone means searching every bucket.
  const { collections, foldersByCollection, setCollections, applyFolderUpserted } = useCollectionStore();
  const allFolders = Object.values(foldersByCollection).filter((v): v is Folder[] => Array.isArray(v)).flat();
  const item = type === 'collection'
    ? collections.find(c => c._id === id)
    : allFolders.find(f => f._id === id);

  const tabsFade = useScrollFade();
  const [activeTab, setActiveTab] = useState<'description' | 'variables' | 'environments' | 'auth' | 'prerequest' | 'test' | 'wsdl'>(initialTab === 'environments' && type !== 'collection' ? 'description' : initialTab ?? 'description');
  const environments = useEnvironmentStore((s) => s.environments);
  const wsdls = useCollectionSchemas((s) => (type === 'collection' ? s.byCollection[id] : undefined));
  useEffect(() => { if (type === 'collection') void useCollectionSchemas.getState().load(id); }, [type, id]);
  const [variables, setVariables] = useState<any[]>(type === 'collection' && item ? (item as any).variables || [] : []);
  const [preRequestScript, setPreRequestScript] = useState<string>(item?.preRequestScript || '');
  const [testScript, setTestScript] = useState<string>(item?.testScript || '');
  // Ancestor auth — this is what a request set to `inherit` resolves against.
  // A folder defaults to `inherit` (pass its collection's auth through); a
  // collection is the top of the chain, so it defaults to `none`.
  const [auth, setAuth] = useState<RequestAuth>(
    ((item as any)?.auth as RequestAuth) || { type: type === 'folder' ? 'inherit' : 'none' }
  );
  const savedDescription = (item as { description?: string | null } | undefined)?.description ?? '';
  const [description, setDescription] = useState<string>(savedDescription);
  const [descMode, setDescMode] = useState<DescriptionMode>(savedDescription.trim() ? 'preview' : 'write');
  const [loading, setLoading] = useState(false);
  const [askDiscard, setAskDiscard] = useState(false);

  // What the dialog opened with: anything different is an unsaved change (Unsaved changes, Discard changes?).
  const snapshot = () => JSON.stringify([description, variables, auth, preRequestScript, testScript]);
  const initial = useRef<string | null>(null);
  if (initial.current === null) initial.current = snapshot();
  const dirty = snapshot() !== initial.current;
  const requestClose = () => { if (dirty) setAskDiscard(true); else onClose(); };
  // R5-SETTINGS-LOST-UPDATE: the settings version this draft started from. Someone else's newer save (live, or the
  // server's 409 on Save) shows a banner; Save never overwrites it silently.
  const live = item as { version?: number; updatedByName?: string } | undefined;
  const baseVersion = useRef<number>(live?.version ?? 0);
  const [stale, setStale] = useState<{ by: string; current: any } | null>(null);
  const [, rerender] = useState(0);
  const newest: any = stale && (stale.current.version ?? 0) >= (live?.version ?? 0) ? stale.current : live;
  const newerBy: string = (newest === stale?.current ? stale?.by : live?.updatedByName) || 'someone';
  const hasNewer = (newest?.version ?? 0) > baseVersion.current;
  const loadServerVersion = async () => {
    if (dirty && !(await confirmDiscardEdits())) return;
    const src = newest;
    const d: string = src.description ?? '';
    const v: any[] = type === 'collection' ? src.variables || [] : [];
    const a: RequestAuth = src.auth || { type: type === 'folder' ? 'inherit' : 'none' };
    const pre: string = src.preRequestScript || '';
    const test: string = src.testScript || '';
    setDescription(d); setDescMode(d.trim() ? 'preview' : 'write'); setVariables(v); setAuth(a); setPreRequestScript(pre); setTestScript(test);
    initial.current = JSON.stringify([d, v, a, pre, test]);
    baseVersion.current = src.version ?? 0;
    setStale(null);
  };
  const keepMyEdits = () => { baseVersion.current = newest?.version ?? baseVersion.current; setStale(null); rerender((n) => n + 1); };
  const requestCloseRef = useRef(requestClose);
  requestCloseRef.current = requestClose;

  useEffect(() => {
    // The Discard changes? dialog handles its own Escape first (Keep editing).
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !e.defaultPrevented) { e.preventDefault(); requestCloseRef.current(); } };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const handleSaveRef = useRef<() => void>(() => {});
  useSaveShortcut(() => { if (!loading) handleSaveRef.current(); });

  if (!item) return null;

  const handleUpdateVar = (index: number, field: string, val: any) => {
    const next = [...variables];
    next[index] = { ...next[index], [field]: val };
    setVariables(next);
  };

  const handleAddVar = () => setVariables([...variables, { key: '', value: '', enabled: true }]);
  const handleRemoveVar = (index: number) => setVariables(variables.filter((_, i) => i !== index));

  const descriptionChanged = description !== savedDescription;
  const tooLong = () => {
    useToastStore.getState().addToast('error', DESCRIPTION_TOO_LONG, undefined, 'Not saved');
    setActiveTab('description');
  };

  const handleSave = async () => {
    // An imported description longer than the limit is kept; only a changed one has to fit.
    if (descriptionChanged && description.length > DESCRIPTION_LIMIT) { tooLong(); return; }
    setLoading(true);
    try {
      const payload: any = {
        auth,
        preRequestScript,
        testScript,
        baseVersion: baseVersion.current,
      };
      if (descriptionChanged) payload.description = description;
      
      if (type === 'collection') {
        payload.variables = variables.filter(v => v.key.trim() !== '');
        const res = await api.put(`/collections/${id}`, payload);
        setCollections(collections.map(c => c._id === id ? { ...c, description: res.data.description, variables: res.data.variables, auth: res.data.auth, preRequestScript: res.data.preRequestScript, testScript: res.data.testScript, version: res.data.version } : c));
      } else {
        const res = await api.put(`/folders/${id}`, payload);
        applyFolderUpserted(res.data);
      }
      onClose();
    } catch (err: any) {
      if (err?.response?.data?.code === 'DESCRIPTION_TOO_LONG') { tooLong(); return; }
      if (err?.response?.status === 409 && err.response.data?.code === 'STALE' && err.response.data.current) {
        const cur = err.response.data.current;
        setStale({ by: cur.updatedByName || 'someone', current: cur });
        return;
      }
      console.error('Failed to save', err);
    } finally {
      setLoading(false);
    }
  };
  handleSaveRef.current = handleSave;

  return (
    <>
    <ModalOverlay onClick={requestClose}>
      <div role="dialog" aria-modal="true" aria-label={`Edit ${type} ${name}`} className="bg-background text-text border border-border rounded-lg shadow-2xl w-full max-w-3xl flex flex-col h-[70vh] overflow-hidden" onClick={e => e.stopPropagation()}>
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-border">
          <div>
            <h2 className="text-base font-semibold truncate" title={name}>Edit {type === 'collection' ? 'Collection' : 'Folder'} — {name}</h2>
          </div>
          <button aria-label="Close" onClick={requestClose} className="p-1 pointer-coarse:p-2.5 rounded text-text-muted hover:text-text hover:bg-surface outline-none focus-visible:ring-2 focus-visible:ring-primary/40"><X size={16} aria-hidden="true" /></button>
        </div>

        {hasNewer && (
          <div data-testid="group-conflict-banner" role="status" className="px-4 py-1.5 text-xs bg-warning-subtle text-text border-b border-warning/30 flex flex-wrap items-center gap-2">
            <span className="mr-auto">A newer version was saved by {newerBy}. Your unsaved edits are still here; saving asks before overwriting it.</span>
            <button type="button" data-testid="group-conflict-load" onClick={() => void loadServerVersion()} className="h-7 px-2.5 rounded bg-primary-strong text-white">Load server version</button>
            <button type="button" data-testid="group-conflict-keep" onClick={keepMyEdits} className="h-7 px-2.5 rounded border border-border hover:bg-hover">Keep my edits</button>
          </div>
        )}

        <div {...tabsFade} className="flex border-b border-border px-4 pt-2 overflow-x-auto scrollbar-hide">
          <button
            data-testid="group-tab-Description"
            className={`px-4 py-2 text-sm font-medium border-b-2 whitespace-nowrap outline-none focus-visible:ring-2 focus-visible:ring-primary/40 ${activeTab === 'description' ? 'border-primary text-primary-strong dark:text-primary' : 'border-transparent text-text-muted hover:text-text'}`}
            onClick={() => setActiveTab('description')}
          >
            Description
          </button>
          {type === 'collection' && (
            <button
              data-testid="group-edit-variables-tab"
              className={`px-4 py-2 text-sm font-medium border-b-2 whitespace-nowrap outline-none focus-visible:ring-2 focus-visible:ring-primary/40 ${activeTab === 'variables' ? 'border-primary text-primary-strong dark:text-primary' : 'border-transparent text-text-muted hover:text-text'}`}
              onClick={() => setActiveTab('variables')}
            >
              Variables{variables.filter((v) => v.key?.trim()).length > 0 && <span data-testid="group-variables-count" className="ml-1.5 text-text-muted">{variables.filter((v) => v.key?.trim()).length}</span>}
            </button>
          )}
          {type === 'collection' && (() => {
            const n = attachedEnvironments(item as any, environments).length;
            return (
              <button
                data-testid="group-edit-tab-Environments"
                className={`px-4 py-2 text-sm font-medium border-b-2 whitespace-nowrap outline-none focus-visible:ring-2 focus-visible:ring-primary/40 ${activeTab === 'environments' ? 'border-primary text-primary-strong dark:text-primary' : 'border-transparent text-text-muted hover:text-text'}`}
                onClick={() => setActiveTab('environments')}
              >
                Environments{n > 0 && <span className="ml-1.5 text-text-muted">{n}</span>}
              </button>
            );
          })()}
          <button
            data-testid="group-edit-auth-tab"
            className={`px-4 py-2 text-sm font-medium border-b-2 whitespace-nowrap outline-none focus-visible:ring-2 focus-visible:ring-primary/40 ${activeTab === 'auth' ? 'border-primary text-primary-strong dark:text-primary' : 'border-transparent text-text-muted hover:text-text'}`}
            onClick={() => setActiveTab('auth')}
          >
            Authorization
          </button>
          <button
            data-testid="group-edit-prerequest-tab"
            className={`px-4 py-2 text-sm font-medium border-b-2 whitespace-nowrap outline-none focus-visible:ring-2 focus-visible:ring-primary/40 ${activeTab === 'prerequest' ? 'border-primary text-primary-strong dark:text-primary' : 'border-transparent text-text-muted hover:text-text'}`}
            onClick={() => setActiveTab('prerequest')}
          >
            Pre-request Script
          </button>
          <button
            data-testid="group-edit-test-tab"
            className={`px-4 py-2 text-sm font-medium border-b-2 whitespace-nowrap outline-none focus-visible:ring-2 focus-visible:ring-primary/40 ${activeTab === 'test' ? 'border-primary text-primary-strong dark:text-primary' : 'border-transparent text-text-muted hover:text-text'}`}
            onClick={() => setActiveTab('test')}
          >
            Tests
          </button>
          {(wsdls?.length ?? 0) > 0 && (
            <button
              data-testid="group-edit-wsdl-tab"
              className={`px-4 py-2 text-sm font-medium border-b-2 whitespace-nowrap outline-none focus-visible:ring-2 focus-visible:ring-primary/40 ${activeTab === 'wsdl' ? 'border-primary text-primary-strong dark:text-primary' : 'border-transparent text-text-muted hover:text-text'}`}
              onClick={() => setActiveTab('wsdl')}
            >
              WSDL
            </button>
          )}
        </div>

        <div className="flex-1 overflow-y-auto p-4 flex flex-col min-h-0 bg-surface">
          {activeTab === 'description' && (
            <DescriptionEditor
              kind={type}
              testBase="group-desc"
              editable
              value={description}
              onChange={setDescription}
              mode={descMode}
              onMode={setDescMode}
            />
          )}

          {activeTab === 'variables' && type === 'collection' && (
            <div className="flex-1 overflow-y-auto border border-border rounded bg-background">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-border text-text-muted bg-surface font-medium">
                    <th className="p-2 w-8"><span className="sr-only">Enabled</span></th>
                    <th className="p-2">Variable</th>
                    <th className="p-2">Value</th>
                    <th className="p-2 w-10"></th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border font-mono text-text">
                  {variables.map((v, i) => (
                    <tr key={i} className="hover:bg-surface">
                      <td className="p-2 text-center">
                        <input type="checkbox" checked={v.enabled} onChange={e => handleUpdateVar(i, 'enabled', e.target.checked)} className="cursor-pointer accent-primary" />
                      </td>
                      <td className="p-1">
                        <input type="text" data-testid={`group-var-key-${i}`} value={v.key} onChange={e => handleUpdateVar(i, 'key', e.target.value)} className="w-full p-2 bg-transparent outline-none focus-visible:bg-surface placeholder:text-text-muted" placeholder="New key" />
                      </td>
                      <td className="p-1">
                        <input type="text" data-testid={`group-var-val-${i}`} value={v.value} onChange={e => handleUpdateVar(i, 'value', e.target.value)} className="w-full p-2 bg-transparent outline-none focus-visible:bg-surface placeholder:text-text-muted" placeholder="Value" />
                      </td>
                      <td className="p-2 text-center">
                        <button aria-label="Remove variable" onClick={() => handleRemoveVar(i)} className="text-text-muted hover:text-danger outline-none focus-visible:ring-2 focus-visible:ring-primary/40 rounded"><X size={14} aria-hidden="true" /></button>
                      </td>
                    </tr>
                  ))}
                  <tr className="hover:bg-surface cursor-pointer" onClick={handleAddVar} data-testid="group-add-var-btn">
                    <td className="p-2"></td>
                    <td className="p-2 text-text-muted font-sans text-sm" colSpan={3}><span className="inline-flex items-center gap-1"><Plus className="w-4 h-4" aria-hidden="true" />Add variable</span></td>
                  </tr>
                </tbody>
              </table>
            </div>
          )}

          {activeTab === 'environments' && type === 'collection' && (
            <CollectionEnvironmentsTab collectionId={id} onOpenEnvironment={onClose} />
          )}

          {activeTab === 'auth' && (
            <div className="flex flex-col gap-3" data-testid="group-auth-editor">
              <p className="text-xs text-text-muted">
                Requests in this {type} whose Authorization type is
                <span className="text-text"> Inherit auth from parent </span>
                use this. The nearest ancestor that sets something other than
                Inherit wins, so a folder overrides its collection.
              </p>
              {/* A collection is the top of the chain — it has no parent to
                  inherit from, so that option is hidden there. */}
              <AuthEditor value={auth} onChange={setAuth} hideInherit={type === 'collection'} />
            </div>
          )}

          {activeTab === 'prerequest' && (
            <div className="h-full flex flex-col gap-2">
              <p className="text-xs text-text-muted">Write JavaScript code to execute before sending any request in this {type}.</p>
              <div className="flex-1 min-h-0 border border-border rounded overflow-hidden" data-testid="group-prerequest-editor">
                <ScriptEditor value={preRequestScript} onChange={setPreRequestScript} />
              </div>
            </div>
          )}

          {activeTab === 'wsdl' && type === 'collection' && (
            <div data-testid="collection-wsdl-sources" className="flex flex-col gap-3">
              {(wsdls ?? []).map((s) => <WsdlSourceCard key={s.id} schema={s} collectionId={id} />)}
            </div>
          )}

          {activeTab === 'test' && (
            <div className="h-full flex flex-col gap-2">
              <p className="text-xs text-text-muted">Write JavaScript code to test the response of any request in this {type}.</p>
              <div className="flex-1 min-h-0 border border-border rounded overflow-hidden" data-testid="group-test-editor">
                <ScriptEditor value={testScript} onChange={setTestScript} />
              </div>
            </div>
          )}
        </div>

        {activeTab === 'wsdl' || activeTab === 'environments' ? (
          // UX P3: what this tab changes (URL, refresh) applies at once: nothing to save here.
          <div className="px-5 py-3 border-t border-border flex items-center justify-end gap-2 shrink-0">
            <span className="mr-auto text-xs text-text-muted">Changes on this tab apply at once.</span>
            <button data-testid="group-edit-close-btn" onClick={requestClose} className="px-4 py-2 text-sm text-text border border-border hover:bg-surface rounded transition-colors outline-none focus-visible:ring-2 focus-visible:ring-primary/40">Done</button>
          </div>
        ) : (
        <div className="px-5 py-3 border-t border-border flex items-center justify-end gap-2 shrink-0">
          {dirty && <span data-testid="group-unsaved" className="mr-auto text-xs text-text-muted">Unsaved changes</span>}
          <button data-testid="group-edit-cancel" onClick={requestClose} className="px-4 py-2 text-sm text-text hover:bg-surface rounded transition-colors outline-none focus-visible:ring-2 focus-visible:ring-primary/40">Cancel</button>
          <button data-testid="group-edit-save-btn" onClick={handleSave} disabled={loading} className="px-4 py-2 text-sm bg-primary-strong hover:bg-primary-strong-hover text-white rounded font-medium disabled:opacity-50 transition-colors outline-none focus-visible:ring-2 focus-visible:ring-primary/40 focus-visible:ring-offset-2 focus-visible:ring-offset-background">
            {loading ? 'Saving…' : 'Save'}
          </button>
        </div>
        )}
      </div>
    </ModalOverlay>
      {askDiscard && (
        <ConfirmModal
          testId="discard-dialog"
          title="Discard changes?"
          message={<>Your changes to <bdi className="font-semibold text-text">{name}</bdi> are not saved.</>}
          cancelLabel="Keep editing"
          confirmLabel="Discard"
          cancelTestId="discard-keep"
          confirmTestId="discard-confirm"
          enterConfirms={false}
          onCancel={() => setAskDiscard(false)}
          onConfirm={() => { setAskDiscard(false); onClose(); }}
        />
      )}
    </>
  );
};

/**
 * Edit settings > Environments (docs/plans/collection-environment-spec.md): the environments this collection runs on,
 * default first. Changes apply at once (no Save). Read-only for anyone but a workspace editor with Can edit on it.
 */
function CollectionEnvironmentsTab({ collectionId, onOpenEnvironment }: { collectionId: string; onOpenEnvironment: () => void }) {
  const collection = useCollectionStore((s) => s.collections.find((c) => c._id === collectionId));
  const environments = useEnvironmentStore((s) => s.environments);
  const globals = useEnvironmentStore((s) => s.globalEnvironment);
  const [used, setUsed] = useState<string[]>([]);
  const [pick, setPick] = useState('');
  const [busy, setBusy] = useState(false);
  const pickRef = useRef<HTMLSelectElement>(null);
  useEffect(() => { void usedNamesOfCollection(collectionId).then(setUsed); }, [collectionId]);
  if (!collection) return null;
  const attached = attachedEnvironments(collection, environments);
  const outside = definedOutsideEnvironments(collection);
  const editable = canAttachEnvironments(collectionId);
  const others = environments.filter((e) => !attached.includes(e));
  const usedHere = used.filter((n) => !outside.includes(n) && !(globals?.variables ?? []).some((v) => v.key === n && v.enabled !== false));
  const full = attached.length >= MAX_COLLECTION_ENVIRONMENTS;
  const run = async (fn: () => Promise<unknown>) => { setBusy(true); try { await fn(); } finally { setBusy(false); } };
  const attach = () => {
    const env = others.find((e) => e._id === pick);
    if (!env) { pickRef.current?.focus(); useToastStore.getState().addToast('info', 'Choose an environment first'); return; }
    // Clear the choice only if it is still the one just attached: a choice made while this attach ran stays.
    void run(async () => { if (await attachEnvironment(collectionId, env)) setPick((p) => (p === env._id ? '' : p)); });
  };
  const chip = (n: string) => <code key={n} className="font-mono text-2xs px-1 rounded bg-surface border border-border">{`{{${n}}}`}</code>;
  const chips = (names: string[]) => names.map((n, i) => <span key={n}>{i > 0 && ', '}{chip(n)}</span>);
  return (
    <div data-testid="col-env-tab" className="flex flex-col gap-3 text-sm">
      <p className="text-xs text-text-muted">The environments this collection runs on. Everyone who can open the collection can pick them, limited members too. Secret values stay hidden from viewers and limited members.</p>
      {attached.length === 0 ? (
        <div data-testid="col-env-empty" className="rounded border border-dashed border-border bg-background p-3 flex flex-col gap-1">
          <b>No environments attached</b>
          <span className="text-xs text-text-muted">{usedHere.length ? <>Requests here use {chips(usedHere)}. Attach the environment that defines them, so everyone who opens this collection can send right away.</> : 'Attach an environment so everyone who opens this collection can send right away.'}</span>
        </div>
      ) : (
        <ul data-testid="col-env-list" className="flex flex-col gap-1.5">
          {attached.map((env, i) => {
            const miss = missingIn(env, used, globals, outside);
            return (
              <li key={env._id} data-testid={`col-env-row-${env.name}`} className="rounded border border-border bg-background px-3 py-2 flex flex-wrap items-center gap-2">
                <b className="truncate"><bdi>{env.name}</bdi></b>
                {i === 0 && <span data-testid="col-env-default-badge" className="text-2xs px-1.5 rounded bg-primary/10 text-primary-strong dark:text-primary border border-primary/30">Default</span>}
                <span className="flex-1" />
                {editable && i > 0 && <button type="button" disabled={busy} data-testid={`col-env-make-default-${env.name}`} onClick={() => void run(() => makeDefaultEnvironment(collectionId, env))} className="h-7 px-2 rounded text-xs hover:bg-hover disabled:opacity-50">Make default</button>}
                <button type="button" data-testid={`col-env-open-${env.name}`} onClick={() => { onOpenEnvironment(); useRequestStore.getState().openEnvironmentTab(env._id, env.name); }} className="h-7 px-2 rounded text-xs hover:bg-hover">Open</button>
                {editable && <button type="button" disabled={busy} data-testid={`col-env-detach-${env.name}`} aria-label={`Detach ${env.name}`} title={`Detach ${env.name}`} onClick={() => void run(() => detachEnvironment(collectionId, env))} className="p-1 rounded text-text-muted hover:text-text hover:bg-hover disabled:opacity-50"><X size={14} aria-hidden="true" /></button>}
                <span data-testid={`col-env-coverage-${env.name}`} className={`basis-full text-xs ${miss.length ? 'text-warning' : 'text-text-muted'}`}>
                  {miss.length ? <>Missing {chips(miss)}</> : 'Has every variable the requests use'}
                </span>
              </li>
            );
          })}
        </ul>
      )}
      {editable && (others.length ? (
        <div className="flex flex-wrap items-center gap-2">
          <select ref={pickRef} data-testid="col-env-attach-select" aria-label="Environment to attach" value={pick} onChange={(e) => setPick(e.target.value)}
            className="h-8 min-w-0 flex-1 px-2 rounded border border-border bg-background text-sm">
            <option value="">Choose an environment…</option>
            {others.map((e) => { const m = missingIn(e, used, globals, outside); return <option key={e._id} value={e._id}>{e.name}{m.length ? ` (missing ${m.join(', ')})` : ''}</option>; })}
          </select>
          <button type="button" data-testid="col-env-attach" disabled={busy || full} title={full ? `Up to ${MAX_COLLECTION_ENVIRONMENTS} environments per collection` : undefined} onClick={attach}
            className="h-8 px-3 rounded bg-primary-strong hover:bg-primary-strong-hover text-white text-sm inline-flex items-center gap-1 disabled:opacity-50">
            <Plus size={14} aria-hidden="true" /> Attach
          </button>
          {full && <span className="basis-full text-xs text-text-muted">Up to {MAX_COLLECTION_ENVIRONMENTS} environments per collection</span>}
        </div>
      ) : environments.length > 0 && <p className="text-xs text-text-muted">Every environment in this workspace is attached.</p>)}
      {attached.length > 0 && <p data-testid="col-env-default-help" className="text-xs text-text-muted">The default is picked for you when you open a request here with no environment selected, and the runner and its command line start with it.</p>}
      {!editable && <p data-testid="col-env-readonly" className="text-xs text-text-muted">Only workspace editors who can edit this collection can change this.</p>}
    </div>
  );
}

const fmtWhen = (iso: string) => new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit' });

/** One stored WSDL: where it comes from, when it was last refreshed, and (for editors) Refresh / Set URL. */
function WsdlSourceCard({ schema, collectionId }: { schema: StoredSchema; collectionId: string }) {
  const canEdit = useCanEditCollection(collectionId);
  const [editing, setEditing] = useState(false);
  const [url, setUrl] = useState(schema.sourceUrl ?? '');
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    try {
      await api.patch(`/schemas/${schema.id}`, { sourceUrl: url.trim() || null });
      await useCollectionSchemas.getState().load(collectionId);
      setEditing(false);
    } catch (e: any) {
      useToastStore.getState().addToast('error', e?.response?.data?.message || 'Could not save the URL');
    } finally { setBusy(false); }
  };
  const kind = schema.sourceKind === 'url' ? 'URL' : schema.sourceKind === 'paste' ? 'Pasted' : 'File';
  const ops = useCollectionSchemas((s) => s.opKeys[schema.id]?.length);
  const files = useCollectionSchemas((s) => s.fileCounts[schema.id]);
  const n = (k: number, w: string) => `${k} ${w}${k === 1 ? '' : 's'}`;
  return (
    <section data-testid="wsdl-source-card" data-schema-id={schema.id} aria-label={`WSDL ${schema.name}`} className="rounded border border-border bg-background p-3 text-sm">
      <div className="flex items-center gap-2">
        <h3 className="font-semibold truncate">{schema.name}</h3>
        <span className="text-2xs px-1.5 rounded bg-surface border border-border text-text-muted">{kind}</span>
        {!canEdit && <span className="ml-auto text-xs text-text-muted">View only</span>}
      </div>
      {ops !== undefined && <p data-testid="wsdl-source-counts" className="mt-1 text-xs text-text-muted">{n(ops, 'operation')}{files !== undefined ? ` · ${n(files, 'file')}` : ''}</p>}
      <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
        <dt className="text-text-muted">Source</dt>
        <dd data-testid="wsdl-source-url" className="font-mono truncate" title={schema.sourceUrl ?? undefined}>{schema.sourceUrl || <span className="font-sans text-text-muted">no URL · imported from a file or pasted</span>}</dd>
        <dt className="text-text-muted">Last refreshed</dt>
        <dd data-testid="wsdl-source-refreshed">{schema.refreshedAt ? fmtWhen(schema.refreshedAt) : 'Never'}</dd>
      </dl>
      {canEdit && editing && (
        <div className="mt-2 flex gap-2">
          <input data-testid="wsdl-source-url-input" type="url" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://host/service?wsdl" aria-label="WSDL source URL"
            className="flex-1 h-8 px-2 rounded border border-border bg-background font-mono text-xs" />
          <button type="button" data-testid="wsdl-source-url-save" disabled={busy} onClick={() => { void save(); }} className="h-8 px-3 rounded bg-primary-strong text-white text-xs disabled:opacity-50">Save</button>
          <button type="button" onClick={() => setEditing(false)} className="h-8 px-3 rounded text-xs hover:bg-hover">Cancel</button>
        </div>
      )}
      {canEdit && !editing && (
        <div className="mt-2 flex gap-2">
          <button type="button" data-testid="wsdl-source-edit-url" onClick={() => { setUrl(schema.sourceUrl ?? ''); setEditing(true); }} className="h-8 px-3 rounded border border-border text-xs hover:bg-hover">{schema.sourceUrl ? 'Change URL' : 'Set URL'}</button>
          <button type="button" data-testid="wsdl-source-refresh" onClick={() => useWsdlRefresh.getState().open(collectionId, schema.id)} className="h-8 px-3 rounded bg-primary-strong text-white text-xs">Refresh WSDL…</button>
        </div>
      )}
    </section>
  );
}
