import { useState, useEffect, useRef, Fragment } from 'react';
import { startEnvironmentExport, useNotImported } from './EnvTransfer';
import { useEnvironmentStore } from '../../store/environmentStore';
import { useRequestStore } from '../../store/requestStore';
import { useAuthStore } from '../../store/authStore';
import { Button } from '../ui/Button';
import { Lock, Eye, EyeOff, Trash2, Download, Save, Plus, ArrowLeftToLine, AlertTriangle, Braces, ChevronDown, File as FileIcon, Info } from 'lucide-react';
import { useToastStore } from '../../store/toastStore';
import { useSaveShortcut } from '../../hooks/useSaveShortcut';
import { useSaveAndClose } from '../../hooks/useSaveAndClose';
import { useLeaveGuard } from '../../hooks/useLeaveGuard';
import { unsavedRowNames } from '../../utils/unsavedRows';
import api from '../../api/axios';
import { VariableNameInput } from '../common/VariableNameInput';
import { suggestVariableNames } from '../../utils/variables';
import type { EnvironmentVariable } from '../../store/environmentStore';
import { customConfirm, conflictChoice, confirmDiscardEdits } from '../../utils/dialog';
import { useConflictBanner, savedByLabel } from '../../store/conflictStore';
import { patchScopeVariable, refusal, sizeLabel } from '../../utils/saveVariable';
import { usedBy } from '../../utils/usedBy';
import { mergeRows } from '../../utils/mergeEdits';
import { varsForServer } from '../../utils/scriptVarWrites';
import { addMenuWanted } from '../../utils/useInRequest';
import { openFileDialog, keepTemp } from '../request/FileDialog';
import { removeTemp } from '../../store/fileStore';
import { TEMP_SCOPE } from '../request/FileField';
import { useFileStore, fileBytes, uploadVariableFile } from '../../store/fileStore';
import { formatFileSize } from '../request/FileField';
import { useCollectionStore } from '../../store/collectionStore';
import { attachEnvironment, canAttachEnvironments, collectionsWithoutAttachRight, collectionsOfEnvironment, openCollectionEnvironments } from '../../utils/collectionEnvironments';
import { FileVariableRow, PasteBase64Dialog, fileFromBase64, camelName, isFileRow, isPlaceholder, limitLabel, nameError, stemMatch, type FileRowUi, type ScopeFile } from './FileVariableRow';

type FileVar = EnvironmentVariable & { _new?: string };
const rowId = (v: FileVar) => v._new ?? `key:${v.key}`;

/** The buffer with the store's file rows: unsaved text rows stay, file rows follow the store, new empty File rows stay. */
function withStoreFiles(local: EnvironmentVariable[], stored: EnvironmentVariable[]): EnvironmentVariable[] {
  const out = local.filter((v) => !isFileRow(v) || isPlaceholder(v));
  stored.forEach((v, i) => { if (isFileRow(v)) out.splice(Math.min(i, out.length), 0, v); });
  return out;
}

