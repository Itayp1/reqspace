import { toastError } from '../../utils/apiError';
import React, { startTransition, useState, useRef, useEffect, useMemo, useCallback, createContext, useContext } from 'react';
import { CopyFollowIcon } from '../share/ShareCopyBar';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import { useCollectionStore, findFolder, placePath, treeOpenSaving, unsavedTabsNote, requestCountUnder, folderCountUnder, forGoodDeleteTail } from '../../store/collectionStore';
import type { Collection, Folder, ApiRequest } from '../../store/collectionStore';
import { useRequestStore } from '../../store/requestStore';
import type { ActiveRequest } from '../../store/requestStore';
import api from '../../api/axios';
import { useAuthStore } from '../../store/authStore';
import { useSettingsStore, useFavoriteIds, toggleFavorite } from '../../store/settingsStore';
import type { CollectionSort } from '../../store/settingsStore';
import { useToastStore } from '../../store/toastStore';
import { InlineNameInput, InlineCreateRow } from '../common/InlineNameInput';
import { TreeNew, noteChosenPlace } from './TreeNew';
import { ConfirmModal } from '../common/ConfirmModal';
import { unlessGuest, lockIcon } from '../common/GuestLock';
import { useIsGuest, isGuestUser } from '../../utils/guestMode';
import { MoveRequestModal } from '../request/MoveRequestModal';
import { CollectionRunnerModal } from './CollectionRunnerModal';
import { GroupEditModal } from './GroupEditModal';
import { takePendingGroupEdit, attachedEnvironments, exportEnvironmentFiles } from '../../utils/collectionEnvironments';
import { useEnvironmentStore } from '../../store/environmentStore';
import { CopyToWorkspaceModal } from './CopyToWorkspaceModal';
import { DocumentationModal } from './DocumentationModal';
import { ShareLinkModal } from './ShareLinkModal';
import { ForkModal } from './ForkModal';
import { useContextMenu } from '../common/ContextMenuProvider';
import { Menu, type MenuItem } from '../common/Menu';
import { formatShortcut } from '../../utils/shortcuts';
import { useTreeKeys, refocusRow, focusNeighbourAfterDelete } from './treeKeys';
import { runValidation } from '../../validation/run';
import {
  ChevronDown, ChevronRight, Folder as FolderIcon, Library, MoreVertical, Plus, FilePlus, Search, X, AlertTriangle, Star, Settings, GitFork, Eye, ArrowUpDown } from 'lucide-react';
import { useSampleStore } from '../../store/sampleStore';
import { SoapOperationPicker, useCollectionSchemas, notInWsdl } from './SoapOperationPicker';
import { useWsdlRefresh } from './WsdlRefreshDialog';
import { useFindReplace, useCanBulkEdit } from './FindReplaceDialog';
import { operationLabel, severalServices } from '../../validation';
import { exportCollection, usesWsse } from '../../utils/exportFiles';
import { savesInFlight } from '../../store/conflictStore';
import { canEditCollection, useCanEditCollection } from '../../utils/collectionAccess';

// SAVE-ECHO: a load that started before a save must not put the older text back once the tab looks clean again.
const outdated = (loaded: { version?: number }, tab: { tabId?: string; version?: number }) =>
  savesInFlight.has(tab.tabId ?? '') || (loaded.version ?? 0) < (tab.version ?? 0);


// ── Shared Types ──────────────────────────────────────────────────

interface ConfirmConfig {
  isOpen: boolean;
  title: string;
  message: React.ReactNode;
  onConfirm: () => void;
}

interface MoveConfig {
  isOpen: boolean;
  requestId: string;
  requestName: string;
  kind?: 'request' | 'folder';
}

// ג”€ג”€ Action Menu ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€

type MenuOpt = Omit<MenuItem, 'testId'> & { menuTestId?: string; testId?: string };

/** The ⋮ button of a row and its menu. */
export const ActionMenu = ({
  name,
  options: optionsProp,
  inTree,
}: {
  /** In a tree the row is the Tab stop; the button is for the pointer (Shift+F10 opens the same menu). */
  inTree?: boolean;
  /** What the menu acts on: the button and the menu are named "Actions for {name}". */
  name: string;
  // A function is called only when the menu opens (tree rows build their menus lazily).
  options: MenuOpt[] | (() => MenuOpt[]);
}) => {
  const [open, setOpen] = useState<{ anchor: HTMLElement; items: MenuItem[] } | null>(null);
  const label = `Actions for ${name}`;
  return (
    <div className="flex items-center" onClick={(e) => e.stopPropagation()}>
      <button
        type="button"
        data-testid="action-menu-btn"
        tabIndex={inTree ? -1 : undefined}
        className="hit -my-px pointer-coarse:-my-1.5 hover:bg-hover rounded text-text-muted hover:text-text cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
        onClick={(e) => {
          e.stopPropagation();
          const anchor = e.currentTarget;
          if (open) { setOpen(null); return; }
          const options = typeof optionsProp === 'function' ? optionsProp() : optionsProp;
          setOpen({ anchor, items: options.map((o) => ({ ...o, testId: o.menuTestId ?? `action-menu-${o.label.replace(/…$/, '').replace(/\s+/g, '-').toLowerCase()}` })) });
        }}
        aria-label={label}
        title="Actions"
        aria-haspopup="menu"
        aria-expanded={!!open}
      >
        <MoreVertical size={14} aria-hidden="true" />
      </button>
      {/* Portalled by Menu, so the sidebar's overflow cannot clip it and it never fades with the row. */}
      {open && <Menu at={open.anchor} items={open.items} label={label} alignRight separatorTestId="action-menu-separator" onClose={() => setOpen(null)} />}
    </div>
  );
};


// ג”€ג”€ Inline Rename Input ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€

const InlineRename = InlineNameInput;

// ג”€ג”€ Method Color ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€

// Actions that write to the workspace; viewers must not be offered them (the
// server would answer 403 "Requires editor role").
const EDITOR_ONLY_ACTIONS = new Set([
  'New request', 'New folder', 'Rename', 'Duplicate', 'Copy', 'Move to…', 'Delete',
  'New SOAP request…', 'Restore request', 'Find and replace…', 'Duplicate as request', 'Detach from source', 'Refresh WSDL…',
]);

// Mounting thousands of rows in one commit froze the UI for 1-2 s (opening a big collection, clearing the filter).
// Everything is already in the store; only the DOM is built in slices: the first rows at once, the rest on following
// ticks as low-priority updates. A list that grows by more than one step (opening, clearing the filter) is sliced again
// from its old length; a small change (a new or moved request) shows at once. Pass NO_ROWS while the parent is closed.
const NO_ROWS: never[] = [];
const useProgressive = <T,>(items: T[], first = 100, step = 100): T[] => {
  const [limit, setLimit] = useState(first);
  const [prevLen, setPrevLen] = useState(items.length);
  if (items.length !== prevLen) {
    setPrevLen(items.length);
    if (items.length > prevLen + step && limit >= prevLen) setLimit(Math.max(first, prevLen));
  }
  useEffect(() => {
    if (limit >= items.length) return;
    const t = setTimeout(() => startTransition(() => setLimit(c => c + step)), 0);
    return () => clearTimeout(t);
  }, [limit, items.length, step]);
  return limit >= items.length ? items : items.slice(0, limit);
};

// Ids of the tree items that survive the current filter (null = no filter).
// Folders on the way to a match stay visible and are forced open.
const FilterContext = createContext<Set<string> | null>(null);
/** aria-level of the rows rendered here. */
const TreeLevel = createContext(1);

/** Can change: the access on this collection (collection access), or with no collection the workspace role. */
export const useCanEdit = (collectionId?: string) => useCanEditCollection(collectionId);

const openSoapPicker = (collectionId: string, folderId: string | null) =>
  window.dispatchEvent(new CustomEvent('open-soap-picker', { detail: { collectionId, folderId } }));


export const findReplaceItems = (collectionId: string, folderId: string | null) => [
  { label: 'Find and replace…', testId: 'context-menu-find-replace', onClick: () => useFindReplace.getState().open({ collectionId, folderId, mode: 'text' }) },
];

export const forRole = <T extends { label: string }>(canEdit: boolean, options: T[]) =>
  canEdit ? options : options.filter(o => !EDITOR_ONLY_ACTIONS.has(o.label) && !(o as { editorOnly?: boolean }).editorOnly)
    .map(o => (o.label === 'Settings…' ? { ...o, label: 'View settings…' } : o)); // the dialog opens read-only

/** Shows where a paste or move landed: scrolls the row into view (focusing it if asked) and flashes it once (1.6 s). */
const flashRow = (id: string, focus: boolean) => {
  let tries = 0;
  const timer = setInterval(() => {
    const el = document.querySelector<HTMLElement>(`[data-testid="collection-tree"] [data-node-id="${CSS.escape(id)}"]`);
    if (el) {
      clearInterval(timer);
      el.scrollIntoView({ block: 'nearest' });
      if (focus) el.focus({ preventScroll: true });
      el.dataset.flash = 'true';
      setTimeout(() => { delete el.dataset.flash; }, 1600);
    } else if (++tries > 40) clearInterval(timer);
  }, 50);
};

type ToastAction = { label: string; run: () => void };
/** Taken before a move: the toast's Undo, which puts the item back in its list, at its place. */
const undoMove = (type: 'request' | 'folder', id: string, name: string): ToastAction | undefined => {
  const listsOf = () => { const st = useCollectionStore.getState(); return (type === 'request' ? st.requestsByFolder : st.foldersByCollection) as Record<string, unknown>; };
  for (const [key, list] of Object.entries(listsOf())) {
    const rows = Array.isArray(list) ? list as { _id: string; collectionId: string; folderId?: string | null; parentFolderId?: string | null }[] : [];
    const at = rows.findIndex((r) => r._id === id);
    if (at < 0) continue;
    const { collectionId } = rows[at];
    const parent = (type === 'request' ? rows[at].folderId : rows[at].parentFolderId) ?? null;
    const next = rows.slice(at + 1).map((r) => r._id);
    return { label: 'Undo', run: async () => {
      try {
        const st = useCollectionStore.getState();
        const now = () => { const l = listsOf()[key]; return (Array.isArray(l) ? l as { _id: string }[] : []).map((r) => r._id); };
        if (!now().includes(id)) await (type === 'request' ? st.moveRequest : st.moveFolder)(id, collectionId, parent);
        // Before the first row that followed it and is still there; the rest may have changed meanwhile.
        const ids = now().filter((x) => x !== id);
        const before = next.find((x) => ids.includes(x));
        ids.splice(before ? ids.indexOf(before) : ids.length, 0, id);
        await st.reorderItems(type, ids.map((x, i) => ({ id: x, order: i })));
        flashRow(id, false);
      } catch (err) { toastError(`Could not move “${name}” back`, err); }
    } };
  }
  return undefined;
};

/** After a drop or Move to…: the moved row flashes and a toast says where it went (it replaces the previous one). */
const announceMove = (id: string, name: string, collectionId: string, folderId: string | null, undo?: ToastAction) => {
  useToastStore.getState().addToast('success', `Moved “${name}” to ${placePath(collectionId, folderId)}.`, undo, undefined, 'tree');
  flashRow(id, false);
};

const pasteInto = (collectionId: string, folderId: string | null) => {
  void useCollectionStore.getState().pasteRequest(collectionId, folderId).then((r) => { if (r) flashRow(r._id, true); });
};

// "Paste "<name>"" while a request is copied (its label changes, so it is marked editor-only by flag).
const pasteItems = (collectionId: string, folderId: string | null, here = '') => {
  const copied = useCollectionStore.getState().copiedRequest;
  if (!copied) return [];
  const label = `Paste “${copied.name}”${here}`;
  const testId = here ? 'action-menu-paste-here' : 'action-menu-paste';
  return [{ label, kbd: formatShortcut('ctrl+v'), title: label, testId, menuTestId: testId, editorOnly: true, onClick: () => pasteInto(collectionId, folderId) }];
};

