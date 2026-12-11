import { useEffect, useState } from 'react';
import { create } from 'zustand';
import { AlertTriangle, Info } from 'lucide-react';
import { ModalOverlay } from '../common/ModalOverlay';
import { useEnvironmentStore } from '../../store/environmentStore';
import { useFileStore, removeTemp, type TempFile } from '../../store/fileStore';
import { sha256Hex } from '../../utils/sha256';
import { limitLabel, nameError, refusal, saveFileVariable, scopeFiles, scopeName, scopeVariables, sizeLabel, whereDefault, type ScopeFile } from '../../utils/saveVariable';
import { renameInOpenTabs } from '../../utils/usedBy';

/**
 * Saving a request that uses temporary files of this window (one or more): one dialog lists them all. Each can be
 * kept as a variable (name + where) or left as a name only. The request is saved after the choice.
 */
interface Open { request: string; keys: string[] }
const useSaveTemps = create<{ open: Open | null }>(() => ({ open: null }));
export const openSaveTemps = (request: string, keys: string[]) => useSaveTemps.setState({ open: { request, keys } });

/** Saves the open request without asking about its temporary files again; `note` is what the "Saved" toast says. */
const saveRequest = (note: string) => setTimeout(() => window.dispatchEvent(new CustomEvent('reqspace:save-request', { detail: { tempsAnswered: true, note } })), 50);

interface Row {
  key: string; t: TempFile; big: boolean; keep: boolean; name: string; scope: string;
  /** The name Global already had, when the default name was bumped (`invoice` -> `invoice2`). */
  bumped: string;
  sha?: string; replace: boolean; error: string; taken?: string; stored?: string;
}
const names = (keys: string[]) => keys.map((k) => `{{${k}}}`).join(', ');

export function SaveTempsHost() {
  const open = useSaveTemps((s) => s.open);
  return open ? <SaveTempsDialog key={open.keys.join('|')} {...open} /> : null;
}

