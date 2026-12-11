import { useEffect, useRef, useState } from 'react';
import { X, Bookmark, TriangleAlert } from 'lucide-react';
import { DialogPanel } from '../ui/Dialog';
import { ModalOverlay } from '../common/ModalOverlay';
import { useEscape } from '../../hooks/useEscape';
import api from '../../api/axios';
import { useToastStore } from '../../store/toastStore';
import { useSnapshotStore, saveSnapshot, MAX_SNAPSHOT_BODY_BYTES, type SnapshotSummary } from '../../store/snapshotStore';
import type { ActiveRequest, ResponseData } from '../../store/requestStore';

const pad = (n: number) => String(n).padStart(2, '0');

/** "200 OK · 12:04", or "Sample · GetQuoteResponse" for a sample. */
export function defaultSnapshotName(res: ResponseData, sampleElement?: string | null): string {
  if (sampleElement !== undefined) return `Sample · ${sampleElement || 'response'}`;
  const d = new Date();
  return `${res.status}${res.statusText ? ` ${res.statusText}` : ''} · ${pad(d.getHours())}:${pad(d.getMinutes())}`.slice(0, 120);
}

/**
 * Save the current response under the request (a new saved response), or rename / describe an existing one (`edit`).
 */
export function SnapshotDialog({ onClose, onSaved, request, response, sampleElement, edit }: {
  onClose: () => void;
  /** Called after a new saved response was stored. */
  onSaved?: () => void;
  request?: ActiveRequest; response?: ResponseData; sampleElement?: string | null;
  edit?: SnapshotSummary;
}) {
  const [name, setName] = useState(() => edit?.name ?? (response ? defaultSnapshotName(response, sampleElement) : ''));
  const [description, setDescription] = useState(edit?.description ?? '');
  const [includeSecrets, setIncludeSecrets] = useState(false);
  const [busy, setBusy] = useState(false);
  useEscape(busy ? undefined : onClose);
  const toast = useToastStore((s) => s.addToast);
  // UX P2-13: the name is focused and selected once the dialog is in place (type to replace the default), and Tab stays inside.
  const formRef = useRef<HTMLFormElement>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  useEffect(() => { const t = setTimeout(() => { nameRef.current?.focus(); nameRef.current?.select(); }, 0); return () => clearTimeout(t); }, []);
  const trapTab = (e: React.KeyboardEvent) => {
    if (e.key !== 'Tab' || !formRef.current) return;
    const all = [...formRef.current.querySelectorAll<HTMLElement>('input, textarea, button, select, [tabindex]:not([tabindex="-1"])')].filter((el) => !(el as HTMLButtonElement).disabled);
    if (!all.length) return;
    const first = all[0], last = all[all.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  };
  const bytes = response && !response.isBase64 ? new Blob([response.body ?? '']).size : 0;
  const over = bytes > MAX_SNAPSHOT_BODY_BYTES;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || busy) return;
    setBusy(true);
    try {
      if (edit) {
        const res = await api.patch(`/snapshots/${edit._id}`, { name: name.trim(), description: description.trim() || null });
        useSnapshotStore.getState().upsert(res.data);
        toast('success', 'Saved response updated');
      } else if (request && response) {
        await saveSnapshot(request, response, { name: name.trim(), description: description.trim() || undefined, includeSecrets, isSample: sampleElement !== undefined });
        // No toast: the button turns into "Response saved" and the Saved responses tab counts it.
        onSaved?.();
      }
      onClose();
    } catch (err: any) {
      setBusy(false);
      toast('error', err?.response?.data?.message || 'The response could not be saved');
    }
  };

  return (
    <ModalOverlay role="dialog" aria-modal="true" aria-labelledby="snapshot-dialog-title">
      <DialogPanel data-testid="snapshot-dialog" className="max-w-[440px]">
        <form ref={formRef} onSubmit={submit} onKeyDown={trapTab}>
          <div className="flex items-center justify-between px-4 py-3 border-b border-border">
            <h2 id="snapshot-dialog-title" className="font-semibold flex items-center gap-2">
              <Bookmark size={16} aria-hidden="true" />{edit ? 'Rename saved response' : 'Save this response'}
            </h2>
            <button type="button" onClick={onClose} aria-label="Close" className="p-1 rounded hover:bg-hover"><X size={16} aria-hidden="true" /></button>
          </div>
          <div className="p-4 flex flex-col gap-3 text-sm">
            <label className="flex flex-col gap-1">
              <span className="font-medium">Name</span>
              <input ref={nameRef} data-testid="snapshot-name" dir="auto" autoFocus maxLength={120} value={name} onChange={(e) => setName(e.target.value)}
                className="bg-background border border-border rounded px-2 py-1.5 focus:border-primary outline-none" />
            </label>
            <label className="flex flex-col gap-1">
              <span className="font-medium">Description <span className="text-text-muted font-normal">(optional)</span></span>
              <textarea data-testid="snapshot-description-input" dir="auto" maxLength={2000} rows={3} value={description} onChange={(e) => setDescription(e.target.value)}
                className="bg-background border border-border rounded px-2 py-1.5 focus:border-primary outline-none resize-y" />
            </label>
            {!edit && (
              <>
                <label className="flex items-start gap-2">
                  <input type="checkbox" data-testid="snapshot-include-secrets" checked={includeSecrets} onChange={(e) => setIncludeSecrets(e.target.checked)} className="mt-0.5" />
                  <span>Include secret values
                    <span className="block text-xs text-text-muted">Off: auth values, token / key / cookie headers, user:password in the URL and password or token values written in the body are saved as ••••••. On: they are saved encrypted, and anyone who can open the request sees them.</span>
                  </span>
                </label>
                <p data-testid="snapshot-share-notice" className="text-xs text-text-muted">Share links of this collection publish saved responses as they are: status, headers and body (credential headers and password / token values are masked).</p>
                {response?.isBase64 || over ? (
                  // Said before saving: what will not be kept.
                  <p data-testid="snapshot-size-warning" role="alert" className="flex gap-2 text-xs border border-warning bg-warning-subtle text-warning rounded px-2 py-1.5">
                    <TriangleAlert size={14} className="shrink-0 mt-px" aria-hidden="true" />
                    {response?.isBase64 ? 'The body is binary: only the status, headers and size are saved, not the body.'
                      : `The body is ${(bytes / 1024).toFixed(0)} KB: only the first 512 KB will be saved.`}
                  </p>
                ) : (
                  <p data-testid="snapshot-size-note" className="text-xs text-text-muted">The request as written and the whole response are saved. Up to 50 per request.</p>
                )}
                <p data-testid="snapshot-where-note" className="text-xs text-text-muted">Find it later in the Saved responses tab of this request.</p>
              </>
            )}
          </div>
          <div className="flex justify-end gap-2 px-4 py-3 border-t border-border">
            <button type="button" data-testid="snapshot-cancel" onClick={onClose} className="px-3 py-1.5 rounded border border-border hover:bg-hover text-sm">Cancel</button>
            <button type="submit" data-testid="snapshot-save" disabled={!name.trim() || busy} className="px-3 py-1.5 rounded bg-primary-strong text-white text-sm font-medium disabled:opacity-50">
              {busy ? 'Saving…' : edit ? 'Save' : 'Save response'}
            </button>
          </div>
        </form>
      </DialogPanel>
    </ModalOverlay>
  );
}