// What is being dragged in the tree (dragover events cannot read the drag data).
let dragged: { type: 'request' | 'folder'; id: string; name: string } | null = null;
// R5-DRAG-OPENS-TAB: the mouse-up that ends a drag can still reach a row as a click (the moved row re-renders under
// the pointer). A click this soon after a drag ends is not a request to open anything.
let lastDragEnd = 0;
if (typeof window !== 'undefined') {
  for (const ev of ['dragend', 'drop']) window.addEventListener(ev, () => { lastDragEnd = Date.now(); }, true);
}
const justDragged = () => Date.now() - lastDragEnd < 500;
// A cancelled drag (Escape, drop outside) sends no dragleave to the hovered row: clear its highlight when any drag ends.
const useClearOnDragEnd = (active: boolean, clear: () => void) => {
  useEffect(() => {
    if (!active) return;
    window.addEventListener('dragend', clear);
    window.addEventListener('drop', clear);
    return () => { window.removeEventListener('dragend', clear); window.removeEventListener('drop', clear); };
  }, [active, clear]);
};

/** True when `folderId` is `ancestorId` or lies inside it. */
const isWithin = (folderId: string, ancestorId: string) => {
  for (let f: string | null | undefined = folderId, guard = 0; f && guard < 50; f = findFolder(f)?.parentFolderId, guard++) if (f === ancestorId) return true;
  return false;
};

/** Drop of a request on a request row: it goes into that row's list, before or after it (round 2, R2-9 / R2-10). */
const dropRequestAt = async (d: { id: string; name: string }, target: ApiRequest, pos: 'before' | 'after') => {
  const st = useCollectionStore.getState();
  const folderId = target.folderId ?? null;
  const key = folderId || target.collectionId;
  const current = st.requestsByFolder[key];
  const same = Array.isArray(current) && current.some(r => r._id === d.id);
  const undo = undoMove('request', d.id, d.name);
  try {
    if (!same) await st.moveRequest(d.id, target.collectionId, folderId);
    const list = useCollectionStore.getState().requestsByFolder[key];
    const ids = (Array.isArray(list) ? list as ApiRequest[] : []).map(r => r._id).filter(id => id !== d.id);
    ids.splice(ids.indexOf(target._id) + (pos === 'after' ? 1 : 0), 0, d.id);
    await st.reorderItems('request', ids.map((id, i) => ({ id, order: i })));
  } catch (err) {
    toastError(`Could not move “${d.name}”`, err);
    return;
  }
  if (same) {
    // A reorder says next to which request it landed (R3-4).
    useToastStore.getState().addToast('success', `Moved “${d.name}” ${pos === 'before' ? 'above' : 'below'} “${target.name}”.`, undo, undefined, 'tree');
    flashRow(d.id, false);
  } else announceMove(d.id, d.name, target.collectionId, folderId, undo);
};

// The ring on a focused tree row (round 2, R2-4); on touch only for keyboard focus.
const FOCUS_RING = 'focus:outline-none focus-visible:bg-hover focus-visible:shadow-[inset_0_0_0_2px_var(--color-focus)] pointer-fine:focus:shadow-[inset_0_0_0_2px_var(--color-focus)]';
// A folder / collection row under a dragged item: highlighted, no border (nothing shifts).
const DROP_TARGET = 'bg-primary/15 shadow-[inset_0_0_0_1px_var(--color-primary)] text-text';

// Ctrl/Cmd+C and V on a focused tree row (a click focuses it). Not while typing in the row (rename).
const rowKeys = (canEdit: boolean, onCopy: (() => void) | null, paste: () => void, rename: () => void, menu: (x: number, y: number) => void) => (e: React.KeyboardEvent<HTMLElement>) => {
  if (e.target !== e.currentTarget) return;
  if (e.key === 'F2') { if (canEdit) { e.preventDefault(); rename(); } return; }
  if (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) {
    e.preventDefault();
    const r = e.currentTarget.getBoundingClientRect();
    menu(r.left + 24, r.bottom);
    return;
  }
  if (!canEdit || !(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey) return;
  const k = e.key.toLowerCase();
  if (k === 'c' && onCopy) { e.preventDefault(); onCopy(); }
  else if (k === 'v') { e.preventDefault(); paste(); }
};

export const getMethodColor = (method: string) => {
  switch (method?.toUpperCase()) {
    case 'GET': return 'text-get';
    case 'POST': return 'text-post';
    case 'PUT': return 'text-put';
    case 'DELETE': return 'text-delete';
    case 'PATCH': return 'text-patch';
    default: return 'text-text-muted';
  }
};

// ג”€ג”€ Request Node ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€

/** Opens a tree request in its tab (the tree row and the Favorites section). */
export const openTreeRequest = async (request: ApiRequest, navigate: (to: string) => void) => {
    const { setActiveRequest } = useRequestStore.getState();

    // Already open in a tab: just switch to it. Re-opening it from the tree
    // used to overwrite the tab with the stored copy, silently throwing away
    // any unsaved edits while the tab still claimed to be dirty.
    const { tabs, selectTab } = useRequestStore.getState();
    const openTab = tabs.find(t => t._id === request._id && t.tabType !== 'environment');
    if (openTab?.tabId) {
      selectTab(openTab.tabId);
      navigate('/');
      if (openTab.isDirty) return;
      // A clean tab can still pick up the latest stored version.
      try {
        const res = await api.get(`/requests/${request._id}`);
        const current = useRequestStore.getState().activeRequest;
        if (current?._id === request._id && !current.isDirty && !outdated(res.data, current)) setActiveRequest({ ...res.data, tabId: openTab.tabId });
      } catch {
        // keep what the tab already shows
      }
      return;
    }

    // Fallback stub in case fetch fails or is slow
    const fullRequest = request as any;
    const fallbackReq: ActiveRequest = {
      _id: request._id,
      tabType: 'request',
      collectionId: request.collectionId,
      folderId: request.folderId,
      name: request.name,
      method: request.method || 'GET',
      url: request.url || '',
      params: fullRequest.params || [],
      headers: fullRequest.headers || [],
      auth: fullRequest.auth || { type: 'none' },
      body: fullRequest.body || { mode: 'none' },
      settings: fullRequest.settings,
      preRequestScript: fullRequest.preRequestScript,
      testScript: fullRequest.testScript,
    };

    // Optimistic instant load
    setActiveRequest(fallbackReq);
    navigate('/');

    try {
      const res = await api.get(`/requests/${request._id}`);
      // Only apply if they haven't switched away, and haven't started editing
      // the stub in the meantime.
      const current = useRequestStore.getState().activeRequest;
      if (current?._id === request._id && !current.isDirty && !outdated(res.data, current)) {
        setActiveRequest(res.data);
      }
    } catch (err) {
      console.error('Failed to load full request, using fallback list data');
    }
  };


type RowActions = {
  onDelete: (id: string, name: string) => void;
  onDuplicate: (id: string) => void;
  onMove: (id: string, name: string) => void;
};

/** A request's menu (tree row and favorites quick list). */
function useRequestMenu(request: ApiRequest, { canEdit, open, rename, onDelete, onDuplicate, onMove }: RowActions & { canEdit: boolean; open: () => Promise<unknown> | void; rename: () => void }) {
  // Opens the request on its Body tab, then runs the check.
  const validateFromTree = async () => {
    await open();
    window.dispatchEvent(new CustomEvent('select-request-tab', { detail: 'Body' }));
    await new Promise((r) => setTimeout(r, 0));
    await runValidation('menu');
  };

  const activeWsId = useAuthStore(st => st.activeWorkspace?._id);
  const isFavorite = useFavoriteIds('request', activeWsId).includes(request._id);
  const schemaLink = (request as any).settings?.schema as { id: string; operation: string } | undefined;
  const gone = useCollectionSchemas((st) => (schemaLink ? notInWsdl(st.opKeys[schemaLink.id], schemaLink.operation) : null));
  const withService = useCollectionSchemas((st) => (schemaLink ? severalServices(st.opKeys[schemaLink.id]) : false));
  const sampleFromTree = async () => {
    await open();
    const tabId = useRequestStore.getState().activeRequest?.tabId;
    if (tabId && schemaLink) await useSampleStore.getState().show(tabId, schemaLink);
  };
  const menuOptions = () => forRole(canEdit, [
    // Favorites are personal (per user, per workspace), so viewers have it too.
    { label: isFavorite ? 'Remove from favorites' : 'Add to favorites', onClick: () => toggleFavoriteWithToast('request', activeWsId, request._id, request.name, isFavorite) },
    { label: 'Rename', kbd: 'F2', separator: true, onClick: rename },
    { label: 'Duplicate', onClick: () => onDuplicate(request._id) },
    { label: 'Copy', kbd: formatShortcut('ctrl+c'), onClick: () => useCollectionStore.getState().copyRequest(request._id) },
    ...pasteItems(request.collectionId, request.folderId ?? null, ' here'),
    { label: 'Move to…', onClick: () => onMove(request._id, request.name) },
    { label: 'Copy to workspace…', icon: isGuestUser() ? lockIcon : undefined, onClick: unlessGuest('copyws', () => {
      const event = new CustomEvent('copy-to-workspace', { detail: { type: 'request', id: request._id, name: request.name } });
      window.dispatchEvent(event);
    })},
    ...((request as any).settings?.schema ? [
      { label: 'Validate against WSDL', testId: 'context-menu-validate', separator: true, onClick: () => { void validateFromTree(); } },
      ...(gone ? [] : [{ label: 'Show a sample response', testId: 'context-menu-sample-response', onClick: () => { void sampleFromTree(); } }]),
    ] : []),
    { label: 'Delete', onClick: () => onDelete(request._id, request.name), danger: true, separator: true },
  ]);

  return { activeWsId, isFavorite, schemaLink, gone, withService, menuOptions };
}

const RequestNodeImpl = ({
  request,
  onDelete,
  onDuplicate,
  onMove,
}: {
  request: ApiRequest;
  onDelete: (id: string, name: string) => void;
  onDuplicate: (id: string) => void;
  onMove: (id: string, name: string) => void;
}) => {
  const navigate = useNavigate();
  const level = useContext(TreeLevel);
  // Selectors, not whole stores: every row used to re-render on any request/collection store change.
  const isActive = useRequestStore(st => st.activeRequest?._id === request._id);
  const { renameRequest } = useCollectionStore.getState();
  const canEdit = useCanEdit(request.collectionId);
  const [isRenaming, setIsRenaming] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [dropPos, setDropPos] = useState<'before' | 'after' | null>(null);
  useClearOnDragEnd(!!dropPos, useCallback(() => setDropPos(null), []));
  const { showContextMenu } = useContextMenu();
    
  

  const handleClick = async (e?: React.MouseEvent) => {
    if (isRenaming) return;
    e?.stopPropagation();
    if (justDragged()) return;
    await openTreeRequest(request, navigate);
  };

  const { activeWsId, isFavorite, schemaLink, gone, withService, menuOptions } = useRequestMenu(request,
    { canEdit, open: () => handleClick(), rename: () => setIsRenaming(true), onDelete, onDuplicate, onMove });

  return (
    <>
    <div
      data-testid="node-container"
      data-node-id={request._id}
      draggable={canEdit && !isRenaming}
      onDragStart={(e) => {
        e.stopPropagation();
        e.dataTransfer.setData('application/json', JSON.stringify({ type: 'request', id: request._id, name: request.name }));
        e.dataTransfer.effectAllowed = 'move';
        dragged = { type: 'request', id: request._id, name: request.name };
        setIsDragging(true);
      }}
      onDragEnd={() => { dragged = null; setIsDragging(false); }}
      onDragOver={(e) => {
        // A request over a request row: a line on its top or bottom edge says where it goes (QA-44, R2-9).
        if (!canEdit || dragged?.type !== 'request' || dragged.id === request._id) return;
        e.preventDefault();
        e.stopPropagation();
        const r = e.currentTarget.getBoundingClientRect();
        const pos = e.clientY < r.top + r.height / 2 ? 'before' : 'after';
        if (pos !== dropPos) setDropPos(pos);
      }}
      onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDropPos(null); }}
      onDrop={(e) => {
        setDropPos(null);
        const d = dragged;
        if (!canEdit || d?.type !== 'request' || d.id === request._id) return;
        e.preventDefault();
        e.stopPropagation();
        const r = e.currentTarget.getBoundingClientRect();
        void dropRequestAt(d, request, e.clientY < r.top + r.height / 2 ? 'before' : 'after');
      }}
      onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); showContextMenu({ x: e.clientX, y: e.clientY, items: menuOptions(), label: `Actions for ${request.name}` }); }}
      role="treeitem"
      aria-level={level}
      aria-selected={isActive}
      aria-label={`${(request.method || 'GET').toUpperCase()} ${request.name}${isFavorite ? ', favorite' : ''}`}
      tabIndex={-1}
      onKeyDown={rowKeys(canEdit, () => useCollectionStore.getState().copyRequest(request._id),
        () => pasteInto(request.collectionId, request.folderId ?? null), () => setIsRenaming(true),
        (x, y) => showContextMenu({ x, y, items: menuOptions(), label: `Actions for ${request.name}` }))}
      className={`relative flex ${isRenaming ? 'items-center' : 'items-start pointer-coarse:items-center'} group px-2 py-1.5 rounded cursor-pointer transition-opacity ${FOCUS_RING} ${
        isDragging ? 'opacity-30 bg-border' : ''
      } ${isActive ? 'bg-hover text-text shadow-[inset_2px_0_0_var(--color-primary)]' : 'hover:bg-hover text-text-muted'}`}
      onClick={handleClick}
      onDoubleClick={() => { if (canEdit) setIsRenaming(true); }}
    >
      {/* Starts 4px left of the method label, so its start shows the level the item lands at; a ring dot marks it (R3-3). */}
      {dropPos && (
        <div data-testid="drop-line" data-position={dropPos} aria-hidden="true" className={`absolute left-1 right-0 h-0.5 bg-primary pointer-events-none ${dropPos === 'before' ? 'top-0' : 'bottom-0'}`}>
          <span data-testid="drop-line-dot" className="absolute -left-[3px] top-1/2 -translate-y-1/2 w-1.5 h-1.5 rounded-full border-2 border-primary bg-surface" />
        </div>
      )}
      {/* items-start on the row: a name that wraps keeps its method label on its first line (UX-105).
          While renaming the label steps aside so the input gets the whole row (UX-101).
          Left-aligned: the label starts where a sibling folder's chevron starts (R2-14). */}
      {!isRenaming && (
        <span className={`mr-2 text-2xs leading-5 font-semibold font-mono text-left w-12 shrink-0 ${getMethodColor(request.method || 'GET')}`}>
          {(request.method || 'GET').toUpperCase()}
        </span>
      )}
      {isRenaming ? (
        <InlineRename
          value={request.name}
          onSave={async (name) => { await renameRequest(request._id, name); setIsRenaming(false); refocusRow(request._id); }}
          onCancel={() => { setIsRenaming(false); refocusRow(request._id); }}
        />
      ) : (
        <span data-testid={`node-${request.name}`} dir="auto" title={request.name} className="flex-1 min-w-8 truncate text-left text-sm leading-5">{request.name}</span>
      )}
      {!isRenaming && gone && (
        // UX P2-10: a badge (R5: icon only); P2-9: the operation as "Port · Operation".
        <span data-testid="request-not-in-wsdl" title={`Not in WSDL: the WSDL no longer has ${operationLabel(schemaLink!.operation, withService)}`}
          className="self-center shrink-0 inline-flex items-center mr-1 p-0.5 rounded bg-warning-subtle text-warning">
          {/* R5-NOT-IN-WSDL-BADGE: icon only, so the request name keeps its width; the words stay for screen readers and the tooltip */}
          <AlertTriangle className="w-3 h-3 shrink-0" aria-hidden="true" /><span className="sr-only">Not in WSDL</span>
        </span>
      )}
      {!isRenaming && isFavorite && <FavoriteMark name={request.name} onRemove={() => removeFavorite('request', activeWsId, request._id, request.name)} />}
      {!isRenaming && (
        <div className="opacity-80 group-hover:opacity-100 focus-within:opacity-100 pointer-coarse:opacity-100 flex items-center shrink-0 self-center">
          <ActionMenu inTree name={request.name} options={menuOptions} />
        </div>
      )}
    </div>
    </>
  );
};

