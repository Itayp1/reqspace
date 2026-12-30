import React, { useState, useEffect, useRef, useLayoutEffect, useCallback } from 'react';
import { Menu, type MenuItem } from '../common/Menu';
import { useShallow } from 'zustand/react/shallow';
import { useRequestStore, type ActiveRequest } from '../../store/requestStore';
import { useAuthStore } from '../../store/authStore';
import { useSaveCloseStore } from '../../hooks/useSaveAndClose';
import { useSettingsStore, getMaxOpenTabs } from '../../store/settingsStore';
import { DEFAULT_SHORTCUTS, formatShortcut, matchesShortcut } from '../../utils/shortcuts';
import { Plus, X, Settings, Plug, AlertTriangle, Loader2, ChevronLeft, ChevronRight, ChevronDown } from 'lucide-react';
import { canEditCollection, isUnsavedTab } from '../../utils/collectionAccess';
import { useEnvironmentStore } from '../../store/environmentStore';
import { AskShield, EnvDot } from '../environment/EnvMark';
import { asks, colorOf } from '../../utils/envSettings';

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

/** Short type label of a tab: its method, or ENV / WS / SNAP. Shared with the limit dialog. */
export const tabKindLabel = (t: ActiveRequest) =>
  t.tabType === 'environment' ? 'ENV' : t.tabType === 'snapshot' ? 'SAVED' : t.tabType === 'connection' ? (t.method || 'WS') : (t.method || 'GET');
export const tabKindColor = (t: ActiveRequest) =>
  t.tabType === 'environment' ? 'text-primary-strong dark:text-primary' : t.tabType === 'request' || !t.tabType ? getMethodColor(t.method) : 'text-text-muted';

const EDGE = 48; // px: auto-scroll zone at each end of the strip while dragging

async function confirmDirty(count: number) {
  if (!count) return true;
  const { customConfirm } = await import('../../utils/dialog');
  const msg = count === 1
    ? 'A tab you are closing has unsaved changes. Close it without saving?'
    : `${count} tabs you are closing have unsaved changes. Close them without saving?`;
  return customConfirm('Unsaved changes', msg, 'Close anyway');
}

