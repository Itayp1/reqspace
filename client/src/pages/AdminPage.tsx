import { CopyButton } from '../components/common/CopyButton';
import { toastError } from '../utils/apiError';
import { Button } from '../components/ui/Button';
import { Badge } from '../components/ui/Badge';
import { UserAutocomplete } from '../components/common/UserAutocomplete';
import { Listbox, ROLE_OPTIONS, VIEWER_SECRETS_NOTE } from '../components/ui/Listbox';
import { WaitingInviteRow, inviteSentToast, type Waiting } from '../components/workspace/WaitingInvite';
import { Tabs } from '../components/ui/Tabs';
import { useState, useEffect, useRef } from 'react';
import { ModalOverlay } from '../components/common/ModalOverlay';
import { useNavigate } from 'react-router-dom';
import { useAuthStore } from '../store/authStore';
import api from '../api/axios';
import { apiErrorMessage } from '../utils/apiError';
import { Shield, ShieldOff, Trash2, Ban, X, ChevronDown, Plus, TriangleAlert, KeyRound } from 'lucide-react';
import { AddUserModal } from '../components/admin/AddUserModal';
import { DeleteUserDialog } from '../components/admin/DeleteUserDialog';
import { ResetPasswordDialog } from '../components/admin/ResetPasswordDialog';
import { ErrorsPanel } from '../components/admin/ErrorsPanel';
import { ServerEnvPanel } from '../components/admin/ServerEnvPanel';
import { SecretsEncryptionPanel } from '../components/admin/SecretsEncryptionPanel';
import { SystemBackupPanel } from '../components/admin/SystemBackupPanel';
import { WorkspaceTransferPanel } from '../components/admin/WorkspaceTransferPanel';
import { customConfirm } from '../utils/dialog';
import { useEscape } from '../hooks/useEscape';
import { ConfirmModal } from '../components/common/ConfirmModal';
import { useScrollFade } from '../components/common/useScrollFade';
import { useToastStore } from '../store/toastStore';
import { ACTION_TEXT } from '../utils/auditActions';
import { io } from 'socket.io-client';
import { OAUTH_LABELS, OAUTH_PROVIDERS, redirectUrlFor } from '../utils/oauth';
import { matchesShortcut } from '../utils/shortcuts';

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
/** Horizontal scroll box with a right-edge fade while more columns are hidden (UX-207). */
// The actions the server records, so the log filter needs no memorised codes. A test keeps ACTION_TEXT complete.
const AUDIT_ACTIONS = Object.keys(ACTION_TEXT).filter((code) => code.includes('.')).sort();
const actionLabel = (code: string) => { const words = code.replace(/[._-]+/g, ' '); return words[0].toUpperCase() + words.slice(1); };
const TAB_LABELS: Record<string, string> = { users: 'Users', workspaces: 'Workspaces', logs: 'Audit log', settings: 'Settings', backup: 'Backup', errors: 'Errors', server: 'Server' };
const sizeLabel = (bytes: number) => {
  if (bytes < 1024) return `${bytes} B`;
  const unit = bytes < 1024 ** 2 ? 1 : bytes < 1024 ** 3 ? 2 : 3;
  return `${(bytes / 1024 ** unit).toFixed(1)} ${['KB', 'MB', 'GB'][unit - 1]}`;
};
function ScrollX({ children }: { children: React.ReactNode }) {
  const fade = useScrollFade();
  return <div {...fade} className="overflow-x-auto">{children}</div>;
}
/** Below lg the users table is shown as stacked cards (UX-207). */
function useIsDesktop() {
  const q = '(min-width: 1024px)';
  const [m, setM] = useState(() => window.matchMedia(q).matches);
  useEffect(() => {
    const mq = window.matchMedia(q);
    const on = () => setM(mq.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  return m;
}
const FOCUS = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus';

/** Under the status: this account still has a password someone else chose. */
function TempPasswordNote({ u }: { u: { name: string; mustChangePassword?: boolean; tempPasswordExpiresAt?: string | null; passwordReset?: string } }) {
  if (!u.mustChangePassword || u.passwordReset === 'sso') return null;
  const at = u.tempPasswordExpiresAt ? new Date(u.tempPasswordExpiresAt) : null;
  const expired = !!at && at.getTime() <= Date.now();
  return (
    <span data-testid={`user-temp-${u.name}`} className={`block text-xs ${expired ? 'text-warning' : 'text-text-muted'}`}>
      {!at ? 'Temporary password' : expired ? 'Temporary password expired' : `Temporary password until ${at.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}`}
    </span>
  );
}
const NO_RESET: Record<string, string> = { sso: 'Signs in with SSO, no password', admin_login_off: 'Password sign-in is off for super admins' };

function Section({ title, testId, reveal, children }: { title: string; testId?: string; /** Set when something inside needs the user: the section opens. */ reveal?: boolean; children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  useEffect(() => { if (reveal) setOpen(true); }, [reveal]);
  return (
    <div className="pt-6 border-t border-border first:border-t-0 first:pt-0" data-testid={testId}>
      <button type="button" data-testid="admin-section-toggle" aria-expanded={open} onClick={() => setOpen(o => !o)} className={`flex w-full items-center justify-between py-2 text-lg font-bold text-left ${FOCUS}`}>
        <span>{title}</span>
        <ChevronDown size={20} className={`transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>
      <div hidden={!open} className="mt-4">{children}</div>
    </div>
  );
}

export default function AdminPage() {
  const isDesktop = useIsDesktop();
  const { user } = useAuthStore();
  const [users, setUsers] = useState<any[]>([]);
  const [workspaces, setWorkspaces] = useState<any[]>([]);
  type WsScope = 'team' | 'personal' | 'all';
  const [wsScope, setWsScope] = useState<WsScope>('team'); // not persisted: every visit starts on Team
  const [wsSearch, setWsSearch] = useState('');
  const [wsQ, setWsQ] = useState(''); // the debounced search actually sent
  const [wsCounts, setWsCounts] = useState({ team: 0, personal: 0 });
  const [wsNext, setWsNext] = useState<string | null>(null);
  const [newWsId, setNewWsId] = useState<string | null>(null);
  const wsReq = useRef(0); // latest request wins
  const wsLoaded = useRef(false);
  const [auditLogs, setAuditLogs] = useState<any[]>([]);
  const [config, setConfigRaw] = useState<any>(null);
  // The settings as last loaded or saved: anything else is unsaved, and the Save bar shows.
  const [savedConfig, setSavedConfig] = useState('null');
  const [saving, setSaving] = useState(false);
  const [leaving, setLeaving] = useState<(() => void) | null>(null);
  const [hostError, setHostError] = useState<string | null>(null);
  const navigate = useNavigate();
  // Undo history of unsaved settings edits (Ctrl+Z); cleared whenever config is reloaded from the server.
  const undoStack = useRef<any[]>([]);
  const configRef = useRef<any>(null);
  const [undoTick, setUndoTick] = useState(0); // remounts the uncontrolled textareas after an undo
  configRef.current = config;
  const setConfig = (next: any) => {
    if (configRef.current) undoStack.current.push(configRef.current);
    setConfigRaw(next);
  };
  const [activeTab, setActiveTab] = useState<'users' | 'workspaces' | 'logs' | 'settings' | 'backup' | 'errors' | 'server'>('users');
  const [loading, setLoading] = useState(false);
  // The tab whose first page could not be loaded: it says so and offers a retry, never an empty "no data" screen.
  const [loadError, setLoadError] = useState<'users' | 'workspaces' | 'logs' | 'settings' | null>(null);
  const [newWorkspaceName, setNewWorkspaceName] = useState('');
  const [selectedWorkspaceId, setSelectedWorkspaceId] = useState<string | null>(null);
  const [isAddUserModalOpen, setIsAddUserModalOpen] = useState(false);
  const [userToDelete, setUserToDelete] = useState<{ _id: string; name: string; email: string } | null>(null);
  const [userToReset, setUserToReset] = useState<{ _id: string; name: string; email: string; status?: string } | null>(null);
  const [userSearch, setUserSearch] = useState('');
  const [usersNext, setUsersNext] = useState<string | null>(null);
  const [logFilters, setLogFilters] = useState({ action: '', from: '', to: '' });
  const [logPage, setLogPage] = useState(1);
  const [logTotal, setLogTotal] = useState(0);
  const [testingSmtp, setTestingSmtp] = useState(false);
  const [testingRedis, setTestingRedis] = useState(false);
  const testingSmtpRef = useRef(false); // synchronous guard: state is stale between rapid clicks

  useEffect(() => {
    if (user?.isSuperAdmin) {
      fetchUsers();
    }
  }, [user]);

  const USERS_PAGE = 100;
  const fetchUsers = async (search = userSearch, cursor?: string) => {
    if (!cursor) { setLoading(true); setLoadError(null); }
    try {
      const res = await api.get('/admin/users', { params: { search: search || undefined, limit: USERS_PAGE, cursor } });
      setUsers(prev => (cursor ? [...prev, ...(res.data.users || [])] : res.data.users || []));
      setUsersNext(res.data.nextCursor || null);
    } catch (e) { if (cursor) toastError('Could not load the users', e); else setLoadError('users'); }
    setLoading(false);
  };
  const WS_PAGE = 50;
  const fetchWorkspaces = async (scope: WsScope = wsScope, q: string = wsQ, cursor?: string) => {
    const req = ++wsReq.current;
    if (!wsLoaded.current) setLoading(true); // later refetches keep the search box mounted
    if (!cursor) setLoadError(null);
    try {
      const res = await api.get('/admin/workspaces', { params: { scope, q: q || undefined, limit: WS_PAGE, cursor } });
      if (req !== wsReq.current) return;
      setWorkspaces(prev => (cursor ? [...prev, ...(res.data?.workspaces || [])] : res.data?.workspaces || []));
      setWsNext(res.data?.nextCursor || null);
      if (res.data?.counts) setWsCounts(res.data.counts);
      wsLoaded.current = true;
    } catch (e) {
      if (cursor) toastError('Could not load the workspaces', e);
      else if (req === wsReq.current) setLoadError('workspaces');
    }
    if (req === wsReq.current) setLoading(false);
  };
  const LOGS_PAGE = 50;
  const fetchLogs = async (page = logPage, filters = logFilters) => {
    setLoading(true);
    setLoadError(null);
    try {
      const res = await api.get('/admin/logs', {
        params: {
          action: filters.action.trim() || undefined,
          from: filters.from ? new Date(`${filters.from}T00:00:00`).toISOString() : undefined,
          to: filters.to ? new Date(`${filters.to}T23:59:59.999`).toISOString() : undefined,
          page,
          limit: LOGS_PAGE,
        },
      });
      setAuditLogs(res.data.logs || []);
      setLogTotal(res.data.total || 0);
      setLogPage(page);
    } catch { setLoadError('logs'); }
    setLoading(false);
  };
  const fetchConfig = async () => {
    setLoading(true);
    setLoadError(null);
    try { const res = await api.get('/admin/config'); undoStack.current = []; setConfigRaw(res.data || null); setSavedConfig(JSON.stringify(res.data || null)); setHostError(null); } catch { setLoadError('settings'); }
    setLoading(false);
  };

  useEffect(() => {
    if (activeTab === 'users') fetchUsers();
    if (activeTab === 'logs') fetchLogs(1);
    if (activeTab === 'settings') fetchConfig();
  }, [activeTab]);

  // Workspaces: scope and search drive the list; leaving the tab resets both to the defaults.
  useEffect(() => {
    if (activeTab !== 'workspaces') {
      wsLoaded.current = false;
      setWsScope('team'); setWsSearch(''); setWsQ('');
      return;
    }
    fetchWorkspaces(wsScope, wsQ);
  }, [activeTab, wsScope, wsQ]);
  useEffect(() => {
    const t = setTimeout(() => setWsQ(wsSearch.trim()), 300);
    return () => clearTimeout(t);
  }, [wsSearch]);
  // A workspace the admin just created: scroll to it and highlight it briefly.
  useEffect(() => {
    if (!newWsId || !workspaces.some(w => w._id === newWsId)) return;
    document.querySelector(`[data-new="true"]`)?.scrollIntoView?.({ block: 'nearest' });
    const t = setTimeout(() => setNewWsId(null), 3000);
    return () => clearTimeout(t);
  }, [newWsId, workspaces]);

  // Each action reports its own outcome; a rejected call (e.g. revoking the
  // last super admin) used to surface as an unhandled promise rejection.
  const runUserAction = async (action: () => Promise<unknown>, success: string) => {
    try {
      await action();
      useToastStore.getState().addToast('success', success);
    } catch (e: any) {
      useToastStore.getState().addToast('error', e?.response?.data?.message || e?.message || 'Action failed');
    }
    fetchUsers();
  };
  const handlePromote = async ({ _id, name, email }: { _id: string; name: string; email: string }) => {
    if (!(await customConfirm('Make super admin', <>Make <bdi className="font-semibold text-text">{name}</bdi> ({email}) a super admin? They get full access to this dashboard and every workspace.</>, 'Make super admin'))) return;
    runUserAction(() => api.post(`/admin/users/${_id}/promote`), 'User is now a super admin');
  };
  const handleRevoke = async ({ _id, name, email }: { _id: string; name: string; email: string }) => {
    if (!(await customConfirm('Remove super admin', <>Remove super admin from <bdi className="font-semibold text-text">{name}</bdi> ({email})? They lose access to this dashboard and to workspaces they are not a member of.</>, 'Remove super admin'))) return;
    runUserAction(() => api.post(`/admin/users/${_id}/revoke`), 'Super admin role revoked');
  };
  // Suspending signs the user out at once, so it asks first; reactivating is harmless and stays one click.
  const handleSuspend = async (id: string, suspend: boolean, name?: string) => {
    if (suspend && !(await customConfirm('Suspend user', <>Suspend <bdi className="font-semibold text-text">{name || 'this user'}</bdi>? They are signed out at once and cannot sign in until reactivated.</>, 'Suspend'))) return;
    runUserAction(() => api.post(`/admin/users/${id}/suspend`, { suspended: suspend }), suspend ? 'User suspended' : 'User reactivated');
  };
  // The row is updated in place: a refetch would swap the list for a spinner, and the dialog's opener would be gone.
  const handlePasswordReset = (id: string, expiresAt: string) =>
    setUsers(prev => prev.map(u => (u._id === id ? { ...u, mustChangePassword: true, tempPasswordExpiresAt: expiresAt } : u)));
  const handleUserDeleted = async () => {
    setUserToDelete(null);
    fetchUsers();
    // Workspaces may have been deleted or become ours: bring the app's own list up to date.
    try {
      const { data } = await api.get('/workspaces');
      const auth = useAuthStore.getState();
      auth.setWorkspaces(data);
      if (auth.activeWorkspace && !data.some((w: any) => w._id === auth.activeWorkspace!._id)) {
        auth.setActiveWorkspace(data.find((w: any) => w.isPersonal && w.ownerId === user?.id) || data[0] || null);
      }
    } catch (e) { console.error(e); }
  };

  const dirty = activeTab === 'settings' && !!config && JSON.stringify(config) !== savedConfig;
  const saveConfig = async (): Promise<boolean> => {
    if (saving) return false;
    const sent = JSON.stringify(config);
    const payload = { ...config };
    delete payload._id;
    delete payload.id;
    delete payload.createdAt;
    delete payload.updatedAt;
    const noHost = OAUTH_PROVIDERS.find(id => payload.auth?.[`${id}OAuth`]?.enabled && !String(payload.auth[`${id}OAuth`].redirectHost ?? '').trim());
    setHostError(noHost ?? null);
    if (noHost) return false;
    setSaving(true);
    try {
      await api.put('/admin/config', payload);
      setSavedConfig(sent);
      useToastStore.getState().addToast('success', 'Settings saved');
      return true;
    } catch (e: any) {
      // What was typed stays: the admin fixes it or discards it.
      useToastStore.getState().addToast('error', apiErrorMessage(e, 'Check your connection and try again. Your changes are still here.'), undefined, 'Could not save the settings');
      return false;
    } finally { setSaving(false); }
  };
  const discardConfig = () => {
    undoStack.current = [];
    setConfigRaw(JSON.parse(savedConfig));
    setUndoTick(n => n + 1);
    setHostError(null);
  };
  /** Another tab, Close, Back: with unsaved settings, ask first. */
  const leave = (go: () => void) => (dirty ? setLeaving(() => go) : go());

  // The refused field: its section opens (child effect), then it takes the focus.
  useEffect(() => {
    if (hostError) requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-testid="admin-${hostError}-redirect-host"]`)?.focus());
  }, [hostError]);

  // Whether the extra history entry below is the current one.
  const onHistoryCopy = useRef(false);
  const pushHistoryCopy = () => { window.history.pushState(window.history.state, ''); onHistoryCopy.current = true; };
  /** Stay after all: a Back that asked has used up the copy, so the next one needs a new one. */
  const stay = () => { setLeaving(null); if (dirty && !onHistoryCopy.current) pushHistoryCopy(); };

  // Reload and tab close use the browser's own question. Back stays in the page, so a copy of this history entry is
  // pushed while there are changes: the first Back lands on the original (same page) and asks.
  useEffect(() => {
    if (!dirty) return;
    const unload = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ''; };
    pushHistoryCopy();
    const back = () => { onHistoryCopy.current = false; setLeaving(() => () => window.history.back()); };
    window.addEventListener('beforeunload', unload);
    window.addEventListener('popstate', back);
    return () => {
      window.removeEventListener('beforeunload', unload);
      window.removeEventListener('popstate', back);
      // Saved or discarded here: drop the copy, so one Back still leaves.
      if (onHistoryCopy.current && window.location.pathname === '/admin') window.history.back();
      onHistoryCopy.current = false;
    };
  }, [dirty]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (activeTab !== 'settings') return;
      // matchesShortcut also matches by key code, so a non-Latin layout (Hebrew S gives 'ד') works.
      if (matchesShortcut(e, 'ctrl+s')) { e.preventDefault(); if (dirty) void saveConfig(); return; }
      // In a text field Ctrl+Z is the browser's own text undo.
      const t = e.target as HTMLElement;
      if (matchesShortcut(e, 'ctrl+z') && !(t?.matches?.('textarea, input:not([type=checkbox]):not([type=radio])') || t?.isContentEditable)) {
        const prev = undoStack.current.pop();
        if (prev) { e.preventDefault(); setConfigRaw(prev); setUndoTick(n => n + 1); setHostError(null); }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const link = (label: string, onClick: () => void) => <button type="button" onClick={onClick} className={`underline ${FOCUS}`}>{label}</button>;
  const otherN = wsScope === 'team' ? wsCounts.personal : wsScope === 'personal' ? wsCounts.team : 0;
  const wsEmpty: React.ReactNode = !wsQ
    ? (wsScope === 'team' ? 'No team workspaces yet. Create one above.' : wsScope === 'personal' ? 'No personal workspaces yet.' : 'No workspaces yet.')
    : otherN > 0
      ? <>No {wsScope} workspace matches '{wsQ}'. {otherN} {wsScope === 'team' ? 'personal' : 'team'} workspace{otherN === 1 ? '' : 's'} match{otherN === 1 ? 'es' : ''}. {link('Show them', () => setWsScope(wsScope === 'team' ? 'personal' : 'team'))}</>
      : <>No workspaces match '{wsQ}'. {link('Clear search', () => { setWsSearch(''); setWsQ(''); })}</>;

  return (
    <div className="flex-1 flex flex-col min-w-0 min-h-screen bg-surface p-4 sm:p-8">
      <div className="flex items-start justify-between gap-2 mb-6">
        <h1 data-testid="admin-dashboard-title" className="text-xl font-semibold">Super admin dashboard</h1>
        <button type="button" data-testid="admin-close" onClick={() => leave(() => navigate('/'))} aria-label="Close admin and go back" title="Back to app" className={`flex items-center gap-1 px-3 py-1.5 rounded-md text-text-muted hover:text-text hover:bg-hover ${FOCUS}`}>
          <X size={18} aria-hidden="true" /><span className="text-sm">Close</span>
        </button>
      </div>

      <Tabs ariaLabel="Admin sections" value={activeTab} onChange={(id) => { if (id !== activeTab) leave(() => setActiveTab(id as any)); }} className="mb-6"
        items={['users', 'workspaces', 'logs', 'settings', 'backup', 'errors', 'server'].map(tab => ({ id: tab, label: TAB_LABELS[tab], testId: `admin-tab-${tab}` }))} />

      <div className="flex-1 min-w-0 bg-background rounded-lg border border-border shadow-sm overflow-clip flex flex-col">
        {loading && activeTab !== 'users' && (
          <div className="flex-1 flex flex-col items-center justify-center py-20 gap-3 text-text-muted">
            <div className="animate-spin rounded-full h-8 w-8 border-t-2 border-b-2 border-primary"></div>
            <span role="status">Loading…</span>
          </div>
        )}

        {!loading && loadError === activeTab && (
          <div role="alert" data-testid="admin-load-error" className="p-8 text-center">
            <p className="mb-3 text-text-muted">Could not load {loadError}.</p>
            <Button variant="secondary" data-testid="admin-load-retry" onClick={() => void { users: () => fetchUsers(), workspaces: () => fetchWorkspaces(), logs: () => fetchLogs(), settings: () => fetchConfig() }[loadError]()}>Try again</Button>
          </div>
        )}

        {activeTab === 'users' && (
          <div className="flex flex-col h-full">
            <div className="p-4 border-b border-border flex flex-wrap justify-between gap-2 bg-surface">
              <form className="flex gap-2 min-w-0" onSubmit={e => { e.preventDefault(); fetchUsers(userSearch); }}>
                <input
                  data-testid="admin-user-search"
                  className="p-2 border border-border rounded bg-background text-sm min-w-0"
                  aria-label="Search users"
                  placeholder="Search name or email…"
                  value={userSearch}
                  onChange={e => setUserSearch(e.target.value)}
                />
                <Button type="submit" variant="secondary" data-testid="admin-user-search-btn">Search</Button>
              </form>
              <Button data-testid="admin-add-user-btn" className="shrink-0" onClick={() => setIsAddUserModalOpen(true)}>
                <Plus className="w-4 h-4" aria-hidden="true" /> Add user
              </Button>
            </div>
            {/* The search box stays mounted: only the list waits (UX-O6). */}
            <div className="flex-1 min-w-0" aria-busy={loading} data-testid="admin-users-list">
            {loading ? (
              <div className="flex flex-col items-center py-20 gap-3 text-text-muted">
                <div className="animate-spin rounded-full h-8 w-8 border-t-2 border-b-2 border-primary"></div>
                <span role="status">Loading…</span>
              </div>
            ) : loadError !== 'users' && <>
            {!isDesktop && (
              <ul className="flex-1 divide-y divide-border">
                {users.map(u => (
                  <li key={u._id} data-testid={`user-row-${u.name}`} className="p-4 flex flex-col gap-2">
                    <div className="min-w-0">
                      <div dir="auto" className="font-medium break-words text-left">{u.name}</div>
                      <div className="text-sm text-text-muted break-all">{u.email}</div>
                    </div>
                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
                      <span data-testid={`user-status-${u.name}`}>
                        {u.status === 'suspended' ? <span className="text-danger font-bold">Suspended</span> : <span className="text-success">Active</span>}
                        <TempPasswordNote u={u} />
                      </span>
                      <span data-testid={`user-superadmin-${u.name}`} data-superadmin={u.isSuperAdmin ? 'true' : 'false'} className="flex items-center gap-1">
                        {u.isSuperAdmin ? <Shield className="w-5 h-5 text-success" aria-hidden="true" /> : <ShieldOff className="w-5 h-5 text-text-muted" aria-hidden="true" />}
                        <span className="text-text-muted">{u.isSuperAdmin ? 'Super admin' : 'Not a super admin'}</span>
                      </span>
                      <span className="text-text-muted">{u.createdAt ? new Date(u.createdAt).toLocaleDateString() : ''}</span>
                    </div>
                    <div className="flex flex-wrap gap-x-3 gap-y-1 -ml-1">
                      {u.isSuperAdmin ? (u._id === user?.id ? null : /* the server refuses revoking yourself */
                        <button data-testid={`user-revoke-${u.name}`} onClick={() => handleRevoke(u)} className={`flex items-center gap-2 pointer-coarse:min-h-11 p-2 pointer-coarse:min-h-11 text-text-muted hover:text-text hover:bg-hover rounded whitespace-nowrap ${FOCUS}`} title="Remove super admin" aria-label={`Remove super admin from ${u.name}`}><ShieldOff className="w-4 h-4" /><span className="text-xs">Remove super admin</span></button>
                      ) : (
                        <button data-testid={`user-promote-${u.name}`} onClick={() => handlePromote(u)} className={`flex items-center gap-2 pointer-coarse:min-h-11 p-2 pointer-coarse:min-h-11 text-text-muted hover:text-text hover:bg-hover rounded whitespace-nowrap ${FOCUS}`} title="Make super admin" aria-label={`Make ${u.name} a super admin`}><Shield className="w-4 h-4" /><span className="text-xs">Make super admin</span></button>
                      )}
                      {u._id !== user?.id && (<>
                      {NO_RESET[u.passwordReset] ? (
                        <span data-testid={`user-no-reset-${u.name}`} className="p-2 text-xs text-text-muted">{NO_RESET[u.passwordReset]}</span>
                      ) : (
                        <button data-testid={`user-reset-password-${u.name}`} onClick={() => setUserToReset(u)} className={`flex items-center gap-2 pointer-coarse:min-h-11 p-2 text-text-muted hover:text-text hover:bg-hover rounded whitespace-nowrap ${FOCUS}`} title="Reset password" aria-label={`Reset the password of ${u.name}`}><KeyRound className="w-4 h-4" aria-hidden="true" /><span className="text-xs">Reset password</span></button>
                      )}
                      <button
                        data-testid={`user-suspend-${u.name}`}
                        onClick={() => handleSuspend(u._id, u.status !== 'suspended', u.name)}
                        className={`flex items-center gap-2 pointer-coarse:min-h-11 p-2 pointer-coarse:min-h-11 text-text-muted hover:text-danger hover:bg-hover rounded ${FOCUS}`}
                        title={u.status === 'suspended' ? 'Reactivate' : 'Suspend'}
                        aria-label={`${u.status === 'suspended' ? 'Reactivate' : 'Suspend'} ${u.name}`}
                      >
                        <Ban className="w-4 h-4" aria-hidden="true" /><span className="text-xs">{u.status === 'suspended' ? 'Reactivate' : 'Suspend'}</span>
                      </button>
                      <button data-testid={`user-delete-${u.name}`} onClick={() => setUserToDelete(u)} className={`flex items-center gap-2 pointer-coarse:min-h-11 p-2 pointer-coarse:min-h-11 text-text-muted hover:text-danger hover:bg-hover rounded ${FOCUS}`} title="Delete user" aria-label={`Delete ${u.name}`}>
                        <Trash2 className="w-4 h-4" aria-hidden="true" /><span className="text-xs">Delete</span>
                      </button>
                      </>)}
                    </div>
                  </li>
                ))}
                {users.length === 0 && (
                  <li className="p-8 text-center text-text-muted">{userSearch ? `No users match “${userSearch}”.` : 'No users yet. Use Add user to create one.'}</li>
                )}
              </ul>
            )}
            {isDesktop && (
            <div className="overflow-x-auto flex-1">
              <table className="w-full text-left text-sm">
                <thead className="bg-surface border-b border-border">
                <tr>
                  <th className="px-2 py-3 xl:px-3">Name</th>
                  <th className="px-2 py-3 xl:px-3">Email</th>
                  <th className="px-2 py-3 xl:px-3">Status</th>
                  <th className="px-2 py-3 xl:px-3">Super admin</th>
                  <th className="px-2 py-3 xl:px-3">Created</th>
                  <th className="px-2 py-3 xl:px-3">Actions</th>
                </tr>
              </thead>
              <tbody>
                {users.map(u => (
                  <tr key={u._id} data-testid={`user-row-${u.name}`} className="border-b border-border last:border-0 hover:bg-surface">
                    <td className="px-2 py-3 xl:px-3"><bdi>{u.name}</bdi></td>
                    <td className="px-2 py-3 xl:px-3 min-w-[6rem] break-all">{u.email}</td>
                    <td className="px-2 py-3 xl:px-3" data-testid={`user-status-${u.name}`}>
                      {u.status === 'suspended' ? <span className="text-danger font-bold">Suspended</span> : <span className="text-success">Active</span>}
                      <TempPasswordNote u={u} />
                    </td>
                    <td className="px-2 py-3 xl:px-3" data-testid={`user-superadmin-${u.name}`} data-superadmin={u.isSuperAdmin ? 'true' : 'false'}>
                      {u.isSuperAdmin ? <Shield className="w-5 h-5 text-success" aria-hidden="true" /> : <ShieldOff className="w-5 h-5 text-text-muted" aria-hidden="true" />}
                      <span className="sr-only">{u.isSuperAdmin ? 'Super admin' : 'No'}</span>
                    </td>
                    <td className="px-2 py-3 xl:px-3 whitespace-nowrap text-text-muted">{u.createdAt ? new Date(u.createdAt).toLocaleDateString() : ''}</td>
                    {/* The flex box sits inside the cell: a flex <td> stops being a table cell and its buttons got clipped (UX-065). */}
                    <td className="px-2 py-3 xl:px-3"><div className="flex flex-wrap gap-x-3 gap-y-1">
                      {u.isSuperAdmin ? (u._id === user?.id ? null : /* the server refuses revoking yourself */
                        <button data-testid={`user-revoke-${u.name}`} onClick={() => handleRevoke(u)} className={`flex items-center gap-1 p-1 text-text-muted hover:text-text hover:bg-hover rounded whitespace-nowrap ${FOCUS}`} title="Remove super admin" aria-label={`Remove super admin from ${u.name}`}><ShieldOff className="w-4 h-4" /><span className="text-xs">Remove super admin</span></button>
                      ) : (
                        <button data-testid={`user-promote-${u.name}`} onClick={() => handlePromote(u)} className={`flex items-center gap-1 p-1 text-text-muted hover:text-text hover:bg-hover rounded whitespace-nowrap ${FOCUS}`} title="Make super admin" aria-label={`Make ${u.name} a super admin`}><Shield className="w-4 h-4" /><span className="text-xs">Make super admin</span></button>
                      )}
                      {u._id !== user?.id && (<>
                      {NO_RESET[u.passwordReset] ? (
                        <span data-testid={`user-no-reset-${u.name}`} className="p-1 text-xs text-text-muted">{NO_RESET[u.passwordReset]}</span>
                      ) : (
                        <button data-testid={`user-reset-password-${u.name}`} onClick={() => setUserToReset(u)} className={`flex items-center gap-1 p-1 text-text-muted hover:text-text hover:bg-hover rounded whitespace-nowrap ${FOCUS}`} title="Reset password" aria-label={`Reset the password of ${u.name}`}><KeyRound className="w-4 h-4" aria-hidden="true" /><span className="text-xs">Reset password</span></button>
                      )}
                      <button
                        data-testid={`user-suspend-${u.name}`}
                        onClick={() => handleSuspend(u._id, u.status !== 'suspended', u.name)}
                        className={`flex items-center gap-1 p-1 text-text-muted hover:text-danger hover:bg-hover rounded ${FOCUS}`}
                        title={u.status === 'suspended' ? 'Reactivate' : 'Suspend'}
                        aria-label={`${u.status === 'suspended' ? 'Reactivate' : 'Suspend'} ${u.name}`}
                      >
                        <Ban className="w-4 h-4" aria-hidden="true" /><span className="text-xs">{u.status === 'suspended' ? 'Reactivate' : 'Suspend'}</span>
                      </button>
                      <button data-testid={`user-delete-${u.name}`} onClick={() => setUserToDelete(u)} className={`flex items-center gap-1 p-1 text-text-muted hover:text-danger hover:bg-hover rounded ${FOCUS}`} title="Delete user" aria-label={`Delete ${u.name}`}>
                        <Trash2 className="w-4 h-4" aria-hidden="true" /><span className="text-xs">Delete</span>
                      </button>
                      </>)}
                    </div></td>
                  </tr>
                ))}
                {users.length === 0 && (
                  <tr><td colSpan={6} className="p-8 text-center text-text-muted">{userSearch ? `No users match “${userSearch}”.` : 'No users yet. Use Add user to create one.'}</td></tr>
                )}
              </tbody>
            </table>
            </div>
            )}
            {usersNext && (
              <div className="p-4 text-center">
                <Button variant="secondary" data-testid="admin-users-load-more" onClick={() => fetchUsers(userSearch, usersNext)}>Load more</Button>
              </div>
            )}
            </>}
            </div>
          </div>
        )}

        {!loading && loadError !== activeTab && activeTab === 'workspaces' && (
          <div>
            <form
              className="flex flex-wrap gap-2 p-4 border-b border-border"
              onSubmit={async (e) => {
                e.preventDefault();
                const name = newWorkspaceName.trim();
                if (!name) return;
                try {
                  const res = await api.post('/workspaces', { name });
                  setNewWorkspaceName('');
                  // Make sure the new workspace is listed: Team view, and no search that would hide it.
                  const needle = wsQ.toLowerCase();
                  const matches = !needle || name.toLowerCase().includes(needle) || (user?.name || '').toLowerCase().includes(needle) || (user?.email || '').toLowerCase().includes(needle);
                  if (wsScope !== 'team' || !matches) {
                    setWsScope('team');
                    if (!matches) { setWsSearch(''); setWsQ(''); }
                  } else fetchWorkspaces();
                  setNewWsId(res.data._id);
                  setSelectedWorkspaceId(res.data._id); // opens the members dialog to add users
                } catch (err: any) {
                  useToastStore.getState().addToast('error', err.response?.data?.message || 'Failed to create workspace');
                }
              }}
            >
              <input data-testid="admin-new-workspace-name" aria-label="New workspace name" value={newWorkspaceName} onChange={e => setNewWorkspaceName(e.target.value)} placeholder="New workspace name" className="flex-1 min-w-0 p-2 border border-border rounded bg-surface text-sm" />
              <Button data-testid="admin-new-workspace-btn" type="submit" disabled={!newWorkspaceName.trim()} className="shrink-0">Create workspace</Button>
            </form>
            <div className="flex flex-wrap items-center gap-3 p-4 border-b border-border">
              <input data-testid="admin-workspace-search" aria-label="Search workspaces" value={wsSearch} onChange={e => setWsSearch(e.target.value)} placeholder="Search workspaces by name or owner…" autoComplete="off" spellCheck={false} className={`p-2 border border-border rounded bg-background text-sm w-72 max-w-full ${FOCUS}`} />
              <div role="radiogroup" aria-label="Workspace type" data-testid="admin-workspace-scope" className="flex border border-border rounded overflow-hidden text-sm">
                {([['team', 'Team', wsCounts.team], ['personal', 'Personal', wsCounts.personal], ['all', 'All', wsCounts.team + wsCounts.personal]] as const).map(([k, label, n]) => (
                  <button key={k} type="button" role="radio" aria-checked={wsScope === k} data-testid={`admin-workspace-scope-${k}`} data-count={n} onClick={() => setWsScope(k)}
                    className={`px-3 py-1.5 ${FOCUS} ${wsScope === k ? 'bg-primary-strong text-white' : 'hover:bg-surface'}`}>
                    {label} ({n})
                  </button>
                ))}
              </div>
            </div>
            <ScrollX><table className="w-full text-left text-sm">
              <thead className="bg-surface border-b border-border">
                <tr>
                  <th className="p-4 sticky left-0 bg-surface">Name</th>
                  <th className="p-4">Owner</th>
                  <th className="p-4">Members</th>
                  <th className="p-4">Size</th>
                  <th className="p-4">Created at</th>
                  <th className="p-4">Actions</th>
                </tr>
              </thead>
              <tbody>
                {workspaces.map(w => (
                  <tr key={w._id} data-testid={`admin-workspace-row-${w.name}`} data-new={w._id === newWsId ? 'true' : undefined} className={`border-b border-border last:border-0 hover:bg-surface ${w._id === newWsId ? 'bg-info-subtle' : ''}`}>
                    <td className="p-4 font-medium sticky left-0 bg-background">
                      <bdi>{w.name}</bdi>
                      {w.isPersonal && wsScope !== 'team' && <Badge data-testid={`admin-workspace-personal-badge-${w.name}`} className="ml-2 align-middle">Personal</Badge>}
                    </td>
                    <td className="p-4" dir="auto">{w.owner ? `${(w.owners?.length ? w.owners : [w.owner]).map((o: any) => o.name || o.email).join(', ')}${wsScope === 'personal' ? ' (personal)' : ''}` : '—'}</td>
                    <td className="p-4">{plural(w.members?.length || 0, 'member')}</td>
                    <td className="p-4 whitespace-nowrap text-text-muted">{plural(w.collectionCount ?? 0, 'collection')} · {plural(w.requestCount ?? 0, 'request')} · {sizeLabel(w.storageBytes ?? 0)}</td>
                    <td className="p-4 text-text-muted">{new Date(w.createdAt).toLocaleDateString()}</td>
                    <td className="p-4">
                      <button
                        data-testid={`admin-manage-permissions-${w.name}`}
                        onClick={() => setSelectedWorkspaceId(w._id)}
                        className={`text-primary-strong dark:text-primary hover:underline text-sm font-semibold whitespace-nowrap ${FOCUS}`}
                      >
                        Manage permissions
                      </button>
                      <button
                        data-testid={`admin-open-workspace-${w.name}`}
                        onClick={() => {
                          // Opens it in the main app as the current workspace; it is not added to the switcher list.
                          useAuthStore.getState().setActiveWorkspace({ _id: w._id, name: w.name, myRole: 'owner', isPublic: w.isPublic, isPersonal: w.isPersonal });
                          if (!w.members?.some((m: any) => String(m.userId?._id ?? m.userId) === String(useAuthStore.getState().user?.id))) useToastStore.getState().addToast('info', `Opened “${w.name}” as a super admin. You are not a member; it is not in your workspace list.`);
                          navigate('/');
                        }}
                        className={`ml-4 text-primary-strong dark:text-primary hover:underline text-sm font-semibold whitespace-nowrap ${FOCUS}`}
                      >
                        Open
                      </button>
                    </td>
                  </tr>
                ))}
                {workspaces.length === 0 && (
                  <tr><td colSpan={6} data-testid="admin-workspaces-empty" className="p-8 text-center text-text-muted">{wsEmpty}</td></tr>
                )}
              </tbody>
            </table></ScrollX>
            {wsScope === 'team' && wsCounts.personal > 0 && workspaces.length > 0 && (
              <p data-testid="admin-workspaces-hidden-note" className="p-4 text-sm text-text-muted">
                {wsCounts.personal} personal workspace{wsCounts.personal === 1 ? ' is' : 's are'} hidden. <button type="button" onClick={() => setWsScope('all')} className={`underline ${FOCUS}`}>Show them</button>
              </p>
            )}
            {wsNext && (
              <div className="p-4 flex justify-center">
                <Button variant="secondary" data-testid="admin-workspaces-load-more" onClick={() => fetchWorkspaces(wsScope, wsQ, wsNext)}>Load more</Button>
              </div>
            )}
          </div>
        )}

        {!loading && loadError !== activeTab && activeTab === 'logs' && (
          <div>
            <form className="p-4 border-b border-border flex flex-wrap gap-2 bg-surface" onSubmit={e => { e.preventDefault(); fetchLogs(1); }}>
              <select data-testid="audit-filter-action" className="p-2 border border-border rounded bg-background text-sm" aria-label="Action" value={logFilters.action} onChange={e => setLogFilters({ ...logFilters, action: e.target.value })}>
                <option value="">All actions</option>
                {AUDIT_ACTIONS.map(code => <option key={code} value={code}>{actionLabel(code)}</option>)}
              </select>
              <label className="flex items-center gap-1 text-xs text-text-muted">From <input data-testid="audit-filter-from" type="date" aria-label="From date" className="p-2 border border-border rounded bg-background text-sm" value={logFilters.from} onChange={e => setLogFilters({ ...logFilters, from: e.target.value })} /></label>
              <label className="flex items-center gap-1 text-xs text-text-muted">To <input data-testid="audit-filter-to" type="date" aria-label="To date" className="p-2 border border-border rounded bg-background text-sm" value={logFilters.to} onChange={e => setLogFilters({ ...logFilters, to: e.target.value })} /></label>
              <Button type="submit" variant="secondary" data-testid="audit-filter-apply">Filter</Button>
            </form>
            <ScrollX><table className="w-full text-left text-sm">
              <thead className="bg-surface border-b border-border">
                <tr>
                  <th className="p-4 sticky left-0 bg-surface">Time</th>
                  <th className="p-4">Action</th>
                  <th className="p-4">User</th>
                  <th className="p-4">Resource</th>
                  <th className="p-4">Details</th>
                </tr>
              </thead>
              <tbody>
                {auditLogs.map(l => (
                  <tr key={l._id || l.id} data-testid="audit-log-row" className="border-b border-border last:border-0 hover:bg-surface">
                    <td className="p-4 whitespace-nowrap text-text-muted sticky left-0 bg-background">{new Date(l.createdAt).toLocaleString()}</td>
                    <td className="p-4 font-bold">{ACTION_TEXT[l.action] ? <>{ACTION_TEXT[l.action].charAt(0).toUpperCase() + ACTION_TEXT[l.action].slice(1)}<div className="text-xs font-mono font-normal text-text-muted">{l.action}</div></> : l.action}</td>
                    <td className="p-4" dir="auto">{(typeof l.userId === 'object' ? (l.userId?.name || l.userId?.email) : l.userId) || 'System'}</td>
                    <td className="p-4 whitespace-nowrap" title={l.targetId || undefined}>{l.targetType || l.targetId ? `${l.targetType || '—'}${l.targetId ? ` (${l.targetName || String(l.targetId).slice(0, 8)})` : ''}` : '—'}</td>
                    <td className="p-4 font-mono text-xs max-w-xs">
                      {l.details ? (
                        // Long JSON was cut off with no way to read it: the summary line opens the full, wrapped value (UX-070).
                        <details>
                          <summary className={`cursor-pointer truncate rounded ${FOCUS}`} title="Show all details">{JSON.stringify(l.details)}</summary>
                          <pre className="mt-2 whitespace-pre-wrap break-all">{JSON.stringify(l.details, null, 2)}</pre>
                        </details>
                      ) : ''}
                    </td>
                  </tr>
                ))}
                {auditLogs.length === 0 && (
                  <tr><td colSpan={5} className="p-8 text-center text-text-muted">{logFilters.action || logFilters.from || logFilters.to ? 'No log entries match these filters.' : 'No log entries yet.'}</td></tr>
                )}
              </tbody>
            </table></ScrollX>
            <div className="p-4 flex items-center justify-between text-sm text-text-muted">
              <span>{logTotal} entries · page {logPage} of {Math.max(1, Math.ceil(logTotal / LOGS_PAGE))}</span>
              <span className="flex gap-2">
                <Button variant="secondary" size="sm" data-testid="audit-prev" disabled={logPage <= 1} onClick={() => fetchLogs(logPage - 1)}>Previous</Button>
                <Button variant="secondary" size="sm" data-testid="audit-next" disabled={logPage * LOGS_PAGE >= logTotal} onClick={() => fetchLogs(logPage + 1)}>Next</Button>
              </span>
            </div>
          </div>
        )}

        {activeTab === 'errors' && <ErrorsPanel />}
        {/* Actions, not settings: nothing here waits for Save. */}
        {activeTab === 'backup' && (
          <div className="p-4 sm:p-8 max-w-3xl w-full space-y-10">
            <section><WorkspaceTransferPanel /></section>
            <section className="pt-6 border-t border-border" data-testid="admin-system-backup-section">
              <h2 className="text-lg font-bold mb-4">Full system backup (encrypted export / import)</h2>
              <SystemBackupPanel />
            </section>
          </div>
        )}
        {activeTab === 'server' && (
          <div className="p-4 sm:p-8 space-y-6">
            <ServerEnvPanel />
            <SecretsEncryptionPanel />
          </div>
        )}

        {!loading && loadError !== activeTab && activeTab === 'settings' && config && (
          <div className="p-4 sm:p-8 max-w-3xl w-full space-y-6">
            <Section title="User registration & authentication" testId="admin-settings-title" reveal={!!hostError}>
              <div className="space-y-6">
                
                {/* Email (SMTP) */}
                <div className="p-4 border border-border rounded-lg bg-surface">
                  <div className="flex items-center gap-2 mb-2">
                    <input autoComplete="off" 
                      type="checkbox" 
                      id="admin-smtp-enabled"
                      data-testid="admin-smtp-enabled"
                      checked={config.auth?.smtp?.enabled || false} 
                      onChange={e => setConfig({...config, auth: {...config.auth, smtp: {...config.auth?.smtp, enabled: e.target.checked}}})}
                    />
                    <label htmlFor="admin-smtp-enabled" className="text-sm font-bold">Email (SMTP configuration)</label>
                  </div>
                  {config.auth?.smtp?.enabled && (
                    <div className="space-y-3 mt-3 ml-6 border-l-2 border-border pl-4">
                      <div>
                        <label htmlFor="admin-smtp-host" className="block text-xs mb-1 text-text-muted">Host</label>
                        <input id="admin-smtp-host" autoComplete="off" data-testid="admin-smtp-host" type="text" value={config.auth.smtp.host || ''} onChange={e => setConfig({...config, auth: {...config.auth, smtp: {...config.auth.smtp, host: e.target.value}}})} className="w-full p-2 border border-border rounded bg-background text-sm" placeholder="smtp.gmail.com" />
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                        <div>
                          <label htmlFor="admin-smtp-port" className="block text-xs mb-1 text-text-muted">Port</label>
                          <input id="admin-smtp-port" autoComplete="off" data-testid="admin-smtp-port" type="number" value={config.auth.smtp.port || 587} onChange={e => setConfig({...config, auth: {...config.auth, smtp: {...config.auth.smtp, port: Number(e.target.value)}}})} className="w-full p-2 border border-border rounded bg-background text-sm" />
                        </div>
                        <div>
                          <label htmlFor="admin-smtp-from" className="block text-xs mb-1 text-text-muted">From address</label>
                          <input id="admin-smtp-from" autoComplete="off" data-testid="admin-smtp-from" type="text" value={config.auth.smtp.fromAddress || ''} onChange={e => setConfig({...config, auth: {...config.auth, smtp: {...config.auth.smtp, fromAddress: e.target.value}}})} className="w-full p-2 border border-border rounded bg-background text-sm" placeholder="noreply@reqspace.com" />
                        </div>
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                        <div>
                          <label htmlFor="admin-smtp-user" className="block text-xs mb-1 text-text-muted">User</label>
                          <input id="admin-smtp-user" autoComplete="off" data-testid="admin-smtp-user" type="text" value={config.auth.smtp.user || ''} onChange={e => setConfig({...config, auth: {...config.auth, smtp: {...config.auth.smtp, user: e.target.value}}})} className="w-full p-2 border border-border rounded bg-background text-sm" />
                        </div>
                        <div>
                          <label htmlFor="admin-smtp-pass" className="block text-xs mb-1 text-text-muted">Password</label>
                          <input id="admin-smtp-pass" data-testid="admin-smtp-pass" type="password" value={config.auth.smtp.pass || ''} onChange={e => setConfig({...config, auth: {...config.auth, smtp: {...config.auth.smtp, pass: e.target.value}}})} className="w-full p-2 border border-border rounded bg-background text-sm" />
                        </div>
                      </div>
                      <button 
                        onClick={async () => {
                          if (testingSmtpRef.current) return;
                          if (!config.auth.smtp.host?.trim()) {
                            useToastStore.getState().addToast('error', 'SMTP host is required');
                            return;
                          }
                          testingSmtpRef.current = true;
                          setTestingSmtp(true);
                          try {
                            const res = await api.post('/admin/test-smtp', config.auth.smtp);
                            useToastStore.getState().addToast('success', res.data.message);
                          } catch(err: any) {
                            useToastStore.getState().addToast('error', err.response?.data?.message || err.message);
                          } finally {
                            testingSmtpRef.current = false;
                            setTestingSmtp(false);
                          }
                        }}
                        disabled={testingSmtp}
                        data-testid="admin-smtp-test"
                        className="bg-primary-strong text-white text-xs px-3 py-1.5 rounded hover:bg-primary-strong-hover transition disabled:opacity-50"
                      >
                        {testingSmtp ? 'Testing…' : 'Test connection'}
                      </button>
                    </div>
                  )}
                </div>

                {/* Sign-up: OAuth sign-in or an emailed link (no direct password sign-up) */}
                <div className="p-4 border border-border rounded-lg bg-surface">
                  <div className="text-sm font-bold">Sign-up</div>
                  <div className="mt-2 text-xs text-text-muted">
                    Anyone who signs in with an enabled provider, opens the sign-up link emailed to them (needs SMTP), or opens a workspace invite link (the switch below), gets an account. There is no password sign-up without one of these. Admins can also create users.
                  </div>
                  <div className="mt-3">
                    <label htmlFor="admin-allowed-domains" className="block text-xs font-semibold mb-1">Allowed email domains (sign-up by email link, invite link and SSO)</label>
                    <input autoComplete="off" id="admin-allowed-domains" data-testid="admin-allowed-domains" type="text"
                      key={(config.auth?.allowedEmailDomains || []).join(',')}
                      defaultValue={(config.auth?.allowedEmailDomains || []).map((d: string) => d.replace(/^@/, '')).join(', ')}
                      onBlur={e => e.target.value !== e.target.defaultValue && setConfig({...config, auth: {...config.auth, allowedEmailDomains: e.target.value.split(/[\s,]+/).map(d => d.trim().replace(/^@/, '').toLowerCase()).filter(Boolean).map(d => '@' + d)}})}
                      className="w-full p-2 border border-border rounded bg-background text-sm" placeholder="example.com, gmail.com (empty = any domain)" />
                  </div>
                </div>

                <div className="p-4 border border-border rounded-lg bg-surface">
                  <div className="flex items-center gap-2">
                    <input autoComplete="off"
                      type="checkbox"
                      id="admin-guest-mode"
                      data-testid="admin-guest-mode"
                      checked={config.auth?.guestMode ?? true}
                      onChange={e => setConfig({...config, auth: {...config.auth, guestMode: e.target.checked}})}
                    />
                    <label htmlFor="admin-guest-mode" className="text-sm font-bold">Allow use without an account (guest mode)</label>
                  </div>
                  <div className="mt-2 ml-6 text-xs text-text-muted">
                    Visitors of the web app start working at once; their requests are kept in their own browser until they sign up or sign in. Turn it off to require sign-in. Does not apply to the desktop app.
                  </div>
                </div>

                <div className="p-4 border border-border rounded-lg bg-surface">
                  <div className="flex items-center gap-2">
                    <input autoComplete="off"
                      type="checkbox"
                      id="admin-invite-signup"
                      data-testid="admin-invite-signup"
                      checked={config.auth?.inviteSignUp ?? true}
                      onChange={e => setConfig({...config, auth: {...config.auth, inviteSignUp: e.target.checked}})}
                    />
                    <label htmlFor="admin-invite-signup" className="text-sm font-bold">Allow sign-up through invite links</label>
                  </div>
                  <div className="mt-2 ml-6 text-xs text-text-muted">
                    Anyone who has a workspace invite link can create an account and join, so every workspace owner can bring new people to this server. Turn it off to let only existing accounts use invite links, the ones in invite emails too.
                  </div>
                </div>

                <div className="p-4 border border-border rounded-lg bg-surface">
                  <label htmlFor="admin-public-url" className="block text-sm font-bold mb-1">Public URL</label>
                  <input autoComplete="off" id="admin-public-url" data-testid="admin-public-url" type="text"
                    value={config.auth?.publicUrl ?? ''}
                    onChange={e => setConfig({...config, auth: {...config.auth, publicUrl: e.target.value.trim()}})}
                    className="w-full p-2 border border-border rounded bg-background text-sm" placeholder="https://reqspace.example.com" />
                  <div className="mt-2 text-xs text-text-muted">
                    The address people use to reach this server. Sign-up emails link to it (sign-up by email is refused while it is empty) and the agent skill is filled in with it.
                  </div>
                </div>

                <div className="p-4 border border-border rounded-lg bg-surface">
                  <div className="flex items-center gap-2">
                    <input autoComplete="off"
                      type="checkbox"
                      id="admin-user-directory-global"
                      data-testid="admin-user-directory-global"
                      checked={config.auth?.userDirectoryGlobal ?? false}
                      onChange={e => setConfig({...config, auth: {...config.auth, userDirectoryGlobal: e.target.checked}})}
                    />
                    <label htmlFor="admin-user-directory-global" className="text-sm font-bold">Global user search</label>
                  </div>
                  <div className="mt-2 ml-6 text-xs text-text-muted">
                    Everyone can find every user when adding members. Off: people only find users who share a workspace with them. Suits a company-internal server.
                  </div>
                </div>

                <div className="p-4 border border-border rounded-lg bg-surface">
                  <div className="flex items-center gap-2">
                    <input autoComplete="off"
                      type="checkbox"
                      id="admin-disable-admin-login"
                      data-testid="admin-disable-admin-login"
                      checked={config.auth?.disableAdminLogin || false}
                      onChange={e => setConfig({...config, auth: {...config.auth, disableAdminLogin: e.target.checked}})}
                    />
                    <label htmlFor="admin-disable-admin-login" className="text-sm font-bold">Disable admin password login</label>
                  </div>
                  <div className="mt-2 ml-6 text-xs text-text-muted">
                    Super-admins can no longer sign in with a password; use SSO. Requires an active super-admin who signs in with SSO. If SSO breaks, run the server's admin recovery command to turn it back on.
                  </div>
                </div>

                {/* OAuth sign-in providers (each with its own redirect hostname) */}
                {OAUTH_PROVIDERS.map((provider) => {
                  const key = `${provider}OAuth`;
                  const label = OAUTH_LABELS[provider];
                  const p = config.auth?.[key] || {};
                  const setP = (patch: Record<string, unknown>) => setConfig({ ...config, auth: { ...config.auth, [key]: { ...p, ...patch } } });
                  return (
                    <div key={provider} className="p-4 border border-border rounded-lg bg-surface">
                      <div className="flex items-center gap-2 mb-2">
                        <input autoComplete="off" type="checkbox" id={`admin-${provider}-enabled`} data-testid={`admin-${provider}-enabled`} checked={p.enabled || false} onChange={e => setP({ enabled: e.target.checked })} />
                        <label htmlFor={`admin-${provider}-enabled`} className="text-sm font-bold">{provider === 'microsoft' ? 'Microsoft (Azure / Entra ID)' : provider === 'custom' ? 'Custom OAuth2 / OIDC' : label} OAuth</label>
                      </div>
                      {p.enabled && (
                        <div className="space-y-3 mt-3 ml-6 border-l-2 border-border pl-4">
                          <div>
                            <label htmlFor={`admin-${provider}-redirect-host`} className="block text-xs mb-1 text-text-muted">OAuth URL hostname (hostname only, required)</label>
                            <input id={`admin-${provider}-redirect-host`} data-testid={`admin-${provider}-redirect-host`} type="text" spellCheck={false} value={p.redirectHost || ''} onChange={e => { setHostError(null); setP({ redirectHost: e.target.value.trim() }); }} aria-invalid={hostError === provider || undefined} aria-describedby={hostError === provider ? `admin-${provider}-host-missing` : undefined} className="w-full p-2 border border-border rounded bg-background text-sm font-mono" placeholder="app.example.com" />
                            {hostError === provider && <div id={`admin-${provider}-host-missing`} role="alert" className="text-xs text-danger mt-1">Enter the hostname, for example reqspace.example.com.</div>}
                            {p.redirectHost && /^(https?:\/\/)?[^/]+\/./.test(p.redirectHost) && (
                              <div role="alert" data-testid={`admin-${provider}-redirect-host-error`} className="text-xs text-danger mt-1">Enter only the hostname, without a path; the system adds /auth/{provider}/callback itself.</div>
                            )}
                            {p.redirectHost && redirectUrlFor(p.redirectHost, provider) && (
                              <div className="flex items-center gap-2 text-xs mt-1" data-testid={`admin-${provider}-redirect-url`}>
                                <span className="text-text-muted">Register with the provider:</span>
                                <code className="flex-1 truncate">{redirectUrlFor(p.redirectHost, provider)}</code>
                                <CopyButton text={redirectUrlFor(p.redirectHost, provider)} className="px-2 py-0.5 border border-border rounded hover:bg-hover" />
                              </div>
                            )}
                          </div>
                          {(() => {
                            const required: [string, unknown][] = [['Client ID', p.clientId], ['Client secret', p.clientSecret], ['OAuth URL hostname', p.redirectHost],
                              ...(provider === 'custom' ? [['Authorize URL', p.authorizeUrl], ['Token URL', p.tokenUrl], ['UserInfo URL', p.userinfoUrl]] as [string, unknown][] : [])];
                            const missing = required.filter(([, v]) => !String(v ?? '').trim()).map(([n]) => n);
                            return (
                              <>
                                {missing.length > 0 && (
                                  <div role="status" data-testid={`admin-${provider}-missing`} className="text-xs text-danger">
                                    Not ready: missing {missing.join(', ')}. Until it is set, people cannot sign in with {label}.
                                  </div>
                                )}
                              </>
                            );
                          })()}
                          <div>
                            <label htmlFor={`admin-${provider}-client-id`} className="block text-xs mb-1 text-text-muted">{provider === 'microsoft' ? 'Application (client) ID' : 'Client ID'}</label>
                            <input id={`admin-${provider}-client-id`} autoComplete="off" data-testid={`admin-${provider}-client-id`} type="text" value={p.clientId || ''} onChange={e => setP({ clientId: e.target.value })} className="w-full p-2 border border-border rounded bg-background text-sm" />
                          </div>
                          <div>
                            <label htmlFor={`admin-${provider}-client-secret`} className="block text-xs mb-1 text-text-muted">Client secret</label>
                            <input id={`admin-${provider}-client-secret`} data-testid={`admin-${provider}-client-secret`} type="password" value={p.clientSecret || ''} onChange={e => setP({ clientSecret: e.target.value })} className="w-full p-2 border border-border rounded bg-background text-sm" />
                          </div>
                          <div>
                            <label htmlFor={`admin-${provider}-proxy-url`} className="block text-xs mb-1 text-text-muted">Proxy URL (optional, for the server's calls to the provider)</label>
                            <input id={`admin-${provider}-proxy-url`} autoComplete="off" data-testid={`admin-${provider}-proxy-url`} type="text" value={p.proxyUrl || ''} onChange={e => setP({ proxyUrl: e.target.value })} className="w-full p-2 border border-border rounded bg-background text-sm" placeholder="http://user:pass@proxy.example.com:8080" />
                          </div>
                          {provider === 'custom' && (
                            <>
                              {([
                                ['name', 'Button label', 'SSO'],
                                ['authorizeUrl', 'Authorize URL', 'https://idp.example.com/authorize'],
                                ['tokenUrl', 'Token URL', 'https://idp.example.com/token'],
                                ['userinfoUrl', 'UserInfo URL (must return email)', 'https://idp.example.com/userinfo'],
                                ['scope', 'Scope', 'openid email profile'],
                              ] as const).map(([field, text, ph]) => (
                                <div key={field}>
                                  <label htmlFor={`admin-custom-${field}`} className="block text-xs mb-1 text-text-muted">{text}</label>
                                  <input id={`admin-custom-${field}`} autoComplete="off" data-testid={`admin-custom-${field}`} type="text" value={p[field] || ''} onChange={e => setP({ [field]: e.target.value })} className="w-full p-2 border border-border rounded bg-background text-sm" placeholder={ph} />
                                </div>
                              ))}
                            </>
                          )}
                          {provider === 'microsoft' && (
                            <div>
                              <label htmlFor="admin-microsoft-tenant-id" className="block text-xs mb-1 text-text-muted">Tenant ID (or common / organizations / consumers)</label>
                              <input id="admin-microsoft-tenant-id" autoComplete="off" data-testid="admin-microsoft-tenant-id" type="text" value={p.tenantId || ''} onChange={e => setP({ tenantId: e.target.value })} className="w-full p-2 border border-border rounded bg-background text-sm" placeholder="common" />
                              <div className="flex items-start gap-2 mt-3">
                                <input autoComplete="off" id="admin-microsoft-require-verified" data-testid="admin-microsoft-require-verified" type="checkbox" className="mt-0.5" checked={p.requireVerifiedEmail !== false} onChange={e => setP({ requireVerifiedEmail: e.target.checked })} />
                                <label htmlFor="admin-microsoft-require-verified" className="text-xs text-text-muted">
                                  Require verified email (xms_edov=true). Applies to common / organizations / consumers: work and school accounts sign in only if the <code>xms_edov</code> optional claim is added to the ID token in Azure. Turn off only if you trust every Microsoft tenant, because an admin of any tenant could then sign in as any of your users by email. A specific Tenant ID is not affected.
                                </label>
                              </div>
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}

              </div>
            </Section>

            <Section title="Server & security" testId="admin-server-settings">
              {(() => {
                const server = config.server || {};
                const rateLimit = server.rateLimit || {};
                const setServer = (patch: any) => setConfig({ ...config, server: { ...server, ...patch } });
                const setRate = (patch: any) => setServer({ rateLimit: { ...rateLimit, ...patch } });
                return (
                  <div className="space-y-4">
                    <div>
                      <label htmlFor="admin-server-cookie-secure" className="block text-sm font-medium mb-1">Session cookie “Secure” flag</label>
                      <select id="admin-server-cookie-secure"
                        data-testid="admin-server-cookie-secure"
                        value={server.cookieSecure || 'auto'}
                        onChange={e => setServer({ cookieSecure: e.target.value })}
                        className="w-full p-2 border border-border rounded bg-surface"
                      >
                        <option value="auto">Auto (secure over HTTPS, follows the request)</option>
                        <option value="on">Always secure (HTTPS only)</option>
                        <option value="off">Never (plain HTTP, trusted network only)</option>
                      </select>
                    </div>
                    <div className="flex items-center gap-2">
                      <input autoComplete="off"
                        type="checkbox"
                        id="admin-server-ratelimit-enabled"
                        data-testid="admin-server-ratelimit-enabled"
                        checked={rateLimit.enabled ?? true}
                        onChange={e => setRate({ enabled: e.target.checked })}
                      />
                      <label htmlFor="admin-server-ratelimit-enabled" className="text-sm font-medium">Rate-limit login, registration and public endpoints</label>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      <div>
                        <label htmlFor="admin-server-login-max" className="block text-sm font-medium mb-1">Sign-in attempts per 15 min (per IP)</label>
                        <input id="admin-server-login-max" autoComplete="off"
                          type="number"
                          min={1}
                          data-testid="admin-server-login-max"
                          value={rateLimit.loginMax ?? 15}
                          onChange={e => setRate({ loginMax: +e.target.value })}
                          className="w-full p-2 border border-border rounded bg-surface"
                        />
                      </div>
                      <div>
                        <label htmlFor="admin-server-register-max" className="block text-sm font-medium mb-1">Registrations per hour (per IP)</label>
                        <input id="admin-server-register-max" autoComplete="off"
                          type="number"
                          min={1}
                          data-testid="admin-server-register-max"
                          value={rateLimit.registerMax ?? 10}
                          onChange={e => setRate({ registerMax: +e.target.value })}
                          className="w-full p-2 border border-border rounded bg-surface"
                        />
                      </div>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      {([
                        ['mutationMax', 'Writes per minute (per IP)', 300, 'admin-server-mutation-max'],
                        ['readMax', 'Reads per minute (per IP)', 2000, 'admin-server-read-max'],
                        ['shareMax', 'Shared-link views per 15 min (per IP)', 100, 'admin-server-share-max'],
                        ['errorReportMax', 'Client error reports per minute (per IP)', 30, 'admin-server-error-report-max'],
                        ['inviteMailMax', 'Invite emails per day (whole server, always applies)', 500, 'admin-server-invite-mail-max'],
                      ] as const).map(([field, text, fallback, testId]) => (
                        <div key={field}>
                          <label htmlFor={testId} className="block text-sm font-medium mb-1">{text}</label>
                          <input id={testId} autoComplete="off"
                            type="number"
                            min={1}
                            data-testid={testId}
                            value={rateLimit[field] ?? fallback}
                            onChange={e => setRate({ [field]: +e.target.value })}
                            className="w-full p-2 border border-border rounded bg-surface"
                          />
                        </div>
                      ))}
                    </div>
                    <div>
                      <label htmlFor="admin-server-trust-proxy" className="block text-sm font-medium mb-1">Trust proxy (empty = off, a hop count such as 1, or a comma-separated IP/CIDR list)</label>
                      <input id="admin-server-trust-proxy" autoComplete="off"
                        type="text"
                        data-testid="admin-server-trust-proxy"
                        value={server.trustProxy ?? ''}
                        onChange={e => setServer({ trustProxy: e.target.value })}
                        className="w-full p-2 border border-border rounded bg-surface"
                        placeholder="1"
                      />
                      <p className="text-xs text-text-muted mt-0.5">Set this when the server runs behind a reverse proxy; otherwise every visitor shares the proxy's IP and X-Forwarded-For is ignored.</p>
                    </div>
                    {(() => {
                      const redis = server.redis || {};
                      const setRedis = (patch: any) => setServer({ redis: { ...redis, ...patch } });
                      const field = (key: string, label: string, type = 'text', numeric = false) => (
                        <div key={key}>
                          <label htmlFor={`admin-redis-${key}`} className="block text-xs mb-1 text-text-muted">{label}</label>
                          <input id={`admin-redis-${key}`} type={type} data-testid={`admin-redis-${key}`}
                            value={redis[key] ?? (numeric ? 0 : '')}
                            onChange={e => setRedis({ [key]: numeric ? +e.target.value : e.target.value })}
                            className="w-full p-2 border border-border rounded bg-background text-sm" />
                        </div>
                      );
                      return (
                        <div className="p-3 border border-border rounded space-y-2">
                          <div className="flex items-center gap-2">
                            <input autoComplete="off" type="checkbox" id="admin-redis-enabled" data-testid="admin-redis-enabled"
                              checked={redis.enabled ?? false} onChange={e => setRedis({ enabled: e.target.checked })} />
                            <label htmlFor="admin-redis-enabled" className="text-sm font-medium">Redis for realtime sync across several servers</label>
                          </div>
                          <p className="text-xs text-text-muted" data-testid="admin-redis-note">Rate limits switch to Redis as soon as you save (back to memory if you disable it or Redis fails). Realtime sync across servers is attached only when the server starts, so it needs a restart to apply. A connection that fails is rejected on save; if Redis is unreachable at startup the server runs without it. REDIS_URL, when set, overrides these settings.</p>
                          {redis.enabled && (
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                              {field('host', 'Host')}
                              {field('port', 'Port', 'number', true)}
                              {field('username', 'User')}
                              {field('password', 'Password', 'password')}
                              {field('db', 'Database (0-15)', 'number', true)}
                              <label className="flex items-center gap-2 text-sm self-end pb-2">
                                <input autoComplete="off" type="checkbox" data-testid="admin-redis-tls" checked={redis.tls ?? false} onChange={e => setRedis({ tls: e.target.checked })} />
                                TLS
                              </label>
                              <button
                                disabled={testingRedis}
                                data-testid="admin-redis-test"
                                onClick={async () => {
                                  setTestingRedis(true);
                                  try {
                                    const { enabled: _e, ...body } = redis;
                                    const res = await api.post('/admin/test-redis', body);
                                    useToastStore.getState().addToast('success', res.data.message);
                                  } catch (err: any) {
                                    useToastStore.getState().addToast('error', err.response?.data?.message || err.message);
                                  } finally {
                                    setTestingRedis(false);
                                  }
                                }}
                                className="bg-primary-strong text-white text-xs px-3 py-1.5 rounded hover:bg-primary-strong-hover transition disabled:opacity-50 w-fit"
                              >
                                {testingRedis ? 'Testing…' : 'Test connection'}
                              </button>
                            </div>
                          )}
                        </div>
                      );
                    })()}
                    <div>
                      <label htmlFor="admin-server-allowed-origins" className="block text-sm font-medium mb-1">Extra allowed browser origins (one per line; ignored in production)</label>
                      <textarea
                        key={undoTick}
                        id="admin-server-allowed-origins"
                        data-testid="admin-server-allowed-origins"
                        spellCheck={false}
                        rows={2}
                        defaultValue={(server.allowedOrigins || []).join('\n')}
                        onBlur={e => setServer({ allowedOrigins: Array.from(new Set(e.target.value.split('\n').map((x: string) => x.trim()).filter(Boolean))) })}
                        className="w-full p-2 border border-border rounded bg-surface text-sm font-mono"
                        placeholder="http://localhost:5174"
                      />
                    </div>
                    <div className="flex items-center gap-2">
                      <input autoComplete="off"
                        type="checkbox"
                        id="admin-server-capture-auth-failures"
                        data-testid="admin-server-capture-auth-failures"
                        checked={server.captureAuthFailures ?? true}
                        onChange={e => setServer({ captureAuthFailures: e.target.checked })}
                      />
                      <label htmlFor="admin-server-capture-auth-failures" className="text-sm font-medium">Record 401/403 responses in the error log</label>
                    </div>
                    <div>
                      <label htmlFor="admin-server-error-dedupe" className="block text-sm font-medium mb-1">Error log de-duplication window, ms (0 = record every occurrence)</label>
                      <input id="admin-server-error-dedupe" autoComplete="off"
                        type="number"
                        min={0}
                        data-testid="admin-server-error-dedupe"
                        value={server.errorDedupeMs ?? 60000}
                        onChange={e => setServer({ errorDedupeMs: +e.target.value })}
                        className="w-full p-2 border border-border rounded bg-surface"
                      />
                    </div>
                    <p className="text-xs text-text-muted">
                      The database connection, Redis URL and admin password are the only settings that stay in the server's environment.
                    </p>
                  </div>
                );
              })()}
            </Section>

            <Section title="History limits">
              <div className="space-y-4">
                <div>
                  <label htmlFor="admin-history-max-body-kb" className="block text-sm font-medium mb-1">Max request body KB (before truncate)</label>
                  <input id="admin-history-max-body-kb" data-testid="admin-history-max-body-kb" autoComplete="off" 
                    type="number" 
                    value={config.history?.maxRequestBodyKB || 10} 
                    onChange={e => setConfig({...config, history: {...config.history, maxRequestBodyKB: +e.target.value}})}
                    className="w-full p-2 border border-border rounded bg-surface"
                  />
                </div>
                <div>
                  <label htmlFor="admin-history-max-user-mb" className="block text-sm font-medium mb-1">Max total history per user MB</label>
                  <input id="admin-history-max-user-mb" data-testid="admin-history-max-user-mb" autoComplete="off" 
                    type="number" 
                    value={config.history?.maxTotalPerUserMB || 20} 
                    onChange={e => setConfig({...config, history: {...config.history, maxTotalPerUserMB: +e.target.value}})}
                    className="w-full p-2 border border-border rounded bg-surface"
                  />
                </div>
                <div>
                  <label htmlFor="admin-history-max-workspace-mb" className="block text-sm font-medium mb-1">Max history per user in a workspace MB (0 = off, oldest entries are deleted first)</label>
                  <input id="admin-history-max-workspace-mb" autoComplete="off"
                    type="number"
                    min={0}
                    data-testid="admin-history-max-workspace-mb"
                    value={config.history?.maxTotalPerWorkspaceMB ?? 10}
                    onChange={e => setConfig({...config, history: {...config.history, maxTotalPerWorkspaceMB: +e.target.value}})}
                    className="w-full p-2 border border-border rounded bg-surface"
                  />
                </div>
                <div>
                  <label htmlFor="admin-history-max-records" className="block text-sm font-medium mb-1">Max history records per user (0 = unlimited)</label>
                  <input id="admin-history-max-records" autoComplete="off"
                    type="number"
                    min={0}
                    data-testid="admin-history-max-records"
                    value={config.history?.maxRecords ?? 0}
                    onChange={e => setConfig({...config, history: {...config.history, maxRecords: +e.target.value}})}
                    className="w-full p-2 border border-border rounded bg-surface"
                  />
                </div>
                <div>
                  <label htmlFor="admin-history-retention-days" className="block text-sm font-medium mb-1">History retention days (0 = keep forever)</label>
                  <input id="admin-history-retention-days" autoComplete="off"
                    type="number"
                    min={0}
                    data-testid="admin-history-retention-days"
                    value={config.history?.retentionDays ?? 0}
                    onChange={e => setConfig({...config, history: {...config.history, retentionDays: +e.target.value}})}
                    className="w-full p-2 border border-border rounded bg-surface"
                  />
                </div>
              </div>
            </Section>

          </div>
        )}

        {!loading && dirty && (
          <div role="region" aria-label="Unsaved changes" data-testid="admin-save-bar" className="sticky bottom-0 z-10 flex flex-wrap items-center gap-2 px-4 sm:px-8 py-3 bg-surface-raised border-t border-border">
            <span role="status" className="mr-auto text-sm font-medium flex items-center gap-2 max-sm:w-full"><TriangleAlert className="w-4 h-4 text-warning" aria-hidden="true" />You have unsaved changes</span>
            <Button variant="secondary" data-testid="admin-discard" disabled={saving} onClick={() => { discardConfig(); useToastStore.getState().addToast('info', 'Changes discarded'); }}>Discard</Button>
            <Button data-testid="admin-save-config" disabled={saving} onClick={() => void saveConfig()}>{saving ? 'Saving…' : 'Save settings'}</Button>
          </div>
        )}
      </div>
      {leaving && (
        <ConfirmModal
          testId="admin-leave-dialog"
          title="Save your changes?"
          message="You changed the settings and did not save them."
          cancelLabel="Keep editing"
          cancelTestId="leave-stay"
          confirmLabel="Discard changes"
          confirmTestId="leave-discard"
          saveAction={{ label: 'Save settings', onClick: async () => { const go = leaving; setLeaving(null); if (await saveConfig()) go(); else stay(); } }}
          onConfirm={() => { const go = leaving; setLeaving(null); discardConfig(); go(); }}
          onCancel={stay}
        />
      )}
      
      {selectedWorkspaceId && (
        <WorkspacePermissionsModal
          workspaceId={selectedWorkspaceId} 
          onClose={() => setSelectedWorkspaceId(null)} 
        />
      )}
      
      {userToDelete && (
        <DeleteUserDialog user={userToDelete} onClose={() => setUserToDelete(null)} onDeleted={handleUserDeleted} />
      )}

      {userToReset && (
        <ResetPasswordDialog user={userToReset} onClose={() => setUserToReset(null)} onReset={(at) => handlePasswordReset(userToReset._id, at)} />
      )}

      {isAddUserModalOpen && (
        <AddUserModal 
          onClose={() => setIsAddUserModalOpen(false)}
          onSuccess={() => fetchUsers()}
        />
      )}
    </div>
  );
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function WorkspacePermissionsModal({ workspaceId, onClose }: { workspaceId: string, onClose: () => void }) {
  const [workspace, setWorkspace] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [email, setEmail] = useState('');
  const [picked, setPicked] = useState<{ name?: string; email: string } | null>(null);
  const [role, setRole] = useState('viewer');
  const [error, setError] = useState('');
  useEscape(onClose);
  const memberRoles: Record<string, string> = {};
  for (const m of workspace?.members || []) if (m.userId?._id) memberRoles[m.userId._id] = m.role;

  const fetchWorkspace = async (quiet = false) => {
    if (!quiet) setLoading(true);
    try {
      const res = await api.get(`/workspaces/${workspaceId}`);
      setWorkspace(res.data);
    } catch (e: any) {
      setError(e.response?.data?.message || 'Failed to load workspace');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchWorkspace();
  }, [workspaceId]);

  // Live: this workspace's room says when members or invites change. The app's socket is in the active workspace's room only.
  useEffect(() => {
    const socket = io(window.location.origin, { path: '/ws', withCredentials: true, transports: ['websocket'] });
    socket.on('connect', () => socket.emit('join:workspace', workspaceId));
    socket.on('workspace:members_changed', (p: { workspaceId: string }) => { if (p.workspaceId === workspaceId) void fetchWorkspace(true); });
    return () => { socket.disconnect(); };
  }, [workspaceId]);

  const handleInvite = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    const target = (picked?.email ?? email).trim().toLowerCase();
    if (!picked && !EMAIL_RE.test(target)) return;
    const waiting = workspace?.invites?.find((i: Waiting) => i.email === target);
    try {
      const { data } = await api.post(`/workspaces/${workspaceId}/members`, { email: target, role });
      inviteSentToast(target, role, waiting?.role, data ?? {}, workspaceId);
      setEmail('');
      setPicked(null);
      fetchWorkspace();
    } catch (e: any) {
      setError(e.response?.data?.message || 'Failed to add member');
    }
  };

  const handleCancelInvite = async (inviteEmail: string) => {
    try {
      await api.delete(`/workspaces/${workspaceId}/invites/${encodeURIComponent(inviteEmail)}`);
      useToastStore.getState().addToast('success', `Invite for ${inviteEmail} cancelled`);
      fetchWorkspace();
    } catch (e: any) {
      setError(e.response?.data?.message || 'Failed to cancel the invite');
    }
  };

  const handleChangeRole = async (userId: string, newRole: string) => {
    try {
      await api.put(`/workspaces/${workspaceId}/members/${userId}`, { role: newRole });
      fetchWorkspace();
    } catch (e: any) {
      setError(e.response?.data?.message || 'Failed to change role');
    }
  };

  const handleRemove = async ({ _id: userId, name, email }: { _id: string; name?: string; email?: string }) => {
    if (!(await customConfirm('Remove member', <>Remove <bdi className="font-semibold text-text">{name || 'this member'}</bdi>{email ? ` (${email})` : ''} from <bdi className="font-semibold text-text">{workspace?.name}</bdi>? They lose access to its collections and environments.</>, 'Remove'))) return;
    try {
      await api.delete(`/workspaces/${workspaceId}/members/${userId}`);
      fetchWorkspace();
    } catch (e: any) {
      setError(e.response?.data?.message || 'Failed to remove member');
    }
  };

  return (
    <ModalOverlay role="dialog" aria-modal="true" aria-label="Manage permissions">
      <div className="bg-background rounded-xl shadow-2xl w-full max-w-2xl flex flex-col max-h-[90vh] border border-border">
        <div className="flex items-center justify-between p-4 border-b border-border">
          <h2 className="text-xl font-bold">Manage permissions {workspace ? <>- <bdi>{workspace.name}</bdi></> : ''}</h2>
          <button onClick={onClose} data-testid="admin-perm-close" aria-label="Close" className={`p-1 text-text-muted hover:text-text rounded-md ${FOCUS}`}>
            <X size={20} />
          </button>
        </div>
        
        <div className="flex-1 overflow-y-auto p-4 flex flex-col gap-6">
          {error && <div role="alert" className="p-3 bg-danger-subtle text-danger border border-danger rounded-md text-sm">{error}</div>}
          
          {loading ? (
            <div className="flex items-center justify-center py-10 flex-col gap-3 text-text-muted">
              <div className="animate-spin rounded-full h-8 w-8 border-t-2 border-b-2 border-primary"></div>
              <span>Loading workspace details…</span>
            </div>
          ) : (
            <>
              <form onSubmit={handleInvite} className="flex gap-2 items-end bg-surface p-4 rounded-lg border border-border">
                <div className="flex-1 min-w-0">
                  <label className="block text-xs font-semibold mb-1">Person (name or email)</label>
                  {picked ? (
                    <div data-testid="admin-perm-selected-user" className="flex items-center gap-2 border border-border bg-background rounded px-2 py-1.5 text-sm">
                      <span dir="auto" className="font-medium truncate">{picked.name || picked.email}</span>
                      {picked.name && <span className="text-text-muted truncate">{picked.email}</span>}
                      <button type="button" onClick={() => { setPicked(null); setEmail(''); }} aria-label="Clear selected person" className={`ml-auto p-0.5 text-text-muted hover:text-text rounded ${FOCUS}`}>
                        <X size={14} aria-hidden="true" />
                      </button>
                    </div>
                  ) : (
                    <UserAutocomplete
                      states
                      testIdPrefix="admin-perm"
                      ariaLabel="Person to add, by name or email"
                      placeholder="Type a name or email…"
                      value={email}
                      onChange={setEmail}
                      onSelect={(addr, user) => { setPicked({ name: user?.name, email: addr }); setEmail(''); }}
                      memberIds={memberRoles}
                    />
                  )}
                </div>
                <div>
                  <label className="block text-xs font-semibold mb-1">Role</label>
                  <Listbox
                    data-testid="admin-perm-invite-role"
                    aria-label="Role"
                    value={role}
                    onChange={setRole}
                    options={ROLE_OPTIONS}
                    className="w-40"
                  />
                </div>
                <Button type="submit" data-testid="admin-perm-add-btn" disabled={!picked && !EMAIL_RE.test(email.trim())}>Invite</Button>
              </form>
              <p data-testid="admin-perm-role-help" className="-mt-3 text-xs text-text-muted">
                <strong>Viewer</strong> can read. <strong>Limited</strong> sees only the collections shared with them. <strong>Editor</strong> can also change requests and collections. <strong>Owner</strong> can also manage members and delete the workspace. A workspace always keeps at least one Owner. The person becomes a member only after they accept.
              </p>
              <p data-testid="admin-perm-viewer-note" className="-mt-5 text-xs text-text-muted">{VIEWER_SECRETS_NOTE}</p>

              {workspace && (
                <h3 className="-mb-3 text-sm font-semibold">Members ({workspace.members.length}){workspace.invites?.length > 0 && ` · Invited (${workspace.invites.length})`}</h3>
              )}

              {workspace && (
                <div className="border border-border rounded-lg overflow-x-auto">
                  <table className="w-full text-left text-sm">
                    <thead className="bg-surface border-b border-border">
                      <tr>
                        <th className="p-3">User</th>
                        <th className="p-3">Email</th>
                        <th className="p-3">Role</th>
                        <th className="p-3 w-16">Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      {workspace.members.map((m: any) => (
                        <tr key={m.userId?._id || Math.random()} className="border-b border-border last:border-0 hover:bg-surface">
                          <td className="p-3 font-medium"><bdi>{m.userId?.name || "Deleted user"}</bdi></td>
                          <td className="p-3 text-text-muted">{m.userId?.email || "N/A"}</td>
                          <td className="p-3">
                            <select
                              value={m.role}
                              aria-label={`Role for ${m.userId?.name || 'member'}`}
                              onChange={(e) => handleChangeRole(m.userId?._id, e.target.value)}
                              className="bg-background border border-border rounded px-2 py-1 text-xs"
                            >
                              {ROLE_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                            </select>
                          </td>
                          <td className="p-3">
                            {m.role !== 'owner' && (
                              <button onClick={() => handleRemove(m.userId ?? {})} aria-label={`Remove ${m.userId?.name || 'member'}`} title="Remove member" className={`p-1 text-text-muted hover:text-danger rounded ${FOCUS}`}>
                                <Trash2 className="w-4 h-4" aria-hidden="true" />
                              </button>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              {workspace?.invites?.length > 0 && (
                <ul data-testid="admin-perm-pending" className="-mt-3 shrink-0 border border-border rounded-lg divide-y divide-border">
                  {workspace.invites.map((i: Waiting) => <WaitingInviteRow key={i.email} invite={i} onCancel={() => handleCancelInvite(i.email)} />)}
                </ul>
              )}
            </>
          )}
        </div>
      </div>
    </ModalOverlay>
  );
}