/** The filled star on a favorite tree row: always shown, also on touch. */
const FavoriteMark = ({ name, onRemove }: { name: string; onRemove: () => void }) => (
  <button type="button" data-testid={`favorite-mark-${name}`} tabIndex={-1} title="Remove from favorites" aria-label={`Remove ${name} from favorites`}
    onClick={(e) => { e.stopPropagation(); onRemove(); }}
    className="self-center mx-1 hit -my-px pointer-coarse:-my-1.5 rounded text-warning hover:bg-hover focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-focus">
    <Star size={12} className="fill-current" aria-hidden="true" />
  </button>
);

/** Every way of removing a favorite offers Undo (UX-E4). */
export const removeFavorite = (kind: 'request' | 'collection', wsId: string | null | undefined, id: string, name: string) => {
  toggleFavorite(kind, wsId, id);
  useToastStore.getState().addToast('info', `${name} was removed from favorites.`, { label: 'Undo', run: () => toggleFavorite(kind, wsId, id) });
};

/** Starring from a menu: say where the favorite went. */
const toggleFavoriteWithToast = (kind: 'request' | 'collection', wsId: string | null | undefined, id: string, name: string, wasFavorite: boolean) => {
  if (wasFavorite) { removeFavorite(kind, wsId, id, name); return; }
  toggleFavorite(kind, wsId, id);
  flashRow(id, false);
  useToastStore.getState().addToast('info', `${name} is a favorite. ${kind === 'collection' ? 'Favorite collections stay at the top of Collections.' : 'Find it under Favorite requests at the top of Collections.'}`);
};

// The tree can hold thousands of rows. The callback props are re-created on every
// parent render but only close over ids/setters, so re-render a row only when its
// request object changes (filter keystrokes no longer re-render every row).
const RequestNode = React.memo(RequestNodeImpl, (prev, next) => prev.request === next.request);

// ג”€ג”€ Folder Node ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€

// Global Search asks the tree to expand these folders; nodes mounted later read it on mount.
export const revealState = { open: new Set<string>() };

