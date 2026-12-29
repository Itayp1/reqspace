import { useState, useEffect, useRef, type CSSProperties } from 'react';
import { Outlet, useLocation } from 'react-router-dom';
import Sidebar from './Sidebar';
import TopBar from './TopBar';
import { WatchPanel } from './WatchPanel';
import { ConsoleDrawer } from './ConsoleDrawer';
import { ExtensionInstallPrompt } from '../common/ExtensionInstallPrompt';
import { TabLimitDialog } from '../request/TabLimitDialog';
import { WhatsNewHost } from '../common/WhatsNew';
import { GuestNotice, GuestSync } from '../common/GuestNotice';
import { InviteBar } from '../workspace/Invites';
import { LocalWorkBar } from '../common/LocalMove';
import { ShareCopyBar } from '../share/ShareCopyBar';
import { useConsoleStore } from '../../store/consoleStore';
import { useRequestStore } from '../../store/requestStore';
import { Terminal, ChevronsRight } from 'lucide-react';
import { isTopLayerOpen } from '../../utils/escapeLayer';
import { storedSidebarWidth } from '../../utils/sidebarWidth';
import { connectionLabel, useConnectionStore } from '../../store/connectionStore';
import { useIsGuest } from '../../utils/guestMode';

function ConnectionStatus() {
  const guest = useIsGuest();
  const { offline, socketDown } = useConnectionStore();
  return (
    <span data-testid="connection-status" className={!guest && (offline || socketDown) ? 'text-warning font-semibold' : 'text-text-muted'}>
      {connectionLabel({ guest, offline, socketDown })}
    </span>
  );
}

