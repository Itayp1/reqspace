import { LockPanel } from '../common/GuestLock';
import { DialogPanel } from '../ui/Dialog';
import { Button } from '../ui/Button';
import { Listbox, ROLE_OPTIONS } from '../ui/Listbox';
import { Badge } from '../ui/Badge';
import { Tabs } from '../ui/Tabs';
import { useState, useEffect, useRef } from 'react';
import { X, UserPlus, Trash2 } from 'lucide-react';
import { ModalOverlay } from '../common/ModalOverlay';
import { useAuthStore } from '../../store/authStore';
import api from '../../api/axios';
import { UserAutocomplete } from '../common/UserAutocomplete';
import { useToastStore } from '../../store/toastStore';
import { ConfirmModal } from '../common/ConfirmModal';
import { DuplicateWorkspaceModal } from './DuplicateWorkspaceModal';
import { useSaveShortcut } from '../../hooks/useSaveShortcut';
import { apiErrorMessage } from '../../utils/apiError';
import { InviteLinksTab } from './InviteLinksTab';
import { ScriptHostsTab } from './ScriptHostsTab';
import { ACTION_TEXT, changedFieldsText } from '../../utils/auditActions';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** Under a member's email (owners only get these from the server): what collection access leaves them. */
const memberSeesLine = (m: { role?: string; seesOnly?: string[]; doesntSee?: string[] }) =>
  m.role === 'limited' && m.seesOnly
    ? (m.seesOnly.length ? `Sees only: ${m.seesOnly.join(', ')}` : 'Sees no collections yet')
    : m.doesntSee?.length ? `Doesn't see: ${m.doesntSee.join(', ')}` : '';

function activityText(log: { action: string; details?: any }) {
  const d = log.details || {};
  const verb = ACTION_TEXT[log.action] ?? log.action.replace(/[._]/g, ' ');
  const name = d.requestName || d.name || d.email || d.memberName;
  const fields = Array.isArray(d.fields) && /\.update$/.test(log.action) ? changedFieldsText(d.fields) : '';
  const list = (v: unknown) => (Array.isArray(v) ? v.join(', ') : typeof v === 'number' ? `${v} environment${v === 1 ? '' : 's'}` : '');
  const envParts = log.action === 'collection.environments'
    ? [d.attached?.length ? `attached ${list(d.attached)}` : '', d.detached ? `detached ${list(d.detached)}` : '', d.default ? `default: ${d.default}` : ''].filter(Boolean).join('; ')
    : '';
  const place = log.action === 'request.create' && d.collectionName ? ` in “${d.folderName ? `${d.collectionName} / ${d.folderName}` : d.collectionName}”` : '';
  const extra = envParts ? ` (${envParts})` : place ? place : log.action === 'workspace.member.role_change' && d.oldRole && d.newRole ? ` (${d.oldRole} → ${d.newRole})`
    : /\.rename$/.test(log.action) && d.from ? ` (was “${d.from}”)`
    : fields ? ` (${fields})` : '';
  return { verb, name: typeof name === 'string' ? name : '', extra };
}

