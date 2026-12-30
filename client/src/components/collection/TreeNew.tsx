import { useEffect, useRef, useState } from 'react';
import { FilePlus, Folder as FolderIcon, FolderPlus } from 'lucide-react';
import { useCollectionStore, useLoadedTree, placePath } from '../../store/collectionStore';
import type { Collection, Folder } from '../../store/collectionStore';
import { useRequestStore } from '../../store/requestStore';
import { useAuthStore } from '../../store/authStore';
import { useToastStore } from '../../store/toastStore';
import { canEditCollection } from '../../utils/collectionAccess';
import { InlineCreateRow } from '../common/InlineNameInput';
import { Menu } from '../common/Menu';

/** The place the open request last gave, per workspace: a tab with no place of its own (a new one) does not move the target. */
const fromTab: Record<string, string> = {};

/** A press on a tree row makes that place (a request: its folder or collection) the one new items go into. */
export function noteChosenPlace(target: EventTarget) {
  const id = (target as HTMLElement).closest?.('[data-node-id]')?.getAttribute('data-node-id');
  const ws = useAuthStore.getState().activeWorkspace?._id;
  if (!id || !ws) return;
  const request = Object.values(useCollectionStore.getState().requestsByFolder)
    .flatMap((list) => (Array.isArray(list) ? list : [])).find((r: any) => r._id === id) as { folderId?: string | null; collectionId: string } | undefined;
  useCollectionStore.getState().choosePlace(ws, request ? request.folderId || request.collectionId : id);
}

type Place = { collectionId: string; folderId: string | null };
const BUTTON = 'flex-1 min-w-0 inline-flex items-center justify-center gap-1.5 h-8 max-md:h-11 pointer-coarse:h-11 rounded border border-border text-xs font-semibold text-primary-strong dark:text-primary hover:bg-hover';

/** "New request / New folder" at the end of the tree, kept in view (UX-E3, tree-new-item-prototype.html option C).
 *  `collections` are all of them in the order shown; `onCreated` reveals the new row. */
