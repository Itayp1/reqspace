import { useState, useRef } from 'react';
import api from '../../api/axios';
import { errorText, pwHeader, saveBlob } from '../../utils/transferFile';
import { customConfirm } from '../../utils/dialog';
import { ConfirmModal } from '../common/ConfirmModal';
import { useAuthStore } from '../../store/authStore';
import { useToastStore } from '../../store/toastStore';

const FIELD = 'w-full p-2 border border-border rounded bg-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus';
const BTN = 'bg-surface border border-border px-4 py-2 rounded hover:bg-hover transition text-sm disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus';
const toast = (type: 'success' | 'error', msg: string) => useToastStore.getState().addToast(type, msg);

interface AccountConflict { email: string; existingIsSuperAdmin: boolean; backupIsSuperAdmin: boolean }
interface Preview {
  uploadId?: string; createdAt?: string; counts: Record<string, number>; includesHistory: boolean; hasConfig: boolean; emailConflicts: number;
  accountConflicts: AccountConflict[]; accountConflictsTotal: number; itemConflicts: Record<string, number>;
}

/** Admin > full-system backup: an encrypted file of everything, and the way back in (also for moving data between environments). */
export function SystemBackupPanel() {
  const [exportPw, setExportPw] = useState('');
  const [exportPw2, setExportPw2] = useState('');
  // The server asks for the account password again (an SSO account has none: a recent sign-in instead).
  const needsAccountPw = useAuthStore((s) => s.user?.hasPassword) !== false;
  const [exportAccountPw, setExportAccountPw] = useState('');
  const [importAccountPw, setImportAccountPw] = useState('');
  const [askReplace, setAskReplace] = useState(false);
  const [includeHistory, setIncludeHistory] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [importPw, setImportPw] = useState('');
  const [mode, setMode] = useState<'replace' | 'merge'>('merge');
  const [applyConfig, setApplyConfig] = useState(false);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [busy, setBusy] = useState(false);
  const [onConflict, setOnConflict] = useState<'keep' | 'overwrite' | null>(null);

  const doExport = async () => {
    setBusy(true);
    try {
      const res = await api.post('/admin/system/export', { password: exportPw, includeHistory, ...(needsAccountPw && { currentPassword: exportAccountPw }) }, { responseType: 'blob' });
      saveBlob(res.data, `reqspace-system-${new Date().toISOString().slice(0, 10)}.rqsx`);
      setExportAccountPw('');
      toast('success', 'Backup downloaded. Keep the password - without it the file cannot be opened.');
    } catch (e) {
      toast('error', await errorText(e, 'Export failed'));
    } finally { setBusy(false); }
  };

  const headers = () => ({ 'x-transfer-password': pwHeader(importPw), ...(importAccountPw && { 'x-account-password': pwHeader(importAccountPw) }) });
  const send = (path: string) => api.post(path, file, { headers: { 'Content-Type': 'application/octet-stream', ...headers() } });

  const doPreview = async () => {
    setBusy(true);
    setPreview(null);
    setOnConflict(null);
    try {
      setPreview((await send(`/admin/system/import/preview?mode=${mode}`)).data);
    } catch (e) {
      toast('error', await errorText(e, 'Could not read the file'));
    } finally { setBusy(false); }
  };

  const hasConflicts = mode === 'merge' && !!preview && (preview.accountConflictsTotal > 0 || Object.keys(preview.itemConflicts ?? {}).length > 0);
  const destructive = mode === 'replace' || onConflict === 'overwrite';
  const askImport = async () => {
    if (mode === 'replace') { setAskReplace(true); return; }
    const warning = onConflict === 'overwrite'
      ? 'Overwrite with the backup: accounts with the same email get the passwords, roles and settings from the file (their current sessions end), and items with the same id are replaced by the file. This cannot be undone.'
      : hasConflicts
        ? "Keep what's here: nothing existing is overwritten. Accounts with the same email keep their password and role here; items with the same id stay as they are. Only what is missing is added."
        : 'This adds what the file contains next to the current data. Existing items are kept; accounts with the same email are reused.';
    if (await customConfirm('Merge backup?', warning)) await runImport();
  };
  const runImport = async () => {
    setBusy(true);
    try {
      const path = `/admin/system/import?mode=${mode}&applyConfig=${applyConfig}${hasConflicts ? `&onConflict=${onConflict}` : ''}`;
      try {
        // The preview already uploaded the file; send it again only if the server no longer has it.
        await api.post(`${path}&uploadId=${preview!.uploadId}`, undefined, { headers: headers() });
      } catch (e: any) {
        if (e?.response?.status !== 410) throw e;
        await send(path);
      }
      toast('success', 'Import complete. Reloading…');
      setTimeout(() => window.location.reload(), 1200);
    } catch (e) {
      toast('error', await errorText(e, 'Import failed'));
      setBusy(false);
    }
  };

  const total = preview ? Object.values(preview.counts).reduce((a, b) => a + b, 0) : 0;
  return (
    <div className="space-y-8" data-testid="system-backup">
      <p className="text-sm text-text-muted">
        A complete, encrypted copy of this server: users (with password hashes), workspaces, collections, saved responses, imported WSDL files, environments including secret values,
        profile variables, share links and, optionally, request history and system settings. Use it to move data to another environment, or back.
        Treat the file like a password vault: it is encrypted with the password you choose, and it is only as safe as that password.
      </p>

      <div className="space-y-3">
        <h3 className="font-semibold text-sm">Export</h3>
        <label className="block text-sm">Password for the file (min 8 characters)
          <input type="password" autoComplete="new-password" data-testid="system-export-password" value={exportPw} onChange={e => setExportPw(e.target.value)} className={`${FIELD} mt-1`} />
        </label>
        <label className="block text-sm">Confirm password
          <input type="password" autoComplete="new-password" data-testid="system-export-password-confirm" aria-invalid={!!exportPw2 && exportPw !== exportPw2} aria-describedby="system-export-mismatch" value={exportPw2} onChange={e => setExportPw2(e.target.value)} className={`${FIELD} mt-1`} />
        </label>
        <p id="system-export-mismatch" role="alert" className="text-xs text-danger">{exportPw2 && exportPw !== exportPw2 ? 'The passwords do not match.' : ''}</p>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" data-testid="system-export-history" checked={includeHistory} onChange={e => setIncludeHistory(e.target.checked)} />
          Include request history (can make the file much larger)
        </label>
        {needsAccountPw && (
          <label className="block text-sm">Your account password
            <input type="password" autoComplete="current-password" data-testid="system-export-account-password" value={exportAccountPw} onChange={e => setExportAccountPw(e.target.value)} className={`${FIELD} mt-1`} />
          </label>
        )}
        <button type="button" data-testid="system-export-btn" className={BTN} disabled={busy || exportPw.length < 8 || exportPw !== exportPw2 || (needsAccountPw && !exportAccountPw)} onClick={doExport}>Download encrypted backup</button>
      </div>

      <div className="space-y-3 border-t border-border pt-6">
        <h3 className="font-semibold text-sm">Import</h3>
        {/* Same styled picker as the runner's data file instead of the native file input (UX-059). */}
        <div className="text-sm">
          <span id="system-import-file-label" className="block">Backup file</span>
          <div className="mt-1 flex items-center gap-2 min-w-0">
            <input ref={fileInputRef} type="file" accept=".rqsx" tabIndex={-1} className="sr-only" aria-labelledby="system-import-file-label" data-testid="system-import-file" onChange={e => { setFile(e.target.files?.[0] ?? null); setPreview(null); setOnConflict(null); }} />
            <button type="button" data-testid="system-import-file-btn" aria-describedby="system-import-file-label" onClick={() => fileInputRef.current?.click()} className="h-8 px-3 rounded border border-border bg-surface text-text hover:bg-hover transition-colors shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus">
              Choose file
            </button>
            <span data-testid="system-import-file-name" className={`truncate ${file ? 'text-text' : 'text-text-muted'}`} title={file?.name}>{file ? file.name : 'No file chosen'}</span>
          </div>
        </div>
        <label className="block text-sm">Password of the file
          <input type="password" autoComplete="off" data-testid="system-import-password" value={importPw} onChange={e => { setImportPw(e.target.value); setPreview(null); }} className={`${FIELD} mt-1`} />
        </label>
        <fieldset className="text-sm space-y-1">
          <legend className="font-medium mb-1">How to import</legend>
          <label className="flex items-start gap-2"><input type="radio" name="system-import-mode" data-testid="system-import-merge" checked={mode === 'merge'} onChange={() => { setMode('merge'); setPreview(null); setOnConflict(null); }} />
            <span><b>Merge</b> - add what is missing, keep what exists (accounts are matched by email)</span></label>
          <label className="flex items-start gap-2"><input type="radio" name="system-import-mode" data-testid="system-import-replace" checked={mode === 'replace'} onChange={() => { setMode('replace'); setPreview(null); }} />
            <span><b>Replace everything</b> - make this server exactly like the file (deletes current data, and replaces every account and password)</span></label>
        </fieldset>
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" data-testid="system-import-config" checked={applyConfig} onChange={e => setApplyConfig(e.target.checked)} />
          <span>Also apply the file's system settings (sign-in providers, SMTP, proxy, limits). Leave off when moving between environments: they hold URLs and secrets of the source server.</span>
        </label>
        {needsAccountPw && destructive && (
          <label className="block text-sm">Your account password
            <input type="password" autoComplete="current-password" data-testid="system-import-account-password" value={importAccountPw} onChange={e => setImportAccountPw(e.target.value)} className={`${FIELD} mt-1`} />
          </label>
        )}
        <div className="flex gap-3">
          <button type="button" data-testid="system-import-preview-btn" className={BTN} disabled={busy || !file || importPw.length < 8} onClick={doPreview}>Check file</button>
          <button type="button" data-testid="system-import-btn" className={BTN} disabled={busy || !preview || (hasConflicts && !onConflict) || (destructive && needsAccountPw && !importAccountPw)} onClick={askImport}>{mode === 'replace' ? 'Replace everything' : 'Import'}</button>
        </div>
        {preview && (
          <div data-testid="system-import-summary" className="text-sm border border-border rounded p-3 bg-surface space-y-1" role="status">
            <div>File from {preview.createdAt ? new Date(preview.createdAt).toLocaleString() : 'unknown date'}: {total} records.</div>
            <div className="text-text-muted">{Object.entries(preview.counts).filter(([, n]) => n > 0).map(([k, n]) => `${n} ${k}`).join(', ') || 'empty'}</div>
            {mode === 'merge' && preview.emailConflicts > 0 && <div>{preview.emailConflicts} account(s) already exist here and will be reused.</div>}
            {hasConflicts && (
              <fieldset data-testid="system-import-conflicts" className="space-y-2 pt-2">
                <legend className="font-medium">The file conflicts with what is here. Choose what to do:</legend>
                {preview.accountConflicts.length > 0 && (
                  <ul className="list-disc pl-5 text-text-muted">
                    {preview.accountConflicts.map(a => (
                      <li key={a.email} data-testid="system-import-account-conflict">
                        {a.email} already exists here{a.existingIsSuperAdmin || a.backupIsSuperAdmin ? ' (admin)' : ''} - keep: its password here stays; overwrite: it gets the password from the backup.
                      </li>
                    ))}
                    {preview.accountConflictsTotal > preview.accountConflicts.length && <li>and {preview.accountConflictsTotal - preview.accountConflicts.length} more</li>}
                  </ul>
                )}
                {Object.keys(preview.itemConflicts).length > 0 && (
                  <div className="text-text-muted">Items with the same id: {Object.entries(preview.itemConflicts).map(([k, n]) => `${n} ${k}`).join(', ')}.</div>
                )}
                <label className="flex items-start gap-2"><input type="radio" name="system-import-on-conflict" data-testid="system-import-on-conflict-keep" checked={onConflict === 'keep'} onChange={() => setOnConflict('keep')} />
                  <span>Keep what's here (don't overwrite)</span></label>
                <label className="flex items-start gap-2"><input type="radio" name="system-import-on-conflict" data-testid="system-import-on-conflict-overwrite" checked={onConflict === 'overwrite'} onChange={() => setOnConflict('overwrite')} />
                  <span>Overwrite with the backup (passwords, roles and items)</span></label>
              </fieldset>
            )}
            {!preview.hasConfig && applyConfig && <div className="text-text-muted">This file has no system settings.</div>}
          </div>
        )}
      </div>
      {askReplace && (
        <ConfirmModal
          title="Replace everything?"
          message="This DELETES all current users, workspaces, collections and environments and replaces them, every account and password included, with the file. You will be signed out and must sign in with an account from the file. This cannot be undone."
          requireText="REPLACE"
          confirmLabel="Replace everything"
          onConfirm={() => { setAskReplace(false); void runImport(); }}
          onCancel={() => setAskReplace(false)}
        />
      )}
    </div>
  );
}