// ENV-DRAFT: unsaved rows per tab, so switching tabs does not drop them. Memory only: a reload starts clean.
const drafts = new Map<string, { vars: EnvironmentVariable[]; name: string; base?: number; from: { vars: EnvironmentVariable[]; name: string } }>();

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

  const [draft] = useState(() => drafts.get(activeRequest?.tabId ?? ''));
  const [localVars, setLocalVars] = useState<EnvironmentVariable[]>(draft?.vars ?? env?.variables ?? []);
  const [name, setName] = useState(draft?.name ?? env?.name ?? '');
  const [revealedIndices, setRevealedIndices] = useState<Set<number>>(new Set());
  const [targetWorkspaceId, setTargetWorkspaceId] = useState<string>('');
  const [saving, setSaving] = useState(false);
  const focusNewVar = useRef(false);
  const conflict = useConflictBanner((st) => (activeRequest?.tabId ? st.byTab[activeRequest.tabId] : undefined));
  const newFileRow = useRef<EnvironmentVariable | null>(null);
  // Move focus into the key input of a row that was just added; a new File row opens the file picker at once
  // (Cancel leaves the empty row).
  useEffect(() => {
    if (!focusNewVar.current) return;
    focusNewVar.current = false;
    const added = newFileRow.current ? localVars.indexOf(newFileRow.current) : -1;
    newFileRow.current = null;
    document.querySelector<HTMLInputElement>(`[data-testid="env-var-key-${added >= 0 ? added : localVars.length - 1}"]`)?.focus();
    if (added >= 0) document.querySelector<HTMLInputElement>(`[data-testid="env-var-file-${added}"]`)?.click();
  }, [localVars.length]);

  // CONFLICT-SESSION: the server version the buffer is based on, sent with Save.
  const baseVersion = useRef<number | undefined>(draft ? draft.base : env?.version);
  // Its content, so a save over a newer version can tell whose change is whose (UX-1230-1).
  const baseFrom = useRef(draft?.from ?? { vars: env?.variables ?? [], name: env?.name ?? '' });
  // The env the buffer was filled from (none yet while the store is still loading, e.g. right after a reload).
  const shownEnvId = useRef(env || draft ? envId : undefined);
  // CONFLICT-RELOAD: with no draft there are no unsaved edits, so a dirty or conflict flag persisted with the tab
  // (page reload) is stale.
  useEffect(() => {
    if (draft || (!activeRequest?.isDirty && !activeRequest?.isConflicted)) return;
    if (activeRequest.tabId) useConflictBanner.getState().drop(activeRequest.tabId);
    updateActiveRequest({ isDirty: false, isConflicted: false });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const tabId = activeRequest?.tabId;
  const dirty = useRef(false);
  dirty.current = !!activeRequest?.isDirty;
  useEffect(() => {
    if (!tabId) return;
    if (dirty.current) drafts.set(tabId, { vars: localVars, name, base: baseVersion.current, from: baseFrom.current });
    else drafts.delete(tabId);
  });
  useEffect(() => {
    if (env) {
      // A store replacement (socket or reload) refreshes a clean buffer; unsaved edits are kept (a save from another
      // user or session marks the tab as conflicted instead, see SocketSync).
      // File rows are never drafts: they follow the store even under unsaved text edits.
      if (shownEnvId.current === envId && dirty.current) { setLocalVars((cur) => withStoreFiles(cur, env.variables)); return; }
      const same = shownEnvId.current === envId;
      shownEnvId.current = envId;
      baseVersion.current = env.version;
      baseFrom.current = { vars: env.variables, name: env.name ?? '' };
      setLocalVars((cur) => (same ? [...env.variables, ...cur.filter(isPlaceholder)] : env.variables));
      // Globals have no name, and an undefined value would make the input uncontrolled.
      setName(env.name ?? '');
      setRevealedIndices(new Set());
    }
    // env.variables / env.name by reference: a store replacement (socket or
    // reload) refreshes the buffer; keystrokes only touch localVars.
  }, [envId, env?.variables, env?.name]);

  useLeaveGuard(!!activeRequest?.isDirty);

  // Dirty = differs from the saved env; a blank row or a reverted edit is not a change.
  const markDirty = (vars: EnvironmentVariable[], nm: string) => {
    const norm = (v: EnvironmentVariable[]) => JSON.stringify(v.filter(x => !isPlaceholder(x) && (x.key || x.initialValue || x.currentValue)));
    const same = norm(vars) === norm(env?.variables || []) && nm === (env?.name ?? '');
    if (same && activeRequest?.isConflicted) {
      // CONFLICT-UX: the buffer equals the server's newer version: based on it now, nothing to resolve.
      baseVersion.current = env?.version;
      baseFrom.current = { vars: env?.variables ?? [], name: env?.name ?? '' };
      if (tabId) useConflictBanner.getState().drop(tabId);
      updateActiveRequest({ isDirty: false, isConflicted: false });
      return;
    }
    updateActiveRequest({ isDirty: !same });
  };

  // CONFLICT-UX: replace the buffer with the server version (the caller has confirmed that edits are discarded).
  const loadServerVersion = (srv: { variables?: EnvironmentVariable[]; name?: string; version?: number }) => {
    baseVersion.current = srv.version;
    baseFrom.current = { vars: srv.variables ?? [], name: srv.name ?? '' };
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

  // ---- File variables: saved at once, one PATCH per change ----
  const [fileUi, setFileUi] = useState<Record<string, FileRowUi>>({});
  const [pasteFor, setPasteFor] = useState<FileVar | null>(null);
  const [addMenu, setAddMenu] = useState(false);
  const limits = useFileStore((st) => st.limits);
  useEffect(() => { useFileStore.getState().loadLimits().catch(() => {}); }, [activeWorkspace?._id]);
  const addMenuRef = useRef<HTMLSpanElement>(null);
  // "Open Globals" of an empty file list opens this menu.
  useEffect(() => {
    if (!isGlobal) return;
    const want = () => { if (addMenuWanted.on) { addMenuWanted.on = false; setAddMenu(true); } };
    want();
    window.addEventListener('reqspace:add-variable-menu', want);
    return () => window.removeEventListener('reqspace:add-variable-menu', want);
  }, [isGlobal]);
  useEffect(() => {
    if (!addMenu) return;
    const close = (e: Event) => { if (!addMenuRef.current?.contains(e.target as Node) || (e as KeyboardEvent).key === 'Escape') setAddMenu(false); };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', close);
    return () => { document.removeEventListener('mousedown', close); document.removeEventListener('keydown', close); };
  }, [addMenu]);
  const setUi = (v: FileVar, ui: FileRowUi) => setFileUi((m) => ({ ...m, [rowId(v)]: ui }));
  const scopeKey = isGlobal ? 'global' : env?._id ?? '';
  const scopeName = isGlobal ? 'Global' : env?.name ?? '';
  const toast = useToastStore.getState().addToast;
  // The saved file variables of every scope, for the hints that compare scopes.
  const scopeFiles: ScopeFile[] = [
    ...(globalEnvironment?.variables || []).map((v) => ({ v, scopeId: 'global', scope: 'Global' })),
    ...environments.flatMap((e) => (e.variables || []).map((v) => ({ v, scopeId: e._id, scope: e.name }))),
  ].filter((x) => isFileRow(x.v) && x.v.file?.sha256 && x.v.key).map((x) => ({ key: x.v.key, scopeId: x.scopeId, scope: x.scope, file: x.v.file! }));
  const otherEnvFiles = scopeFiles.filter((x) => x.scopeId !== scopeKey && x.scopeId !== 'global');
  const nameChips = isGlobal ? [] : otherEnvFiles.filter((x, i, all) => !localVars.some((v) => v.key === x.key) && all.findIndex((y) => y.key === x.key) === i);

  /** One change of one file row. Resolves with the saved row; the store (and through it the buffer) takes it. */
  const patchVariable = async (key: string, change: { set: Omit<EnvironmentVariable, 'type'> } | { remove: true }): Promise<EnvironmentVariable | undefined> => {
    const { variable, version } = await patchScopeVariable(scopeKey, key, change);
    // Nobody saved in between: the buffer is based on this version now, so a later Save passes.
    if (version === (baseVersion.current ?? 0) + 1) baseVersion.current = version;
    return variable;
  };
  const failed = (e: any, fallback: string) => e?.response?.data?.message || fallback;
  const fileSet = (v: EnvironmentVariable, over: Partial<EnvironmentVariable> = {}) => ({ key: v.key, enabled: v.enabled, file: v.file!, ...over });

  const addFileVar = () => {
    const row: FileVar = { key: '', type: 'file', enabled: true, _new: crypto.randomUUID() };
    focusNewVar.current = true;
    setLocalVars((cur) => [...cur, row]);
    return row;
  };

  /** Choose, drop, paste or replace: upload the bytes, then save that one variable. */
  const putFile = async (v: FileVar, file: File) => {
    const taken = (k: string) => localVars.some((x) => x !== v && x.key === k);
    let key = v.key;
    if (isPlaceholder(v)) {
      // A file kept per environment reuses the name the other environments gave it.
      let base = key || stemMatch(file.name, isGlobal ? [] : otherEnvFiles.filter((x) => !taken(x.key))) || camelName(file.name);
      if (nameError(base)) base = camelName(file.name);
      key = base;
      for (let n = 2; taken(key); n++) key = `${base}${n}`;
    }
    if (file.size > limits.maxVariableBytes) {
      setUi(v, { error: `Not saved: a file variable can be up to ${limitLabel(limits.maxVariableBytes)}. This file is ${formatFileSize(file.size)}.` });
      return;
    }
    const uploading = { name: file.name, size: file.size };
    setUi(v, { uploading, percent: 0 });
    try {
      const sha256 = await uploadVariableFile(file, (sha) => scopeFiles.some((x) => x.file.sha256 === sha), (percent) => setUi(v, { uploading, percent }));
      const set = { key, enabled: v.enabled, file: { sha256, name: file.name, size: file.size, contentType: file.type || 'application/octet-stream', mode: v.file?.mode ?? 'base64' as const } };
      await patchVariable(isPlaceholder(v) ? key : v.key, { set });
      if (v._new) setLocalVars((cur) => cur.filter((x) => (x as FileVar)._new !== v._new));
      setFileUi(({ [rowId(v)]: _done, ...rest }) => rest);
      toast('success', 'Files are saved at once. Requests can use it now.', undefined, `Saved {{${key}}} in ${scopeName}`);
    } catch (e: any) {
      setUi(v, { error: refusal(e, file.size) });
    }
  };

  /** Resolves false when the name was refused (the cell goes back to the saved name). */
  const renameFile = async (v: FileVar, to: string, quiet = false): Promise<boolean> => {
    if (isPlaceholder(v)) { setLocalVars((cur) => cur.map((x) => ((x as FileVar)._new === v._new ? { ...x, key: to } : x))); return true; }
    const from = v.key;
    if (to === from) return true;
    const bad = nameError(to);
    if (bad) { toast('error', bad, undefined, 'Not renamed'); return false; }
    try {
      const saved = await patchVariable(from, { set: fileSet(v, { key: to }) });
      const n = usedBy(from).length;
      if (!quiet) toast('success', `Saved at once.${n ? ` ${n} request${n === 1 ? ' uses' : 's use'} {{${from}}}: ${n === 1 ? 'it shows' : 'they show'} it as not set.` : ''}`, { label: 'Undo', run: () => { void renameFile({ ...v, ...saved, key: to }, from, true); } }, `Renamed {{${from}}} to {{${to}}} in ${scopeName}`);
      return true;
    } catch (e) {
      toast('error', failed(e, 'The name was not saved.'), undefined, 'Not renamed');
      return false;
    }
  };

  const toggleFile = async (v: FileVar, enabled: boolean, quiet = false) => {
    if (isPlaceholder(v)) { setLocalVars((cur) => cur.map((x) => ((x as FileVar)._new === v._new ? { ...x, enabled } : x))); return; }
    // The box follows the click at once; a refused save puts it back.
    const show = (on: boolean) => setLocalVars((cur) => cur.map((x) => (x.type === 'file' && x.key === v.key ? { ...x, enabled: on } : x)));
    show(enabled);
    try {
      await patchVariable(v.key, { set: fileSet(v, { enabled }) });
      if (!quiet) toast('success', 'Saved at once.', { label: 'Undo', run: () => { void toggleFile({ ...v, enabled }, !enabled, true); } }, `{{${v.key}}} turned ${enabled ? 'on' : 'off'} in ${scopeName}`);
    } catch (e) {
      show(!enabled);
      toast('error', failed(e, 'The change was not saved.'));
    }
  };

  const setFileMode = (v: FileVar, mode: 'base64' | 'asis') =>
    patchVariable(v.key, { set: fileSet(v, { file: { ...v.file!, mode } }) }).catch((e) => toast('error', failed(e, 'The change was not saved.')));

  const downloadFile = async (v: FileVar) => {
    const blob = await fileBytes(v.file!).catch(() => null);
    if (!blob) { setUi(v, { missing: true }); return; }
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = v.file!.name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  // Always asked, no Undo: the file leaves the scope at once.
  const deleteFile = async (v: FileVar) => {
    if (isPlaceholder(v)) { setLocalVars((cur) => cur.filter((x) => (x as FileVar)._new !== v._new)); return; }
    const users = usedBy(v.key);
    const ok = await customConfirm(`Delete {{${v.key}}}?`, users.length
      ? `${users.length} request${users.length === 1 ? ' uses' : 's use'} it: ${users.map((r) => r.name).join(', ')}. ${users.length === 1 ? 'It' : 'They'} will show {{${v.key}}} as not set.`
      : `No request uses it. The file is deleted from ${scopeName} at once.`, 'Delete');
    if (!ok) return;
    try {
      await patchVariable(v.key, { remove: true });
      toast('success', 'Saved at once.', undefined, `Deleted {{${v.key}}} from ${scopeName}`);
    } catch (e) {
      toast('error', failed(e, 'The variable was not deleted.'));
    }
  };

  // The text rows that differ from the saved ones, by name, for the "Not saved yet" line.
  const unsavedNames = (() => {
    const text = (rows: EnvironmentVariable[]) => rows.filter((x) => !isFileRow(x) && (x.key || x.initialValue || x.currentValue));
    return unsavedRowNames(text(env?.variables || []), text(localVars), (x, y) => JSON.stringify(x) === JSON.stringify(y));
  })();
  const temps = useFileStore((s) => s.temp);
  const notImported = useNotImported();
  const fileCount = localVars.filter((v) => isFileRow(v) && v.file?.sha256).length;
  const storageWarn = limits.usedBytes >= 0.8 * limits.quotaBytes || useFileStore.getState().quotaRefused;

  // Copy current to initial: every set current value becomes the initial value (an empty current value already uses the initial one).
  const toPersist = localVars.filter(v => !isFileRow(v) && v.currentValue && v.currentValue !== v.initialValue);
  const persistable = toPersist.length;
  const handlePersistAll = async () => {
    const n = persistable;
    if (!n) return;
    const names = toPersist.slice(0, 5).map(v => v.key || '(unnamed)');
    if (n > 5) names.push(`+${n - 5} more`);
    // Every secret is named, even past the first five: its value moves into the shared one.
    const secrets = toPersist.filter(v => v.isSecret).map(v => v.key || '(unnamed)');
    const ok = await customConfirm('Copy current to initial?',
      `The Current value of ${n} variable${n === 1 ? '' : 's'} (${names.join(', ')}) replaces the Initial value` +
      `${secrets.length ? `, including ${secrets.length} secret${secrets.length === 1 ? '' : 's'} (${secrets.join(', ')})` : ''}. ` +
      'The Initial value is shared with the workspace. Press Save after that to keep the change.',
      'Copy');
    if (!ok) return;
    const newVars = localVars.map(v => (!isFileRow(v) && v.currentValue && v.currentValue !== v.initialValue ? { ...v, initialValue: v.currentValue } : v));
    setLocalVars(newVars);
    markDirty(newVars, name);
  };

  const toggleRevealSecret = (index: number) => {
    const newSet = new Set(revealedIndices);
    if (newSet.has(index)) newSet.delete(index);
    else newSet.add(index);
    setRevealedIndices(newSet);
  };

  // A text value over 256 KB is not for a variable: the row says so and offers to save it as a file variable.
  // Only rows edited here (the saved ones are left alone).
  const TOO_LONG = 256 * 1024;
  const tooLong = (v: EnvironmentVariable, i: number): number => {
    if (isFileRow(v)) return 0;
    const was = env?.variables?.[i];
    if (was && was.key === v.key && was.initialValue === v.initialValue && was.currentValue === v.currentValue) return 0;
    const longest = (v.currentValue?.length ?? 0) > (v.initialValue?.length ?? 0) ? v.currentValue : v.initialValue;
    if ((longest?.length ?? 0) * 3 <= TOO_LONG) return 0; // cannot be over the limit: skip the byte count
    const size = new Blob([longest || '']).size;
    return size > TOO_LONG ? size : 0;
  };
  const saveAsFileVariable = (v: EnvironmentVariable, i: number) => {
    const text = ((v.currentValue?.length ?? 0) > (v.initialValue?.length ?? 0) ? v.currentValue : v.initialValue) || '';
    const name = v.key || 'value';
    // Valid base64 text is stored as the bytes it stands for; anything else as the text itself.
    const decoded = /^[A-Za-z0-9+/\s]+={0,2}\s*$/.test(text) ? fileFromBase64(text, `${name}.bin`) : null;
    openFileDialog(decoded ?? new File([text], `${name}.txt`, { type: 'text/plain' }), decoded ? `${name}.bin` : `${name}.txt`, {
      how: 'var', anotherName: true, scope: scopeKey, name, mode: decoded ? 'base64' : 'asis', title: 'Save as a file variable',
      intro: `{{${name}}} becomes a file variable with this value. Requests keep using {{${name}}}.`,
      onSaved: (_key, where) => { if (where !== 'temp') setLocalVars((cur) => cur.filter((x, j) => j !== i || x !== v)); },
    });
  };

  /** Resolves true only when the server has the changes. */
  const handleSave = async (): Promise<boolean> => {
    if (!env) return false;
    const long = localVars.findIndex((v, i) => tooLong(v, i) > 0);
    if (long >= 0) { toast('error', `This value is too long for a variable (${sizeLabel(tooLong(localVars[long], long))}). Save it as a file variable.`, undefined, 'Not saved'); return false; }
    if (isGlobal && !activeWorkspace) return false;
    setSaving(true);
    let keptNote = '';
    // The global env is a separate table/endpoint keyed by workspace, not a row in the regular environments table —
    // PUT /environments/:id would 404 since that id never exists there.
    const variables = localVars.filter((v) => !isPlaceholder(v)); // an empty File row is not saved
    const put = (base?: number, rows = variables, nm = name) => isGlobal
      ? api.put(`/workspaces/${activeWorkspace!._id}/global-environment`, { variables: rows, baseVersion: base })
      : api.put(`/environments/${env._id}`, { name: nm, variables: rows, baseVersion: base });
    let merged: ReturnType<typeof mergeRows<EnvironmentVariable>> = null;
    let savedName = name;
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
        // UX-1230-1: what only the other side changed is kept; only what both changed is a question. File rows are
        // saved on their own, so theirs are the current ones.
        const text = (rows: EnvironmentVariable[]) => (varsForServer(rows) as EnvironmentVariable[]).filter((v) => !isFileRow(v) && (v.key || v.initialValue || v.currentValue));
        const from = baseFrom.current;
        merged = mergeRows(text(from.vars), text(localVars), text(cur.variables ?? []));
        if (merged) merged.rows = withStoreFiles(merged.rows, cur.variables ?? []);
        const theirName = cur.name ?? '';
        const nameClash = !isGlobal && name !== from.name && theirName !== from.name && name !== theirName;
        if (merged && !isGlobal && name === from.name) savedName = theirName;
        const choice = merged && !merged.clash.length && !nameClash ? 'merge' : await conflictChoice(`A newer version of this environment exists on the server, updated by ${who}${when}. Do you want to overwrite it?${merged?.theirs.length ? ` Overwrite replaces only what is shown here; their other changes (${merged.theirs.join(', ')}) are kept.` : ''}`,
          envConflictDiff(cur, { name, variables: localVars }, isGlobal || (!!merged && !nameClash), merged?.clash));
        if (choice === 'load') {
          if (await confirmDiscardEdits()) { loadServerVersion(cur); return false; }
        }
        if (choice !== 'overwrite' && choice !== 'merge') {
          // Cancel: the tab stays marked; its banner offers the server version later.
          updateActiveRequest({ isConflicted: true });
          if (tabId) useConflictBanner.getState().put(tabId, { by: who, server: cur });
          return false;
        }
        res = await put(cur.version, merged?.rows, savedName);
        if (choice === 'merge' && (merged!.theirs.length || savedName !== name)) keptNote = `Saved together with a newer version by ${who}${merged!.theirs.length ? ` (${merged!.theirs.join(', ')})` : ''}.`;
      }
      baseVersion.current = res.data.version;
      baseFrom.current = { vars: res.data.variables ?? variables, name: res.data.name ?? name };
      if (merged) { setLocalVars((now) => (now === localVars ? res.data.variables ?? merged!.rows : now)); if (!isGlobal) setName((now) => (now === name ? savedName : now)); }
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
      updateActiveRequest(isGlobal ? { isConflicted: false } : { name: savedName, isDirty: false, isConflicted: false });
      markSaved();
      useToastStore.getState().addToast('success', keptNote || 'Environment saved', undefined, keptNote ? 'Environment saved' : undefined);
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
    if (env) startEnvironmentExport(env.name, isGlobal, (localVars || []).filter((v) => !isPlaceholder(v)));
  };

  const handleCopyToWorkspace = async () => {
    if (!env || isGlobal || !targetWorkspaceId) return;
    try {
      await api.post(`/workspaces/${targetWorkspaceId}/environments`, {
        name: `${env.name} (Copy)`,
        // The other workspace does not store this one's files: a file variable is copied by name, not set.
        variables: localVars.filter((v) => !isPlaceholder(v)).map((v) => (v.file ? { ...v, file: { name: v.file.name, contentType: v.file.contentType, mode: v.file.mode } } : v)),
      });
      const { useToastStore } = await import('../../store/toastStore');
      useToastStore.getState().addToast('success', `Copied ${env.name} to ${workspaces.find((w) => w._id === targetWorkspaceId)?.name ?? 'the workspace'}`);
      setTargetWorkspaceId('');
    } catch (e) {
      console.error(e);
      const { useToastStore } = await import('../../store/toastStore');
      useToastStore.getState().addToast('error', 'Failed to copy environment');
    }
  };

  // Somewhere else, where this user can write.
  const copyTargets = workspaces.filter((w) => w._id !== activeWorkspace?._id && !['viewer', 'limited'].includes(w.myRole || ''));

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
          <span className="mr-auto">A newer version was saved by {conflict.by}. Your unsaved edits are still here. Saving keeps both, and asks if you both changed the same variable.</span>
          <button type="button" data-testid="conflict-banner-load" onClick={conflictLoad} className="h-7 px-2.5 rounded bg-primary-strong text-white">Load server version</button>
          <button type="button" data-testid="conflict-banner-keep" onClick={() => tabId && useConflictBanner.getState().hide(tabId)} className="h-7 px-2.5 rounded border border-border hover:bg-hover">Keep my edits</button>
        </div>
      )}
      <div className="flex flex-wrap justify-between items-center gap-x-4 gap-y-2 mb-4">
        {isGlobal ? <h2 className="min-w-0 flex-1 basis-40 text-lg font-bold">Global</h2> : <input
          type="text"
          value={name}
          dir="auto"
          onChange={e => { setName(e.target.value); markDirty(localVars, e.target.value); }}
          className="min-w-0 flex-1 basis-40 text-lg font-bold bg-transparent border-b border-transparent focus:border-focus focus-visible:outline-none"
          aria-label="Environment name"
          readOnly={!canWrite}
        />}
        <div className="flex flex-wrap items-center gap-2 min-w-0">
          {/* UX P3: a viewer's values look like inputs; say they are read-only. */}
          {!canWrite && <span data-testid="env-view-only" title="Your role in this workspace is viewer" className="text-xs text-text-muted px-1.5 py-0.5 rounded border border-border">View only</span>}
          {canWrite && <button
            data-testid="env-save-btn"
            onClick={handleSave}
            disabled={saving || !activeRequest?.isDirty}
            className="flex items-center gap-2 bg-primary-strong text-white px-3 py-1.5 pointer-coarse:min-h-11 rounded hover:bg-primary-strong-hover transition text-sm font-medium disabled:bg-border disabled:text-text-muted disabled:cursor-not-allowed"
          >
            <Save className="w-4 h-4" aria-hidden="true" />
            {saving ? 'Saving…' : 'Save'}
          </button>}
          {canWrite && <button
            data-testid="env-persist-all-btn"
            onClick={handlePersistAll}
            disabled={!persistable}
            title={persistable ? 'Makes every Current value the Initial value too. Files are not touched.' : 'Nothing to copy: every Current value is empty or the same as Initial.'}
            className="border border-border hover:bg-surface text-text-muted hover:text-text px-3 py-1.5 pointer-coarse:min-h-11 rounded transition text-sm flex items-center gap-1.5 disabled:opacity-50 disabled:cursor-not-allowed"
          >
            <ArrowLeftToLine className="w-4 h-4" aria-hidden="true" />
            Copy current to initial
          </button>}
          <button
            data-testid="env-export-btn"
            onClick={handleExport}
            className="border border-border hover:bg-surface text-text-muted hover:text-text px-3 py-1.5 pointer-coarse:min-h-11 rounded transition text-sm flex items-center gap-1.5"
            title="Export environment JSON"
          >
            <Download className="w-4 h-4" aria-hidden="true" />
            Export
          </button>
          {/* The active environment is picked in the top bar only; a second select here duplicated it (UX-051). */}
          {!isGlobal && copyTargets.length > 0 && (
            <div className="flex items-center gap-2 sm:border-l sm:border-border sm:pl-3">
              <select
                data-testid="env-copy-target"
                value={targetWorkspaceId}
                onChange={e => setTargetWorkspaceId(e.target.value)}
                aria-label="Copy environment to workspace"
                className="w-56 max-w-full px-2 py-1.5 border border-border rounded bg-surface text-sm truncate"
              >
                <option value="">Copy to workspace…</option>
                {copyTargets.map(w => <option key={w._id} value={w._id} dir="auto">{w.name}</option>)}
              </select>
              <button
                data-testid="env-copy-btn"
                onClick={handleCopyToWorkspace}
                disabled={!targetWorkspaceId}
                className="border border-border text-text-muted hover:text-text hover:bg-surface px-3 py-1.5 pointer-coarse:min-h-11 rounded transition text-sm disabled:opacity-50"
              >
                Copy
              </button>
            </div>
          )}
        </div>
      </div>

      {!canWrite ? (
        <div data-testid="env-viewer-note" className="flex items-center gap-1.5 -mt-1.5 mb-3 text-[13px] text-text-muted"><Info size={14} aria-hidden="true" className="shrink-0" />You can view variables and download files. Only editors can change them.</div>
      ) : activeRequest?.isDirty ? (
        <div data-testid="env-unsaved" className="flex flex-wrap items-center gap-2 -mt-1 mb-2.5 text-xs text-warning"><AlertTriangle size={14} aria-hidden="true" className="shrink-0" /><span>Not saved yet{unsavedNames.length ? `: ${unsavedNames.join(', ')}` : ''}. Requests do not use these changes until you Save.</span></div>
      ) : (
        <div data-testid="env-save-help" className="-mt-1 mb-2.5 text-xs text-text-muted">File variables are saved as soon as you change them. Text variables are saved with Save.</div>
      )}
      <p data-testid="env-values-help" className="-mt-1 mb-2.5 text-xs text-text-muted">Current value is what requests send. When it is empty, the Initial value is used.</p>
      {canWrite && localVars.some((v: any) => v.scriptOriginal !== undefined) && (
        <div data-testid="env-script-values-note" className="flex items-center gap-1.5 -mt-1 mb-2.5 text-xs text-text-muted"><Info size={14} aria-hidden="true" className="shrink-0" />Values set by scripts last until you reload the page. Use Copy current to initial to keep them.</div>
      )}
      <div className="flex-1 overflow-auto border border-border rounded">
        {/* Below lg (the editor pane is narrow) each variable is a small card: name, type and actions on the first line,
            the initial and current values full width under it (UX-052). Same cells, only CSS. */}
        <table className="w-full lg:min-w-[640px] text-left border-collapse text-sm max-lg:block">
          <thead className="max-lg:hidden">
            <tr className="bg-surface border-b border-border sticky top-0 z-10 text-xs font-medium text-text-muted">
              <th className="p-2 w-8"><span className="sr-only">Enabled</span></th>
              <th className="p-2 border-l border-border">Variable</th>
              <th className="p-2 border-l border-border w-24" title="Secret values are hidden on screen and left out of public links by default">Secret</th>
              <th data-testid="env-initial-header" title="Saved with the workspace; used when Current is empty." className="p-2 border-l border-border">Initial value</th>
              <th data-testid="env-current-header" title="Saved with the workspace and visible to its members (secret values: editors and owners only). Overrides Initial when set; leave empty to use Initial." className="p-2 border-l border-border">Current value</th>
              <th className="p-2 w-16"></th>
            </tr>
          </thead>
          <tbody className="max-lg:block">
            {localVars.map((v, i) => {
              const isRevealed = revealedIndices.has(i);
              if (isFileRow(v)) {
                const fv = v as FileVar;
                return (
                  <FileVariableRow
                    key={fv._new ?? i} v={v} index={i} canWrite={canWrite} isGlobal={isGlobal}
                    ui={{ ...(!v.file?.sha256 && notImported.has(`${scopeKey}:${v.key}`) ? { error: 'The file was not imported. Choose it again.' } : {}), ...(fileUi[rowId(fv)] ?? {}) }}
                    sameName={v.key ? scopeFiles.filter((x) => x.key === v.key && x.scopeId !== scopeKey) : []}
                    nameChips={nameChips}
                    twin={!!v.key && localVars.filter((x) => x.key === v.key).length > 1}
                    duplicate={scopeFiles.find((x) => x.file.sha256 === v.file?.sha256 && x.key !== v.key)}
                    usedBy={v.key && v.file?.sha256 ? usedBy(v.key) : undefined}
                    onName={(to) => renameFile(fv, to)} onToggle={(on) => toggleFile(fv, on)} onFile={(f) => putFile(fv, f)}
                    onPaste={() => setPasteFor(fv)} onMode={(m) => setFileMode(fv, m)} onDownload={() => downloadFile(fv)} onDelete={() => deleteFile(fv)}
                  />
                );
              }
              const longBytes = tooLong(v, i);
              return (
                <Fragment key={i}>
                <tr className="border-b border-border hover:bg-surface group max-lg:grid max-lg:grid-cols-[2rem_minmax(0,1fr)_auto_auto] max-lg:py-1">
                  <td className="p-2 text-center max-lg:row-span-3">
                    <input type="checkbox" className="accent-primary" disabled={!canWrite} aria-label={`Enable ${v.key || 'variable'}`} checked={v.enabled} onChange={e => handleUpdateVar(i, 'enabled', e.target.checked)} />
                  </td>
                  <td className="p-0 border-l border-border relative max-lg:border-l-0 max-lg:col-start-2 max-lg:row-start-1">
                    <VariableNameInput data-testid={`env-var-key-${i}`} readOnly={!canWrite} value={v.key} onChange={val => handleUpdateVar(i, 'key', val)} getSuggestions={q => suggestVariableNames(q, localVars.filter((_, j) => j !== i).map(x => x.key), 'This environment', envId)} className="w-full p-2 bg-transparent font-mono focus:bg-surface focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-focus" placeholder="New key" aria-label="Variable name" />
                  </td>
                  <td className="p-1 border-l border-border text-center max-lg:border-l-0 max-lg:col-start-3 max-lg:row-start-1 max-lg:self-center">
                    <button
                      type="button" role="switch" aria-checked={v.isSecret} disabled={!canWrite}
                      aria-label={`Mask value of ${v.key || 'variable'}`}
                      onClick={() => {
                        handleUpdateVar(i, 'isSecret', !v.isSecret);
                        if (v.isSecret) useToastStore.getState().addToast('info', `“${v.key || 'variable'}” is now plain text.`, { label: 'Undo', run: () => handleUpdateVar(i, 'isSecret', true) });
                      }}
                      className={`inline-flex items-center justify-center gap-1 px-2 py-0.5 min-h-6 pointer-coarse:min-h-11 pointer-coarse:min-w-11 text-xs rounded w-full hover:bg-surface ${v.isSecret ? 'text-warning' : 'text-text-muted'}`}
                      title={v.isSecret ? 'Secret: value is masked. Click to show it as plain text.' : 'Plain text. Click to mask the value as a secret.'}
                    >
                      {v.isSecret && <Lock className="w-3 h-3" aria-hidden="true" />}
                      <span>{v.isSecret ? 'Yes' : 'No'}</span>
                    </button>
                  </td>
                  <td className="p-0 border-l border-border relative max-lg:border-l-0 max-lg:col-start-2 max-lg:col-span-3 max-lg:row-start-2 max-lg:flex max-lg:items-center">
                    <span className="lg:hidden shrink-0 w-14 pl-2 text-xs text-text-muted" aria-hidden="true">Initial</span>
                    <input
                      data-testid={`env-var-initial-${i}`} dir="auto"
                      type={v.isSecret && !isRevealed ? 'password' : 'text'}
                      value={v.initialValue}
                      onChange={e => handleUpdateVar(i, 'initialValue', e.target.value)}
                      readOnly={!canWrite}
                      className="w-full p-2 bg-transparent font-mono focus:bg-surface focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-focus"
                      placeholder={v.isSecret && !canWrite ? 'Hidden from viewers' : 'Initial value'}
                      aria-label="Initial value"
                    />
                  </td>
                  <td className="p-0 border-l border-border relative max-lg:border-l-0 max-lg:col-start-2 max-lg:col-span-3 max-lg:row-start-3 max-lg:flex max-lg:items-center">
                    <span className="lg:hidden shrink-0 w-14 pl-2 text-xs text-text-muted" aria-hidden="true">Current</span>
                    <input
                      data-testid={`env-var-current-${i}`} dir="auto"
                      type={v.isSecret && !isRevealed ? 'password' : 'text'}
                      value={v.currentValue}
                      onChange={e => handleUpdateVar(i, 'currentValue', e.target.value)}
                      readOnly={!canWrite}
                      className="w-full p-2 bg-transparent font-mono focus:bg-surface focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-focus"
                      placeholder="(uses initial)"
                      aria-label="Current value"
                    />
                  </td>
                  <td className="p-2 text-center flex items-center justify-center gap-1 max-lg:col-start-4 max-lg:row-start-1">
                    {v.isSecret && (
                      <button
                        type="button"
                        onClick={() => toggleRevealSecret(i)}
                        className="hit text-text-muted hover:text-text"
                        title={isRevealed ? 'Hide value' : 'Show value'}
                        aria-label={isRevealed ? 'Hide value' : 'Show value'}
                      >
                        {isRevealed ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                      </button>
                    )}
                    {canWrite && <button onClick={() => handleRemoveVar(i)} aria-label="Remove variable" title="Remove variable" className="hit text-text-muted hover:text-danger opacity-0 max-lg:opacity-100 pointer-coarse:opacity-100 group-hover:opacity-100 focus-visible:opacity-100 transition-opacity">
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>}
                  </td>
                </tr>
                {!!v.key && localVars.filter((x) => x.key === v.key).length > 1 && (
                  <tr className="border-b border-border max-lg:block">
                    <td className="max-lg:hidden"></td>
                    <td colSpan={5} data-testid="env-var-twin" className="max-lg:block px-2 py-1.5 text-xs text-warning">{`Another variable here is also named {{${v.key}}}. Only the last one is used.`}</td>
                  </tr>
                )}
                {longBytes > 0 && (
                  <tr className="border-b border-border max-lg:block">
                    <td className="max-lg:hidden"></td>
                    <td colSpan={5} data-testid={`env-var-too-long-${i}`} className="max-lg:block px-2 py-1.5 text-xs text-warning">
                      {longBytes > limits.maxVariableBytes
                        ? `This value is ${sizeLabel(longBytes)}: too long for a variable, and a file variable can be up to ${limitLabel(limits.maxVariableBytes)}.`
                        : <>{`This value is too long for a variable (${sizeLabel(longBytes)}). Save it as a file variable.`} {canWrite && <button type="button" data-testid={`env-var-save-as-file-${i}`} className="ml-1 underline font-medium rounded pointer-coarse:min-h-11" onClick={() => saveAsFileVariable(v, i)}>Save as a file variable…</button>}</>}
                    </td>
                  </tr>
                )}
                </Fragment>
              );
            })}
            {localVars.length === 0 && (
              <tr className="max-lg:block">
                <td colSpan={6} className="max-lg:block p-4 text-center text-text-muted">
                  No variables yet. Add one, then use it in requests as <code className="font-mono">{'{{name}}'}</code>.
                </td>
              </tr>
            )}
            {canWrite && <tr className="max-lg:block">
              <td className="p-2 max-lg:hidden"></td>
              <td className="p-1 border-l border-border text-text-muted max-lg:block max-lg:border-l-0" colSpan={5}>
                <span ref={addMenuRef} className="relative inline-block">
                  <button type="button" data-testid="add-env-var-btn" aria-haspopup="menu" aria-expanded={addMenu} onClick={() => setAddMenu((m) => !m)}
                    className="inline-flex items-center gap-1.5 h-8 px-1.5 rounded text-text-muted hover:text-text hover:bg-surface focus-visible:outline-2 focus-visible:outline-focus pointer-coarse:min-h-11">
                    <Plus className="w-4 h-4" aria-hidden="true" />Add variable<ChevronDown className="w-3.5 h-3.5" aria-hidden="true" />
                  </button>
                  {addMenu && (
                    <div role="menu" data-testid="add-var-menu" className="absolute left-0 top-full z-20 min-w-44 rounded border border-border bg-surface-raised shadow-(--shadow-raised) py-1 text-sm text-text">
                      <button type="button" role="menuitem" data-testid="add-var-text" className="w-full flex items-center gap-2 text-left px-3 min-h-9 hover:bg-hover pointer-coarse:min-h-11" onClick={() => { setAddMenu(false); handleAddVar(); }}><Braces size={14} aria-hidden="true" />Text variable</button>
                      <button type="button" role="menuitem" data-testid="add-var-file" className="w-full flex items-center gap-2 text-left px-3 min-h-9 hover:bg-hover pointer-coarse:min-h-11" onClick={() => { setAddMenu(false); newFileRow.current = addFileVar(); }}><FileIcon size={14} aria-hidden="true" />File variable</button>
                    </div>
                  )}
                </span>
              </td>
            </tr>}
          </tbody>
        </table>
      </div>
      {!isGlobal && <EnvironmentAttachedTo envId={env._id} envName={env.name} canWrite={canWrite} />}
      {(fileCount > 0 || storageWarn) && (
        <div data-testid="env-files-footer" className="flex flex-wrap justify-between gap-2 mt-2 text-xs text-text-muted">
          <span>{`${fileCount} file variable${fileCount === 1 ? '' : 's'} here · up to ${limitLabel(limits.maxVariableBytes)} each`}</span>
          <span data-testid="env-workspace-storage" className={storageWarn ? 'text-warning font-medium' : ''}>{`Workspace files: ${formatFileSize(limits.usedBytes)} of ${limitLabel(limits.quotaBytes)}`}</span>
        </div>
      )}
      {isGlobal && Object.keys(temps).length > 0 && (
        <div data-testid="env-temp-list" className="mt-4 text-sm">
          <div className="mb-1 text-xs font-semibold uppercase tracking-wider text-text-muted">{TEMP_SCOPE}</div>
          <p className="mb-1 text-xs text-text-muted">Files you used for now. They are not uploaded and are gone when you close or reload this window.</p>
          {Object.entries(temps).map(([key, t]) => (
            <div key={key} data-testid={`env-temp-${key}`} className="flex flex-wrap items-center gap-2 border-b border-border py-1.5">
              <span className="rounded border border-dashed border-primary px-1.5 py-0.5 font-mono text-xs text-primary-strong dark:text-primary">{`{{${key}}}`}</span>
              <span dir="auto" className="min-w-0 truncate">{t.name}</span>
              <span className="text-xs text-text-muted">{formatFileSize(t.size)}</span>
              <span className="text-xs text-text-muted">{`Used by ${usedBy(key).length} request${usedBy(key).length === 1 ? '' : 's'}`}</span>
              {t.size > limits.maxVariableBytes && <span className="text-xs text-warning">{`Over ${limitLabel(limits.maxVariableBytes)}: cannot be a variable`}</span>}
              <span className="ml-auto flex gap-2">
                {canWrite && t.size <= limits.maxVariableBytes && <button type="button" data-testid={`env-temp-save-${key}`} className="h-7 px-2 rounded border border-border text-xs hover:bg-hover pointer-coarse:min-h-11" onClick={() => keepTemp(key)}>Save as variable…</button>}
                <button type="button" data-testid={`env-temp-remove-${key}`} className="h-7 px-2 rounded border border-border text-xs hover:bg-hover pointer-coarse:min-h-11" onClick={() => { removeTemp(key); toast('info', 'Requests that use it show it as not set.', undefined, `Removed {{${key}}}`); }}>Remove</button>
              </span>
            </div>
          ))}
        </div>
      )}
      {pasteFor && <PasteBase64Dialog onClose={() => setPasteFor(null)} onSave={(file) => { const v = pasteFor; setPasteFor(null); void putFile(v, file); }} />}
    </div>
  );
}

