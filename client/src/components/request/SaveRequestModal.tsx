import { useEscape } from '../../hooks/useEscape';
import React, { useState, useEffect, useRef } from 'react';
import { X, Folder as FolderIcon, FolderPlus, Plus } from 'lucide-react';
import { useAuthStore } from '../../store/authStore';
import { saveErrorText } from '../../utils/apiError';
import { useToastStore } from '../../store/toastStore';
import { useCollectionStore } from '../../store/collectionStore';
import { useRequestStore } from '../../store/requestStore';
import { toRequestPayload } from '../../utils/requestPayload';
import { waitForUploads } from '../../store/fileStore';
import { ModalOverlay } from '../common/ModalOverlay';
import { Button } from '../ui/Button';

export const SaveRequestModal = ({ onClose, onSaved }: { onClose: () => void; onSaved?: () => void }) => {
  const { collections, foldersByCollection, openCollection, loadCollectionChildren, loadFolderChildren, createCollection, createFolder, applyRequestUpserted } = useCollectionStore();
  const { activeWorkspace } = useAuthStore();
  const [creating, setCreating] = useState<null | 'collection' | 'folder'>(null);
  // The new collection or folder is on its way: saving now would put the request where it was selected before.
  const [createPending, setCreatePending] = useState(false);
  const [newName, setNewName] = useState('');
  const { activeRequest, setActiveRequest, markSaved } = useRequestStore();
  // A guest's first Save, with no collection yet: no dialog, "My requests" is made and the request goes in it.
  const myRequests = useAuthStore(s => !!s.user?.isGuest) && collections.length === 0;

  const [name, setName] = useState(activeRequest?.name || 'New request');
  const [selectedLocation, setSelectedLocation] = useState<{ type: 'collection' | 'folder', id: string } | null>(null);
  // Only collections the user has picked show their folders (and have them loaded): with hundreds of
  // collections, rendering and fetching every folder tree made this dialog slow to open.
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const expand = (collectionId: string) => setExpanded(prev => (prev.has(collectionId) ? prev : new Set(prev).add(collectionId)));
  const [loading, setLoading] = useState(false);
  // A ref, not just `loading`: a fast double click fires twice before the
  // re-render that would disable the button, and would create two requests.
  const savingRef = useRef(false);

  useEffect(() => {
    // The ref, not the effect, makes this run once: React's StrictMode runs a mount effect twice in development.
    if (!myRequests || !activeRequest || !activeWorkspace || savingRef.current) return;
    savingRef.current = true;
    void (async () => {
      try {
        const { default: api } = await import('../../api/axios');
        await waitForUploads();
        const { data } = await api.post(`/workspaces/${activeWorkspace._id}/my-requests`, toRequestPayload(activeRequest));
        useCollectionStore.setState((st) => ({
          collections: [...st.collections, data.collection],
          foldersByCollection: { ...st.foldersByCollection, [data.collection._id]: [] },
          requestsByFolder: { ...st.requestsByFolder, [data.collection._id]: [] },
        }));
        applySaved(data.request, data.collection._id);
        useToastStore.getState().addToast('success', 'We made this collection for your requests.', {
          label: 'Rename it', testId: 'toast-rename-col',
          run: () => window.dispatchEvent(new CustomEvent('rename-collection', { detail: { id: data.collection._id } })),
        }, 'Saved in “My requests”');
      } catch (err) {
        console.error('Failed to save request', err);
        useToastStore.getState().addToast('error', 'Failed to save request');
        onClose();
      }
    })();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    // Preselect where the request (or the one this is a copy of) lives; otherwise nothing, so Enter cannot
    // save into a collection the user never chose.
    if (collections.length > 0 && !selectedLocation) {
      const colId = activeRequest?.collectionId ?? activeRequest?.copyFromCollectionId;
      const folderId = activeRequest?.collectionId ? activeRequest.folderId : activeRequest?.copyFromFolderId;
      const home = collections.find(c => c._id === colId);
      if (!home) return;
      setSelectedLocation(folderId ? { type: 'folder', id: folderId } : { type: 'collection', id: home._id });
      expand(home._id);
    }
  }, [collections]);

  useEscape(onClose);

  useEffect(() => {
    expanded.forEach(id => { loadCollectionChildren(id); });
  }, [expanded]);

  const findCollectionOfFolder = (folderId: string) => {
    for (const fols of Object.values(foldersByCollection)) {
      if (Array.isArray(fols)) {
        const found = fols.find(f => f._id === folderId);
        if (found) return found.collectionId;
      }
    }
    return '';
  };

  const handleCreate = async () => {
    const n = newName.trim();
    if (!n || !creating || createPending) return;
    setCreatePending(true);
    try {
      if (creating === 'collection') {
        if (!activeWorkspace) { useToastStore.getState().addToast('error', 'No workspace selected'); return; }
        const col = await createCollection(activeWorkspace._id, n);
        setSelectedLocation({ type: 'collection', id: col._id });
        expand(col._id);
      } else if (selectedLocation) {
        const colId = selectedLocation.type === 'collection' ? selectedLocation.id : findCollectionOfFolder(selectedLocation.id);
        const parent = selectedLocation.type === 'folder' ? selectedLocation.id : undefined;
        const folder = await createFolder(colId, n, parent);
        setSelectedLocation({ type: 'folder', id: folder._id });
      }
      setCreating(null);
      setNewName('');
    } catch (err) {
      console.error(err);
      useToastStore.getState().addToast('error', 'Failed to create ' + creating);
    } finally {
      setCreatePending(false);
    }
  };

  // Recursively build tree for rendering
  const renderTree = (collectionId: string, parentFolderId: string | null = null, depth = 0) => {
    const folders = foldersByCollection[parentFolderId || collectionId];
    const currentFolders = Array.isArray(folders) ? folders : [];

    return currentFolders.map(folder => (
      <React.Fragment key={folder._id}>
        <button
          type="button"
          aria-pressed={selectedLocation?.type === 'folder' && selectedLocation.id === folder._id}
          className={`flex w-full items-center px-2 py-1.5 cursor-pointer text-left text-sm focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus ${selectedLocation?.type === 'folder' && selectedLocation.id === folder._id ? 'bg-primary/20 text-primary-strong dark:text-primary' : 'text-text hover:bg-border'}`}
          style={{ paddingLeft: `${(depth + 1) * 1.5}rem` }}
          onClick={() => { setSelectedLocation({ type: 'folder', id: folder._id }); if (folder.collectionId) loadFolderChildren(folder.collectionId, folder._id); }}
        >
          <FolderIcon size={14} className="mr-2 shrink-0" aria-hidden="true" />
          <span dir="auto" className="truncate" title={folder.name}>{folder.name}</span>
        </button>
        {renderTree(collectionId, folder._id, depth + 1)}
      </React.Fragment>
    ));
  };

  // Shows the saved request in its tab and in the tree, then closes the dialog.
  const applySaved = (savedRequest: any, collectionId: string) => {
    if (!activeRequest) return;
    // Update active request with the saved version. Keeping the original
    // tabId is what makes this an in-place update — setActiveRequest falls
    // back to matching by _id when tabId is missing, and this request had
    // no _id yet (it was unsaved), so omitting it opened a second,
    // duplicate tab and left the original tab behind still marked dirty.
    setActiveRequest({
      tabId: activeRequest.tabId,
      tabType: activeRequest.tabType,
      connection: activeRequest.connection,
      settings: savedRequest.settings ?? activeRequest.settings,
      _id: savedRequest._id,
      collectionId: savedRequest.collectionId,
      folderId: savedRequest.folderId || null,
      name: savedRequest.name,
      method: savedRequest.method || 'GET',
      url: activeRequest.url || '',
      params: activeRequest.params || [],
      headers: activeRequest.headers || [],
      auth: activeRequest.auth || { type: 'none' },
      body: activeRequest.body || { mode: 'none' },
      preRequestScript: activeRequest.preRequestScript,
      testScript: activeRequest.testScript,
      updatedAt: savedRequest.updatedAt,
      version: savedRequest.version,
      updatedBy: savedRequest.updatedBy ?? null,
      updatedBySession: savedRequest.updatedBySession ?? null,
    });
    
    applyRequestUpserted(savedRequest);
    openCollection(collectionId);

    // The server's own 'request:created' broadcast (sent to every socket in
    // the workspace, including this one) lands in requestsByFolder via
    // applyRequestUpserted — no need to duplicate that here.
    markSaved();
    onSaved?.();
    onClose();
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || !selectedLocation || !activeRequest || savingRef.current || createPending) return;

    savingRef.current = true;
    setLoading(true);
    try {
      let collectionId = '';
      let folderId: string | undefined = undefined;

      if (selectedLocation.type === 'collection') {
        collectionId = selectedLocation.id;
      } else {
        folderId = selectedLocation.id;
        collectionId = findCollectionOfFolder(folderId);
      }
      
      const { default: api } = await import('../../api/axios');
      await waitForUploads();
      
      // Every request field, scripts included — Save As used to drop the
      // pre-request and test scripts, so they vanished on the next reload.
      const payload: Record<string, any> = {
        ...toRequestPayload({ ...activeRequest, name }),
        folderId: folderId || null
      };

      const res = await api.post(`/collections/${collectionId}/requests`, payload);
      const savedRequest = res.data;
      
      applySaved(savedRequest, collectionId);
    } catch (err) {
      console.error('Failed to save request', err);
      useToastStore.getState().addToast('error', saveErrorText(err));
    } finally {
      savingRef.current = false;
      setLoading(false);
    }
  };

  if (myRequests) return null;

  return (
    <ModalOverlay>
      <div role="dialog" aria-modal="true" aria-labelledby="save-req-title" className="bg-surface border border-border rounded-lg shadow-xl w-full max-w-md overflow-hidden flex flex-col max-h-[min(500px,90vh)]">
        <div className="flex items-center justify-between p-4 border-b border-border">
          <h2 id="save-req-title" className="text-lg font-semibold text-text">Save request</h2>
          <button type="button" onClick={onClose} aria-label="Close" className="text-text-muted hover:text-text transition-colors rounded focus-visible:ring-2 focus-visible:ring-focus">
            <X size={20} aria-hidden="true" />
          </button>
        </div>
        
        <form onSubmit={handleSave} className="flex flex-col flex-1 overflow-hidden">
          <div className="p-4 border-b border-border">
            <label htmlFor="save-req-name" className="block text-sm font-medium text-text-muted mb-1">Request name</label>
            <input
              type="text"
              id="save-req-name"
              data-testid="save-req-name-input" dir="auto"
              autoComplete="off"
              className="w-full h-9 px-2 text-sm border border-border rounded bg-transparent text-text focus:border-focus outline-none"
              placeholder="Request name…"
              value={name}
              onChange={(e) => setName(e.target.value)}
              autoFocus
            />
          </div>
          
          <div className="p-4 flex-1 overflow-y-auto">
            <div className="flex items-center justify-between mb-2">
              <span id="save-req-dest" className="block text-sm font-medium text-text-muted">Save to…</span>
              <div className="flex gap-1">
                <Button variant="secondary" size="sm" data-testid="save-req-new-collection" onClick={() => { setCreating('collection'); setNewName(''); }}><Plus size={12} /> New collection</Button>
                <Button variant="secondary" size="sm" data-testid="save-req-new-folder" disabled={!selectedLocation} onClick={() => { setCreating('folder'); setNewName(''); }}><FolderPlus size={12} /> New folder</Button>
              </div>
            </div>
            {creating && (
              <div className="flex gap-2 mb-2">
                <input
                  autoFocus
                  data-testid="save-req-new-name" dir="auto"
                  aria-label={creating === 'collection' ? 'Collection name' : 'Folder name'}
                  className="flex-1 p-1.5 border border-border rounded bg-transparent text-text text-sm outline-none focus:border-focus"
                  placeholder={creating === 'collection' ? 'Collection name' : 'Folder name'}
                  value={newName}
                  onChange={e => setNewName(e.target.value)}
                  onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); handleCreate(); } else if (e.key === 'Escape') { e.preventDefault(); setCreating(null); } }}
                />
                <Button size="sm" disabled={createPending} onClick={handleCreate}>Create</Button>
                <Button variant="secondary" size="sm" onClick={() => setCreating(null)}>Cancel</Button>
              </div>
            )}
            <div className="border border-border rounded-md overflow-hidden">
              {collections.length === 0 ? (
                <div className="p-4 text-center text-text-muted text-sm">No collections found.</div>
              ) : (
                collections.map(collection => (
                  <div key={collection._id} className="border-b border-border last:border-b-0">
                    <button
                      type="button"
                      aria-pressed={selectedLocation?.type === 'collection' && selectedLocation.id === collection._id}
                      className={`flex w-full items-center px-2 py-2 cursor-pointer text-left text-sm font-medium focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus ${selectedLocation?.type === 'collection' && selectedLocation.id === collection._id ? 'bg-primary/20 text-primary-strong dark:text-primary' : 'text-text hover:bg-border'}`}
                      onClick={() => { setSelectedLocation({ type: 'collection', id: collection._id }); expand(collection._id); }}
                    >
                      <FolderIcon size={14} className="mr-2 shrink-0" aria-hidden="true" />
                      <span dir="auto" className="truncate" title={collection.name}>{collection.name}</span>
                    </button>
                    {expanded.has(collection._id) && renderTree(collection._id)}
                  </div>
                ))
              )}
            </div>
          </div>

          <div className="p-4 border-t border-border flex justify-end items-center gap-2">
            {!selectedLocation && collections.length > 0 && <span data-testid="save-req-choose-hint" className="mr-auto text-xs text-text-muted">Choose a collection or folder.</span>}
            <Button variant="secondary" onClick={onClose}>
              Cancel
            </Button>
            <Button
              type="submit"
              data-testid="save-req-submit-btn"
              disabled={!name.trim() || !selectedLocation || loading || createPending}
            >
              {loading ? 'Saving…' : 'Save'}
            </Button>
          </div>
        </form>
      </div>
    </ModalOverlay>
  );
};
