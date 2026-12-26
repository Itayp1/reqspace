import { useEffect, useLayoutEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown, Download, File as FileIcon, Globe, Info, Layers, MoreVertical, RefreshCw, Upload, X } from 'lucide-react';
import { useAuthStore } from '../../store/authStore';
import { useEnvironmentStore } from '../../store/environmentStore';
import { useFileStore, attachFile, retryUpload, fileBytes, type FileRef, type SaveState, savedHash } from '../../store/fileStore';
import { useRequestStore, type BinaryFile, type RequestBody } from '../../store/requestStore';
import { useToastStore } from '../../store/toastStore';
import { fileVariables } from '../../utils/variables';
import type { FileValue } from '../../utils/varScopes';
import { scopeFiles, type ScopeFile } from '../../utils/saveVariable';
import { openGlobalsToAdd, saveRequestAction } from '../../utils/useInRequest';
import { tempGoneText } from '../../utils/fileBody';
import { openFileDialog, keepTemp } from './FileDialog';
import { replaceTemp } from '../../store/fileStore';
import { isPathlessBig, pathlessText } from '../../transport/electron';

const MB = 1024 * 1024;
export const formatFileSize = (n: number) => (n >= 1024 * MB ? `${(n / 1024 / MB).toFixed(1)} GB` : n >= MB ? `${(n / MB).toFixed(1)} MB` : n >= 1024 ? `${Math.round(n / 1024)} KB` : `${n} B`);
const limitLabel = (n: number) => (n >= MB ? `${+(n / MB).toFixed(1)} MB` : `${Math.round(n / 1024)} KB`);
export const TEMP_SCOPE = 'Temporary · this window';

export function useCanEditFiles() {
  return useAuthStore((s) => !s.activeWorkspace || ['editor', 'owner'].includes(s.activeWorkspace.myRole) || !!s.user?.isSuperAdmin);
}

/** A file entry of a body: a file kept with the request, or the name of the file variable it comes from. */
type Entry = FileRef & { var?: string };
type ViewState = SaveState | 'missing';
const viewState = (ref: FileRef, local: ReturnType<typeof useFileStore.getState>['local']): ViewState =>
  (ref.fileId && local[ref.fileId]?.state) || (savedHash(ref) ? 'saved' : 'missing');

/** How many files the request uses toward its limit, not counting `except`: the ones it keeps, and file variables (not temporary ones). */
export function savedFileCount(body: RequestBody | undefined, except?: FileRef): number {
  const { local } = useFileStore.getState();
  const refs: Entry[] = [...(body?.formData ?? []).filter((i) => i.type === 'file'), ...(body?.binary ? [body.binary] : [])];
  return refs.filter((r) => r !== except && (r.var ? !r.var.startsWith('temp.') : r.sha256 && ['saved', 'uploading'].includes(viewState(r, local)))).length;
}

/** The pick prompt ("Save this file as a variable too?") is on unless the user turned it off in this browser. */
export const ASK_SAVE_KEY = 'reqspace.askSaveFileAsVar';
export const askSave = () => { try { return localStorage.getItem(ASK_SAVE_KEY) !== '0'; } catch { return true; } };

/** The file variables in force for the open request, and where each one is from. Redrawn when a scope changes. */
function useFileVars(): { files: Map<string, FileValue>; scopeOf: (name: string) => string; envName: string } {
  const environments = useEnvironmentStore((s) => s.environments);
  const active = useEnvironmentStore((s) => s.activeEnvironmentId);
  const globals = useEnvironmentStore((s) => s.globalEnvironment);
  const temp = useFileStore((s) => s.temp);
  const collectionId = useRequestStore((s) => s.activeRequest?.collectionId);
  return useMemo(() => {
    const env = environments.find((e) => e._id === active);
    return {
      files: fileVariables(collectionId),
      scopeOf: (name: string) => (name.startsWith('temp.') ? TEMP_SCOPE : env?.variables?.some((v) => v.key === name && v.type === 'file' && v.enabled !== false) ? env.name : 'Global'),
      envName: env?.name ?? 'Global (no environment chosen)',
    };
  }, [environments, active, globals, temp, collectionId]); // eslint-disable-line react-hooks/exhaustive-deps
}

const isFileDrag = (e: DragEvent) => Array.from(e.dataTransfer.types).includes('Files');
const touchOnly = () => typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;

function useDrop(enabled: boolean, onFile: (f: File) => void) {
  const [over, setOver] = useState(false);
  if (!enabled) return { over: false, handlers: {} };
  return {
    over,
    handlers: {
      onDragOver: (e: DragEvent) => { if (!isFileDrag(e)) return; e.preventDefault(); setOver(true); },
      onDragLeave: (e: DragEvent) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setOver(false); },
      onDrop: (e: DragEvent) => { if (!isFileDrag(e)) return; e.preventDefault(); setOver(false); const f = e.dataTransfer.files[0]; if (f) onFile(f); },
    },
  };
}

/** The name stem truncates, the extension stays visible. */
function FileName({ name, struck }: { name: string; struck?: boolean }) {
  const dot = name.lastIndexOf('.');
  const cut = dot > 0 && name.length - dot <= 10 ? dot : name.length;
  return (
    <span data-testid="file-name" title={name} className={`flex min-w-0 ${struck ? 'line-through text-text-muted' : ''}`}>
      <span dir="auto" className="truncate">{name.slice(0, cut)}</span>
      <span className="shrink-0 whitespace-pre">{name.slice(cut)}</span>
    </span>
  );
}

