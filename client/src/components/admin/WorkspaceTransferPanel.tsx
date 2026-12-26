import { useState } from 'react';
import api from '../../api/axios';
import { useAuthStore } from '../../store/authStore';
import { useToastStore } from '../../store/toastStore';
import { customConfirm } from '../../utils/dialog';
import { errorText, pwHeader, saveBlob } from '../../utils/transferFile';
import { FilePicker } from '../common/FilePicker';

const FIELD = 'w-full p-2 border border-border rounded bg-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus';
const BTN = 'bg-surface border border-border px-4 py-2 rounded hover:bg-hover transition text-sm disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus';
const toast = (type: 'success' | 'error', msg: string) => useToastStore.getState().addToast(type, msg);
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
  const [encrypted, setEncrypted] = useState<File | null>(null);
  const [importPw, setImportPw] = useState('');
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

  // The file goes up as it is: an export can be too big to read and parse in the browser.
  const importFile = async (file: File, password?: string) => {
    const id = activeWorkspaceId();
    if (!id) return;
    const send = (query = '') => api.post(`/admin/import/${id}${query}`, file, {
      headers: password ? { 'Content-Type': 'application/octet-stream', 'x-transfer-password': pwHeader(password) } : { 'Content-Type': 'application/json' },
    });
    if (!(await customConfirm('Confirm Import', 'This will import the dumped collections and environments into the current workspace. If the workspace already has data, you will be asked next whether to add to it or replace it. Proceed?'))) return;
    setBusy(true);
    try {
      try {
        await send();
      } catch (err: any) {
        if (err.response?.data?.code !== 'WORKSPACE_NOT_EMPTY') throw err;
        // The workspace already has data: ask whether to add to it or replace it.
        let mode: 'append' | 'overwrite';
        if (await customConfirm('Workspace is not empty', 'This workspace already has collections or environments. Add the imported data next to them? (Cancel to choose another option)')) mode = 'append';
        else if (await customConfirm('Replace workspace data', 'Delete the existing collections and environments and replace them with the imported data?')) mode = 'overwrite';
        else return;
        await send(`?mode=${mode}`);
      }
      toast('success', 'Import successful! Reloading…');
      setTimeout(() => window.location.reload(), 1500);
    } catch (err) {
      toast('error', 'Import failed: ' + (await errorText(err, 'unknown error')));
    } finally { setBusy(false); }
  };

  const chooseFile = async (file: File | undefined) => {
    setEncrypted(null);
    setImportPw('');
    if (!file) return;
    // An encrypted export starts with a header line naming its format.
    if ((await file.slice(0, 200).text()).includes('"format":"reqspace-workspace-export"')) setEncrypted(file);
    else await importFile(file);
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
        <FilePicker id="import-data-input" testId="import-data-input" accept=".json,.rqsw" label="Import data (JSON or encrypted export file)"
          onChange={e => { void chooseFile(e.target.files?.[0]); }} />
        {encrypted && (
          <>
            <label className="block text-sm">Password of the file
              <input type="password" autoComplete="off" data-testid="workspace-import-password" value={importPw} onChange={e => setImportPw(e.target.value)} className={`${FIELD} mt-1`} />
            </label>
            <button type="button" data-testid="workspace-import-btn" className={BTN} disabled={busy || importPw.length < 8} onClick={() => importFile(encrypted, importPw)}>Import encrypted file</button>
          </>
        )}
      </div>
    </div>
  );
}
