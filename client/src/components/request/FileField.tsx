import { useEffect, useRef, useState, type DragEvent } from 'react';
import { Download, File as FileIcon, MoreVertical, RefreshCw, X } from 'lucide-react';
import { useAuthStore } from '../../store/authStore';
import { useFileStore, attachFile, retryUpload, fileBytes, type FileRef, type SaveState, savedHash } from '../../store/fileStore';
import type { BinaryFile, RequestBody } from '../../store/requestStore';
import { useToastStore } from '../../store/toastStore';

const MB = 1024 * 1024;
export const formatFileSize = (n: number) => (n >= MB ? `${(n / MB).toFixed(1)} MB` : n >= 1024 ? `${Math.round(n / 1024)} KB` : `${n} B`);
const limitLabel = (n: number) => (n >= MB ? `${+(n / MB).toFixed(1)} MB` : `${Math.round(n / 1024)} KB`);

export function useCanEditFiles() {
  return useAuthStore((s) => !s.activeWorkspace || ['editor', 'owner'].includes(s.activeWorkspace.myRole) || !!s.user?.isSuperAdmin);
}

type ViewState = SaveState | 'missing';
const viewState = (ref: FileRef, local: ReturnType<typeof useFileStore.getState>['local']): ViewState =>
  (ref.fileId && local[ref.fileId]?.state) || (savedHash(ref) ? 'saved' : 'missing');

/** How many of the body's files are (being) saved, not counting `except`. */
export function savedFileCount(body: RequestBody | undefined, except?: FileRef): number {
  const { local } = useFileStore.getState();
  const refs: FileRef[] = [...(body?.formData ?? []).filter((i) => i.type === 'file'), ...(body?.binary ? [body.binary] : [])];
  return refs.filter((r) => r !== except && r.sha256 && ['saved', 'uploading'].includes(viewState(r, local))).length;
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

async function download(ref: FileRef, name: string) {
  const blob = await fileBytes(ref).catch(() => null);
  if (!blob) { useToastStore.getState().addToast('error', 'Could not download the file.'); return; }
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** The line or box that says whether the file is kept. */
function SaveLine({ state, fileRef, canEdit, testId, onChoose }: { state: ViewState; fileRef: FileRef; canEdit: boolean; testId: string; onChoose: () => void }) {
  const limits = useFileStore((s) => s.limits);
  const progress = useFileStore((s) => (fileRef.fileId ? s.local[fileRef.fileId]?.progress : 0) ?? 0);
  const amber = 'rounded border border-warning bg-warning-subtle text-warning px-2 py-1';
  const red = 'rounded border border-delete text-delete px-2 py-1';
  const button = 'ml-2 underline font-medium rounded pointer-coarse:min-h-11';

  if (!canEdit) {
    return <p data-testid={testId} className={state === 'saved' ? 'text-success' : 'text-text-muted'}>{state === 'saved' ? 'Saved with the request' : 'Not saved with the request'}</p>;
  }
  if (state === 'saved') return <p data-testid={testId} className="text-success">Saved with the request</p>;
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
  const why = state === 'toobig' ? `the file is over ${limitLabel(limits.maxFileBytes)}`
    : state === 'limit' ? `a request saves up to ${limits.maxFilesPerRequest} files`
    : `the workspace file storage is full (${limitLabel(limits.quotaBytes)})`;
  return <p data-testid={testId} className={amber}>{`Not saved: ${why}. It is sent only from this tab, until you close it.`}</p>;
}

function PickerInput({ inputRef, testId, label, onFile }: { inputRef: React.RefObject<HTMLInputElement | null>; testId: string; label: string; onFile: (f: File) => void }) {
  return (
    <input ref={inputRef} type="file" data-testid={testId} aria-label={label} tabIndex={-1} className="sr-only"
      onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) onFile(f); }} />
  );
}

const iconButton = 'p-1 rounded text-text-muted hover:text-text hover:bg-hover focus-visible:outline-2 focus-visible:outline-primary';
const chooseButton = 'h-8 px-3 rounded border border-border bg-surface text-text hover:bg-hover shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary pointer-coarse:min-h-11';