/**
 * The collections an environment is attached to (collection-environment-spec): a chip each (`· default` where it is the
 * default) that opens the collection's Edit settings > Environments; editors attach it to another collection here.
 */
function EnvironmentAttachedTo({ envId, envName, canWrite }: { envId: string; envName: string; canWrite: boolean }) {
  const collections = useCollectionStore((s) => s.collections);
  const attached = collectionsOfEnvironment(envId, collections);
  const choices = canWrite ? collections.filter((c) => !c.environmentIds?.includes(envId) && canAttachEnvironments(c._id)) : [];
  const noRight = canWrite && choices.length === 0 ? collectionsWithoutAttachRight(envId, collections) : [];
  const [open, setOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: Event) => { if (e.type === 'keydown' ? (e as KeyboardEvent).key === 'Escape' : !menuRef.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('mousedown', away);
    document.addEventListener('keydown', away);
    return () => { document.removeEventListener('mousedown', away); document.removeEventListener('keydown', away); };
  }, [open]);
  return (
    <div data-testid="env-attached-to" className="mt-3 flex flex-wrap items-center gap-2 text-xs text-text-muted">
      {attached.length ? <>
        <span>Attached to</span>
        {attached.map(({ collection, isDefault }) => (
          <button key={collection._id} type="button" data-testid={`env-attached-col-${collection._id}`} onClick={() => openCollectionEnvironments(collection._id)}
            className="h-7 px-2 rounded-full border border-border bg-surface text-text hover:bg-hover pointer-coarse:min-h-11">
            <bdi>{collection.name}</bdi>{isDefault ? ' · default' : ''}
          </button>
        ))}
      </> : <span>Not attached to any collection. Limited members can't see it.</span>}
      {!canWrite && <span data-testid="env-attach-hint" className="basis-full">Only editors can attach environments to collections.</span>}
      {noRight.length > 0 && <span data-testid="env-attach-hint" className="basis-full">You can only view {noRight.length === 1 ? <bdi>{noRight[0].name}</bdi> : 'the other collections'}, so you can't attach this environment to {noRight.length === 1 ? 'it' : 'them'}.</span>}
      {choices.length > 0 && (
        <div ref={menuRef} className="relative">
          <button type="button" data-testid="env-attach-to-collection" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((o) => !o)}
            className="h-7 px-2 rounded border border-border text-text hover:bg-hover inline-flex items-center gap-1 pointer-coarse:min-h-11">
            <Plus size={12} aria-hidden="true" /> Attach to a collection
          </button>
          {open && (
            <div role="menu" data-testid="env-attach-menu" className="absolute z-50 bottom-full mb-1 left-0 min-w-[14rem] max-h-64 overflow-y-auto rounded-lg border border-border bg-surface-raised shadow-(--shadow-raised) py-1">
              <div className="px-3 pt-1.5 pb-1 text-2xs font-semibold uppercase tracking-wider text-text-muted truncate">Attach <bdi>{envName}</bdi> to</div>
              {choices.map((c) => (
                <button key={c._id} type="button" role="menuitem" data-testid={`env-attach-opt-${c._id}`}
                  onClick={() => { setOpen(false); void attachEnvironment(c._id, { _id: envId, name: envName }); }}
                  className="w-full text-left px-3 py-2 text-sm text-text hover:bg-hover truncate"><bdi>{c.name}</bdi></button>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/** CONFLICT-UX P3: the variables (and name) that differ between the server version and this buffer. */
function envConflictDiff(server: { name?: string; variables?: EnvironmentVariable[] }, mine: { name: string; variables: EnvironmentVariable[] }, noName: boolean, only?: string[]) {
  const show = (v?: EnvironmentVariable) => (!v ? '(not set)'
    : `${v.isSecret ? '(secret value)' : v.initialValue || v.value || '(empty)'}${v.enabled === false ? ' (disabled)' : ''}`);
  const byKey = (vs?: EnvironmentVariable[]) => new Map((vs || []).filter(v => v.key).map(v => [v.key, v] as const));
  const a = byKey(server.variables), b = byKey(mine.variables);
  const rows: [string, string, string][] = [];
  if (!noName && (server.name ?? '') !== mine.name) rows.push(['Name', server.name || '(empty)', mine.name || '(empty)']);
  for (const k of only ?? new Set([...a.keys(), ...b.keys()])) {
    const x = a.get(k), y = b.get(k);
    if (only || show(x) !== show(y) || (x?.isSecret && y?.isSecret && x.initialValue !== y.initialValue)) rows.push([k, show(x), show(y)]);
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
