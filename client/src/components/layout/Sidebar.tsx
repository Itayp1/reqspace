import { useState, useEffect, useRef } from 'react';
import { useAuthStore } from '../../store/authStore';
import { ShieldCheck, Settings2, FolderOpen, Clock, DownloadCloud, SlidersHorizontal, LogOut, ChevronsLeft } from 'lucide-react';
import { Link } from 'react-router-dom';
import CollectionExplorer from '../collection/CollectionExplorer';
import WorkspaceSettingsModal from '../workspace/WorkspaceSettingsModal';
import HistorySidebar from '../history/HistorySidebar';
import ImportModal from '../collection/ImportModal';
import EnvironmentSidebar from '../environment/EnvironmentSidebar';
import api, { beginSignOut } from '../../api/axios';
import { InlineNameInput } from '../common/InlineNameInput';
import { WorkspacePicker } from '../common/WorkspacePicker';
import { JoinWithLinkModal } from '../workspace/JoinWithLinkModal';
import { useToastStore } from '../../store/toastStore';

export default function Sidebar({ onCollapse }: { onCollapse?: () => void }) {
  const { activeWorkspace, workspaces, setActiveWorkspace, user } = useAuthStore();
  const [showWorkspaceModal, setShowWorkspaceModal] = useState(false);
  const [showImportModal, setShowImportModal] = useState(false);
  const [creatingWs, setCreatingWs] = useState(false);
  const [joiningByLink, setJoiningByLink] = useState(false);
  const [activeTab, setActiveTab] = useState<'collections' | 'history' | 'environments'>('collections');

  const [droppedFiles, setDroppedFiles] = useState<File[] | undefined>();
  const canImport = !activeWorkspace || ['editor', 'owner'].includes(activeWorkspace.myRole) || !!user?.isSuperAdmin;
  const canImportRef = useRef(canImport);
  canImportRef.current = canImport;

  // Dropping .json/.yaml files anywhere on the window opens Import with them.
  useEffect(() => {
    const hasFiles = (e: DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes('Files');
    // Drops on a file input are left alone: the input handles them itself.
    const onInput = (e: DragEvent) => (e.target as HTMLElement | null)?.tagName === 'INPUT';
    const over = (e: DragEvent) => { if (hasFiles(e) && !onInput(e)) e.preventDefault(); };
    const drop = (e: DragEvent) => {
      if (!hasFiles(e) || onInput(e)) return;
      e.preventDefault();
      const files = Array.from(e.dataTransfer?.files ?? []).filter(f => /\.(json|ya?ml)$/i.test(f.name));
      if (files.length === 0 || !canImportRef.current) return;
      setShowImportModal(false);
      setDroppedFiles(files);
      setTimeout(() => setShowImportModal(true), 0); // remount so a second drop reloads the files
    };
    window.addEventListener('dragover', over);
    window.addEventListener('drop', drop);
    return () => { window.removeEventListener('dragover', over); window.removeEventListener('drop', drop); };
  }, []);

  const handleLogout = async () => {
    beginSignOut();
    try {
      await api.post('/auth/logout');
    } catch(err) {
      // Server unreachable: still drop local session state and go to login (A4.6).
      console.error(err);
    }
    useAuthStore.getState().setUser(null);
    window.location.href = '/login';
  };

  const handleCreateWorkspace = async (name: string) => {
    try {
      const res = await api.post('/workspaces', { name });
      const newWs = { ...res.data, myRole: 'owner' };
      useAuthStore.getState().setWorkspaces([...useAuthStore.getState().workspaces, newWs]);
      setActiveWorkspace(newWs);
    } catch (err) {
      console.error('Failed to create workspace', err);
      useToastStore.getState().addToast('error', 'Failed to create workspace');
    }
  };

  return (
    <nav aria-label="Application sidebar" className="flex flex-col w-full bg-surface border-r border-border h-full text-sm select-none">
      <div className="p-4 border-b border-border flex items-center justify-between">
        <Link to="/" className="flex items-center space-x-2 hover:opacity-80 transition-opacity" aria-label="Reqspace home" title="Reqspace home">
          <img src="/reqspace-logo.jpg" alt="Reqspace Logo" className="h-8 w-8 rounded-md object-cover border border-border" />
          <span className="font-bold text-lg" aria-hidden="true">Reqspace</span>
        </Link>
        <div className="flex items-center">
        {(!activeWorkspace || ['editor', 'owner'].includes(activeWorkspace.myRole) || user?.isSuperAdmin) && <button
          data-testid="import-btn"
          className="text-text-muted hover:text-text p-1 max-md:p-2 pointer-coarse:p-2"
          title="Import"
          aria-label="Import collection"
          onClick={() => setShowImportModal(true)}
        >
          <DownloadCloud className="w-4 h-4" aria-hidden="true" />
        </button>}
        {onCollapse && <button
          data-testid="sidebar-collapse"
          className="hidden md:block text-text-muted hover:text-text p-1"
          title="Close sidebar"
          aria-label="Close sidebar"
          onClick={onCollapse}
        >
          <ChevronsLeft className="w-4 h-4" aria-hidden="true" />
        </button>}
        </div>
      </div>

      <div className="p-2 border-b border-border flex gap-1">
        <WorkspacePicker items={workspaces} activeId={activeWorkspace?._id || ''} onSelect={setActiveWorkspace} onJoinWithLink={() => setJoiningByLink(true)} />
        <button
          data-testid="new-workspace-btn"
          onClick={() => setCreatingWs(true)}
          className="p-2 bg-background border border-border rounded hover:bg-border text-text-muted transition flex-shrink-0"
          title="New workspace"
          aria-label="Create new workspace"
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M5 12h14"/><path d="M12 5v14"/></svg>
        </button>
        <button 
          data-testid="workspace-settings-btn"
          onClick={() => setShowWorkspaceModal(true)}
          className="p-2 bg-background border border-border rounded hover:bg-border text-text-muted transition flex-shrink-0"
          title="Workspace settings"
          aria-label="Workspace settings"
        >
          <Settings2 className="w-4 h-4" aria-hidden="true" />
        </button>
      </div>
      {creatingWs && (
        <div className="px-2 py-1.5 border-b border-border flex items-center">
          <InlineNameInput
            testId="prompt-input"
            label="Workspace name"
            placeholder="Workspace name"
            onCancel={() => setCreatingWs(false)}
            onSave={(name) => { setCreatingWs(false); void handleCreateWorkspace(name); }}
          />
        </div>
      )}

      <div className="flex border-b border-border" role="tablist" aria-label="Sidebar panels">
        <button 
          role="tab"
          aria-selected={activeTab === 'collections'}
          aria-controls="panel-collections"
          id="tab-collections"
          data-testid="tab-collections"
          className={`flex-1 p-2 max-md:min-h-10 pointer-coarse:min-h-10 flex items-center justify-center gap-1.5 text-xs border-b-2 ${activeTab === 'collections' ? 'border-primary text-primary-strong dark:text-primary' : 'border-transparent text-text-muted hover:text-text'}`}
          onClick={() => setActiveTab('collections')}
        >
          <FolderOpen className="w-3.5 h-3.5" aria-hidden="true" /> Collections
        </button>
        <button 
          role="tab"
          aria-selected={activeTab === 'environments'}
          aria-controls="panel-environments"
          id="tab-environments"
          data-testid="tab-environments"
          className={`flex-1 p-2 max-md:min-h-10 pointer-coarse:min-h-10 flex items-center justify-center gap-1.5 text-xs border-b-2 ${activeTab === 'environments' ? 'border-primary text-primary-strong dark:text-primary' : 'border-transparent text-text-muted hover:text-text'}`}
          onClick={() => setActiveTab('environments')}
          title="Environments"
        >
          <SlidersHorizontal className="w-3.5 h-3.5" aria-hidden="true" /> Envs
        </button>
        <button 
          role="tab"
          aria-selected={activeTab === 'history'}
          aria-controls="panel-history"
          id="tab-history"
          data-testid="tab-history"
          className={`flex-1 p-2 max-md:min-h-10 pointer-coarse:min-h-10 flex items-center justify-center gap-1.5 text-xs border-b-2 ${activeTab === 'history' ? 'border-primary text-primary-strong dark:text-primary' : 'border-transparent text-text-muted hover:text-text'}`}
          onClick={() => setActiveTab('history')}
        >
          <Clock className="w-3.5 h-3.5" aria-hidden="true" /> History
        </button>
      </div>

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

      <div className="p-4 border-t border-border">
        <div className="flex items-center justify-between">
          <div className="flex items-center space-x-2">
            <div className="w-8 h-8 rounded-full bg-primary-strong flex items-center justify-center text-white font-bold" aria-hidden="true">
              {user?.name.charAt(0).toUpperCase()}
            </div>
            <div className="text-sm">
              <div className="font-semibold">{user?.name}</div>
              {activeWorkspace?.myRole && <div className="text-xs text-text-muted">Workspace {activeWorkspace.myRole}</div>}
            </div>
          </div>
          <div className="flex items-center gap-1">
            {user?.isSuperAdmin && (
              <Link data-testid="admin-dashboard-link" to="/admin" className="p-1 max-md:p-1.5 pointer-coarse:p-1.5 hover:bg-border rounded text-text-muted hover:text-text transition-colors" title="System Settings (admin)" aria-label="System administration settings">
                <ShieldCheck className="w-5 h-5" aria-hidden="true" />
              </Link>
            )}
            <button 
              data-testid="logout-btn"
              onClick={handleLogout}
              className="p-1 max-md:p-1.5 pointer-coarse:p-1.5 hover:bg-red-500/10 rounded text-text-muted hover:text-red-400 transition-colors"
              title="Logout"
              aria-label="Log out of your account"
            >
              <LogOut className="w-5 h-5" aria-hidden="true" />
            </button>
          </div>
        </div>
      </div>

      {joiningByLink && <JoinWithLinkModal onClose={() => setJoiningByLink(false)} />}
      {showWorkspaceModal && <WorkspaceSettingsModal onClose={() => setShowWorkspaceModal(false)} />}
      {showImportModal && <ImportModal initialFiles={droppedFiles} onClose={() => { setShowImportModal(false); setDroppedFiles(undefined); }} />}
    </nav>
  );
}

