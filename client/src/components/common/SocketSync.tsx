import { roleLabel } from '../../utils/collectionAccess';
import { useScriptHostStore } from '../../store/scriptHostStore';
import { useEffect, useRef } from 'react';
import { io, Socket } from 'socket.io-client';
import { useAuthStore } from '../../store/authStore';
import { useConnectionStore } from '../../store/connectionStore';
import { useCollectionStore, isWorkspaceLoading, loseCollectionAccess } from '../../store/collectionStore';
import { useRequestStore, freshFields } from '../../store/requestStore';
import { useEnvironmentStore } from '../../store/environmentStore';
import { closeTabsOfGoneEnvironments } from '../../utils/collectionEnvironments';
import { useToastStore } from '../../store/toastStore';
import { useInviteStore, joinedHere, leftHere } from '../../store/inviteStore';
import { useSnapshotStore } from '../../store/snapshotStore';
import api from '../../api/axios';
import { isOwnVersion } from '../../utils/clientSession';
import { useConflictBanner, savedByLabel, savesInFlight, ownEnvPatches } from '../../store/conflictStore';
import { useCollectionSchemas } from '../collection/SoapOperationPicker';
import { useRefreshBanner } from '../collection/WsdlRefreshDialog';

/** Whether the server version `r` is newer than the one the tab is based on: by version, else (older tabs) by time. */
function isNewer(r: { version?: number; updatedAt?: any }, tab: { version?: number; updatedAt?: any }): boolean {
  if (typeof r.version === 'number' && typeof tab.version === 'number') return r.version > tab.version;
  return !!r.updatedAt && !!tab.updatedAt && new Date(r.updatedAt).getTime() > new Date(tab.updatedAt).getTime();
}

/** What a new role means for the person who got it. */
const roleNotice = (ws: string, role: string) => `Your role in ${ws} is now ${roleLabel(role)}: ${role === 'viewer' ? 'you can send requests but not save changes.'
  : role === 'limited' ? 'you only see the collections shared with you.' : role === 'owner' ? 'you can save changes, manage members and delete the workspace.' : 'you can save changes.'}`;

// UX-1230-24: "You were removed ... You are now in X" stays until closed, so it is closed once it is no longer true:
// the person left X, or has access to the workspace again. Its group is `left:<gone>:<now>`.
const closeStaleLeftNotices = (s: { activeWorkspace?: { _id: string } | null; workspaces: { _id: string }[] }) => {
  const toasts = useToastStore.getState();
  for (const t of toasts.toasts) {
    const [kind, gone, now] = t.group?.split(':') ?? [];
    if (kind === 'left' && ((s.activeWorkspace?._id ?? '') !== now || s.workspaces.some((w) => w._id === gone))) toasts.removeToast(t.id);
  }
};