function SaveTempsDialog({ request, keys }: Open) {
  const limits = useFileStore((s) => s.limits);
  const environments = useEnvironmentStore((s) => s.environments);
  const activeEnv = useEnvironmentStore((s) => s.activeEnvironmentId);
  const [rows, setRows] = useState<Row[]>(() => {
    const temp = useFileStore.getState().temp;
    return keys.filter((k) => temp[k]).map((key) => {
      const t = temp[key];
      const big = t.size > limits.maxVariableBytes;
      const base = key.slice(5);
      const wd = whereDefault(t.name);
      const taken = new Set(scopeVariables('global').map((v) => v.key));
      let name = base;
      for (let n = 2; taken.has(name); n++) name = `${base}${n}`;
      return wd.scopeId !== 'global'
        ? { key, t, big, keep: !big, name: wd.name, scope: wd.scopeId, bumped: '', replace: false, error: '' }
        : { key, t, big, keep: !big, name, scope: 'global', bumped: name !== base ? base : '', replace: false, error: '' };
    });
  });
  const [busy, setBusy] = useState(false);
  const close = () => useSaveTemps.setState({ open: null });
  const set = (i: number, change: Partial<Row>) => setRows((all) => all.map((r, k) => (k === i ? { ...r, ...change } : r)));

  useEffect(() => { void useFileStore.getState().loadLimits().catch(() => {}); }, []);
  // The bytes of each file say whether a variable already holds it (then nothing new is stored).
  useEffect(() => {
    let live = true;
    rows.forEach((r, i) => { if (!r.big) void sha256Hex(r.t.file).then((sha) => { if (live) set(i, { sha }); }, () => {}); });
    return () => { live = false; };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !busy) { e.preventDefault(); close(); } };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [busy]);

  const saved = scopeFiles();
  const dupOf = (r: Row): ScopeFile | undefined => (r.sha && !r.stored ? saved.find((x) => x.file.sha256 === r.sha) : undefined);
  const kept = rows.filter((r) => r.keep && !r.big);
  const left = rows.filter((r) => !r.keep || r.big);
  // Counted once per file, and only for bytes the workspace does not hold yet.
  const seen = new Set<string>();
  const need = kept.filter((r) => !r.stored && !dupOf(r) && !seen.has(r.sha ?? r.key) && seen.add(r.sha ?? r.key)).reduce((a, r) => a + r.t.size, 0);
  const free = Math.max(0, limits.quotaBytes - limits.usedBytes);
  const over = need > free;
  const one = rows.length === 1;

  const without = () => { const k = rows.filter((r) => !r.stored).map((r) => r.key); close(); saveRequest(`${request}. ${names(k)} ${k.length === 1 ? 'is saved as a name' : 'are saved as names'} only.`); };

  const keepAndSave = async () => {
    // Every name is checked before anything is stored.
    const todo = kept.filter((r) => !r.stored && !dupOf(r));
    let bad = false;
    const checked = rows.map((r) => {
      if (!todo.includes(r)) return { ...r, error: '', taken: undefined };
      const name = r.name.trim();
      const old = scopeVariables(r.scope).find((v) => v.key === name);
      const twice = todo.some((y) => y !== r && y.name.trim() === name && y.scope === r.scope);
      const error = nameError(name) || (twice ? `Two files here are named {{${name}}} in ${scopeName(r.scope)}. Choose another name for one of them.` : '');
      const taken = !error && old && !r.replace
        ? `{{${name}}} is already in ${scopeName(r.scope)} ${old.type === 'file' && old.file ? `(${old.file.name}, ${sizeLabel(old.file.size ?? 0)})` : '(a text variable)'}.` : undefined;
      if (error || taken) bad = true;
      return { ...r, name, error, taken };
    });
    setRows(checked);
    if (bad) return;
    setBusy(true);
    const done: string[] = [];
    let now = checked;
    const put = (i: number, change: Partial<Row>) => { now = now.map((r, k) => (k === i ? { ...r, ...change } : r)); setRows(now); };
    for (let i = 0; i < checked.length; i++) {
      const r = checked[i];
      if (!r.keep || r.big) continue;
      if (r.stored) { done.push(r.stored); continue; }
      const dup = dupOf(r);
      try {
        if (!dup) await saveFileVariable({ scopeId: r.scope, key: r.name, file: r.t.file, fileName: r.t.name, mode: r.t.mode });
      } catch (e) {
        // The ones already stored stay stored; the request is not saved yet.
        put(i, { error: refusal(e, r.t.size) });
        setBusy(false);
        return;
      }
      const name = dup ? dup.key : r.name;
      renameInOpenTabs(r.key, name);
      removeTemp(r.key);
      put(i, { stored: name });
      done.push(name);
    }
    close();
    saveRequest(`${request}. Kept as variables: ${names(done)}.${left.length ? ` ${names(left.map((r) => r.key))} ${left.length === 1 ? 'is saved as a name' : 'are saved as names'} only.` : ''}`);
  };

  const btn = 'px-4 py-2 text-sm rounded-lg text-text hover:bg-hover border border-border transition-colors max-md:min-h-11 disabled:opacity-50';
  const primary = 'px-4 py-2 text-sm rounded-lg bg-primary-strong text-white hover:bg-primary-strong-hover font-medium transition-colors max-md:min-h-11 disabled:opacity-50';
  const field = 'w-full min-w-0 rounded border border-border bg-background px-2 py-1.5 text-sm focus:border-primary focus-visible:outline-none max-md:min-h-11';
  const note = 'flex gap-1.5 text-xs';
  const link = 'underline font-medium text-primary-strong dark:text-primary rounded';
  const title = `Save "${request}"?`;

  const row = (r: Row, i: number) => {
    const dup = dupOf(r);
    const head = (
      <label className="flex flex-wrap items-center gap-2 text-sm min-w-0">
        <input type="checkbox" data-testid={`save-temps-keep-${i}`} aria-label={`Keep {{${r.key}}} as a variable`} checked={(r.keep && !r.big) || !!r.stored} disabled={r.big || busy || !!r.stored}
          onChange={(e) => set(i, { keep: e.target.checked, error: '', taken: undefined })} />
        <span className="rounded border border-dashed border-primary px-1.5 py-0.5 font-mono text-xs text-primary-strong dark:text-primary">{`{{${r.key}}}`}</span>
        <span className="min-w-0 truncate text-xs text-text-muted">{`${r.t.name} · ${sizeLabel(r.t.size)}`}</span>
      </label>
    );
    const box = (off: boolean, children: React.ReactNode) => (
      <div key={r.key} data-testid={`save-temps-row-${i}`} className={`flex flex-col gap-2 rounded border border-border p-2 ${off ? 'bg-surface' : ''}`}>{head}{children}</div>
    );
    if (r.stored) return box(false, <div data-testid={`save-temps-stored-${i}`} className={`${note} text-success`}>{`Stored as {{${r.stored}}}.`}</div>);
    if (r.big) return box(true, <div data-testid={`save-temps-big-${i}`} className={`${note} text-text-muted`}>{`Over ${limitLabel(limits.maxVariableBytes)}, so it cannot be a variable. Choose the file again each time you open the request.`}</div>);
    if (!r.keep) return box(true, <div data-testid={`save-temps-left-${i}`} className={`${note} text-text-muted`}>{`Not kept: the request keeps the name {{${r.key}}} only.`}</div>);
    if (dup) return box(false, <div data-testid={`save-temps-dup-${i}`} className={`${note} text-info`}><Info size={14} aria-hidden="true" className="mt-0.5 shrink-0" />{`Same file as {{${dup.key}}} in ${dup.scope}. The request will use {{${dup.key}}}; nothing new is stored.`}</div>);
    const name = r.name.trim();
    return box(false, (
      <>
        <div className="flex gap-2 max-md:flex-col">
          <label className="flex-1 min-w-0 text-xs text-text-muted">Name
            <span className="mt-1 flex items-center gap-1 font-mono text-sm text-text-muted">
              {'{{'}
              <input data-testid={`save-temps-name-${i}`} dir="auto" value={r.name} disabled={busy} className={`${field} font-mono text-text`}
                onChange={(e) => set(i, { name: e.target.value, error: '', taken: undefined, replace: false })} />
              {'}}'}
            </span>
          </label>
          <label className="flex-1 min-w-0 text-xs text-text-muted">Where
            <select data-testid={`save-temps-scope-${i}`} value={r.scope} disabled={busy} className={`${field} mt-1 text-text`}
              onChange={(e) => set(i, { scope: e.target.value, error: '', taken: undefined, replace: false })}>
              <option value="global">Global (every environment)</option>
              {environments.map((e) => <option key={e._id} value={e._id}>{e.name + (e._id === activeEnv ? ' (in use)' : '')}</option>)}
            </select>
          </label>
        </div>
        {r.bumped && r.scope === 'global' && name !== r.bumped && !r.error && !r.taken && (
          <div data-testid={`save-temps-bumped-${i}`} className={`${note} text-text-muted`}><Info size={14} aria-hidden="true" className="mt-0.5 shrink-0" />{`Global already has {{${r.bumped}}}, so this one is named {{${name}}}. Type another name if you like.`}</div>
        )}
        {r.replace && (
          <div data-testid={`save-temps-replaces-${i}`} className={`${note} flex-wrap text-warning`}><AlertTriangle size={14} aria-hidden="true" className="mt-0.5 shrink-0" />{`Replaces {{${name}}} in ${scopeName(r.scope)}.`}
            <button type="button" data-testid={`save-temps-undo-replace-${i}`} className={link} disabled={busy} onClick={() => set(i, { replace: false })}>Choose another name</button>
          </div>
        )}
        <div data-testid={`save-temps-error-${i}`} role="alert" className="min-h-4 text-xs text-danger">
          {r.error}
          {r.taken && <>{r.taken} Choose another name, or <button type="button" data-testid={`save-temps-replace-${i}`} className={link} onClick={() => set(i, { replace: true, taken: undefined })}>replace it</button>.</>}
        </div>
      </>
    ));
  };

  return (
    <ModalOverlay onClick={() => { if (!busy) close(); }} role="presentation">
      <div role="dialog" aria-modal="true" aria-label={title} data-testid="save-temps-dialog" className="bg-background border border-border rounded-lg shadow-xl w-full max-w-2xl p-6 max-h-full overflow-y-auto flex flex-col gap-3" onClick={(e) => e.stopPropagation()}>
        <h2 className="text-base font-semibold text-text break-words">{title}</h2>
        <p data-testid="save-temps-text" className="text-sm">
          {one
            ? 'It uses 1 temporary file of this window. The request keeps its name only: after you close or reload this window the file is gone, and sending shows it as not set.'
            : `It uses ${rows.length} temporary files of this window. The request keeps their names only: after you close or reload this window the files are gone, and sending shows them as not set.`}
        </p>
        <p data-testid="save-temps-intro" className="text-sm text-text-muted">
          {one
            ? `Keep it as a variable if you need it. It is stored in the workspace (up to ${limitLabel(limits.maxVariableBytes)}), and every request that uses it switches to the new name.`
            : `Keep the ones you need as variables. They are stored in the workspace (up to ${limitLabel(limits.maxVariableBytes)} each), and every request that uses them switches to the new name.`}
        </p>
        {over && (
          <p data-testid="save-temps-quota" role="alert" className="flex gap-2 rounded border border-danger bg-danger-subtle text-danger px-2 py-1.5 text-sm">
            <AlertTriangle size={14} aria-hidden="true" className="mt-0.5 shrink-0" />
            {`${one ? 'This file needs' : 'These files need'} ${sizeLabel(need)}, but the workspace has ${sizeLabel(free)} free (${sizeLabel(limits.usedBytes)} of ${limitLabel(limits.quotaBytes)} used). Keep fewer files, or delete files you no longer use.`}
          </p>
        )}
        <div data-testid="save-temps-list" className="flex flex-col gap-2">{rows.map(row)}</div>
        {left.length > 0 && kept.length > 0 && (
          <div data-testid="save-temps-left-note" className="text-xs text-text-muted">The ones you do not keep stay {'{{temp.…}}'}: after a reload the request shows them as not set.</div>
        )}
        <div className="flex flex-wrap gap-3 justify-end mt-1 max-md:flex-col-reverse">
          <button type="button" data-testid="save-temps-cancel" className={btn} disabled={busy} onClick={close}>Cancel</button>
          <button type="button" data-testid="save-temps-without" className={btn} disabled={busy} onClick={without}>{one ? 'Save the request without the file' : 'Save the request without the files'}</button>
          <button type="button" data-testid="save-temps-keep" className={primary} disabled={busy || !kept.length || over} onClick={() => void keepAndSave()}>
            {kept.length ? `Keep ${kept.length} as variable${kept.length === 1 ? '' : 's'} and save` : 'Keep and save'}
          </button>
        </div>
      </div>
    </ModalOverlay>
  );
}
