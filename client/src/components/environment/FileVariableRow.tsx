import { useEffect, useRef, useState, type DragEvent } from 'react';
import { AlertTriangle, Download, File as FileIcon, Info, MoreVertical, RefreshCw, Trash2 } from 'lucide-react';
import type { EnvironmentVariable } from '../../store/environmentStore';
import { formatFileSize } from '../request/FileField';
import { ModalOverlay } from '../common/ModalOverlay';
import { base64Size, camelName, limitLabel, nameError, stemMatch, type ScopeFile } from '../../utils/saveVariable';

/** A File row that has no file yet and exists only in this tab (never saved, never a draft). */
export const isPlaceholder = (v: EnvironmentVariable) => v.type === 'file' && !v.file;
export const isFileRow = (v: EnvironmentVariable) => v.type === 'file';

export { camelName, limitLabel, nameError, stemMatch, type ScopeFile };

/** What the row shows that is not stored: an upload on its way, or why the last change was refused. */
export interface FileRowUi { percent?: number; uploading?: { name: string; size: number }; error?: string; missing?: boolean }

const line = 'flex items-start gap-1.5 text-xs mt-1 leading-snug';
const box = 'rounded px-2 py-1';
const textAction = 'inline-flex items-center gap-1 h-[26px] px-1.5 rounded text-xs text-text-muted whitespace-nowrap hover:bg-hover hover:text-text focus-visible:outline-2 focus-visible:outline-primary';
const iconAction = 'p-1 rounded text-text-muted hover:text-text hover:bg-hover focus-visible:outline-2 focus-visible:outline-primary';

function Note({ tone, testId, children }: { tone: 'err' | 'warn' | 'info' | 'muted'; testId: string; children: React.ReactNode }) {
  const cls = tone === 'err' ? `text-danger bg-danger-subtle ${box}` : tone === 'warn' ? 'text-warning' : tone === 'info' ? 'text-info' : 'text-text-muted';
  const Icon = tone === 'err' || tone === 'warn' ? AlertTriangle : Info;
  return <div data-testid={testId} className={`${line} ${cls}`}><Icon size={14} aria-hidden="true" className="shrink-0 mt-px" /><span>{children}</span></div>;
}

function FileName({ name }: { name: string }) {
  const dot = name.lastIndexOf('.');
  const cut = dot > 0 && name.length - dot <= 10 ? dot : name.length;
  return (
    <span data-testid="var-file-name" title={name} className="flex min-w-0 font-medium">
      <span dir="auto" className="truncate">{name.slice(0, cut)}</span>
      <span className="shrink-0 whitespace-pre">{name.slice(cut)}</span>
    </span>
  );
}

const isFileDrag = (e: DragEvent) => Array.from(e.dataTransfer.types).includes('Files');

export interface FileRowProps {
  v: EnvironmentVariable;
  index: number;
  canWrite: boolean;
  isGlobal: boolean;
  ui: FileRowUi;
  /** Saved file variables of the other scopes with this name. */
  sameName: ScopeFile[];
  /** Names the other environments give their files that this environment does not have yet. */
  nameChips: ScopeFile[];
  twin: boolean;
  /** Another saved variable holding the same bytes. */
  duplicate?: ScopeFile;
  /** The requests that use this variable (loaded requests and open tabs). */
  usedBy?: { id: string; name: string }[];
  /** Resolves false when the name was refused. */
  onName: (name: string) => Promise<boolean>;
  onToggle: (enabled: boolean) => void;
  onFile: (file: File) => void;
  onPaste: () => void;
  onMode: (mode: 'base64' | 'asis') => void;
  onDownload: () => void;
  onDelete: () => void;
}

