/**
 * Environment / Globals export with files, and the import of such a file (architecture 11): the quota is checked
 * first, the files are uploaded one by one, and only then the environment is created (Globals: merged).
 */
import { useEscape } from '../../hooks/useEscape';
import { create } from 'zustand';
import api from '../../api/axios';
import { ModalOverlay } from '../common/ModalOverlay';
import { useAuthStore } from '../../store/authStore';
import { useEnvironmentStore, type EnvironmentVariable } from '../../store/environmentStore';
import { useRequestStore } from '../../store/requestStore';
import { useToastStore } from '../../store/toastStore';
import { useFileStore, fileBytes, uploadVariableFile } from '../../store/fileStore';
import { sha256Hex } from '../../utils/sha256';
import { limitLabel, scopeFiles, sizeLabel } from '../../utils/saveVariable';
import { exportEnvironment } from '../../utils/exportFiles';
import { pickEnvSettings, type EnvSettings } from '../../utils/envSettings';
import { fileFromBase64 } from './FileVariableRow';

/** The most file bytes one environment export carries (bigger scopes use the workspace export). */
export const EXPORT_FILES_MAX = 50 * 1024 * 1024;

type View =
  | { kind: 'export'; name: string; isGlobal: boolean; variables: EnvironmentVariable[]; include: boolean; busy?: boolean; fileName?: string; settings?: EnvSettings }
  | { kind: 'quota'; doc: any; need: number }
  | { kind: 'progress'; name: string; i: number; n: number; bytes: number; total: number }
  | { kind: 'done'; label: string; scopeId: string; name: string; variables: number; files: number; size: number; notes: string[]; isGlobal: boolean };
const useTransfer = create<{ view: View | null; notImported: Set<string> }>(() => ({ view: null, notImported: new Set() }));
const show = (view: View | null) => useTransfer.setState({ view });
/** A file row that came in without its file (`scopeId:key`): the editor says so until a file is chosen. */
export const useNotImported = () => useTransfer((s) => s.notImported);

const fileRows = (variables: EnvironmentVariable[]) => variables.filter((v) => v.type === 'file' && v.key && v.file?.sha256);

/** The Export button of the editor: at once when there are no files, else the dialog (Include files / too many). */
export function startEnvironmentExport(name: string, isGlobal: boolean, variables: EnvironmentVariable[], fileName?: string, settings?: EnvSettings) {
  if (!fileRows(variables).length) return void exportEnvironment(name, variables, isGlobal, false, undefined, fileName, settings);
  show({ kind: 'export', name, isGlobal, variables, include: true, fileName, settings });
}

async function toBase64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let out = '';
  // 3-byte multiples, so the pieces join into one valid base64 text.
  for (let i = 0; i < bytes.length; i += 0x2000 * 3) out += btoa(String.fromCharCode(...bytes.subarray(i, i + 0x2000 * 3)));
  return out;
}

async function download(view: Extract<View, { kind: 'export' }>, withFiles: boolean) {
  const toast = useToastStore.getState().addToast;
  if (!withFiles) {
    exportEnvironment(view.name, view.variables, view.isGlobal, true, undefined, view.fileName, view.settings);
    toast('success', 'File variables were exported by name only.', undefined, 'Exported');
    return show(null);
  }
  show({ ...view, busy: true });
  const files: Record<string, { contentType: string; data: string }> = {};
  for (const v of fileRows(view.variables)) {
    const sha = v.file!.sha256!;
    if (files[sha]) continue;
    const blob = await fileBytes(v.file!).catch(() => null);
    if (!blob) { toast('error', `The file of {{${v.key}}} is no longer stored. Choose it again.`, undefined, 'Not exported'); return show({ ...view, busy: false }); }
    files[sha] = { contentType: v.file!.contentType, data: await toBase64(blob) };
  }
  exportEnvironment(view.name, view.variables, view.isGlobal, true, files, view.fileName, view.settings);
  toast('success', 'The environment was downloaded as JSON.', undefined, 'Exported');
  show(null);
}

/** Whether an environment file names file variables (the import then goes through the dialogs here). */
export const hasFileRows = (doc: any) => (Array.isArray(doc?.values) ? doc.values : Array.isArray(doc?.variables) ? doc.variables : []).some((v: any) => v?.type === 'file' && v.file);

