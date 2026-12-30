import { useEffect, useRef, useState } from 'react';
import { useAuthStore } from '../../store/authStore';
import { useEnvironmentStore } from '../../store/environmentStore';
import type { EnvironmentVariable } from '../../store/environmentStore';
import { Save, Plus, Trash2, Eye, EyeOff, Lock, Download, AlertTriangle } from 'lucide-react';
import api from '../../api/axios';
import { v4 as uuidv4 } from 'uuid';
import { useToastStore } from '../../store/toastStore';
import { VariableNameInput } from '../common/VariableNameInput';
import { suggestVariableNames } from '../../utils/variables';
import { useSaveShortcut } from '../../hooks/useSaveShortcut';
import { useSaveAndClose } from '../../hooks/useSaveAndClose';
import { useLeaveGuard } from '../../hooks/useLeaveGuard';
import { useRequestStore } from '../../store/requestStore';
import { unsavedRowNames } from '../../utils/unsavedRows';

// Shared variable table component for the profile variables
function VariableTable({
  vars,
  onUpdate,
  onAdd,
  newId,
  onRemove,
  showSecret,
  onToggleSecret,
}: {
  vars: (EnvironmentVariable & { id: string })[];
  onUpdate: (id: string, field: keyof EnvironmentVariable, val: any) => void;
  onAdd: () => void;
  /** Id of the always-empty last row; typing in it adds a variable under that id, so the inputs stay. */
  newId: string;
  onRemove: (id: string) => void;
  showSecret: Record<string, boolean>;
  onToggleSecret: (id: string) => void;
}) {
  const tableRef = useRef<HTMLDivElement>(null);
  const focusNew = useRef(false);
  // Move focus into the key input of a row that was just added.
  useEffect(() => {
    if (!focusNew.current) return;
    focusNew.current = false;
    const keys = tableRef.current?.querySelectorAll<HTMLInputElement>('input[placeholder="New variable"]');
    keys?.[keys.length - 1]?.focus();
  }, [vars.length]);

  return (
    <div ref={tableRef} className="flex-1 overflow-y-auto border border-border rounded">
      {/* Below lg each variable is a small card, as in the environment editor (UX-052): same cells, only CSS. */}
      <table className="w-full text-left border-collapse text-sm max-lg:block">
        <thead className="max-lg:hidden">
          <tr className="bg-surface border-b border-border sticky top-0 z-10 text-xs font-medium text-text-muted">
            <th className="p-2 w-8"><span className="sr-only">Enabled</span></th>
            <th className="p-2 border-l border-border">Variable</th>
            <th className="p-2 border-l border-border w-24" title="Secret values are hidden on screen and left out of public links by default">Secret</th>
            <th className="p-2 border-l border-border">Value</th>
            <th className="p-2 w-16"></th>
          </tr>
        </thead>
        <tbody className="max-lg:block">
          {[...vars, { id: newId, key: '', value: '', enabled: true, type: 'default' as const }].map((v) => {
            const isNew = v.id === newId;
            return (
            <tr key={v.id} className="border-b border-border hover:bg-surface group max-lg:grid max-lg:grid-cols-[2rem_minmax(0,1fr)_auto_auto] max-lg:py-1">
              <td className="p-2 text-center max-lg:row-span-2">
                {!isNew && <input
                  type="checkbox" className="accent-primary"
                  aria-label={`Enable ${v.key || 'variable'}`}
                  checked={v.enabled}
                  onChange={(e) => onUpdate(v.id, 'enabled', e.target.checked)}
                />}
              </td>
              <td className="p-0 border-l border-border max-lg:border-l-0 max-lg:col-start-2 max-lg:row-start-1">
                <VariableNameInput
                  dir="auto" className="w-full p-2 bg-transparent font-mono focus:bg-surface focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-focus"
                  value={v.key}
                  data-testid={isNew ? 'env-var-new-key' : undefined}
                  placeholder={isNew ? 'Add variable' : 'New variable'}
                  aria-label={isNew ? 'New variable name' : 'Variable name'}
                  onChange={(val) => onUpdate(v.id, 'key', val)}
                  getSuggestions={(q) => suggestVariableNames(q, vars.filter(x => x.id !== v.id).map(x => x.key), 'Personal', 'profile')}
                />
              </td>
              <td className="p-1 border-l border-border text-center max-lg:border-l-0 max-lg:col-start-3 max-lg:row-start-1 max-lg:self-center">
                {!isNew && <button
                  type="button" role="switch" aria-checked={v.type === 'secret'}
                  aria-label={`Mask value of ${v.key || 'variable'}`}
                  onClick={() => {
                    onUpdate(v.id, 'type', v.type === 'secret' ? 'default' : 'secret');
                    if (v.type === 'secret') useToastStore.getState().addToast('info', `“${v.key || 'variable'}” is now plain text.`, { label: 'Undo', run: () => onUpdate(v.id, 'type', 'secret') });
                  }}
                  className={`inline-flex items-center justify-center gap-1 px-2 py-0.5 min-h-6 pointer-coarse:min-h-11 pointer-coarse:min-w-11 text-xs rounded w-full hover:bg-surface ${v.type === 'secret' ? 'text-warning' : 'text-text-muted'}`}
                  title={v.type === 'secret' ? 'Secret: value is masked. Click to show it as plain text.' : 'Plain text. Click to mask the value as a secret.'}
                >
                  {v.type === 'secret' ? <Lock className="w-3 h-3" aria-hidden="true" /> : <Eye className="w-3 h-3" aria-hidden="true" />}
                  <span>{v.type === 'secret' ? 'Yes' : 'No'}</span>
                </button>}
              </td>
              <td className="p-0 border-l border-border max-lg:border-l-0 max-lg:col-start-2 max-lg:col-span-3 max-lg:row-start-2 max-lg:flex max-lg:items-center">
                <span className="lg:hidden shrink-0 w-14 pl-2 text-xs text-text-muted" aria-hidden="true">Value</span>
                <input
                  dir="auto" className="w-full p-2 bg-transparent font-mono focus:bg-surface focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-focus"
                  value={v.value || ''}
                  type={v.type === 'secret' && !showSecret[v.id] ? 'password' : 'text'}
                  data-testid={isNew ? 'env-var-new-value' : undefined}
                  placeholder={isNew ? '' : 'Value'}
                  aria-label={isNew ? 'New value' : 'Value'}
                  onChange={(e) => onUpdate(v.id, 'value', e.target.value)}
                />
              </td>
              <td className="p-2 max-lg:col-start-4 max-lg:row-start-1">
                <div className="flex items-center justify-center gap-1">
                  {v.type === 'secret' && (
                    <button
                      type="button"
                      className="text-text-muted hover:text-text p-0.5"
                      onClick={() => onToggleSecret(v.id)}
                      title={showSecret[v.id] ? 'Hide value' : 'Show value'}
                      aria-label={showSecret[v.id] ? 'Hide value' : 'Show value'}
                    >
                      {showSecret[v.id] ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                    </button>
                  )}
                  {!isNew && <button
                    type="button"
                    className="hit text-text-muted hover:text-danger opacity-0 max-lg:opacity-100 pointer-coarse:opacity-100 group-hover:opacity-100 focus-visible:opacity-100 transition-opacity"
                    onClick={() => onRemove(v.id)}
                    title="Remove variable"
                    aria-label="Remove variable"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>}
                </div>
              </td>
            </tr>
            );
          })}
          {vars.length === 0 && (
            <tr className="max-lg:block">
              <td colSpan={5} className="max-lg:block p-4 text-center text-text-muted">
                No variables yet. Add one, then use it in requests as <code className="font-mono">{'{{name}}'}</code>.
              </td>
            </tr>
          )}
          <tr className="hover:bg-surface max-lg:block">
            <td className="p-2 max-lg:hidden"></td>
            <td className="p-2 border-l border-border max-lg:block max-lg:border-l-0" colSpan={4}>
              <button
                type="button"
                className="inline-flex items-center gap-1 min-h-6 pointer-coarse:min-h-11 text-sm text-text-muted hover:text-text transition focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-focus rounded"
                onClick={() => { focusNew.current = true; onAdd(); }}
              >
                <Plus className="w-4 h-4" aria-hidden="true" />
                Add variable
              </button>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  );
}

// ENV-DRAFT: unsaved rows survive switching tabs (memory only). Keyed by user (never cross a sign-out) and tab
// (closing the tab drops them).
// `base` is the saved list the rows were edited from.
const drafts = new Map<string, { vars: (EnvironmentVariable & { id: string })[]; base: EnvironmentVariable[] }>();

export default function ProfileVariablesEditor() {
  const userId = useAuthStore(s => s.user?.id ?? '');
  const tabId = useRequestStore((s) => s.activeRequest?.tabId);
  const draftKey = `${userId}:${tabId}`;
  const [draft] = useState(() => drafts.get(draftKey));
  const { userProfileVariables, setUserProfileVariables } = useEnvironmentStore();

  const [vars, setVars] = useState<(EnvironmentVariable & { id: string })[]>(
    () => draft?.vars ?? userProfileVariables.map(v => ({ ...v, id: uuidv4() }))
  );
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(!!draft);
  const [showSecret, setShowSecret] = useState<Record<string, boolean>>({});

  // The initialiser above only runs on mount, but the list is fetched
  // asynchronously (TopBar kicks that off), so opening this tab before the
  // fetch lands — or straight after a reload — used to leave the table empty.
  // Resync whenever the store's array identity changes: that happens on
  // fetch and after a save, and not while editing.
  // Edits are counted so that a list arriving later (a save's answer, a refetch) never replaces rows the user
  // changed after that list was asked for: `synced` is the edit count the rows last matched the server at.
  const edits = useRef(draft ? 1 : 0);
  const synced = useRef(0);
  const stored = useRef(draft?.base ?? userProfileVariables);
  useEffect(() => {
    const was = stored.current;
    stored.current = userProfileVariables;
    if (edits.current !== synced.current) { // unsaved edits: keep them
      // A value a script wrote meanwhile still shows (and is not undone by Save) on a row whose value was not edited.
      setVars(prev => prev.map(v => {
        const now = userProfileVariables.find(x => x.key === v.key);
        return now?.setByScript && was.find(x => x.key === v.key)?.value === v.value ? { ...v, value: now.value, setByScript: true } : v;
      }));
      return;
    }
    setVars(userProfileVariables.map(v => ({ ...v, id: uuidv4() })));
    setDirty(false);
  }, [userProfileVariables]);

  useEffect(() => {
    if (dirty) drafts.set(draftKey, { vars, base: stored.current });
    else drafts.delete(draftKey);
  }, [draftKey, dirty, vars]);

  // The tab carries the unsaved mark, so closing it asks, as for an environment.
  useEffect(() => {
    const store = useRequestStore.getState();
    if (!!store.activeRequest?.isDirty !== dirty) store.updateActiveRequest({ isDirty: dirty });
  }, [dirty]);
  useLeaveGuard(dirty);
  const text = (rows: EnvironmentVariable[]) => rows.filter((v) => v.key || v.value);
  const names = unsavedRowNames(text(userProfileVariables), text(vars),
    (a, b) => (a.value || '') === (b.value || '') && a.enabled === b.enabled && (a.type || 'default') === (b.type || 'default'));

  const handleSave = async (): Promise<boolean> => {
    setSaving(true);
    let saved = false;
    const at = edits.current;
    try {
      const payload = vars.filter(v => v.key.trim() !== '').map(({ id, ...rest }) => rest);
      const res = await api.put('/user-profile-variables', { variables: payload });
      // Typed while the save was in flight: keep those rows (still dirty) instead of the answer's list.
      if (edits.current === at) {
        synced.current = at;
        setVars((res.data.variables || []).map((v: any) => ({ ...v, id: uuidv4() })));
        setDirty(false);
        if (tabId) useRequestStore.getState().updateTab(tabId, { isDirty: false });
        saved = true;
      }
      setUserProfileVariables(res.data.variables || []);
      useToastStore.getState().addToast('success', 'Personal variables saved');
    } catch (e: any) {
      const reason = e?.response?.data?.message;
      useToastStore.getState().addToast('error', `Personal variables were not saved${reason ? `: ${reason}` : ''}`);
    } finally {
      setSaving(false);
    }
    return saved;
  };

  useSaveShortcut(() => { if (dirty && !saving) handleSave(); });
  useSaveAndClose(tabId, handleSave);

  const [newId, setNewId] = useState<string>(() => uuidv4());
  const updateVar = (id: string, field: keyof EnvironmentVariable, val: any) => {
    edits.current++;
    setDirty(true);
    if (id === newId) {
      setNewId(uuidv4());
      setVars(prev => [...prev, { id, key: '', value: '', enabled: true, type: 'default', [field]: val }]);
      return;
    }
    setVars(prev => prev.map(v => v.id === id ? { ...v, [field]: val, ...(field === 'value' ? { setByScript: undefined } : {}) } : v));
  };

  const addVar = () => {
    edits.current++;
    setDirty(true);
    setVars(prev => [...prev, { id: uuidv4(), key: '', value: '', enabled: true, type: 'default' }]);
  };

  const removeVar = (id: string) => {
    edits.current++;
    setDirty(true);
    setVars(prev => prev.filter(v => v.id !== id));
  };

  // Same Postman-compatible file as the environment editor's Export.
  const handleExport = () => {
    const exportable = {
      name: 'Personal',
      values: vars.filter(v => v.key).map(v => ({
        key: v.key,
        value: v.value || '',
        type: v.type === 'secret' ? 'secret' : 'default',
        enabled: v.enabled !== false,
      })),
      _postman_variable_scope: 'environment',
      _reqSpace_variable_scope: 'environment',
    };
    const a = document.createElement('a');
    a.href = 'data:text/json;charset=utf-8,' + encodeURIComponent(JSON.stringify(exportable, null, 2));
    a.download = `${exportable.name}.reqspace_environment.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
  };

  const toggleSecret = (id: string) =>
    setShowSecret(prev => ({ ...prev, [id]: !prev[id] }));

  return (
    <div className="flex-1 flex flex-col min-h-0 bg-background p-4" data-testid="profile-variables-editor">
      {/* Header: same layout as the environment editor (title left; Export and Save right) */}
      <div className="flex justify-between items-center gap-4 mb-4">
        <div className="min-w-0">
          <h2 className="text-lg font-bold">Personal</h2>
          <p className="text-sm text-text-muted">
            Available across <strong>all workspaces</strong>. Use for personal values like phone, email, or API keys.
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            data-testid="env-export-btn"
            onClick={handleExport}
            className="border border-border hover:bg-surface text-text-muted hover:text-text px-3 py-1.5 pointer-coarse:min-h-11 rounded transition text-sm flex items-center gap-1.5"
            title="Export variables JSON"
          >
            <Download className="w-4 h-4" aria-hidden="true" />
            Export
          </button>
          <button
            data-testid="env-save-btn"
            onClick={handleSave}
            disabled={saving || !dirty}
            className="flex items-center gap-2 bg-primary-strong text-white px-3 py-1.5 pointer-coarse:min-h-11 rounded hover:bg-primary/90 transition text-sm font-medium disabled:opacity-50"
          >
            <Save className="w-4 h-4" aria-hidden="true" />
            {saving ? 'Saving…' : 'Save'}
          </button>
        </div>
      </div>

      {dirty && (
        <div data-testid="env-unsaved" className="flex items-start gap-2 -mt-1 mb-2.5 text-xs text-warning"><AlertTriangle size={14} aria-hidden="true" className="shrink-0" /><span>Not saved yet{names.length ? `: ${names.join(', ')}` : ''}. Requests do not use these changes until you Save.</span></div>
      )}

      <VariableTable
        vars={vars}
        onUpdate={updateVar}
        onAdd={addVar}
        newId={newId}
        onRemove={removeVar}
        showSecret={showSecret}
        onToggleSecret={toggleSecret}
      />
    </div>
  );
}
