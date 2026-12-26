import { useEscape } from '../../hooks/useEscape';
import { useEffect, useMemo, useState } from 'react';
import { create } from 'zustand';
import { File as FileIcon, Globe, Info, Layers } from 'lucide-react';
import { ModalOverlay } from '../common/ModalOverlay';
import { useEnvironmentStore } from '../../store/environmentStore';
import { useFileStore, addTemp, removeTemp } from '../../store/fileStore';
import { useToastStore } from '../../store/toastStore';
import { sha256Hex } from '../../utils/sha256';
import { base64Size, camelName, isTextType, limitLabel, nameError, refusal, saveFileVariable, scopeFiles, scopeName, scopeVariables, sizeLabel, stemMatch, whereDefault } from '../../utils/saveVariable';
import { fitsRequest, saveRequestAction, useInActiveRequest } from '../../utils/useInRequest';
import { usedBy, renameInOpenTabs } from '../../utils/usedBy';
import type { TextRange } from '../../utils/bodyInsert';

/**
 * One dialog for every place that takes a file (window drop, Insert file, Save as variable, Keep, Add for another
 * environment). It always offers both: "For now, in this window" (a temporary `{{temp.<name>}}`, never uploaded)
 * and "As a variable" (stored in Global or an environment). Files over the variable limit can only be temporary.
 */
export interface FileDialogOptions {
  how?: 'temp' | 'var';
  title?: string;
  intro?: string;
  scope?: string;
  name?: string;
  mode?: 'base64' | 'asis';
  /** Skip the "already saved as" step. */
  anotherName?: boolean;
  /** Where in the raw body the name goes (Insert file, Put a file here). */
  range?: TextRange;
  /** Called with the name that now holds the file (`temp.x` or a variable), instead of putting it in the open request. */
  onSaved?: (key: string, scopeId: string) => void;
  /** Called when the user picks the variable that already holds this file. */
  onUse?: (key: string) => void;
}
interface Open { file: Blob; fileName: string; opts: FileDialogOptions }
const useFileDialog = create<{ open: Open | null }>(() => ({ open: null }));
export const openFileDialog = (file: Blob, fileName: string, opts: FileDialogOptions = {}) => useFileDialog.setState({ open: { file, fileName, opts } });
const close = () => useFileDialog.setState({ open: null });

/** Turns `{{temp.x}}` into a stored variable: every open request that uses it switches to the new name. */
export function keepTemp(key: string, after?: () => void) {
  const t = useFileStore.getState().temp[key];
  if (!t) return;
  const done = (name: string, scopeId?: string) => { if (scopeId !== 'temp') { renameInOpenTabs(key, name); removeTemp(key); } after?.(); };
  openFileDialog(t.file, t.name, { how: 'var', anotherName: true, mode: t.mode, title: `Keep ${t.name} as a variable`, intro: `Requests that use {{${key}}} switch to the new name.`, onSaved: done, onUse: done });
}

const btn = 'px-4 py-2 text-sm rounded-lg text-text hover:bg-hover border border-border transition-colors max-md:min-h-11 disabled:opacity-50';
const primary = 'px-4 py-2 text-sm rounded-lg bg-primary-strong text-white hover:bg-primary-strong-hover font-medium transition-colors max-md:min-h-11 disabled:opacity-50';
const card = 'flex items-start gap-2 rounded border border-border p-2 text-sm has-[:checked]:border-primary has-[:checked]:bg-primary/5 has-[:disabled]:opacity-60';
const field = 'w-full rounded border border-border bg-background px-2 py-1.5 text-sm font-mono focus:border-focus focus-visible:outline-none';

export function FileDialogHost() {
  const open = useFileDialog((s) => s.open);
  return open ? <FileDialog key={`${open.fileName}:${open.file.size}:${open.opts.title ?? ''}:${open.opts.anotherName ? 1 : 0}`} {...open} /> : null;
}