/** One file variable in the Globals / environment editor. Every change is saved at once by the caller. */
export function FileVariableRow({ v, index, canWrite, isGlobal, ui, sameName, nameChips, twin, duplicate, usedBy, onName, onToggle, onFile, onPaste, onMode, onDownload, onDelete }: FileRowProps) {
  const input = useRef<HTMLInputElement>(null);
  const [name, setName] = useState(v.key);
  useEffect(() => setName(v.key), [v.key]);
  const [menu, setMenu] = useState(false);
  const [usedOpen, setUsedOpen] = useState(false);
  const [over, setOver] = useState(false);
  const choose = () => input.current?.click();
  const file = v.file;
  const saved = !!file?.sha256;
  const shown = ui.uploading ?? (saved ? { name: file!.name, size: file!.size ?? 0 } : undefined);
  const drop = canWrite ? {
    onDragOver: (e: DragEvent) => { if (!isFileDrag(e)) return; e.preventDefault(); setOver(true); },
    onDragLeave: (e: DragEvent) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setOver(false); },
    onDrop: (e: DragEvent) => { if (!isFileDrag(e)) return; e.preventDefault(); setOver(false); const f = e.dataTransfer.files[0]; if (f) onFile(f); },
  } : {};
  const scopes = sameName.map((x) => x.scope).join(', ');
  const key = v.key || 'name';
  const size = file?.size ?? 0;

  return (
    <tr data-testid={`env-file-row-${v.key || `new-${index}`}`} className="border-b border-border hover:bg-surface group max-lg:grid max-lg:grid-cols-[2rem_minmax(0,1fr)_auto_auto] max-lg:py-1">
      <td className="p-2 text-center max-lg:row-span-2">
        <input type="checkbox" className="accent-primary" disabled={!canWrite} title="Use this variable" aria-label={`Enable ${v.key || 'variable'}`} checked={v.enabled} onChange={(e) => onToggle(e.target.checked)} />
      </td>
      <td className="p-2 border-l border-border max-lg:border-l-0 max-lg:col-start-2 max-lg:col-span-2 max-lg:row-start-1">
        <span className="flex items-center gap-1.5 w-full">
          <FileIcon size={14} aria-hidden="true" className="shrink-0 text-text-muted" />
          <input
            data-testid={`env-var-key-${index}`} value={name} readOnly={!canWrite} placeholder="Name" aria-label="Variable name"
            title={canWrite ? 'Click to rename. Saved when you leave the field.' : undefined}
            onChange={(e) => setName(e.target.value)}
            onBlur={() => { const to = name.trim(); setName(to); if (to !== v.key) void onName(to).then((kept) => { if (!kept) setName(v.key); }); }}
            onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); if (e.key === 'Escape') { setName(v.key); } }}
            className="w-full min-w-0 h-[30px] px-2 rounded-md border border-border bg-background font-mono focus:border-primary focus-visible:outline-none"
          />
        </span>
      </td>
      <td className="p-1 border-l border-border text-center text-xs text-text-muted max-lg:hidden">File</td>
      <td colSpan={2} {...drop} className={`p-2 border-l border-border min-w-0 max-lg:border-l-0 max-lg:col-start-2 max-lg:col-span-3 max-lg:row-start-2 max-lg:block ${over ? 'outline-2 -outline-offset-2 outline-dashed outline-primary' : ''}`}>
        {canWrite && <input ref={input} type="file" data-testid={`env-var-file-${index}`} aria-label={`File for ${v.key || 'the new variable'}`} tabIndex={-1} className="sr-only"
          onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) onFile(f); }} />}
        {!shown ? (
          canWrite ? (
            <div data-testid="env-file-empty" className="flex flex-wrap items-center gap-2 min-w-0">
              <button type="button" data-testid={`env-var-choose-${index}`} onClick={choose} className="h-7 px-2.5 rounded border border-border bg-background text-text text-[13px] font-medium hover:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary pointer-coarse:min-h-11">Choose file</button>
              <span className="text-[13px] text-text-muted max-lg:hidden">or drop it here</span>
              <span className="text-[13px] text-text-muted" aria-hidden="true">·</span>
              <button type="button" data-testid={`env-var-paste-${index}`} onClick={onPaste} className="text-sm font-medium text-primary-strong hover:underline rounded focus-visible:outline-2 focus-visible:outline-primary pointer-coarse:min-h-11">Paste base64</button>
            </div>
          ) : <span className="text-text-muted">No file</span>
        ) : (
          <>
            <div className="flex flex-wrap items-center gap-2 min-w-0">
              <div className="flex items-center gap-2 min-w-0 flex-[1_1_200px]">
                <FileIcon size={14} aria-hidden="true" className="shrink-0" />
                <FileName name={shown.name} />
                <span data-testid="var-size" className="shrink-0 text-xs text-text-muted tabular-nums">{formatFileSize(shown.size)}</span>
                {saved && !ui.uploading && <span data-testid="var-sha" title={`sha256 ${file!.sha256}`} className="shrink-0 font-mono text-[11px] text-text-muted">sha {file!.sha256!.slice(0, 8)}</span>}
              </div>
              <span className="flex items-center gap-1 shrink-0 max-lg:hidden">
                {canWrite && <button type="button" data-testid={`env-var-replace-${index}`} className={textAction} onClick={choose}><RefreshCw size={14} aria-hidden="true" /> Replace</button>}
                {saved && <button type="button" data-testid={`env-var-download-${index}`} className={textAction} onClick={onDownload}><Download size={14} aria-hidden="true" /> Download</button>}
              </span>
              <span className="relative shrink-0 lg:hidden">
                <button type="button" data-testid={`env-var-more-${index}`} title="More" aria-label="More actions" aria-haspopup="menu" aria-expanded={menu} className={`${iconAction} pointer-coarse:min-w-11 pointer-coarse:min-h-11 inline-flex items-center justify-center`} onClick={() => setMenu((m) => !m)}>
                  <MoreVertical size={16} aria-hidden="true" />
                </button>
                {menu && (
                  <div role="menu" data-testid="env-var-more-menu" className="absolute right-0 top-full z-20 min-w-40 rounded border border-border bg-surface-raised shadow-(--shadow-raised) py-1 text-sm" onClick={() => setMenu(false)}>
                    {([
                      canWrite && ['Replace file', choose],
                      saved && ['Download', onDownload],
                      canWrite && ['Delete variable', onDelete],
                    ].filter(Boolean) as [string, () => void][]).map(([label, run]) => (
                      <button key={label} type="button" role="menuitem" className="w-full text-left px-3 min-h-11 hover:bg-hover" onClick={run}>{label}</button>
                    ))}
                  </div>
                )}
              </span>
            </div>
            {ui.uploading ? (
              <>
                <div role="progressbar" aria-valuenow={ui.percent ?? 0} aria-valuemin={0} aria-valuemax={100} className="mt-1.5 h-1 rounded bg-border overflow-hidden">
                  <div className="h-full bg-primary" style={{ width: `${ui.percent ?? 0}%` }} />
                </div>
                <div data-testid="env-file-state" className={`${line} text-text-muted`}>{`Uploading… ${ui.percent ?? 0}%`}</div>
              </>
            ) : (
              <>
                <div className="flex flex-wrap items-center gap-x-2.5 gap-y-2 mt-1.5">
                  {canWrite ? (
                    <>
                      <span className="text-xs text-text-muted">In a text body:</span>
                      <span role="group" aria-label="In a text body" data-testid={`env-var-mode-${index}`} className="inline-flex h-[26px] rounded-md border border-border overflow-hidden">
                        {(['base64', 'asis'] as const).map((m) => (
                          <button key={m} type="button" data-testid={`env-var-mode-${m}-${index}`} aria-pressed={file!.mode === m} onClick={() => file!.mode !== m && onMode(m)}
                            className={`px-2.5 text-xs focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary ${file!.mode === m ? 'bg-primary-strong text-white' : 'bg-background text-text-muted'}`}>
                            {m === 'asis' ? 'as is' : 'base64'}
                          </button>
                        ))}
                      </span>
                    </>
                  ) : <span data-testid="env-var-mode-ro" className="text-xs text-text-muted">In a text body: {file!.mode === 'asis' ? 'as is' : 'base64'}</span>}
                  {usedBy && (
                    <span className="relative">
                      <button type="button" data-testid={`env-var-used-by-${index}`} aria-haspopup="true" aria-expanded={usedOpen} className="text-xs text-text-muted underline decoration-dotted underline-offset-2 rounded hover:text-text pointer-coarse:min-h-11" onClick={() => setUsedOpen((o) => !o)} onBlur={() => setUsedOpen(false)}>
                        {`Used by ${usedBy.length} request${usedBy.length === 1 ? '' : 's'}`}
                      </button>
                      {usedOpen && (
                        <span data-testid="env-var-used-by-list" className="absolute left-0 top-full z-20 mt-1 block w-64 max-h-56 overflow-y-auto rounded border border-border bg-surface-raised shadow-(--shadow-raised) py-1 text-xs text-text">
                          <span className="block px-3 py-1 font-semibold text-text-muted">Used by</span>
                          {usedBy.length ? usedBy.map((r, n) => <span key={`${r.id}-${n}`} className="block px-3 py-1 truncate">{r.name}</span>)
                            : <span className="block px-3 py-1 text-text-muted">{`No request uses {{${key}}} yet.`}</span>}
                        </span>
                      )}
                    </span>
                  )}
                </div>
                <div data-testid="env-var-mode-help" className="mt-1 text-xs text-text-muted">
                  {file!.mode === 'asis'
                    ? `In a text body {{${key}}} gives the content exactly as it is (${formatFileSize(size)}). File fields get the file as is.`
                    : `In a text body {{${key}}} gives base64 text: ${formatFileSize(size)} becomes ${formatFileSize(base64Size(size))}. File fields get the file as is.`}
                </div>
              </>
            )}
            {ui.missing && <Note tone="err" testId="env-var-missing">The file is no longer stored. Choose it again.</Note>}
            {!!sameName.length && !isGlobal && <Note tone="info" testId="env-var-same-name">{`Same name as {{${v.key}}} in ${scopes}, so it switches with the environment.`}</Note>}
            {!!sameName.length && isGlobal && <Note tone="muted" testId="env-var-same-name">{`${scopes} ${sameName.length === 1 ? 'has its' : 'have their'} own {{${v.key}}}; there it wins over Global.`}</Note>}
            {canWrite && !!v.key && !sameName.length && !isGlobal && !!nameChips.length && (
              <div data-testid="env-var-name-chips" className="flex flex-wrap items-center gap-1.5 mt-1 text-xs text-text-muted">
                Other environments name their file
                {nameChips.map((c) => (
                  <button key={c.key} type="button" data-testid={`env-var-use-name-${c.key}`} title={`${c.file.name} in ${c.scope}`} onClick={() => onName(c.key)}
                    className="font-mono text-[13px] text-primary-strong bg-primary/10 border border-primary/30 rounded px-1.5 py-px whitespace-nowrap hover:bg-primary/20 focus-visible:outline-2 focus-visible:outline-primary">{`{{${c.key}}}`}</button>
                ))}
                . Use the same name so it switches with the environment.
              </div>
            )}
            {twin && <Note tone="warn" testId="env-var-twin">{`Another variable here is also named {{${v.key}}}. Only the last one is used.`}</Note>}
            {duplicate && saved && !ui.uploading && <Note tone="muted" testId="env-var-dup-note">{`Same file as {{${duplicate.key}}} in ${duplicate.scope}. It is stored once.`}</Note>}
          </>
        )}
        {ui.error && <Note tone="err" testId="env-var-error">{ui.error}</Note>}
      </td>
      <td className="p-2 text-center max-lg:col-start-4 max-lg:row-start-1 max-lg:self-center">
        {canWrite && <button type="button" data-testid={`env-var-delete-${index}`} onClick={onDelete} aria-label="Delete variable" title="Delete variable" className="text-text-muted hover:text-danger p-0.5">
          <Trash2 className="w-3.5 h-3.5" />
        </button>}
      </td>
    </tr>
  );
}