let cancelled = false;

/** Imports an environment (or Globals) export. `noFiles`: the file variables come in without their files. */
export async function startEnvironmentImport(doc: any, noFiles = false): Promise<void> {
  const ws = useAuthStore.getState().activeWorkspace?._id;
  if (!ws) return;
  const toast = useToastStore.getState().addToast;
  // A Postman globals export merges into Globals too, like this app's own.
  const postmanGlobals = doc._postman_variable_scope === 'globals' && !doc._reqSpace_variable_scope;
  const isGlobal = doc._reqSpace_variable_scope === 'globals' || postmanGlobals;
  const source: any[] = Array.isArray(doc.values) ? doc.values : Array.isArray(doc.variables) ? doc.variables : [];
  const embedded: Record<string, { contentType?: string; data?: string }> = (!noFiles && doc._reqSpace_files) || {};
  await useFileStore.getState().loadLimits().catch(() => {});
  const { limits } = useFileStore.getState();
  const notes: string[] = [];
  const lost = new Set<string>();
  const known = new Set(scopeFiles().map((x) => x.file.sha256));
  // What can come in with its file: the bytes are in the export, readable, the right ones, and within the limit.
  const uploads: { sha: string; blob: Blob }[] = [];
  const rows: EnvironmentVariable[] = [];
  for (const v of source) {
    if (!v?.key) continue;
    if (v.type !== 'file' || !v.file) {
      rows.push({ key: String(v.key), initialValue: String(v.initialValue ?? v.value ?? ''), currentValue: String(v.currentValue || v.value || v.initialValue || ''), isSecret: v.isSecret === true || v.type === 'secret', enabled: v.enabled !== false } as EnvironmentVariable);
      continue;
    }
    const meta = { name: String(v.file.name ?? 'file'), size: Number(v.file.size) || 0, contentType: String(v.file.contentType || 'application/octet-stream'), mode: v.file.mode === 'asis' ? 'asis' as const : 'base64' as const };
    const sha: string | undefined = /^[0-9a-f]{64}$/.test(v.file.sha256 ?? '') ? v.file.sha256 : undefined;
    const entry = sha ? embedded[sha] : undefined;
    let keep = false;
    if (sha && entry) {
      const file = typeof entry.data === 'string' ? fileFromBase64(entry.data, meta.name) : null;
      if (file && file.size > limits.maxVariableBytes) notes.push(`{{${v.key}}}: the file is ${sizeLabel(file.size)}. A file variable can be up to ${limitLabel(limits.maxVariableBytes)}. Imported without its file.`);
      else if (!file || (await sha256Hex(file).catch(() => '')) !== sha) notes.push(`{{${v.key}}}: the file in the export cannot be read. Imported without its file.`);
      else { keep = true; if (!uploads.some((u) => u.sha === sha)) uploads.push({ sha, blob: new Blob([file], { type: entry.contentType || meta.contentType }) }); }
    }
    if (!keep) lost.add(String(v.key));
    rows.push({ key: String(v.key), type: 'file', enabled: v.enabled !== false, file: keep ? { ...meta, sha256: sha } : meta } as EnvironmentVariable);
  }

  // The quota first: nothing is created when the files do not fit.
  const need = uploads.filter((u) => !known.has(u.sha)).reduce((a, u) => a + u.blob.size, 0);
  if (limits.usedBytes + need > limits.quotaBytes) { useFileStore.setState({ quotaRefused: true }); return show({ kind: 'quota', doc, need }); }

  const name = isGlobal ? 'Global' : String(doc.name || 'Imported environment');
  const total = uploads.reduce((a, u) => a + u.blob.size, 0);
  cancelled = false;
  let bytes = 0;
  try {
    for (let i = 0; i < uploads.length; i++) {
      show({ kind: 'progress', name, i, n: uploads.length, bytes, total });
      const u = uploads[i];
      await uploadVariableFile(u.blob, (sha) => known.has(sha), (p) => { if (!cancelled) show({ kind: 'progress', name, i, n: uploads.length, bytes: bytes + Math.round(u.blob.size * p / 100), total }); });
      if (cancelled) return;
      bytes += u.blob.size;
    }
    if (cancelled) return;
    if (uploads.length) show({ kind: 'progress', name, i: uploads.length, n: uploads.length, bytes, total });

    const store = useEnvironmentStore.getState();
    let scopeId = 'global', made = name;
    if (isGlobal) {
      // Merged into Globals: a variable of the same name is replaced, the rest are added.
      const mine = store.globalEnvironment?.variables || [];
      const incoming = new Map(rows.map((r) => [r.key, r]));
      const variables = [...mine.map((m) => incoming.get(m.key) ?? m), ...rows.filter((r) => !mine.some((m) => m.key === r.key))];
      const res = await api.put(`/workspaces/${ws}/global-environment`, { variables });
      store.setGlobalEnvironment({ ...res.data, isGlobal: true });
    } else {
      const res = await api.post(`/workspaces/${ws}/environments`, { name: made, variables: rows, ...fileSettings(doc) });
      // The socket may have added it already.
      useEnvironmentStore.getState().setEnvironments([...useEnvironmentStore.getState().environments.filter((e) => e._id !== res.data._id), res.data]);
      scopeId = res.data._id;
      made = res.data.name; // the server gives a taken name a suffix: "Mock local (2)"
    }
    useTransfer.setState((s) => ({ notImported: new Set([...s.notImported, ...[...lost].map((k) => `${scopeId}:${k}`)]) }));
    const kept = rows.filter((r) => r.type === 'file' && r.file?.sha256);
    show({ kind: 'done', label: postmanGlobals ? 'Postman globals' : isGlobal ? 'Global' : `“${made}”`, scopeId, name: isGlobal ? 'Global' : made, variables: rows.length, files: kept.length, size: kept.reduce((a, r) => a + (r.file!.size ?? 0), 0), notes, isGlobal });
  } catch (e: any) {
    if (cancelled) return;
    if (e?.response?.data?.code === 'FILES_QUOTA') { useFileStore.setState({ quotaRefused: true }); return show({ kind: 'quota', doc, need }); }
    show(null);
    toast('error', `${e?.response?.data?.message || 'The import failed.'} Nothing was created.`, undefined, 'Not imported');
  }
}

