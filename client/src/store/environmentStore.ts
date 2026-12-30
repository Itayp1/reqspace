import { create } from 'zustand';
import { scopedKey } from './userScope';
import type { AskMode, EnvColor } from '../../../server/src/utils/envSettings';

export interface EnvironmentVariable {
  key: string;
  initialValue?: string;
  currentValue?: string;
  value?: string;
  isSecret?: boolean;
  enabled: boolean;
  type?: 'default' | 'secret' | 'file';
  /** Personal only: a script wrote this value (saved, so the Script hosts check still knows it after a reload). */
  setByScript?: boolean;
  /** A file variable: what is stored, never the bytes. No sha256 = not set. */
  file?: { sha256?: string; name: string; size?: number; contentType: string; mode: 'base64' | 'asis' };
}

export interface Environment {
  _id: string;
  name: string;
  isGlobal: boolean;
  variables: EnvironmentVariable[];
  /** CONFLICT-SESSION: server version and its writer (user + client session). */
  version?: number;
  updatedBy?: string | null;
  updatedBySession?: string | null;
  /** environment-color-spec: null = No color / Never. */
  color?: EnvColor | null;
  askBeforeSend?: AskMode | null;
}

/** How long "Don't ask again" lasts. */
export const ASK_PAUSE_MINUTES = 10;

interface EnvironmentStore {
  /** "Don't ask again for 10 minutes": this window and one environment, in memory only. */
  askPause: { envId: string; until: number; mode: AskMode | null | undefined } | null;
  pauseAsking: (envId: string) => void;
  resumeAsking: () => void;
  environments: Environment[];
  activeEnvironmentId: string | null;
  /** The workspace whose remembered selection has been restored (the collection default waits for it). */
  restoredWorkspaceId: string | null;
  globalEnvironment: Environment | null;
  userProfileVariables: EnvironmentVariable[];
  setEnvironments: (envs: Environment[]) => void;
  setActiveEnvironmentId: (id: string | null) => void;
  setGlobalEnvironment: (env: Environment | null) => void;
  setUserProfileVariables: (vars: EnvironmentVariable[]) => void;
  fetchUserProfileVariables: () => Promise<void>;
  /** Re-selects the environment remembered for this workspace (per user), if it still exists. */
  restoreActiveEnvironment: (workspaceId: string, envs: Environment[]) => void;
  fetchEnvironments: (workspaceId: string) => Promise<void>;
  
  // Socket reducers
  applyEnvironmentUpserted: (env: Environment) => void;
  applyEnvironmentDeleted: (id: string) => void;
}

// The selected environment is remembered per user and per workspace.
let selectionWorkspaceId: string | null = null;
function selectionKey(workspaceId: string | null): string | null {
  const base = scopedKey('reqspace-active-env');
  return base && workspaceId ? `${base}:${workspaceId}` : null;
}

/** Makes `envId` the selected environment the next time `workspaceId` loads (a copy of a shared link with servers). */
export function rememberActiveEnvironment(workspaceId: string, envId: string) {
  const key = selectionKey(workspaceId);
  try { if (key) localStorage.setItem(key, envId); } catch { /* storage unavailable */ }
  if (selectionWorkspaceId === workspaceId) useEnvironmentStore.getState().setActiveEnvironmentId(envId);
}

/** The selected environment is gone: it no longer counts as a choice, so a collection's default may be picked. */
function forgetChosen() {
  try { Object.keys(sessionStorage).filter((k) => k.startsWith('reqspace-env-chosen:')).forEach((k) => sessionStorage.removeItem(k)); } catch { /* not remembered anyway */ }
}