export const RequestTabBar: React.FC = () => {
  // Selector + shallow compare: this bar only needs the tab list/active id
  // and stable action refs — without this it re-renders on every keystroke
  // typed anywhere in the request editor (URL, headers, body, scripts...),
  // since those all flow through the same store's activeRequest/tabs fields.
  const { tabs, activeTabId, selectTab, closeTab, newTab, duplicateTab, closeAllToRight, closeAllToLeft, closeOtherTabs, moveTab } = useRequestStore(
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
      moveTab: state.moveTab,
    }))
  );
  const sendingTabs = useRequestStore((s) => s.sendingTabs);
  // An environment tab with a color or a question shows its dot (and shield) instead of the gear.
  const environments = useEnvironmentStore((s) => s.environments);
  const markedEnv = (id?: string) => environments.find((e) => e._id === id && (colorOf(e) || asks(e)));
  const shortcuts = useSettingsStore((s) => s.settings.shortcuts);
  useSettingsStore((s) => s.settings.maxOpenTabs); // re-render when the limit changes
  const limit = getMaxOpenTabs();
  const keyLeft = shortcuts?.moveTabLeft || DEFAULT_SHORTCUTS.moveTabLeft;
  const keyRight = shortcuts?.moveTabRight || DEFAULT_SHORTCUTS.moveTabRight;
  const keyNew = shortcuts?.newTab || DEFAULT_SHORTCUTS.newTab;
  const keyClose = shortcuts?.closeTab || DEFAULT_SHORTCUTS.closeTab;
  const keyNext = shortcuts?.nextTab || DEFAULT_SHORTCUTS.nextTab;
  const keyPrev = shortcuts?.prevTab || DEFAULT_SHORTCUTS.prevTab;

  const [contextMenu, setContextMenu] = useState<{ x: number, y: number, tabId: string } | null>(null);
  const [draggedTabId, setDraggedTabId] = useState<string | null>(null);
  const [drop, setDrop] = useState<{ index: number; left: number } | null>(null);
  const [overflow, setOverflow] = useState({ any: false, left: false, right: false });
  const [listOpen, setListOpen] = useState(false);
  const [announce, setAnnounce] = useState('');
  const stripRef = useRef<HTMLDivElement>(null);
  const drag = useRef<{ id: string; x: number; rawX: number; raf: number } | null>(null);
  // A move the next render should finish: scroll the tab into view, flash it, refocus it if it had focus.
  const pendingMove = useRef<{ id: string; focus: boolean } | null>(null);

  const tabEl = (id: string) => stripRef.current?.querySelector<HTMLElement>(`[data-testid="tab-${CSS.escape(id)}"]`) ?? null;
  const tabFocusEl = (id: string) => tabEl(id)?.querySelector<HTMLElement>('[role="tab"]') ?? null;

  // On a narrow screen the active tab can sit outside the scrolled strip.
  useEffect(() => {
    if (activeTabId) tabEl(activeTabId)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    // The arrows appear after the tabs overflow and take width from the strip, so scroll again then.
  }, [activeTabId, tabs.length, overflow.any]);

  // Arrows and fades only when the tabs overflow.
  const updateOverflow = useCallback(() => {
    const el = stripRef.current;
    if (!el) return;
    const any = el.scrollWidth > el.clientWidth + 1;
    const next = { any, left: any && el.scrollLeft > 0, right: any && el.scrollLeft + el.clientWidth < el.scrollWidth - 1 };
    setOverflow((o) => (o.any === next.any && o.left === next.left && o.right === next.right ? o : next));
  }, []);
  useLayoutEffect(updateOverflow, [tabs, updateOverflow]);
  useEffect(() => {
    const el = stripRef.current;
    if (!el) return;
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(updateOverflow) : null;
    ro?.observe(el);
    // A vertical wheel scrolls the strip sideways (non-passive: it must preventDefault).
    const wheel = (e: WheelEvent) => {
      if (Math.abs(e.deltaY) <= Math.abs(e.deltaX) || el.scrollWidth <= el.clientWidth) return;
      el.scrollLeft += e.deltaY;
      e.preventDefault();
    };
    el.addEventListener('wheel', wheel, { passive: false });
    return () => { ro?.disconnect(); el.removeEventListener('wheel', wheel); };
  }, [updateOverflow]);

  // Finish a move once the new order is on screen.
  useEffect(() => {
    const m = pendingMove.current;
    if (!m) return;
    pendingMove.current = null;
    const el = tabEl(m.id);
    if (!el) return;
    el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    if (m.focus) tabFocusEl(m.id)?.focus();
    if (!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      el.animate?.([{ backgroundColor: 'var(--color-info-subtle)' }, { backgroundColor: 'transparent' }], { duration: 600, easing: 'ease-out' });
    }
  }, [tabs]);

  const doMove = useCallback((id: string, toIndex: number, focus = false) => {
    const st = useRequestStore.getState();
    const from = st.tabs.findIndex((t) => t.tabId === id);
    const to = Math.max(0, Math.min(st.tabs.length - 1, toIndex));
    if (from === -1 || from === to) return;
    pendingMove.current = { id, focus };
    moveTab(id, to);
    setAnnounce(`Moved “${st.tabs[from].name}” to position ${to + 1} of ${st.tabs.length}`);
  }, [moveTab]);

  // moveTabLeft / moveTabRight: the focused tab, else the active one (window, capture phase).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const left = matchesShortcut(e, keyLeft);
      if (!left && !matchesShortcut(e, keyRight)) return;
      const focused = (document.activeElement as HTMLElement | null)?.closest?.('[data-tab-id]')?.getAttribute('data-tab-id');
      const st = useRequestStore.getState();
      const id = focused || st.activeTabId;
      if (!id || !st.tabs.length) return;
      e.preventDefault();
      const i = st.tabs.findIndex((t) => t.tabId === id);
      if (i === -1) return;
      doMove(id, left ? i - 1 : i + 1, !!focused);
    };
    window.addEventListener('keydown', onKey, { capture: true });
    return () => window.removeEventListener('keydown', onKey, { capture: true });
  }, [keyLeft, keyRight, doMove]);

  // ── Drag ────────────────────────────────────────────────────────────────
  /** Insertion index (0..n) for a pointer x: before the first tab whose mid-point is right of it, else the end. */
  const insertionAt = (x: number) => {
    const els = Array.from(stripRef.current?.querySelectorAll<HTMLElement>('[data-tab-id]') ?? []);
    for (let k = 0; k < els.length; k++) {
      const r = els[k].getBoundingClientRect();
      if (x < r.left + r.width / 2) return k;
    }
    return els.length;
  };
  /** Like insertionAt, but a pointer right of the strip (the arrow, +, list buttons) means the end, left of it the start. */
  const dropIndexAt = (x: number) => {
    const r = stripRef.current!.getBoundingClientRect();
    return x >= r.right ? stripRef.current!.querySelectorAll('[data-tab-id]').length : x < r.left ? 0 : insertionAt(x);
  };
  const lineAt = (index: number) => {
    const strip = stripRef.current!;
    const els = Array.from(strip.querySelectorAll<HTMLElement>('[data-tab-id]'));
    const sr = strip.getBoundingClientRect();
    const x = index < els.length ? els[index].getBoundingClientRect().left - 3 : (els.at(-1)?.getBoundingClientRect().right ?? sr.left) + 1;
    return x - sr.left + strip.scrollLeft;
  };
  const updateDrop = () => {
    const d = drag.current;
    if (!d || !d.x) return;
    const index = dropIndexAt(d.rawX);
    const left = lineAt(index);
    setDrop((p) => (p && p.index === index && p.left === left ? p : { index, left }));
  };
  const endDrag = () => {
    if (drag.current) cancelAnimationFrame(drag.current.raf);
    drag.current = null;
    setDraggedTabId(null);
    setDrop(null);
  };
  const handleDragStart = (e: React.DragEvent, tabId: string) => {
    e.dataTransfer.setData('text/plain', tabId);
    e.dataTransfer.effectAllowed = 'move';
    setDraggedTabId(tabId);
    drag.current = { id: tabId, x: 0, rawX: 0, raf: 0 };
    // Auto-scroll: while the pointer is within EDGE px of an end, scroll every frame, faster nearer the edge.
    const tick = () => {
      const d = drag.current;
      const strip = stripRef.current;
      if (!d || !strip) return;
      const r = strip.getBoundingClientRect();
      if (d.x && d.x < r.left + EDGE) strip.scrollLeft -= Math.ceil((r.left + EDGE - d.x) / 3);
      else if (d.x && d.x > r.right - EDGE) strip.scrollLeft += Math.ceil((d.x - (r.right - EDGE)) / 3);
      updateDrop();
      d.raf = requestAnimationFrame(tick);
    };
    drag.current.raf = requestAnimationFrame(tick);
  };
  // The whole bar takes the drop: past the last tab (empty area, the buttons) means "at the end".
  const handleBarDragOver = (e: React.DragEvent) => {
    if (!drag.current) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    const r = stripRef.current!.getBoundingClientRect();
    drag.current.x = Math.max(r.left + 1, Math.min(e.clientX, r.right - 1));
    drag.current.rawX = e.clientX;
    updateDrop();
  };
  // Left the bar for the rest of the page: stop auto-scrolling and hide the line until the pointer comes back.
  const handleBarDragLeave = (e: React.DragEvent) => {
    if (!drag.current || e.currentTarget.contains(e.relatedTarget as Node | null)) return;
    drag.current.x = 0;
    setDrop(null);
  };
  // The dragged tab was closed mid-drag (e.g. another client deleted its request): its dragend never reaches React.
  useEffect(() => {
    if (draggedTabId && !tabs.some((t) => t.tabId === draggedTabId)) endDrag();
  }, [tabs, draggedTabId]);
  const handleBarDrop = (e: React.DragEvent) => {
    const d = drag.current;
    if (!d) return;
    e.preventDefault();
    const index = dropIndexAt(e.clientX);
    const from = useRequestStore.getState().tabs.findIndex((t) => t.tabId === d.id);
    endDrag();
    if (from !== -1) doMove(d.id, index > from ? index - 1 : index);
  };

  // ── Close ───────────────────────────────────────────────────────────────
  // Bulk closes from the context menu went straight through, discarding any
  // unsaved edits in the tabs they removed without a word. Ask first, the
  // same way the x button does for a single tab.
  const runCloseAction = async (tabIdsToClose: string[], action: () => void) => {
    setContextMenu(null);
    const dirty = tabs.filter(t => t.tabId && tabIdsToClose.includes(t.tabId) && isUnsavedTab(t));
    if (!(await confirmDirty(dirty.length))) return;
    action();
  };

  const tabIdsWhere = (pred: (index: number, pivot: number) => boolean, pivotId: string) => {
    const pivot = tabs.findIndex(t => t.tabId === pivotId);
    return tabs.map((t, i) => (pred(i, pivot) ? t.tabId : undefined)).filter((id): id is string => !!id);
  };

  // A saved response has nothing to save. An environment's edits live in its editor, so only the shown one can save.
  const canSaveTab = (tab: ActiveRequest) => {
    if (tab.tabType === 'snapshot') return false;
    // Personal variables are the user's own, whatever the role.
    if (tab.environmentId === 'profile-variables') return tab.tabId === activeTabId;
    if (tab.tabType === 'environment') { const { activeWorkspace, user } = useAuthStore.getState(); if (activeWorkspace && !['editor', 'owner'].includes(activeWorkspace.myRole) && !user?.isSuperAdmin) return false; }
    else if (!canEditCollection(tab.collectionId) || tab.lostAccess) return false;
    if (tab.tabType === 'environment') return tab.tabId === activeTabId;
    return true;
  };

  const closeOne = async (tab: ActiveRequest) => {
    if (isUnsavedTab(tab)) {
      const { unsavedChoice } = await import('../../utils/dialog');
      const choice = await unsavedChoice(tab.name, canSaveTab(tab));
      if (choice === 'save') {
        // The tab's own editor runs the normal save and closes the tab only if it went through.
        selectTab(tab.tabId!);
        useSaveCloseStore.setState({ tabId: tab.tabId! });
      }
      if (choice !== 'discard') return false;
    }
    closeTab(tab.tabId!);
    return true;
  };
  const handleClose = (e: React.MouseEvent, tab: ActiveRequest) => {
    e.stopPropagation();
    void closeOne(tab);
  };

  // New / close / next / previous tab (window, capture phase). Not under an open dialog.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const next = matchesShortcut(e, keyNext);
      const prev = matchesShortcut(e, keyPrev);
      const close = matchesShortcut(e, keyClose);
      const open = matchesShortcut(e, keyNew);
      if (!next && !prev && !close && !open) return;
      e.preventDefault();
      if (e.repeat || document.querySelector('[data-modal-overlay]')) return;
      const st = useRequestStore.getState();
      if (open) return st.newTab();
      const i = st.tabs.findIndex((t) => t.tabId === st.activeTabId);
      if (i === -1) return;
      if (close) return void closeOne(st.tabs[i]);
      st.selectTab(st.tabs[(i + (next ? 1 : -1) + st.tabs.length) % st.tabs.length].tabId!);
    };
    window.addEventListener('keydown', onKey, { capture: true });
    return () => window.removeEventListener('keydown', onKey, { capture: true });
  }); // no deps: closeOne reads this render's state

  // ── Keyboard on a focused tab (roving tabindex) ──────────────────────────
  const focusTabAt = (k: number) => {
    const els = Array.from(stripRef.current?.querySelectorAll<HTMLElement>('[role="tab"]') ?? []);
    if (!els.length) return;
    const el = els[(k + els.length) % els.length];
    els.forEach((x) => { x.tabIndex = -1; });
    el.tabIndex = 0;
    el.focus();
    el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  };
  const openMenuFor = (tabId: string, x: number, y: number) => {
    tabFocusEl(tabId)?.focus({ preventScroll: true }); // Escape gives the focus back to this tab
    setContextMenu({ x, y, tabId });
  };
  const handleTabKeyDown = (e: React.KeyboardEvent, tab: ActiveRequest, index: number) => {
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    if (e.key === 'ArrowRight') { e.preventDefault(); focusTabAt(index + 1); }
    else if (e.key === 'ArrowLeft') { e.preventDefault(); focusTabAt(index - 1); }
    else if (e.key === 'Home') { e.preventDefault(); focusTabAt(0); }
    else if (e.key === 'End') { e.preventDefault(); focusTabAt(tabs.length - 1); }
    else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); selectTab(tab.tabId!); }
    else if (e.key === 'Delete') {
      e.preventDefault();
      void closeOne(tab).then((closed) => { if (closed) requestAnimationFrame(() => focusTabAt(Math.min(index, useRequestStore.getState().tabs.length - 1))); });
    } else if ((e.key === 'F10' && e.shiftKey) || e.key === 'ContextMenu') {
      e.preventDefault();
      e.stopPropagation();
      const r = e.currentTarget.getBoundingClientRect();
      openMenuFor(tab.tabId!, r.left, r.bottom);
    }
  };

  const count = tabs.length;
  const level = count >= limit ? 'full' : count >= limit - 2 ? 'near' : 'normal';
  const menuIndex = contextMenu ? tabs.findIndex((t) => t.tabId === contextMenu.tabId) : -1;
  const menuTab = menuIndex >= 0 ? tabs[menuIndex] : undefined;
  const lastIndex = tabs.length - 1;
  const tabItems = (id: string): MenuItem[] => [
    ...(menuTab?.tabType !== 'environment' ? [{ label: 'Duplicate tab', testId: 'tab-menu-duplicate', onClick: () => duplicateTab(id) }] : []),
    { label: 'Move left', testId: 'tab-menu-move-left', kbd: formatShortcut(keyLeft), separator: true, disabled: menuIndex === 0, onClick: () => doMove(id, menuIndex - 1) },
    { label: 'Move right', testId: 'tab-menu-move-right', kbd: formatShortcut(keyRight), disabled: menuIndex === lastIndex, onClick: () => doMove(id, menuIndex + 1) },
    { label: 'Move to start', testId: 'tab-menu-move-start', disabled: menuIndex === 0, onClick: () => doMove(id, 0) },
    { label: 'Move to end', testId: 'tab-menu-move-end', disabled: menuIndex === lastIndex, onClick: () => doMove(id, lastIndex) },
    { label: 'Close tab', testId: 'tab-menu-close', kbd: formatShortcut(keyClose), separator: true, onClick: () => { void runCloseAction([id], () => closeTab(id)); } },
    { label: 'Close other tabs', testId: 'tab-menu-close-others', disabled: tabs.length < 2, onClick: () => { void runCloseAction(tabIdsWhere((i, p) => i !== p, id), () => closeOtherTabs(id)); } },
    { label: 'Close all to the right', testId: 'tab-menu-close-right', disabled: menuIndex === lastIndex, onClick: () => { void runCloseAction(tabIdsWhere((i, p) => i > p, id), () => closeAllToRight(id)); } },
    { label: 'Close all to the left', testId: 'tab-menu-close-left', disabled: menuIndex === 0, onClick: () => { void runCloseAction(tabIdsWhere((i, p) => i < p, id), () => closeAllToLeft(id)); } },
    { label: 'Close all tabs', testId: 'tab-menu-close-all', onClick: () => { void runCloseAction(tabs.map((t) => t.tabId!), () => { closeOtherTabs(id); closeTab(id); }); } },
  ];
  const scrollBy = (dir: 1 | -1) => { const el = stripRef.current; if (el) el.scrollBy({ left: dir * el.clientWidth * 0.8, behavior: 'smooth' }); };
  const arrowCls = 'shrink-0 w-6 h-7 inline-flex items-center justify-center rounded text-text-muted hover:not-disabled:bg-border hover:not-disabled:text-text disabled:opacity-40 max-sm:hidden';
  const toolBtn = 'hit p-1 max-sm:p-2.5 text-text-muted hover:text-text hover:bg-border rounded transition-colors';

  return (
    <div
      className="flex items-center bg-surface border-b border-border h-9 select-none relative pr-1"
      onDragOver={handleBarDragOver}
      onDragEnter={handleBarDragOver}
      onDragLeave={handleBarDragLeave}
      onDrop={handleBarDrop}
    >
      {overflow.any && (
        <button type="button" data-testid="tabs-scroll-left" className={`${arrowCls} ml-1`} aria-label="Scroll tabs left" title="Scroll tabs left" disabled={!overflow.left} onClick={() => scrollBy(-1)}>
          <ChevronLeft size={14} aria-hidden="true" />
        </button>
      )}
      <div className="relative flex-1 min-w-0 h-full flex">
        {overflow.left && <div aria-hidden="true" className="pointer-events-none absolute inset-y-0 left-0 w-6 z-[2] bg-linear-to-r from-surface to-transparent" />}
        <div
          ref={stripRef}
          role="tablist"
          aria-label="Open tabs"
          aria-orientation="horizontal"
          data-testid="open-tabs-strip"
          onScroll={updateOverflow}
          className="relative flex items-center gap-1 flex-1 min-w-0 h-full overflow-x-auto scrollbar-hide px-2"
        >
          {tabs.map((tab, index) => {
            const isActive = tab.tabId === activeTabId;
            // The tab a drop would land next to (kept for tests): 'before' this tab, or 'after' the last one.
            const dropPos = drop && draggedTabId && draggedTabId !== tab.tabId
              ? (drop.index === index ? 'before' : drop.index === tabs.length && index === lastIndex ? 'after' : undefined)
              : undefined;
            const title = `${tab.name}${isUnsavedTab(tab) ? ' · Unsaved' : ''}\nDrag to reorder · ${formatShortcut(keyLeft)} / ${formatShortcut(keyRight)}`;

            return (
              <div
                key={tab.tabId}
                data-testid={`tab-${tab.tabId}`}
                data-tab-id={tab.tabId}
                data-drop-pos={dropPos}
                role="presentation"
                title={title}
                draggable
                onDragStart={(e) => handleDragStart(e, tab.tabId!)}
                onDragEnd={endDrag}
                onAuxClick={(e) => {
                  if (e.button === 1) handleClose(e, tab);
                }}
                onContextMenu={(e) => {
                  e.preventDefault();
                  openMenuFor(tab.tabId!, e.clientX, e.clientY);
                }}
                onClick={() => selectTab(tab.tabId!)}
                className={`scroll-mx-8 group relative flex items-center gap-2 pl-3 pr-1 py-1 text-xs rounded-t border-t-2 transition-colors max-w-[180px] min-w-24 shrink-0 has-[[role=tab]:focus-visible]:ring-2 has-[[role=tab]:focus-visible]:ring-focus ${
                  draggedTabId ? 'cursor-grabbing' : 'cursor-grab'
                } ${draggedTabId === tab.tabId ? 'opacity-40' : ''} ${
                  isActive
                    ? 'bg-background border-primary text-text font-medium shadow-xs'
                    : 'border-transparent text-text-muted hover:text-text hover:bg-background/60'
                }`}
              >
                <div
                  role="tab"
                  aria-selected={isActive}
                  aria-posinset={index + 1}
                  aria-setsize={tabs.length}
                  tabIndex={isActive || (!activeTabId && index === 0) ? 0 : -1}
                  onKeyDown={(e) => handleTabKeyDown(e, tab, index)}
                  className="flex items-center gap-2 min-w-0 flex-1 outline-none"
                >
                  {tab.tabType === 'environment' ? (
                    markedEnv(tab.environmentId) ? <><EnvDot env={markedEnv(tab.environmentId)} testId={`tab-env-dot-${tab.environmentId}`} /><AskShield env={markedEnv(tab.environmentId)} testId="tab-env-asks" /></> :
                    <Settings className="w-3 h-3 text-primary-strong dark:text-primary shrink-0" aria-hidden="true" />
                  ) : (
                    <span className={`text-2xs font-bold ${tabKindColor(tab)} shrink-0`}>
                      {tabKindLabel(tab)}
                    </span>
                  )}
                  {sendingTabs[tab.tabId!] && <Loader2 data-testid="tab-sending-indicator" role="img" aria-label="Sending" className="w-3 h-3 animate-spin text-primary-strong dark:text-primary shrink-0" />}
                  <span dir="auto" className="truncate flex-1 text-left font-sans">{tab.name}</span>
                  {tab.isConflicted && (
                    <AlertTriangle data-testid="conflict-indicator" aria-label="Conflicted with server version" className="w-3 h-3 text-warning shrink-0"><title>Conflicted with server version</title></AlertTriangle>
                  )}
                  {isUnsavedTab(tab) && !tab.isConflicted && (
                    <div data-testid="dirty-indicator" role="img" aria-label="Unsaved" className="w-1.5 h-1.5 rounded-full bg-warning shrink-0" title="Unsaved" />
                  )}
                </div>
                <button
                  data-testid="close-tab-btn"
                  tabIndex={-1}
                  onClick={(e) => handleClose(e, tab)}
                  className="opacity-80 group-hover:opacity-100 focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-focus hit pointer-fine:max-sm:min-w-8 pointer-fine:max-sm:min-h-8 inline-flex items-center justify-center pointer-coarse:opacity-100 hover:bg-border rounded text-text-muted hover:text-text transition-opacity shrink-0"
                  title="Close tab"
                  aria-label="Close tab"
                >
                  <X size={12} />
                </button>
              </div>
            );
          })}
          {drop && (
            <span aria-hidden="true" data-testid="tabs-drop-line" style={{ left: drop.left }}
              className="pointer-events-none absolute top-[3px] bottom-0 w-0.5 rounded-sm bg-primary z-[3] before:content-[''] before:absolute before:-top-[3px] before:-left-[3px] before:border-4 before:border-transparent before:border-t-primary" />
          )}
        </div>
        {overflow.right && <div aria-hidden="true" className="pointer-events-none absolute inset-y-0 right-0 w-6 z-[2] bg-linear-to-l from-surface to-transparent" />}
      </div>
      {overflow.any && (
        <button type="button" data-testid="tabs-scroll-right" className={arrowCls} aria-label="Scroll tabs right" title="Scroll tabs right" disabled={!overflow.right} onClick={() => scrollBy(1)}>
          <ChevronRight size={14} aria-hidden="true" />
        </button>
      )}

      {/* Fixed right cluster: never scrolls away with the tabs. */}
      <div className="flex items-center gap-0.5 shrink-0 pl-1 ml-1 border-l border-border h-6">
        <div className="relative">
          <button
            type="button"
            data-testid="open-tabs-btn"
            aria-haspopup="dialog"
            aria-expanded={listOpen}
            title={`${count} tabs open, up to ${limit}`}
            aria-label={`All open tabs, ${count} of ${limit}`}
            onClick={(e) => { e.stopPropagation(); setListOpen((o) => !o); }}
            className={`${toolBtn} inline-flex items-center gap-1 text-xs`}
          >
            <span
              data-testid="open-tabs-count"
              data-level={level}
              className={`tabular-nums text-2xs px-1.5 h-[18px] rounded-full inline-flex items-center ${
                level === 'full' ? 'bg-danger-subtle text-danger font-semibold' : level === 'near' ? 'bg-warning-subtle text-warning font-semibold' : 'bg-hover'
              }`}
            >{`${count} of ${limit}`}</span>
            <ChevronDown size={12} aria-hidden="true" />
          </button>
          {listOpen && <OpenTabsList limit={limit} onClose={() => setListOpen(false)} closeOne={closeOne} />}
        </div>
        <button
          data-testid="new-tab-btn"
          onClick={newTab}
          className={toolBtn}
          title="New request tab"
          aria-label="New request tab"
        >
          <Plus size={14} />
        </button>
        <button
          data-testid="new-connection-btn"
          onClick={useRequestStore.getState().newConnectionTab}
          className={`${toolBtn} text-xs flex items-center gap-1`}
          title="New connection tab"
          aria-label="New connection tab"
        >
          <Plug size={12} aria-hidden="true" />
          <span className="max-sm:hidden">Connection</span>
        </button>
      </div>

      <div data-testid="tabs-live" aria-live="polite" className="sr-only">{announce}</div>

      {contextMenu && menuTab && (
        <Menu key={`${contextMenu.tabId},${contextMenu.x},${contextMenu.y}`} at={contextMenu} label="Tab actions" onClose={() => setContextMenu(null)} items={tabItems(contextMenu.tabId)} />
      )}
    </div>
  );
};