async function download(ref: FileRef | Blob, name: string) {
  const blob = ref instanceof Blob ? ref : await fileBytes(ref).catch(() => null);
  if (!blob) { useToastStore.getState().addToast('error', 'Could not download the file.'); return; }
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** A small menu under its button: closes on a click outside, Escape, or a scroll of the page around it. Drawn in a portal
 *  with a fixed position, so a scrolling or clipped parent (the key/value table) cannot hide it. Arrow keys move between
 *  its items; focus goes into it when it opens and back to its button when it closes. */
function Popover({ testId, onClose, children, align = 'left' }: { testId: string; onClose: () => void; children: React.ReactNode; align?: 'left' | 'right' }) {
  const anchor = useRef<HTMLSpanElement>(null);
  const ref = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  const [pos, setPos] = useState<React.CSSProperties | null>(null);
  useLayoutEffect(() => {
    const place = () => {
      const b = anchor.current?.parentElement?.getBoundingClientRect();
      if (!b) return;
      const vw = window.innerWidth, vh = window.innerHeight, w = Math.min(320, vw * 0.85);
      const x = (v: number) => Math.max(8, Math.min(v, vw - w - 8));
      const up = vh - b.bottom < 300 && b.top > vh - b.bottom;
      setPos({ position: 'fixed', ...(align === 'right' ? { right: x(vw - b.right) } : { left: x(b.left) }), ...(up ? { bottom: vh - b.top + 4 } : { top: b.bottom + 4 }) });
    };
    place();
    const scroll = (e: Event) => { if (!ref.current?.contains(e.target as Node)) close.current(); };
    window.addEventListener('resize', place);
    window.addEventListener('scroll', scroll, true);
    return () => { window.removeEventListener('resize', place); window.removeEventListener('scroll', scroll, true); };
  }, [align]);
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    return () => { if (opener?.isConnected && (!document.activeElement || document.activeElement === document.body || ref.current?.contains(document.activeElement))) opener.focus({ preventScroll: true }); };
  }, []);
  // Focus the first item once the menu is placed: until then it is visibility:hidden and cannot take focus.
  const placed = pos !== null;
  useEffect(() => { if (placed) ref.current?.querySelector<HTMLElement>('[role=menuitem]:not(:disabled)')?.focus({ preventScroll: true }); }, [placed]);
  useEffect(() => {
    const down = (e: MouseEvent) => { const t = e.target as Node; if (!anchor.current?.parentElement?.contains(t) && !ref.current?.contains(t)) onClose(); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); onClose(); } };
    document.addEventListener('mousedown', down);
    document.addEventListener('keydown', key, true);
    return () => { document.removeEventListener('mousedown', down); document.removeEventListener('keydown', key, true); };
  }, [onClose]);
  const arrows = (e: React.KeyboardEvent) => {
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return;
    const list = [...(ref.current?.querySelectorAll<HTMLElement>('[role=menuitem]:not(:disabled)') ?? [])];
    if (!list.length) return;
    e.preventDefault();
    const at = list.indexOf(document.activeElement as HTMLElement);
    const next = e.key === 'Home' ? 0 : e.key === 'End' ? list.length - 1 : (at + (e.key === 'ArrowDown' ? 1 : -1) + list.length) % list.length;
    list[next].focus();
  };
  return (
    <>
      <span ref={anchor} hidden />
      {createPortal(
        <div ref={ref} role="menu" data-testid={testId} onKeyDown={arrows} style={pos ?? { position: 'fixed', visibility: 'hidden' }} className="z-[300] w-80 max-w-[85vw] max-h-72 overflow-y-auto rounded border border-border bg-surface-raised shadow-(--shadow-raised) py-1 text-sm text-text">
          {children}
        </div>,
        document.body,
      )}
    </>
  );
}
const menuItem = 'w-full flex items-center gap-2 text-left px-3 py-1.5 pointer-coarse:min-h-11 hover:bg-hover disabled:opacity-50 disabled:hover:bg-transparent';
const menuHead = 'px-3 pt-1.5 pb-0.5 text-2xs font-semibold uppercase tracking-wider text-text-muted';
const menuNote = 'px-3 py-1.5 text-xs text-text-muted';

