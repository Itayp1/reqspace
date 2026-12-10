import React, { Fragment, startTransition, useState, useRef, useEffect, useMemo, useCallback, createContext, useContext } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import { useCollectionStore } from '../../store/collectionStore';
import type { Collection, Folder, ApiRequest } from '../../store/collectionStore';
import { useRequestStore } from '../../store/requestStore';
import type { ActiveRequest } from '../../store/requestStore';
import api from '../../api/axios';
import { useAuthStore } from '../../store/authStore';
import { useSettingsStore } from '../../store/settingsStore';
import type { CollectionSort } from '../../store/settingsStore';
import { useToastStore } from '../../store/toastStore';
import { InlineNameInput } from '../common/InlineNameInput';
import { ConfirmModal } from '../common/ConfirmModal';
import { MoveRequestModal } from '../request/MoveRequestModal';
import { CollectionRunnerModal } from './CollectionRunnerModal';
import { GroupEditModal } from './GroupEditModal';
import { CopyToWorkspaceModal } from './CopyToWorkspaceModal';
import { DocumentationModal } from './DocumentationModal';
import { ShareLinkModal } from './ShareLinkModal';
import { ForkModal } from './ForkModal';
import { useContextMenu } from '../common/ContextMenuProvider';
import { runValidation } from '../../validation/run';
import {
  ChevronDown, ChevronRight, Folder as FolderIcon, MoreVertical, Plus, FilePlus, Search, X, AlertTriangle, Pin, Settings, Camera, GitFork
} from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import { useSnapshotStore, snapshotsOf, type SnapshotSummary } from '../../store/snapshotStore';
import { useSampleStore } from '../../store/sampleStore';
import { SnapshotDialog } from '../response/SnapshotDialog';
import { openSnapshot, restoreSnapshot, duplicateSnapshotAsRequest } from '../response/SnapshotView';
import { SoapOperationPicker, useCollectionSchemas, notInWsdl } from './SoapOperationPicker';
import { useWsdlRefresh } from './WsdlRefreshDialog';
import { operationLabel, severalServices } from '../../validation';

// The hover "+" on folder rows is hidden on touch, so there the ⋮ menu offers "New Request".
const isTouch = () => !!window.matchMedia?.('(pointer: coarse)').matches;

// ── Shared Types ──────────────────────────────────────────────────

interface ConfirmConfig {
  isOpen: boolean;
  title: string;
  message: string;
  onConfirm: () => void;
}

interface MoveConfig {
  isOpen: boolean;
  requestId: string;
  requestName: string;
}

// ג”€ג”€ Action Menu ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€

type MenuOpt = { label: string; onClick: () => void; danger?: boolean; separator?: boolean };

