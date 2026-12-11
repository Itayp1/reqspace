import { useEffect, useMemo, useRef, useState } from 'react';
import { create } from 'zustand';
import { File as FileIcon, Globe, Info, Upload } from 'lucide-react';
import type { RequestBody } from '../../store/requestStore';
import { useEnvironmentStore } from '../../store/environmentStore';
import { useFileStore } from '../../store/fileStore';
import { useToastStore } from '../../store/toastStore';
import { fileVariables } from '../../utils/variables';
import type { FileValue } from '../../utils/varScopes';
import { base64Size, isTextType, limitLabel, patchScopeVariable, refusal, scopeFiles, scopeVariables, sizeLabel } from '../../utils/saveVariable';
import { bodyEditor, insertInBody, lineOf, undoBody, type TextRange } from '../../utils/bodyInsert';
import { openGlobalsToAdd } from '../../utils/useInRequest';
import { sha256Hex } from '../../utils/sha256';
import { customConfirm } from '../../utils/dialog';
import { fileFromBase64 } from '../environment/FileVariableRow';
import { openFileDialog } from './FileDialog';
import { TEMP_SCOPE } from './FileField';

/** A file written out in a text body: a long run of base64. */
const B64_RUN = /[A-Za-z0-9+/]{120,}={0,2}/g;
export const base64Runs = (raw: string): (TextRange & { text: string })[] => [...raw.matchAll(B64_RUN)].map((m) => ({ start: m.index!, end: m.index! + m[0].length, text: m[0] }));

/** What a file put at `off` takes the place of: the written-out base64 run, or the `{{token}}`, the caret is in. */
export function fileSpot(raw: string, off: number): (TextRange & { tok?: string }) | undefined {
  const run = base64Runs(raw).find((r) => off >= r.start && off <= r.end);
  if (run) return { start: run.start, end: run.end };
  const t = [...raw.matchAll(/\{\{[^{}]*\}\}/g)].find((x) => off > x.index! && off < x.index! + x[0].length);
  return t && { start: t.index!, end: t.index! + t[0].length, tok: t[0] };
}

/** The "Insert file" list of the raw body editor: where it opens, and the base64 run or token it replaces (if any). */
const useInsertFile = create<{ at: { x: number; y: number; range?: TextRange; line?: number; tok?: string } | null }>(() => ({ at: null }));

const undo = { label: 'Undo', run: undoBody };
const toast = (message: string) => useToastStore.getState().addToast('success', message, undo);

/** Opens the list at the caret (or under `anchor`). `replace`: a run / token under the caret is selected and replaced whole. */
function openList(ed: any, replace: boolean, anchor?: HTMLElement) {
  const m = ed.getModel(), pos = ed.getPosition();
  if (!m || !pos) return;
  const spot = replace ? fileSpot(m.getValue(), m.getOffsetAt(pos)) : undefined;
  if (spot) { // show what will be replaced
    const a = m.getPositionAt(spot.start), b = m.getPositionAt(spot.end);
    ed.setSelection({ startLineNumber: a.lineNumber, startColumn: a.column, endLineNumber: b.lineNumber, endColumn: b.column });
  }
  const at = ed.getScrolledVisiblePosition(pos);
  const box = (anchor ?? ed.getDomNode()).getBoundingClientRect();
  useInsertFile.setState({ at: {
    x: anchor ? box.left : box.left + (at?.left ?? 0), y: anchor ? box.bottom + 4 : box.top + (at?.top ?? 0) + (at?.height ?? 18),
    range: spot && { start: spot.start, end: spot.end }, line: spot ? pos.lineNumber : undefined, tok: spot?.tok,
  } });
}
/** The `Insert file…` button of the body toolbar: the same list, at the caret (a caret in a run / token replaces it). */
export function openInsertFile(anchor: HTMLElement) {
  const ed = bodyEditor();
  if (ed) return openList(ed, true, anchor);
  const box = anchor.getBoundingClientRect();
  useInsertFile.setState({ at: { x: box.left, y: box.bottom + 4 } });
}