/** `Choose file ▾`: From computer…, the file variables in force, the temporary files of the window, Add for another environment…. */
function ChooseMenu({ full, head, onComputer, onVar, onOtherEnv, onClose, align }: {
  full: boolean; /** Opened by a right-click: what the list is for. */ head?: string; onComputer: () => void; onVar: (key: string) => void; onOtherEnv?: () => void; onClose: () => void; align?: 'left' | 'right';
}) {
  const { files, scopeOf } = useFileVars();
  const environments = useEnvironmentStore((s) => s.environments);
  const active = useEnvironmentStore((s) => s.activeEnvironmentId);
  const limits = useFileStore((s) => s.limits);
  const all = [...files].filter(([, f]) => f.temp || f.sha256);
  const vars = all.filter(([, f]) => !f.temp), temps = all.filter(([, f]) => f.temp);
  const others = active ? [] : environments.filter((e) => e.variables?.some((v) => v.type === 'file' && v.file?.sha256));
  const run = (f: () => void) => () => { onClose(); f(); };
  const option = ([key, f]: [string, FileValue]) => (
    <button key={key} type="button" role="menuitem" data-testid={`choose-var-${key}`} disabled={full && !f.temp} className={`${menuItem} flex-wrap`} onClick={run(() => onVar(key))}>
      <FileIcon size={14} aria-hidden="true" className="shrink-0 text-text-muted" />
      <span className="font-mono text-xs">{`{{${key}}}`}</span>
      <span className="basis-full pl-6 text-xs text-text-muted truncate">{`${f.name} · ${formatFileSize(f.size)} · ${scopeOf(key)}`}</span>
    </button>
  );
  return (
    <Popover testId="choose-menu" onClose={onClose} align={align}>
      {head && <div data-testid="choose-menu-head" className="px-3 pt-1.5 pb-1 text-xs font-semibold text-text-muted">{head}</div>}
      <button type="button" role="menuitem" data-testid="choose-computer" className={menuItem} onClick={run(onComputer)}><Upload size={14} aria-hidden="true" /> From computer…</button>
      <hr className="my-1 border-border" />
      <div className={menuHead}>File variables</div>
      {vars.length ? vars.map(option) : temps.length || others.length ? <div data-testid="choose-no-vars" className={menuNote}>No file variables yet. Save a file as a variable in Globals or an environment.</div> : (
        <div data-testid="choose-no-vars" className={`${menuNote} flex flex-col items-start gap-1`}>
          <b className="text-text">No file variables yet</b>
          <span>A file variable keeps a file once, so every request can use it by name.</span>
          <span>To add one, choose From computer… above, then "Save as variable". Or add it in Globals.</span>
          <button type="button" role="menuitem" data-testid="choose-open-globals" className="mt-1 inline-flex items-center gap-1.5 h-7 px-2 rounded border border-border bg-surface text-text hover:bg-hover pointer-coarse:min-h-11" onClick={run(openGlobalsToAdd)}><Globe size={14} aria-hidden="true" /> Open Globals</button>
        </div>
      )}
      {others.length > 0 && <div data-testid="choose-more-envs" className={menuNote}>{`More in environments: ${others.map((e) => e.name).join(', ')}. Choose an environment at the top to use them.`}</div>}
      {full && vars.length > 0 && <div data-testid="choose-limit" className={menuNote}>{`This request already uses ${limits.maxFilesPerRequest} files, the most a request can use. Remove one first.`}</div>}
      {temps.length > 0 && <><hr className="my-1 border-border" /><div data-testid="choose-temp-head" className={menuHead}>{TEMP_SCOPE}</div>{temps.map(option)}</>}
      {onOtherEnv && environments.length > 0 && <><hr className="my-1 border-border" /><button type="button" role="menuitem" data-testid="choose-other-env" className={menuItem} onClick={run(onOtherEnv)}><Layers size={14} aria-hidden="true" /> Add for another environment…</button></>}
    </Popover>
  );
}

/** The saved variable (of any loaded scope, the ones in force first) that holds the same bytes. */
function sameFile(sha256: string | undefined, files: Map<string, FileValue>): ScopeFile | undefined {
  if (!sha256) return undefined;
  const all = scopeFiles().filter((x) => x.file.sha256 === sha256);
  return all.find((x) => files.get(x.key)?.sha256 === sha256) ?? all[0];
}