/** The color and "ask before sending" of an environment file; missing or unknown values mean No color / Never. */
export const fileSettings = (doc: any) => pickEnvSettings({ color: doc?._reqSpace_color, askBeforeSend: doc?._reqSpace_askBeforeSend });

/** The Import button of the Environments list: one environment file. */
export async function importEnvironmentFile(file: File) {
  let doc: any;
  try { doc = JSON.parse(await file.text()); } catch { doc = null; }
  const ok = doc && (doc._postman_variable_scope === 'environment' || doc._reqSpace_variable_scope || Array.isArray(doc.values) || Array.isArray(doc.variables)) && !doc.info && !doc.item;
  if (!ok) { useToastStore.getState().addToast('error', 'This is not an environment file.', undefined, 'Not imported'); return; }
  await startEnvironmentImport(doc);
}

const btn = 'px-4 py-2 text-sm rounded-lg text-text hover:bg-hover border border-border transition-colors max-md:min-h-11 disabled:opacity-50';
const primary = 'px-4 py-2 text-sm rounded-lg bg-primary-strong text-white hover:bg-primary-strong-hover font-medium transition-colors max-md:min-h-11 disabled:opacity-50';

export function EnvTransferHost() {
  const view = useTransfer((s) => s.view);
  const limits = useFileStore((s) => s.limits);
  useEscape(() => show(null), !!view && view.kind !== 'progress');
  if (!view) return null;
  const shell = (testId: string, title: string, children: React.ReactNode, buttons: React.ReactNode) => (
    <ModalOverlay role="presentation">
      <div role="dialog" aria-modal="true" aria-label={title} data-testid={testId} className="bg-background border border-border rounded-lg shadow-xl w-full max-w-md p-6 max-h-full overflow-y-auto">
        <h2 className="text-base font-semibold text-text mb-4 break-words">{title}</h2>
        {children}
        <div className="flex gap-3 justify-end mt-4 max-md:flex-col-reverse">{buttons}</div>
      </div>
    </ModalOverlay>
  );

  if (view.kind === 'export') {
    const rows = fileRows(view.variables);
    const unique = [...new Map(rows.map((r) => [r.file!.sha256, r.file!.size ?? 0])).values()];
    const size = unique.reduce((a, n) => a + n, 0);
    if (size > EXPORT_FILES_MAX) {
      return shell('export-dialog', `Export “${view.name}”`,
        <p data-testid="export-too-big" className="text-sm">{`Too many files to export this environment (${sizeLabel(size)}). Use the workspace export.`}</p>,
        <>
          <button type="button" data-testid="export-close" className={btn} onClick={() => show(null)}>Close</button>
          <button type="button" data-testid="export-without-files" className={primary} onClick={() => void download(view, false)}>Export without files</button>
        </>);
    }
    return shell('export-dialog', `Export “${view.name}”`,
      <label className="flex items-start gap-2 text-sm">
        <input type="checkbox" data-testid="export-include-files" className="mt-1" checked={view.include} onChange={(e) => show({ ...view, include: e.target.checked })} />
        <span>{`Include files (${rows.length} file${rows.length === 1 ? '' : 's'}, ${sizeLabel(size)})`}<small className="block text-xs text-text-muted">Files are written into the JSON as base64. Without them, file variables are exported by name only.</small></span>
      </label>,
      <>
        <button type="button" className={btn} disabled={view.busy} onClick={() => show(null)}>Cancel</button>
        <button type="button" data-testid="export-go" className={primary} disabled={view.busy} onClick={() => void download(view, view.include)}>Export</button>
      </>);
  }
  if (view.kind === 'quota') {
    return shell('import-dialog', 'Not imported',
      <>
        <p data-testid="import-quota" className="text-sm">{`The files need ${sizeLabel(view.need)}, but the workspace has ${sizeLabel(Math.max(0, limits.quotaBytes - limits.usedBytes))} free (${sizeLabel(limits.usedBytes)} of ${limitLabel(limits.quotaBytes)} used). Nothing was created.`}</p>
        <p className="mt-2 text-xs text-text-muted">Delete files you no longer use, or ask an admin to raise the limit. Or import without the files: the file variables come in without their files.</p>
      </>,
      <>
        <button type="button" data-testid="import-quota-close" className={btn} onClick={() => show(null)}>Close</button>
        <button type="button" data-testid="import-without-files" className={primary} onClick={() => void startEnvironmentImport(view.doc, true)}>Import without files</button>
      </>);
  }
  if (view.kind === 'progress') {
    const percent = view.total ? Math.round((view.bytes / view.total) * 100) : 100;
    return shell('import-dialog', `Import “${view.name}”`,
      <>
        <div role="status" data-testid="import-progress" className="text-sm">{`Uploading files: ${view.i} of ${view.n} (${sizeLabel(view.bytes)} of ${sizeLabel(view.total)})`}</div>
        <div role="progressbar" aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100} className="my-2 h-1.5 rounded bg-border overflow-hidden"><div className="h-full bg-primary" style={{ width: `${percent}%` }} /></div>
        <div className="text-xs text-text-muted">Nothing is created until all files are in.</div>
      </>,
      <button type="button" data-testid="import-cancel" className={btn} onClick={() => { cancelled = true; show(null); useToastStore.getState().addToast('info', 'Nothing was created.', undefined, 'Import stopped'); }}>Cancel</button>);
  }
  const open = () => { show(null); useRequestStore.getState().openEnvironmentTab(view.scopeId, view.isGlobal ? 'Global' : view.name); };
  return shell('import-dialog', `Imported ${view.label}`,
    <>
      <p role="status" data-testid="import-summary" className="text-sm">{`${view.variables} variable${view.variables === 1 ? '' : 's'}, ${view.files} file${view.files === 1 ? '' : 's'} (${sizeLabel(view.size)}).${view.isGlobal ? ' Variables with the same name were replaced.' : ''}`}</p>
      {view.notes.length > 0 && (
        <div data-testid="import-notes" className="mt-2 flex flex-col gap-1 rounded border border-warning bg-warning-subtle text-warning px-2 py-1.5 text-xs">
          {view.notes.map((t) => <span key={t}>{t}</span>)}
        </div>
      )}
    </>,
    <>
      <button type="button" data-testid="import-close" className={btn} onClick={() => show(null)}>Close</button>
      <button type="button" data-testid="import-open" className={primary} onClick={open}>{`Open ${view.label}`}</button>
    </>);
}