/** The value cell of a form-data File row. */
export function FileCell({ index, name, fileRef, canEdit, onFile, onRemove, onDeleteRow }: {
  index: number; name: string; fileRef: FileRef; canEdit: boolean;
  onFile: (f: File) => void; onRemove: () => void; onDeleteRow: () => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [menu, setMenu] = useState(false);
  const local = useFileStore((s) => s.local);
  const state = viewState(fileRef, local);
  const choose = () => input.current?.click();
  const { over, handlers } = useDrop(canEdit, onFile);
  const struck = state === 'missing';

  return (
    <div {...handlers} className={`w-full min-w-0 flex flex-col gap-1 p-1 text-xs ${over ? 'outline-2 -outline-offset-2 outline-dashed outline-primary' : ''}`}>
      {canEdit && <PickerInput inputRef={input} testId={`kv-file-${index}`} label={`File, row ${index + 1}`} onFile={onFile} />}
      {!name ? (
        canEdit ? (
          <div className="flex items-center gap-2">
            <button type="button" data-testid={`kv-file-${index}-btn`} className={chooseButton} onClick={choose}>Choose file</button>
            {!touchOnly() && <span className="text-text-muted truncate @max-[480px]:hidden">or drop it here</span>}
          </div>
        ) : null
      ) : (
        <>
          <div className="flex items-center gap-1.5 min-w-0">
            <FileIcon size={14} aria-hidden="true" className="shrink-0 text-text-muted" />
            <FileName name={name} struck={struck} />
            {typeof fileRef.size === 'number' && <span className="shrink-0 text-text-muted">{formatFileSize(fileRef.size)}</span>}
            <span className="ml-auto flex shrink-0 @max-[480px]:hidden">
              {canEdit && state !== 'uploading' && !struck && <button type="button" title="Replace file" aria-label="Replace file" className={iconButton} onClick={choose}><RefreshCw size={14} aria-hidden="true" /></button>}
              {state === 'saved' && <button type="button" title="Download" aria-label="Download" className={iconButton} onClick={() => download(fileRef, name)}><Download size={14} aria-hidden="true" /></button>}
              {canEdit && <button type="button" title="Remove file" aria-label="Remove file" className={iconButton} onClick={onRemove}><X size={14} aria-hidden="true" /></button>}
            </span>
            {(canEdit || state === 'saved') && (
              <span className="ml-auto relative hidden @max-[480px]:inline-flex shrink-0">
                <button type="button" data-testid={`kv-file-menu-${index}`} aria-label="File actions" aria-haspopup="menu" aria-expanded={menu} className={`${iconButton} min-w-11 min-h-11 flex items-center justify-center`} onClick={() => setMenu((m) => !m)}>
                  <MoreVertical size={16} aria-hidden="true" />
                </button>
                {menu && (
                  <div role="menu" className="absolute right-0 top-full z-20 min-w-40 rounded border border-border bg-surface-raised shadow-(--shadow-raised) py-1 text-sm" onClick={() => setMenu(false)}>
                    {([
                      canEdit && ['Replace file', choose],
                      state === 'saved' && ['Download', () => download(fileRef, name)],
                      canEdit && ['Remove file', onRemove],
                      canEdit && ['Delete row', onDeleteRow],
                    ].filter(Boolean) as [string, () => void][]).map(([label, run]) => (
                      <button key={label} type="button" role="menuitem" className="w-full text-left px-3 min-h-11 hover:bg-hover" onClick={run}>{label}</button>
                    ))}
                  </div>
                )}
              </span>
            )}
          </div>
          <SaveLine state={state} fileRef={fileRef} canEdit={canEdit} testId={struck && canEdit ? `kv-file-missing-${index}` : `kv-file-state-${index}`} onChoose={choose} />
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
  const refs: FileRef[] = [...(body.formData ?? []).filter((i) => i.type === 'file'), ...(body.binary ? [body.binary] : [])];
  const n = refs.filter((r) => r.sha256 && viewState(r, local) === 'saved').length;
  const each = `up to ${limitLabel(limits.maxFileBytes)} each`;
  return (
    <div data-testid="body-files-footer" className="@container shrink-0">
      <div className="flex justify-between gap-2 pt-1 text-xs text-text-muted">
        <span className="@max-[480px]:hidden">{`${n} of ${limits.maxFilesPerRequest} files saved with this request · ${each}`}</span>
        <span className="hidden @max-[480px]:inline">{`${n} of ${limits.maxFilesPerRequest} files saved · ${each}`}</span>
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
  const input = useRef<HTMLInputElement>(null);
  const canEdit = useCanEditFiles();
  const local = useFileStore((s) => s.local);
  const loadLimits = useFileStore((s) => s.loadLimits);
  const limits = useFileStore((s) => s.limits);
  const workspaceId = useAuthStore((s) => s.activeWorkspace?._id);
  useEffect(() => { void loadLimits(); }, [loadLimits, workspaceId]);
  const onFile = async (file: File) => onChange({ filename: file.name, ...(await attachFile(file, savedFileCount(body, body.binary))) });
  const choose = () => input.current?.click();
  const { over, handlers } = useDrop(canEdit, onFile);
  const ref = body.binary;
  const state = ref ? viewState(ref, local) : 'missing';
  const typeLine = headerType !== undefined ? `Content-Type: ${headerType} · set in Headers`
    : ref?.contentType && ref.contentType !== 'application/octet-stream' ? `Content-Type: ${ref.contentType} · from the file`
    : 'Content-Type: application/octet-stream · file type unknown';
  const action = 'h-8 px-3 rounded border border-border bg-surface text-text text-sm hover:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary @max-[480px]:w-full @max-[480px]:h-11';

  return (
    <div data-testid="body-binary" {...handlers} className="@container h-full overflow-y-auto p-4">
      {canEdit && <PickerInput inputRef={input} testId="body-binary-input" label="Body file" onFile={onFile} />}
      {!ref ? (
        canEdit ? (
          <div className={`flex flex-col items-center justify-center gap-3 h-full min-h-40 text-center text-sm rounded-md ${touchOnly() ? '' : '@min-[480px]:border-2 @min-[480px]:border-dashed'} ${over ? 'border-primary bg-primary/5' : 'border-border'}`}>
            {!touchOnly() && <span className="text-text @max-[480px]:hidden">{over ? 'Drop to attach the file' : 'Drop a file here'}</span>}
            <button type="button" data-testid="body-binary-choose" className={`${chooseButton} @max-[480px]:h-11 @max-[480px]:w-full`} onClick={choose}>Choose file</button>
            <span className="text-xs text-text-muted px-2">{`Files up to ${limitLabel(limits.maxFileBytes)} are saved with the request. Bigger files are sent, but not saved.`}</span>
          </div>
        ) : null
      ) : (
        <div data-testid="body-binary-card" className={`flex flex-col gap-2 rounded-md border p-3 text-xs ${over ? 'border-primary border-dashed' : 'border-border'}`}>
          {over && <span className="text-sm">Drop to attach the file</span>}
          <div className="flex items-center gap-2 min-w-0 text-sm">
            <FileIcon size={16} aria-hidden="true" className="shrink-0 text-text-muted" />
            <FileName name={ref.filename} struck={state === 'missing'} />
            {typeof ref.size === 'number' && <span className="shrink-0 text-text-muted">{formatFileSize(ref.size)}</span>}
            {canEdit && <button type="button" title="Remove file" aria-label="Remove file" className={`${iconButton} ml-auto @max-[480px]:hidden`} onClick={() => onChange(undefined)}><X size={14} aria-hidden="true" /></button>}
          </div>
          <SaveLine state={state} fileRef={ref} canEdit={canEdit} testId="body-binary-state" onChoose={choose} />
          <p data-testid="body-binary-type" className="text-text-muted break-words">{typeLine}</p>
          <div className="flex gap-2 @max-[480px]:flex-col">
            {canEdit && <button type="button" className={action} onClick={choose}>Replace</button>}
            {state === 'saved' && <button type="button" className={action} onClick={() => download(ref, ref.filename)}>Download</button>}
            {canEdit && <button type="button" className={`${action} hidden @max-[480px]:block`} onClick={() => onChange(undefined)}>Remove</button>}
          </div>
        </div>
      )}
    </div>
  );
}