/** What a file entry can do beyond showing itself; the form-data row and the binary body share it. */
function useFileActions({ entry, name, body, onFile, onVar }: {
  entry: Entry | undefined; name: string; body: RequestBody | undefined;
  /** Takes a file from the computer. Resolves true when the request keeps it (so the pick prompt may ask). */
  onFile: (f: File) => Promise<boolean>; onVar: (key: string) => void;
}) {
  const vars = useFileVars();
  const local = useFileStore((s) => s.local);
  const [menu, openMenu] = useState<'choose' | 'saved' | 'more' | null>(null);
  const [head, setHead] = useState('');
  const setMenu = (m: 'choose' | 'saved' | 'more' | null) => { setHead(''); openMenu(m); };
  const [prompt, setPrompt] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const otherInput = useRef<HTMLInputElement>(null);
  const canEdit = useCanEditFiles();
  const limits = useFileStore((s) => s.limits);
  const full = savedFileCount(body, entry) >= limits.maxFilesPerRequest;
  // The storage was full: the upload turned the file into a temporary variable; the row takes its name.
  const swapped = entry?.fileId ? local[entry.fileId]?.temp : undefined;
  useEffect(() => { if (swapped) onVar(swapped); }, [swapped]); // eslint-disable-line react-hooks/exhaustive-deps
  const pick = async (f: File) => { setPrompt(false); const kept = await onFile(f); if (kept && canEdit && askSave() && f.size <= limits.maxVariableBytes) setPrompt(true); };
  const useVar = (key: string) => { setPrompt(false); onVar(key); };
  const bytes = async (): Promise<Blob | null> => (entry?.fileId && local[entry.fileId]?.file) || (entry ? fileBytes(entry).catch(() => null) : null);
  const saveAsVariable = async () => {
    if (entry?.var) return keepTemp(entry.var);
    const blob = await bytes();
    if (!blob) { useToastStore.getState().addToast('error', 'Could not read the file.'); return; }
    openFileDialog(blob, name, { how: 'var', title: `Save ${name} as a variable`, onSaved: useVar, onUse: useVar });
  };
  const otherEnv = (f: File) => {
    const key = entry?.var && !entry.var.startsWith('temp.') ? entry.var : undefined;
    const { environments, activeEnvironmentId } = useEnvironmentStore.getState();
    const lacks = (e: (typeof environments)[number]) => !key || !e.variables?.some((v) => v.key === key);
    const scope = (environments.find((e) => e._id !== activeEnvironmentId && lacks(e)) ?? environments.find((e) => e._id !== activeEnvironmentId) ?? environments[0])?._id;
    openFileDialog(f, f.name, { how: 'var', anotherName: true, scope, name: key, title: 'Add for another environment',
      intro: key ? `Same name {{${key}}}, so each environment sends its own file.` : 'Use the same name in each environment, so each one sends its own file.', onSaved: useVar, onUse: useVar });
  };
  const neverAsk = (checked: boolean) => {
    if (!checked) return;
    localStorage.setItem(ASK_SAVE_KEY, '0');
    useToastStore.getState().addToast('info', 'You can still save a file as a variable from its status line or its menu. Turn the question back on in Settings.', undefined, 'We won\'t ask "Save this file as a variable too?" again');
  };
  const temps = useFileStore((s) => s.temp);
  /** Right-click on the file cell or the binary body: the same list as Choose file, with a heading. */
  const onContextMenu = (e: React.MouseEvent) => {
    if (!canEdit || (e.target as HTMLElement).closest('input,textarea,[role=menu]')) return;
    e.preventDefault();
    openMenu('choose'); setHead(entry?.var || name ? 'Replace the file' : 'Choose file');
  };
  return { ...vars, temps, local, menu, setMenu, head, onContextMenu, prompt, setPrompt, input, otherInput, canEdit, limits, full, pick, useVar, saveAsVariable, otherEnv, neverAsk };
}
type Actions = ReturnType<typeof useFileActions>;

/** The line or box that says whether the file is kept. */
function SaveLine({ state, fileRef, canEdit, testId, onChoose, onSavedMenu }: { state: ViewState; fileRef: FileRef; canEdit: boolean; testId: string; onChoose: () => void; onSavedMenu?: () => void }) {
  const progress = useFileStore((s) => (fileRef.fileId ? s.local[fileRef.fileId]?.progress : 0) ?? 0);
  const red = 'rounded border border-delete text-delete px-2 py-1';
  const button = 'ml-2 underline font-medium rounded pointer-coarse:min-h-11';

  if (!canEdit) {
    return <p data-testid={testId} className={state === 'saved' ? 'text-success' : 'text-text-muted'}>{state === 'saved' ? 'Saved with the request' : 'Not saved with the request'}</p>;
  }
  if (state === 'saved') {
    return (
      <p data-testid={testId} className="text-success">
        {onSavedMenu ? <button type="button" data-testid="file-state-saved" title="Save as variable" aria-haspopup="menu" className="underline decoration-dotted underline-offset-2 rounded pointer-coarse:min-h-11" onClick={onSavedMenu}>Saved with the request</button> : 'Saved with the request'}
      </p>
    );
  }
  if (state === 'uploading') {
    return (
      <div data-testid={testId} className="text-text-muted">
        <span>{`Saving with the request… ${progress}%`}</span>
        <div role="progressbar" aria-valuenow={progress} aria-valuemin={0} aria-valuemax={100} className="h-1 rounded bg-border overflow-hidden">
          <div className="h-full bg-primary" style={{ width: `${progress}%` }} />
        </div>
      </div>
    );
  }
  if (state === 'failed') {
    return (
      <p data-testid={testId} className={red}>
        Not saved: the upload failed. It is sent only from this tab.
        <button type="button" className={button} onClick={() => retryUpload(fileRef.fileId!)}>Retry</button>
      </p>
    );
  }
  if (state === 'missing') {
    return (
      <p data-testid={testId} className={red}>
        This file was not saved. Choose it again to send it.
        <button type="button" className={button} onClick={onChoose}>Choose again</button>
      </p>
    );
  }
  // 'quota' (and the retired 'toobig' / 'limit'): the row is switching to the temporary variable that holds the file.
  return <p data-testid={testId} className="text-text-muted">{TEMP_SCOPE}</p>;
}

