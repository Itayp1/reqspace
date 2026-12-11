import { create } from 'zustand';

// CONFLICT-UX: a conflicted tab (another user or session saved a newer version under its unsaved edits) remembers that
// server version, so a banner can say who saved it and offer to load it, and the mark clears once the buffer equals it.
export interface ConflictEntry { by: string; server: any; hidden?: boolean }

export const useConflictBanner = create<{
  byTab: Record<string, ConflictEntry>;
  put: (tabId: string, v: ConflictEntry) => void;
  hide: (tabId: string) => void;
  drop: (tabId: string) => void;
}>((set) => ({
  byTab: {},
  put: (tabId, v) => set((s) => ({ byTab: { ...s.byTab, [tabId]: v } })),
  hide: (tabId) => set((s) => (s.byTab[tabId] ? { byTab: { ...s.byTab, [tabId]: { ...s.byTab[tabId], hidden: true } } } : s)),
  drop: (tabId) => set((s) => { if (!s.byTab[tabId]) return s; const { [tabId]: _gone, ...rest } = s.byTab; return { byTab: rest }; }),
}));

/** Who saved a conflicting version. This same session never conflicts, so this user means another session of theirs. */
export function savedByLabel(v: { updatedBy?: string | null; updatedByName?: string | null } | null | undefined, userId?: string | null): string {
  if (v?.updatedBy && userId && v.updatedBy === userId) return 'you in another browser, the desktop app or another device';
  return v?.updatedByName || 'another user';
}

/** The editable fields and version metadata of a server request record, as a tab takes them. */
export function serverFields(r: any) {
  return {
    name: r.name, method: r.method, url: r.url, params: r.params ?? [], headers: r.headers ?? [], auth: r.auth, body: r.body, settings: r.settings ?? {},
    preRequestScript: r.preRequestScript ?? '', testScript: r.testScript ?? '', description: r.description, updatedAt: r.updatedAt,
    version: r.version, updatedBy: r.updatedBy ?? null, updatedBySession: r.updatedBySession ?? null, isConflicted: false, isDirty: false,
  };
}

/** SAVE-ECHO: tabs with a save on the way, and how many. Their own echoes are older than what the tab shows. */
export const savesInFlight = new Map<string, number>();

/**
 * File-variable patches this tab sent: the scope key ('global' or the environment id) while one is on its way, and
 * `key:version` once answered. Their socket echo carries no session, and must not read as somebody else's save.
 */
export const ownEnvPatches = new Set<string>();
