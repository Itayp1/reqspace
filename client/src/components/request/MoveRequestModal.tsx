import { toastError } from '../../utils/apiError';
import React, { useState, useEffect } from 'react';
import { X, Folder as FolderIcon, ChevronRight, ChevronDown } from 'lucide-react';
import { useCollectionStore, useLoadedTree } from '../../store/collectionStore';
import type { Folder } from '../../store/collectionStore';
import { ModalOverlay } from '../common/ModalOverlay';

interface MoveRequestModalProps {
  /** The request's id, or the folder's when `kind` is 'folder'. */
  requestId: string;
  requestName: string;
  kind?: 'request' | 'folder';
  onClose: () => void;
  /** Called after a successful move (the tree shows and announces the new place). */
  onMoved?: (collectionId: string, folderId: string | null) => void;
}

type Pick = { id: string; type: 'collection' | 'folder' };

// Shared by every row of the dialog (one expanded set, one selection, the current place, the folders that can't be picked).
interface TreeCtx {
  folders: Folder[];
  expanded: Set<string>;
  toggle: (id: string) => void;
  selected: Pick | null;
  /** Selecting a name also expands it (R3-2). */
  select: (p: Pick) => void;
  currentId: string;
  /** The moved folder and its sub-folders: a folder can't go inside itself (R3-1). */
  blocked: (id: string) => boolean;
}

// The chevron: at least 24px on desktop, 44px on touch (R3-2).
const Chevron = ({ name, open, onClick }: { name: string; open: boolean; onClick: () => void }) => (
  <button type="button" aria-label={`${open ? 'Collapse' : 'Expand'} ${name}`} aria-expanded={open} onClick={onClick}
    className="shrink-0 inline-flex items-center justify-center min-w-6 min-h-6 pointer-coarse:min-w-11 pointer-coarse:min-h-11 opacity-70 focus-visible:ring-2 focus-visible:ring-primary rounded">
    {open ? <ChevronDown size={12} aria-hidden="true" /> : <ChevronRight size={12} aria-hidden="true" />}
  </button>
);
const NoChevron = () => <span className="shrink-0 inline-block w-6 pointer-coarse:w-11" />;

const Row = ({ id, type, name, hasChildren, ctx, strong }: { id: string; type: Pick['type']; name: string; hasChildren: boolean; ctx: TreeCtx; strong?: boolean }) => {
  const isSelected = ctx.selected?.id === id;
  const isOpen = ctx.expanded.has(id);
  const disabled = type === 'folder' && ctx.blocked(id);
  return (
    <div className={`flex items-center gap-1 rounded text-sm ${isSelected ? 'bg-primary-strong text-white' : disabled ? 'text-text' : 'hover:bg-border text-text'}`}>
      {hasChildren ? <Chevron name={name} open={isOpen} onClick={() => ctx.toggle(id)} /> : <NoChevron />}
      <button type="button" aria-pressed={isSelected} aria-disabled={disabled || undefined}
        title={disabled ? "A folder can't go inside itself." : undefined}
        onClick={() => { if (!disabled) ctx.select({ id, type }); }}
        className={`flex flex-1 min-w-0 items-center gap-1.5 py-1.5 pr-2 text-left rounded focus-visible:ring-2 focus-visible:ring-primary ${disabled ? 'opacity-50 cursor-not-allowed' : ''}`}>
        <FolderIcon size={13} className="shrink-0" aria-hidden="true" />
        <span className={`truncate ${strong ? 'font-medium' : ''}`}>{name}</span>
        {ctx.currentId === id && <span className={`shrink-0 text-xs ${isSelected ? 'text-white/80' : 'text-text-muted'}`}>(current)</span>}
      </button>
    </div>
  );
};

const FolderTreeNode = ({ folder, ctx }: { folder: Folder; ctx: TreeCtx }) => {
  const childFolders = ctx.folders.filter(f => f.parentFolderId === folder._id);
  return (
    <div>
      <Row id={folder._id} type="folder" name={folder.name} hasChildren={childFolders.length > 0} ctx={ctx} />
      {ctx.expanded.has(folder._id) && childFolders.length > 0 && (
        <div className="ml-4 border-l border-border pl-2">
          {childFolders.map(f => <FolderTreeNode key={f._id} folder={f} ctx={ctx} />)}
        </div>
      )}
    </div>
  );
};

