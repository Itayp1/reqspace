import { useState, useEffect, useRef } from 'react';
import { useEnvironmentStore } from '../../store/environmentStore';
import { useRequestStore } from '../../store/requestStore';
import { useAuthStore } from '../../store/authStore';
import { Button } from '../ui/Button';
import { Lock, Eye, EyeOff, Trash2, Download, Save, Plus, ArrowLeftToLine } from 'lucide-react';
import { useToastStore } from '../../store/toastStore';
import { useSaveShortcut } from '../../hooks/useSaveShortcut';
import { useSaveAndClose } from '../../hooks/useSaveAndClose';
import api from '../../api/axios';
import { VariableNameInput } from '../common/VariableNameInput';
import { suggestVariableNames } from '../../utils/variables';
import type { EnvironmentVariable } from '../../store/environmentStore';
import { customConfirm, conflictChoice, confirmDiscardEdits } from '../../utils/dialog';
import { useConflictBanner, savedByLabel } from '../../store/conflictStore';

export function EnvironmentTabEditor() {
  const { activeRequest, updateActiveRequest, markSaved } = useRequestStore();
  const { environments, globalEnvironment, setEnvironments, setGlobalEnvironment } = useEnvironmentStore();
  const { workspaces, activeWorkspace } = useAuthStore();
  // Viewers can read shared environments but not change them (the server answers 403).
  const canWrite = useAuthStore(s => !s.activeWorkspace || ['editor', 'owner'].includes(s.activeWorkspace.myRole) || !!s.user?.isSuperAdmin);
  
  const envId = activeRequest?.environmentId;
  const isGlobal = envId === 'global';
  
  const env = isGlobal 
    ? globalEnvironment 
    : environments.find(e => e._id === envId);

  const [localVars, setLocalVars] = useState<EnvironmentVariable[]>(env?.variables || []);
  const [name, setName] = useState(env?.name || '');
  const [revealedIndices, setRevealedIndices] = useState<Set<number>>(new Set());
  const [targetWorkspaceId, setTargetWorkspaceId] = useState<string>('');
  const [saving, setSaving] = useState(false);
  const focusNewVar = useRef(false);
  const conflict = useConflictBanner((st) => (activeRequest?.tabId ? st.byTab[activeRequest.tabId] : undefined));
  // Move focus into the key input of a row that was just added.
  useEffect(() => {
    if (!focusNewVar.current) return;
    focusNewVar.current = false;
    document.querySelector<HTMLInputElement>(`[data-testid="env-var-key-${localVars.length - 1}"]`)?.focus();
  }, [localVars.length]);

  // CONFLICT-SESSION: the server version the buffer is based on, sent with Save.
  const baseVersion = useRef<number | undefined>(env?.version);
  // The env the buffer was filled from (none yet while the store is still loading, e.g. right after a reload).
  const shownEnvId = useRef(env ? envId : undefined);
  // CONFLICT-RELOAD: the buffer is editor state, so a freshly mounted editor holds no unsaved edits; a dirty or conflict
  // flag persisted with the tab (page reload, tab switch) is stale.
  useEffect(() => {
    if (!activeRequest?.isDirty && !activeRequest?.isConflicted) return;
    if (activeRequest.tabId) useConflictBanner.getState().drop(activeRequest.tabId);
    updateActiveRequest({ isDirty: false, isConflicted: false });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const tabId = activeRequest?.tabId;
  const dirty = useRef(false);
  dirty.current = !!activeRequest?.isDirty;
  useEffect(() => {
    if (env) {
      // A store replacement (socket or reload) refreshes a clean buffer; unsaved edits are kept (a save from another
      // user or session marks the tab as conflicted instead, see SocketSync).
      if (shownEnvId.current === envId && dirty.current) return;
      shownEnvId.current = envId;
      baseVersion.current = env.version;
      setLocalVars(env.variables);
      // Globals have no name, and an undefined value would make the input uncontrolled.
      setName(env.name ?? '');
      setRevealedIndices(new Set());
    }
    // env.variables / env.name by reference: a store replacement (socket or
    // reload) refreshes the buffer; keystrokes only touch localVars.
  }, [envId, env?.variables, env?.name]);

  // Dirty = differs from the saved env; a blank row or a reverted edit is not a change.
  const markDirty = (vars: EnvironmentVariable[], nm: string) => {
    const norm = (v: EnvironmentVariable[]) => JSON.stringify(v.filter(x => x.key || x.initialValue || x.currentValue));
    const same = norm(vars) === norm(env?.variables || []) && nm === (env?.name ?? '');
    if (same && activeRequest?.isConflicted) {
      // CONFLICT-UX: the buffer equals the server's newer version: based on it now, nothing to resolve.
      baseVersion.current = env?.version;
      if (tabId) useConflictBanner.getState().drop(tabId);
      updateActiveRequest({ isDirty: false, isConflicted: false });
      return;
    }
    updateActiveRequest({ isDirty: !same });
  };

  // CONFLICT-UX: replace the buffer with the server version (the caller has confirmed that edits are discarded).
  const loadServerVersion = (srv: { variables?: EnvironmentVariable[]; name?: string; version?: number }) => {
    baseVersion.current = srv.version;
    setLocalVars(srv.variables || []);
    setName(srv.name ?? '');
    setRevealedIndices(new Set());
    if (tabId) useConflictBanner.getState().drop(tabId);
    updateActiveRequest(isGlobal ? { isDirty: false, isConflicted: false } : { name: srv.name ?? '', isDirty: false, isConflicted: false });
    markSaved();
  };

  const handleAddVar = () => {
    focusNewVar.current = true;
    const newVars = [...localVars, { key: '', initialValue: '', currentValue: '', isSecret: false, enabled: true }];
    setLocalVars(newVars);
    markDirty(newVars, name);
  };

  const handleUpdateVar = (index: number, field: keyof EnvironmentVariable, value: any) => {
    const newVars = [...localVars];
    newVars[index] = { ...newVars[index], [field]: value };
    setLocalVars(newVars);
    markDirty(newVars, name);
  };

  const handleRemoveVar = (index: number) => {
    const newVars = localVars.filter((_, i) => i !== index);
    setLocalVars(newVars);
    markDirty(newVars, name);
  };

  // Persist all: every set current value becomes the initial value (an empty current value already uses the initial one).
  const toPersist = localVars.filter(v => v.currentValue && v.currentValue !== v.initialValue);
  const persistable = toPersist.length;
  const handlePersistAll = async () => {
    const n = persistable;
    if (!n) return;
    const names = toPersist.slice(0, 5).map(v => v.key || '(unnamed)');
    if (n > 5) names.push(`+${n - 5} more`);
    const secrets = toPersist.filter(v => v.isSecret).length;
    const ok = await customConfirm('Persist all current values',
      `Copy the current value into the initial value for ${n} variable${n === 1 ? '' : 's'} (${names.join(', ')}${secrets ? `; including ${secrets} secret${secrets === 1 ? '' : 's'}` : ''})? ` +
      'The initial value is the fallback used when a current value is empty. Both values are saved to the workspace; ' +
      'secret values stay hidden from viewers. Save the environment to keep the change.',
      'Persist all');
    if (!ok) return;
    const newVars = localVars.map(v => (v.currentValue && v.currentValue !== v.initialValue ? { ...v, initialValue: v.currentValue } : v));
    setLocalVars(newVars);
    markDirty(newVars, name);
  };

  const toggleRevealSecret = (index: number) => {
    const newSet = new Set(revealedIndices);
    if (newSet.has(index)) newSet.delete(index);
    else newSet.add(index);
    setRevealedIndices(newSet);
  };

  /** Resolves true only when the server has the changes. */
  const handleSave = async (): Promise<boolean> => {
    if (!env) return false;
    if (isGlobal && !activeWorkspace) return false;
    setSaving(true);
    // The global env is a separate table/endpoint keyed by workspace, not a row in the regular environments table —
    // PUT /environments/:id would 404 since that id never exists there.
    const put = (base?: number) => isGlobal
      ? api.put(`/workspaces/${activeWorkspace!._id}/global-environment`, { variables: localVars, baseVersion: base })
      : api.put(`/environments/${env._id}`, { name, variables: localVars, baseVersion: base });
    try {
      let res;
      try {
        res = await put(baseVersion.current);
      } catch (e: any) {
        // CONFLICT-SESSION: another user or client session saved since this buffer's version.
        const cur = e?.response?.status === 409 && e.response.data?.code === 'STALE' ? e.response.data.current : null;
        if (!cur) throw e;
        const who = savedByLabel(cur, useAuthStore.getState().user?.id);
        const when = cur.updatedAt ? ` (last saved ${new Date(cur.updatedAt).toLocaleString()})` : '';
        const choice = await conflictChoice(`A newer version of this environment exists on the server, updated by ${who}${when}. Do you want to overwrite it?`,
          envConflictDiff(cur, { name, variables: localVars }, isGlobal));
        if (choice === 'load') {
          if (await confirmDiscardEdits()) { loadServerVersion(cur); return false; }
        }
        if (choice !== 'overwrite') {
          // Cancel: the tab stays marked; its banner offers the server version later.
          updateActiveRequest({ isConflicted: true });
          if (tabId) useConflictBanner.getState().put(tabId, { by: who, server: cur });
          return false;
        }
        res = await put(cur.version);
      }
      baseVersion.current = res.data.version;
      if (isGlobal) {
        const saved = { ...res.data, isGlobal: true };
        setGlobalEnvironment(saved);
        setLocalVars(saved.variables || localVars);
        import('../../db').then(({ db }) => db.environments.put({ ...saved, workspaceId: activeWorkspace!._id })).catch(() => {});
      } else {
        setEnvironments(useEnvironmentStore.getState().environments.map(e => e._id === env._id ? res.data : e));
      }
      if (tabId) useConflictBanner.getState().drop(tabId);
      // Update tab name first — updateActiveRequest marks the tab dirty by default
      updateActiveRequest(isGlobal ? { isConflicted: false } : { name, isDirty: false, isConflicted: false });
      markSaved();
      useToastStore.getState().addToast('success', 'Environment saved');
      return true;
    } catch (e) {
      console.error(e);
      useToastStore.getState().addToast('error', 'Failed to save environment');
      return false;
    } finally {
      setSaving(false);
    }
  };

  const handleExport = () => {
    if (!env) return;
    // Postman's environment format, so the file opens there and comes back
    // through Import > File here.
    const exportable = {
      name: env.name || 'Globals',
      values: (localVars || []).filter(v => v.key).map(v => ({
        key: v.key,
        // Same precedence as resolution: an empty current value falls back to the initial one.
        value: v.currentValue || v.initialValue || v.value || '',
        type: v.isSecret ? 'secret' : 'default',
        enabled: v.enabled !== false,
      })),
      _postman_variable_scope: 'environment',
      _reqSpace_variable_scope: 'environment',
    };
    const dataStr = "data:text/json;charset=utf-8," + encodeURIComponent(JSON.stringify(exportable, null, 2));
    const downloadAnchorNode = document.createElement('a');
    downloadAnchorNode.setAttribute("href", dataStr);
    downloadAnchorNode.setAttribute("download", `${env.name}.reqspace_environment.json`);
    document.body.appendChild(downloadAnchorNode);
    downloadAnchorNode.click();
    downloadAnchorNode.remove();
    void import('../../store/toastStore').then(({ useToastStore }) => useToastStore.getState().addToast('success', `Exported “${env.name || 'Globals'}”`));
  };

  const handleCopyToWorkspace = async () => {
    if (!env || isGlobal || !targetWorkspaceId) return;
    try {
      await api.post(`/workspaces/${targetWorkspaceId}/environments`, {
        name: `${env.name} (Copy)`,
        variables: localVars
      });
      const { useToastStore } = await import('../../store/toastStore');
      useToastStore.getState().addToast('success', 'Environment copied to workspace successfully!');
      setTargetWorkspaceId('');
    } catch (e) {
      console.error(e);
      const { useToastStore } = await import('../../store/toastStore');
      useToastStore.getState().addToast('error', 'Failed to copy environment');
    }
  };

  useSaveShortcut(() => { if (canWrite) handleSave(); });
  useSaveAndClose(tabId, handleSave);

  if (!env) return (
    <div className="p-4 flex flex-col items-start gap-3 text-text-muted" data-testid="env-not-found">
      <span>This environment is not available in this workspace.</span>
      <Button variant="secondary" data-testid="env-not-found-close" onClick={() => useRequestStore.getState().closeEnvironmentTab(activeRequest?.environmentId || '')}>Close tab</Button>
    </div>
  );

  const conflictLoad = async () => {
    if (!env || !(await confirmDiscardEdits())) return;
    loadServerVersion(env); // the store holds the newest server version (the buffer keeps unsaved edits apart)
  };

  return (
    <div className="flex-1 flex flex-col p-4 bg-background min-h-0">
      {conflict && !conflict.hidden && activeRequest?.isConflicted && (
        <div data-testid="conflict-banner" role="status" className="-mx-4 -mt-4 mb-3 px-4 py-1.5 text-xs bg-warning-subtle text-text border-b border-warning/30 flex flex-wrap items-center gap-2">
          <span className="mr-auto">A newer version was saved by {conflict.by}. Your unsaved edits are still here; saving asks before overwriting it.</span>
          <button type="button" data-testid="conflict-banner-load" onClick={conflictLoad} className="h-7 px-2.5 rounded bg-primary-strong text-white">Load server version</button>
          <button type="button" data-testid="conflict-banner-keep" onClick={() => tabId && useConflictBanner.getState().hide(tabId)} className="h-7 px-2.5 rounded border border-border hover:bg-hover">Keep my edits</button>
        </div>
      )}
      <div className="flex flex-wrap justify-between items-center gap-x-4 gap-y-2 mb-4">
        <input
          type="text"
          value={name}
          onChange={e => { setName(e.target.value); markDirty(localVars, e.target.value); }}
          className="min-w-0 flex-1 basis-40 text-lg font-bold bg-transparent border-b border-transparent focus:border-primary focus-visible:outline-none"
          aria-label="Environment name"
          readOnly={isGlobal || !canWrite}
        />
        <div className="flex flex-wrap items-center gap-2 min-w-0">
          {/* UX P3: a viewer's values look like inputs; say they are read-only. */}
          {!canWrite && <span data-testid="env-view-only" title="Your role in this workspace is viewer" className="text-xs text-text-muted px-1.5 py-0.5 rounded border border-border">View only</span>}
          {canWrite && <button
            data-testid="env-save-btn"
            onClick={handleSave}
            disabled={saving || !activeRequest?.isDirty}
            className="flex items-center gap-2 bg-primary-strong text-white px-3 py-1.5 rounded hover:bg-primary-strong-hover transition text-sm font-medium disabled:bg-border disabled:text-text-muted disabled:cursor-not-allowed"
          >
            <Save className="w-4 h-4" aria-hidden="true" />
            {saving ? 'Saving…' : 'Save'}
          </button>}
          {canWrite && <button
            data-testid="env-persist-all-btn"
            onClick={handlePersistAll}
            disabled={!persistable}
            title={persistable ? 'Copy every current value into its initial value' : 'Nothing to persist: every current value is empty or already equals its initial value.'}
            className="border border-border hover:bg-surface text-text-muted hover:text-text px-3 py-1.5 rounded transition text-sm flex items-center gap-1.5 disabled:opacity-50 disabled:cursor-not-allowed"
          >
            <ArrowLeftToLine className="w-4 h-4" aria-hidden="true" />
            Persist all
          </button>}
          <button
            data-testid="env-export-btn"
            onClick={handleExport}
            className="border border-border hover:bg-surface text-text-muted hover:text-text px-3 py-1.5 rounded transition text-sm flex items-center gap-1.5"
            title="Export Environment JSON"
          >
            <Download className="w-4 h-4" aria-hidden="true" />
            Export
          </button>
          {/* The active environment is picked in the top bar only; a second select here duplicated it (UX-051). */}
          {!isGlobal && workspaces.length > 1 && (
            <div className="flex items-center gap-2 sm:border-l sm:border-border sm:pl-3">
              <select
                data-testid="env-copy-target"
                value={targetWorkspaceId}
                onChange={e => setTargetWorkspaceId(e.target.value)}
                aria-label="Copy environment to workspace"
                className="w-44 px-2 py-1.5 border border-border rounded bg-surface text-sm truncate"
              >
                <option value="">Copy to workspace…</option>
                {workspaces.map(w => <option key={w._id} value={w._id}>{w.name}</option>)}
              </select>
              <button
                data-testid="env-copy-btn"
                onClick={handleCopyToWorkspace}
                disabled={!targetWorkspaceId}
                className="border border-border text-text-muted hover:text-text hover:bg-surface px-3 py-1.5 rounded transition text-sm disabled:opacity-50"
              >
                Copy
              </button>
            </div>
          )}
        </div>
      </div>

      <div className="flex-1 overflow-auto border border-border rounded">
        {/* Below lg (the editor pane is narrow) each variable is a small card: name, type and actions on the first line,
            the initial and current values full width under it (UX-052). Same cells, only CSS. */}
        <table className="w-full lg:min-w-[640px] text-left border-collapse text-sm max-lg:block">
          <thead className="max-lg:hidden">
            <tr className="bg-surface border-b border-border sticky top-0 z-10 text-xs font-medium text-text-muted">
              <th className="p-2 w-8"><span className="sr-only">Enabled</span></th>
              <th className="p-2 border-l border-border">Variable</th>
              <th className="p-2 border-l border-border w-24" title="Secret values are hidden on screen and left out of public links by default">Masked</th>
              <th data-testid="env-initial-header" title="Saved with the workspace; used when Current is empty." className="p-2 border-l border-border">Initial value</th>
              <th data-testid="env-current-header" title="Saved with the workspace and visible to its members (secret values: editors and owners only). Overrides Initial when set; leave empty to use Initial." className="p-2 border-l border-border">Current value</th>
              <th className="p-2 w-16"></th>
            </tr>
          </thead>
          <tbody className="max-lg:block">
            {localVars.map((v, i) => {
              const isRevealed = revealedIndices.has(i);
              return (
                <tr key={i} className="border-b border-border hover:bg-surface group max-lg:grid max-lg:grid-cols-[2rem_minmax(0,1fr)_auto_auto] max-lg:py-1">
                  <td className="p-2 text-center max-lg:row-span-3">
                    <input type="checkbox" className="accent-primary" disabled={!canWrite} aria-label={`Enable ${v.key || 'variable'}`} checked={v.enabled} onChange={e => handleUpdateVar(i, 'enabled', e.target.checked)} />
                  </td>
                  <td className="p-0 border-l border-border relative max-lg:border-l-0 max-lg:col-start-2 max-lg:row-start-1">
                    <VariableNameInput data-testid={`env-var-key-${i}`} readOnly={!canWrite} value={v.key} onChange={val => handleUpdateVar(i, 'key', val)} getSuggestions={q => suggestVariableNames(q, localVars.filter((_, j) => j !== i).map(x => x.key), 'This environment', envId)} className="w-full p-2 bg-transparent font-mono focus:bg-surface focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-primary" placeholder="New key" aria-label="Variable name" />
                  </td>
                  <td className="p-1 border-l border-border text-center max-lg:border-l-0 max-lg:col-start-3 max-lg:row-start-1 max-lg:self-center">
                    <button
                      type="button" role="switch" aria-checked={v.isSecret} disabled={!canWrite}
                      aria-label={`Mask value of ${v.key || 'variable'}`}
                      onClick={() => {
                        handleUpdateVar(i, 'isSecret', !v.isSecret);
                        if (v.isSecret) useToastStore.getState().addToast('info', `“${v.key || 'variable'}” is now plain text.`, { label: 'Undo', run: () => handleUpdateVar(i, 'isSecret', true) });
                      }}
                      className={`inline-flex items-center justify-center gap-1 px-2 py-0.5 text-xs rounded w-full hover:bg-surface ${v.isSecret ? 'text-warning' : 'text-text-muted'}`}
                      title={v.isSecret ? 'Secret: value is masked. Click to show it as plain text.' : 'Plain text. Click to mask the value as a secret.'}
                    >
                      {v.isSecret ? <Lock className="w-3 h-3" aria-hidden="true" /> : <Eye className="w-3 h-3" aria-hidden="true" />}
                      <span>{v.isSecret ? 'Secret' : 'Plain'}</span>
                    </button>
                  </td>
                  <td className="p-0 border-l border-border relative max-lg:border-l-0 max-lg:col-start-2 max-lg:col-span-3 max-lg:row-start-2 max-lg:flex max-lg:items-center">
                    <span className="lg:hidden shrink-0 w-14 pl-2 text-xs text-text-muted" aria-hidden="true">Initial</span>
                    <input
                      data-testid={`env-var-initial-${i}`}
                      type={v.isSecret && !isRevealed ? 'password' : 'text'}
                      value={v.initialValue}
                      onChange={e => handleUpdateVar(i, 'initialValue', e.target.value)}
                      readOnly={!canWrite}
                      className="w-full p-2 bg-transparent font-mono focus:bg-surface focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-primary"
                      placeholder="Initial value"
                      aria-label="Initial value"
                    />
                  </td>
                  <td className="p-0 border-l border-border relative max-lg:border-l-0 max-lg:col-start-2 max-lg:col-span-3 max-lg:row-start-3 max-lg:flex max-lg:items-center">
                    <span className="lg:hidden shrink-0 w-14 pl-2 text-xs text-text-muted" aria-hidden="true">Current</span>
                    <input
                      data-testid={`env-var-current-${i}`}
                      type={v.isSecret && !isRevealed ? 'password' : 'text'}
                      value={v.currentValue}
                      onChange={e => handleUpdateVar(i, 'currentValue', e.target.value)}
                      readOnly={!canWrite}
                      className="w-full p-2 bg-transparent font-mono focus:bg-surface focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-primary"
                      placeholder="(uses initial)"
                      aria-label="Current value"
                    />
                  </td>
                  <td className="p-2 text-center flex items-center justify-center gap-1 max-lg:col-start-4 max-lg:row-start-1">
                    {v.isSecret && (
                      <button
                        type="button"
                        onClick={() => toggleRevealSecret(i)}
                        className="text-text-muted hover:text-text p-0.5"
                        title={isRevealed ? 'Hide value' : 'Show value'}
                        aria-label={isRevealed ? 'Hide value' : 'Show value'}
                      >
                        {isRevealed ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                      </button>
                    )}
                    {canWrite && <button onClick={() => handleRemoveVar(i)} aria-label="Remove variable" title="Remove variable" className="text-text-muted hover:text-danger p-0.5 opacity-0 max-lg:opacity-100 group-hover:opacity-100 focus-visible:opacity-100 transition-opacity">
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>}
                  </td>
                </tr>
              );
            })}
            {localVars.length === 0 && (
              <tr className="max-lg:block">
                <td colSpan={6} className="max-lg:block p-4 text-center text-text-muted">
                  No variables yet. Add one, then use it in requests as <code className="font-mono">{'{{name}}'}</code>.
                </td>
              </tr>
            )}
            {canWrite && <tr data-testid="add-env-var-btn" className="hover:bg-surface cursor-pointer max-lg:block" onClick={handleAddVar}>
              <td className="p-2 max-lg:hidden"></td>
              <td className="p-2 border-l border-border text-text-muted max-lg:block max-lg:border-l-0" colSpan={5}>
                <span className="inline-flex items-center gap-1"><Plus className="w-4 h-4" aria-hidden="true" />Add variable</span>
              </td>
            </tr>}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/** CONFLICT-UX P3: the variables (and name) that differ between the server version and this buffer. */
function envConflictDiff(server: { name?: string; variables?: EnvironmentVariable[] }, mine: { name: string; variables: EnvironmentVariable[] }, isGlobal: boolean) {
  const show = (v?: EnvironmentVariable) => (!v ? '(not set)'
    : `${v.isSecret ? '(secret value)' : v.initialValue || v.value || '(empty)'}${v.enabled === false ? ' (disabled)' : ''}`);
  const byKey = (vs?: EnvironmentVariable[]) => new Map((vs || []).filter(v => v.key).map(v => [v.key, v] as const));
  const a = byKey(server.variables), b = byKey(mine.variables);
  const rows: [string, string, string][] = [];
  if (!isGlobal && (server.name ?? '') !== mine.name) rows.push(['Name', server.name || '(empty)', mine.name || '(empty)']);
  for (const k of new Set([...a.keys(), ...b.keys()])) {
    const x = a.get(k), y = b.get(k);
    if (show(x) !== show(y) || (x?.isSecret && y?.isSecret && x.initialValue !== y.initialValue)) rows.push([k, show(x), show(y)]);
  }
  if (!rows.length) return null;
  const cell = 'font-mono text-xs whitespace-pre-wrap break-all max-h-24 overflow-auto rounded border border-border bg-surface p-2';
  return (
    <div data-testid="conflict-diff" className="mb-6 -mt-2 flex flex-col gap-3">
      <div className="grid grid-cols-2 gap-3 text-xs font-semibold text-text-muted"><span>On server</span><span>Your version</span></div>
      {rows.map(([k, x, y]) => (
        <div key={k}>
          <div className="text-xs text-text-muted mb-1">{k}</div>
          <div className="grid grid-cols-2 gap-3"><pre className={cell}>{x}</pre><pre className={cell}>{y}</pre></div>
        </div>
      ))}
    </div>
  );
}