export function TreeNew({ collections, onCreated }: { collections: Collection[]; onCreated: (id: string, place: Place) => void }) {
  const ws = useAuthStore((s) => s.activeWorkspace);
  const chosen = useCollectionStore((s) => (ws ? s.chosenPlaces[ws._id] : undefined));
  const active = useRequestStore((s) => s.activeRequest);
  const { folders } = useLoadedTree();
  const [creating, setCreating] = useState<{ kind: 'request' | 'folder'; place: Place | null } | null>(null);
  const [menuAt, setMenuAt] = useState<HTMLElement | null>(null);
  const requestButton = useRef<HTMLButtonElement>(null);
  const folderButton = useRef<HTMLButtonElement>(null);

  const editable = collections.filter((c) => canEditCollection(c._id));
  const find = (id?: string | null): Place | null => {
    if (!id) return null;
    if (editable.some((c) => c._id === id)) return { collectionId: id, folderId: null };
    const f = folders.find((x) => x._id === id);
    return f && editable.some((c) => c._id === f.collectionId) ? { collectionId: f.collectionId, folderId: f._id } : null;
  };
  const activeCollection = active?.collectionId;
  const tabPlace = find(active?.folderId) ?? find(activeCollection);
  const tabId = tabPlace ? tabPlace.folderId ?? tabPlace.collectionId : null;
  if (ws && tabId) fromTab[ws._id] = tabId;
  const place = find(chosen) ?? tabPlace ?? find(ws && fromTab[ws._id]) ?? find(editable[0]?._id);
  // The folder of the open request may not be loaded yet.
  useEffect(() => { if (active?.folderId && activeCollection) void useCollectionStore.getState().loadCollectionChildren(activeCollection); }, [active?.folderId, activeCollection]);

  if (!ws || (editable.length === 0 && !(collections.length === 0 && ['owner', 'editor'].includes(ws.myRole)))) return null;
  const pathOf = (p: Place | null) => (p ? placePath(p.collectionId, p.folderId) : 'a new collection “My requests”');
  const where = pathOf(place);

  const make = async (name: string) => {
    const store = useCollectionStore.getState();
    let target = creating!.place;
    if (!target) {
      const col = await store.createCollection(ws._id, 'My requests');
      target = { collectionId: col._id, folderId: null };
      // If the item itself fails now, the next try goes into the collection just made.
      setCreating({ kind: creating!.kind, place: target });
      useToastStore.getState().addToast('success', 'There was no collection yet, so “My requests” was made for it.', {
        label: 'Rename it', testId: 'toast-rename-col',
        run: () => window.dispatchEvent(new CustomEvent('rename-collection', { detail: { id: col._id } })),
      }, 'Created in “My requests”');
    }
    const made = creating!.kind === 'request'
      ? await store.createRequest(target.collectionId, name, target.folderId ?? undefined)
      : await store.createFolder(target.collectionId, name, target.folderId ?? undefined);
    // A new folder becomes the place, so "New request" next fills it.
    store.choosePlace(ws._id, creating!.kind === 'folder' ? made._id : target!.folderId ?? target!.collectionId);
    onCreated(made._id, target);
  };

  const openWhere = (button: HTMLElement) => {
    editable.forEach((c) => void useCollectionStore.getState().loadCollectionChildren(c._id));
    setMenuAt(button);
  };
  const choose = (id: string) => useCollectionStore.getState().choosePlace(ws._id, id);
  const current = place ? place.folderId ?? place.collectionId : null;
  const option = (id: string, name: string, indent: number) => ({ label: name, indent, checked: id === current, testId: `where-opt-${id}`, onClick: () => choose(id) });
  const under = (collectionId: string, parent: string | null, depth: number): ReturnType<typeof option>[] =>
    (folders as Folder[]).filter((f) => f.collectionId === collectionId && (f.parentFolderId || null) === parent)
      .flatMap((f) => [option(f._id, f.name, depth), ...under(collectionId, f._id, depth + 1)]);

  return (
    <div data-testid="tree-new" className="sticky -bottom-2 -mx-2 px-2 py-2 bg-surface border-t border-border">
      {creating ? (
        <div onKeyDownCapture={(e) => { if (e.key === 'Escape') { const b = creating.kind === 'folder' ? folderButton : requestButton; setTimeout(() => b.current?.focus()); } }}>
          <InlineCreateRow testId="tree-new-input" icon={creating.kind === 'folder' ? <FolderIcon size={13} aria-hidden="true" /> : <FilePlus size={13} aria-hidden="true" />}
            label={creating.kind === 'folder' ? 'Folder name' : 'Request name'} onCreate={make} onDone={() => setCreating(null)} />
          <p data-testid="tree-new-caption" dir="auto" className="mt-1 text-xs text-text-muted truncate">in {pathOf(creating.place)}</p>
        </div>
      ) : (
        <div role="group" aria-label="Add to the tree">
          <div className="flex gap-1">
            <button ref={requestButton} type="button" data-testid="tree-new-request" aria-label={`New request in ${where}`} className={BUTTON}
              onClick={() => setCreating({ kind: 'request', place })}><FilePlus size={14} aria-hidden="true" /> New request</button>
            <button ref={folderButton} type="button" data-testid="tree-new-folder" aria-label={`New folder in ${where}`} className={BUTTON}
              onClick={() => setCreating({ kind: 'folder', place })}><FolderPlus size={14} aria-hidden="true" /> New folder</button>
          </div>
          <button type="button" data-testid="tree-new-where" aria-haspopup="menu" aria-expanded={!!menuAt} aria-label={`New items go into ${where}. Change`}
            disabled={!place} onClick={(e) => openWhere(e.currentTarget)}
            className="mt-1 w-full flex items-center gap-1.5 h-8 max-md:h-11 pointer-coarse:h-11 px-1 text-xs text-text-muted rounded enabled:hover:bg-hover">
            <FolderIcon size={12} className="shrink-0" aria-hidden="true" />
            <span className="shrink-0">Goes into</span>
            <span data-testid="tree-new-caption" dir="auto" className="flex-1 min-w-0 truncate text-left text-text">{where}</span>
            {place && <span className="shrink-0 font-semibold text-primary-strong dark:text-primary">Change</span>}
          </button>
        </div>
      )}
      {menuAt && (
        <Menu at={menuAt} label="New items go into" heading="New items go into" testId="where-menu" onClose={() => setMenuAt(null)}
          items={editable.flatMap((c) => [option(c._id, c.name, 0), ...under(c._id, null, 1)])} />
      )}
    </div>
  );
}