const MENU_IDS: Record<string, string> = { 'Insert file…': 'ctx-insert-file', 'Put a file here…': 'ctx-insert-file', 'Insert variable…': 'ctx-insert-variable' };

/** Right-click entries of the raw body editor, first in the menu: `Insert file…`, or `Put a file here…` on a written-out base64 run or inside a `{{token}}`. */
export function registerInsertFile(ed: any) {
  const onSpot = ed.createContextKey('reqspaceOnFileSpot', false);
  ed.__reqspaceCanEditFiles = ed.createContextKey('reqspaceCanEditFiles', true); // a viewer gets neither entry
  ed.onDidChangeCursorPosition(() => { const m = ed.getModel(); onSpot.set(!!m && !!fileSpot(m.getValue(), m.getOffsetAt(ed.getPosition()))); });
  ed.addAction({ id: 'reqspace.insertFile', label: 'Insert file…', contextMenuGroupId: 'navigation', contextMenuOrder: 1, precondition: '!reqspaceOnFileSpot && reqspaceCanEditFiles && !editorReadonly', run: () => openList(ed, false) });
  ed.addAction({ id: 'reqspace.putFileHere', label: 'Put a file here…', contextMenuGroupId: 'navigation', contextMenuOrder: 1, precondition: 'reqspaceOnFileSpot && reqspaceCanEditFiles && !editorReadonly', run: () => openList(ed, true) });
  // Monaco draws its own menu (inside a shadow root): our entries get their test ids once it is up.
  ed.onContextMenu(() => setTimeout(() => {
    const roots = [document, ...[...document.querySelectorAll('.shadow-root-host')].map((h) => h.shadowRoot)];
    for (const root of roots) root?.querySelectorAll('.monaco-menu .action-label').forEach((el) => { const id = MENU_IDS[el.textContent || '']; if (id) el.setAttribute('data-testid', id); });
  }, 30));
}

const tooBig = (name: string, size: number, max: number) =>
  void customConfirm('File too big for a text body', `${name} is ${sizeLabel(size)}. A text body can take a file up to ${limitLabel(max)}. Send bigger files as a form-data file or as the binary body.`, 'OK');

