import { useEffect, useState } from 'react';
import api from '../../api/axios';
import { useAuthStore } from '../../store/authStore';
import { useToastStore } from '../../store/toastStore';
import { errorText, pwHeader, saveBlob } from '../../utils/transferFile';
import { FilePicker } from '../common/FilePicker';
import { ModalOverlay } from '../common/ModalOverlay';
import { DialogPanel } from '../ui/Dialog';
import { Button } from '../ui/Button';
import { useEscape } from '../../hooks/useEscape';

const FIELD = 'w-full p-2 border border-border rounded bg-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus';
const BTN = 'bg-surface border border-border px-4 py-2 rounded hover:bg-hover transition text-sm disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus';
const toast = (type: 'success' | 'error', msg: string) => useToastStore.getState().addToast(type, msg);
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
const activeWorkspaceId = () => {
  const id = useAuthStore.getState().activeWorkspace?._id;
  if (!id) toast('error', 'No active workspace selected.');
  return id;
};

/** Admin > export / import of the active workspace: plain JSON without secrets, or an encrypted file with them. */
export function WorkspaceTransferPanel() {
  const workspaceName = useAuthStore((s) => s.activeWorkspace?.name ?? '');
  const [exportPw, setExportPw] = useState('');
  const [confirmPw, setConfirmPw] = useState('');
  // The chosen file: its one dialog asks everything the import needs.
  const [picked, setPicked] = useState<{ file: File; encrypted: boolean } | null>(null);
  const [busy, setBusy] = useState(false);

  const exportPlain = () => {
    const id = activeWorkspaceId();
    if (id) window.location.href = `/api/admin/export/${id}`;
  };

  const exportWithSecrets = async () => {
    const id = activeWorkspaceId();
    if (!id) return;
    setBusy(true);
    try {
      const res = await api.post(`/admin/export/${id}`, { password: exportPw }, { responseType: 'blob' });
      saveBlob(res.data, `reqspace-export-${id}.rqsw`);
      setExportPw('');
      setConfirmPw('');
      toast('success', 'Export downloaded. Keep the password - without it the file cannot be opened.');
    } catch (e) {
      toast('error', await errorText(e, 'Export failed'));
    } finally { setBusy(false); }
  };

  const chooseFile = async (file: File | undefined) => {
    setPicked(null);
    if (!file || !activeWorkspaceId()) return;
    // An encrypted export starts with a header line naming its format.
    setPicked({ file, encrypted: (await file.slice(0, 200).text()).includes('"format":"reqspace-workspace-export"') });
  };

  const mismatch = confirmPw.length > 0 && confirmPw !== exportPw;
  return (
    <div className="space-y-6" data-testid="workspace-transfer">
      <h2 className="text-lg font-bold">Export or import “<bdi>{workspaceName}</bdi>”</h2>
      <p className="text-sm text-text-muted">
        Only the workspace that is open now: its collections, saved responses, WSDL files and environments. The workspace record is included with its owner and member list (user IDs and roles). Globals, system settings and user accounts are not included: for those, use the full system backup below.
      </p>

      <div className="space-y-3">
        <h3 className="font-semibold text-sm">Export without secrets</h3>
        <p className="text-sm text-text-muted">A JSON file. Secret variable values, passwords, tokens and credential headers are left blank, and secrets in saved responses are masked. Text you typed into scripts or descriptions is not checked.</p>
        <button type="button" data-testid="export-data-btn" onClick={exportPlain} className={BTN}>Export data</button>
      </div>

      <div className="space-y-3 border-t border-border pt-4">
        <h3 className="font-semibold text-sm">Export with secrets (encrypted)</h3>
        <label className="block text-sm">Password for the file (min 8 characters)
          <input type="password" autoComplete="new-password" data-testid="workspace-export-password" value={exportPw} onChange={e => setExportPw(e.target.value)} className={`${FIELD} mt-1`} />
        </label>
        <label className="block text-sm">Confirm password
          <input type="password" autoComplete="new-password" data-testid="workspace-export-confirm" value={confirmPw} onChange={e => setConfirmPw(e.target.value)} aria-invalid={mismatch} className={`${FIELD} mt-1`} />
        </label>
        {mismatch && <p role="alert" className="text-sm text-text-muted">The passwords do not match.</p>}
        <button type="button" data-testid="workspace-export-secrets-btn" className={BTN} disabled={busy || exportPw.length < 8 || exportPw !== confirmPw} onClick={exportWithSecrets}>Download encrypted export</button>
      </div>

      <div className="space-y-3 border-t border-border pt-4">
        <h3 className="font-semibold text-sm">Import</h3>
        <p className="text-sm text-text-muted">A file you exported here, plain (.json) or encrypted (.rqsw). You choose what happens to the current data in the next step.</p>
        <FilePicker id="import-data-input" testId="import-data-input" accept=".json,.rqsw" label="Import data (JSON or encrypted export file)"
          fileName={picked?.file.name ?? ''} onChange={e => { void chooseFile(e.target.files?.[0]); }} />
        {picked && <ImportDialog {...picked} onClose={() => setPicked(null)} />}
      </div>
    </div>
  );
}