function FileDialog({ file, fileName, opts }: Open) {
  const limits = useFileStore((s) => s.limits);
  const temps = useFileStore((s) => s.temp);
  const environments = useEnvironmentStore((s) => s.environments);
  const activeEnv = useEnvironmentStore((s) => s.activeEnvironmentId);
  const big = file.size > limits.maxVariableBytes;
  const def = useMemo(() => whereDefault(fileName), [fileName]);
  const all = useMemo(() => scopeFiles(), []);
  const suggest = (scopeId: string) => {
    const m = stemMatch(fileName, all.filter((x) => x.scopeId !== 'global' && x.scopeId !== scopeId));
    if (m) return m;
    const keys = new Set(scopeVariables(scopeId).map((v) => v.key));
    const base = camelName(fileName);
    let k = base;
    for (let n = 2; keys.has(k); n++) k = `${base}${n}`;
    return k;
  };
  const tempDefault = useMemo(() => { const base = camelName(fileName); let k = base; for (let n = 2; temps[`temp.${k}`] && temps[`temp.${k}`].file !== file; n++) k = `${base}${n}`; return k; }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const [how, setHow] = useState<'temp' | 'var'>(big ? 'temp' : opts.how ?? 'temp');
  const [scope, setScope] = useState(opts.scope ?? def.scopeId);
  const varDefault = opts.name ?? (opts.scope ? suggest(opts.scope) : def.name);
  const [name, setName] = useState(how === 'temp' && !opts.name ? tempDefault : varDefault);
  const [touched, setTouched] = useState(!!opts.name);
  const [editName, setEditName] = useState(false);
  const [mode, setMode] = useState<'base64' | 'asis'>(opts.mode ?? all.find((x) => x.key === def.name && x.scopeId !== 'global')?.file.mode ?? (isTextType(file.type) ? 'asis' : 'base64'));
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [sha, setSha] = useState<string>();
  const [another, setAnother] = useState(!!opts.anotherName);
  const [replace, setReplace] = useState(false);
  useEffect(() => { if (!big) void sha256Hex(file).then(setSha, () => {}); }, [file, big]);
  useEscape(close);
  const toast = useToastStore.getState().addToast;
  const dup = !another && sha ? all.find((x) => x.file.sha256 === sha) : undefined;
  const title = opts.title ?? `Use ${fileName}`;
  const fileLine = (
    <div data-testid="save-var-file" className="flex items-center gap-2 text-sm min-w-0 mb-3">
      <FileIcon size={16} aria-hidden="true" className="shrink-0 text-text-muted" />
      <span className="truncate" title={fileName}>{fileName}</span>
      <span className="shrink-0 text-text-muted">{sizeLabel(file.size)}</span>
    </div>
  );
  const shell = (testId: string, heading: string, children: React.ReactNode, buttons: React.ReactNode) => (
    <ModalOverlay onClick={close} role="presentation">
      <div role="dialog" aria-modal="true" aria-label={heading} data-testid={testId} className="bg-background border border-border rounded-lg shadow-xl w-full max-w-lg p-6 max-h-full overflow-y-auto" onClick={(e) => e.stopPropagation()}>
        <h2 className="text-base font-semibold text-text mb-4 break-words">{heading}</h2>
        {children}
        <div className="flex gap-3 justify-end mt-4 max-md:flex-col-reverse">{buttons}</div>
      </div>
    </ModalOverlay>
  );

  if (dup) {
    const fits = fitsRequest();
    const use = () => { close(); if (opts.onUse) opts.onUse(dup.key); else useInActiveRequest(dup.key, { name: dup.file.name, size: dup.file.size }, { say: true, range: opts.range }); };
    return shell('save-var-dialog', title, (
      <>
        {fileLine}
        <p data-testid="save-var-dup" className="flex gap-2 rounded border border-info bg-info-subtle text-info px-2 py-1.5 text-sm"><Info size={14} aria-hidden="true" className="mt-0.5 shrink-0" />{`This file is already saved as {{${dup.key}}} in ${dup.scope}`}</p>
      </>
    ), (
      <>
        <button type="button" data-testid="save-var-another" className={btn} onClick={() => setAnother(true)}>Use another name</button>
        <button type="button" data-testid="save-var-use-it" className={primary} onClick={use}>{opts.onUse ? 'Use it' : fits ? `Use it in "${fits}"` : `Copy {{${dup.key}}}`}</button>
      </>
    ));
  }

  const trimmed = name.trim();
  const commit = async () => {
    setBusy(true);
    try {
      await saveFileVariable({ scopeId: scope, key: trimmed, file, fileName, mode });
    } catch (e: any) {
      setBusy(false); setReplace(false); setError(refusal(e, file.size));
      return;
    }
    close();
    const changed = opts.onSaved ? (opts.onSaved(trimmed, scope), true) : useInActiveRequest(trimmed, { name: fileName, size: file.size }, { range: opts.range });
    const request = fitsRequest();
    if (changed && request) toast('success', `"${request}" now uses it. Send uses it now; save the request to keep it.`, saveRequestAction, `Saved {{${trimmed}}} in ${scopeName(scope)}`);
    else if (changed || !opts.onSaved) toast('success', 'Use it in a body (right-click, Insert file) or in a file field (Choose file).', undefined, `Saved {{${trimmed}}} in ${scopeName(scope)}`);
  };
  const go = () => {
    const bad = !trimmed ? 'Enter a name.' : !/^[A-Za-z0-9_.-]+$/.test(trimmed) ? 'Use letters, digits, and _ - . only.' : '';
    if (bad) { setError(bad); return; }
    if (how === 'temp') {
      const key = `temp.${trimmed}`;
      const other = temps[key];
      if (other && other.file !== file) { setError(`{{${key}}} is already ${other.name} in this window. Choose another name.`); return; }
      addTemp(file, fileName, { name: trimmed, mode });
      close();
      if (opts.onSaved) opts.onSaved(key, 'temp'); else useInActiveRequest(key, { name: fileName, size: file.size }, { range: opts.range });
      toast('info', 'Kept in this window only and never uploaded. To keep it, choose Save as variable on the file.', undefined, `Using {{${key}}} for now`);
      return;
    }
    const err = nameError(trimmed);
    if (err) { setError(err); return; }
    if (scopeVariables(scope).some((v) => v.key === trimmed)) { setReplace(true); return; }
    void commit();
  };

  if (replace) {
    const old = scopeVariables(scope).find((v) => v.key === trimmed);
    const n = usedBy(trimmed).length;
    return shell('replace-dialog', `Replace {{${trimmed}}} in ${scopeName(scope)}?`, (
      <p data-testid="replace-text" className="text-sm">
        {old?.type === 'file' && old.file
          ? `{{${trimmed}}} is now ${old.file.name} (${sizeLabel(old.file.size ?? 0)})${n ? `, used by ${n} request${n === 1 ? '' : 's'}` : ''}. It will be ${fileName} (${sizeLabel(file.size)}) instead.`
          : `{{${trimmed}}} in ${scopeName(scope)} is a text variable. It will become this file.`}
      </p>
    ), (
      <>
        <button type="button" data-testid="replace-back" className={btn} disabled={busy} onClick={() => setReplace(false)}>Back</button>
        <button type="button" data-testid="replace-confirm" className={primary} disabled={busy} onClick={() => void commit()}>{busy ? 'Saving…' : 'Replace'}</button>
      </>
    ));
  }

  const pick = (h: 'temp' | 'var') => { setHow(h); setError(''); if (!touched) setName(h === 'temp' ? tempDefault : opts.scope ? suggest(scope) : def.name); };
  const pickScope = (id: string) => { setScope(id); setError(''); if (!touched) setName(suggest(id)); };
  const others = all.filter((x) => x.scopeId !== 'global' && x.scopeId !== scope);
  const hit = others.filter((x) => x.key === trimmed);
  const chips = [...new Set(others.map((x) => x.key))];
  const showLine = how === 'temp' && !editName;
  const pill = 'inline-flex items-center gap-1.5 rounded-full border border-border px-3 py-1 text-sm has-[:checked]:border-primary has-[:checked]:bg-primary/5 has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-focus cursor-pointer';

  return shell('save-var-dialog', title, (
    <>
      {fileLine}
      {opts.intro && <p data-testid="save-var-intro" className="text-sm mb-3">{opts.intro}</p>}
      <div className="mb-3">
        <span id="svhow-label" className="block mb-1 text-sm text-text-muted">Keep it</span>
        <div role="radiogroup" aria-labelledby="svhow-label" data-testid="save-how" className="flex flex-col gap-2">
          <label className={card}>
            <input type="radio" name="svhow" data-testid="save-how-temp" className="mt-1" checked={how === 'temp'} onChange={() => pick('temp')} />
            <span>For now, in this window<small className="block text-xs text-text-muted">Not uploaded. Gone when you close or reload this window.</small></span>
          </label>
          <label className={card}>
            <input type="radio" name="svhow" data-testid="save-how-var" className="mt-1" checked={how === 'var'} disabled={big} onChange={() => pick('var')} />
            <span>As a variable<small className="block text-xs text-text-muted">{big ? `A variable can be up to ${limitLabel(limits.maxVariableBytes)}. This file is ${sizeLabel(file.size)}.` : 'Stored in the workspace. Every request and teammate can use it.'}</small></span>
          </label>
        </div>
      </div>
      {how === 'var' && (
        <div className="mb-3">
          <span id="svscope-label" className="block mb-1 text-sm text-text-muted">Where</span>
          <div role="radiogroup" aria-labelledby="svscope-label" data-testid="save-var-scope" className="flex flex-wrap gap-2">
            {[['global', 'Global (every environment)'], ...environments.map((e) => [e._id, e.name])].map(([id, label]) => (
              <label key={id} className={pill}>
                <input type="radio" name="svscope" data-testid={`save-var-scope-${id}`} className="sr-only" checked={scope === id} onChange={() => pickScope(id)} />
                {id === 'global' ? <Globe size={14} aria-hidden="true" /> : <Layers size={14} aria-hidden="true" />}
                {label}{id === activeEnv && <small className="text-text-muted">(active)</small>}
              </label>
            ))}
          </div>
          <span className="block mt-1 text-xs text-text-muted">An environment overrides Global when it has the same name.</span>
        </div>
      )}
      {showLine ? (
        <div data-testid="save-var-temp-name" className="mb-1 text-sm">
          <span className="block mb-1 text-text-muted">Name</span>
          <div className="flex flex-wrap items-center gap-2">
            <span className="rounded border border-dashed border-primary px-1.5 py-0.5 font-mono text-xs text-primary-strong dark:text-primary">{`{{temp.${trimmed || 'name'}}}`}</span>
            <button type="button" data-testid="save-var-change-name" className="text-primary-strong dark:text-primary underline text-sm" onClick={() => setEditName(true)}>Change</button>
          </div>
          <span className="block mt-1 text-xs text-text-muted">"temp." means the file is kept only in this window. Use this name in a body or a file field.</span>
        </div>
      ) : (
        <label className="block mb-1 text-sm">
          <span className="block mb-1 text-text-muted">Name</span>
          <span className="flex items-center gap-1">
            {how === 'temp' && <span data-testid="save-var-prefix" className="font-mono text-sm text-text-muted">temp.</span>}
            <input autoFocus data-testid="save-var-name" dir="auto" value={name} className={field}
              onChange={(e) => { setName(e.target.value); setTouched(true); setError(''); }}
              onKeyDown={(e) => { if (e.key === 'Enter') go(); }} />
          </span>
          <span data-testid="save-var-name-help" className="block mt-1 text-xs text-text-muted">
            {how === 'temp' ? `You use it as {{temp.${trimmed || 'name'}}}. Requests you save keep the name, not the file.` : `You use it as {{${trimmed || 'name'}}}.`}
          </span>
        </label>
      )}
      {how === 'var' && (hit.length ? (
        <p data-testid="save-var-same-name" className="text-xs text-info">{`Same name as {{${trimmed}}} in ${hit.map((x) => x.scope).join(', ')}, so it switches with the environment.`}</p>
      ) : chips.length ? (
        <div data-testid="save-var-name-chips" className="flex flex-wrap items-center gap-1.5 text-xs text-text-muted">
          Names used in other environments:
          {chips.map((k) => <button key={k} type="button" data-testid={`save-var-use-name-${k}`} className="rounded border border-border px-1.5 py-0.5 font-mono hover:bg-hover" onClick={() => { setName(k); setTouched(true); setError(''); }}>{`{{${k}}}`}</button>)}
        </div>
      ) : null)}
      <div data-testid="save-var-error" role="alert" className="min-h-5 text-xs text-danger">{error}</div>
      {!big && (
        <div className="mt-1">
          <span id="svm-label" className="block mb-1 text-sm text-text-muted">{`In a text body, {{${how === 'temp' ? 'temp.' : ''}${trimmed || 'name'}}} gives`}</span>
          <div role="radiogroup" aria-labelledby="svm-label" className="flex flex-col gap-2">
            <label className={card}>
              <input type="radio" name="svm" data-testid="save-var-mode-base64" className="mt-1" checked={mode === 'base64'} onChange={() => setMode('base64')} />
              <span>base64 text<small className="block text-xs text-text-muted">{`For a file inside a JSON, XML or SOAP field. ${sizeLabel(file.size)} becomes ${sizeLabel(base64Size(file.size))}.`}</small></span>
            </label>
            <label className={card}>
              <input type="radio" name="svm" data-testid="save-var-mode-asis" className="mt-1" checked={mode === 'asis'} onChange={() => setMode('asis')} />
              <span>The content as is<small className="block text-xs text-text-muted">For XML, JSON or text you want pasted in unchanged.</small></span>
            </label>
          </div>
          <span className="block mt-1 text-xs text-text-muted">Form-data and binary bodies always send the file as is.</span>
        </div>
      )}
    </>
  ), (
    <>
      <button type="button" data-testid="save-var-cancel" className={btn} onClick={close}>Cancel</button>
      <button type="button" data-testid="save-var-save" className={primary} disabled={busy} onClick={go}>{busy ? 'Saving…' : how === 'temp' ? 'Use for now' : 'Save variable'}</button>
    </>
  ));
}