const FolderNodeImpl = ({
  folder,
  collectionId,
  onDelete,
  onDuplicate,
  onMoveRequest,
}: {
  folder: Folder;
  collectionId: string;
  onDelete: (type: 'folder' | 'request', id: string, name: string) => void;
  onDuplicate: (type: 'folder', id: string) => void;
  onMoveRequest: (id: string, name: string) => void;
}) => {
  const level = useContext(TreeLevel);
  // Open/closed lives in the store with the collections', so it is remembered on this device (R3-5).
  const isOpenState = useCollectionStore(st => st.openCollectionIds.has(folder._id));
  const setIsOpen = useCallback((open: boolean) => useCollectionStore.getState().setOpen(folder._id, open), [folder._id]);
  useEffect(() => {
    // Global search / breadcrumb ask for this folder to open (now, or when it mounts later).
    const h = () => { if (revealState.open.delete(folder._id)) setIsOpen(true); };
    h();
    window.addEventListener('reveal-in-tree', h);
    return () => window.removeEventListener('reveal-in-tree', h);
  }, [folder._id, setIsOpen]);
  const [isRenaming, setIsRenaming] = useState(false);
  const [creating, setCreating] = useState<'request' | 'folder' | null>(null);
  const [isDragOver, setIsDragOver] = useState(false);
  useClearOnDragEnd(isDragOver, useCallback(() => setIsDragOver(false), []));
  const [isDragging, setIsDragging] = useState(false);
  const { showContextMenu } = useContextMenu();
  const canEdit = useCanEdit(collectionId);
  const visibleIds = useContext(FilterContext);
  const isOpen = isOpenState || !!visibleIds;
  // Own children only (a whole-store subscription re-rendered every folder on any change); actions are stable.
  const foldersOfFolder = useCollectionStore(st => st.foldersByCollection[folder._id]);
  const requestsOfFolder = useCollectionStore(st => st.requestsByFolder[folder._id]);
  const { createFolder, createRequest, renameFolder, duplicateRequest, moveRequest, moveFolder, loadFolderChildren } = useCollectionStore.getState();

  const shown = <T extends { _id: string }>(items: T[]) => (visibleIds ? items.filter(i => visibleIds.has(i._id)) : items);
  const childFolders = shown(Array.isArray(foldersOfFolder) ? foldersOfFolder as Folder[] : []);
  const allChildRequests = shown(Array.isArray(requestsOfFolder) ? requestsOfFolder as ApiRequest[] : []);
  const childRequests = useProgressive(isOpen ? allChildRequests : NO_ROWS);
  const isLoading = requestsOfFolder === 'loading' || foldersOfFolder === 'loading';
  
  useEffect(() => {
    if (isOpen) {
      loadFolderChildren(collectionId, folder._id);
    }
  }, [isOpen, folder._id, collectionId, loadFolderChildren]);


  // A folder cannot go into itself or into one of its own sub-folders (R2-11).
  const canDropHere = () => canEdit && !!dragged && (dragged.type === 'request' || !isWithin(folder._id, dragged.id));

  const handleDragOver = (e: React.DragEvent) => {
    e.stopPropagation();
    if (!canDropHere()) { e.dataTransfer.dropEffect = 'none'; return; }
    e.preventDefault();
    setIsDragOver(true);
  };

  const handleDragLeave = (e: React.DragEvent) => {
    e.stopPropagation();
    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setIsDragOver(false);
  };

  const handleDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragOver(false);
    const d = dragged;
    if (!d || !canDropHere()) return;
    const undo = undoMove(d.type, d.id, d.name);
    try {
      if (d.type === 'request') await moveRequest(d.id, collectionId, folder._id);
      else { useCollectionStore.getState().setOpen(d.id, true); await moveFolder(d.id, collectionId, folder._id); } // comes back open (R2-12)
      setIsOpen(true);
      announceMove(d.id, d.name, collectionId, folder._id, undo);
    } catch (err) {
      toastError(`Could not move “${d.name}”`, err);
    }
  };

  const flagged = useCollectionStore((st) => !!(st.collections.find((c) => c._id === collectionId) as any)?.hasSchemas);
  const hasSchemas = useCollectionSchemas((st) => (st.byCollection[collectionId] ? st.byCollection[collectionId].length > 0 : flagged));
  const canBulkEdit = useCanBulkEdit()(useCollectionStore((st) => st.collections.find((c) => c._id === collectionId)));
  useCollectionStore((st) => st.copiedRequest); // the Paste item follows what is copied
  const menuOptions = forRole(canEdit, [
    { label: 'New request', onClick: () => { setIsOpen(true); setCreating('request'); } },
    { label: 'New folder', onClick: () => { setIsOpen(true); setCreating('folder'); } },
    ...pasteItems(collectionId, folder._id).map(o => ({ ...o, onClick: () => { setIsOpen(true); o.onClick(); } })),
    ...(hasSchemas ? [
      { label: 'New SOAP request…', testId: 'context-menu-new-soap-request', onClick: () => openSoapPicker(collectionId, folder._id) },
      { label: 'Refresh WSDL…', testId: 'context-menu-refresh-wsdl', onClick: () => useWsdlRefresh.getState().open(collectionId) },
    ] : []),
    { label: 'Rename', kbd: 'F2', onClick: () => setIsRenaming(true), separator: true },
    { label: 'Settings…', menuTestId: 'action-menu-edit-settings', onClick: () => {
      const event = new CustomEvent('edit-group', { detail: { type: 'folder', id: folder._id, name: folder.name } });
      window.dispatchEvent(event);
    }},
    ...(canBulkEdit ? findReplaceItems(collectionId, folder._id) : []),
    { label: 'Duplicate', onClick: () => onDuplicate('folder', folder._id) },
    { label: 'Move to…', onClick: () => window.dispatchEvent(new CustomEvent('move-request', { detail: { id: folder._id, name: folder.name, kind: 'folder' } })) },
    (() => {
      // Known to be empty only once its contents are loaded.
      const empty = Array.isArray(requestsOfFolder) && !requestsOfFolder.length && !(Array.isArray(foldersOfFolder) && foldersOfFolder.length);
      return { label: 'Run folder…', separator: true, disabled: empty, title: empty ? 'This folder has no requests.' : undefined, onClick: () => {
        const name = useCollectionStore.getState().collections.find(c => c._id === collectionId)?.name || '';
        window.dispatchEvent(new CustomEvent('run-collection', { detail: { id: collectionId, name, folder: { id: folder._id, name: folder.name } } }));
      } };
    })(),
    { label: 'View documentation…', onClick: () => {
      const name = useCollectionStore.getState().collections.find(c => c._id === collectionId)?.name || '';
      window.dispatchEvent(new CustomEvent('view-documentation', { detail: { id: collectionId, name, folderId: folder._id, folderName: folder.name } }));
    }},
    { label: 'Delete', onClick: () => onDelete('folder', folder._id, folder.name), danger: true, separator: true },
  ]);

  return (
    <div className="select-none">
      <div
        data-testid="node-container"
        data-node-id={folder._id}
        data-open={isOpen}
        draggable={canEdit && !isRenaming}
        onDragStart={(e) => {
          e.stopPropagation();
          e.dataTransfer.setData('application/json', JSON.stringify({ type: 'folder', id: folder._id, name: folder.name }));
          e.dataTransfer.effectAllowed = 'move';
          dragged = { type: 'folder', id: folder._id, name: folder.name };
          setIsDragging(true);
        }}
        onDragEnd={() => { dragged = null; setIsDragging(false); }}
        onDragOver={handleDragOver}
        onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); showContextMenu({ x: e.clientX, y: e.clientY, items: menuOptions, label: `Actions for ${folder.name}` }); }}
        role="treeitem"
        aria-level={level}
        aria-expanded={isOpen}
        aria-label={`${folder.name}, folder`}
        tabIndex={-1}
        onKeyDown={rowKeys(canEdit, null, () => { setIsOpen(true); pasteInto(collectionId, folder._id); }, () => setIsRenaming(true),
          (x, y) => showContextMenu({ x, y, items: menuOptions, label: `Actions for ${folder.name}` }))}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
        data-drop-target={isDragOver || undefined}
        className={`flex items-center group px-2 py-1.5 rounded cursor-pointer transition-all ${FOCUS_RING} ${
          isDragOver
            ? DROP_TARGET
            : isDragging
            ? 'opacity-30 bg-border'
            : 'hover:bg-hover'
        }`}
        onClick={(e) => { if (!isRenaming) { e.stopPropagation(); setIsOpen(!isOpenState); } }}
      >
        <span className="mr-1 w-[13px] text-text-muted shrink-0">
          {!visibleIds && (isOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />)}
        </span>
        <FolderIcon size={13} className="mr-2 text-text shrink-0" />
        {isRenaming ? (
          <InlineRename
            value={folder.name}
            onSave={async (name) => { await renameFolder(folder._id, name); setIsRenaming(false); refocusRow(folder._id); }}
            onCancel={() => { setIsRenaming(false); refocusRow(folder._id); }}
          />
        ) : (
          <span data-testid={`node-${folder.name}`} dir="auto" title={folder.name} className="flex-1 min-w-0 truncate text-left text-sm">{folder.name}</span>
        )}
        {!isRenaming && (
          <div className="opacity-80 group-hover:opacity-100 focus-within:opacity-100 pointer-coarse:opacity-100 flex items-center shrink-0">
            {canEdit && (
              <button
                type="button"
                data-testid="add-request-btn" tabIndex={-1}
                aria-label={`Add request to ${folder.name}`}
                title="Add request"
                onClick={(e) => { e.stopPropagation(); setIsOpen(true); setCreating('request'); }}
                className="hit -my-px pointer-coarse:-my-1.5 opacity-0 group-hover:opacity-100 focus-visible:opacity-100 rounded hover:bg-hover focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-focus pointer-coarse:hidden text-text-muted hover:text-text"
              >
                <Plus size={13} aria-hidden="true" />
              </button>
            )}
            <ActionMenu inTree name={folder.name} options={menuOptions} />
          </div>
        )}
      </div>

      {isOpen && (
        <TreeLevel.Provider value={level + 1}>
        <div role="group" className="pl-3 ml-2 border-l border-border mt-0.5">
          {isLoading && <div className="text-text-muted text-xs py-1 px-2 ml-4">Loading…</div>}
          {!isLoading && childFolders.map(childFolder => (
            <FolderNode
              key={childFolder._id}
              folder={childFolder}
              collectionId={collectionId}
              onDelete={onDelete}
              onDuplicate={onDuplicate}
              onMoveRequest={onMoveRequest}
            />
          ))}
          {creating === 'folder' && (
            <InlineCreateRow
              icon={<FolderIcon size={13} aria-hidden="true" />}
              label="Folder name"
              onCreate={(name) => createFolder(collectionId, name, folder._id)}
              onDone={() => setCreating(null)}
            />
          )}
          {childRequests.map(req => (
            <RequestNode
              key={req._id}
              request={req}
              // 'request', not 'folder': this used to route a request's Delete
              // to the folder handler, which asked to "Delete Folder" and then
              // sent DELETE /folders/<request id> — nothing was ever removed.
              onDelete={(_id, name) => onDelete('request', _id, name)}
              onDuplicate={() => duplicateRequest(req._id)}
              onMove={onMoveRequest}
            />
          ))}
          {creating === 'request' && (
            <InlineCreateRow
              icon={<FilePlus size={13} aria-hidden="true" />}
              label="Request name"
              onCreate={(name) => createRequest(collectionId, name, folder._id)}
              onDone={() => setCreating(null)}
            />
          )}
          {/* Quick Add Request */}
          <button
            type="button"
            data-testid="add-request-row"
            className="w-full flex items-center gap-1.5 px-2 py-1 max-sm:py-2.5 pointer-coarse:py-2.5 text-xs text-text-muted hover:text-text cursor-pointer rounded border border-dashed border-border hover:bg-hover mt-0.5"
            onClick={() => setCreating('request')}
            style={{ display: isLoading || !canEdit || creating || childFolders.length > 0 || childRequests.length > 0 ? 'none' : 'flex' }}
          >
            <Plus size={11} aria-hidden="true" />
            <span className="italic">Add request</span>
          </button>
        </div>
        </TreeLevel.Provider>
      )}
    </div>
  );
};
const FolderNode = React.memo(FolderNodeImpl);

// ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ Collection Node ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€