const ActionMenu = ({
  options: optionsProp,
}: {
  // A function is called only when the menu opens (tree rows build their menus lazily).
  options: MenuOpt[] | (() => MenuOpt[]);
}) => {
  const [opened, setOpened] = useState<MenuOpt[]>([]);
  const options = typeof optionsProp === 'function' ? opened : optionsProp;
  const [isOpen, setIsOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const popRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ top: number; left: number; maxH: number } | null>(null);

  const toggle = () => {
    if (!isOpen && menuRef.current) {
      window.dispatchEvent(new MouseEvent('click')); // one menu at a time: closes the tab menu (the trigger stops its own click)
      const options = typeof optionsProp === 'function' ? optionsProp() : optionsProp;
      setOpened(options);
      // Fixed + portal so the sidebar's overflow cannot clip it and it never fades with the row.
      const r = menuRef.current.getBoundingClientRect();
      const h = Math.min(window.innerHeight - 16, options.length * 36 + options.filter(o => o.separator).length * 9 + 8);
      const top = Math.max(8, Math.min(r.bottom + 4, window.innerHeight - h - 8));
      setPos({ top, left: Math.max(8, r.right - 192), maxH: window.innerHeight - top - 8 });
    }
    setIsOpen(!isOpen);
  };

  useEffect(() => {
    const handler = (e: MouseEvent) => {
      const t = e.target as Node;
      if (menuRef.current && !menuRef.current.contains(t) && !popRef.current?.contains(t)) setIsOpen(false);
    };
    if (isOpen) document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [isOpen]);

  // Close on Escape
  useEffect(() => {
    if (!isOpen) return; // one listener per open menu, not one per tree row
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setIsOpen(false);
        // Return focus to trigger button
        (menuRef.current?.querySelector('[data-testid="action-menu-btn"]') as HTMLElement)?.focus();
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [isOpen]);

  return (
    <div className="relative flex items-center" ref={menuRef} onClick={(e) => e.stopPropagation()}>
      <button
        data-testid="action-menu-btn"
        className="p-1 pointer-coarse:p-2.5 hover:bg-hover rounded text-text-muted hover:text-text cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
        onClick={(e) => { e.stopPropagation(); toggle(); }}
        aria-label="Item actions"
        aria-haspopup="menu"
        aria-expanded={isOpen}
      >
        <MoreVertical size={14} aria-hidden="true" />
      </button>
      {isOpen && pos && createPortal(
        <div
          ref={popRef}
          role="menu"
          aria-label="Item actions menu"
          style={{ top: pos.top, left: pos.left, maxHeight: pos.maxH }}
          className="fixed z-[9999] w-48 overflow-y-auto bg-background border border-border rounded-md shadow-xl py-1"
          onClick={(e) => e.stopPropagation()}
        >
          {options.map((opt, idx) => (
            <Fragment key={idx}>
            {opt.separator && idx > 0 && <div role="separator" data-testid="action-menu-separator" className="my-1 border-t border-border" />}
            <button
              role="menuitem"
              data-testid={`action-menu-${opt.label.replace(/…$/, '').replace(/\s+/g, '-').toLowerCase()}`}
              className={`w-full text-left px-3 py-2 text-sm whitespace-nowrap truncate cursor-pointer hover:bg-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary ${opt.danger ? 'text-danger' : 'text-text'}`}
              onClick={(e) => {
                e.stopPropagation();
                // The menu unmounts: park focus on the trigger so a modal opened by the item hands it back there (UX-213).
                (menuRef.current?.querySelector('[data-testid="action-menu-btn"]') as HTMLElement | null)?.focus();
                opt.onClick();
                setIsOpen(false);
              }}
            >
              {opt.label}
            </button>
            </Fragment>
          ))}
        </div>,
        document.body
      )}
    </div>
  );
};


// ג”€ג”€ Inline Rename Input ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€

const InlineRename = InlineNameInput;

// Row shown in the tree while a new item is being named (replaces the old name modal).
// The input keeps the old modal's testid so specs keep filling `prompt-input`.
const InlineCreateRow = ({
  icon,
  label,
  onCreate,
  onDone,
}: {
  icon: React.ReactNode;
  label: string;
  onCreate: (name: string) => unknown;
  onDone: () => void;
}) => (
  <div className="flex items-center px-2 py-1.5 rounded bg-border">
    <span className="mr-2 shrink-0 text-text-muted inline-flex">{icon}</span>
    <InlineNameInput
      testId="prompt-input"
      label={label}
      placeholder={label}
      onCancel={onDone}
      onSave={(name) => {
        onDone();
        Promise.resolve(onCreate(name)).catch((err) => {
          console.error(err);
          useToastStore.getState().addToast('error', err?.response?.data?.message || 'Action failed');
        });
      }}
    />
  </div>
);

// ג”€ג”€ Method Color ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€

// Actions that write to the workspace; viewers must not be offered them (the
// server would answer 403 "Requires editor role").
const EDITOR_ONLY_ACTIONS = new Set([
  'New Folder', 'Rename', 'Edit settings', 'Duplicate', 'Move to…', 'Delete',
  'New SOAP request…', 'Restore', 'Duplicate as request', 'Detach from source', 'Refresh WSDL…',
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

export const useCanEdit = () => {
  const activeWorkspace = useAuthStore(s => s.activeWorkspace);
  const isSuperAdmin = useAuthStore(s => s.user?.isSuperAdmin);
  return !activeWorkspace || ['editor', 'owner'].includes(activeWorkspace.myRole) || !!isSuperAdmin;
};

const openSoapPicker = (collectionId: string, folderId: string | null) =>
  window.dispatchEvent(new CustomEvent('open-soap-picker', { detail: { collectionId, folderId } }));

/** Opens Workspace settings on Members: sharing is per workspace, not per folder. */
const openMembers = () => window.dispatchEvent(new CustomEvent('open-workspace-members'));

const forRole = <T extends { label: string }>(canEdit: boolean, options: T[]) =>
  canEdit ? options : options.filter(o => !EDITOR_ONLY_ACTIONS.has(o.label));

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
  // Selectors, not whole stores: every row used to re-render on any request/collection store change.
  const isActive = useRequestStore(st => st.activeRequest?._id === request._id);
  const { setActiveRequest } = useRequestStore.getState();
  const { renameRequest } = useCollectionStore.getState();
  const canEdit = useCanEdit();
  const [isRenaming, setIsRenaming] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const { showContextMenu } = useContextMenu();
    
  

  const handleClick = async (e?: React.MouseEvent) => {
    if (isRenaming) return;
    e?.stopPropagation();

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
        if (current?._id === request._id && !current.isDirty) setActiveRequest({ ...res.data, tabId: openTab.tabId });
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
      if (current?._id === request._id && !current.isDirty) {
        setActiveRequest(res.data);
      }
    } catch (err) {
      console.error('Failed to load full request, using fallback list data');
    }
  };

  // Opens the request on its Body tab, then runs the check.
  const validateFromTree = async () => {
    await handleClick();
    window.dispatchEvent(new CustomEvent('select-request-tab', { detail: 'Body' }));
    await new Promise((r) => setTimeout(r, 0));
    await runValidation('menu');
  };

  const snaps = useSnapshotStore(useShallow((s) => snapshotsOf(s.byId, request._id)));
  const [snapsOpen, setSnapsOpen] = useState(false);
  const [editSnap, setEditSnap] = useState<SnapshotSummary | null>(null);
  const [deleteSnap, setDeleteSnap] = useState<SnapshotSummary | null>(null);
  const schemaLink = (request as any).settings?.schema as { id: string; operation: string } | undefined;
  const gone = useCollectionSchemas((st) => (schemaLink ? notInWsdl(st.opKeys[schemaLink.id], schemaLink.operation) : null));
  const withService = useCollectionSchemas((st) => (schemaLink ? severalServices(st.opKeys[schemaLink.id]) : false));
  const sampleFromTree = async () => {
    await handleClick();
    const tabId = useRequestStore.getState().activeRequest?.tabId;
    if (tabId && schemaLink) await useSampleStore.getState().show(tabId, schemaLink);
  };
  const snapMenu = (s: SnapshotSummary) => forRole(canEdit, [
    { label: 'Open', testId: 'snapshot-menu-open', onClick: () => openSnapshot({ ...s, method: request.method }) },
    { label: 'Restore', testId: 'snapshot-menu-restore', onClick: () => { void restoreSnapshot(s._id); } },
    { label: 'Duplicate as request', testId: 'snapshot-menu-duplicate', onClick: () => { void duplicateSnapshotAsRequest(s._id); } },
    { label: 'Rename', testId: 'snapshot-menu-rename', separator: true, onClick: () => setEditSnap(s) },
    { label: 'Delete', testId: 'snapshot-menu-delete', danger: true, onClick: () => setDeleteSnap(s) },
  ]);

  const menuOptions = () => forRole(canEdit, [
    { label: 'Rename', onClick: () => setIsRenaming(true) },
    { label: 'Duplicate', onClick: () => onDuplicate(request._id) },
    { label: 'Move to…', onClick: () => onMove(request._id, request.name) },
    { label: 'Copy to workspace', onClick: () => {
      const event = new CustomEvent('copy-to-workspace', { detail: { type: 'request', id: request._id, name: request.name } });
      window.dispatchEvent(event);
    }},
    ...((request as any).settings?.schema ? [
      { label: 'Validate against WSDL', testId: 'context-menu-validate', separator: true, onClick: () => { void validateFromTree(); } },
      ...(gone ? [] : [{ label: 'Show a sample response', testId: 'context-menu-sample-response', onClick: () => { void sampleFromTree(); } }]),
    ] : []),
    { label: 'Delete', onClick: () => onDelete(request._id, request.name), danger: true, separator: true },
  ]);

  return (
    <>
    <div
      data-testid="node-container"
      draggable={canEdit && !isRenaming}
      onDragStart={(e) => {
        e.stopPropagation();
        e.dataTransfer.setData('application/json', JSON.stringify({ type: 'request', id: request._id, name: request.name }));
        e.dataTransfer.effectAllowed = 'move';
        setIsDragging(true);
      }}
      onDragEnd={() => setIsDragging(false)}
      onDragOver={(e) => { if (canEdit) e.preventDefault(); }}
      onDrop={async (e) => {
        // Drop on a sibling request = reorder (QA-44). Other drops bubble to the folder/collection (move).
        let dragged: { type?: string; id?: string } = {};
        try { dragged = JSON.parse(e.dataTransfer.getData('application/json') || '{}'); } catch { return; }
        if (dragged.type !== 'request' || !dragged.id || dragged.id === request._id) return;
        const list = Object.values(useCollectionStore.getState().requestsByFolder)
          .find(l => Array.isArray(l) && l.some(r => r._id === request._id)) as ApiRequest[] | undefined;
        if (!list || !list.some(r => r._id === dragged.id)) return;
        e.preventDefault();
        e.stopPropagation();
        const ids = list.map(r => r._id).filter(id => id !== dragged.id);
        ids.splice(ids.indexOf(request._id), 0, dragged.id);
        await useCollectionStore.getState().reorderItems('request', ids.map((id, i) => ({ id, order: i })));
      }}
      onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); showContextMenu({ x: e.clientX, y: e.clientY, items: menuOptions() }); }}
      className={`flex ${isRenaming ? 'items-center' : 'items-start'} group px-2 py-1.5 rounded cursor-pointer transition-opacity ${
        isDragging ? 'opacity-30 bg-border' : ''
      } ${isActive ? 'bg-hover text-text shadow-[inset_2px_0_0_var(--color-primary)]' : 'hover:bg-hover text-text-muted'}`}
      onClick={handleClick}
      onDoubleClick={() => { if (canEdit) setIsRenaming(true); }}
    >
      {/* items-start on the row: a name that wraps keeps its method label on its first line (UX-105).
          While renaming the label steps aside so the input gets the whole row (UX-101). */}
      {!isRenaming && (
        <span className={`mr-2 text-2xs leading-5 font-semibold font-mono text-right w-12 shrink-0 ${getMethodColor(request.method || 'GET')}`}>
          {(request.method || 'GET').toUpperCase()}
        </span>
      )}
      {isRenaming ? (
        <InlineRename
          value={request.name}
          onSave={async (name) => { await renameRequest(request._id, name); setIsRenaming(false); }}
          onCancel={() => setIsRenaming(false)}
        />
      ) : (
        <span data-testid={`node-${request.name}`} title={request.name} className="flex-1 min-w-8 truncate text-sm leading-5">{request.name}</span>
      )}
      {!isRenaming && gone && (
        // UX P2-10: a text badge (the name truncates first); P2-9: the operation as "Port · Operation".
        <span data-testid="request-not-in-wsdl" title={`Not in WSDL: the WSDL no longer has ${operationLabel(schemaLink!.operation, withService)}`}
          className="self-center min-w-0 inline-flex items-center gap-1 mr-1 px-1.5 rounded text-2xs font-medium leading-4 whitespace-nowrap bg-warning-subtle text-warning">
          <AlertTriangle className="w-3 h-3 shrink-0" aria-hidden="true" /><span className="truncate">Not in WSDL</span>
        </span>
      )}
      {!isRenaming && snaps.length > 0 && (
        <button type="button" data-testid="snapshot-toggle" aria-expanded={snapsOpen} aria-label={`${snaps.length} saved response${snaps.length === 1 ? '' : 's'}`}
          title="Saved responses" onClick={(e) => { e.stopPropagation(); setSnapsOpen((o) => !o); }}
          className="self-center shrink-0 inline-flex items-center justify-center gap-0.5 min-w-6 h-6 px-1 rounded text-2xs text-text-muted hover:bg-border">
          {/* UX P2-12: the camera alone keeps the name readable; the count shows while the list is open (and in the label). */}
          <Camera className="w-3 h-3" aria-hidden="true" />
          <span data-testid="snapshot-count" className={`tabular-nums ${snapsOpen ? '' : 'hidden'}`}>{snaps.length}</span>
          {snapsOpen && <ChevronRight className="w-3 h-3 rotate-90" aria-hidden="true" />}
        </button>
      )}
      {!isRenaming && (
        <div className="opacity-60 group-hover:opacity-100 focus-within:opacity-100 pointer-coarse:opacity-100 flex items-center shrink-0 self-center">
          <ActionMenu options={menuOptions} />
        </div>
      )}
    </div>
    {snapsOpen && snaps.length > 0 && (
      <ul role="group" aria-label={`Saved responses of ${request.name}`} className="ml-8 border-l border-border pl-1">
        {snaps.map((s) => (
          <li key={s._id} data-testid="snapshot-node" title={s.description || undefined}
            onClick={(e) => { e.stopPropagation(); openSnapshot({ ...s, method: request.method }); }}
            onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); showContextMenu({ x: e.clientX, y: e.clientY, items: snapMenu(s) }); }}
            className="group flex items-center gap-2 px-2 py-1 rounded cursor-pointer hover:bg-hover text-text-muted text-xs">
            <span className={`font-mono text-2xs font-semibold w-8 text-right shrink-0 ${s.isSample ? 'text-text-muted' : s.status >= 400 || s.status === 0 ? 'text-danger' : 'text-success'}`}>{s.isSample ? 'SMP' : s.status}</span>
            <span className="flex-1 min-w-0 truncate text-text">{s.name}</span>
            <span className="shrink-0 tabular-nums">{relativeTime(s.createdAt)}</span>
            <span className="opacity-60 group-hover:opacity-100 shrink-0"><ActionMenu options={() => snapMenu(s)} /></span>
          </li>
        ))}
      </ul>
    )}
    {editSnap && <SnapshotDialog edit={editSnap} onClose={() => setEditSnap(null)} />}
    {deleteSnap && (
      <ConfirmModal title="Delete snapshot" message={`Delete "${deleteSnap.name}"? This cannot be undone.`}
        onCancel={() => setDeleteSnap(null)}
        onConfirm={async () => {
          const s = deleteSnap; setDeleteSnap(null);
          try { await api.delete(`/snapshots/${s._id}`); useSnapshotStore.getState().remove(s._id); }
          catch (e: any) { useToastStore.getState().addToast('error', e?.response?.data?.message || 'The snapshot could not be deleted'); }
        }} />
    )}
    </>
  );
};