/** Under a file the request keeps: the menu of its status line, the "same file as a variable" bar, the pick prompt. */
function SavedExtras({ a, t, entry, state, requestName }: { a: Actions; t: string; entry: Entry; state: ViewState; requestName: string }) {
  const same = state === 'saved' && a.canEdit ? sameFile(savedHash(entry), a.files) : undefined;
  const switches = same ? scopeFiles().filter((x) => x.key === same.key && x.scopeId !== same.scopeId && x.file.sha256 !== same.file.sha256).map((x) => x.scope) : [];
  const useSame = (key: string) => {
    a.useVar(key);
    useToastStore.getState().addToast('success', 'Only this request changed. Send uses it now; save the request to keep it.', saveRequestAction, `"${requestName}" now uses {{${key}}}`);
  };
  const small = 'h-7 px-2 rounded border border-border bg-surface text-text text-xs hover:bg-hover shrink-0 pointer-coarse:min-h-11';
  const never = (
    <label className="inline-flex items-center gap-1.5 text-xs text-text-muted" title="Stops only this question, in this browser. Save as variable stays on the file's status line and menu.">
      <input type="checkbox" data-testid="save-prompt-never" onChange={(e) => a.neverAsk(e.target.checked)} /> Don't ask this after I pick a file
    </label>
  );
  return (
    <>
      {a.menu === 'saved' && (
        <span className="relative block">
          <Popover testId="saved-menu" onClose={() => a.setMenu(null)}>
            <div data-testid="saved-menu-note" className={menuNote}>Kept with this request and sent every time. Other requests cannot use it.</div>
            <button type="button" role="menuitem" data-testid="saved-menu-save-var" className={menuItem} onClick={() => { a.setMenu(null); void a.saveAsVariable(); }}>Save as variable…</button>
          </Popover>
        </span>
      )}
      {same && !a.prompt && (
        <div data-testid={`same-file-hint-${t}`} className="flex flex-wrap items-center gap-2 rounded border border-info bg-info-subtle text-info px-2 py-1">
          <Info size={14} aria-hidden="true" className="shrink-0" />
          <span className="min-w-0 flex-1">{`This file is already saved as {{${same.key}}} in ${same.scope}.${switches.length ? ` It switches with the environment (${switches.join(', ')} ${switches.length === 1 ? 'has its' : 'have their'} own file).` : ''}`}</span>
          <button type="button" data-testid={`same-file-use-${t}`} className={small} onClick={() => useSame(same.key)}>Use the variable</button>
        </div>
      )}
      {a.prompt && state !== 'missing' && (
        <div data-testid="save-prompt" className="flex flex-col gap-1.5 rounded border border-border bg-surface px-2 py-1.5 text-text">
          {same ? (
            <>
              <b>{`This file is already saved as {{${same.key}}} in ${same.scope}.`}</b>
              <div className="flex flex-wrap items-center gap-2">
                <button type="button" data-testid="save-prompt-use" className={`${small} border-primary`} onClick={() => a.useVar(same.key)}>Use the variable</button>
                <button type="button" data-testid="save-prompt-no" className={small} onClick={() => a.setPrompt(false)}>Keep the file here</button>
                {never}
              </div>
            </>
          ) : (
            <>
              <b>Save this file as a variable too?</b>
              <span>Then every request can use it.</span>
              <div className="flex flex-wrap items-center gap-2">
                <button type="button" data-testid="save-prompt-yes" className={`${small} border-primary`} onClick={() => { a.setPrompt(false); void a.saveAsVariable(); }}>Save as variable</button>
                <button type="button" data-testid="save-prompt-no" className={small} onClick={() => a.setPrompt(false)}>Just this request</button>
                {never}
              </div>
              <span data-testid="save-prompt-never-help" className="text-text-muted">"Don't ask" stops only this question. Save as variable stays on the file's status line.</span>
            </>
          )}
        </div>
      )}
    </>
  );
}

/** A row / binary body that takes its file from a variable: the chip, the file, where it is from or why it is not set. */
function VarLines({ a, t, name }: { a: Actions; t: string; name: string }) {
  const f = a.files.get(name);
  const ok = !!f && (!!f.temp || !!f.sha256);
  const temp = name.startsWith('temp.');
  const red = 'rounded border border-delete text-delete px-2 py-1';
  // Desktop app: a big file with no path on disk cannot be streamed. Said on the row, before Send.
  const held = f?.temp ? a.temps[f.temp]?.file : undefined;
  const repick = useRef<HTMLInputElement>(null);
  const fromDisk = (file: File) => {
    replaceTemp(name, file);
    useToastStore.getState().addToast('success', 'The desktop app can send it now.', undefined, `{{${name}}} is now ${file.name}, from disk`);
  };
  if (ok && f.temp && isPathlessBig(held)) {
    return (
      <div data-testid="file-pathless" className="flex flex-wrap items-center gap-2 rounded border border-warning bg-warning-subtle text-warning px-2 py-1">
        <span className="min-w-0 flex-1">{pathlessText(f.name, f.size)}</span>
        {a.canEdit && <PickerInput inputRef={repick} testId={`file-pathless-input-${t}`} label="The file, from disk" onFile={fromDisk} />}
        {a.canEdit && <button type="button" data-testid="file-pathless-choose" className="h-7 px-2 rounded border border-border bg-surface text-text text-xs hover:bg-hover shrink-0 pointer-coarse:min-h-11" onClick={() => repick.current?.click()}>Choose the file from disk…</button>}
      </div>
    );
  }
  return ok && f.temp ? (
    <p data-testid="file-temp" className="rounded border border-info bg-info-subtle text-info px-2 py-1">
      {`${TEMP_SCOPE}: sent from this window only, never uploaded. Gone when you close or reload it.${f.size > a.limits.maxFileBytes ? ` Over ${limitLabel(a.limits.maxFileBytes)}, so the request cannot keep it.` : ''} `}
      {a.canEdit && (f.size <= a.limits.maxVariableBytes
        ? <button type="button" data-testid={`temp-save-var-${t}`} className="underline font-medium rounded pointer-coarse:min-h-11" onClick={() => keepTemp(name)}>Save as variable</button>
        : `Over ${limitLabel(a.limits.maxVariableBytes)}, so it cannot be a variable.`)}
    </p>
  ) : ok ? (
    <p data-testid="file-var-from" className="text-success">{`From the variable, in ${a.scopeOf(name)}`}</p>
  ) : (
    <p data-testid="file-var-missing" className={red}>{temp ? tempGoneText(name) : `{{${name}}} is not set in ${a.envName}. Choose an environment that has it, or another file.`}</p>
  );
}
const chip = (name: string) => (
  <span data-testid="file-var-chip" className={`shrink-0 max-w-full truncate rounded border px-1.5 py-0.5 font-mono text-xs text-primary-strong dark:text-primary ${name.startsWith('temp.') ? 'border-dashed border-primary' : 'border-primary/40 bg-primary/10'}`}>{`{{${name}}}`}</span>
);
const downloadVar = (f: FileValue | undefined) => {
  if (!f) return;
  const temp = f.temp ? useFileStore.getState().temp[f.temp]?.file : undefined;
  void download(temp ?? f, f.name);
};