const CollectionNodeImpl = ({
  collection,
  isOpen,
  onDelete,
  onDuplicate,
  onMoveRequest,
}: {
  collection: Collection;
  isOpen: boolean;
  onDelete: (id: string, name: string) => void;
  onDuplicate: (type: 'collection', id: string) => void;
  onMoveRequest: (id: string, name: string) => void;
}) => {
  const [isRenaming, setIsRenaming] = useState(false);
  const [creating, setCreating] = useState<'request' | 'folder' | null>(null);
  const [isDragOver, setIsDragOver] = useState(false);
  useClearOnDragEnd(isDragOver, useCallback(() => setIsDragOver(false), []));
  const [askDetach, setAskDetach] = useState(false);
  const { isFork, forkSyncError } = collection;
  const { showContextMenu } = useContextMenu();
  const { activeWorkspace } = useAuthStore();
  const isGuest = useIsGuest();
  const canEdit = useCanEdit(collection._id);
  const visibleIds = useContext(FilterContext);
  // Subscribe to this collection's own children only, so a change elsewhere in the tree does not re-render
  // every collection (the actions are stable references and are read once).
  const foldersOfCollection = useCollectionStore(st => st.foldersByCollection[collection._id]);
  const requestsOfCollection = useCollectionStore(st => st.requestsByFolder[collection._id]);
  const { createFolder, createRequest, renameCollection, duplicateRequest, duplicateFolder, moveRequest, moveFolder, loadCollectionChildren } = useCollectionStore.getState();
  const onToggle = useCallback(() => useCollectionStore.getState().toggleCollectionOpen(collection._id), [collection._id]);

  // The editor's empty-state "Create a Request" button asks the first collection for its inline name row (QA-11).
  useEffect(() => {
    const h = (e: Event) => {
      if ((e as CustomEvent).detail?.id !== collection._id) return;
      if (!isOpen) onToggle();
      setCreating('request');
    };
    window.addEventListener('create-request-in-collection', h);
    return () => window.removeEventListener('create-request-in-collection', h);
  }, [collection._id, isOpen, onToggle]);

  // The "Rename it" action of the "My requests" toast opens this collection's inline rename.
  useEffect(() => {
    const h = (e: Event) => { if ((e as CustomEvent).detail?.id === collection._id) setIsRenaming(true); };
    window.addEventListener('rename-collection', h);
    return () => window.removeEventListener('rename-collection', h);
  }, [collection._id]);

  const shown = <T extends { _id: string }>(items: T[]) => (visibleIds ? items.filter(i => visibleIds.has(i._id)) : items);
  const childFolders = shown(Array.isArray(foldersOfCollection) ? foldersOfCollection as Folder[] : []);
  const allChildRequests = shown(Array.isArray(requestsOfCollection) ? requestsOfCollection as ApiRequest[] : []);
  const childRequests = useProgressive(isOpen ? allChildRequests : NO_ROWS);
  const isLoading = foldersOfCollection === 'loading' || requestsOfCollection === 'loading';

  useEffect(() => {
    if (isOpen) {
      loadCollectionChildren(collection._id);
    }
  }, [isOpen, collection._id, loadCollectionChildren]);

  const detachFromSource = async () => {
    try {
      await api.delete(`/collections/${collection._id}/fork`);
      useCollectionStore.getState().applyForkDetached(collection._id);
      useToastStore.getState().addToast('success', `“${collection.name}” is now a regular collection`);
    } catch {
      useToastStore.getState().addToast('error', 'Could not detach the fork from its source');
    }
  };


  const handleDragOver = (e: React.DragEvent) => {
    e.stopPropagation();
    if (!canEdit || !dragged) { e.dataTransfer.dropEffect = 'none'; return; }
    e.preventDefault();
    setIsDragOver(true);
  };

  const handleDragLeave = (e: React.DragEvent) => {
    e.stopPropagation();
    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setIsDragOver(false);
  };

  const handleDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragOver(false);
    const d = dragged;
    if (!canEdit || !d) return;
    const undo = undoMove(d.type, d.id, d.name);
    try {
      if (d.type === 'request') await moveRequest(d.id, collection._id, null);
      else { useCollectionStore.getState().setOpen(d.id, true); await moveFolder(d.id, collection._id, null); } // comes back open (R2-12)
      if (!isOpen) onToggle();
      announceMove(d.id, d.name, collection._id, null, undo);
    } catch (err) {
      toastError(`Could not move “${d.name}”`, err);
    }
  };

  // Favorites are personal (per user, per workspace), so viewers have them too.
  const isFavorite = useFavoriteIds('collection', activeWorkspace?._id).includes(collection._id);

  // The tree says which collections have a stored WSDL (hasSchemas); the list read on expand wins once loaded.
  const hasSchemas = useCollectionSchemas((st) => (st.byCollection[collection._id] ? st.byCollection[collection._id].length > 0 : !!(collection as any).hasSchemas));
  // The stored WSDLs decide whether "New SOAP request…" is offered; read once the collection is opened.
  useEffect(() => { if (isOpen) void useCollectionSchemas.getState().load(collection._id); }, [isOpen, collection._id]);
  const canBulkEdit = useCanBulkEdit()(collection);
  useCollectionStore((st) => st.copiedRequest); // the Paste item follows what is copied
  const menuOptions = forRole(canEdit, [
    { label: 'New request', onClick: () => { if (!isOpen) onToggle(); setCreating('request'); } },
    { label: 'New folder', onClick: () => { if (!isOpen) onToggle(); setCreating('folder'); } },
    ...pasteItems(collection._id, null).map(o => ({ ...o, onClick: () => { if (!isOpen) onToggle(); o.onClick(); } })),
    ...(hasSchemas ? [
      { label: 'New SOAP request…', testId: 'context-menu-new-soap-request', onClick: () => openSoapPicker(collection._id, null) },
      { label: 'Refresh WSDL…', testId: 'context-menu-refresh-wsdl', onClick: () => useWsdlRefresh.getState().open(collection._id) },
    ] : []),
    { label: 'Rename', kbd: 'F2', onClick: () => setIsRenaming(true), separator: true },
    { label: isFavorite ? 'Remove from favorites' : 'Add to favorites', onClick: () => toggleFavoriteWithToast('collection', activeWorkspace?._id, collection._id, collection.name, isFavorite) },
    { label: 'Settings…', menuTestId: 'action-menu-edit-settings', onClick: () => {
      const event = new CustomEvent('edit-group', { detail: { type: 'collection', id: collection._id, name: collection.name } });
      window.dispatchEvent(event);
    }},
    ...(canBulkEdit ? findReplaceItems(collection._id, null) : []),
    { label: 'Duplicate', separator: true, onClick: () => onDuplicate('collection', collection._id) },
    // Smart fork only makes sense from a shared workspace — the server
    // enforces "shared → the fork owner's own personal workspace" (see
    // routes/forks.ts), so offering it from inside the personal workspace
    // itself would just be a menu item that always errors.
    ...(!activeWorkspace?.isPersonal || isGuest ? [{ label: 'Save a synced copy…', testId: 'cm-fork', menuTestId: 'action-menu-fork-(auto-sync)', icon: isGuest ? lockIcon : undefined, onClick: unlessGuest('fork', () => {
      // The smart fork (auto-syncing copy — see ForkModal) vs. the plain
      // one-off duplicate above: this was previously only wired up as an
      // event listener with nothing anywhere dispatching it, making the
      // feature unreachable from the UI.
      const event = new CustomEvent('fork-collection', { detail: { id: collection._id, name: collection.name } });
      window.dispatchEvent(event);
    })}] : []),
    // Stops auto-sync for good: the fork keeps everything and becomes a regular collection.
    ...(isFork ? [{ label: 'Detach from source', onClick: () => setAskDetach(true) }] : []),
    { label: 'Copy to workspace…', testId: 'cm-copy-ws', icon: isGuest ? lockIcon : undefined, onClick: unlessGuest('copyws', () => {
      const event = new CustomEvent('copy-to-workspace', { detail: { type: 'collection', id: collection._id, name: collection.name } });
      window.dispatchEvent(event);
    })},
    { label: 'Run collection…', menuTestId: 'action-menu-run-collection', separator: true, onClick: () => {
      const event = new CustomEvent('run-collection', { detail: { id: collection._id, name: collection.name } });
      window.dispatchEvent(event);
    }},
    // Limited members cannot share (no public links, only owners change who has access).
    ...(activeWorkspace?.myRole === 'limited' ? [] : [{ label: 'Share…', testId: 'cm-share', icon: isGuest ? lockIcon : undefined, onClick: unlessGuest('share', () => {
      const event = new CustomEvent('share-collection', { detail: { id: collection._id, name: collection.name } });
      window.dispatchEvent(event);
    })}]),
    { label: 'View documentation…', onClick: () => {
      const event = new CustomEvent('view-documentation', { detail: { id: collection._id, name: collection.name } });
      window.dispatchEvent(event);
    }},
    { label: 'Export…', menuTestId: 'action-menu-export', onClick: () => {
      const event = new CustomEvent('export-collection', { detail: { id: collection._id, name: collection.name } });
      window.dispatchEvent(event);
    }},
    { label: 'Delete', onClick: () => onDelete(collection._id, collection.name), danger: true, separator: true },
  ]);

  return (
    <div className="select-none">
      {askDetach && createPortal(
        <ConfirmModal title="Detach from source" confirmLabel="Detach" message={<>Stop syncing “<bdi className="font-semibold text-text">{collection.name}</bdi>” from its source? Your copy stays; this can't be undone.</>}
          onCancel={() => setAskDetach(false)} onConfirm={() => { setAskDetach(false); void detachFromSource(); }} />,
        document.body,
      )}
      <div
        data-testid="node-container"
        data-node-id={collection._id}
        data-open={isOpen}
        onDragOver={handleDragOver}
          onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); showContextMenu({ x: e.clientX, y: e.clientY, items: menuOptions, label: `Actions for ${collection.name}` }); }}
          role="treeitem"
          aria-level={1}
          aria-expanded={isOpen}
          aria-label={`${collection.name}, collection`}
          tabIndex={-1}
          onKeyDown={rowKeys(canEdit, null, () => { if (!isOpen) onToggle(); pasteInto(collection._id, null); }, () => setIsRenaming(true),
            (x, y) => showContextMenu({ x, y, items: menuOptions, label: `Actions for ${collection.name}` }))}
          onDragLeave={handleDragLeave}
          onDrop={handleDrop}
        data-drop-target={isDragOver || undefined}
        className={`flex items-center group px-2 py-1.5 rounded cursor-pointer transition-all ${FOCUS_RING} ${
          isDragOver
            ? DROP_TARGET
            : 'hover:bg-hover'
        }`}
        onClick={(e) => { if (!isRenaming) { e.stopPropagation(); onToggle(); } }}
      >
        <span className="mr-1 w-[13px] text-text-muted shrink-0">
          {!visibleIds && (isOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />)}
        </span>
        <Library size={13} aria-hidden="true" data-testid="collection-icon" className="mr-2 text-text shrink-0" />
        {isRenaming ? (
          <InlineRename
            value={collection.name}
            onSave={async (name) => { await renameCollection(collection._id, name); setIsRenaming(false); refocusRow(collection._id); }}
            onCancel={() => { setIsRenaming(false); refocusRow(collection._id); }}
          />
        ) : (
          <span data-testid={`node-${collection.name}`} dir="auto" title={collection.name} className="flex-1 min-w-0 truncate text-left text-sm font-medium text-text">{collection.name}</span>
        )}
        {!isRenaming && !canEdit && !!activeWorkspace && (
          <span title="View only: you can open and send, not change" aria-label="View only" data-testid={`col-viewonly-${collection._id}`} className="shrink-0 mx-1 inline-flex">
            <Eye size={12} className="text-text-muted" aria-hidden="true" />
          </span>
        )}
        {!isRenaming && isFork && (
          <span title="Fork: syncs automatically from its source" className="shrink-0 mx-1 inline-flex">
            <GitFork size={12} className="text-text-muted" role="img" aria-label="Fork" data-testid={`fork-badge-${collection.name}`} />
          </span>
        )}
        {!isRenaming && <CopyFollowIcon collection={collection} />}
        {!isRenaming && forkSyncError && (
          <span title={`Fork sync is failing: ${forkSyncError}`} className="shrink-0 mx-1 inline-flex">
            <AlertTriangle
              size={13}
              className="text-warning"
              data-testid={`fork-sync-error-${collection.name}`}
            />
          </span>
        )}
        {!isRenaming && isFavorite && <FavoriteMark name={collection.name} onRemove={() => removeFavorite('collection', activeWorkspace?._id, collection._id, collection.name)} />}
        {!isRenaming && (
          <div className="opacity-80 group-hover:opacity-100 focus-within:opacity-100 pointer-coarse:opacity-100 flex items-center shrink-0">
            {canEdit && (
              <button
                type="button"
                data-testid={`settings-${collection.name}`} tabIndex={-1}
                aria-label={`Settings: ${collection.name}`}
                title={`Settings: ${collection.name}`}
                onClick={(e) => { e.stopPropagation(); window.dispatchEvent(new CustomEvent('edit-group', { detail: { type: 'collection', id: collection._id, name: collection.name } })); }}
                className="hit -my-px pointer-coarse:-my-1.5 rounded hover:bg-hover focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-focus opacity-0 group-hover:opacity-100 focus-visible:opacity-100 pointer-coarse:hidden text-text-muted hover:text-text"
              >
                <Settings size={12} aria-hidden="true" />
              </button>
            )}
            {canEdit && (
              <button
                type="button"
                data-testid="add-request-btn" tabIndex={-1}
                aria-label={`Add request to ${collection.name}`}
                title="Add request"
                onClick={(e) => { e.stopPropagation(); if (!isOpen) onToggle(); setCreating('request'); }}
                className="hit -my-px pointer-coarse:-my-1.5 opacity-0 group-hover:opacity-100 focus-visible:opacity-100 rounded hover:bg-hover focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-focus pointer-coarse:hidden text-text-muted hover:text-text"
              >
                <Plus size={13} aria-hidden="true" />
              </button>
            )}
            <ActionMenu inTree name={collection.name} options={menuOptions} />
          </div>
        )}
      </div>

      {isOpen && (
        <TreeLevel.Provider value={2}>
        <div role="group" className="ml-2 border-l border-border pl-3">
          {isLoading && <div className="text-text-muted text-xs py-1 px-2 ml-4">Loading…</div>}
          {!isLoading && childFolders.map(folder => (
            <FolderNode
              key={folder._id}
              folder={folder}
              collectionId={collection._id}
              onDelete={(type, id, name) => {
                if (type === 'folder') {
                  const ev = new CustomEvent('delete-folder', { detail: { id, name } });
                  window.dispatchEvent(ev);
                } else {
                  const ev = new CustomEvent('delete-request', { detail: { id, name } });
                  window.dispatchEvent(ev);
                }
              }}
              onDuplicate={(_type, id) => duplicateFolder(id, collection._id)}
              onMoveRequest={onMoveRequest}
            />
          ))}
          {creating === 'folder' && (
            <InlineCreateRow
              icon={<FolderIcon size={13} aria-hidden="true" />}
              label="Folder name"
              onCreate={(name) => createFolder(collection._id, name)}
              onDone={() => setCreating(null)}
            />
          )}
          {childRequests.map(req => (
            <RequestNode
              key={req._id}
              request={req}
              onDelete={(id, name) => {
                const ev = new CustomEvent('delete-request', { detail: { id, name } });
                window.dispatchEvent(ev);
              }}
              onDuplicate={() => duplicateRequest(req._id)}
              onMove={onMoveRequest}
            />
          ))}
          {creating === 'request' && (
            <InlineCreateRow
              icon={<FilePlus size={13} aria-hidden="true" />}
              label="Request name"
              onCreate={(name) => createRequest(collection._id, name)}
              onDone={() => setCreating(null)}
            />
          )}
          {/* Quick Add Request at bottom of collection */}
          <button
            type="button"
            data-testid="add-request-row"
            className="w-full flex items-center gap-1.5 px-2 py-1 max-sm:py-2.5 pointer-coarse:py-2.5 text-xs text-text-muted hover:text-text cursor-pointer rounded border border-dashed border-border hover:bg-hover mt-0.5"
            onClick={() => setCreating('request')}
            style={{ display: isLoading || !canEdit || creating || childFolders.length > 0 || childRequests.length > 0 ? 'none' : 'flex' }}
          >
            <Plus size={11} aria-hidden="true" />
            <span className="italic">Add request</span>
          </button>
        </div>
        </TreeLevel.Provider>
      )}
    </div>
  );
};

// ג”€ג”€ Collection Explorer (Root) ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€

// Filter box for the request tree. It owns the text as it is typed and reports a debounced copy (blank
// clears at once), so typing never re-renders the tree itself.
// Re-renders only when its own collection, open state or the (stable) handlers change.
const CollectionNode = React.memo(CollectionNodeImpl);