/** base64 text (or a data: URL) to the file it holds; null when it is not valid base64. */
export function fileFromBase64(text: string, fileName: string): File | null {
  const dataType = /^data:([^;,]+)[^,]*;base64,/.exec(text.trim())?.[1];
  const t = text.trim().replace(/^data:[^,]*;base64,/, '').replace(/\s+/g, '');
  if (!t || t.length % 4 === 1 || !/^[A-Za-z0-9+/]+={0,2}$/.test(t)) return null;
  let bin: string;
  try { bin = atob(t); } catch { return null; }
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const [ext, type] = t.startsWith('JVBER') ? ['.pdf', 'application/pdf'] : t.startsWith('iVBOR') ? ['.png', 'image/png'] : bin.trimStart().startsWith('<') ? ['.xml', 'application/xml'] : ['.bin', dataType || 'application/octet-stream'];
  return new File([bytes], fileName.trim() || `file${ext}`, { type: dataType || type });
}

/** `Paste base64`: the text becomes a file, saved like a chosen one. */
export function PasteBase64Dialog({ onSave, onClose }: { onSave: (file: File) => void; onClose: () => void }) {
  const [text, setText] = useState('');
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const save = () => {
    const file = fileFromBase64(text, name);
    if (!file) { setError('This is not valid base64.'); return; }
    onSave(file);
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); onClose(); } };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);
  const field = 'w-full rounded border border-border bg-background px-2 py-1.5 text-sm focus:border-primary focus-visible:outline-none';
  return (
    <ModalOverlay onClick={onClose} role="presentation">
      <div role="dialog" aria-modal="true" aria-labelledby="paste-b64-title" data-testid="paste-b64-dialog" className="bg-background border border-border rounded-lg shadow-xl w-full max-w-md p-6" onClick={(e) => e.stopPropagation()}>
        <h2 id="paste-b64-title" className="text-base font-semibold text-text mb-4">Paste base64</h2>
        <label className="block mb-3 text-sm">
          <span className="block mb-1 text-text-muted">base64 text</span>
          <textarea autoFocus data-testid="paste-b64-text" value={text} onChange={(e) => { setText(e.target.value); setError(''); }} placeholder="JVBERi0xLjcK…  (a data: URL works too)" className={`${field} font-mono h-28 resize-y`} />
        </label>
        <label className="block mb-1 text-sm">
          <span className="block mb-1 text-text-muted">File name</span>
          <input data-testid="paste-b64-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="file.bin" className={field} />
          <span className="block mt-1 text-xs text-text-muted">Used when the file is downloaded or sent in a file field.</span>
        </label>
        <div data-testid="paste-b64-error" role="alert" className="min-h-5 text-xs text-danger">{error}</div>
        <div className="flex gap-3 justify-end mt-3 max-md:flex-col-reverse">
          <button type="button" onClick={onClose} className="px-4 py-2 text-sm rounded-lg text-text hover:bg-hover border border-border transition-colors max-md:min-h-11">Cancel</button>
          <button type="button" data-testid="paste-b64-save" onClick={save} className="px-4 py-2 text-sm rounded-lg bg-primary-strong text-white hover:bg-primary-strong-hover font-medium transition-colors max-md:min-h-11">Save</button>
        </div>
      </div>
    </ModalOverlay>
  );
}