export default function WorkspaceSettingsModal({ onClose, initialTab = 'general' }: { onClose: () => void; initialTab?: 'general' | 'members' | 'links' | 'script-hosts' | 'activity' }) {
  const { activeWorkspace, workspaces, setWorkspaces, setActiveWorkspace, user } = useAuthStore();
  // A limited member has no Members tab (collection access).
  const isLimited = activeWorkspace?.myRole === 'limited' && !user?.isSuperAdmin;
  const [activeTab, setActiveTab] = useState<'general' | 'members' | 'links' | 'script-hosts' | 'activity'>(
    (initialTab === 'members' || initialTab === 'activity') && isLimited ? 'general' : initialTab);
  // Made limited while the modal is open: the hidden tab is left too.
  useEffect(() => { if (isLimited && (activeTab === 'members' || activeTab === 'activity')) setActiveTab('general'); }, [isLimited, activeTab]);
  // On a phone the tab row is wider than the dialog: fade the cut edge while more tabs are off-screen (UX-056/220).
  const [name, setName] = useState(activeWorkspace?.name || '');
  const [description, setDescription] = useState('');
  const [isPublic, setIsPublic] = useState(activeWorkspace?.isPublic || false);
  // The details request can resolve after the user has already typed. Applying
  // the server payload then would wipe that edit and a Save would persist the
  // old name.
  const edited = useRef({ name: false, description: false, isPublic: false });
  const [members, setMembers] = useState<any[]>([]);
  const [invites, setInvites] = useState<Array<{ email: string; role: string }>>([]);
  const [activityLogs, setActivityLogs] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteRole, setInviteRole] = useState('viewer');
  const [emailError, setEmailError] = useState('');
  const [inviting, setInviting] = useState(false);
  const emailInput = useRef<HTMLInputElement>(null);
  const [error, setError] = useState('');
  const [showDuplicate, setShowDuplicate] = useState(false);
  // Collection access: "Make <name> a limited member?" before a member loses the collections open to everyone.
  const [limitedAsk, setLimitedAsk] = useState<any | null>(null);
  const [confirmConfig, setConfirmConfig] = useState<{isOpen: boolean; title: string; message: string; confirmLabel?: string; onConfirm: () => void}>({isOpen: false, title: '', message: '', onConfirm: () => {}});

  useEffect(() => {
    if (activeWorkspace) {
      setLoading(true);
      Promise.all([
        api.get(`/workspaces/${activeWorkspace._id}`),
        // R4-LIMITED-TOAST: a limited member has no Activity tab (the server refuses it to them).
        isLimited ? Promise.resolve({ data: [] }) : api.get(`/workspaces/${activeWorkspace._id}/activity`).catch(() => ({ data: [] }))
      ]).then(([res, actRes]) => {
        if (!edited.current.name) setName(res.data.name);
        if (!edited.current.description) setDescription(res.data.description || '');
        if (!edited.current.isPublic) setIsPublic(res.data.isPublic || false);
        setMembers(res.data.members || []);
        setInvites(res.data.invites || []);
        setActivityLogs(actRes.data || []);
      }).catch(err => console.error(err))
        .finally(() => setLoading(false));
    }
  }, [activeWorkspace]);

  const changeRole = async (m: any, role: string) => {
    await api.put(`/workspaces/${activeWorkspace?._id}/members/${m.userId?._id}`, { role });
    await refreshMembers();
    if (m.role === 'limited' && (role === 'viewer' || role === 'editor')) {
      useToastStore.getState().addToast('success', 'They see every collection open to everyone.', undefined, `${m.userId?.name || 'They'} is now a ${role}`);
    }
  };

  // R5-PENDING-INVITE: the redeem of a signed-in invitee's invite can answer a live refresh before the refresh that
  // follows the invite POST; only the newest answer may draw, or the older one brings the "Pending" row back.
  const membersSeq = useRef(0);
  const refreshMembers = async () => {
    const mine = ++membersSeq.current;
    try {
      const res = await api.get(`/workspaces/${activeWorkspace?._id}`);
      if (mine !== membersSeq.current) return;
      setMembers(res.data.members || []);
      setInvites(res.data.invites || []);
    } catch (e) {
      console.error(e);
    }
  };

  useEffect(() => {
    const onChanged = (e: Event) => { if ((e as CustomEvent).detail === activeWorkspace?._id) refreshMembers(); };
    window.addEventListener('workspace-members-changed', onChanged);
    return () => window.removeEventListener('workspace-members-changed', onChanged);
  }, [activeWorkspace?._id]);

  // R6-ACTIVITY-LIVE: while Activity is open, a workspace change reads the log again (debounced, the first page only).
  const activityWsId = activeWorkspace?._id;
  useEffect(() => {
    if (activeTab !== 'activity' || isLimited || !activityWsId) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const reload = () => {
      api.get(`/workspaces/${activityWsId}/activity`).then((r) => setActivityLogs(r.data || [])).catch(() => {});
    };
    const onChanged = () => { clearTimeout(timer); timer = setTimeout(reload, 1000); };
    window.addEventListener('workspace-activity-changed', onChanged);
    return () => { clearTimeout(timer); window.removeEventListener('workspace-activity-changed', onChanged); };
  }, [activeTab, isLimited, activityWsId]);

  const handleUpdate = async () => {
    try {
      const res = await api.put(`/workspaces/${activeWorkspace?._id}`, { name, description, isPublic });
      const updatedWorkspaces = workspaces.map(w => w._id === res.data._id ? { ...w, name: res.data.name, isPublic: res.data.isPublic } : w);
      setWorkspaces(updatedWorkspaces);
      setActiveWorkspace(updatedWorkspaces.find(w => w._id === res.data._id) || null);
      setError('');
      useToastStore.getState().addToast('success', 'Workspace settings saved');
    } catch (e: any) {
      const message = e.response?.data?.message || 'Failed to update';
      setError(message);
      useToastStore.getState().addToast('error', message);
    }
  };

  const BAD_EMAIL = 'Enter a valid email address, for example name@example.com.';
  const checkEmail = () => {
    const ok = EMAIL_RE.test(inviteEmail.trim());
    setEmailError(ok ? '' : BAD_EMAIL);
    return ok;
  };

  const handleAddMember = async (e: React.FormEvent) => {
    e.preventDefault();
    if (inviting) return;
    if (!checkEmail()) { emailInput.current?.focus(); return; }
    const email = inviteEmail.trim().toLowerCase();
    setInviting(true);
    try {
      await api.post(`/workspaces/${activeWorkspace?._id}/members`, { email, role: inviteRole });
      await refreshMembers();
      useToastStore.getState().addToast('success', `Invitation sent to ${email}`);
      setInviteEmail('');
      setError('');
    } catch (e: any) {
      setEmailError(apiErrorMessage(e, 'Failed to add member'));
    } finally {
      setInviting(false);
    }
  };

  const handleDeleteWorkspace = async () => {
    try {
      await api.delete(`/workspaces/${activeWorkspace?._id}`);
      const updatedWorkspaces = workspaces.filter(w => w._id !== activeWorkspace?._id);
      setWorkspaces(updatedWorkspaces);
      setActiveWorkspace(updatedWorkspaces[0] || null);
      onClose();
    } catch (e: any) {
      const message = e.response?.data?.message || 'Failed to delete workspace';
      setError(message);
      useToastStore.getState().addToast('error', message);
    }
  };

  const revokeInvite = (email: string) => setConfirmConfig({
    isOpen: true,
    title: 'Revoke Invite',
    message: `${email} will not be able to join with this invite. This cannot be undone.`,
    confirmLabel: 'Revoke',
    onConfirm: async () => {
      setConfirmConfig(prev => ({ ...prev, isOpen: false }));
      try {
        await api.delete(`/workspaces/${activeWorkspace?._id}/invites/${encodeURIComponent(email)}`);
        await refreshMembers();
        useToastStore.getState().addToast('success', `Invite for ${email} revoked`);
      } catch (e: any) {
        const message = e.response?.data?.message || 'Failed to revoke invite';
        setError(message);
        useToastStore.getState().addToast('error', message);
      }
    },
  });

  const executeRemoveMember = async (userId: string) => {
    try {
      await api.delete(`/workspaces/${activeWorkspace?._id}/members/${userId}`);
      // Leaving: the server pushes workspace:access_revoked, which switches workspace.
      if (userId !== user?.id) await refreshMembers();
    } catch (e: any) {
      const message = e.response?.data?.message || 'Failed to remove member';
      setError(message);
      useToastStore.getState().addToast('error', message);
    }
  };

  const handleRemove = (member: any) => {
    const userId = member.userId?._id;
    const who = [member.userId?.name, member.userId?.email && `(${member.userId.email})`].filter(Boolean).join(' ') || 'this member';
    setConfirmConfig({
      isOpen: true,
      title: 'Remove member',
      message: `Remove ${who} from ${activeWorkspace?.name || 'this workspace'}? They lose access to all of its collections, and open invite links stop working, so no one comes back through one.`,
      confirmLabel: 'Remove',
      onConfirm: () => {
        setConfirmConfig(prev => ({ ...prev, isOpen: false }));
        executeRemoveMember(userId);
      }
    });
  };

  // Dummy original for replacement matching
  

  const isOwner = activeWorkspace?.myRole === 'owner';
  const ownerCount = members.filter(m => m.role === 'owner').length;
  useSaveShortcut(() => { if (isOwner && activeTab === 'general' && !loading && !confirmConfig.isOpen && !showDuplicate) handleUpdate(); });

  // The confirm dialog (rendered inside this one) owns Escape while it is open.
  useEffect(() => {
    if (confirmConfig.isOpen || showDuplicate) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); onClose(); } };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose, confirmConfig.isOpen, showDuplicate]);

  if (user?.isGuest) {
    // A guest has the one local workspace: nothing to rename, share or invite.
    return (
      <ModalOverlay>
        <DialogPanel role="dialog" aria-modal="true" aria-labelledby="ws-settings-title" className="max-w-[600px] max-h-[min(640px,100%)]">
          <div className="flex items-center justify-between p-4 border-b border-border bg-surface">
            <h2 id="ws-settings-title" className="text-lg font-bold">Workspace settings</h2>
            <button data-testid="close-workspace-modal" onClick={onClose} aria-label="Close" className="p-1 pointer-coarse:p-2 hover:bg-hover rounded focus-visible:ring-2 focus-visible:ring-primary"><X className="w-5 h-5" aria-hidden="true" /></button>
          </div>
          <div className="p-4 space-y-4">
            <div>
              <label htmlFor="ws-name" className="block text-sm font-medium mb-1">Workspace name</label>
              <input id="ws-name" data-testid="workspace-name-input" type="text" readOnly value={activeWorkspace?.name ?? ''} className="w-full p-2 text-sm border border-border rounded bg-surface opacity-60" />
            </div>
            <p className="text-sm text-text-muted">Your work in this browser lives in one workspace.</p>
            <LockPanel feature="members" />
          </div>
        </DialogPanel>
      </ModalOverlay>
    );
  }

  return (
    <ModalOverlay>
      <DialogPanel role="dialog" aria-modal="true" aria-labelledby="ws-settings-title" className="max-w-[600px] min-h-[360px] max-h-[min(640px,100%)]">
        <div className="flex items-center justify-between p-4 border-b border-border bg-surface">
          <h2 id="ws-settings-title" className="text-lg font-bold">Workspace settings</h2>
          <button data-testid="close-workspace-modal" onClick={onClose} aria-label="Close" className="p-1 pointer-coarse:p-2 hover:bg-hover rounded focus-visible:ring-2 focus-visible:ring-primary"><X className="w-5 h-5" aria-hidden="true" /></button>
        </div>

        <Tabs ariaLabel="Workspace settings sections" value={activeTab} onChange={(id) => setActiveTab(id as typeof activeTab)} className="shrink-0"
          items={[
            { id: 'general', label: 'General', testId: 'workspace-general-tab' },
            { id: 'members', label: 'Members', testId: 'workspace-members-tab', hidden: activeWorkspace?.myRole === 'limited' && !user?.isSuperAdmin },
            { id: 'links', label: 'Invite links', testId: 'workspace-links-tab', hidden: !isOwner },
            { id: 'script-hosts', label: 'Script hosts', testId: 'workspace-script-hosts-tab' },
            { id: 'activity', label: 'Activity', testId: 'workspace-activity-tab', hidden: isLimited },
          ]} />

        <div className="flex-1 overflow-y-auto p-4 relative">
          {loading && (
            <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-3 text-text-muted bg-background/80 backdrop-blur-sm">
              <div className="animate-spin rounded-full h-8 w-8 border-t-2 border-b-2 border-primary"></div>
              <span>Loading details…</span>
            </div>
          )}
          {error && <div role="alert" className="bg-danger-subtle border border-danger/30 text-danger p-2 rounded mb-4 text-sm relative z-20">{error}</div>}

          {activeTab === 'general' && (
            <div className="space-y-4">
              <div>
                <label htmlFor="ws-name" className="block text-sm font-medium mb-1">Workspace name</label>
                <input 
                  id="ws-name"
                  autoComplete="off"
                  data-testid="workspace-name-input"
                  type="text" 
                  value={name} 
                  onChange={e => { edited.current.name = true; setName(e.target.value); }} 
                  className="w-full p-2 text-sm border border-border rounded bg-surface disabled:opacity-60 focus:border-primary focus-visible:ring-2 focus-visible:ring-primary/40 outline-none"
                  disabled={!isOwner}
                />
              </div>
              <div>
                <label htmlFor="ws-desc" className="block text-sm font-medium mb-1">Description</label>
                <textarea 
                  id="ws-desc"
                  value={description} 
                  onChange={e => { edited.current.description = true; setDescription(e.target.value); }}
                  className="w-full p-2 text-sm border border-border rounded bg-surface h-24 resize-none disabled:opacity-60 focus:border-primary focus-visible:ring-2 focus-visible:ring-primary/40 outline-none"
                  disabled={!isOwner}
                />
              </div>
              <div className="flex items-center gap-2">
                <input 
                  type="checkbox" className="accent-primary" 
                  id="isPublic" 
                  checked={isPublic} 
                  onChange={e => { edited.current.isPublic = true; setIsPublic(e.target.checked); }} 
                  disabled={!isOwner}
                />
                <label htmlFor="isPublic" className="text-sm font-medium">Public workspace (visible to all users)</label>
              </div>
              {isOwner && (
                <div className="flex flex-wrap gap-2 pt-2 border-t border-border text-sm">
                  <button 
                    data-testid="workspace-save-btn"
                    onClick={handleUpdate}
                    className="bg-primary-strong text-white px-4 py-2 rounded hover:bg-primary-strong-hover transition"
                  >
                    Save Changes
                  </button>
                  <button
                    data-testid="duplicate-workspace-btn"
                    onClick={() => setShowDuplicate(true)}
                    className="border border-border px-4 py-2 rounded hover:bg-hover transition"
                  >
                    Duplicate Workspace…
                  </button>
                  {!activeWorkspace?.isPersonal && <button
                    data-testid="delete-workspace-btn"
                    onClick={() => setConfirmConfig({
                      isOpen: true,
                      title: 'Delete Workspace',
                      message: 'Are you sure you want to delete this workspace? This action cannot be undone and will delete all collections, requests, and environments within it.',
                      onConfirm: () => {
                        setConfirmConfig(prev => ({ ...prev, isOpen: false }));
                        handleDeleteWorkspace();
                      }
                    })}
                    className="bg-danger text-white px-4 py-2 rounded hover:opacity-90 transition ml-auto"
                  >
                    Delete Workspace
                  </button>}
                </div>
              )}
            </div>
          )}

          {activeTab === 'members' && (
            <div>
              <p data-testid="members-access-note" className="text-xs text-text-muted bg-info-subtle border border-info/30 rounded-md p-2 mb-4">
                Viewers, editors and owners see <span className="font-medium text-text">every collection open to everyone in this workspace</span>. To share only one collection, use Share on the collection; a Limited member sees only the collections shared with them.
              </p>
              {isOwner && (
                <section aria-labelledby="invite-people-title" className="mb-5">
                  <h3 id="invite-people-title" className="text-sm font-semibold mb-2">Invite people</h3>
                  <form onSubmit={handleAddMember} noValidate className="flex flex-col sm:flex-row gap-2 sm:items-start text-sm">
                    <div className="flex-1 min-w-0">
                      <UserAutocomplete
                        value={inviteEmail}
                        onChange={v => { setInviteEmail(v); setEmailError(''); }}
                        onSelect={v => { setInviteEmail(v); setEmailError(''); }}
                        onBlur={() => { if (inviteEmail.trim()) checkEmail(); }}
                        inputRef={emailInput}
                        error={emailError ? 'workspace-invite-email-error' : undefined}
                      />
                    </div>
                    <div className="flex items-center gap-1.5 text-text-muted">
                      <span id="invite-role-label">as</span>
                      <Listbox
                        aria-labelledby="invite-role-label"
                        data-testid="workspace-invite-role"
                        aria-label="Role for new member"
                        value={inviteRole}
                        onChange={setInviteRole}
                        options={ROLE_OPTIONS}
                      />
                    </div>
                    <Button data-testid="workspace-invite-btn" type="submit" disabled={!inviteEmail.trim() || inviting} className="h-9">
                      <UserPlus className="w-4 h-4" aria-hidden="true" /> {inviting ? 'Inviting…' : 'Invite'}
                    </Button>
                  </form>
                  {emailError && <p id="workspace-invite-email-error" data-testid="workspace-invite-email-error" role="alert" className="text-xs text-danger mt-1">{emailError}</p>}
                  {inviteRole === 'owner' && <p className="text-xs text-text-muted mt-1">Owners can invite, remove and change anyone, including other owners.</p>}
                  {inviteRole === 'limited' && <p data-testid="invite-limited-hint" className="text-xs text-text-muted mt-1">Limited members see nothing until you share a collection with them (Share on the collection).</p>}
                  <p className="text-xs text-text-muted mt-1">Suggestions show only people you already share a workspace with. Type a full email to invite someone new. Invited people who are signed in get access right away; anyone else gets it the next time they sign in.</p>
                </section>
              )}

              <h3 className="text-sm font-semibold mb-2">Members ({members.length}){invites.length > 0 && ` · Pending (${invites.length})`}</h3>
              <ul className="border border-border rounded-md divide-y divide-border">
                {members.map(m => (
                  <li key={m.userId?._id || Math.random()} data-testid="member-row" className="flex items-center justify-between gap-2 p-2 hover:bg-surface">
                    <div className="min-w-0">
                      <div className="text-sm truncate" data-testid="member-name">{m.userId?.name || "Deleted User"}</div>
                      <div className="text-xs text-text-muted truncate" data-testid="member-email">{m.userId?.email || "N/A"}</div>
                      {memberSeesLine(m) && <div className="text-xs text-text-muted truncate" data-testid={`member-sees-${m.userId?._id}`} title={memberSeesLine(m)}>{memberSeesLine(m)}</div>}
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      {isOwner && (m.role !== 'owner' || ownerCount > 1) ? (
                        <Listbox
                          variant="inline"
                          data-testid="member-role-select"
                          aria-label={`Role for ${m.userId?.name || 'member'}`}
                          value={m.role}
                          onChange={async (role) => {
                            if (role === 'limited' && m.role !== 'limited') { setLimitedAsk(m); return; }
                            try {
                              await changeRole(m, role);
                            } catch (err: any) {
                              const message = err?.response?.data?.message || 'Failed to update role';
                              setError(message);
                              useToastStore.getState().addToast('error', message);
                            }
                          }}
                          options={ROLE_OPTIONS}
                        />
                      ) : m.role === 'owner' ? (
                        <Badge data-testid="member-role-text" tone="info" title="A workspace needs at least one owner">Owner</Badge>
                      ) : (
                        <span className="px-1.5 text-sm text-text-muted capitalize" data-testid="member-role-text">{m.role}</span>
                      )}
                      {isOwner && (m.role !== 'owner' || ownerCount > 1) && (
                        <button data-testid="member-remove-btn" aria-label={`Remove ${m.userId?.name || 'member'}`} title="Remove member" onClick={() => handleRemove(m)} className="text-text-muted hover:text-danger p-1.5 rounded-md focus-visible:ring-2 focus-visible:ring-primary">
                          <Trash2 className="w-4 h-4" aria-hidden="true" />
                        </button>
                      )}
                    </div>
                  </li>
                ))}
                {invites.map(i => (
                  <li key={i.email} data-testid="invite-row" className="flex items-center justify-between gap-2 p-2 hover:bg-surface">
                    <div className="min-w-0">
                      <div className="text-sm text-text truncate max-sm:whitespace-normal max-sm:break-all" data-testid="invite-email" title={i.email}>{i.email}</div>
                      <div className="text-xs text-text-muted" data-testid="invite-role-text">Invited as {cap(i.role)}</div>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <Badge tone="warning" title="Gets access the next time they open reqSpace.">Pending</Badge>
                      {isOwner && (
                        <button data-testid="invite-cancel-btn" aria-label={`Revoke invite for ${i.email}`} onClick={() => revokeInvite(i.email)} className="text-sm text-text-muted hover:text-danger px-2 py-1 rounded-md focus-visible:ring-2 focus-visible:ring-primary">Revoke</button>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
              {!isOwner && user && (
                <button
                  data-testid="leave-workspace-btn"
                  onClick={() => setConfirmConfig({
                    isOpen: true,
                    title: 'Leave Workspace',
                    message: 'Are you sure you want to leave this workspace?',
                    confirmLabel: 'Leave',
                    onConfirm: () => {
                      setConfirmConfig(prev => ({ ...prev, isOpen: false }));
                      executeRemoveMember(user.id);
                    }
                  })}
                  className="mt-4 bg-danger text-white text-sm px-4 py-2 rounded hover:opacity-90 transition"
                >
                  Leave Workspace
                </button>
              )}
            </div>
          )}

          {activeTab === 'links' && isOwner && activeWorkspace && (
            <InviteLinksTab workspaceId={activeWorkspace._id} confirm={c => setConfirmConfig({ ...c, isOpen: true, onConfirm: () => { setConfirmConfig(prev => ({ ...prev, isOpen: false })); c.onConfirm(); } })} />
          )}

          {activeTab === 'script-hosts' && activeWorkspace && (
            <ScriptHostsTab workspaceId={activeWorkspace._id} canManage={['editor', 'owner'].includes(activeWorkspace.myRole) || !!user?.isSuperAdmin} />
          )}

          {activeTab === 'activity' && (
            <div className="space-y-4">
              <h3 className="font-semibold text-base border-b border-border pb-2">Workspace activity</h3>
              {activityLogs.length === 0 ? (
                <p className="text-text-muted text-sm text-center py-8">No recent activity found.</p>
              ) : (
                <div className="space-y-3">
                  {activityLogs.map((log) => (
                    <div key={log._id} data-testid="activity-log-entry" className="p-3 bg-surface border border-border rounded text-sm">
                      <div className="flex justify-between items-start mb-1">
                        <span className="font-medium text-text">{log.userId?.name || 'Unknown User'}</span>
                        <span className="text-text-muted text-xs">{new Date(log.createdAt).toLocaleString()}</span>
                      </div>
                      {(() => {
                        const { verb, name, extra } = activityText(log);
                        return (
                          <div className="flex items-start justify-between gap-2 text-text-muted">
                            <span>{verb}{name && <> <strong className="text-text">“{name}”</strong></>}{extra}</span>
                            {/* Raw codes mix legacy snake_case and dotted names: not shown, kept for assistive tech / tests (UX-219). */}
                            <code className="sr-only">{log.action}</code>
                          </div>
                        );
                      })()}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </DialogPanel>
      {showDuplicate && activeWorkspace && (
        <DuplicateWorkspaceModal workspace={activeWorkspace} onClose={() => setShowDuplicate(false)} onDone={onClose} />
      )}
      {limitedAsk && (
        <ConfirmModal
          testId="limited-dialog"
          tone="primary"
          title={`Make ${limitedAsk.userId?.name || 'this member'} a limited member?`}
          confirmLabel="Make limited"
          message={(limitedAsk.ifLimited?.length
            ? `They stop seeing the collections open to everyone in ${activeWorkspace?.name}: ${limitedAsk.ifLimited.join(', ')}.`
            : `They stop seeing the collections open to everyone in ${activeWorkspace?.name}.`) + ' They keep the collections where they are in the list.'}
          onConfirm={async () => {
            const m = limitedAsk;
            setLimitedAsk(null);
            try { await changeRole(m, 'limited'); } catch (err: any) {
              const message = err?.response?.data?.message || 'Failed to update role';
              setError(message);
              useToastStore.getState().addToast('error', message);
            }
          }}
          onCancel={() => setLimitedAsk(null)}
        />
      )}
      {confirmConfig.isOpen && (
        <ConfirmModal
          title={confirmConfig.title}
          confirmLabel={confirmConfig.confirmLabel}
          message={confirmConfig.message}
          onConfirm={confirmConfig.onConfirm}
          onCancel={() => setConfirmConfig(prev => ({ ...prev, isOpen: false }))}
        />
      )}
    </ModalOverlay>
  );
}