const TreeFilterInput = ({ onChange }: { onChange: (debounced: string) => void }) => {
  const [value, setValue] = useState('');
  useEffect(() => {
    if (!value.trim()) { onChange(''); return; }
    const t = setTimeout(() => onChange(value), 150);
    return () => clearTimeout(t);
  }, [value, onChange]);
  return (
    <>
      <input
        type="text"
        placeholder="Filter requests…"
        aria-label="Filter requests"
        value={value}
        onChange={e => setValue(e.target.value)}
        className="flex-1 min-w-0 w-0 bg-transparent text-xs text-text placeholder-text-muted outline-none py-1 max-sm:py-2.5 pointer-coarse:py-2.5"
      />
      {value && (
        <button onClick={() => setValue('')} aria-label="Clear filter" className="shrink-0 text-text-muted hover:text-text pointer-coarse:p-2">
          <X size={12} aria-hidden="true" />
        </button>
      )}
    </>
  );
};

// ── Favorites ──────────────────────────────────────────────────────

const FAV_OPEN_KEY = 'reqspace-favorites-open';

/** Opens the collection in the tree, scrolls to it and makes it where new items go (used after an import). */
export const revealCollection = (id: string) => {
  revealState.open = new Set();
  const ws = useAuthStore.getState().activeWorkspace?._id;
  if (ws) useCollectionStore.getState().choosePlace(ws, id);
  useCollectionStore.getState().openCollection(id);
  window.dispatchEvent(new Event('reveal-in-tree'));
  let tries = 0;
  const timer = setInterval(() => {
    const el = document.querySelector(`[data-testid="collection-tree"] [data-node-id="${CSS.escape(id)}"]`);
    if (el) { el.scrollIntoView({ block: 'nearest' }); clearInterval(timer); }
    else if (++tries > 20) clearInterval(timer);
  }, 50);
};

/** The favorite requests and collections that still exist in the loaded tree (deleted or unreachable ones drop out). */
const useFavoriteItems = () => {
  const wsId = useAuthStore(st => st.activeWorkspace?._id);
  const favCols = useFavoriteIds('collection', wsId);
  const favReqs = useFavoriteIds('request', wsId);
  const collections = useCollectionStore(st => st.collections);
  const requestsByFolder = useCollectionStore(st => st.requestsByFolder);
  const cols = useMemo(() => {
    const byId = new Map(collections.map(c => [c._id, c]));
    return favCols.map(id => byId.get(id)).filter((c): c is Collection => !!c);
  }, [favCols, collections]);
  const reqs = useMemo(() => {
    if (!favReqs.length) return [];
    const want = new Set(favReqs);
    const byId = new Map<string, ApiRequest>();
    for (const list of Object.values(requestsByFolder)) if (Array.isArray(list)) for (const r of list) if (want.has(r._id)) byId.set(r._id, r);
    return favReqs.map(id => byId.get(id)).filter((r): r is ApiRequest => !!r);
  }, [favReqs, requestsByFolder]);
  return { wsId, cols, reqs };
};

/** Rows shown before "Show all". */
const FAV_PREVIEW = 6;

/** A collapsible sidebar heading (FAVORITES, COLLECTIONS) with its count. */
const SectionHeading = ({ testId, open, onToggle, icon, label, count }: { testId: string; open: boolean; onToggle: () => void; icon?: React.ReactNode; label: string; count: number }) => (
  <button type="button" data-testid={`${testId}-toggle`} aria-expanded={open} onClick={onToggle}
    className="w-full flex items-center gap-1.5 px-1 py-1.5 pointer-coarse:py-2.5 rounded text-xs font-semibold uppercase tracking-wide text-text-muted hover:text-text hover:bg-hover">
    {open ? <ChevronDown size={13} aria-hidden="true" /> : <ChevronRight size={13} aria-hidden="true" />}
    {icon}
    {label}
    <span data-testid={`${testId}-count`} className="ml-auto font-mono font-normal tabular-nums">{count}</span>
  </button>
);

const usePersistedOpen = (key: string): [boolean, () => void, (v: boolean) => void] => {
  const [open, setOpenState] = useState(() => { try { return localStorage.getItem(key) !== '0'; } catch { return true; } });
  const set = (v: boolean) => { setOpenState(v); try { localStorage.setItem(key, v ? '1' : '0'); } catch { /* private mode */ } };
  return [open, () => set(!open), set];
};

const FavoriteRow = ({ request: r, collectionName, onShow, ...actions }: { request: ApiRequest; collectionName: string; onShow: (r: ApiRequest) => void } & RowActions) => {
  const navigate = useNavigate();
  const canEdit = useCanEdit(r.collectionId);
  const { showContextMenu } = useContextMenu();
  const [isRenaming, setIsRenaming] = useState(false);
  const open = () => openTreeRequest(r, navigate);
  const { menuOptions } = useRequestMenu(r, { canEdit, open, rename: () => setIsRenaming(true), ...actions });
  const favMenu = () => [{ label: 'Show in collection', onClick: () => onShow(r) }, ...menuOptions().map((o, i) => (i === 0 ? { ...o, separator: true } : o))];
  const method = (r.method || 'GET').toUpperCase();
  return (
    <li role="treeitem" aria-level={1} aria-label={`${method} ${r.name}, ${collectionName}`} tabIndex={-1}
      onKeyDown={rowKeys(false, null, () => {}, () => { if (canEdit) setIsRenaming(true); }, (x, y) => showContextMenu({ x, y, items: favMenu(), label: `Actions for ${r.name}` }))}
      onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); showContextMenu({ x: e.clientX, y: e.clientY, items: favMenu(), label: `Actions for ${r.name}` }); }}
      data-testid="favorite-row" data-kind="request" className={`group flex items-start gap-2 px-2 py-1 pointer-coarse:min-h-11 rounded cursor-pointer hover:bg-hover text-sm ${FOCUS_RING}`}
      title={`${r.name}\n${collectionName}`} onClick={() => { if (!isRenaming) void open(); }}>
      <span className={`w-12 shrink-0 text-right text-2xs leading-5 font-semibold font-mono ${getMethodColor(r.method || 'GET')}`}>{method}</span>
      {isRenaming ? (
        <InlineRename value={r.name} onSave={async (name) => { await useCollectionStore.getState().renameRequest(r._id, name); setIsRenaming(false); }} onCancel={() => setIsRenaming(false)} />
      ) : (
        // The name gets the whole row; its collection goes on a second line.
        <span className="flex-1 min-w-0 flex flex-col">
          <span dir="auto" className="truncate text-left text-text leading-5">{r.name}</span>
          <span dir="auto" data-testid="favorite-row-collection" className="truncate text-left text-[11px] leading-4 text-text-muted">{collectionName}</span>
        </span>
      )}
      <span className="self-center opacity-80 group-hover:opacity-100 pointer-coarse:opacity-100 shrink-0">
        <ActionMenu inTree name={r.name} options={favMenu} />
      </span>
    </li>
  );
};

/**
 * The user's favorite requests, at the top of the Collections tab. It scrolls with the tree (no box of
 * its own): the first rows show, "Show all N" the rest. Collapsible; not rendered when empty.
 */
const FavoritesSection = ({ items, onShow, ...actions }: { items: ReturnType<typeof useFavoriteItems>; onShow: (r: ApiRequest) => void } & RowActions) => {
  const { reqs } = items;
  const treeKeys = useTreeKeys();
  const [open, toggle] = usePersistedOpen(FAV_OPEN_KEY);
  const [all, setAll] = useState(false);
  const collections = useCollectionStore(st => st.collections);
  const colName = useMemo(() => new Map(collections.map(c => [c._id, c.name])), [collections]);
  const count = reqs.length;
  const rows: React.ReactNode[] = reqs.map(r => <FavoriteRow key={r._id} request={r} collectionName={colName.get(r.collectionId) ?? ''} onShow={onShow} {...actions} />);
  // "Show all" only when it reveals at least two more rows.
  const cut = rows.length > FAV_PREVIEW + 1;
  return (
    <section data-testid="favorites-section" aria-label="Favorite requests" className="mb-1">
      <SectionHeading testId="favorites" open={open} onToggle={toggle} label="Favorite requests" count={count}
        icon={<Star size={12} className="fill-current text-warning" aria-hidden="true" />} />
      {open && (
        <ul data-testid="favorites-list" role="tree" aria-label="Favorite requests" {...treeKeys}>
          {cut && !all ? rows.slice(0, FAV_PREVIEW) : rows}
          {cut && (
            <li role="none">
              <button type="button" data-testid="favorites-show-all" aria-expanded={all} onClick={() => setAll(a => !a)}
                className="w-full text-left px-2 py-1 pointer-coarse:min-h-11 rounded text-xs font-medium text-primary-strong dark:text-primary hover:bg-hover">
                {all ? 'Show less' : `Show all ${count}`}
              </button>
            </li>
          )}
        </ul>
      )}
    </section>
  );
};

