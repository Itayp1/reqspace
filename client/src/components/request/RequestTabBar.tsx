import React, { useState, useEffect } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useRequestStore } from '../../store/requestStore';
import { Plus, X, Settings, Plug, AlertTriangle } from 'lucide-react';

export const RequestTabBar: React.FC = () => {
  // Selector + shallow compare: this bar only needs the tab list/active id
  // and stable action refs — without this it re-renders on every keystroke
  // typed anywhere in the request editor (URL, headers, body, scripts...),
  // since those all flow through the same store's activeRequest/tabs fields.
  const { tabs, activeTabId, selectTab, closeTab, newTab, duplicateTab, closeAllToRight, closeAllToLeft, closeOtherTabs, reorderTabs } = useRequestStore(
    useShallow((state) => ({
      tabs: state.tabs,
      activeTabId: state.activeTabId,
      selectTab: state.selectTab,
      closeTab: state.closeTab,
      newTab: state.newTab,
      duplicateTab: state.duplicateTab,
      closeAllToRight: state.closeAllToRight,
      closeAllToLeft: state.closeAllToLeft,
      closeOtherTabs: state.closeOtherTabs,
      reorderTabs: state.reorderTabs,
    }))
  );
  const [contextMenu, setContextMenu] = useState<{ x: number, y: number, tabId: string } | null>(null);
  const [draggedTabId, setDraggedTabId] = useState<string | null>(null);
  const [dragOverTabId, setDragOverTabId] = useState<{ id: string, pos: 'before'|'after' } | null>(null);

  useEffect(() => {
    const handleClickOutside = () => setContextMenu(null);
    const handleEscape = (e: KeyboardEvent) => { if (e.key === 'Escape') setContextMenu(null); };
    window.addEventListener('click', handleClickOutside);
    // Capture phase: any other right-click (e.g. the URL field's menu) closes this one first; a tab's own handler then reopens it.
    window.addEventListener('contextmenu', handleClickOutside, true);
    window.addEventListener('keydown', handleEscape);
    return () => {
      window.removeEventListener('click', handleClickOutside);
      window.removeEventListener('contextmenu', handleClickOutside, true);
      window.removeEventListener('keydown', handleEscape);
    };
  }, []);

  // On a narrow screen the active tab can sit outside the scrolled strip.
  useEffect(() => {
    if (activeTabId) document.querySelector(`[data-testid="tab-${CSS.escape(activeTabId)}"]`)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [activeTabId]);

  const getMethodColor = (method?: string) => {
    switch (method?.toUpperCase()) {
      case 'GET': return 'text-get';
      case 'POST': return 'text-post';
      case 'PUT': return 'text-put';
      case 'DELETE': return 'text-delete';
      case 'PATCH': return 'text-patch';
      default: return 'text-text-muted';
    }
  };

  
  const handleDragStart = (e: React.DragEvent, tabId: string) => {
    e.dataTransfer.setData('text/plain', tabId);
    e.dataTransfer.effectAllowed = 'move';
    setDraggedTabId(tabId);
  };

  const handleDragOver = (e: React.DragEvent, tabId: string) => {
    e.preventDefault();
    if (tabId === draggedTabId) return;
    
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const pos = x < rect.width / 2 ? 'before' : 'after';
    
    setDragOverTabId({ id: tabId, pos });
  };

  const handleDragLeave = (e: React.DragEvent) => {
    // dragleave also fires when the pointer crosses into one of the tab's own
    // children (the method label, the dirty dot, the close button), which
    // made the insertion line flicker off mid-drag. Only clear it when the
    // pointer has actually left the tab.
    const next = e.relatedTarget as Node | null;
    if (next && e.currentTarget.contains(next)) return;
    setDragOverTabId(null);
  };

  const handleDrop = (e: React.DragEvent, targetId: string) => {
    e.preventDefault();
    if (!draggedTabId || draggedTabId === targetId) {
      setDraggedTabId(null);
      setDragOverTabId(null);
      return;
    }

    // Derive the side from the drop event itself rather than from
    // dragOverTabId. A dragleave fires whenever the pointer crosses into a
    // child element of the tab, which nulls dragOverTabId — so a drop landing
    // on, say, the close button used to silently do nothing.
    const rect = e.currentTarget.getBoundingClientRect();
    const pos = (e.clientX - rect.left) < rect.width / 2 ? 'before' : 'after';

    reorderTabs(draggedTabId, targetId, pos);
    setDraggedTabId(null);
    setDragOverTabId(null);
  };

  // Bulk closes from the context menu went straight through, discarding any
  // unsaved edits in the tabs they removed without a word. Ask first, the
  // same way the x button does for a single tab.
  const runCloseAction = async (tabIdsToClose: string[], action: () => void) => {
    setContextMenu(null);
    const dirty = tabs.filter(t => t.tabId && tabIdsToClose.includes(t.tabId) && t.isDirty);
    if (dirty.length) {
      const { customConfirm } = await import('../../utils/dialog');
      const msg = dirty.length === 1
        ? 'A tab you are closing has unsaved changes. Close it without saving?'
        : `${dirty.length} tabs you are closing have unsaved changes. Close them without saving?`;
      if (!(await customConfirm('Unsaved Changes', msg, 'Close anyway'))) return;
    }
    action();
  };

  const tabIdsWhere = (pred: (index: number, pivot: number) => boolean, pivotId: string) => {
    const pivot = tabs.findIndex(t => t.tabId === pivotId);
    return tabs.map((t, i) => (pred(i, pivot) ? t.tabId : undefined)).filter((id): id is string => !!id);
  };

  const handleClose = async (e: React.MouseEvent, tab: any) => {
    e.stopPropagation();
    if (tab.isDirty) {
      const { customConfirm } = await import('../../utils/dialog');
      if (!(await customConfirm('Unsaved Changes', 'You have unsaved changes. Are you sure you want to close this tab without saving?', 'Close anyway'))) {
        return;
      }
    }
    closeTab(tab.tabId!);
  };

  return (
    <div className="flex items-center bg-surface border-b border-border overflow-x-auto scrollbar-hide px-2 h-9 select-none relative">
      <div className="flex items-center gap-1 flex-1 min-w-0">
        {tabs.map((tab) => {
          const isActive = tab.tabId === activeTabId;
          // The side a drop on this tab would land on — rendered as the
          // insertion line below, and the only cue a dragging user gets.
          const dropPos = dragOverTabId && dragOverTabId.id === tab.tabId ? dragOverTabId.pos : undefined;

          return (
            <div
              key={tab.tabId}
              data-testid={`tab-${tab.tabId}`}
              data-drop-pos={dropPos}
              draggable
              onDragStart={(e) => handleDragStart(e, tab.tabId!)}
                onDragOver={(e) => handleDragOver(e, tab.tabId!)}
                onDragLeave={handleDragLeave}
                onDrop={(e) => handleDrop(e, tab.tabId!)}
              onAuxClick={(e) => {
                 if (e.button === 1) handleClose(e, tab);
              }}
              onContextMenu={(e) => {
                e.preventDefault();
                setContextMenu({ x: e.clientX, y: e.clientY, tabId: tab.tabId! });
              }}
              onClick={() => selectTab(tab.tabId!)}
              className={`group relative flex items-center gap-2 px-3 py-1 text-xs rounded-t cursor-pointer border-t-2 transition-colors max-w-[180px] shrink-0 ${
                isActive
                  ? 'bg-background border-primary text-text font-medium shadow-xs'
                  : 'border-transparent text-text-muted hover:text-text hover:bg-background/60'
              }`}
            >
              {dropPos && (
                <span
                  aria-hidden="true"
                  className={`absolute top-0 bottom-0 w-0.5 bg-primary ${
                    dropPos === 'before' ? 'left-0' : 'right-0'
                  }`}
                />
              )}
              {tab.tabType === 'environment' ? (
                <Settings className="w-3 h-3 text-primary shrink-0" />
              ) : (
                <span className={`text-[10px] font-bold ${getMethodColor(tab.method)} shrink-0`}>
                  {tab.method || 'GET'}
                </span>
              )}
              <span className="truncate flex-1 font-sans" title={tab.name}>{tab.name}</span>
              {tab.isConflicted && (
                <AlertTriangle data-testid="conflict-indicator" aria-label="Conflicted with server version" className="w-3 h-3 text-amber-500 shrink-0"><title>Conflicted with server version</title></AlertTriangle>
              )}
              {tab.isDirty && !tab.isConflicted && (
                <div data-testid="dirty-indicator" role="img" aria-label="Unsaved changes" className="w-1.5 h-1.5 rounded-full bg-primary-strong dark:bg-primary shrink-0" title="Unsaved changes" />
              )}
              
              <div className="flex items-center">
                <button
                  data-testid="close-tab-btn"
                  onClick={(e) => handleClose(e, tab)}
                  className="opacity-60 group-hover:opacity-100 focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-primary p-0.5 pointer-coarse:p-2 max-sm:p-2 pointer-coarse:min-w-8 pointer-coarse:min-h-8 max-sm:min-w-8 max-sm:min-h-8 inline-flex items-center justify-center pointer-coarse:opacity-100 hover:bg-border rounded text-text-muted hover:text-text transition-opacity"
                  title="Close tab"
                  aria-label="Close tab"
                >
                  <X size={12} />
                </button>
              </div>
            </div>
          );
        })}

        <button
          data-testid="new-tab-btn"
          onClick={newTab}
          className="p-1 pointer-coarse:p-2.5 max-sm:p-2.5 text-text-muted hover:text-text hover:bg-border rounded transition-colors ml-1"
          title="New request tab"
          aria-label="New request tab"
        >
          <Plus size={14} />
        </button>
        <button
          data-testid="new-connection-btn"
          onClick={useRequestStore.getState().newConnectionTab}
          className="p-1 pointer-coarse:py-2.5 max-sm:py-2.5 text-text-muted hover:text-text hover:bg-border rounded transition-colors ml-1 text-xs flex items-center gap-1"
          title="New connection tab"
          aria-label="New connection tab"
        >
          <Plug size={12} aria-hidden="true" />
          Connection
        </button>
      </div>

      {contextMenu && (
        <div 
          className="fixed z-50 bg-background border border-border rounded shadow-lg py-1 min-w-[180px] whitespace-nowrap text-sm text-text"
          style={{ top: contextMenu.y, left: contextMenu.x }}
        >
          {tabs.find(t => t.tabId === contextMenu.tabId)?.tabType !== 'environment' && (
            <div data-testid="tab-menu-duplicate" className="px-3 py-1.5 hover:bg-surface cursor-pointer" onClick={() => { const id = contextMenu.tabId; setContextMenu(null); duplicateTab(id); }}>Duplicate Tab</div>
          )}
          <div data-testid="tab-menu-close" className="px-3 py-1.5 hover:bg-surface cursor-pointer" onClick={() => { const id = contextMenu.tabId; void runCloseAction([id], () => closeTab(id)); }}>Close Tab</div>
          <div data-testid="tab-menu-close-others" className="px-3 py-1.5 hover:bg-surface cursor-pointer" onClick={() => { const id = contextMenu.tabId; void runCloseAction(tabIdsWhere((i, p) => i !== p, id), () => closeOtherTabs(id)); }}>Close Other Tabs</div>
          <div data-testid="tab-menu-close-right" className="px-3 py-1.5 hover:bg-surface cursor-pointer" onClick={() => { const id = contextMenu.tabId; void runCloseAction(tabIdsWhere((i, p) => i > p, id), () => closeAllToRight(id)); }}>Close All to the Right</div>
          <div data-testid="tab-menu-close-left" className="px-3 py-1.5 hover:bg-surface cursor-pointer" onClick={() => { const id = contextMenu.tabId; void runCloseAction(tabIdsWhere((i, p) => i < p, id), () => closeAllToLeft(id)); }}>Close All to the Left</div>
        </div>
      )}
    </div>
  );
};

export default RequestTabBar;
