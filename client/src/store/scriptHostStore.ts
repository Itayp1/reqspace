import { create } from 'zustand';
import api from '../api/axios';
import { useAuthStore } from './authStore';
import { useConsoleStore } from './consoleStore';
import { hostAllowed, hostOfUrl, isPrivateHost } from '../utils/scriptHosts';

export interface ScriptHostRow { id: string; host: string; source: 'manual' | 'approved' | 'migrated'; addedBy: { id: string; name: string } | null; addedAt: string }
export interface HostQuestion { host: string; url: string; private: boolean; resolve: (ok: boolean) => void }

interface State {
  workspaceId: string | null;
  hosts: ScriptHostRow[];
  /** Hosts allowed for this session only (Allow once keeps asking: only the pending requests share the answer). */
  questions: HostQuestion[];
  /** Off while the Collection Runner runs: it blocks instead of asking. */
  prompts: boolean;
  load: (workspaceId: string) => Promise<void>;
  add: (host: string, source?: 'manual' | 'approved') => Promise<ScriptHostRow>;
  remove: (id: string) => Promise<void>;
  answer: (host: string, ok: boolean, always: boolean) => Promise<void>;
}

export const useScriptHostStore = create<State>((set, get) => ({
  workspaceId: null,
  hosts: [],
  questions: [],
  prompts: true,
  load: async (workspaceId) => {
    const { data } = await api.get(`/workspaces/${workspaceId}/script-hosts`);
    if (useAuthStore.getState().activeWorkspace?._id === workspaceId) set({ workspaceId, hosts: data });
  },
  add: async (host, source = 'manual') => {
    const ws = useAuthStore.getState().activeWorkspace!._id;
    const { data } = await api.post(`/workspaces/${ws}/script-hosts`, { host, source });
    set((s) => (s.hosts.some((h) => h.id === data.id) ? s : { hosts: [data, ...s.hosts] }));
    return data;
  },
  remove: async (id) => {
    const ws = useAuthStore.getState().activeWorkspace!._id;
    await api.delete(`/workspaces/${ws}/script-hosts/${id}`);
    set((s) => ({ hosts: s.hosts.filter((h) => h.id !== id) }));
  },
  // Resolves every waiting request for the host with the same answer.
  answer: async (host, ok, always) => {
    const mine = get().questions.filter((q) => hostOfUrl(q.url) === host);
    set((s) => ({ questions: s.questions.filter((q) => !mine.includes(q)) }));
    if (ok && always) {
      try { await get().add(host, 'approved'); } catch (e: any) { if (e?.response?.status !== 409) { mine.forEach((q) => q.resolve(false)); return; } }
    }
    mine.forEach((q) => q.resolve(ok));
  },
}));

/** Waits for the user's answer this long, then blocks. */
export const SCRIPT_HOST_ASK_MS = 60_000;

/** Hosts a script call was blocked for since the last take: the runner shows them on the row it just ran. */
let blockedHosts: string[] = [];
export function takeBlockedHosts(): string[] {
  const out = [...new Set(blockedHosts)];
  blockedHosts = [];
  return out;
}

/** May a script call this URL? On the workspace list: yes. Otherwise asks the user (blocks at once when prompts are off). */
export function askScriptHost(url: string): Promise<boolean> {
  const host = hostOfUrl(url);
  if (!host) return Promise.resolve(true); // not http(s): the transport refuses it
  const { hosts, prompts } = useScriptHostStore.getState();
  if (hostAllowed(hosts.map((h) => h.host), host)) return Promise.resolve(true);
  if (!prompts) {
    blockedHosts.push(host);
    useConsoleStore.getState().addLog({ type: 'error', message: `Blocked: ${host} is not in this workspace's Script allowed hosts. The runner does not ask: add it in Workspace settings > Script hosts, or Send the request once and choose Always allow.` });
    return Promise.resolve(false);
  }
  return new Promise<boolean>((resolve) => {
    const q: HostQuestion = { host, url, private: isPrivateHost(host), resolve };
    let settled = false;
    q.resolve = (ok) => { if (!settled) { settled = true; clearTimeout(t); resolve(ok); } };
    const t = setTimeout(() => {
      useScriptHostStore.setState((s) => ({ questions: s.questions.filter((x) => x !== q) }));
      q.resolve(false);
    }, SCRIPT_HOST_ASK_MS);
    useScriptHostStore.setState((s) => ({ questions: [...s.questions, q] }));
  });
}