export const CollectionExplorer: React.FC = () => {
  const {
    collections, foldersByCollection, requestsByFolder,
    createCollection, openCollectionIds,
    deleteCollection, deleteFolder, deleteRequest,
    duplicateCollection, duplicateFolder,
    loadWorkspace
  } = useCollectionStore();
  const { activeWorkspace } = useAuthStore();
  const canEdit = useCanEdit();
  const { showContextMenu: showTreeMenu } = useContextMenu();
  const favoriteItems = useFavoriteItems();
  const treeKeys = useTreeKeys();
  const hasFavorites = favoriteItems.reqs.length > 0;
  const favColIds = useMemo(() => new Set(favoriteItems.cols.map(c => c._id)), [favoriteItems.cols]);
  const [collectionsOpen, toggleCollections, setCollectionsOpen] = usePersistedOpen('reqspace-collections-open');
  // Revealing something in the tree (favorites, breadcrumb, search) needs the collections shown.
  useEffect(() => {
    const h = () => setCollectionsOpen(true);
    window.addEventListener('reveal-in-tree', h);
    return () => window.removeEventListener('reveal-in-tree', h);
  });

  const [creatingCollection, setCreatingCollection] = useState(false);
  const [confirmConfig, setConfirmConfig] = useState<ConfirmConfig>({ isOpen: false, title: '', message: '', onConfirm: () => {} });
  const [moveConfig, setMoveConfig] = useState<MoveConfig>({ isOpen: false, requestId: '', requestName: '' });
  // Where the item is while the dialog is open, for Undo after it.
  const moveUndo = useMemo(() => (moveConfig.isOpen ? undoMove(moveConfig.kind === 'folder' ? 'folder' : 'request', moveConfig.requestId, moveConfig.requestName) : undefined), [moveConfig]);
  const [runnerConfig, setRunnerConfig] = useState<{ isOpen: boolean; collectionId: string; collectionName: string; folder?: { id: string; name: string } }>({
    isOpen: false,
    collectionId: '',
    collectionName: '',
  });
  const [variablesConfig, setVariablesConfig] = useState<{ isOpen: boolean; collectionId: string; collectionName: string; type: 'collection' | 'folder'; tab?: 'wsdl' | 'description' | 'environments'; seq?: number }>({
    isOpen: false,
    collectionId: '',
    collectionName: '',
    type: 'collection',
  });
  const [soapPicker, setSoapPicker] = useState<{ collectionId: string; folderId: string | null } | null>(null);
  const [copyToWorkspaceConfig, setCopyToWorkspaceConfig] = useState<{ isOpen: boolean; type: 'collection' | 'request'; sourceId: string; sourceName: string }>({
    isOpen: false,
    type: 'collection',
    sourceId: '',
    sourceName: '',
  });
  const [docsConfig, setDocsConfig] = useState<{ isOpen: boolean; collectionId: string; collectionName: string; folderId?: string; folderName?: string }>({
    isOpen: false,
    collectionId: '',
    collectionName: '',
  });
  const [exportAsk, setExportAsk] = useState<{ id: string; name: string; withEnvs: boolean } | null>(null);
  const exportEnvs = attachedEnvironments(useCollectionStore(s => s.collections.find(c => c._id === exportAsk?.id)), useEnvironmentStore(s => s.environments));
  const [forkConfig, setForkConfig] = useState<{ isOpen: boolean; collectionId: string; collectionName: string }>({ isOpen: false, collectionId: '', collectionName: '' });
  const [shareConfig, setShareConfig] = useState<{ isOpen: boolean; collectionId: string; collectionName: string; section?: 'people' | 'link' }>({
    isOpen: false,
    collectionId: '',
    collectionName: '',
  });
  // The tree is filtered from a debounced copy, and the text being typed lives inside TreeFilterInput,
  // so a keystroke does not re-render this (large) component - only the debounced change does.
  const [debouncedFilter, setDebouncedFilter] = useState('');

  // Fetch collections when workspace changes
  useEffect(() => {
    if (activeWorkspace?._id) {
      loadWorkspace(activeWorkspace._id);
    }
  }, [activeWorkspace?._id]);

  // Listen for events from nested nodes
  useEffect(() => {
    const handleDeleteFolder = (e: Event) => {
      const ev = e as CustomEvent;
      setConfirmConfig({
        isOpen: true,
        title: 'Delete folder',
        message: useAuthStore.getState().user?.isGuest
          ? <>Delete “<bdi className="font-semibold text-text">{ev.detail.name}</bdi>” with all its folders and requests? In this browser there is no recycle bin, so this can't be undone.</>
          : <>Delete “<bdi className="font-semibold text-text">{ev.detail.name}</bdi>”{forGoodDeleteTail(requestCountUnder(ev.detail.id), folderCountUnder(ev.detail.id))}{unsavedTabsNote(ev.detail.id, useRequestStore.getState().tabs)}</>,
        onConfirm: () => { setConfirmConfig(c => ({ ...c, isOpen: false })); focusNeighbourAfterDelete(ev.detail.id); deleteFolder(ev.detail.id); },
      });
    };
    const handleDeleteRequest = (e: Event) => {
      const ev = e as CustomEvent;
      setConfirmConfig({
        isOpen: true,
        title: 'Delete request',
        // EXPLORE-R3-DEL-COPY: say where it goes, like the folder and collection dialogs (FOLDER-REQUEST-FOR-GOOD: not the bin).
        message: useAuthStore.getState().user?.isGuest
          ? <>Delete “<bdi className="font-semibold text-text">{ev.detail.name}</bdi>”? In this browser there is no recycle bin, so this can't be undone.</>
          : <>Delete “<bdi className="font-semibold text-text">{ev.detail.name}</bdi>”{forGoodDeleteTail(0)}</>,
        onConfirm: () => { setConfirmConfig(c => ({ ...c, isOpen: false })); focusNeighbourAfterDelete(ev.detail.id); deleteRequest(ev.detail.id); },
      });
    };
    const handleMoveRequest = (e: Event) => {
      const ev = e as CustomEvent;
      setMoveConfig({ isOpen: true, requestId: ev.detail.id, requestName: ev.detail.name, kind: ev.detail.kind });
    };
    const handleExportCollection = (e: Event) => {
      const ev = e as CustomEvent;
      // With attached environments, a dialog offers them too (collection-environment-spec); without, it downloads at once.
      const col = useCollectionStore.getState().collections.find(c => c._id === ev.detail.id);
      if (usesWsse(ev.detail.id) || attachedEnvironments(col, useEnvironmentStore.getState().environments).length) { setExportAsk({ id: ev.detail.id, name: ev.detail.name, withEnvs: true }); return; }
      void exportCollection(ev.detail.id, ev.detail.name, canEditCollection(ev.detail.id));
    };
    const handleRunCollection = (e: Event) => {
      const ev = e as CustomEvent;
      setRunnerConfig({ isOpen: true, collectionId: ev.detail.id, collectionName: ev.detail.name, folder: ev.detail.folder });
    };
    const handleEditVariables = (e: Event) => {
      const ev = e as CustomEvent;
      takePendingGroupEdit(); // handled here: not again when the panel mounts next
      setVariablesConfig((prev) => ({ isOpen: true, collectionId: ev.detail.id, collectionName: ev.detail.name, type: ev.detail.type, tab: ev.detail.tab, seq: (prev.seq ?? 0) + 1 }));
    };
    const handleCopyToWorkspace = (e: Event) => {
      const ev = e as CustomEvent;
      setCopyToWorkspaceConfig({ isOpen: true, type: ev.detail.type, sourceId: ev.detail.id, sourceName: ev.detail.name });
    };
    const handleViewDocumentation = (e: Event) => {
      const { id, name, folderId, folderName } = (e as CustomEvent).detail;
      setDocsConfig({ isOpen: true, collectionId: id, collectionName: name, folderId, folderName });
    };
    const handleShareCollection = (e: Event) => {
      const { id, name } = (e as CustomEvent).detail;
      setShareConfig({ isOpen: true, collectionId: id, collectionName: name });
    };
    const handleForkCollection = (e: Event) => {
      const { id, name } = (e as CustomEvent).detail;
      setForkConfig({ isOpen: true, collectionId: id, collectionName: name });
    };

    window.addEventListener('delete-folder', handleDeleteFolder);
    window.addEventListener('delete-request', handleDeleteRequest);
    window.addEventListener('move-request', handleMoveRequest);
    window.addEventListener('export-collection', handleExportCollection);
    window.addEventListener('run-collection', handleRunCollection);
    window.addEventListener('edit-group', handleEditVariables);
    // Asked for while another sidebar panel was showing (the environment page's "Attached to" chips).
    const pendingEdit = takePendingGroupEdit();
    if (pendingEdit) handleEditVariables(new CustomEvent('edit-group', { detail: pendingEdit }));
    window.addEventListener('copy-to-workspace', handleCopyToWorkspace);
    window.addEventListener('view-documentation', handleViewDocumentation);
    window.addEventListener('share-collection', handleShareCollection);
    window.addEventListener('fork-collection', handleForkCollection);
    const handleSoapPicker = (e: Event) => setSoapPicker((e as CustomEvent).detail);
    window.addEventListener('open-soap-picker', handleSoapPicker);

    return () => {
      window.removeEventListener('open-soap-picker', handleSoapPicker);
      window.removeEventListener('delete-folder', handleDeleteFolder);
      window.removeEventListener('delete-request', handleDeleteRequest);
      window.removeEventListener('move-request', handleMoveRequest);
      window.removeEventListener('export-collection', handleExportCollection);
      window.removeEventListener('run-collection', handleRunCollection);
      window.removeEventListener('edit-group', handleEditVariables);
      window.removeEventListener('copy-to-workspace', handleCopyToWorkspace);
      window.removeEventListener('view-documentation', handleViewDocumentation);
      window.removeEventListener('share-collection', handleShareCollection);
      window.removeEventListener('fork-collection', handleForkCollection);
    };
  }, [deleteFolder, deleteRequest, foldersByCollection, requestsByFolder, collections, canEdit]);



  // The server serialises the whole tree (FEAT-10), so an export no longer
  // depends on which folders the sidebar happens to have loaded, and it
  // round-trips through Import > File.
  const handleCollectionDelete = (id: string, name: string) => {
    setConfirmConfig({
      isOpen: true,
      title: 'Delete collection',
      message: useAuthStore.getState().user?.isGuest
        ? <>Delete “<bdi className="font-semibold text-text">{name}</bdi>” with all its folders and requests? In this browser there is no recycle bin, so this can't be undone.</>
        : <>Delete “<bdi className="font-semibold text-text">{name}</bdi>”? It moves to the recycle bin with all its folders and requests.{unsavedTabsNote(id, useRequestStore.getState().tabs)}</>,
      onConfirm: () => {
        setConfirmConfig(c => ({ ...c, isOpen: false }));
        focusNeighbourAfterDelete(id);
        deleteCollection(id);
      },
    });
  };

  const handleDuplicate = async (type: 'collection' | 'folder', id: string) => {
    if (type === 'collection' && activeWorkspace) {
      await duplicateCollection(id, activeWorkspace._id);
    } else if (type === 'folder') {
      const folder = Object.values(foldersByCollection).flat().find((f: any) => f && f._id === id) as Folder | undefined;
      if (folder) await duplicateFolder(id, folder.collectionId, folder.parentFolderId);
    }
  };

  const handleMoveRequest = (id: string, name: string) => {
    setMoveConfig({ isOpen: true, requestId: id, requestName: name });
  };

  // CollectionNode is memoized, so it gets handlers whose identity never changes and which call the latest ones.
  const handlersRef = useRef({ handleCollectionDelete, handleDuplicate, handleMoveRequest });
  handlersRef.current = { handleCollectionDelete, handleDuplicate, handleMoveRequest };
  const stableHandlers = useMemo(() => ({
    onDelete: (id: string, name: string) => handlersRef.current.handleCollectionDelete(id, name),
    onDuplicate: (type: 'collection' | 'folder', id: string) => handlersRef.current.handleDuplicate(type, id),
    onMoveRequest: (id: string, name: string) => handlersRef.current.handleMoveRequest(id, name),
  }), []);

  // The editor's empty-state "Create a Request" button asks for the same name prompt as the tree's
  // "New Request" (QA-11). Not handled (no collection yet, viewer role) => the editor opens a draft.
  useEffect(() => {
    const first = [...collections].sort((x, y) => (x.order || 0) - (y.order || 0))[0];
    const onCreateRequest = (e: Event) => {
      if (!first || !canEditCollection(first._id)) return;
      (e as CustomEvent).detail.handled = true;
      window.dispatchEvent(new CustomEvent('create-request-in-collection', { detail: { id: first._id } }));
    };
    window.addEventListener('create-request-prompt', onCreateRequest);
    return () => window.removeEventListener('create-request-prompt', onCreateRequest);
  }, [collections, canEdit]);

  const handleCreateCollection = () => {
    if (!activeWorkspace) {
      useToastStore.getState().addToast('error', 'No workspace selected');
      return;
    }
    setCreatingCollection(true);
  };

  // Filter: keep items whose name (requests: name or url) matches, plus the
  // folders/collection leading to them; a matching folder/collection keeps its
  // whole subtree.
  const filterLower = debouncedFilter.trim().toLowerCase();
  treeOpenSaving.paused = !!filterLower; // a filter shows matches without changing what is remembered (R3-5)
  const { filteredCollections, visibleIds } = useMemo(() => {
    if (!filterLower) return { filteredCollections: [...collections], visibleIds: null as Set<string> | null };
    const ids = new Set<string>();
    const hit = (text?: string) => !!text && text.toLowerCase().includes(filterLower);
    const visit = (parentKey: string, forceAll: boolean): boolean => {
      let any = false;
      const folders = foldersByCollection[parentKey];
      if (Array.isArray(folders)) {
        for (const f of folders) {
          const all = forceAll || hit(f.name);
          const inside = visit(f._id, all);
          if (all || inside) { ids.add(f._id); any = true; }
        }
      }
      const reqs = requestsByFolder[parentKey];
      if (Array.isArray(reqs)) {
        for (const r of reqs) if (forceAll || hit(r.name) || hit(r.url)) { ids.add(r._id); any = true; }
      }
      return any;
    };
    const matched = collections.filter(col => {
      const all = hit(col.name);
      const inside = visit(col._id, all);
      return all || inside;
    });
    return { filteredCollections: matched, visibleIds: ids };
  }, [filterLower, collections, foldersByCollection, requestsByFolder]);
  const collectionSortMap = useSettingsStore(st => st.settings.collectionSort);
  const sortMode: CollectionSort = (activeWorkspace && collectionSortMap?.[activeWorkspace._id]) || 'manual';
  const setSortMode = (mode: CollectionSort) => {
    if (activeWorkspace) useSettingsStore.getState().updateSettings({ collectionSort: { ...collectionSortMap, [activeWorkspace._id]: mode } });
  };
  const time = (d?: string) => (d ? Date.parse(d) : 0);
  const bySortMode: (a: Collection, b: Collection) => number =
    sortMode === 'name' ? (a, b) => a.name.localeCompare(b.name)
    : sortMode === 'created' ? (a, b) => time(b.createdAt) - time(a.createdAt)
    : sortMode === 'updated' ? (a, b) => time(b.updatedAt) - time(a.updatedAt)
    : (a, b) => (a.order || 0) - (b.order || 0);
  filteredCollections.sort(bySortMode);
  // Favorite collections first (a stable partition keeps the chosen sort inside each group).
  const favFirst = favColIds.size ? [...filteredCollections.filter(c => favColIds.has(c._id)), ...filteredCollections.filter(c => !favColIds.has(c._id))] : filteredCollections;
  const favCount = favColIds.size ? favFirst.filter(c => favColIds.has(c._id)).length : 0;

  // Cleared (a new item must not stay hidden by the filter) by remounting the input.
  const [filterKey, setFilterKey] = useState(0);
  const showNewItem = (id: string, at: { collectionId: string; folderId: string | null }) => {
    setFilterKey((k) => k + 1);
    setDebouncedFilter('');
    setCollectionsOpen(true);
    const { setOpen } = useCollectionStore.getState();
    setOpen(at.collectionId, true);
    for (let f = at.folderId ? findFolder(at.folderId) : undefined, guard = 0; f && guard < 50; f = f.parentFolderId ? findFolder(f.parentFolderId) : undefined, guard++) setOpen(f._id, true);
    flashRow(id, false);
  };

  return (
    <>
      <div className="w-full h-full text-sm text-text bg-surface flex flex-col">
        {/* Filter, sort and new collection share one row (the tab strip above already names the panel). */}
        <div className="@container px-2 py-1.5 border-b border-border flex items-center gap-1">
          <div className="flex flex-1 min-w-0 items-center bg-border rounded px-2 gap-1">
            <Search size={12} className="text-text-muted shrink-0" />
            <TreeFilterInput key={filterKey} onChange={setDebouncedFilter} />
          </div>
          <label htmlFor="collection-sort-select" className="sr-only">Sort</label>
          <span className="relative inline-flex items-center shrink-0 min-w-0">
          <ArrowUpDown size={12} className="absolute left-1 text-text-muted pointer-events-none" aria-hidden="true" />
          <select
            id="collection-sort-select"
            data-testid="collection-sort-select"
            aria-label="Sort collections"
            title="Sort collections"
            value={sortMode}
            onChange={(e) => setSortMode(e.target.value as CollectionSort)}
            className="w-[7.5rem] min-w-0 pl-4 @max-[239px]:w-6 @max-[239px]:appearance-none @max-[239px]:text-transparent [&>option]:text-text pointer-coarse:py-2.5 bg-transparent text-xs font-normal text-text-muted hover:text-text cursor-pointer rounded focus:outline-none focus-visible:ring-1 focus-visible:ring-focus"
          >
            <option value="manual">Default order</option>
            <option value="created">Created</option>
            <option value="updated">Last updated</option>
            <option value="name">Name</option>
          </select>
          </span>
          {canEdit && <button
            data-testid="new-collection-btn"
            className="hit gap-0.5 px-1 rounded hover:bg-hover text-text-muted hover:text-text transition-colors shrink-0"
            title="New collection"
            aria-label="New collection"
            onClick={handleCreateCollection}
          >
            <Plus size={16} aria-hidden="true" />
            <span className="hidden @min-[299px]:inline text-xs">New</span>
          </button>}
        </div>

        {/* Tree (favorites scroll with it) */}
        <div
          data-testid="collection-tree"
          onClickCapture={(e) => noteChosenPlace(e.target)}
          className="p-2 flex-1 min-h-0 overflow-y-auto space-y-0.5"
          onContextMenu={(e) => {
            // Rows stop propagation for their own menus; this is the empty space / headings.
            if (!canEdit) return;
            e.preventDefault();
            showTreeMenu({ x: e.clientX, y: e.clientY, items: [
              { label: 'New collection', icon: <Plus size={13} aria-hidden="true" />, testId: 'tree-context-new-collection', onClick: handleCreateCollection },
            ] });
          }}
        >
          {hasFavorites && <FavoritesSection items={favoriteItems} onShow={(r) => showNewItem(r._id, { collectionId: r.collectionId, folderId: r.folderId ?? null })}
            onDelete={(id, name) => window.dispatchEvent(new CustomEvent('delete-request', { detail: { id, name } }))}
            onDuplicate={(id) => { void useCollectionStore.getState().duplicateRequest(id); }} onMove={stableHandlers.onMoveRequest} />}
          {hasFavorites && (
            <SectionHeading testId="collections" open={collectionsOpen} onToggle={toggleCollections} label="Collections" count={collections.length} />
          )}
          {hasFavorites && !collectionsOpen ? null : collections.length === 0 && !creatingCollection ? (
            activeWorkspace?.myRole === 'limited' ? (
              <div className="text-center mt-8 px-4" data-testid="tree-empty">
                <FolderIcon size={32} className="mx-auto text-text-muted/50 mb-3" />
                <p className="text-sm text-text mb-1">No collections yet</p>
                <p className="text-xs text-text-muted">Collections shared with you show up here. Ask a workspace owner to share one.</p>
              </div>
            ) :
            <div className="text-center mt-8 px-4">
              <FolderIcon size={32} className="mx-auto text-text-muted/50 mb-3" />
              <p className="text-xs text-text-muted mb-3">No collections yet.</p>
              {canEdit && <button
                data-testid="new-collection-empty-btn"
                onClick={handleCreateCollection}
                className="inline-flex items-center gap-1 px-3 py-1.5 text-xs rounded bg-primary-strong hover:bg-primary-strong-hover text-white"
              >
                <Plus size={12} aria-hidden="true" /> Create collection
              </button>}
            </div>
          ) : filteredCollections.length === 0 && collections.length > 0 ? (
            <div className="text-center mt-8 px-4">
              <p className="text-xs text-text-muted">No results for “{debouncedFilter}”</p>
            </div>
          ) : (
            <FilterContext.Provider value={visibleIds}>
            <div role="tree" aria-label="Collections" className="space-y-0.5" {...treeKeys}>
            {favFirst.map((collection, i) => (
              <React.Fragment key={collection._id}>
              {favCount > 0 && i === favCount && <div role="separator" data-testid="favorites-divider" className="my-1 border-t border-border" />}
              <CollectionNode
                collection={collection}
                isOpen={openCollectionIds.has(collection._id) || !!filterLower}
                onDelete={stableHandlers.onDelete}
                onDuplicate={stableHandlers.onDuplicate}
                onMoveRequest={stableHandlers.onMoveRequest}
              />
              </React.Fragment>
            ))}
            </div>
            </FilterContext.Provider>
          )}
          {creatingCollection && activeWorkspace && (
            <InlineCreateRow
              icon={<FolderIcon size={13} aria-hidden="true" />}
              label="Collection name"
              onCreate={(name) => createCollection(activeWorkspace._id, name).then((c) => showNewItem(c._id, { collectionId: c._id, folderId: null }))}
              onDone={() => setCreatingCollection(false)}
            />
          )}
          <TreeNew collections={[...collections].sort(bySortMode).sort((a, b) => Number(favColIds.has(b._id)) - Number(favColIds.has(a._id)))} onCreated={showNewItem} />
        </div>
      </div>

      {/* Modals — portalled to <body>: the sidebar is a transformed container on small screens, which would trap position:fixed overlays inside it. */}
      {createPortal(<>
      {confirmConfig.isOpen && (
        <ConfirmModal
          title={confirmConfig.title}
          message={confirmConfig.message}
          onConfirm={confirmConfig.onConfirm}
          onCancel={() => setConfirmConfig(c => ({ ...c, isOpen: false }))}
        />
      )}

      {moveConfig.isOpen && (
        <MoveRequestModal
          requestId={moveConfig.requestId}
          requestName={moveConfig.requestName}
          kind={moveConfig.kind}
          onClose={() => setMoveConfig(m => ({ ...m, isOpen: false }))}
          onMoved={(collectionId, folderId) => {
            // Open the way to the new place (a moved folder itself too, R2-12), then flash the row and say where it went (R2-13).
            const { setOpen } = useCollectionStore.getState();
            setOpen(collectionId, true);
            for (let f = folderId, guard = 0; f && guard < 50; f = findFolder(f)?.parentFolderId ?? null, guard++) setOpen(f, true);
            if (moveConfig.kind === 'folder') setOpen(moveConfig.requestId, true);
            announceMove(moveConfig.requestId, moveConfig.requestName, collectionId, folderId, moveUndo);
          }}
        />
      )}

      {runnerConfig.isOpen && (
        <CollectionRunnerModal
          collectionId={runnerConfig.collectionId}
          collectionName={runnerConfig.collectionName}
          folder={runnerConfig.folder}
          onClose={() => setRunnerConfig(r => ({ ...r, isOpen: false }))}
        />
      )}

      {variablesConfig.isOpen && (
        <GroupEditModal
          key={variablesConfig.seq ?? 0}
          type={variablesConfig.type}
          id={variablesConfig.collectionId}
          name={variablesConfig.collectionName}
          initialTab={variablesConfig.tab}
          onClose={() => setVariablesConfig({ ...variablesConfig, isOpen: false })}
        />
      )}

      {soapPicker && (
        <SoapOperationPicker collectionId={soapPicker.collectionId} folderId={soapPicker.folderId} onClose={() => setSoapPicker(null)} />
      )}

      {copyToWorkspaceConfig.isOpen && (
        <CopyToWorkspaceModal
          type={copyToWorkspaceConfig.type}
          sourceId={copyToWorkspaceConfig.sourceId}
          sourceName={copyToWorkspaceConfig.sourceName}
          onClose={() => setCopyToWorkspaceConfig({ ...copyToWorkspaceConfig, isOpen: false })}
        />
      )}

      {docsConfig.isOpen && (
        <DocumentationModal
          collectionId={docsConfig.collectionId}
          collectionName={docsConfig.collectionName}
          onClose={() => setDocsConfig({ ...docsConfig, isOpen: false })}
          folderId={docsConfig.folderId}
          folderName={docsConfig.folderName}
          onShare={canEditCollection(docsConfig.collectionId) && activeWorkspace?.myRole !== 'limited' && !docsConfig.folderId ? () => setShareConfig({ isOpen: true, collectionId: docsConfig.collectionId, collectionName: docsConfig.collectionName, section: 'link' }) : undefined}
        />
      )}

      {exportAsk && (
        <ConfirmModal
          testId="export-dialog"
          title={`Export ${exportAsk.name}`}
          tone="primary"
          confirmLabel="Export"
          confirmTestId="export-confirm"
          message={<>{usesWsse(exportAsk.id) && <p data-testid="export-wsse-note" className="mb-2">WS-Security settings are saved for reqSpace only. Postman opens these requests without them.</p>}{exportEnvs.length ? (
            <label className="flex items-start gap-2 cursor-pointer">
              <input type="checkbox" data-testid="export-with-envs" className="accent-primary mt-1" checked={exportAsk.withEnvs} onChange={e => setExportAsk(a => a && { ...a, withEnvs: e.target.checked })} />
              <span><span className="block">Also export its environments: <bdi>{exportEnvs.map(e => e.name).join(', ')}</bdi></span><span className="block text-xs text-text-muted">Each environment is a separate file. Secret values are left empty.</span></span>
            </label>
          ) : <span data-testid="export-no-envs">No environments are attached to this collection.</span>}</>}
          onCancel={() => setExportAsk(null)}
          onConfirm={() => {
            const a = exportAsk; setExportAsk(null);
            void exportCollection(a.id, a.name, canEditCollection(a.id), !!(a.withEnvs && exportEnvs.length));
            if (a.withEnvs && exportEnvs.length) void exportEnvironmentFiles(exportEnvs);
          }}
        />
      )}
      {forkConfig.isOpen && (
        <ForkModal
          collectionId={forkConfig.collectionId}
          collectionName={forkConfig.collectionName}
          onClose={() => setForkConfig(f => ({ ...f, isOpen: false }))}
        />
      )}
      {shareConfig.isOpen && (
        <ShareLinkModal
          collectionId={shareConfig.collectionId}
          collectionName={shareConfig.collectionName}
          initialSection={shareConfig.section}
          onClose={() => setShareConfig({ ...shareConfig, isOpen: false })}
        />
      )}
      </>, document.body)}
    </>
  );
};

export default CollectionExplorer;