export default function MainLayout() {
  const { isOpen, toggleIsOpen, logs } = useConsoleStore();
  const onAdminPage = useLocation().pathname.startsWith('/admin');
  const [isSidebarOpen, setIsSidebarOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem('sidebarCollapsed') === '1');
  const [width, setWidth] = useState(() => storedSidebarWidth(localStorage.getItem('sidebarWidth')));
  // Tablet widths (768 to 999 px): the sidebar is an overlay, like on a phone. 1000 px and up keeps the inline sidebar.
  const [narrow, setNarrow] = useState(() => window.matchMedia?.('(min-width: 768px) and (max-width: 999px)').matches ?? false);
  useEffect(() => {
    const mq = window.matchMedia?.('(min-width: 768px) and (max-width: 999px)');
    if (!mq) return;
    const onChange = () => setNarrow(mq.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  // Mobile drawer: picking a request must reveal the editor, so close the drawer when the active tab changes.
  const activeTabId = useRequestStore(s => s.activeTabId);
  useEffect(() => { setIsSidebarOpen(false); }, [activeTabId]);
  useEffect(() => {
    const close = () => setIsSidebarOpen(false);
    const open = () => setIsSidebarOpen(true);
    window.addEventListener('reqspace:modal-open', close);
    window.addEventListener('reqspace:open-environments', open);
    return () => { window.removeEventListener('reqspace:modal-open', close); window.removeEventListener('reqspace:open-environments', open); };
  }, []);
  useEffect(() => {
    if (!isSidebarOpen) return;
    // Capture phase: checked before an open dialog/menu handles (and unmounts on) the same Escape (UX-202).
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !isTopLayerOpen(e)) setIsSidebarOpen(false); };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [isSidebarOpen]);
  // Below 1000 px the sidebar is a drawer: opening it moves focus in, closing it gives focus back to the menu button.
  const wasOpen = useRef(false);
  useEffect(() => {
    const before = wasOpen.current;
    wasOpen.current = isSidebarOpen;
    if (before === isSidebarOpen || !window.matchMedia?.('(max-width: 999px)').matches) return;
    const drawer = document.getElementById('sidebar-nav');
    if (isSidebarOpen) drawer?.querySelector<HTMLElement>('[data-drawer-first]')?.focus();
    // Only when focus has nowhere else to be: a dialog or a request that closed the drawer keeps it.
    else if (!document.activeElement || document.activeElement === document.body || drawer?.contains(document.activeElement)) {
      [...document.querySelectorAll<HTMLElement>('[aria-controls="sidebar-nav"]')].find((b) => b.getClientRects().length)?.focus();
    }
  }, [isSidebarOpen]);
  useEffect(() => { localStorage.setItem('sidebarCollapsed', collapsed ? '1' : '0'); }, [collapsed]);
  useEffect(() => { localStorage.setItem('sidebarWidth', String(width)); }, [width]);

  const clampWidth = (w: number) => Math.min(700, Math.max(200, w));
  const startResize = (e: React.MouseEvent) => {
    e.preventDefault();
    const startX = e.clientX;
    const startW = width;
    const move = (ev: MouseEvent) => setWidth(clampWidth(startW + ev.clientX - startX));
    const up = () => { window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up); };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  };

  return (
    <div data-testid="app" className={`flex flex-col md:flex-row h-screen bg-background text-text overflow-hidden relative ${narrow ? 'narrow' : ''} ${narrow && isSidebarOpen ? 'drawer' : ''}`}>
      {/* Overlay */}
      {isSidebarOpen && (
        <div 
          className="min-[1000px]:hidden fixed inset-0 bg-(--color-overlay) z-30" 
          onClick={() => setIsSidebarOpen(false)}
          aria-hidden="true"
        />
      )}

      {/* Sidebar with mobile overlay */}
      <div
        id="sidebar-nav"
        data-testid="sidebar"
        style={{ '--sw': `${width}px` } as CSSProperties}
        className={`
          fixed min-[1000px]:relative top-0 bottom-0 left-0 z-40 transform transition-transform duration-300 ease-in-out min-[1000px]:transform-none bg-surface flex shrink-0 w-[min(88vw,360px)] min-[1000px]:w-[var(--sw)]
          ${isSidebarOpen ? 'translate-x-0' : '-translate-x-full min-[1000px]:translate-x-0'}
          ${collapsed ? 'min-[1000px]:hidden' : ''}
        `}
        inert={!isSidebarOpen && window.matchMedia?.('(max-width: 999px)').matches ? true : undefined}
      >
        {/* Below 1000 px the sidebar is an overlay, so Collapse closes it instead of collapsing it. */}
        <Sidebar onCollapse={() => (window.matchMedia?.('(max-width: 999px)').matches ? setIsSidebarOpen(false) : setCollapsed(true))} />
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize sidebar"
          data-testid="sidebar-resize"
          aria-valuenow={width}
          aria-valuemin={200}
          aria-valuemax={700}
          tabIndex={0}
          onMouseDown={startResize}
          onKeyDown={(e) => {
            if (e.key === 'ArrowLeft') { e.preventDefault(); setWidth((w) => clampWidth(w - 20)); }
            if (e.key === 'ArrowRight') { e.preventDefault(); setWidth((w) => clampWidth(w + 20)); }
          }}
          className="hidden min-[1000px]:block absolute top-0 bottom-0 -right-1 w-2 cursor-col-resize hover:bg-primary/40 focus-visible:bg-primary/60 focus-visible:outline-none z-10"
        />
      </div>
      {collapsed && (
        <div className="hidden min-[1000px]:flex shrink-0 w-8 bg-surface border-r border-border items-start justify-center pt-4">
          <button
            data-testid="sidebar-expand"
            onClick={() => setCollapsed(false)}
            className="p-2 -m-1 text-text-muted hover:text-text"
            title="Open sidebar"
            aria-label="Open sidebar"
          >
            <ChevronsRight size={16} aria-hidden="true" />
          </button>
        </div>
      )}

      {/* Main Content Area */}
      <main id="main-content" inert={isSidebarOpen && window.matchMedia?.('(max-width: 999px)').matches ? true : undefined} className="flex-1 flex flex-col min-w-0 h-full relative z-0" tabIndex={-1}>
        <TopBar onMenu={() => setIsSidebarOpen(o => !o)} menuOpen={isSidebarOpen} />
        <GuestNotice />
        <InviteBar />
        <LocalWorkBar />
        <GuestSync />
        {/* Not on the admin pages: no requests are sent there (UX-031). */}
        {!onAdminPage && <ExtensionInstallPrompt />}
        <TabLimitDialog />
        {/* Bottom left of the work area; toasts stay bottom right. */}
        <WhatsNewHost />
        <div className="flex-1 overflow-hidden flex flex-col min-h-0">
          {!onAdminPage && <ShareCopyBar />}
          <div className="flex-1 min-h-0 flex">
            <div className="flex-1 min-w-0 overflow-y-auto" data-testid="work-area">
              <Outlet />
            </div>
            {!onAdminPage && <WatchPanel />}
          </div>
          <ConsoleDrawer />
        </div>
        {/* Bottom Status Bar */}
        <div className="h-6 max-sm:h-9 pointer-coarse:h-9 bg-surface border-t border-border flex items-center justify-between px-3 text-2xs text-text-muted select-none shrink-0" role="status" aria-live="polite">
          <button
            data-testid="console-toggle-btn"
            onClick={toggleIsOpen}
            aria-expanded={isOpen}
            aria-controls="console-drawer"
            className={`flex items-center gap-1.5 px-2 py-0.5 min-h-6 max-sm:min-h-8 pointer-coarse:min-h-11 rounded hover:bg-border transition-colors ${
              isOpen ? 'text-primary-strong dark:text-primary font-semibold' : 'text-text-muted hover:text-text'
            }`}
          >
            <Terminal size={11} aria-hidden="true" />
            <span>Console</span>
            {(() => {
              const errors = logs.filter((l) => l.type === 'error').length;
              return (
                <span data-testid="console-count" title="Errors from requests and scripts in this session" className={`px-1 rounded text-2xs ${errors ? 'bg-danger-subtle text-danger' : 'text-text-muted'}`}>
                  {errors ? `${errors} error${errors === 1 ? '' : 's'}` : 'No errors'}
                </span>
              );
            })()}
          </button>
          <ConnectionStatus />
        </div>
      </main>
    </div>
  );
}
