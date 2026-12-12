import { dexieStore } from '../localBackend/db';
import { createBackup, restoreBackup, countLocal, describeCounts, deleteLocalData, BackupError } from '../localBackend/backup';
import { LOCAL_WORKSPACE_ID } from '../localBackend/handlers';
import { afterGuestWrite, forgetDismissals, refreshStorageInfo } from '../localBackend/storage';
import { useCollectionStore } from '../store/collectionStore';
import { useEnvironmentStore } from '../store/environmentStore';
import { useSnapshotStore } from '../store/snapshotStore';
import { useSettingsStore } from '../store/settingsStore';
import { useRequestStore } from '../store/requestStore';
import { useToastStore } from '../store/toastStore';
import { notifyHistoryUpdated } from './historySync';
import api from '../api/axios';

/** What the guest's screen shows is read again from the local database (after an import, or a change in another tab). */
export function refreshGuestData() {
  const ws = LOCAL_WORKSPACE_ID;
  void useCollectionStore.getState().loadWorkspace(ws);
  void useEnvironmentStore.getState().fetchEnvironments(ws);
  void useEnvironmentStore.getState().fetchUserProfileVariables();
  void useSnapshotStore.getState().load(ws);
  void api.get('/auth/settings').then((res) => useSettingsStore.getState().setSettings(res.data)).catch(() => {});
  notifyHistoryUpdated();
  void refreshStorageInfo();
}

const toast = useToastStore.getState;
const FLASH = 'reqspace-local-flash';

/** "Export everything": one file with all collections, environments, global variables, history and settings. */
export async function exportEverything() {
  try {
    const backup = await createBackup(dexieStore);
    const name = `reqspace-backup-${new Date().toISOString().slice(0, 10)}.json`;
    const url = URL.createObjectURL(new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    const what = describeCounts(await countLocal(dexieStore));
    toast().addToast('success', `${name}: ${what ? what + ', ' : ''}global variables and settings.`, undefined, 'Backup downloaded');
  } catch {
    toast().addToast('error', 'Could not read your local data.', undefined, 'Backup failed');
  }
}

/** "Import a backup": adds what is in the file; nothing already here is replaced. */
export async function importBackupFile(file: File) {
  try {
    const added = await restoreBackup(dexieStore, JSON.parse(await file.text()));
    afterGuestWrite();
    refreshGuestData();
    toast().addToast('success', `Added ${describeCounts(added) ?? 'the global variables and settings'}. Nothing was replaced.`, undefined, 'Backup imported');
  } catch (err) {
    toast().addToast('error', err instanceof BackupError ? err.message : 'This file could not be read as a reqSpace backup.', undefined, 'Backup not imported');
  }
}

/** "Delete local data": everything the browser holds for reqSpace's guest work. The page reloads clean and says so. */
export async function deleteEverything() {
  await deleteLocalData(dexieStore);
  forgetDismissals();
  afterGuestWrite();
  useRequestStore.setState({ tabs: [], activeTabId: null, activeRequest: null });
  try { sessionStorage.setItem(FLASH, 'deleted'); } catch { /* the toast is a courtesy */ }
  window.location.reload();
}

/** Called once when the app opens: the message that belongs to the reload above (or to a sign-out that came back here). */
export function showLocalFlash() {
  try {
    const flash = sessionStorage.getItem(FLASH);
    if (flash !== 'deleted' && flash !== 'signed-out') return;
    sessionStorage.removeItem(FLASH);
    if (flash === 'deleted') { toast().addToast('success', 'This browser no longer has any reqSpace work.', undefined, 'Local data deleted'); return; }
    void countLocal(dexieStore).then((c) => toast().addToast('info', c.collections + c.requests + c.environments + c.history > 0
      ? "You're back in the local workspace, with the work you kept in this browser."
      : "You're in an empty local workspace. Anything you make is saved in this browser.", undefined, 'Signed out'));
  } catch { /* nothing to show */ }
}