export const MoveRequestModal: React.FC<MoveRequestModalProps> = ({ requestId, requestName, kind = 'request', onClose, onMoved }) => {
  const { collections, moveRequest, moveFolder, openCollection, loadCollectionChildren } = useCollectionStore();
  const { folders, requests } = useLoadedTree();

  // Lazy-loaded tree: make sure every collection's folders are available to pick from.
  useEffect(() => { collections.forEach(c => loadCollectionChildren(c._id)); }, [collections, loadCollectionChildren]);

  // Where the item is now: the dialog opens there, expanded down to it and selected (R3-2).
  const [current] = useState<Pick | null>(() => {
    const item: { collectionId: string; folderId?: string | null; parentFolderId?: string | null } | undefined =
      kind === 'folder' ? folders.find(f => f._id === requestId) : requests.find(r => r._id === requestId);
    if (!item) return null;
    const parent = kind === 'folder' ? item.parentFolderId : item.folderId;
    return parent ? { id: parent, type: 'folder' } : { id: item.collectionId, type: 'collection' };
  });
  const [selected, setSelected] = useState<Pick | null>(current);
  const [expanded, setExpanded] = useState<Set<string>>(() => {
    const open = new Set<string>();
    if (!current) return open;
    let f: string | null | undefined = current.type === 'folder' ? current.id : null;
    for (let guard = 0; f && guard < 50; guard++) { open.add(f); f = folders.find(x => x._id === f)?.parentFolderId; }
    const col = current.type === 'collection' ? current.id : folders.find(x => x._id === current.id)?.collectionId;
    if (col) open.add(col);
    return open;
  });
  const [loading, setLoading] = useState(false);

  const blocked = (id: string) => {
    if (kind !== 'folder') return false;
    for (let f: string | null | undefined = id, guard = 0; f && guard < 50; f = folders.find(x => x._id === f)?.parentFolderId, guard++) if (f === requestId) return true;
    return false;
  };
  const ctx: TreeCtx = {
    folders,
    expanded,
    toggle: (id) => setExpanded(prev => { const next = new Set(prev); if (!next.delete(id)) next.add(id); return next; }),
    selected,
    select: (p) => { setSelected(p); setExpanded(prev => (prev.has(p.id) ? prev : new Set(prev).add(p.id))); },
    currentId: current?.id ?? '',
    blocked,
  };
  const isCurrent = !!selected && selected.id === current?.id;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  const handleMove = async () => {
    if (!selected || isCurrent) return;
    setLoading(true);
    try {
      const newCollectionId = selected.type === 'collection'
        ? selected.id
        : folders.find(f => f._id === selected.id)?.collectionId || '';
      const newFolderId = selected.type === 'folder' ? selected.id : null;
      if (kind === 'folder') await moveFolder(requestId, newCollectionId, newFolderId);
      else await moveRequest(requestId, newCollectionId, newFolderId);
      if (newCollectionId) openCollection(newCollectionId);
      onMoved?.(newCollectionId, newFolderId);
      onClose();
    } catch (err) {
      toastError(`Could not move “${requestName}”`, err);
    } finally {
      setLoading(false);
    }
  };

  return (
    <ModalOverlay onClick={onClose}>
      <div role="dialog" aria-modal="true" aria-labelledby="move-req-title" className="bg-surface border border-border rounded-lg shadow-xl w-full max-w-sm overflow-hidden flex flex-col max-h-[80vh]" onClick={e => e.stopPropagation()}>
        <div className="flex items-center justify-between gap-2 p-4 border-b border-border">
          <h2 id="move-req-title" className="text-sm font-semibold text-text truncate">Move "{requestName}"</h2>
          <button type="button" onClick={onClose} aria-label="Close" className="text-text-muted hover:text-text rounded focus-visible:ring-2 focus-visible:ring-primary"><X size={16} aria-hidden="true" /></button>
        </div>

        <div className="p-3 flex-1 overflow-y-auto space-y-1">
          {collections.map(col => {
            const childFolders = folders.filter(f => f.collectionId === col._id && !f.parentFolderId);
            return (
              <div key={col._id}>
                <Row id={col._id} type="collection" name={col.name} hasChildren={childFolders.length > 0} ctx={ctx} strong />
                {expanded.has(col._id) && childFolders.length > 0 && (
                  <div className="ml-4 border-l border-border pl-2">
                    {childFolders.map(f => <FolderTreeNode key={f._id} folder={f} ctx={ctx} />)}
                  </div>
                )}
              </div>
            );
          })}
        </div>

        <div className="p-3 border-t border-border flex gap-2 justify-end">
          <button type="button" onClick={onClose} className="px-3 py-1.5 text-sm rounded border border-border text-text hover:bg-border">Cancel</button>
          <button
            onClick={handleMove}
            disabled={!selected || isCurrent || loading}
            title={isCurrent ? 'Already here. Pick another folder or collection.' : undefined}
            className="px-4 py-1.5 text-sm rounded bg-primary-strong hover:bg-primary-strong-hover text-white font-medium disabled:opacity-50"
          >
            {loading ? 'Moving…' : 'Move Here'}
          </button>
        </div>
      </div>
    </ModalOverlay>
  );
};

export default MoveRequestModal;
