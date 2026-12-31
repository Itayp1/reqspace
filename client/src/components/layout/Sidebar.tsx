import { useLocalStorageInfo } from '../../localBackend/storage';
import { exportEverything } from '../../utils/localBackup';
import { lazy, Suspense, useState, useEffect, useRef } from 'react';
import { useAuthStore } from '../../store/authStore';
import { ServerCog, Settings2, DownloadCloud, LogOut, ChevronsLeft, UserPlus, Users, Trash2, X } from 'lucide-react';
import { Link } from 'react-router-dom';
import CollectionExplorer from '../collection/CollectionExplorer';
import WorkspaceSettingsModal from '../workspace/WorkspaceSettingsModal';
import HistorySidebar from '../history/HistorySidebar';
import ImportModal from '../collection/ImportModal';
import RecycleBinModal from '../workspace/RecycleBinModal';
import EnvironmentSidebar from '../environment/EnvironmentSidebar';
import api, { beginSignOut } from '../../api/axios';
import { InlineCreateRow } from '../common/InlineNameInput';
import { WorkspacePicker } from '../common/WorkspacePicker';
import { JoinWithLinkModal } from '../workspace/JoinWithLinkModal';
import { useInviteStore } from '../../store/inviteStore';
import { Tabs } from '../ui/Tabs';
import { Button, IconButton } from '../ui/Button';
import { unlessGuest } from '../common/GuestLock';
import { ModalOverlay } from '../common/ModalOverlay';
import { useIsGuest, useNeedInvite, useRegistrationOpen } from '../../utils/guestMode';
import { signOutDestination, openMove } from '../../utils/localMove';
import { useLocalWork } from '../common/LocalMove';
import { roleLabel } from '../../utils/collectionAccess';

const MyAccountModal = lazy(() => import('../common/MyAccountModal'));

