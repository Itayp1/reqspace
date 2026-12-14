import { useCallback, useEffect, useState } from 'react';
import { Folder, Layers, FileText, Trash2, X } from 'lucide-react';
import api from '../../api/axios';
import { useToastStore } from '../../store/toastStore';
import { useCollectionStore } from '../../store/collectionStore';
import { useEscape } from '../../hooks/useEscape';
import { ModalOverlay } from '../common/ModalOverlay';
import ConfirmModal from '../common/ConfirmModal';
import { DialogPanel } from '../ui/Dialog';
import { Button, IconButton } from '../ui/Button';

interface Entry {
  _id: string;
  itemType: 'collection' | 'folder' | 'request';
  name: string;
  collectionId: string;
  location: string;
  requestCount: number;
  deletedByName: string;
  deletedAt: string;
}

const ICONS = { collection: Layers, folder: Folder, request: FileText };

export default function RecycleBinModal({ workspaceId, canRestore, canPurge, onClose }: {
  workspaceId: string; canRestore: boolean; canPurge: boolean; onClose: () => void;
}) {
  const [entries, setEntries] = useState<Entry[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  /** The entry to delete for good, or 'all'. */
  const [confirm, setConfirm] = useState<Entry | 'all' | null>(null);
  const toast = useToastStore((s) => s.addToast);
  const base = `/workspaces/${workspaceId}/trash`;
  useEscape(confirm ? undefined : onClose);

  const load = useCallback(() => {
    setFailed(false);
    return api.get(base).then((r) => setEntries(r.data)).catch(() => setFailed(true));
  }, [base]);
  useEffect(() => { void load(); }, [load]);
  // A delete or restore by anyone (SocketSync) shows here while the bin is open.
  useEffect(() => {
    const onChange = () => { void load(); };
    window.addEventListener('trash-changed', onChange);
    return () => window.removeEventListener('trash-changed', onChange);
  }, [load]);

  const run = async (action: () => Promise<unknown>, done: string, error: string) => {
    setBusy(true);
    try {
      await action();
      toast('success', done);
    } catch (e: any) {
      toast('error', e?.response?.data?.message || error);
    }
    await load();
    setBusy(false);
  };

  const restore = (entry: Entry) => run(async () => {
    await api.post(`${base}/${entry._id}/restore`);
    const store = useCollectionStore.getState();
    await store.loadWorkspace(workspaceId);
    await store.refreshCollectionChildren(entry.collectionId);
  }, `Restored "${entry.name}"`, `Can't restore "${entry.name}"`);

  const purge = (target: Entry | 'all') => {
    setConfirm(null);
    void (target === 'all'
      ? run(() => api.delete(base), 'Recycle bin emptied', 'Could not empty the recycle bin')
      : run(() => api.delete(`${base}/${target._id}`), `"${target.name}" deleted permanently`, `Could not delete "${target.name}"`));
  };

  return (
    <ModalOverlay onClick={onClose}>
      <DialogPanel role="dialog" aria-modal="true" aria-labelledby="recycle-bin-title" className="max-w-3xl max-h-[80vh]" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between px-5 py-3 border-b border-border">
          <h2 id="recycle-bin-title" className="text-base font-semibold">Recycle bin</h2>
          <IconButton size="sm" aria-label="Close" title="Close" onClick={onClose}><X className="w-4 h-4" aria-hidden="true" /></IconButton>
        </div>
        <p className="px-5 py-2 text-xs text-text-muted">
          The last 100 deletions in this workspace are kept. A folder or collection comes back with everything inside. Public share links are not restored.
          {!canRestore && ' Ask an editor to restore something.'}
        </p>
        <div className="flex-1 overflow-y-auto min-h-0 px-5">
          {failed ? (
            <div className="py-8 text-center text-sm">
              <p className="mb-3">Could not load the recycle bin</p>
              <Button variant="secondary" onClick={() => void load()}>Try again</Button>
            </div>
          ) : !entries ? (
            <p className="py-8 text-center text-sm text-text-muted">Loading…</p>
          ) : !entries.length ? (
            <p className="py-8 text-center text-sm text-text-muted">The recycle bin is empty</p>
          ) : (
            <ul className="divide-y divide-border">
              {entries.map((e) => {
                const Icon = ICONS[e.itemType];
                return (
                  <li key={e._id} data-testid="trash-entry" className="flex items-center gap-3 py-2">
                    <Icon className="w-4 h-4 shrink-0 text-text-muted" aria-label={e.itemType} />
                    <div className="min-w-0 flex-1">
                      <div className="text-sm font-medium truncate" dir="auto">{e.name}</div>
                      <div className="text-xs text-text-muted truncate">
                        {e.location && <>From <bdi>{e.location}</bdi> · </>}
                        {e.itemType !== 'request' && <>{e.requestCount} request{e.requestCount === 1 ? '' : 's'} · </>}
                        Deleted by <bdi>{e.deletedByName}</bdi> · {new Date(e.deletedAt).toLocaleString()}
                      </div>
                    </div>
                    {canRestore && <Button variant="secondary" disabled={busy} aria-label={`Restore ${e.name}`} onClick={() => void restore(e)}>Restore</Button>}
                    {canPurge && (
                      <IconButton size="sm" disabled={busy} className="text-text-muted hover:text-danger" aria-label={`Delete ${e.name} permanently`} title="Delete permanently" onClick={() => setConfirm(e)}>
                        <Trash2 className="w-4 h-4" aria-hidden="true" />
                      </IconButton>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
        <div className="flex justify-between gap-3 px-5 py-3 border-t border-border">
          <div>{canPurge && !!entries?.length && <Button variant="secondary" className="text-danger" disabled={busy} onClick={() => setConfirm('all')}>Empty recycle bin</Button>}</div>
          <Button variant="secondary" onClick={onClose}>Close</Button>
        </div>
      </DialogPanel>
      {confirm && (
        <ConfirmModal
          title={confirm === 'all' ? 'Empty recycle bin' : 'Delete permanently'}
          confirmLabel={confirm === 'all' ? 'Empty recycle bin' : 'Delete permanently'}
          enterConfirms={false}
          message={confirm === 'all'
            ? `Permanently delete all ${entries?.length ?? 0} items in the recycle bin? This can't be undone.`
            : <>Delete "<bdi className="font-semibold text-text">{confirm.name}</bdi>" permanently? This can't be undone.</>}
          onConfirm={() => purge(confirm)}
          onCancel={() => setConfirm(null)}
        />
      )}
    </ModalOverlay>
  );
}