function PickerInput({ inputRef, testId, label, onFile }: { inputRef: React.RefObject<HTMLInputElement | null>; testId: string; label: string; onFile: (f: File) => void }) {
  return (
    <input ref={inputRef} type="file" data-testid={testId} aria-label={label} tabIndex={-1} className="sr-only"
      onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) onFile(f); }} />
  );
}

const iconButton = 'p-1 rounded text-text-muted hover:text-text hover:bg-hover focus-visible:outline-2 focus-visible:outline-focus';
const chooseButton = 'h-8 px-3 rounded border border-border bg-surface text-text hover:bg-hover shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus pointer-coarse:min-h-11';

/** The value cell of a form-data File row. */
export function FileCell({ index, name, fileRef, body, onFile, onVar, onRemove, onDeleteRow }: {
  index: number; name: string; fileRef: Entry; body?: RequestBody;
  onFile: (f: File) => Promise<boolean>; onVar: (key: string) => void; onRemove: () => void; onDeleteRow: () => void;
}) {
  const a = useFileActions({ entry: fileRef, name, body, onFile, onVar });
  const { canEdit } = a;
  const requestName = useRequestStore((s) => s.activeRequest?.name) || 'Untitled request';
  const state = viewState(fileRef, a.local);
  const { over, handlers } = useDrop(canEdit, a.pick);
  const struck = state === 'missing';
  const varFile = fileRef.var ? a.files.get(fileRef.var) : undefined;
  const has = !!name || !!fileRef.var;
  const canDownload = fileRef.var ? !!varFile && (!!varFile.temp || !!varFile.sha256) : state === 'saved';
  const doDownload = () => (fileRef.var ? downloadVar(varFile) : void download(fileRef, name));
  const keepable = canEdit && (fileRef.var ? !!varFile?.temp && varFile.size <= a.limits.maxVariableBytes : state === 'saved');
  const choose = <ChooseMenu full={a.full} head={a.head} onComputer={() => a.input.current?.click()} onVar={a.useVar} onOtherEnv={canEdit ? () => a.otherInput.current?.click() : undefined} onClose={() => a.setMenu(null)} align={has ? 'right' : 'left'} />;

  return (
    <div {...handlers} onContextMenu={a.onContextMenu} className={`w-full min-w-0 flex flex-col gap-1 p-1 text-xs ${over ? 'outline-2 -outline-offset-2 outline-dashed outline-focus' : ''}`}>
      {canEdit && <PickerInput inputRef={a.input} testId={`kv-file-${index}`} label={`File, row ${index + 1}`} onFile={a.pick} />}
      {canEdit && <PickerInput inputRef={a.otherInput} testId={`kv-file-other-${index}`} label={`File for another environment, row ${index + 1}`} onFile={a.otherEnv} />}
      {!has ? (
        canEdit ? (
          <div className="relative flex items-center gap-2">
            <button type="button" data-testid={`kv-file-${index}-btn`} aria-haspopup="menu" aria-expanded={a.menu === 'choose'} className={`${chooseButton} inline-flex items-center gap-1`} onClick={() => a.setMenu(a.menu === 'choose' ? null : 'choose')}>Choose file <ChevronDown size={14} aria-hidden="true" /></button>
            {!touchOnly() && <span className="text-text-muted truncate @max-[480px]:hidden">or drop it here</span>}
            {a.menu === 'choose' && choose}
          </div>
        ) : <span data-testid={`kv-file-${index}-none`} className="text-text-muted">No file</span>
      ) : (
        <>
          <div className="relative flex items-center gap-1.5 min-w-0">
            {fileRef.var ? chip(fileRef.var) : <FileIcon size={14} aria-hidden="true" className="shrink-0 text-text-muted" />}
            {fileRef.var ? (varFile && <><FileName name={varFile.name} /><span className="shrink-0 text-text-muted">{formatFileSize(varFile.size)}</span></>) : (
              <>
                <FileName name={name} struck={struck} />
                {typeof fileRef.size === 'number' && <span className="shrink-0 text-text-muted">{formatFileSize(fileRef.size)}</span>}
              </>
            )}
            <span className="ml-auto flex shrink-0 @max-[480px]:hidden">
              {canEdit && state !== 'uploading' && (!struck || !!fileRef.var) && <button type="button" data-testid={`file-replace-${index}`} title="Replace file" aria-label="Replace file" aria-haspopup="menu" className={iconButton} onClick={() => a.setMenu(a.menu === 'choose' ? null : 'choose')}><RefreshCw size={14} aria-hidden="true" /></button>}
              {canDownload && <button type="button" data-testid={`file-download-${index}`} title="Download" aria-label="Download" className={iconButton} onClick={doDownload}><Download size={14} aria-hidden="true" /></button>}
              {canEdit && <button type="button" data-testid={`file-remove-${index}`} title="Remove file" aria-label="Remove file" className={iconButton} onClick={onRemove}><X size={14} aria-hidden="true" /></button>}
            </span>
            {(canEdit || canDownload) && (
              <span className="ml-auto hidden @max-[480px]:inline-flex shrink-0">
                <button type="button" data-testid={`kv-file-menu-${index}`} aria-label="File actions" aria-haspopup="menu" aria-expanded={a.menu === 'more'} className={`${iconButton} min-w-11 min-h-11 flex items-center justify-center`} onClick={() => a.setMenu(a.menu === 'more' ? null : 'more')}>
                  <MoreVertical size={16} aria-hidden="true" />
                </button>
              </span>
            )}
            {a.menu === 'more' && (
              <Popover testId="file-more-menu" onClose={() => a.setMenu(null)} align="right">
                {([
                  canEdit && ['Replace file', () => a.setMenu('choose')],
                  keepable && ['Save as variable…', () => { a.setMenu(null); void a.saveAsVariable(); }],
                  canEdit && ['Add for another environment…', () => { a.setMenu(null); a.otherInput.current?.click(); }],
                  canDownload && ['Download', () => { a.setMenu(null); doDownload(); }],
                  canEdit && ['Remove file', () => { a.setMenu(null); onRemove(); }],
                  canEdit && ['Delete row', () => { a.setMenu(null); onDeleteRow(); }],
                ].filter(Boolean) as [string, () => void][]).map(([label, run]) => (
                  <button key={label} type="button" role="menuitem" className="w-full text-left px-3 min-h-11 hover:bg-hover" onClick={run}>{label}</button>
                ))}
              </Popover>
            )}
            {a.menu === 'choose' && choose}
          </div>
          {fileRef.var ? <VarLines a={a} t={String(index)} name={fileRef.var} /> : (
            <>
              <SaveLine state={state} fileRef={fileRef} canEdit={canEdit} testId={struck && canEdit ? `kv-file-missing-${index}` : `kv-file-state-${index}`} onChoose={() => a.input.current?.click()} onSavedMenu={() => a.setMenu(a.menu === 'saved' ? null : 'saved')} />
              <SavedExtras a={a} t={String(index)} entry={fileRef} state={state} requestName={requestName} />
            </>
          )}
        </>
      )}
    </div>
  );
}