export default function Sidebar({ onCollapse }: { onCollapse?: () => void }) {
  const { activeWorkspace, workspaces, setActiveWorkspace, user } = useAuthStore();
  const isGuest = useIsGuest();
  const invites = useInviteStore((s) => s.invites.length);
  const canRegister = useRegistrationOpen();
  const needInvite = useNeedInvite();
  // A guest sees Invite (it asks them to sign in); a member who is not an owner sees who is in the workspace.
  const canInvite = isGuest || !activeWorkspace || activeWorkspace.myRole === 'owner' || !!user?.isSuperAdmin;
  const localWork = useLocalWork();
  const [showWhereSaved, setShowWhereSaved] = useState(false);
  const browser = useLocalStorageInfo((s) => s.browser);
  // The notice bar's "Learn more" opens the same dialog.
  useEffect(() => {
    const open = () => setShowWhereSaved(true);
    window.addEventListener('open-where-saved', open);
    return () => window.removeEventListener('open-where-saved', open);
  }, []);
  const [showWorkspaceModal, setShowWorkspaceModal] = useState(false);
  const [wsModalTab, setWsModalTab] = useState<'general' | 'members' | 'script-hosts'>('general');
  const openWsModal = (tab: 'general' | 'members' | 'script-hosts') => { setWsModalTab(tab); setShowWorkspaceModal(true); };
  useEffect(() => {
    const open = () => openWsModal('script-hosts');
    window.addEventListener('open-script-hosts', open);
    return () => window.removeEventListener('open-script-hosts', open);
  }, []);
  useEffect(() => {
    const openEnvs = () => setActiveTab('environments');
    window.addEventListener('reqspace:open-environments', openEnvs);
    const openCols = () => setActiveTab('collections');
    window.addEventListener('reqspace:open-collections', openCols);
    const f = () => openWsModal('members');
    window.addEventListener('open-workspace-members', f);
    return () => { window.removeEventListener('open-workspace-members', f); window.removeEventListener('reqspace:open-environments', openEnvs); window.removeEventListener('reqspace:open-collections', openCols); };
  }, []);
  const [showImportModal, setShowImportModal] = useState(false);
  const [importTab, setImportTab] = useState<'wsdl' | 'curl' | undefined>();
  const [importCurl, setImportCurl] = useState<string | undefined>();
  const [showRecycleBin, setShowRecycleBin] = useState(false);
  const [creatingWs, setCreatingWs] = useState(false);
  const [joiningByLink, setJoiningByLink] = useState(false);
  const [activeTab, setActiveTab] = useState<'collections' | 'history' | 'environments'>('collections');
  const [showAccount, setShowAccount] = useState(false);
  const meRef = useRef<HTMLButtonElement>(null);
  // Focus goes back to the name; below 1000 px the dialog closed the drawer around it, so to the menu button then.
  const closeAccount = () => {
    setShowAccount(false);
    setTimeout(() => {
      meRef.current?.focus();
      if (document.activeElement !== meRef.current) [...document.querySelectorAll<HTMLElement>('[aria-controls="sidebar-nav"]')].find((b) => b.getClientRects().length)?.focus();
    });
  };
  // The desktop app's offline mode has one built-in local user: no account to manage.
  const hasAccount = !!user && user.email !== 'local@reqspace.local';

  const [droppedFiles, setDroppedFiles] = useState<File[] | undefined>();
  const canImport = (!activeWorkspace || ['editor', 'owner'].includes(activeWorkspace.myRole) || !!user?.isSuperAdmin);
  const canImportRef = useRef(canImport);
  canImportRef.current = canImport;

  // Revealing a node (global search, request breadcrumb) needs the Collections panel.
  useEffect(() => {
    const h = () => setActiveTab('collections');
    window.addEventListener('reveal-in-tree', h);
    return () => window.removeEventListener('reveal-in-tree', h);
  }, []);

  // The home launchpad's Import button.
  useEffect(() => {
    const h = (e: Event) => { if (canImportRef.current) { setImportTab((e as CustomEvent).detail?.tab); setShowImportModal(true); } };
    window.addEventListener('open-import', h);
    return () => window.removeEventListener('open-import', h);
  }, []);

  // A cURL command pasted outside any text field opens Import on its cURL tab, filled in.
  useEffect(() => {
    const h = (e: ClipboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (!canImportRef.current || t?.closest?.('input, textarea, select, [contenteditable]:not([contenteditable="false"])')) return;
      const text = e.clipboardData?.getData('text/plain') ?? '';
      if (!/^\s*curl\s/i.test(text)) return;
      e.preventDefault();
      setShowImportModal(false);
      setImportTab('curl');
      setImportCurl(text.trim());
      setTimeout(() => setShowImportModal(true), 0); // remount so a second paste refills it
    };
    window.addEventListener('paste', h);
    return () => window.removeEventListener('paste', h);
  }, []);

  // Files dropped anywhere on the window that Import takes (WindowFileDrop looked at their content) open Import with them.
  useEffect(() => {
    const hasFiles = (e: DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes('Files');
    // Drops on a file input are left alone: the input handles them itself.
    const onInput = (e: DragEvent) => (e.target as HTMLElement | null)?.tagName === 'INPUT';
    // Never let the browser open a dropped file in place of the app.
    const keep = (e: DragEvent) => { if (hasFiles(e) && !onInput(e)) e.preventDefault(); };
    const take = (e: Event) => {
      if (!canImportRef.current) return;
      e.preventDefault(); // taken
      setShowImportModal(false);
      setDroppedFiles((e as CustomEvent).detail);
      setTimeout(() => setShowImportModal(true), 0); // remount so a second drop reloads the files
    };
    window.addEventListener('dragover', keep);
    window.addEventListener('drop', keep);
    window.addEventListener('reqspace:import-files', take);
    return () => { window.removeEventListener('dragover', keep); window.removeEventListener('drop', keep); window.removeEventListener('reqspace:import-files', take); };
  }, []);

  const handleLogout = async () => {
    // Offline desktop mode signs the one local user in on every request, so a sign-out there would change nothing:
    // go back to the start screen, where the user picks Sign in / Register, a server, or offline again.
    const desktop = (window as any).electron;
    if (desktop?.changeConnection) {
      try {
        // Bounded: a hung server must not leave the logout button doing nothing.
        const { data } = await api.get('/auth/config', { timeout: 3000 });
        if (data?.mode === 'offline') { desktop.changeConnection(); return; }
      } catch { /* server unreachable: sign out as usual */ }
    }
    beginSignOut();
    try {
      await api.post('/auth/logout');
    } catch(err) {
      // Server unreachable: still drop local session state and go to login (A4.6).
      console.error(err);
    }
    const to = await signOutDestination();
    useAuthStore.getState().setUser(null);
    window.location.href = to;
  };

  const handleCreateWorkspace = async (name: string) => {
    const res = await api.post('/workspaces', { name });
    const newWs = { ...res.data, myRole: 'owner' };
    useAuthStore.getState().setWorkspaces([...useAuthStore.getState().workspaces, newWs]);
    setActiveWorkspace(newWs);
  };

  return (
    <nav aria-label="Application sidebar" className="flex flex-col w-full bg-surface border-r border-border h-full text-sm select-none">
      {/* Row 1: logo, workspace switcher, collapse. Row 2: Share and the icon actions. */}
      <div className="p-2 pt-3 flex items-center gap-2">
        <Link to="/" className="hit hover:opacity-80 transition-opacity" aria-label="reqSpace home" title="reqSpace home">
          <img src="/reqspace-logo.jpg" alt="reqSpace logo" className="h-8 w-8 rounded-md object-cover border border-border" />
        </Link>
        <WorkspacePicker items={workspaces} activeId={activeWorkspace?._id || ''} current={activeWorkspace} onSelect={setActiveWorkspace} onJoinWithLink={unlessGuest('join', () => setJoiningByLink(true))} onCreate={unlessGuest('newws', () => setCreatingWs(true))} locked={isGuest} onLocalWork={localWork ? () => openMove('later') : undefined} invites={invites} onInvites={() => useInviteStore.getState().setDialog(true)} />
        {onCollapse && <IconButton
          data-testid="sidebar-collapse"
          size="sm"
          data-drawer-first
          className="text-text-muted hover:text-text shrink-0 max-md:min-w-10 max-md:min-h-10 pointer-coarse:min-w-11 pointer-coarse:min-h-11"
          title="Close sidebar"
          aria-label="Close sidebar"
          onClick={onCollapse}
        >
          <ChevronsLeft className="w-4 h-4 max-md:hidden" aria-hidden="true" />
          <X className="w-5 h-5 md:hidden" aria-hidden="true" />
        </IconButton>}
      </div>

      {/* The labels show only when the sidebar has room for them, so the row never spills over the tab bar. */}
      <div className="@container px-1 pb-2 border-b border-border flex items-center gap-1">
        {activeWorkspace?.myRole !== 'limited' && <Button variant="secondary" data-testid={isGuest ? 'invite-btn' : 'workspace-share-btn'} onClick={unlessGuest('invite', () => openWsModal('members'))} title={canInvite ? 'Invite people to this workspace' : 'Who is in this workspace (only owners invite)'} className="shrink-0 !px-2">
          {canInvite ? <><UserPlus className="w-4 h-4" aria-hidden="true" /> Invite</> : <><Users className="w-4 h-4" aria-hidden="true" /> <span className="@max-[200px]:sr-only">Members</span></>}
        </Button>}
        <div className="ml-auto flex items-center gap-0.5">
        {(!activeWorkspace || ['editor', 'owner'].includes(activeWorkspace.myRole) || user?.isSuperAdmin) && <Button
          variant="ghost"
          size="sm"
          data-testid="import-btn"
          className="text-text-muted hover:text-text shrink-0 !px-1.5"
          title="Import"
          aria-label="Import"
          onClick={() => setShowImportModal(true)}
        >
          <DownloadCloud className="w-4 h-4" aria-hidden="true" />
          <span className="hidden @[310px]:inline">Import</span>
        </Button>}
        {/* R4-LIMITED-UI: the bin is refused to limited members (it lists the workspace's deletions). */}
        {activeWorkspace && (activeWorkspace.myRole !== 'limited' || user?.isSuperAdmin) && <Button
          variant="ghost"
          size="sm"
          data-testid="recycle-bin-btn"
          className="text-text-muted hover:text-text shrink-0 !px-1.5"
          title="Recycle bin: deleted collections"
          aria-label="Recycle bin: deleted collections"
          onClick={unlessGuest('recycle', () => setShowRecycleBin(true))}
        >
          <Trash2 className="w-4 h-4" aria-hidden="true" />
          <span className="hidden @[310px]:inline">Recycle bin</span>
        </Button>}
        <IconButton
          data-testid="workspace-settings-btn"
          onClick={() => openWsModal('general')}
          className="hit text-text-muted hover:text-text"
          title="Workspace settings"
          aria-label="Workspace settings"
        >
          <Settings2 className="w-4 h-4" aria-hidden="true" />
        </IconButton>
        </div>
      </div>
      {showRecycleBin && activeWorkspace && (
        <RecycleBinModal
          workspaceId={activeWorkspace._id}
          canRestore={['editor', 'owner'].includes(activeWorkspace.myRole) || !!user?.isSuperAdmin}
          canPurge={activeWorkspace.myRole === 'owner' || !!user?.isSuperAdmin}
          onClose={() => setShowRecycleBin(false)}
        />
      )}
      {creatingWs && (
        <div className="px-2 py-1.5 border-b border-border">
          <InlineCreateRow icon={null} label="Workspace name" onCreate={handleCreateWorkspace} onDone={() => setCreatingWs(false)} />
        </div>
      )}

      <Tabs ariaLabel="Sidebar panels" value={activeTab} onChange={(id) => setActiveTab(id as typeof activeTab)} className="@container" triggerClassName="flex-auto justify-center text-xs px-1.5! @max-[230px]:px-0! @max-[230px]:text-2xs!"
        items={[
          { id: 'collections', domId: 'tab-collections', controls: 'panel-collections', testId: 'tab-collections', label: 'Collections' },
          { id: 'environments', domId: 'tab-environments', controls: 'panel-environments', testId: 'tab-environments', label: <span title="Edit environments and Global variables">Environments</span> },
          { id: 'history', domId: 'tab-history', controls: 'panel-history', testId: 'tab-history', label: 'History' },
        ]} />

      <div className="flex-1 overflow-y-auto min-h-0 flex flex-col">
        <div id="panel-collections" role="tabpanel" aria-labelledby="tab-collections" hidden={activeTab !== 'collections'} className="flex-1 flex flex-col min-h-0">
          {activeTab === 'collections' && <CollectionExplorer />}
        </div>
        <div id="panel-environments" role="tabpanel" aria-labelledby="tab-environments" hidden={activeTab !== 'environments'} className="flex-1 flex flex-col min-h-0">
          {activeTab === 'environments' && <EnvironmentSidebar />}
        </div>
        <div id="panel-history" role="tabpanel" aria-labelledby="tab-history" hidden={activeTab !== 'history'} className="flex-1 flex flex-col min-h-0">
          {activeTab === 'history' && <HistorySidebar />}
        </div>
      </div>

      {isGuest ? (
        <div data-testid="guest-identity" className="p-4 border-t border-border">
          <div className="text-sm min-w-0">
            <div className="font-semibold">Guest</div>
            <button data-testid="guest-where-saved" onClick={() => setShowWhereSaved(true)} className="text-xs text-text-muted underline hover:text-text">Saved in this browser</button>
          </div>
        </div>
      ) : (
      <div className="p-4 border-t border-border">
        <div className="flex items-center justify-between">
          {(() => {
            const who = (
              <>
                <span className="w-8 h-8 rounded-full bg-primary-strong shrink-0 flex items-center justify-center text-white font-bold" aria-hidden="true">
                  {user?.name.charAt(0).toUpperCase()}
                </span>
                <span className="block text-sm min-w-0">
                  <span data-testid="me-name" dir="auto" title={user?.name} className="block font-semibold truncate text-left">{user?.name}</span>
                  {activeWorkspace?.myRole && <span className="block text-xs text-text-muted" data-testid="me-role">{roleLabel(activeWorkspace.myRole)}</span>}
                </span>
              </>
            );
            return hasAccount
              ? <button ref={meRef} type="button" data-testid="my-account-btn" aria-haspopup="dialog" title="My account" aria-label={`My account, ${user!.name}`} onClick={() => setShowAccount(true)}
                  className="flex flex-1 items-center gap-2 min-w-0 text-left rounded-md p-1.5 -m-1.5 mr-1 hover:bg-hover focus-visible:ring-2 focus-visible:ring-focus max-md:min-h-11 pointer-coarse:min-h-11">{who}</button>
              : <div className="flex items-center gap-2 min-w-0">{who}</div>;
          })()}
          <div className="flex items-center gap-1 shrink-0">
            {user?.isSuperAdmin && (
              <Link data-testid="admin-dashboard-link" to="/admin" className="flex items-center gap-1 px-1.5 py-1 max-md:py-1.5 pointer-coarse:min-h-11 hover:bg-border rounded text-xs font-medium text-text-muted hover:text-text transition-colors" title="System settings (admin)" aria-label="System administration settings">
                <ServerCog className="w-4 h-4" aria-hidden="true" />
                <span>Admin</span>
              </Link>
            )}
            <button 
              data-testid="logout-btn"
              onClick={handleLogout}
              className="hit p-1 max-md:p-1.5 hover:bg-danger-subtle rounded text-text-muted hover:text-danger transition-colors"
              title="Sign out"
              aria-label="Sign out"
            >
              <LogOut className="w-5 h-5" aria-hidden="true" />
            </button>
          </div>
        </div>
      </div>
      )}

      {showWhereSaved && (
        <ModalOverlay onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); setShowWhereSaved(false); } }}>
          <div role="dialog" aria-modal="true" aria-labelledby="where-saved-title" data-testid="learn-more" className="bg-surface border border-border rounded-lg shadow-xl w-full max-w-sm p-5">
            <h2 id="where-saved-title" className="text-lg font-semibold text-text">Where your work is saved</h2>
            <ul className="mt-3 text-sm text-text-muted list-disc pl-5 space-y-1.5">
              <li>It's saved in this browser, on this device. Other browsers, browser profiles and devices don't see it.</li>
              <li>Clearing browsing data, or removing the browser, deletes it.</li>
              {browser === 'safari' && <li>Safari deletes it if you don't open reqSpace for 7 days.</li>}
              {browser === 'private' && <li>This is a private window: it's deleted when you close the window.</li>}
              <li>Anyone who uses this browser profile can open it, including passwords and tokens in your requests.</li>
              <li>To keep it safe, save it to an account, or export a backup from Settings.</li>
              {!canRegister && <li>{needInvite}</li>}
            </ul>
            <div className="mt-5 flex justify-end gap-2">
              <Button variant="ghost" autoFocus data-testid="learn-close" onClick={() => setShowWhereSaved(false)}>Close</Button>
              <Button variant="secondary" data-testid="learn-export" onClick={exportEverything}>Export backup</Button>
              <Button data-testid="learn-save" onClick={() => window.location.assign(canRegister ? '/register' : '/login')}>{canRegister ? 'Save to account' : 'Sign in'}</Button>
            </div>
          </div>
        </ModalOverlay>
      )}

      {showAccount && hasAccount && <Suspense fallback={null}><MyAccountModal onClose={closeAccount} /></Suspense>}
      {joiningByLink && <JoinWithLinkModal onClose={() => setJoiningByLink(false)} />}
      {showWorkspaceModal && <WorkspaceSettingsModal initialTab={wsModalTab} onClose={() => setShowWorkspaceModal(false)} />}
      {showImportModal && <ImportModal initialFiles={droppedFiles} initialTab={importTab} initialCurl={importCurl} onClose={() => { setShowImportModal(false); setDroppedFiles(undefined); setImportTab(undefined); setImportCurl(undefined); }} />}
    </nav>
  );
}

