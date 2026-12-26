import { create } from 'zustand';
import api from '../api/axios';
import { useAuthStore } from './authStore';
import { useToastStore } from './toastStore';
import { onUserScopeChange } from './userScope';

export interface Invite {
  id: string;
  workspaceId: string;
  workspaceName: string;
  role: string;
  invitedAt: string;
  invitedByName: string;
  invitedByEmail: string;
}

/** Workspaces this tab is joining itself (invite link, accepted invite): the live "workspace:added" update adds no second notice. */
export const joinedHere = new Set<string>();
/** Workspaces this tab's user is leaving on their own: the live notice must not say they were removed. */
export const leftHere = new Set<string>();

// The one page before the app shows only right after the very first sign-in (the server says so), until "Decide later".
const FIRST = 'reqspace-invite-page';
export function markFirstSignIn(data: { firstSignIn?: boolean } | undefined) {
  try { if (data?.firstSignIn) sessionStorage.setItem(FIRST, '1'); } catch { /* the bar still shows the invite */ }
}
export const firstSignInPending = () => { try { return !!sessionStorage.getItem(FIRST); } catch { return false; } };
export function firstSignInDone() { try { sessionStorage.removeItem(FIRST); } catch { /* nothing kept */ } }

interface InviteState {
  invites: Invite[];
  /** The list was asked for at least once (or cannot be: guest, desktop offline). */
  loaded: boolean;
  /** The invite being accepted or declined: its buttons are off. */
  busy: string | null;
  /** Invites whose bar was closed with X: they stay under the workspace name until the next visit. */
  hidden: string[];
  dialogOpen: boolean;
  load: () => Promise<void>;
  accept: (inv: Invite) => Promise<boolean>;
  decline: (inv: Invite) => Promise<void>;
  hideBar: () => void;
  setDialog: (open: boolean) => void;
}

/** A guest has no server, and the desktop app's offline mode has one local user: neither can be invited. */
async function canBeInvited() {
  const desktop = await (window as any).electron?.desktopInfo?.();
  return desktop?.connection !== 'offline';
}

const toast = () => useToastStore.getState().addToast;
let seq = 0;

export const useInviteStore = create<InviteState>((set, get) => {
  const drop = (id: string) => set((s) => ({ invites: s.invites.filter((i) => i.id !== id), dialogOpen: s.dialogOpen && s.invites.some((i) => i.id !== id) }));
  const open = (workspaceId: string) => {
    const auth = useAuthStore.getState();
    auth.setActiveWorkspace(auth.workspaces.find((w) => w._id === workspaceId) || auth.activeWorkspace);
  };
  const refreshWorkspaces = async () => {
    const { data } = await api.get('/workspaces');
    useAuthStore.getState().setWorkspaces(data);
    return data as Array<{ _id: string }>;
  };
  /** The server no longer has the invite: cancelled, or already answered in another tab. */
  const gone = async (inv: Invite) => {
    drop(inv.id);
    const list = await refreshWorkspaces().catch(() => []);
    if (list.some((w) => w._id === inv.workspaceId)) toast()('success', `You joined “${inv.workspaceName}”`);
    else toast()('info', `Ask ${inv.invitedByName} if you still need access to “${inv.workspaceName}”.`, undefined, 'This invite was cancelled');
    await get().load();
  };

  return {
    invites: [],
    loaded: false,
    busy: null,
    hidden: [],
    dialogOpen: false,

    load: async () => {
      const user = useAuthStore.getState().user;
      // Refused (403) until a forced password change is done: the gate asks again after it.
      if (!user || user.mustChangePassword) return;
      const mine = ++seq;
      try {
        if (!user.isGuest && await canBeInvited()) {
          const { data } = await api.get('/invites');
          if (mine !== seq) return;
          if (Array.isArray(data)) set((s) => ({ invites: data, dialogOpen: s.dialogOpen && data.length > 0 }));
        }
      } catch { /* the next live update or reload asks again */ }
      set({ loaded: true });
    },

    accept: async (inv) => {
      if (get().busy) return false;
      set({ busy: inv.id });
      joinedHere.add(inv.workspaceId);
      try {
        await api.post(`/invites/${inv.id}/accept`);
      } catch (e: any) {
        joinedHere.delete(inv.workspaceId);
        if (e?.response?.data?.code === 'INVITE_GONE') await gone(inv);
        else toast()('error', 'Check your connection and try again.', undefined, 'Could not accept the invite');
        set({ busy: null });
        return false;
      }
      seq++; // an older list answer would bring the accepted invite back
      drop(inv.id);
      await refreshWorkspaces().catch(() => {}); // the live update and the next focus read it again
      set({ busy: null });
      const action = { label: 'Open workspace', testId: 'toast-open-workspace', run: () => { set({ dialogOpen: false }); open(inv.workspaceId); } };
      if (inv.role === 'limited') toast()('success', 'You see only the collections shared with you.', action, `You joined “${inv.workspaceName}”`);
      else toast()('success', `You joined “${inv.workspaceName}”`, action);
      return true;
    },

    decline: async (inv) => {
      if (get().busy) return;
      set({ busy: inv.id });
      try {
        await api.post(`/invites/${inv.id}/decline`);
        seq++;
        drop(inv.id);
        toast()('info', `If you change your mind, ask ${inv.invitedByName} to invite you again.`, undefined, `Invite to “${inv.workspaceName}” declined`);
      } catch (e: any) {
        if (e?.response?.data?.code === 'INVITE_GONE') { drop(inv.id); await get().load(); }
        else toast()('error', 'Check your connection and try again.', undefined, 'Could not decline the invite');
      }
      set({ busy: null });
    },

    hideBar: () => set((s) => ({ hidden: s.invites.map((i) => i.id) })),
    setDialog: (dialogOpen) => set({ dialogOpen }),
  };
});

onUserScopeChange(() => {
  seq++;
  joinedHere.clear();
  leftHere.clear();
  useInviteStore.setState({ invites: [], loaded: false, busy: null, hidden: [], dialogOpen: false });
});