/** Under the form-data table: the limits are visible before a file is refused. */
export function FilesFooter({ body }: { body: RequestBody }) {
  const local = useFileStore((s) => s.local);
  const limits = useFileStore((s) => s.limits);
  const refused = useFileStore((s) => s.quotaRefused);
  const loadLimits = useFileStore((s) => s.loadLimits);
  const workspaceId = useAuthStore((s) => s.activeWorkspace?._id);
  useEffect(() => { void loadLimits(); }, [loadLimits, workspaceId]);
  const n = savedFileCount(body);
  void local; // redrawn when an upload changes state
  return (
    <div data-testid="body-files-footer" className="shrink-0">
      <div className="flex justify-between gap-2 pt-1 text-xs text-text-muted">
        <span>{`This request keeps ${n} of ${limits.maxFilesPerRequest} files, up to ${limitLabel(limits.maxFileBytes)} each. A bigger file is sent from this window only, or save it as a file variable (up to ${limitLabel(limits.maxVariableBytes)}).`}</span>
        {(refused || limits.usedBytes >= limits.quotaBytes * 0.8) && (
          <span data-testid="body-files-usage">{`Workspace files: ${formatFileSize(limits.usedBytes)} of ${limitLabel(limits.quotaBytes)}`}</span>
        )}
      </div>
    </div>
  );
}