/** Above the raw editor: written-out base64 files, "as is" files that are not text; and the Insert file list. */
export function BodyFileTools({ body, canEdit }: { body: RequestBody; canEdit: boolean }) {
  const at = useInsertFile((s) => s.at);
  const environments = useEnvironmentStore((s) => s.environments);
  const active = useEnvironmentStore((s) => s.activeEnvironmentId);
  const globals = useEnvironmentStore((s) => s.globalEnvironment);
  const temp = useFileStore((s) => s.temp);
  const max = useFileStore((s) => s.limits.maxVariableBytes);
  const input = useRef<HTMLInputElement>(null);
  const raw = body.mode === 'raw' ? body.raw || '' : '';
  const files = useMemo(() => fileVariables(), [environments, active, globals, temp]); // eslint-disable-line react-hooks/exhaustive-deps
  const env = environments.find((e) => e._id === active);
  const scopeOf = (name: string, f: FileValue) => (f.temp ? TEMP_SCOPE : env?.variables?.some((v) => v.key === name && v.type === 'file') ? env.name : 'Global');
  const close = () => useInsertFile.setState({ at: null });
  const back = () => { close(); bodyEditor()?.focus(); };
  useEffect(() => () => close(), []);
  useEffect(() => { bodyEditor()?.__reqspaceCanEditFiles?.set(canEdit); });

  // The written-out files (the first few), and which saved variable holds the same bytes. Looked at after typing stops.
  const [runs, setRuns] = useState<(TextRange & { text: string; line: number; size: number; same?: { key: string; scope: string } })[]>([]);
  useEffect(() => {
    if (!canEdit || raw.length < 120) { setRuns([]); return; }
    let live = true;
    const t = setTimeout(async () => {
      const saved = scopeFiles();
      const found = await Promise.all(base64Runs(raw).slice(0, 3).map(async (r) => {
        const file = fileFromBase64(r.text, 'file.bin');
        const sha = file && saved.length ? await sha256Hex(file).catch(() => '') : '';
        const hit = sha ? saved.find((x) => x.file.sha256 === sha && files.get(x.key)?.sha256 === sha) ?? saved.find((x) => x.file.sha256 === sha) : undefined;
        return { ...r, line: lineOf(raw, r.start), size: file?.size ?? Math.floor(r.text.length * 3 / 4), same: hit && { key: hit.key, scope: hit.scope } };
      }));
      if (live) setRuns(found);
    }, 300);
    return () => { live = false; clearTimeout(t); };
  }, [raw, canEdit, files]);

  const openAt = (el: HTMLElement, r: TextRange, line: number) => { const b = el.getBoundingClientRect(); useInsertFile.setState({ at: { x: b.left, y: b.bottom + 4, range: { start: r.start, end: r.end }, line } }); };
  const put = (key: string) => {
    const where = at; close();
    insertInBody(`{{${key}}}`, where?.range);
    toast(where?.tok ? `Replaced ${where.tok} with {{${key}}}` : where?.range ? `Replaced the base64 on line ${where.line} with {{${key}}}` : `Inserted {{${key}}}`);
  };
  const fromComputer = async (file: File) => {
    const where = at; close();
    if (file.size > max) return tooBig(file.name, file.size, max);
    // Already a variable (the same bytes): it is used, nothing is asked.
    const sha = await sha256Hex(file).catch(() => '');
    const hit = scopeFiles().find((x) => x.file.sha256 === sha && files.get(x.key)?.sha256 === sha);
    if (hit) { insertInBody(`{{${hit.key}}}`, where?.range); toast(`Used {{${hit.key}}}: this file is already saved in ${hit.scope}`); return; }
    const held = Object.entries(temp).find(([, t]) => t.name === file.name && t.size === file.size && (t.file as File).lastModified === file.lastModified);
    if (held) { insertInBody(`{{${held[0]}}}`, where?.range); toast(`Used {{${held[0]}}}: this file is already in this window`); return; }
    openFileDialog(file, file.name, { how: 'temp', anotherName: true, range: where?.range, title: where?.tok ? `Put ${file.name} instead of ${where.tok}` : where?.range ? `Put ${file.name} on line ${where.line}` : `Insert ${file.name}`, intro: 'The body gets {{name}}. The file is filled in when you send.' });
  };
  const keep = (r: (typeof runs)[number]) => {
    const file = fileFromBase64(r.text, `line-${r.line}.bin`);
    if (!file) return;
    if (file.size > max) return tooBig(file.name, file.size, max);
    openFileDialog(file, file.name, { how: 'var', anotherName: true, mode: 'base64', range: { start: r.start, end: r.end }, title: `Keep line ${r.line} as a variable`, intro: `Keeps the file that is written out on line ${r.line} and puts {{name}} in its place.` });
  };
  const useSame = (r: (typeof runs)[number]) => { insertInBody(`{{${r.same!.key}}}`, { start: r.start, end: r.end }); toast(`Line ${r.line} now uses {{${r.same!.key}}}`); };

  const inRaw = body.mode === 'raw' ? [...files].filter(([name, f]) => f.mode === 'asis' && raw.includes(`{{${name}}}`)) : [];
  const notText = inRaw.filter(([, f]) => !isTextType(f.contentType));
  // A text file put in "as is" between quotes of a JSON body: its own quotes and line breaks end up inside the string.
  const inJson = (body.rawLanguage || 'json') === 'json' ? inRaw.filter(([name, f]) => isTextType(f.contentType) && raw.includes(`"{{${name}}}"`)) : [];
  /** `Switch {{name}} to base64`: saves the variable at once (it changes every request that uses it), with Undo. */
  const switchMode = async (name: string, f: FileValue, mode: 'base64' | 'asis') => {
    const scopeId = f.temp ? 'temp' : env?.variables?.some((v) => v.key === name && v.type === 'file') ? env._id : 'global';
    try {
      if (f.temp) useFileStore.setState((s) => (s.temp[name] ? { temp: { ...s.temp, [name]: { ...s.temp[name], mode } } } : s));
      else {
        const row = scopeVariables(scopeId).find((v) => v.key === name && v.type === 'file');
        if (!row?.file) return;
        await patchScopeVariable(scopeId, name, { set: { key: name, enabled: row.enabled, file: { ...row.file, mode } } });
      }
    } catch (e) { useToastStore.getState().addToast('error', refusal(e, f.size)); return; }
    if (mode === 'base64') useToastStore.getState().addToast('success', `Changed in ${scopeOf(name, f)}, for every request that uses it.`, { label: 'Undo', run: () => void switchMode(name, f, 'asis') }, `{{${name}}} now gives base64`);
  };
  const toB64 = (name: string, f: FileValue) => canEdit && (
    <button type="button" data-testid={`asis-to-b64-${name}`} className="ml-1 underline font-medium rounded pointer-coarse:min-h-11" onClick={() => void switchMode(name, f, 'base64')}>{`Switch {{${name}}} to base64`}</button>
  );
  const all = [...files].filter(([, f]) => f.temp || f.sha256);
  const vars = all.filter(([, f]) => !f.temp), temps = all.filter(([, f]) => f.temp);
  const others = active ? [] : environments.filter((e) => e.variables?.some((v) => v.type === 'file' && v.file?.sha256));
  const bar = 'flex flex-wrap items-center gap-2 rounded border border-info bg-info-subtle text-info px-3 py-1.5 text-xs';
  const small = 'h-7 px-2 rounded border border-border bg-surface text-text text-xs hover:bg-hover shrink-0 pointer-coarse:min-h-11';
  const item = 'w-full flex flex-wrap items-center gap-2 text-left px-3 py-1.5 pointer-coarse:min-h-11 hover:bg-hover';
  const option = ([key, f]: [string, FileValue]) => (
    <button key={key} type="button" role="menuitem" data-testid={`insert-file-${key}`} className={item} onClick={() => (f.size > max ? (close(), tooBig(f.name, f.size, max)) : put(key))}>
      <FileIcon size={14} aria-hidden="true" className="shrink-0 text-text-muted" />
      <span className="font-mono text-xs">{`{{${key}}}`}</span>
      <span className="basis-full pl-6 text-xs text-text-muted truncate">{`${f.name} · ${sizeLabel(f.size)} · ${f.mode === 'asis' ? 'as is' : `${sizeLabel(base64Size(f.size))} as base64`} · ${scopeOf(key, f)}`}</span>
    </button>
  );

  return (
    <>
      {runs.map((r) => (r.same ? (
        <div key={r.start} data-testid="same-file-hint-body" className={bar}>
          <Info size={14} aria-hidden="true" className="shrink-0" />
          <span className="min-w-0 flex-1">{`Line ${r.line} has a file written out as base64. It is already saved as {{${r.same.key}}} in ${r.same.scope}.`}</span>
          <button type="button" data-testid="same-file-use-body" className={small} onClick={() => useSame(r)}>Use the variable</button>
          <button type="button" data-testid="b64-replace-body" className={small} onClick={(e) => openAt(e.currentTarget, r, r.line)}>Put a file here…</button>
        </div>
      ) : (
        <div key={r.start} data-testid="b64-hint-body" className={bar}>
          <Info size={14} aria-hidden="true" className="shrink-0" />
          <span className="min-w-0 flex-1">{`Line ${r.line} has a file written out as base64 (${sizeLabel(r.size)} · ${sizeLabel(r.text.length)} as base64).`}</span>
          <button type="button" data-testid="b64-replace-body" className={small} onClick={(e) => openAt(e.currentTarget, r, r.line)}>Put a file here…</button>
          <button type="button" data-testid="b64-keep-body" className={small} onClick={() => keep(r)}>Keep this one as a variable</button>
        </div>
      )))}
      {notText.map(([name, f]) => (
        <p key={name} data-testid="asis-warning" role="status" className="text-xs px-3 py-1.5 rounded border border-warning bg-warning-subtle text-warning">
          {`{{${name}}} is set to "as is", but it is not a text file (${f.contentType}). Send stops until you switch it to base64.`}{toB64(name, f)}
        </p>
      ))}
      {inJson.map(([name, f]) => (
        <p key={name} data-testid="asis-in-json-warning" role="status" className="text-xs px-3 py-1.5 rounded border border-warning bg-warning-subtle text-warning">
          {`{{${name}}} goes in as is, inside quotes in a JSON body. Quotes or line breaks in ${f.name} will break the JSON.`}{toB64(name, f)}
        </p>
      ))}
      <input ref={input} type="file" data-testid="body-insert-file-input" aria-label="File to insert in the body" tabIndex={-1} className="sr-only"
        onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void fromComputer(f); }} />
      {at && (
        <>
          <div className="fixed inset-0 z-[9998]" onMouseDown={close} onContextMenu={(e) => { e.preventDefault(); close(); }} />
          <div role="menu" data-testid="insert-file-menu" style={{ left: Math.max(8, Math.min(at.x, window.innerWidth - 336)), top: Math.max(8, Math.min(at.y, window.innerHeight - 300)) }}
            className="fixed z-[9999] w-80 max-w-[90vw] max-h-72 overflow-y-auto rounded border border-border bg-surface-raised shadow-(--shadow-raised) py-1 text-sm text-text"
            onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); back(); } }}>
            <div className="px-3 pt-1.5 pb-1 text-xs font-semibold text-text-muted">{at.tok ? `Put a file here, instead of ${at.tok}` : at.range ? 'Put a file here, instead of the base64' : 'Insert file'}</div>
            <button type="button" role="menuitem" autoFocus data-testid="insert-file-computer" className={item} onClick={() => input.current?.click()}><Upload size={14} aria-hidden="true" /> From computer…</button>
            <hr className="my-1 border-border" />
            <div className="px-3 pt-1.5 pb-0.5 text-2xs font-semibold uppercase tracking-wider text-text-muted">File variables</div>
            {vars.length ? vars.map(option) : temps.length || others.length ? <div data-testid="insert-no-vars" className="px-3 py-1.5 text-xs text-text-muted">No file variables yet. Choose From computer… to add one.</div> : (
              <div data-testid="insert-no-vars" className="flex flex-col items-start gap-1 px-3 py-1.5 text-xs text-text-muted">
                <b className="text-text">No file variables yet</b>
                <span>A file variable keeps a file once, so every request can use it by name.</span>
                <span>To add one, choose From computer… above, then "As a variable". Or add it in Globals.</span>
                <button type="button" data-testid="insert-open-globals" className={`${small} mt-1 inline-flex items-center gap-1.5`} onClick={() => { close(); openGlobalsToAdd(); }}><Globe size={14} aria-hidden="true" /> Open Globals</button>
              </div>
            )}
            {others.length > 0 && <div className="px-3 py-1.5 text-xs text-text-muted">{`More in environments: ${others.map((e) => e.name).join(', ')}. Choose an environment at the top to use them.`}</div>}
            {temps.length > 0 && <><hr className="my-1 border-border" /><div className="px-3 pt-1.5 pb-0.5 text-2xs font-semibold uppercase tracking-wider text-text-muted">{TEMP_SCOPE}</div>{temps.map(option)}</>}
          </div>
        </>
      )}
    </>
  );
}
