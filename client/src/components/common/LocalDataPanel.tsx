import { useEffect, useRef, useState } from 'react';
import { CircleCheck, TriangleAlert, Download, Upload, Trash2 } from 'lucide-react';
import { Button } from '../ui/Button';
import { DialogPanel } from '../ui/Dialog';
import { ModalOverlay } from './ModalOverlay';
import { dexieStore } from '../../localBackend/db';
import { countLocal, describeCounts } from '../../localBackend/backup';
import { askPersist, refreshStorageInfo, useLocalStorageInfo, usedRatio } from '../../localBackend/storage';
import { exportEverything, importBackupFile, deleteEverything } from '../../utils/localBackup';
import { useToastStore } from '../../store/toastStore';
import { useIsGuest, useNeedInvite, useRegistrationOpen } from '../../utils/guestMode';
import { openMove } from '../../utils/localMove';

const MB = 1024 * 1024;
const fmtSize = (n: number) => (n >= 1024 * MB ? `${(n / 1024 / MB).toFixed(1)} GB` : n >= MB ? `${(n / MB).toFixed(1)} MB` : n >= 1024 ? `${Math.round(n / 1024)} KB` : `${n} B`);
const browserName = (b: string) => (b === 'safari' ? 'Safari' : 'your browser');

/** Settings > Local data: what the browser keeps for a guest, how safe and how full it is, and the backup and delete buttons. */
export function LocalDataPanel() {
  const info = useLocalStorageInfo();
  const isGuest = useIsGuest();
  const canRegister = useRegistrationOpen();
  const needInvite = useNeedInvite();
  const [saved, setSaved] = useState<string | null | undefined>(undefined);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  useEffect(() => {
    void refreshStorageInfo();
    void countLocal(dexieStore).then((c) => setSaved(describeCounts(c)));
  }, [info.used]);

  const pct = Math.round(usedRatio(info) * 100);
  const isPrivate = info.browser === 'private';
  const pill = isPrivate
    ? { ok: false, text: 'Deleted when this window closes' }
    : info.persisted ? { ok: true, text: 'Protected' } : { ok: false, text: 'Not protected' };
  const why = isPrivate ? 'This is a private window. The browser deletes everything when you close it.'
    : info.persisted ? "The browser won't delete it to free up disk space."
    : `The browser may delete it when your disk runs low on space.${info.browser === 'safari' ? ' Safari also deletes it after 7 days without a visit.' : ''}`;
  const protect = async () => {
    if (await askPersist()) useToastStore.getState().addToast('success', "The browser won't delete your work to free up space.", undefined, 'Protected');
    else useToastStore.getState().addToast('warning', 'The browser said no for now. It decides from how often you use reqSpace.', undefined, 'Not protected');
  };
  const row = 'flex items-start justify-between gap-3';
  const desc = 'block text-xs text-text-muted mt-0.5';

  return (
    <div className="space-y-6" data-testid="local-data-panel">
      <p className="text-sm text-text-muted">What reqSpace keeps in {isPrivate ? 'this private window' : `this browser (${browserName(info.browser)})`} on this device. Nothing here is sent to the server.</p>

      <section className="space-y-3">
        <h3 className="text-sm font-semibold">Storage</h3>
        <div className="border border-border rounded-lg p-3 space-y-4">
          <div className={row}>
            <div>
              <b className="text-sm">Protection</b>
              <span className={desc}>{why}</span>
              {!info.persisted && !isPrivate && <button type="button" data-testid="storage-protect-retry" onClick={protect} className="text-xs text-primary-strong dark:text-primary hover:underline mt-1">Ask the browser to protect it</button>}
            </div>
            <span data-testid="storage-status" className={`inline-flex items-center gap-1 text-xs font-medium whitespace-nowrap rounded-full px-2 py-0.5 ${pill.ok ? 'bg-success-subtle text-success' : 'bg-warning-subtle text-warning'}`}>
              {pill.ok ? <CircleCheck className="w-3.5 h-3.5" aria-hidden="true" /> : <TriangleAlert className="w-3.5 h-3.5" aria-hidden="true" />} {pill.text}
            </span>
          </div>
          <div>
            <div className={row}>
              <b className="text-sm">Space used</b>
              <span className="text-xs text-text-muted" data-testid="storage-used">{(info.used / MB).toFixed(1)} MB of about {fmtSize(info.quota)}</span>
            </div>
            <div role="meter" aria-label="Space used" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} className="mt-1.5 h-1.5 rounded bg-hover overflow-hidden">
              <i className={`block h-full ${pct >= 90 ? 'bg-danger' : pct >= 75 ? 'bg-warning' : 'bg-primary'}`} style={{ width: `${Math.max(pct, 1)}%` }} />
            </div>
            {pct >= 90 && <span className="block text-xs text-danger mt-1">Almost full. Export a backup, then clear old history, or save to an account.</span>}
          </div>
          <div>
            <b className="text-sm">What's saved</b>
            <span className={desc} data-testid="storage-contents">{saved === undefined ? '' : saved ? `${saved}, plus global variables and settings.` : 'Nothing yet.'}</span>
          </div>
        </div>
      </section>

      <section className="space-y-3">
        <h3 className="text-sm font-semibold">Backup</h3>
        <div className="border border-border rounded-lg p-3 space-y-4">
          <div className={row}>
            <div><b className="text-sm">Export everything</b><span className={desc}>One file with all collections, environments, global variables, history and settings.</span></div>
            <Button size="sm" variant="secondary" data-testid="export-everything" onClick={exportEverything}><Download className="w-3.5 h-3.5" aria-hidden="true" /> Export everything</Button>
          </div>
          {isGuest && <div className={row}>
            <div><b className="text-sm">Import a backup</b><span className={desc}>Adds what's in the file. Nothing here is replaced.</span></div>
            <Button size="sm" variant="secondary" data-testid="import-backup" onClick={() => file.current?.click()}><Upload className="w-3.5 h-3.5" aria-hidden="true" /> Import a backup…</Button>
            <input ref={file} type="file" accept="application/json,.json" hidden data-testid="import-backup-file" aria-label="Backup file"
              onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void importBackupFile(f); }} />
          </div>}
        </div>
      </section>

      <section className="space-y-3">
        <h3 className="text-sm font-semibold">{isGuest ? 'Keep it safe' : 'Move it'}</h3>
        <div className="border border-border rounded-lg p-3">
          <div className={row}>
            <div>
              <b className="text-sm">{isGuest ? 'Save to an account' : 'Move to a workspace'}</b>
              <span className={desc}>{isGuest ? (canRegister ? "Create an account and your work moves there. Then it's on every device where you sign in." : needInvite) : "Add it to one of your workspaces. Then it's on every device where you sign in."}</span>
            </div>
            <Button size="sm" data-testid="local-move" onClick={() => (isGuest ? window.location.assign(canRegister ? '/register' : '/login') : openMove('later'))}>{isGuest ? (canRegister ? 'Save to account' : 'Sign in') : 'Move…'}</Button>
          </div>
        </div>
      </section>

      <section className="space-y-3">
        <h3 className="text-sm font-semibold">Delete</h3>
        <div className="border border-border rounded-lg p-3">
          <div className={row}>
            <div><b className="text-sm">Delete local data</b><span className={desc}>Deletes everything reqSpace saved in this browser. Use it before you leave a shared computer.</span></div>
            <Button size="sm" variant="secondary" className="text-danger" data-testid="delete-local" onClick={() => setConfirmDelete(true)}><Trash2 className="w-3.5 h-3.5" aria-hidden="true" /> Delete local data</Button>
          </div>
        </div>
      </section>

      {confirmDelete && (
        <ModalOverlay z="z-[200]" onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); setConfirmDelete(false); } }}>
          <DialogPanel role="dialog" aria-modal="true" aria-labelledby="delete-local-title" data-testid="delete-local-confirm" className="max-w-sm p-5">
            <h2 id="delete-local-title" className="flex items-center gap-2 text-lg font-semibold"><TriangleAlert className="w-4 h-4 text-warning" aria-hidden="true" /> Delete local data?</h2>
            <p className="mt-3 text-sm">This deletes from this browser: {saved ? `${saved}, ` : ''}your global variables and your settings.</p>
            <p className="mt-2 text-sm font-semibold">It isn't in any account, so it can't be brought back.</p>
            <div className="mt-5 flex justify-end gap-2">
              <Button variant="ghost" autoFocus data-testid="delete-local-cancel" onClick={() => setConfirmDelete(false)}>Cancel</Button>
              <Button variant="secondary" data-testid="delete-local-export" onClick={exportEverything}><Download className="w-3.5 h-3.5" aria-hidden="true" /> Export first</Button>
              <Button variant="danger" data-testid="delete-local-yes" onClick={deleteEverything}>Delete local data</Button>
            </div>
          </DialogPanel>
        </ModalOverlay>
      )}
    </div>
  );
}