/** The `binary` body type: one file is the whole body. */
export function BinaryBodyField({ body, headerType, onChange }: {
  body: RequestBody; headerType?: string; onChange: (binary: BinaryFile | undefined) => void;
}) {
  const loadLimits = useFileStore((s) => s.loadLimits);
  const workspaceId = useAuthStore((s) => s.activeWorkspace?._id);
  useEffect(() => { void loadLimits(); }, [loadLimits, workspaceId]);
  const ref = body.binary;
  const requestName = useRequestStore((s) => s.activeRequest?.name) || 'Untitled request';
  const onFile = async (file: File) => {
    const got = await attachFile(file, savedFileCount(body, body.binary));
    onChange(got.var ? { var: got.var } : { filename: file.name, ...got });
    return !got.var;
  };
  const a = useFileActions({ entry: ref, name: ref?.filename ?? '', body, onFile, onVar: (key) => onChange({ var: key }) });
  const { canEdit, limits } = a;
  const { over, handlers } = useDrop(canEdit, a.pick);
  const state = ref ? viewState(ref, a.local) : 'missing';
  const varFile = ref?.var ? a.files.get(ref.var) : undefined;
  const fileType = ref?.var ? varFile?.contentType : ref?.contentType;
  const typeLine = headerType !== undefined ? `Content-Type: ${headerType} · set in Headers`
    : fileType && fileType !== 'application/octet-stream' ? `Content-Type: ${fileType} · from the file`
    : 'Content-Type: application/octet-stream · file type unknown';
  const action = 'h-8 px-3 rounded border border-border bg-surface text-text text-sm hover:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus @max-[480px]:w-full @max-[480px]:h-11';
  const canDownload = ref?.var ? !!varFile && (!!varFile.temp || !!varFile.sha256) : state === 'saved';
  const choose = <ChooseMenu full={a.full} head={a.head} onComputer={() => a.input.current?.click()} onVar={a.useVar} onOtherEnv={canEdit ? () => a.otherInput.current?.click() : undefined} onClose={() => a.setMenu(null)} />;

  return (
    <div data-testid="body-binary" {...handlers} onContextMenu={a.onContextMenu} className="@container h-full overflow-y-auto p-4">
      {canEdit && <PickerInput inputRef={a.input} testId="body-binary-input" label="Body file" onFile={a.pick} />}
      {canEdit && <PickerInput inputRef={a.otherInput} testId="body-binary-other-input" label="Body file for another environment" onFile={a.otherEnv} />}
      {!ref ? (
        canEdit ? (
          <div className={`flex flex-col items-center justify-center gap-3 h-full min-h-40 text-center text-sm rounded-md ${touchOnly() ? '' : '@min-[480px]:border-2 @min-[480px]:border-dashed'} ${over ? 'border-primary bg-primary/5' : 'border-border'}`}>
            {!touchOnly() && <span className="text-text @max-[480px]:hidden">{over ? 'Drop to attach the file' : 'Drop a file here'}</span>}
            <span className="relative">
              <button type="button" data-testid="body-binary-choose" aria-haspopup="menu" aria-expanded={a.menu === 'choose'} className={`${chooseButton} inline-flex items-center gap-1 @max-[480px]:h-11 @max-[480px]:w-full`} onClick={() => a.setMenu(a.menu === 'choose' ? null : 'choose')}>Choose file <ChevronDown size={14} aria-hidden="true" /></button>
              {a.menu === 'choose' && choose}
            </span>
            <span className="text-xs text-text-muted px-2">{`Files up to ${limitLabel(limits.maxFileBytes)} are saved with the request. Bigger files are sent, but not saved.`}</span>
          </div>
        ) : <p data-testid="body-binary-none" className="text-sm text-text-muted">No file</p>
      ) : (
        <div data-testid="body-binary-card" className={`flex flex-col gap-2 rounded-md border p-3 text-xs ${over ? 'border-primary border-dashed' : 'border-border'}`}>
          {over && <span className="text-sm">Drop to attach the file</span>}
          <div className="flex items-center gap-2 min-w-0 text-sm">
            {ref.var ? chip(ref.var) : <FileIcon size={16} aria-hidden="true" className="shrink-0 text-text-muted" />}
            {ref.var ? (varFile && <><FileName name={varFile.name} /><span className="shrink-0 text-text-muted">{formatFileSize(varFile.size)}</span></>) : (
              <>
                <FileName name={ref.filename ?? ''} struck={state === 'missing'} />
                {typeof ref.size === 'number' && <span className="shrink-0 text-text-muted">{formatFileSize(ref.size)}</span>}
              </>
            )}
            {canEdit && <button type="button" title="Remove file" aria-label="Remove file" className={`${iconButton} ml-auto @max-[480px]:hidden`} onClick={() => onChange(undefined)}><X size={14} aria-hidden="true" /></button>}
          </div>
          {ref.var ? <VarLines a={a} t="binary" name={ref.var} /> : (
            <>
              <SaveLine state={state} fileRef={ref} canEdit={canEdit} testId="body-binary-state" onChoose={() => a.input.current?.click()} onSavedMenu={() => a.setMenu(a.menu === 'saved' ? null : 'saved')} />
              <SavedExtras a={a} t="binary" entry={ref} state={state} requestName={requestName} />
            </>
          )}
          <p data-testid="body-binary-type" className="text-text-muted break-words">{typeLine}</p>
          <div className="relative flex flex-wrap gap-2 @max-[480px]:flex-col">
            {canEdit && <button type="button" data-testid="file-replace-binary" aria-haspopup="menu" className={action} onClick={() => a.setMenu(a.menu === 'choose' ? null : 'choose')}>Replace</button>}
            {canDownload && <button type="button" data-testid="file-download-binary" className={action} onClick={() => (ref.var ? downloadVar(varFile) : void download(ref, ref.filename ?? 'file'))}>Download</button>}
            {canEdit && (ref.var ? !!varFile?.temp && varFile.size <= limits.maxVariableBytes : state === 'saved') && <button type="button" className={`${action} hidden @max-[480px]:block`} onClick={() => void a.saveAsVariable()}>Save as variable…</button>}
            {canEdit && <button type="button" data-testid="file-other-env-binary" className={`${action} hidden @max-[480px]:block`} onClick={() => a.otherInput.current?.click()}>Add for another environment…</button>}
            {canEdit && <button type="button" className={`${action} hidden @max-[480px]:block`} onClick={() => onChange(undefined)}>Remove</button>}
            {a.menu === 'choose' && choose}
          </div>
        </div>
      )}
    </div>
  );
}