export const useEnvironmentStore = create<EnvironmentStore>((set, get) => ({
  environments: [],
  activeEnvironmentId: null,
  restoredWorkspaceId: null,
  globalEnvironment: null,
  userProfileVariables: [],
  setEnvironments: (environments) => set({ environments }),
  askPause: null,
  pauseAsking: (envId) => set({ askPause: { envId, until: Date.now() + ASK_PAUSE_MINUTES * 60_000, mode: get().environments.find((e) => e._id === envId)?.askBeforeSend } }),
  resumeAsking: () => set({ askPause: null }),
  setActiveEnvironmentId: (activeEnvironmentId) => {
    // Switching environment ends "Don't ask again". (The runner's switch for a run sets the state directly.)
    set((s) => ({ activeEnvironmentId, ...(s.askPause && s.askPause.envId !== activeEnvironmentId ? { askPause: null } : {}) }));
    const key = selectionKey(selectionWorkspaceId);
    if (!key) return;
    try {
      if (activeEnvironmentId) localStorage.setItem(key, activeEnvironmentId);
      else localStorage.removeItem(key);
    } catch {
      // storage unavailable — selection just won't survive a reload
    }
  },
  restoreActiveEnvironment: (workspaceId, envs) => {
    // A pick made from the cached list before this restore ran (first load or just after a
    // workspace switch) belongs to this workspace if the env is in its list. Keep it instead
    // of resetting to "No Environment"; ids are unique across workspaces.
    const picked = get().activeEnvironmentId;
    selectionWorkspaceId = workspaceId;
    let saved: string | null = null;
    try {
      const key = selectionKey(workspaceId);
      saved = key ? localStorage.getItem(key) : null;
    } catch {
      // ignore
    }
    const exists = (id: string | null) => !!id && envs.some((e) => e._id === id);
    if (exists(picked)) get().setActiveEnvironmentId(picked);
    else set({ activeEnvironmentId: exists(saved) ? saved : null });
    const pause = get().askPause;
    if (pause && pause.envId !== get().activeEnvironmentId) set({ askPause: null });
    set({ restoredWorkspaceId: workspaceId });
  },
  setGlobalEnvironment: (globalEnvironment) => set({ globalEnvironment }),
  setUserProfileVariables: (userProfileVariables) => set({ userProfileVariables }),
  
  applyEnvironmentUpserted: (env) => set((state) => {
    if (env.isGlobal) {
      return { globalEnvironment: env };
    }
    const existing = state.environments.find(e => e._id === env._id);
    return existing
      ? { environments: state.environments.map(e => e._id === env._id ? { ...e, ...env } : e) }
      : { environments: [...state.environments, env] };
  }),
  
  applyEnvironmentDeleted: (id) => {
    set((state) => ({
      environments: state.environments.filter(e => e._id !== id),
      globalEnvironment: state.globalEnvironment?._id === id ? null : state.globalEnvironment
    }));
    if (get().activeEnvironmentId === id) { forgetChosen(); get().setActiveEnvironmentId(null); }
  },

  fetchEnvironments: async (workspaceId: string) => {
    try {
      const api = (await import('../api/axios')).default;
      // Globals live in their own table: the environments list never holds them.
      const [res, global] = await Promise.all([
        api.get(`/workspaces/${workspaceId}/environments`),
        api.get(`/workspaces/${workspaceId}/global-environment`),
      ]);
      set({ globalEnvironment: { ...global.data, isGlobal: true }, environments: res.data });
      // The selected one may be gone (deleted, or no longer shared with a limited member).
      const active = get().activeEnvironmentId;
      if (active && Array.isArray(res.data) && !res.data.some((e: Environment) => e._id === active)) { forgetChosen(); get().setActiveEnvironmentId(null); }
    } catch(err) {}
  },
  fetchUserProfileVariables: async () => {
    try {
      const api = (await import('../api/axios')).default;
      const res = await api.get('/user-profile-variables');
      if (res.data && res.data.variables) {
        set({ userProfileVariables: res.data.variables });
      } else {
        set({ userProfileVariables: [] });
      }
    } catch(err) {}
  },

}));

// "Don't ask again" ends when the setting it was given under changes, or its environment is gone.
useEnvironmentStore.subscribe((s, prev) => {
  if (!s.askPause || s.environments === prev.environments) return;
  const env = s.environments.find((e) => e._id === s.askPause!.envId);
  if (!env || env.askBeforeSend !== s.askPause.mode) s.resumeAsking();
});