/** One dialog for an import: what the workspace holds now, add or replace, and the password of an encrypted file (UX-O8). */
function ImportDialog({ file, encrypted, onClose }: { file: File; encrypted: boolean; onClose: () => void }) {
  const workspace = useAuthStore((s) => s.activeWorkspace);
  const id = workspace?._id;
  const [counts, setCounts] = useState<[number, number] | null>(null);
  const [mode, setMode] = useState<'append' | 'overwrite'>('append');
  const [pw, setPw] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEscape(() => { if (!busy) onClose(); });

  useEffect(() => {
    let live = true;
    Promise.all([api.get(`/workspaces/${id}/tree`), api.get(`/workspaces/${id}/environments`)])
      .then(([tree, envs]) => { if (live) setCounts([tree.data.collections.length, envs.data.length]); })
      .catch(() => { if (live) setError('Could not check what is in this workspace. Nothing was changed.'); });
    return () => { live = false; };
  }, [id]);

  const has = counts && [counts[0] && plural(counts[0], 'collection'), counts[1] && plural(counts[1], 'environment')].filter(Boolean).join(' and ');
  const replace = !!has && mode === 'overwrite';

  // The file goes up as it is: an export can be too big to read and parse in the browser.
  const run = async () => {
    setBusy(true);
    setError('');
    try {
      await api.post(`/admin/import/${id}?mode=${replace ? 'overwrite' : 'append'}`, file, {
        headers: encrypted ? { 'Content-Type': 'application/octet-stream', 'x-transfer-password': pwHeader(pw) } : { 'Content-Type': 'application/json' },
      });
      useToastStore.getState().addToast('success', 'Reloading the page…', undefined, `Imported into “${workspace?.name}”`);
      setTimeout(() => window.location.reload(), 1500);
    } catch (e) {
      setError(await errorText(e, 'Import failed. Nothing was changed.'));
      setBusy(false);
    }
  };

  const choice = 'flex gap-2.5 items-start border rounded-md px-3 py-2.5 cursor-pointer';
  return (
    <ModalOverlay>
      <DialogPanel role="dialog" aria-modal="true" aria-labelledby="ws-import-title" data-testid="ws-import-dialog" className="max-w-md max-h-full overflow-y-auto p-5 gap-3 text-sm">
        <h2 id="ws-import-title" className="text-lg font-semibold break-words">Import into “<bdi>{workspace?.name}</bdi>”</h2>
        <p className="break-all border border-border rounded-md bg-surface px-2.5 py-2" data-testid="ws-import-file">{file.name}{encrypted && <span className="text-text-muted"> (encrypted)</span>}</p>
        {encrypted && (
          <label className="block">Password of the file
            <input type="password" autoComplete="off" data-autofocus data-testid="workspace-import-password" value={pw} disabled={busy} onChange={e => setPw(e.target.value)} className={`${FIELD} mt-1`} />
          </label>
        )}
        {!counts ? !error && <p role="status" data-testid="ws-import-checking" className="text-text-muted">Checking what is in this workspace…</p>
          : !has ? <p data-testid="ws-import-empty">This workspace is empty. Everything in the file is added to it.</p>
          : (
            <fieldset disabled={busy} className="flex flex-col gap-2">
              <legend className="font-medium mb-2">This workspace already has {has}.</legend>
              <label className={`${choice} ${replace ? 'border-border' : 'border-primary-strong'}`}>
                <input type="radio" name="ws-import-mode" data-testid="ws-import-append" checked={!replace} onChange={() => setMode('append')} />
                <span>Add next to what is here<small className="block text-text-muted">Nothing is deleted. Items with the same name appear twice.</small></span>
              </label>
              <label className={`${choice} ${replace ? 'border-danger bg-danger-subtle' : 'border-border'}`}>
                <input type="radio" name="ws-import-mode" data-testid="ws-import-overwrite" checked={replace} onChange={() => setMode('overwrite')} />
                <span>Replace what is here (deletes {has})<small className="block text-text-muted">For everyone in the workspace. This cannot be undone.</small></span>
              </label>
            </fieldset>
          )}
        {error && <p role="alert" data-testid="ws-import-error" className="text-danger">{error}</p>}
        <div className="flex justify-end gap-2">
          <Button variant="secondary" data-testid="ws-import-cancel" disabled={busy} onClick={onClose}>Cancel</Button>
          <Button variant={replace ? 'danger' : 'primary'} data-testid="ws-import-go" disabled={busy || !counts || (encrypted && pw.length < 8)} onClick={() => void run()}>{busy ? 'Importing…' : replace ? 'Delete and import' : 'Import'}</Button>
        </div>
      </DialogPanel>
    </ModalOverlay>
  );
}