/** The tab list popover: filter, every open tab in bar order, close per row. */
function OpenTabsList({ limit, onClose, closeOne }: { limit: number; onClose: () => void; closeOne: (t: ActiveRequest) => Promise<boolean> }) {
  const tabs = useRequestStore((s) => s.tabs);
  const activeTabId = useRequestStore((s) => s.activeTabId);
  const [q, setQ] = useState('');
  const ref = useRef<HTMLDivElement>(null);
  const shown = tabs.filter((t) => t.name.toLowerCase().includes(q.trim().toLowerCase()));
  const pick = (id: string) => { onClose(); useRequestStore.getState().selectTab(id); };
  // Up/Down move through the list while the focus stays in the filter.
  const [at, setAt] = useState(0);
  const current = shown[Math.min(at, shown.length - 1)];
  const optionId = (id: string) => `open-tab-option-${id}`;
  const move = (dir: 1 | -1) => {
    if (!current) return;
    const next = (shown.indexOf(current) + dir + shown.length) % shown.length;
    setAt(next);
    document.getElementById(optionId(shown[next].tabId!))?.scrollIntoView?.({ block: 'nearest' });
  };

  useEffect(() => {
    const down = (e: MouseEvent) => {
      const t = e.target as HTMLElement;
      if (ref.current?.contains(t) || t.closest?.('[data-testid="open-tabs-btn"]') || t.closest?.('[data-modal-overlay]')) return;
      onClose();
    };
    const esc = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      document.querySelector<HTMLElement>('[data-testid="open-tabs-btn"]')?.focus();
      onClose();
    };
    document.addEventListener('mousedown', down);
    document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('mousedown', down); document.removeEventListener('keydown', esc); };
  }, [onClose]);

  return (
    <div
      ref={ref}
      role="dialog"
      aria-label="Open tabs"
      data-testid="open-tabs-popover"
      onClick={(e) => e.stopPropagation()}
      className="absolute right-0 top-full mt-1 z-50 w-[340px] max-w-[calc(100vw-16px)] max-h-[420px] flex flex-col bg-surface-raised border border-border rounded-md shadow-(--shadow-raised) text-sm text-text"
    >
      <div className="p-2 border-b border-border flex flex-col gap-1.5">
        <input
          type="search"
          autoFocus
          data-testid="open-tabs-filter"
          aria-label="Filter open tabs"
          placeholder={`Filter ${tabs.length} open tabs`}
          value={q}
          role="combobox"
          aria-expanded="true"
          aria-controls="open-tabs-listbox"
          aria-activedescendant={current ? optionId(current.tabId!) : undefined}
          onChange={(e) => { setQ(e.target.value); setAt(0); }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); move(e.key === 'ArrowDown' ? 1 : -1); }
            else if (e.key === 'Enter' && current?.tabId) { e.preventDefault(); pick(current.tabId); }
          }}
          className="h-[30px] w-full px-2 rounded-md border border-border bg-background text-sm outline-none focus:border-focus"
        />
        <span className="text-2xs text-text-muted">{tabs.length} of {limit} tabs open · limit in Settings › General</span>
      </div>
      <ul id="open-tabs-listbox" role="listbox" aria-label="Open tabs" className="overflow-auto py-1">
        {shown.map((t) => (
          <li
            key={t.tabId}
            role="presentation"
            data-testid="open-tabs-row"
            onClick={() => pick(t.tabId!)}
            className={`flex items-center gap-2 px-2.5 py-1 cursor-pointer hover:bg-hover ${t.tabId === activeTabId ? 'font-semibold' : ''} ${t === current ? 'bg-hover' : ''}`}
          >
            {/* The option holds only text: the close button sits beside it. */}
            <div role="option" id={optionId(t.tabId!)} aria-selected={t.tabId === activeTabId} className="flex flex-1 min-w-0 items-center gap-2">
            <span className={`text-2xs font-bold w-10 shrink-0 ${tabKindColor(t)}`}>{tabKindLabel(t)}</span>
            <span dir="auto" className="flex-1 min-w-0 truncate text-left">{t.name}</span>
            {isUnsavedTab(t) && <span className="shrink-0 inline-flex items-center rounded-md px-1.5 h-[18px] text-2xs font-medium bg-warning-subtle text-warning">Unsaved</span>}
            </div>
            <button
              type="button"
              data-testid="open-tabs-close"
              aria-label={`Close ${t.name}`}
              title="Close tab"
              onClick={(e) => { e.stopPropagation(); void closeOne(t); }}
              className="hit rounded text-text-muted hover:text-text hover:bg-border"
            >
              <X size={12} aria-hidden="true" />
            </button>
          </li>
        ))}
        {shown.length === 0 && <li className="px-3 py-2 text-xs text-text-muted">No open tab matches.</li>}
      </ul>
    </div>
  );
}

export default RequestTabBar;