export function SocketSync() {
  // Effects key on the id: a rename or role change builds a new workspace object and must not reconnect.
  const workspaceId = useAuthStore(state => state.activeWorkspace?._id);
  // A guest has no server to sync with.
  const isAuthenticated = useAuthStore(state => state.isAuthenticated && !state.user?.isGuest);
  const socketRef = useRef<Socket | null>(null);
  useEffect(() => useAuthStore.subscribe(closeStaleLeftNotices), []);

  useEffect(() => {
    // activeWorkspace is persisted across sessions, so on its own it says
    // nothing about being signed in — without this a logged-out visitor opens a
    // socket and refetches the workspace on every reconnect and focus.
    if (!workspaceId || !isAuthenticated) return;

    const socketUrl = window.location.origin;
    // withCredentials is required so the auth cookie reaches the server ג€” it
    // authenticates the socket and authorizes which workspace rooms it may join.
    // autoConnect off + connect on the next tick (UX-015): StrictMode's mount/unmount/mount in dev
    // cancels the first timer, so no socket is closed mid-handshake ("closed before the connection is established").
    const socket = io(socketUrl, { path: '/ws', withCredentials: true, transports: ['websocket'], autoConnect: false });
    const connectTimer = setTimeout(() => socket.connect(), 0);
    socketRef.current = socket;
    // R6-ACTIVITY-LIVE: a change in the workspace may add an audit entry; an open Activity list reads the log again.
    socket.onAny((event: string) => {
      if (/^(collection|folder|request|environment|workspace|snapshot|schema)/.test(event)) window.dispatchEvent(new Event('workspace-activity-changed'));
    });


    let connectedBefore = false;
    const down = (socketDown: boolean) => useConnectionStore.setState({ socketDown });
    socket.on('disconnect', () => down(true));
    socket.on('connect_error', () => down(true));
    socket.on('connect', () => {
      down(false);
      socket.emit('join:workspace', workspaceId);
      // On reconnect after sleep, fetch full tree to be safe. On the first connect the explorer's own load is
      // usually still on the wire; asking again would only download the same tree twice.
      if (connectedBefore || !isWorkspaceLoading(workspaceId)) useCollectionStore.getState().loadWorkspace(workspaceId);
      void useScriptHostStore.getState().load(workspaceId).catch(() => {});
      if (!connectedBefore) { connectedBefore = true; return; }
      void useInviteStore.getState().load();
      void useSnapshotStore.getState().load(workspaceId);
      // Reconnect: events were missed, so also refresh environments and open tabs.
      // A tab with unsaved edits is never touched.
      useEnvironmentStore.getState().fetchEnvironments(workspaceId);
      for (const tab of useRequestStore.getState().tabs) {
        if (!tab._id || tab.isDirty) continue;
        api.get(`/requests/${tab._id}`).then((res) => {
          const rs = useRequestStore.getState();
          const cur = rs.tabs.find((t) => t.tabId === tab.tabId);
          const r = res.data;
          if (!cur || cur.isDirty || !r?.updatedAt) return;
          if ((cur.version !== undefined || cur.updatedAt) && !isNewer(r, cur)) return;
          const fresh = freshFields(r);
          rs.takeServerVersion(cur.tabId!, fresh);
        }).catch(() => {});
      }
    });


    socket.on('version', ({ buildId }: { buildId?: string }) => {
      // Dev server: its id never matches a stale client/dist/version.json the API may serve.
      if (import.meta.env.DEV || !buildId || buildId === __BUILD_ID__) return;
      // Loop guard: if we just reloaded and are still stale (cached bundle), don't reload again.
      const last = Number(sessionStorage.getItem('buildReloadAt') || 0);
      if (Date.now() - last < 60_000) return;
      sessionStorage.setItem('buildReloadAt', String(Date.now()));
      window.location.reload();
    });
    socket.on('collection:created', (data) => useCollectionStore.getState().applyCollectionUpserted(data));
    socket.on('collection:updated', (data) => useCollectionStore.getState().applyCollectionUpserted(data));
    // Collection access (docs/plans/collection-access-spec.md): a workspace owner changed what this user can do on one collection.
    socket.on('collection:access_changed', (p: { workspaceId: string; collectionId: string; name: string; role: string | null; before: string | null; by?: string }) => {
      if (p.workspaceId !== useAuthStore.getState().activeWorkspace?._id) return;
      const addToast = useToastStore.getState().addToast;
      if (!p.role) {
        // Clean tabs close; a tab with unsaved changes stays, marked, without Save, until the user closes it. The same
        // path whatever took the access away (row removed, restricted, made limited: see dropTabsWithoutAccess).
        void loseCollectionAccess(p.collectionId, p.name);
      } else {
        const unmark = <T extends { collectionId?: string; lostAccess?: string } | null>(t: T): T => (t && t.collectionId === p.collectionId && t.lostAccess ? { ...t, lostAccess: undefined } : t);
        useRequestStore.setState((st) => ({ tabs: st.tabs.map(unmark), activeRequest: unmark(st.activeRequest) }));
        if (!p.before) addToast('success', `${p.by || 'A workspace owner'} gave you ${p.role === 'viewer' ? 'view' : 'edit'} access.`, undefined, `“${p.name}” was shared with you`);
        else if (p.role === 'viewer') addToast('info', 'A workspace owner changed your access.', undefined, `You can now only view “${p.name}”`);
        else addToast('success', `You can now edit “${p.name}”`);
      }
      // The tree brings the collection (or not) with this user's access on it.
      void useCollectionStore.getState().loadWorkspace(p.workspaceId);
    });
    // EXPLORE-R3-TRASH-LIVE: an open Recycle bin reloads on a delete or a restore (a restore arrives as fork-synced).
    const trashChanged = () => window.dispatchEvent(new Event('trash-changed'));
    socket.on('collection:deleted', (id) => { useCollectionStore.getState().applyCollectionDeleted(id); trashChanged(); });
    socket.on('collection:fork-synced', (data: any) => {
      trashChanged();
      useCollectionStore.getState().loadWorkspace(workspaceId);
      // loadWorkspace only refreshes the top-level collection list — an
      // already-open fork's cached folder/request children wouldn't otherwise
      // pick up a background sync until the user collapses and reopens it.
      if (data?.collectionId) useCollectionStore.getState().refreshCollectionChildren(data.collectionId);
    });
    // A fork of ours lost its source (deleted, or our access to it is gone): the server kept the collection
    // and made it a regular one. Tell the user once; a detach they did by hand already has its own toast.
    socket.on('collection:fork-detached', (p: { collectionId: string; name?: string; reason?: string }) => {
      useCollectionStore.getState().applyForkDetached(p.collectionId);
      if (p.reason !== 'manual') {
        useToastStore.getState().addToast('info', `The source of fork “${p.name ?? ''}” is no longer available; it is now a regular collection`);
      }
    });
    socket.on('folder:created', (data) => useCollectionStore.getState().applyFolderUpserted(data));
    socket.on('folder:updated', (data) => useCollectionStore.getState().applyFolderUpserted(data));
    socket.on('folder:deleted', (id) => { useCollectionStore.getState().applyFolderDeleted(id); trashChanged(); });
    socket.on('request:created', (data) => useCollectionStore.getState().applyRequestUpserted(data));
    socket.on('request:deleted', (id) => { useCollectionStore.getState().applyRequestDeleted(id); useSnapshotStore.getState().removeForRequest(id); trashChanged(); });
    socket.on('snapshot:created', (s) => useSnapshotStore.getState().upsert(s));
    // A WSDL was refreshed (or its source URL set): new operation keys ("Not in WSDL"), and a toast for the other members.
    socket.on('schema:updated', (p: any) => {
      if (p?.collectionId) void useCollectionSchemas.getState().load(p.collectionId);
      const r = p?.refresh;
      if (!r || r.same || r.byUserId === useAuthStore.getState().user?.id) return;
      useToastStore.getState().addToast('info', `${r.by || 'Someone'} refreshed the ${p.name} WSDL · ${r.updated ?? 0} request${r.updated === 1 ? '' : 's'} updated`);
    });
    socket.on('snapshot:updated', (s) => useSnapshotStore.getState().upsert(s));
    socket.on('snapshot:deleted', (p: { id: string }) => useSnapshotStore.getState().remove(p.id));
    // Comments are saved on their own (not an edit), so only the comment list of an open tab is replaced.
    socket.on('request:comments', (p: { requestId: string; comments: any[] }) => {
      const rs = useRequestStore.getState();
      if (!rs.tabs.some(t => t.tabId === p.requestId)) return;
      rs.updateTab(p.requestId, { comments: p.comments });
      if (rs.activeRequest?._id === p.requestId) rs.updateActiveRequest({ comments: p.comments });
    });
    // The active workspace stopped existing / stopped being ours: refresh the
    // list, move to another workspace and tell the user why.
    const leaveWorkspace = async (workspaceId: string, message: (name: string, now: string) => string, sticky = false) => {
      const auth = useAuthStore.getState();
      if (workspaceId !== auth.activeWorkspace?._id) {
        auth.setWorkspaces(auth.workspaces.filter((w) => w._id !== workspaceId));
        return;
      }
      const name = auth.activeWorkspace?.name ?? '';
      let list = auth.workspaces.filter((w) => w._id !== workspaceId);
      try { list = (await api.get('/workspaces')).data.filter((w: any) => w._id !== workspaceId); } catch { /* keep local list */ }
      auth.setWorkspaces(list);
      const next = list.find((w) => w.isPersonal) || list[0] || null;
      auth.setActiveWorkspace(next);
      useToastStore.getState().addToast('info', message(name, next?.name ?? 'no workspace'), undefined, undefined, sticky ? `left:${workspaceId}:${next?._id ?? ''}` : undefined, sticky);
    };
    socket.on('workspace:deleted', (p: { workspaceId: string; name?: string }) =>
      leaveWorkspace(p.workspaceId, () => `Workspace “${p.name ?? ''}” was deleted by its owner`));
    socket.on('workspace:access_revoked', (p: { workspaceId: string }) => {
      const own = leftHere.delete(p.workspaceId);
      return leaveWorkspace(p.workspaceId, (name, now) => `${own ? 'You left' : 'You were removed from'} “${name}”. You are now in ${now}.`, !own);
    });
    // Added to (or duplicated into) a workspace: refresh the list so it shows up without a reload.
    socket.on('workspace:added', async () => {
      try {
        const before = new Set(useAuthStore.getState().workspaces.map((w: any) => w._id));
        const list = (await api.get('/workspaces')).data;
        useAuthStore.getState().setWorkspaces(list);
        // EXPLORE-R2-INVITE-LIVE: say which workspace just appeared (an invite or a link joined elsewhere).
        if (before.size) for (const w of Array.isArray(list) ? list : []) {
          // EXPLORE-R3-JOIN-TOAST: a workspace this tab joined itself already has its own notice.
          if (!before.has(w._id) && !joinedHere.delete(w._id)) useToastStore.getState().addToast('info', `You now have access to ${w.name}`);
        }
      } catch { /* next focus/reconnect retries */ }
    });
    socket.on('workspace:role_changed', async (p: { workspaceId: string; role: string }) => {
      const auth = useAuthStore.getState();
      const patch = (w: any) => (w._id === p.workspaceId ? { ...w, myRole: p.role } : w);
      const was = auth.workspaces.find((w: any) => w._id === p.workspaceId);
      auth.setWorkspaces(auth.workspaces.map(patch));
      // R5-PROMOTE-TOAST: any role change is announced, also one in a workspace that is not the open one.
      if (auth.activeWorkspace?._id !== p.workspaceId && was && was.myRole !== p.role) {
        useToastStore.getState().addToast('info', roleNotice(was.name, p.role), undefined, undefined, `role:${p.workspaceId}`, true);
      }
      if (auth.activeWorkspace?._id === p.workspaceId) {
        auth.setActiveWorkspace(patch(auth.activeWorkspace));
        useToastStore.getState().addToast('info', roleNotice(auth.activeWorkspace.name, p.role), undefined, undefined, `role:${p.workspaceId}`, true);
        // To or from Limited changes which collections (and which environments) this user sees.
        void useCollectionStore.getState().loadWorkspace(p.workspaceId);
        const before = useEnvironmentStore.getState().environments;
        await useEnvironmentStore.getState().fetchEnvironments(p.workspaceId);
        // Environment tabs of what this role no longer sees close, like on a detach.
        closeTabsOfGoneEnvironments(before);
      }
    });
    socket.on('workspace:updated', (p: { _id: string; name: string; description?: string; isPublic?: boolean }) => {
      const auth = useAuthStore.getState();
      const patch = (w: any) => (w._id === p._id ? { ...w, name: p.name, description: p.description, isPublic: p.isPublic } : w);
      auth.setWorkspaces(auth.workspaces.map(patch));
      if (auth.activeWorkspace?._id === p._id) auth.setActiveWorkspace(patch(auth.activeWorkspace));
    });
    // L13: an invite to this user appeared, changed or went (also from another tab).
    socket.on('invites:changed', () => void useInviteStore.getState().load());
    // An invite was redeemed: an open members list swaps the pending row for the member.
    socket.on('workspace:script-hosts', (p: { workspaceId: string }) => { if (p?.workspaceId === workspaceId) void useScriptHostStore.getState().load(workspaceId).catch(() => {}); });
    socket.on('workspace:members_changed', (p: { workspaceId: string }) =>
      window.dispatchEvent(new CustomEvent('workspace-members-changed', { detail: p.workspaceId })));
    socket.on('workspace:reordered', (payload) => useCollectionStore.getState().applyWorkspaceReordered(payload));

    // The server blanks secret values in environment events, so applying one would wipe the
    // values this user holds. An event that carries secrets reloads from the API instead,
    // which answers with the values this user may see.
    const applyEnvironmentEvent = (env: any) => {
      if (!env.variables?.some((v: any) => v?.isSecret || v?.type === 'secret')) {
        useEnvironmentStore.getState().applyEnvironmentUpserted(env);
        return;
      }
      const workspaceId = useAuthStore.getState().activeWorkspace?._id;
      if (!workspaceId) return;
      if (env.isGlobal) {
        api.get(`/workspaces/${workspaceId}/global-environment`)
          .then((res) => useEnvironmentStore.getState().setGlobalEnvironment({ ...res.data, isGlobal: true }))
          .catch(() => {});
      } else {
        api.get(`/workspaces/${workspaceId}/environments`)
          .then((res) => useEnvironmentStore.getState().setEnvironments(res.data))
          .catch(() => {});
      }
    };

    // A limited member gained or lost environments through a collection shared with them (collection-environment-spec):
    // the list is read again; what left closes its tab and, if it was selected, the picker goes to No environment.
    socket.on('environments:changed', async (p: { workspaceId: string; gained?: string[]; lost?: string[]; reason?: string; collectionName?: string }) => {
      if (p?.workspaceId !== useAuthStore.getState().activeWorkspace?._id) return;
      const envs = useEnvironmentStore.getState();
      const before = envs.environments;
      const wasActive = envs.activeEnvironmentId;
      await envs.fetchEnvironments(p.workspaceId);
      const now = useEnvironmentStore.getState().environments;
      const lost = before.filter((e) => p.lost?.includes(e._id) && !now.some((n) => n._id === e._id));
      for (const e of lost) useRequestStore.getState().closeEnvironmentTab(e._id);
      const addToast = useToastStore.getState().addToast;
      if (p.reason === 'attached') {
        for (const e of now.filter((x) => p.gained?.includes(x._id))) addToast('info', `It was attached to ${p.collectionName ?? 'a collection shared with you'}.`, undefined, `${e.name} is now available`);
      } else if (p.reason === 'detached' || p.reason === 'deleted') {
        for (const e of lost) {
          const why = p.reason === 'deleted' ? 'It was deleted.' : `It was detached from ${p.collectionName ?? 'its collection'}.`;
          addToast('info', `${why}${wasActive === e._id ? ' Pick another environment.' : ''}`, undefined, `${e.name} is no longer available to you`);
        }
      }
    });
    socket.on('environment:created', applyEnvironmentEvent);
    socket.on('environment:deleted', (id) => useEnvironmentStore.getState().applyEnvironmentDeleted(id));

    socket.on('environment:updated', (updatedEnv: any) => {
      // Only the color / "ask before sending" changed: the variables and whatever is being edited stay as they are.
      if (updatedEnv.settingsOnly) {
        const { _id, color, askBeforeSend } = updatedEnv;
        const envs = useEnvironmentStore.getState();
        if (envs.environments.some((e) => e._id === _id)) envs.applyEnvironmentUpserted({ _id, color, askBeforeSend } as any);
        return;
      }
      applyEnvironmentEvent(updatedEnv);
      // Environment tabs are keyed by environmentId ('global' for Globals), not by the env's _id. A clean tab simply
      // shows the new version (the editor rebases on it); unsaved edits stay, and another user's or session's save
      // marks the tab (CONFLICT-SESSION: this same session's own save never does).
      const requestStore = useRequestStore.getState();
      const envKey = updatedEnv.isGlobal ? 'global' : updatedEnv._id;
      const tab = requestStore.tabs.find(t => t.tabType === 'environment' && t.environmentId === envKey);
      const me = useAuthStore.getState().user?.id;
      // A file-variable patch this tab sent (no session on it) changes one file row; the unsaved text edits are not behind.
      const ownPatch = updatedEnv.updatedBy === me && !updatedEnv.updatedBySession && (ownEnvPatches.has(envKey) || ownEnvPatches.has(`${envKey}:${updatedEnv.version}`));
      if (tab?.isDirty && !isOwnVersion(updatedEnv, me) && !ownPatch) {
        requestStore.updateTab(tab.tabId!, { isConflicted: true });
        useConflictBanner.getState().put(tab.tabId!, { by: savedByLabel(updatedEnv, me), server: updatedEnv });
        if (requestStore.activeRequest?.tabId === tab.tabId) requestStore.updateActiveRequest({ isConflicted: true });
      }
    });

    const toldBatches = new Set<string>(); // one toast per find-and-replace, not one per request
    // For request update, we handle live conflict checking
    socket.on('request:updated', (updatedRequest: any) => {
      // First update the collection store to reflect the new name/method in the sidebar
      useCollectionStore.getState().applyRequestUpserted(updatedRequest);

      const bulk = updatedRequest._bulkReplace;
      if (bulk && bulk.byUserId !== useAuthStore.getState().user?.id && !toldBatches.has(bulk.batchId)) {
        toldBatches.add(bulk.batchId);
        useToastStore.getState().addToast('info', `${bulk.by || 'Someone'} replaced ${bulk.matches} match${bulk.matches === 1 ? '' : 'es'} in ${bulk.collectionName}`);
      }

      // Check if it affects open tabs
      const requestStore = useRequestStore.getState();
      
      // By request id: a tab saved from "New Request" keeps the random tabId it was opened with.
      const tab = requestStore.tabs.find(t => t._id === updatedRequest._id);
      if (tab) {
         const tabId = tab.tabId!;
         // CONFLICT-SESSION: a version this same client session wrote (another window or tab of it) is never a conflict.
         const me = useAuthStore.getState().user?.id;
         const own = isOwnVersion(updatedRequest, me);
         // SAVE-ECHO: the echo of an earlier save can arrive while a later one is on the way.
         if (isNewer(updatedRequest, tab) && !(own && savesInFlight.has(tabId))) {
           if (!tab.isDirty) {
              // No local edits: take the remote version silently (no conflict, no dialog).
              requestStore.takeServerVersion(tabId, freshFields(updatedRequest));
              useConflictBanner.getState().drop(tabId);
           } else if (updatedRequest._bulkReplace) {
              // Find and replace changed it under unsaved edits (also when this user ran it): the banner asks.
              useRefreshBanner.getState().put(tabId, { by: updatedRequest._bulkReplace.by || 'Someone', request: updatedRequest });
           } else if (updatedRequest._wsdlRefresh) {
              // A WSDL refresh changed it under unsaved edits: a banner offers the new version; the body stays as it is.
              const by = own ? 'You'
                : updatedRequest._wsdlRefresh.byUserId && updatedRequest._wsdlRefresh.byUserId === me ? 'You (in another browser or the desktop app)'
                : updatedRequest._wsdlRefresh.by || 'Someone';
              useRefreshBanner.getState().put(tabId, { by, request: updatedRequest });
           } else if (!own) {
              // Local edits exist and another user or session saved a newer version: a real conflict.
              requestStore.updateTab(tabId, { isConflicted: true });
              useConflictBanner.getState().put(tabId, { by: savedByLabel(updatedRequest, me), server: updatedRequest });
              if (requestStore.activeRequest?.tabId === tabId) {
                 requestStore.updateActiveRequest({ isConflicted: true });
              }
           }
           // Own newer version under local edits: nothing to do; the next save goes through (last write wins).
         }
      }
    });

    return () => {
      clearTimeout(connectTimer);
      socket.disconnect();
      useConnectionStore.setState({ socketDown: false }); // leaving a workspace is not a lost connection
    };
  }, [workspaceId, isAuthenticated]);

  // Back after a long time away: reload the tree. A short switch (DevTools, another app) needs nothing,
  // the socket keeps the tree live and a reconnect reloads it.
  useEffect(() => {
    let blurredAt = 0;
    const onBlur = () => { blurredAt = Date.now(); };
    const onFocus = () => {
      const away = blurredAt ? Date.now() - blurredAt : 0;
      blurredAt = 0;
      if (away > 10 * 60_000 && workspaceId && isAuthenticated) {
        useCollectionStore.getState().loadWorkspace(workspaceId);
      }
    };
    window.addEventListener('blur', onBlur);
    window.addEventListener('focus', onFocus);
    return () => { window.removeEventListener('blur', onBlur); window.removeEventListener('focus', onFocus); };
  }, [workspaceId, isAuthenticated]);

  return null;
}