const relativeTime = (iso: string) => {
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return 'now';
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86400)}d`;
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
  const [isOpenState, setIsOpen] = useState(() => revealState.open.has(folder._id));
  useEffect(() => {
    const h = () => { if (revealState.open.has(folder._id)) setIsOpen(true); };
    window.addEventListener('reveal-in-tree', h);
    return () => window.removeEventListener('reveal-in-tree', h);
  }, [folder._id]);
  const [isRenaming, setIsRenaming] = useState(false);
  const [creating, setCreating] = useState<'request' | 'folder' | null>(null);
  const [isDragOver, setIsDragOver] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const { showContextMenu } = useContextMenu();
  const canEdit = useCanEdit();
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


  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragOver(true);
  };

  const handleDragLeave = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragOver(false);
  };

  const handleDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragOver(false);
    try {
      const raw = e.dataTransfer.getData('application/json');
      if (!raw) return;
      const data = JSON.parse(raw);
      if (data.type === 'request') {
        await moveRequest(data.id, collectionId, folder._id);
        if (!isOpenState) setIsOpen(true);
      } else if (data.type === 'folder' && data.id !== folder._id) {
        await moveFolder(data.id, collectionId, folder._id);
        if (!isOpenState) setIsOpen(true);
      }
    } catch (err) {
      console.error('Drop failed', err);
    }
  };

  const flagged = useCollectionStore((st) => !!(st.collections.find((c) => c._id === collectionId) as any)?.hasSchemas);
  const hasSchemas = useCollectionSchemas((st) => (st.byCollection[collectionId] ? st.byCollection[collectionId].length > 0 : flagged));
  const menuOptions = forRole(canEdit, [
    ...(isTouch() ? [{ label: 'New Request', onClick: () => { setIsOpen(true); setCreating('request'); } }] : []),
    { label: 'New Folder', onClick: () => { setIsOpen(true); setCreating('folder'); } },
    ...(hasSchemas ? [
      { label: 'New SOAP request…', testId: 'context-menu-new-soap-request', onClick: () => openSoapPicker(collectionId, folder._id) },
      { label: 'Refresh WSDL…', testId: 'context-menu-refresh-wsdl', onClick: () => useWsdlRefresh.getState().open(collectionId) },
    ] : []),
    { label: 'Rename', onClick: () => setIsRenaming(true), separator: true },
    { label: 'Edit settings', onClick: () => {
      const event = new CustomEvent('edit-group', { detail: { type: 'folder', id: folder._id, name: folder.name } });
      window.dispatchEvent(event);
    }},
    { label: 'Duplicate', onClick: () => onDuplicate('folder', folder._id) },
    { label: 'Delete', onClick: () => onDelete('folder', folder._id, folder.name), danger: true, separator: true },
  ]);

  return (
    <div className="select-none">
      <div
        data-testid="node-container"
        data-node-id={folder._id}
        draggable={canEdit && !isRenaming}
        onDragStart={(e) => {
          e.stopPropagation();
          e.dataTransfer.setData('application/json', JSON.stringify({ type: 'folder', id: folder._id, name: folder.name }));
          e.dataTransfer.effectAllowed = 'move';
          setIsDragging(true);
        }}
        onDragEnd={() => setIsDragging(false)}
        onDragOver={handleDragOver}
        onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); showContextMenu({ x: e.clientX, y: e.clientY, items: menuOptions }); }}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
        className={`flex items-center group px-2 py-1.5 rounded cursor-pointer transition-all ${
          isDragOver
            ? 'bg-primary/15 border border-primary text-text'
            : isDragging
            ? 'opacity-30 bg-border'
            : 'hover:bg-hover'
        }`}
        onClick={(e) => { if (!isRenaming) { e.stopPropagation(); setIsOpen(!isOpenState); } }}
        onDoubleClick={() => { if (canEdit) setIsRenaming(true); }}
      >
        <span className="mr-1 text-text-muted shrink-0">
          {isOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
        </span>
        <FolderIcon size={13} className="mr-2 text-text shrink-0" />
        {isRenaming ? (
          <InlineRename
            value={folder.name}
            onSave={async (name) => { await renameFolder(folder._id, name); setIsRenaming(false); }}
            onCancel={() => setIsRenaming(false)}
          />
        ) : (
          <span data-testid={`node-${folder.name}`} title={folder.name} className="flex-1 min-w-0 truncate text-sm">{folder.name}</span>
        )}
        {!isRenaming && (
          <div className="opacity-60 group-hover:opacity-100 focus-within:opacity-100 pointer-coarse:opacity-100 flex items-center shrink-0">
            {canEdit && (
              <button
                type="button"
                data-testid="add-request-btn"
                aria-label={`Add request to ${folder.name}`}
                title="Add request"
                onClick={(e) => { e.stopPropagation(); setIsOpen(true); setCreating('request'); }}
                className="w-0 p-0 overflow-hidden group-hover:w-auto group-hover:p-1 focus-visible:w-auto focus-visible:p-1 rounded hover:bg-hover focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary pointer-coarse:hidden text-text-muted hover:text-text"
              >
                <Plus size={13} aria-hidden="true" />
              </button>
            )}
            <ActionMenu options={menuOptions} />
          </div>
        )}
      </div>

      {isOpen && (
        <div className="pl-3 ml-2 border-l border-border mt-0.5">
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
            className="w-full flex items-center gap-1.5 px-2 py-1 max-sm:py-2.5 pointer-coarse:py-2.5 text-xs text-text-muted hover:text-text cursor-pointer rounded hover:bg-hover mt-0.5"
            onClick={() => setCreating('request')}
            style={{ display: isLoading || !canEdit || creating || childFolders.length > 0 || childRequests.length > 0 ? 'none' : 'flex' }}
          >
            <FilePlus size={11} aria-hidden="true" />
            <span>Add request</span>
          </button>
        </div>
      )}
    </div>
  );
};
const FolderNode = React.memo(FolderNodeImpl);

// ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€ Collection Node ג”€ג”€ג”€ג”€ג”€ג”€ג”€ג”€

// A workspace with hundreds of collections mounts a node for each, and each asks for its fork status.
// Unthrottled, those requests fill the browser's connection pool and a drag, duplicate or save made
// meanwhile waits behind them, so at most two are in flight at a time.
const FORK_STATUS_CONCURRENCY = 2;
let forkStatusActive = 0;
const forkStatusWaiting: Array<() => void> = [];
function limitForkStatus<T>(task: () => Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const run = () => {
      forkStatusActive++;
      task().then(resolve, reject).finally(() => { forkStatusActive--; forkStatusWaiting.shift()?.(); });
    };
    if (forkStatusActive < FORK_STATUS_CONCURRENCY) run(); else forkStatusWaiting.push(run);
  });
}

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
  const [forkSyncError, setForkSyncError] = useState<string | null>(null);
  const [isFork, setIsFork] = useState(false);
  const [askDetach, setAskDetach] = useState(false);
  const { showContextMenu } = useContextMenu();
  const { activeWorkspace } = useAuthStore();
  const canEdit = useCanEdit();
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

  // Fetched once per node, not on every open/close — this is a cheap, single
  // indexed lookup, and a broken fork sync previously had zero UI signal
  // (only a console.error on the server).
  useEffect(() => {
    let cancelled = false;
    limitForkStatus(() => cancelled ? Promise.resolve(null) : api.get(`/collections/${collection._id}/fork-status`))
      .then(res => { if (!cancelled && res) { setForkSyncError(res.data?.lastSyncError ?? null); setIsFork(!!res.data?.isFork); } })
      .catch(() => {});
    // The server detached this fork (source gone, access lost, or detached in another tab): it is a regular collection now.
    const onDetached = (e: Event) => {
      if ((e as CustomEvent).detail?.collectionId !== collection._id) return;
      setIsFork(false);
      setForkSyncError(null);
    };
    window.addEventListener('fork-detached', onDetached);
    return () => { cancelled = true; window.removeEventListener('fork-detached', onDetached); };
  }, [collection._id]);

  const detachFromSource = async () => {
    try {
      await api.delete(`/collections/${collection._id}/fork`);
      window.dispatchEvent(new CustomEvent('fork-detached', { detail: { collectionId: collection._id } }));
      useToastStore.getState().addToast('success', `"${collection.name}" is now a regular collection`);
    } catch {
      useToastStore.getState().addToast('error', 'Could not detach the fork from its source');
    }
  };


  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragOver(true);
  };

  const handleDragLeave = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragOver(false);
  };

  const handleDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragOver(false);
    try {
      const raw = e.dataTransfer.getData('application/json');
      if (!raw) return;
      const data = JSON.parse(raw);
      if (data.type === 'request') {
        await moveRequest(data.id, collection._id, null);
        if (!isOpen) onToggle();
      } else if (data.type === 'folder') {
        await moveFolder(data.id, collection._id, null);
        if (!isOpen) onToggle();
      }
    } catch (err) {
      console.error(err);
    }
  };

  // Pins are personal (per user, per workspace), so viewers can pin too.
  const pinnedMap = useSettingsStore(st => st.settings.pinnedCollections);
  const pinnedIds = (activeWorkspace && pinnedMap?.[activeWorkspace._id]) || [];
  const isPinned = pinnedIds.includes(collection._id);
  const togglePin = () => {
    if (!activeWorkspace) return;
    const ids = isPinned ? pinnedIds.filter(id => id !== collection._id) : [...pinnedIds, collection._id];
    useSettingsStore.getState().updateSettings({ pinnedCollections: { ...pinnedMap, [activeWorkspace._id]: ids } });
  };

  // The tree says which collections have a stored WSDL (hasSchemas); the list read on expand wins once loaded.
  const hasSchemas = useCollectionSchemas((st) => (st.byCollection[collection._id] ? st.byCollection[collection._id].length > 0 : !!(collection as any).hasSchemas));
  // The stored WSDLs decide whether "New SOAP request…" is offered; read once the collection is opened.
  useEffect(() => { if (isOpen) void useCollectionSchemas.getState().load(collection._id); }, [isOpen, collection._id]);
  const menuOptions = forRole(canEdit, [
    ...(isTouch() ? [{ label: 'New Request', onClick: () => { if (!isOpen) onToggle(); setCreating('request'); } }] : []),
    { label: 'New Folder', onClick: () => { if (!isOpen) onToggle(); setCreating('folder'); } },
    ...(hasSchemas ? [
      { label: 'New SOAP request…', testId: 'context-menu-new-soap-request', onClick: () => openSoapPicker(collection._id, null) },
      { label: 'Refresh WSDL…', testId: 'context-menu-refresh-wsdl', onClick: () => useWsdlRefresh.getState().open(collection._id) },
    ] : []),
    { label: 'Rename', onClick: () => setIsRenaming(true), separator: true },
    { label: isPinned ? 'Unpin' : 'Pin to top', onClick: togglePin },
    { label: 'Edit settings', onClick: () => {
      const event = new CustomEvent('edit-group', { detail: { type: 'collection', id: collection._id, name: collection.name } });
      window.dispatchEvent(event);
    }},
    { label: 'Duplicate', separatorBefore: true, onClick: () => onDuplicate('collection', collection._id) },
    // Smart fork only makes sense from a shared workspace — the server
    // enforces "shared → the fork owner's own personal workspace" (see
    // routes/forks.ts), so offering it from inside the personal workspace
    // itself would just be a menu item that always errors.
    ...(!activeWorkspace?.isPersonal ? [{ label: 'Fork (Auto-sync)', onClick: () => {
      // The smart fork (auto-syncing copy — see ForkModal) vs. the plain
      // one-off duplicate above: this was previously only wired up as an
      // event listener with nothing anywhere dispatching it, making the
      // feature unreachable from the UI.
      const event = new CustomEvent('fork-collection', { detail: { id: collection._id, name: collection.name } });
      window.dispatchEvent(event);
    }}] : []),
    // Stops auto-sync for good: the fork keeps everything and becomes a regular collection.
    ...(isFork ? [{ label: 'Detach from source', onClick: () => setAskDetach(true) }] : []),
    { label: 'Run collection', separator: true, onClick: () => {
      const event = new CustomEvent('run-collection', { detail: { id: collection._id, name: collection.name } });
      window.dispatchEvent(event);
    }},
    { label: 'Share…', onClick: () => {
      const event = new CustomEvent('share-collection', { detail: { id: collection._id, name: collection.name } });
      window.dispatchEvent(event);
    }},
    { label: 'View Documentation', onClick: () => {
      const event = new CustomEvent('view-documentation', { detail: { id: collection._id, name: collection.name } });
      window.dispatchEvent(event);
    }},
    { label: 'Copy to workspace', separator: true, onClick: () => {
      const event = new CustomEvent('copy-to-workspace', { detail: { type: 'collection', id: collection._id, name: collection.name } });
      window.dispatchEvent(event);
    }},
    { label: 'Export', onClick: () => {
      const event = new CustomEvent('export-collection', { detail: { id: collection._id, name: collection.name } });
      window.dispatchEvent(event);
    }},
    { label: 'Delete', onClick: () => onDelete(collection._id, collection.name), danger: true, separator: true },
  ]);

  return (
    <div className="select-none">
      {askDetach && createPortal(
        <ConfirmModal title="Detach from source" confirmLabel="Detach" message={`Stop syncing "${collection.name}" from its source? Your copy stays; this can't be undone.`}
          onCancel={() => setAskDetach(false)} onConfirm={() => { setAskDetach(false); void detachFromSource(); }} />,
        document.body,
      )}
      <div
        data-testid="node-container"
        data-node-id={collection._id}
        onDragOver={handleDragOver}
          onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); showContextMenu({ x: e.clientX, y: e.clientY, items: menuOptions }); }}
          onDragLeave={handleDragLeave}
          onDrop={handleDrop}
        className={`flex items-center group px-2 py-1.5 rounded cursor-pointer transition-all ${
          isDragOver
            ? 'bg-primary/15 border border-primary text-text'
            : 'hover:bg-hover'
        }`}
        onClick={(e) => { if (!isRenaming) { e.stopPropagation(); onToggle(); } }}
        onDoubleClick={() => { if (canEdit) setIsRenaming(true); }}
      >
        <span className="mr-1 text-text-muted shrink-0">
          {isOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
        </span>
        <FolderIcon size={13} className="mr-2 text-text shrink-0" />
        {isRenaming ? (
          <InlineRename
            value={collection.name}
            onSave={async (name) => { await renameCollection(collection._id, name); setIsRenaming(false); }}
            onCancel={() => setIsRenaming(false)}
          />
        ) : (
          <span data-testid={`node-${collection.name}`} title={collection.name} className="flex-1 min-w-0 truncate text-sm font-medium text-text">{collection.name}</span>
        )}
        {!isRenaming && isFork && (
          <span title="Fork: syncs automatically from its source" className="shrink-0 mx-1 inline-flex">
            <GitFork size={12} className="text-text-muted" role="img" aria-label="Fork" data-testid={`fork-badge-${collection.name}`} />
          </span>
        )}
        {!isRenaming && forkSyncError && (
          <span title={`Fork sync is failing: ${forkSyncError}`} className="shrink-0 mx-1 inline-flex">
            <AlertTriangle
              size={13}
              className="text-warning"
              data-testid={`fork-sync-error-${collection.name}`}
            />
          </span>
        )}
        {!isRenaming && (
          <div className="opacity-60 group-hover:opacity-100 focus-within:opacity-100 pointer-coarse:opacity-100 flex items-center shrink-0">
            <button
              type="button"
              data-testid={`pin-${collection.name}`}
              aria-label={isPinned ? `Unpin ${collection.name}` : `Pin ${collection.name} to top`}
              aria-pressed={isPinned}
              title={isPinned ? 'Unpin' : 'Pin to top'}
              onClick={(e) => { e.stopPropagation(); togglePin(); }}
              className={`p-1 pointer-coarse:p-2.5 rounded hover:bg-hover focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary ${
                isPinned ? 'text-primary-strong dark:text-primary' : 'opacity-0 group-hover:opacity-100 focus-visible:opacity-100 pointer-coarse:hidden text-text-muted hover:text-text'
              }`}
            >
              <Pin size={12} aria-hidden="true" className={isPinned ? 'fill-current' : ''} />
            </button>
            {canEdit && (
              <button
                type="button"
                data-testid={`settings-${collection.name}`}
                aria-label={`Settings for ${collection.name}`}
                title="Collection Settings"
                onClick={(e) => { e.stopPropagation(); window.dispatchEvent(new CustomEvent('edit-group', { detail: { type: 'collection', id: collection._id, name: collection.name } })); }}
                className="p-1 pointer-coarse:p-2.5 rounded hover:bg-hover focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary opacity-0 group-hover:opacity-100 focus-visible:opacity-100 pointer-coarse:hidden text-text-muted hover:text-text"
              >
                <Settings size={12} aria-hidden="true" />
              </button>
            )}
            {canEdit && (
              <button
                type="button"
                data-testid="add-request-btn"
                aria-label={`Add request to ${collection.name}`}
                title="Add request"
                onClick={(e) => { e.stopPropagation(); if (!isOpen) onToggle(); setCreating('request'); }}
                className="w-0 p-0 overflow-hidden group-hover:w-auto group-hover:p-1 focus-visible:w-auto focus-visible:p-1 rounded hover:bg-hover focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary pointer-coarse:hidden text-text-muted hover:text-text"
              >
                <Plus size={13} aria-hidden="true" />
              </button>
            )}
            <ActionMenu options={menuOptions} />
          </div>
        )}
      </div>

      {isOpen && (
        <div className="ml-4 border-l border-border pl-2">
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
            className="w-full flex items-center gap-1.5 px-2 py-1 max-sm:py-2.5 pointer-coarse:py-2.5 text-xs text-text-muted hover:text-text cursor-pointer rounded hover:bg-hover mt-0.5"
            onClick={() => setCreating('request')}
            style={{ display: isLoading || !canEdit || creating || childFolders.length > 0 || childRequests.length > 0 ? 'none' : 'flex' }}
          >
            <FilePlus size={11} aria-hidden="true" />
            <span>Add request</span>
          </button>
        </div>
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
        placeholder="Filter requests..."
        aria-label="Filter requests"
        value={value}
        onChange={e => setValue(e.target.value)}
        className="flex-1 bg-transparent text-xs text-text placeholder-text-muted outline-none py-1 max-sm:py-2.5 pointer-coarse:py-2.5"
      />
      {value && (
        <button onClick={() => setValue('')} aria-label="Clear filter" className="text-text-muted hover:text-text pointer-coarse:p-2">
          <X size={12} aria-hidden="true" />
        </button>
      )}
    </>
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

  const [creatingCollection, setCreatingCollection] = useState(false);
  const [confirmConfig, setConfirmConfig] = useState<ConfirmConfig>({ isOpen: false, title: '', message: '', onConfirm: () => {} });
  const [moveConfig, setMoveConfig] = useState<MoveConfig>({ isOpen: false, requestId: '', requestName: '' });
  const [runnerConfig, setRunnerConfig] = useState<{ isOpen: boolean; collectionId: string; collectionName: string }>({
    isOpen: false,
    collectionId: '',
    collectionName: '',
  });
  const [variablesConfig, setVariablesConfig] = useState<{ isOpen: boolean; collectionId: string; collectionName: string; type: 'collection' | 'folder'; tab?: 'wsdl' }>({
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
  const [docsConfig, setDocsConfig] = useState<{ isOpen: boolean; collectionId: string; collectionName: string }>({
    isOpen: false,
    collectionId: '',
    collectionName: '',
  });
  const [forkConfig, setForkConfig] = useState<{ isOpen: boolean; collectionId: string; collectionName: string }>({ isOpen: false, collectionId: '', collectionName: '' });
  const [shareConfig, setShareConfig] = useState<{ isOpen: boolean; collectionId: string; collectionName: string }>({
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
        title: 'Delete Folder',
        message: `Are you sure you want to delete folder "${ev.detail.name}"?`,
        onConfirm: () => { setConfirmConfig(c => ({ ...c, isOpen: false })); deleteFolder(ev.detail.id); },
      });
    };
    const handleDeleteRequest = (e: Event) => {
      const ev = e as CustomEvent;
      setConfirmConfig({
        isOpen: true,
        title: 'Delete request',
        message: `Are you sure you want to delete request "${ev.detail.name}"?`,
        onConfirm: () => { setConfirmConfig(c => ({ ...c, isOpen: false })); deleteRequest(ev.detail.id); },
      });
    };
    const handleMoveRequest = (e: Event) => {
      const ev = e as CustomEvent;
      setMoveConfig({ isOpen: true, requestId: ev.detail.id, requestName: ev.detail.name });
    };
    const handleExportCollection = (e: Event) => {
      const ev = e as CustomEvent;
      void exportCollection(ev.detail.id, ev.detail.name);
    };
    const handleRunCollection = (e: Event) => {
      const ev = e as CustomEvent;
      setRunnerConfig({ isOpen: true, collectionId: ev.detail.id, collectionName: ev.detail.name });
    };
    const handleEditVariables = (e: Event) => {
      const ev = e as CustomEvent;
      setVariablesConfig({ isOpen: true, collectionId: ev.detail.id, collectionName: ev.detail.name, type: ev.detail.type, tab: ev.detail.tab });
    };
    const handleCopyToWorkspace = (e: Event) => {
      const ev = e as CustomEvent;
      setCopyToWorkspaceConfig({ isOpen: true, type: ev.detail.type, sourceId: ev.detail.id, sourceName: ev.detail.name });
    };
    const handleViewDocumentation = (e: Event) => {
      const { id, name } = (e as CustomEvent).detail;
      setDocsConfig({ isOpen: true, collectionId: id, collectionName: name });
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
  }, [deleteFolder, deleteRequest, foldersByCollection, requestsByFolder, collections]);



  // The server serialises the whole tree (FEAT-10), so an export no longer
  // depends on which folders the sidebar happens to have loaded, and it
  // round-trips through Import > File.
  const exportCollection = async (id: string, name: string) => {
    try {
      const res = await api.get(`/collections/${id}/export`, { params: { includeSecrets: 'true' } });
      const blob = new Blob([JSON.stringify(res.data, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${name.replace(/\s+/g, '_')}.reqSpace_collection.json`;
      a.click();
      URL.revokeObjectURL(url);
      useToastStore.getState().addToast('success', `Exported “${name}”`);
    } catch (err: any) {
      useToastStore.getState().addToast('error', err?.response?.data?.message || 'Export failed');
    }
  };

  const handleCollectionDelete = (id: string, name: string) => {
    setConfirmConfig({
      isOpen: true,
      title: 'Delete Collection',
      message: `Delete "${name}"? All folders and requests inside will be permanently removed.`,
      onConfirm: () => {
        setConfirmConfig(c => ({ ...c, isOpen: false }));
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
      if (!first || !canEdit) return;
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
  const pinnedMap = useSettingsStore(st => st.settings.pinnedCollections);
  const pinned = new Set((activeWorkspace && pinnedMap?.[activeWorkspace._id]) || []);
  // Pinned collections first; the chosen sort applies within each group.
  filteredCollections.sort((a, b) => (Number(pinned.has(b._id)) - Number(pinned.has(a._id))) || bySortMode(a, b));

  return (
    <>
      <div className="w-full h-full text-sm text-text bg-surface flex flex-col">
        {/* Filter, sort and new collection share one row (the tab strip above already names the panel). */}
        <div className="px-2 py-1.5 border-b border-border flex items-center gap-1">
          <div className="flex flex-1 min-w-0 items-center bg-border rounded px-2 gap-1">
            <Search size={12} className="text-text-muted shrink-0" />
            <TreeFilterInput onChange={setDebouncedFilter} />
          </div>
          <label htmlFor="collection-sort-select" className="sr-only">Sort</label>
          <select
            id="collection-sort-select"
            data-testid="collection-sort-select"
            aria-label="Sort collections"
            title="Sort collections"
            value={sortMode}
            onChange={(e) => setSortMode(e.target.value as CollectionSort)}
            className="w-[4.5rem] pointer-coarse:py-2.5 bg-transparent text-xs font-normal text-text-muted hover:text-text cursor-pointer rounded focus:outline-none focus-visible:ring-1 focus-visible:ring-primary"
          >
            <option value="manual">Manual</option>
            <option value="created">Created</option>
            <option value="updated">Last updated</option>
            <option value="name">Name</option>
          </select>
          {canEdit && <button
            data-testid="new-collection-btn"
            className="p-1 pointer-coarse:p-2.5 rounded hover:bg-hover text-text-muted hover:text-text transition-colors shrink-0"
            title="New Collection"
            aria-label="New collection"
            onClick={handleCreateCollection}
          >
            <Plus size={16} aria-hidden="true" />
          </button>}
        </div>

        {/* Tree */}
        <div className="p-2 flex-1 overflow-y-auto space-y-0.5">
          {collections.length === 0 && !creatingCollection ? (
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
              <p className="text-xs text-text-muted">No results for "{debouncedFilter}"</p>
            </div>
          ) : (
            <FilterContext.Provider value={visibleIds}>
            {filteredCollections.map(collection => (
              <CollectionNode
                key={collection._id}
                collection={collection}
                isOpen={openCollectionIds.has(collection._id) || !!filterLower}
                onDelete={stableHandlers.onDelete}
                onDuplicate={stableHandlers.onDuplicate}
                onMoveRequest={stableHandlers.onMoveRequest}
              />
            ))}
            </FilterContext.Provider>
          )}
          {creatingCollection && activeWorkspace && (
            <InlineCreateRow
              icon={<FolderIcon size={13} aria-hidden="true" />}
              label="Collection name"
              onCreate={(name) => createCollection(activeWorkspace._id, name)}
              onDone={() => setCreatingCollection(false)}
            />
          )}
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
          onClose={() => setMoveConfig(m => ({ ...m, isOpen: false }))}
        />
      )}

      {runnerConfig.isOpen && (
        <CollectionRunnerModal
          collectionId={runnerConfig.collectionId}
          collectionName={runnerConfig.collectionName}
          onClose={() => setRunnerConfig(r => ({ ...r, isOpen: false }))}
        />
      )}

      {variablesConfig.isOpen && (
        <GroupEditModal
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
          onInviteToWorkspace={() => { setShareConfig({ ...shareConfig, isOpen: false }); openMembers(); }}
          onClose={() => setShareConfig({ ...shareConfig, isOpen: false })}
        />
      )}
      </>, document.body)}
    </>
  );
};

export default CollectionExplorer;
