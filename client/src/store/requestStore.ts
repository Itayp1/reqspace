import { responseAt } from '../utils/notSent';
import { create } from 'zustand';
import { toRequestPayload } from '../utils/requestPayload';
import { persist } from 'zustand/middleware';
import { onUserScopeChange, scopedKey, deferredUserStorage } from './userScope';
import { useAuthStore } from './authStore';
import type { OversizedResponse } from '../transport/types';
import { getMaxOpenTabs } from './settingsStore';
import { useToastStore } from './toastStore';
import type { WaitForMessage } from '../utils/kafkaWait';
import { isViewerEdit, loadedRole } from '../utils/collectionAccess';
import { useCollectionStore } from './collectionStore';
export interface KeyValueItem {
  key: string;
  value: string;
  description?: string;
  enabled: boolean;
  type?: 'text' | 'file';
  /** File rows: see store/fileStore. `value` is the file name. */
  fileId?: string;
  sha256?: string;
  size?: number;
  contentType?: string;
  /** File rows: the file comes from this file variable, by name (`temp.x`: a temporary one of this window). */
  var?: string;
}

/** The file that is the whole body. `var`: it comes from that file variable, by name. */
export interface BinaryFile { filename?: string; fileId?: string; sha256?: string; size?: number; contentType?: string; var?: string }

export interface RequestBody {
  mode: 'none' | 'raw' | 'form-data' | 'urlencoded' | 'binary' | 'graphql';
  raw?: string;
  rawLanguage?: 'json' | 'text' | 'xml' | 'html' | 'javascript';
  formData?: KeyValueItem[];
  urlencoded?: KeyValueItem[];
  graphql?: { query: string; variables: string };
  binary?: BinaryFile;
}

export interface RequestAuth {
  type: 'none' | 'bearer' | 'basic' | 'apikey' | 'oauth2' | 'ntlm' | 'wsse' | 'inherit';
  bearer?: { token: string; prefix?: string };
  basic?: { username: string; password: string };
  apikey?: { key: string; value: string; in: 'header' | 'query' };
  oauth2?: { token: string; clientId?: string; clientSecret?: string; authUrl?: string; accessTokenUrl?: string; scope?: string };
  ntlm?: { username?: string; password?: string; domain?: string; workstation?: string };
  /** WS-Security UsernameToken (utils/wsse.ts). `ttl` is what was typed: seconds the timestamp lasts. */
  wsse?: { username: string; password: string; passwordType?: 'text' | 'digest'; nonce?: boolean; timestamp?: boolean; ttl?: string };
}

export interface ActiveRequest {
  _id?: string;
  tabId?: string; // unique tab identifier
  tabType?: 'request' | 'environment' | 'connection' | 'snapshot';
  environmentId?: string; // If tabType is 'environment', holds the ID or 'global'
  /** tabType 'snapshot': the saved response shown read-only. */
  snapshotId?: string;
  collectionId?: string;
  /** Set on an unsaved duplicate: where the original lives, so the Save dialog can default there. */
  copyFromCollectionId?: string;
  copyFromFolderId?: string | null;
  folderId?: string | null;
  name: string;
  method: string;
  url: string;
  params: KeyValueItem[];
  headers: KeyValueItem[];
  auth: RequestAuth;
  body: RequestBody;
  preRequestScript?: string;
  testScript?: string;
  /** Markdown shown in the docs and on shared links (DESCRIPTIONS). */
  description?: string;
  comments?: any[];
  isConflicted?: boolean;
  updatedAt?: number;
  /** CONFLICT-SESSION: the server version this tab is based on, and who wrote it (user + client session). */
  version?: number;
  updatedBy?: string | null;
  updatedBySession?: string | null;
  isDirty?: boolean;
  /** Collection access: the collection this tab came from was taken away (its name); kept only for unsaved changes, no Save. */
  lostAccess?: string;
  /** Set only in storage: a viewer's changes, which the next load replaces with the stored request (UX-G5). */
  dropLocalEdits?: boolean;
  /** The unsaved changes were made by a known viewer of the collection (UX-G5). */
  viewerEdit?: boolean;
  /** R5-STALE-BANNER-DELETED: someone else deleted this request while the tab had unsaved changes. */
  deletedRemotely?: boolean;
  // Connection tabs only (WS / Socket.IO / SSE): settings that must survive a refresh.
  connection?: ConnectionSettings;
  /** Per-request settings: WSDL link, response validation, path variables, connection. */
  settings?: RequestSettings;
}

export interface RequestSettings {
  /** Saved connection tab (WS / Socket.IO / SSE): reopening restores the connection editor. */
  connection?: ConnectionSettings;
  /** Link to the imported WSDL (api_schemas row) and the operation inside it; set by the WSDL import. */
  schema?: { id: string; operation: string; generated?: { hash: string; at: string } };
  /** Validate the response against the WSDL after every send; unset = the global setting. */
  validateResponse?: boolean;
  /** Values for the `:name` segments of the URL path; an empty one falls back to the variable of that name. */
  pathVariables?: { key: string; value: string }[];
  /** After Send, check that a message arrives on a Kafka topic (utils/kafkaWait.ts). */
  waitForMessage?: WaitForMessage;
}

export interface ConnectionSettings {
  eventName?: string;
  /** Socket.IO custom engine path, e.g. /my-path/socket.io/ */
  sioPath?: string;
  /** Socket.IO handshake query, "a=1&b=2" */
  sioQuery?: string;
  /** Socket.IO handshake auth payload (JSON). Never persisted: may hold a token. */
  sioAuth?: string;
  /** Socket.IO event names to listen to; empty = all events. */
  listen?: string[];
  /** WebSocket sub-protocols, comma separated. */
  wsProtocols?: string;
  /** WebSocket auth (desktop app only): none | bearer | basic | headers (request headers). */
  wsAuthType?: 'none' | 'bearer' | 'basic' | 'headers';
  wsUsername?: string;
  /** false = accept self-signed / invalid certificates (wss://). Desktop app only. */
  wsVerifySsl?: boolean;
  /** Kafka (desktop app only). Brokers live in the request URL. */
  kafkaTopic?: string;
  kafkaGroup?: string;
  kafkaClientId?: string;
  kafkaFromBeginning?: boolean;
  /** Empty = all partitions. */
  kafkaPartition?: string;
  kafkaSasl?: boolean;
  kafkaMechanism?: 'plain' | 'scram-sha-256' | 'scram-sha-512';
  kafkaUsername?: string;
  kafkaSsl?: boolean;
  kafkaVerifySsl?: boolean;
  kafkaKey?: string;
  kafkaHeaders?: string;
  /** Passwords / tokens / private keys. Never persisted (stripped before save and persist). */
  secrets?: { wsToken?: string; wsPassword?: string; kafkaPassword?: string; kafkaCa?: string; kafkaCert?: string; kafkaKey?: string };
}

export interface ResponseData {
  status: number;
  statusText: string;
  headers: Record<string, string>;
  body: string;
  isBase64?: boolean;
  responseTime: number;
  size: number;
  testResults?: Array<{ name: string; passed: boolean; error?: string }>;
  visualizerData?: { template: string; data?: any };
  fromHistory?: boolean;
  /** The request left through the local proxy. */
  viaProxy?: boolean;
  oversized?: OversizedResponse;
  /** A big body, kept as bytes for the download (`body` is then empty). */
  blob?: Blob;
  /** Sent, but something about the request is worth saying (a SOAP body that is not well-formed XML). */
  sendWarning?: string;
  /** `sendWarning` is only information (a request with no body went without its WS-Security header). */
  sendWarningQuiet?: boolean;
  /** The message sent with a WS-Security header; `key` tells whether Authorization and Body still match it. */
  wsse?: { xml: string; start: number; end: number; at: string; key: string };
  /** What a sign-in fault in the answer means. */
  wsseHint?: string;
}

/** TABS-LIMIT: what a full tab bar holds back until the limit dialog closes tabs (or is cancelled). */
export type TabLimitPending =
  | { kind: 'open'; req: ActiveRequest; createdNote?: string; unsaved?: boolean; onOpen?: () => void }
  | { kind: 'duplicate'; sourceTabId: string };

export interface OpenTabOptions {
  /** The item already exists on the server: Cancel in the limit dialog shows this toast. */
  createdNote?: string;
  /** Nothing is stored yet (an imported cURL): the tab is unsaved from the start, so closing it asks. */
  unsaved?: boolean;
  /** Runs once the tab is open: right away, or after the limit dialog's Confirm. */
  onOpen?: () => void;
}

interface RequestStore {
  tabs: ActiveRequest[];
  activeTabId: string | null;
  activeRequest: ActiveRequest | null;
  activeResponse: ResponseData | null;
  // Responses keyed by tabId, not persisted (can be large/sensitive) — lets a
  // request finish and be visible even if the user switched away from its
  // tab before it completed. `activeResponse` mirrors the active tab's entry
  // here for existing readers (ResponseViewer etc).
  responsesByTab: Record<string, ResponseData | null>;
  /** Tabs with a Send in flight, each with what cancels it. */
  sendingTabs: Record<string, AbortController>;
  /** When each tab's send started (ms), for the waiting counter. */
  sendingSince: Record<string, number>;

  /** Opens (or selects) a tab. Returns false when the tab limit held it back for the limit dialog. */
  setActiveRequest: (req: ActiveRequest | null, opts?: OpenTabOptions) => boolean;
  /** Set while the limit dialog is open. */
  tabLimit: { pending: TabLimitPending } | null;
  /** Limit dialog result: null = Cancel; otherwise close these tabs, then open the pending item.
   *  `auto` (TABS-AUTOCLOSE): the gate closed clean tabs on its own; the toast names them and offers Reopen. */
  resolveTabLimit: (closeTabIds: string[] | null, auto?: boolean) => void;
  /** Moves a tab to this position (0-based, clamped). */
  moveTab: (tabId: string, toIndex: number) => void;
  updateActiveRequest: (updates: Partial<ActiveRequest>) => void;
  updateTab: (tabId: string, updates: Partial<ActiveRequest>) => void;
  setActiveResponse: (res: ResponseData | null) => void;
  setResponseForTab: (tabId: string, res: ResponseData | null) => void;
  setSending: (tabId: string, controller: AbortController | null) => void;
  /** Marks the active tab clean. `pending`: a save is in flight, so the last-saved reference waits for confirmSaved. */
  markSaved: (pending?: boolean) => void;
  /** The server stored `saved`: it becomes the tab's last-saved reference; `updates` (updatedAt, ...) are applied. */
  confirmSaved: (tabId: string, saved: ActiveRequest, updates: Partial<ActiveRequest>) => void;
  /** The tab took a version from the server: undo must not step back to text from before it. */
  clearHistory: (tabId: string) => void;
  /** Applies a server version to a clean tab (or one whose edits are dropped); clears undo if the text changed. */
  takeServerVersion: (tabId: string, fresh: Partial<ActiveRequest>) => void;
  
  closeTab: (tabId: string) => void;
  selectTab: (tabId: string) => void;
  newTab: () => void;
  /** Opens an unsaved copy of a tab right after it; saving the copy asks where to put it. */
  duplicateTab: (tabId: string) => void;
  openEnvironmentTab: (envId: string, name: string) => void;
  /** Opens a saved snapshot (request + response) read-only in its own tab. */
  openSnapshotTab: (snapshotId: string, name: string, method: string) => void;
  closeEnvironmentTab: (envId: string) => void;
  closeAllToRight: (tabId: string) => void;
  closeAllToLeft: (tabId: string) => void;
  closeOtherTabs: (tabId: string) => void;
  reorderTabs: (draggedId: string, targetId: string, pos: 'before'|'after') => void;
  newConnectionTab: () => void;
  undo: () => void;
  redo: () => void;
}

// Saved-state fingerprint per tab: the dirty dot means "differs from saved", so
// typing then deleting (or adding a blank row) must not leave it on.
const savedMap: Record<string, string> = {};
const blank = (i: any) => !i?.key && !i?.value;
const fingerprint = (r: ActiveRequest) => {
  const p: any = toRequestPayload(r as any);
  p.params = p.params.filter((i: any) => !blank(i));
  p.headers = p.headers.filter((i: any) => !blank(i));
  return JSON.stringify(p);
};

/** A request's content in the form the dirty check compares. */
export const contentOf = (r: any): Record<string, any> => JSON.parse(fingerprint(r));
/** The content a tab's edits started from; undefined when not known (after a page reload, or never saved). */
export const savedContent = (tabId?: string | null): Record<string, any> | undefined => (tabId && savedMap[tabId] ? JSON.parse(savedMap[tabId]) : undefined);

/** Server sync metadata: not a user edit (no dirty dot, no undo step). */
const META_KEYS = new Set(['isConflicted', 'updatedAt', 'version', 'updatedBy', 'updatedBySession', 'isDirty', 'comments']);

const historyMap: Record<string, { undo: ActiveRequest[], redo: ActiveRequest[], lastPush: number }> = {};

// TABS-LIMIT: when each tab was last opened or selected (not persisted: after a reload every tab counts as
// used at load time, in bar order).
const usedAt: Record<string, number> = {};
const loadedAt = Date.now();
let lastStamp = 0;
const touch = (tabId: string) => { lastStamp = Math.max(Date.now(), lastStamp + 1); usedAt[tabId] = lastStamp; };
export const tabLastUsedAt = (tabId?: string): number => (tabId && usedAt[tabId]) || loadedAt;
/** Connection tabs whose connection is open right now: never suggested for closing. */
export const liveConnectionTabs = new Set<string>();
// The limit dialog's Confirm opens the pending item past the gate.
let bypassGate = false;
export const newTabId = () => Math.random().toString(36).substring(2, 9);

/** The tabs the limit dialog pre-ticks: `need` clean, non-active, not connected tabs, least recently used first. */
export function suggestTabsToClose(tabs: Array<ActiveRequest & { lastUsedAt?: number }>, need: number, activeId: string | null, connected: Set<string> = liveConnectionTabs): string[] {
  if (need <= 0) return [];
  return tabs
    .filter(t => t.tabId && !t.isDirty && !t.isConflicted && t.tabId !== activeId && !connected.has(t.tabId))
    .map((t, i) => ({ t, i }))
    .sort((a, b) => (a.t.lastUsedAt ?? 0) - (b.t.lastUsedAt ?? 0) || a.i - b.i)
    .slice(0, need)
    .map(x => x.t.tabId!);
}

/** R6-TABLIMIT-ALLDIRTY: when no clean tab can be suggested, the `need` least recently used tabs other than the active one. */
export function leastRecentlyUsedToClose(tabs: Array<ActiveRequest & { lastUsedAt?: number }>, need: number, activeId: string | null): string[] {
  return tabs
    .filter(t => t.tabId && t.tabId !== activeId)
    .map((t, i) => ({ t, i }))
    .sort((a, b) => (a.t.lastUsedAt ?? 0) - (b.t.lastUsedAt ?? 0) || a.i - b.i)
    .slice(0, Math.max(0, need))
    .map(x => x.t.tabId!);
}

/** An unsaved copy of `source` (no _id / collection / folder: Save asks where to put it). */
function copyOf(source: ActiveRequest): ActiveRequest {
  return {
    ...JSON.parse(JSON.stringify(source)),
    tabId: newTabId(),
    _id: undefined,
    collectionId: undefined,
    folderId: undefined,
    copyFromCollectionId: source.collectionId,
    copyFromFolderId: source.folderId,
    comments: undefined,
    isConflicted: undefined,
    updatedAt: undefined,
    name: `${source.name} (Copy)`,
    isDirty: true,
  };
}

// Undo/redo bring back the edited content only. The server version (updatedAt), conflict flag and
// comments stay current: an undo step from before a save carried the pre-save updatedAt, so the next
// save saw the user's own save as "a newer version on the server" (SAVE-FALSE-CONFLICT).
const withCurrentSync = (snap: ActiveRequest, cur: ActiveRequest, saved?: string): ActiveRequest => {
  const r = { ...snap, updatedAt: cur.updatedAt, version: cur.version, updatedBy: cur.updatedBy, updatedBySession: cur.updatedBySession, isConflicted: cur.isConflicted, comments: cur.comments };
  return { ...r, isDirty: saved === undefined || fingerprint(r) !== saved };
};

// The tab body a request update adopts when the tab has no local edits.
export const freshFields = (r: any) => ({
  name: r.name,
  method: r.method,
  url: r.url,
  params: r.params ?? [],
  headers: r.headers ?? [],
  auth: r.auth,
  body: r.body,
  settings: r.settings ?? {},
  preRequestScript: r.preRequestScript ?? '',
  testScript: r.testScript ?? '',
  description: r.description,
  updatedAt: r.updatedAt,
  version: r.version,
  updatedBy: r.updatedBy ?? null,
  updatedBySession: r.updatedBySession ?? null,
  isConflicted: false,
  isDirty: false,
});

// SEC-4: never let credentials sit in localStorage. Auth secrets (bearer
// token, basic password, apikey value, oauth2 secrets) and
// sensitive header values are stripped before every persist — only the auth
// TYPE survives, so the tab reopens on the right auth tab with fields empty.
// A {{variable}} reference is a name, not a credential: it is kept (UX-1230-12),
// so another window can still send the request.
const hasVar = (v: unknown) => typeof v === 'string' && /\{\{[^{}]+\}\}/.test(v);
const SECRET_FIELDS = new Set(['token', 'password', 'value', 'clientSecret']);

function stripAuth(auth: RequestAuth): RequestAuth {
  const part: Record<string, unknown> | undefined = auth.type === 'none' || auth.type === 'inherit' ? undefined : auth[auth.type];
  // WS-Security's choices are not credentials: without them a reopened Digest tab would send plain text.
  if (auth.type === 'wsse' && part && !Object.values(part).some(hasVar)) {
    const { username: _u, password: _p, ...choices } = part;
    return { type: auth.type, wsse: { username: '', password: '', ...choices } };
  }
  if (!part || !Object.values(part).some(hasVar)) return { type: auth.type };
  const kept = Object.fromEntries(Object.entries(part).map(([k, v]) => [k, SECRET_FIELDS.has(k) && !hasVar(v) ? '' : v]));
  return { type: auth.type, [auth.type]: kept } as RequestAuth;
}
const SENSITIVE_HEADER_KEYS = /^(authorization|proxy-authorization|cookie|x-api-key|api-key|x-auth-token)$/i;

function stripSecrets(tab: ActiveRequest): ActiveRequest {
  return {
    ...tab,
    auth: tab.auth ? stripAuth(tab.auth) : tab.auth,
    connection: tab.connection ? {
      ...tab.connection,
      sioAuth: hasVar(tab.connection.sioAuth) ? tab.connection.sioAuth : undefined,
      secrets: tab.connection.secrets && Object.fromEntries(Object.entries(tab.connection.secrets).filter(([, v]) => hasVar(v))),
    } : tab.connection,
    headers: (tab.headers ?? []).map(h =>
      SENSITIVE_HEADER_KEYS.test(h.key) && !hasVar(h.value) ? { ...h, value: '' } : h
    ),
  };
}


// Secrets of tabs that are currently open live in sessionStorage, not
// localStorage: they survive a refresh, but vanish when the browser tab/window
// is closed, and entries for tabs that are no longer open are pruned on every
// write — so nothing outlives the open tabs.
const OPEN_TABS_SECRETS_BASE = 'open-tabs-secrets';

interface TabSecrets { auth?: RequestAuth; headers?: { key: string; value: string }[] }

/** A tab as it is written to storage. A viewer's changes are not to outlive the page. */
const forStorage = (t: ActiveRequest) => (isViewerEdit(t)
  ? { ...stripSecrets(t), isDirty: false, viewerEdit: undefined, dropLocalEdits: true }
  : stripSecrets(t));

function readOpenTabsSecrets(): Record<string, TabSecrets> {
  try {
    const key = scopedKey(OPEN_TABS_SECRETS_BASE);
    return key ? JSON.parse(sessionStorage.getItem(key) || '{}') || {} : {};
  } catch {
    return {};
  }
}

function writeOpenTabsSecrets(tabs: ActiveRequest[]) {
  try {
    const key = scopedKey(OPEN_TABS_SECRETS_BASE);
    if (!key) return;
    const out: Record<string, TabSecrets> = {};
    for (const t of tabs) {
      if (!t.tabId) continue;
      const hasAuth = t.auth && t.auth.type !== 'none' && t.auth.type !== 'inherit';
      const sensitive = (t.headers ?? []).some(h => SENSITIVE_HEADER_KEYS.test(h.key) && h.value);
      if (!hasAuth && !sensitive) continue;
      out[t.tabId] = {
        auth: t.auth,
        headers: (t.headers ?? []).map(h => ({ key: h.key, value: SENSITIVE_HEADER_KEYS.test(h.key) ? h.value : '' })),
      };
    }
    if (Object.keys(out).length === 0) sessionStorage.removeItem(key);
    else sessionStorage.setItem(key, JSON.stringify(out));
  } catch {
    // sessionStorage unavailable (private mode / quota) — secrets just won't survive a refresh
  }
}

function restoreSecrets(tab: ActiveRequest, saved?: TabSecrets): ActiveRequest {
  if (!saved) return tab;
  return {
    ...tab,
    auth: saved.auth ?? tab.auth,
    headers: (tab.headers ?? []).map((h, i) => {
      const s = saved.headers?.[i];
      return s && s.key === h.key && !h.value && SENSITIVE_HEADER_KEYS.test(h.key) ? { ...h, value: s.value } : h;
    }),
  };
}

/** TABS-AUTOCLOSE: with a pending open held at the limit, close the least recently used clean tabs (not the
 *  active one, not a live connection) and open it, with an info toast. Returns false when there are not enough
 *  such tabs: the limit dialog stays up for the user to choose. */
function autoCloseForLimit(): boolean {
  const st = useRequestStore.getState();
  const need = Math.max(1, st.tabs.length - getMaxOpenTabs() + 1);
  const close = suggestTabsToClose(st.tabs.map(t => ({ ...t, lastUsedAt: tabLastUsedAt(t.tabId) })), need, st.activeTabId);
  if (close.length < need) return false;
  st.resolveTabLimit(close, true);
  return true;
}

/** The tabs the last auto-closes closed, for one merged toast. */
let autoClosed: { at: number; tabs: any[] } | null = null;

export const useRequestStore = create<RequestStore>()(
  persist(
    (set, get) => ({
      tabs: [],
      activeTabId: null,
      activeRequest: null,
      activeResponse: null,
      responsesByTab: {},
      sendingTabs: {},
      sendingSince: {},

      tabLimit: null,

      moveTab: (tabId, toIndex) => set((state) => {
        const from = state.tabs.findIndex(t => t.tabId === tabId);
        if (from === -1) return state;
        const to = Math.max(0, Math.min(state.tabs.length - 1, Math.trunc(toIndex)));
        if (to === from) return state;
        const tabs = [...state.tabs];
        const [moved] = tabs.splice(from, 1);
        tabs.splice(to, 0, moved);
        return { tabs };
      }),

      reorderTabs: (draggedId, targetId, pos) => {
        const rest = get().tabs.filter(t => t.tabId !== draggedId);
        if (rest.length === get().tabs.length) return;
        const targetIdx = rest.findIndex(t => t.tabId === targetId);
        get().moveTab(draggedId, targetIdx === -1 ? rest.length : pos === 'before' ? targetIdx : targetIdx + 1);
      },

      resolveTabLimit: (closeTabIds, auto) => {
        const limit = get().tabLimit;
        if (!limit) return;
        set({ tabLimit: null });
        const { pending } = limit;
        const toast = useToastStore.getState().addToast;
        if (!closeTabIds) {
          if (pending.kind === 'open' && pending.createdNote) toast('info', pending.createdNote);
          return;
        }
        const st = get();
        // The duplicate's source may be among the closed tabs: copy it first (the copy then goes at the end).
        const source = pending.kind === 'duplicate'
          ? (pending.sourceTabId === st.activeTabId && st.activeRequest ? st.activeRequest : st.tabs.find(t => t.tabId === pending.sourceTabId))
          : undefined;
        const close = new Set(closeTabIds);
        const closedTabs = st.tabs.filter(t => t.tabId && close.has(t.tabId));
        const responsesByTab = { ...st.responsesByTab };
        for (const id of close) { delete responsesByTab[id]; delete usedAt[id]; }
        const activeGone = !!st.activeTabId && close.has(st.activeTabId);
        set({
          tabs: st.tabs.filter(t => !t.tabId || !close.has(t.tabId)),
          responsesByTab,
          ...(activeGone ? { activeTabId: null, activeRequest: null, activeResponse: null } : {}),
        });
        bypassGate = true;
        let name = '';
        try {
          if (pending.kind === 'open') {
            get().setActiveRequest(pending.req, { unsaved: pending.unsaved, onOpen: pending.onOpen });
            name = pending.req.name;
          } else if (source) {
            const copy = copyOf(source);
            historyMap[copy.tabId!] = { undo: [], redo: [], lastPush: Date.now() };
            touch(copy.tabId!);
            const tabs = get().tabs;
            const index = tabs.findIndex(t => t.tabId === pending.sourceTabId);
            set({ tabs: index === -1 ? [...tabs, copy] : [...tabs.slice(0, index + 1), copy, ...tabs.slice(index + 1)], activeTabId: copy.tabId!, activeRequest: copy, activeResponse: null });
            name = copy.name;
          }
        } finally {
          bypassGate = false;
        }
        const n = close.size;
        if (auto) {
          // Several auto-closes in a short time (e.g. a run of opens) make one toast, not a pile.
          const now = Date.now();
          const all = autoClosed && now - autoClosed.at < 5000 ? [...autoClosed.tabs, ...closedTabs] : closedTabs;
          autoClosed = { at: now, tabs: all };
          const what = all.length === 1 ? all[0]?.name ?? '1 tab' : `${all.length} tabs`;
          toast('info', `Closed ${what} to stay under ${getMaxOpenTabs()} tabs.`, {
            label: 'Reopen', testId: 'tab-autoclose-reopen',
            run: () => all.forEach(t => get().setActiveRequest(t)),
          }, undefined, 'tab-autoclose');
          return;
        }
        toast('success', `Closed ${n} tab${n === 1 ? '' : 's'} and opened “${name}”`);
      },

      undo: () => set((state) => {
        if (!state.activeTabId || !state.activeRequest) return state;
        const hist = historyMap[state.activeTabId];
        if (!hist || hist.undo.length === 0) return state;

        const prev = withCurrentSync(hist.undo.pop()!, state.activeRequest, savedMap[state.activeTabId]);
        hist.redo.push(state.activeRequest);

        const nextTabs = state.tabs.map(t => t.tabId === state.activeTabId ? prev : t);
        return { activeRequest: prev, tabs: nextTabs };
      }),

      redo: () => set((state) => {
        if (!state.activeTabId || !state.activeRequest) return state;
        const hist = historyMap[state.activeTabId];
        if (!hist || hist.redo.length === 0) return state;

        const next = withCurrentSync(hist.redo.pop()!, state.activeRequest, savedMap[state.activeTabId]);
        hist.undo.push(state.activeRequest);

        const nextTabs = state.tabs.map(t => t.tabId === state.activeTabId ? next : t);
        return { activeRequest: next, tabs: nextTabs };
      }),

      setActiveRequest: (activeRequest, opts) => {
        if (!activeRequest) {
          set({ activeRequest: null, activeResponse: null });
          return true;
        }

        const tabId = activeRequest.tabId || activeRequest._id || newTabId();
        const reqWithTabId = { ...activeRequest, tabId, isDirty: !!opts?.unsaved };
        // A saved connection comes back from the server as a plain request that
        // carries its connection settings; reopen it as a connection tab.
        if (reqWithTabId.tabType !== 'connection' && reqWithTabId.settings?.connection) {
          reqWithTabId.tabType = 'connection';
          reqWithTabId.connection = reqWithTabId.settings.connection;
        }

        const { tabs } = get();
        const existingIndex = tabs.findIndex(t => (t._id && t._id === reqWithTabId._id) || t.tabId === tabId);
        // TABS-LIMIT: the one gate for every path that adds a tab (re-selecting an open one never counts).
        if (existingIndex < 0 && !bypassGate && tabs.length >= getMaxOpenTabs()) {
          set({ tabLimit: { pending: { kind: 'open', req: activeRequest, createdNote: opts?.createdNote, unsaved: opts?.unsaved, onOpen: opts?.onOpen } } });
          return autoCloseForLimit();
        }

        if (!historyMap[tabId]) {
          historyMap[tabId] = { undo: [], redo: [], lastPush: Date.now() };
        }

        let nextTabs: ActiveRequest[];
        if (existingIndex >= 0) {
          nextTabs = tabs.map((t, idx) => idx === existingIndex ? { ...reqWithTabId, isDirty: !!t.isDirty } : t);
          reqWithTabId.isDirty = !!nextTabs[existingIndex].isDirty;
        } else {
          nextTabs = [...tabs, reqWithTabId];
        }
        if (!reqWithTabId.isDirty) savedMap[tabId] = fingerprint(reqWithTabId);
        touch(tabId);

        set({
          tabs: nextTabs,
          activeTabId: tabId,
          activeRequest: reqWithTabId,
          activeResponse: get().responsesByTab[tabId] || null,
        });
        opts?.onOpen?.();
        return true;
      },

      updateTab: (tabId, updates) => set((state) => {
        const tabs = state.tabs.map(t => t.tabId === tabId ? { ...t, ...updates } : t);
        const saved = updates.isDirty === false && tabs.find(t => t.tabId === tabId);
        if (saved) savedMap[tabId] = fingerprint(saved);
        return { tabs };
      }),
      updateActiveRequest: (updates) => set((state) => {
        if (!state.activeRequest || !state.activeTabId) return state;
        
        // Sync metadata (conflict flag, server timestamp) is not a user edit —
        // a socket echo of our own save used to re-mark the tab dirty.
        // Comments are saved to the server the moment they are posted, so they
        // are not unsaved changes either (and no undo step).
        const isMetaOnly = Object.keys(updates).every(k => META_KEYS.has(k));
        // Nor does an update that sets the values the tab already has (UNDO-DEAD-STEP).
        const cur = state.activeRequest as any;
        const unchanged = Object.keys(updates).every(k => JSON.stringify((updates as any)[k]) === JSON.stringify(cur[k]));
        const hist = historyMap[state.activeTabId];
        if (hist && !isMetaOnly && !unchanged) {
          const now = Date.now();
          if (now - hist.lastPush > 500) {
            hist.undo.push({ ...state.activeRequest });
            hist.redo = []; // clear redo
            if (hist.undo.length > 50) hist.undo.shift(); // Max 50 history steps
          }
          hist.lastPush = now;
        }

        const merged = { ...state.activeRequest, ...updates };
        const base = savedMap[state.activeTabId];
        const isDirtyValue = updates.isDirty !== undefined ? updates.isDirty : (isMetaOnly ? !!state.activeRequest.isDirty : base === undefined || fingerprint(merged) !== base);
        if (updates.isDirty === false) savedMap[state.activeTabId] = fingerprint(merged);
        const updated = { ...merged, isDirty: isDirtyValue };

        const nextTabs = state.tabs.map(t => t.tabId === state.activeTabId ? { ...t, ...updates, isDirty: isDirtyValue } : t);

        return { activeRequest: updated, tabs: nextTabs };
      }),

      setActiveResponse: (activeResponse) => set({ activeResponse }),

      // Stores the response under its own tab regardless of what's currently
      // selected — a request kicked off from tab A must still land correctly
      // if the user has switched to tab B by the time it resolves — and only
      // mirrors it into `activeResponse` when that tab is still the active one.
      setResponseForTab: (tabId, res) => set((state) => {
        // A replaced oversized response would otherwise keep its download open and its chunks in memory.
        if (res) responseAt.set(res, Date.now());
        const prev = state.responsesByTab[tabId];
        if (prev?.oversized && prev.oversized !== res?.oversized) prev.oversized.discard();
        return {
          responsesByTab: { ...state.responsesByTab, [tabId]: res },
          activeResponse: state.activeTabId === tabId ? res : state.activeResponse,
        };
      }),

      setSending: (tabId, controller) => set((state) => {
        const sendingTabs = { ...state.sendingTabs };
        const sendingSince = { ...state.sendingSince };
        if (controller) { sendingTabs[tabId] = controller; sendingSince[tabId] = Date.now(); }
        else { delete sendingTabs[tabId]; delete sendingSince[tabId]; }
        return { sendingTabs, sendingSince };
      }),

      markSaved: (pending) => set((state) => {
        if (!pending && state.activeTabId && state.activeRequest) savedMap[state.activeTabId] = fingerprint(state.activeRequest);
        const nextTabs = state.tabs.map(t => t.tabId === state.activeTabId ? { ...t, isDirty: false } : t);
        return {
          tabs: nextTabs,
          activeRequest: state.activeRequest ? { ...state.activeRequest, isDirty: false } : null,
        };
      }),

      confirmSaved: (tabId, saved, updates) => set((state) => {
        // SAVE-ECHO-FLAKE: a later save was answered first; this older answer must not move the saved text or version back.
        const cur = state.tabs.find(t => t.tabId === tabId);
        if (typeof updates.version === 'number' && typeof cur?.version === 'number' && cur.version > updates.version) return state;
        savedMap[tabId] = fingerprint(saved);
        const fix = (t: ActiveRequest): ActiveRequest => ({ ...t, ...updates, isDirty: fingerprint({ ...t, ...updates }) !== savedMap[tabId] });
        return {
          tabs: state.tabs.map(t => (t.tabId === tabId ? fix(t) : t)),
          activeRequest: state.activeRequest?.tabId === tabId ? fix(state.activeRequest) : state.activeRequest,
        };
      }),

      clearHistory: (tabId) => {
        if (historyMap[tabId]) historyMap[tabId] = { undo: [], redo: [], lastPush: Date.now() };
      },

      takeServerVersion: (tabId, server) => {
        // The tab now holds the stored version: it is clean, whatever the caller's object says (R4-STALE-DIRTY).
        const fresh = { ...server, isDirty: false };
        const st = get();
        const before = st.activeTabId === tabId ? st.activeRequest : st.tabs.find(t => t.tabId === tabId);
        // The echo of our own save is the text we already have: take only the server metadata, so it adds
        // no undo step and keeps the existing ones.
        if (before && fingerprint({ ...before, ...fresh }) === fingerprint(before)) {
          const meta: Partial<ActiveRequest> = { updatedAt: fresh.updatedAt, version: fresh.version, updatedBy: fresh.updatedBy, updatedBySession: fresh.updatedBySession, isConflicted: fresh.isConflicted, isDirty: fresh.isDirty };
          st.updateTab(tabId, meta);
          if (st.activeTabId === tabId) st.updateActiveRequest(meta);
          return;
        }
        st.updateTab(tabId, fresh);
        if (st.activeTabId === tabId) st.updateActiveRequest(fresh);
        // A different version: undo must not bring back text from before it.
        get().clearHistory(tabId);
      },

      closeTab: (tabId) => {
        const { tabs, activeTabId, responsesByTab } = get();
        const nextTabs = tabs.filter(t => t.tabId !== tabId);
        const nextResponses = { ...responsesByTab };
        delete nextResponses[tabId];

        if (activeTabId === tabId) {
          const closingIndex = tabs.findIndex(t => t.tabId === tabId);
          const nextActive = nextTabs[Math.min(closingIndex, nextTabs.length - 1)] || null;
          set({
            tabs: nextTabs,
            activeTabId: nextActive?.tabId || null,
            activeRequest: nextActive,
            activeResponse: (nextActive?.tabId && nextResponses[nextActive.tabId]) || null,
            responsesByTab: nextResponses,
          });
        } else {
          set({ tabs: nextTabs, responsesByTab: nextResponses });
        }
      },

      selectTab: (tabId) => {
        const { tabs, responsesByTab } = get();
        const target = tabs.find(t => t.tabId === tabId);
        if (target) {
          touch(tabId);
          set({
            activeTabId: tabId,
            activeRequest: target,
            activeResponse: responsesByTab[tabId] || null,
          });
        }
      },

      newTab: () => {
        const newReq: ActiveRequest = {
          tabId: Math.random().toString(36).substring(2, 9),
          tabType: 'request',
          name: 'New request',
          method: 'GET',
          url: '',
          params: [],
          headers: [],
          auth: { type: 'inherit' }, // EXPLORE-R2-AUTH: saved into a collection, it uses the collection's auth
          body: { mode: 'none' },
          isDirty: false,
        };
        get().setActiveRequest(newReq, { onOpen: focusUrlField });
      },

      duplicateTab: (tabId) => {
        const { tabs, activeTabId, activeRequest } = get();
        const index = tabs.findIndex(t => t.tabId === tabId);
        if (index < 0 || tabs[index].tabType === 'environment') return;
        if (!bypassGate && tabs.length >= getMaxOpenTabs()) {
          set({ tabLimit: { pending: { kind: 'duplicate', sourceTabId: tabId } } });
          autoCloseForLimit();
          return;
        }
        const source = tabId === activeTabId && activeRequest ? activeRequest : tabs[index];
        // No _id / collection / folder: the copy is a new, unsaved request, so Save goes through the
        // "where to save" dialog instead of overwriting the original.
        const copy = copyOf(source);
        const copyTabId = copy.tabId!;
        historyMap[copyTabId] = { undo: [], redo: [], lastPush: Date.now() };
        touch(copyTabId);
        const nextTabs = [...tabs.slice(0, index + 1), copy, ...tabs.slice(index + 1)];
        set({ tabs: nextTabs, activeTabId: copyTabId, activeRequest: copy, activeResponse: null });
      },

      newConnectionTab: () => {
        const newReq: ActiveRequest = {
          tabId: Math.random().toString(36).substring(2, 9),
          tabType: 'connection',
          name: 'New connection',
          method: 'WS', // Protocol placeholder
          url: '',
          params: [],
          headers: [],
          auth: { type: 'none' },
          body: { mode: 'none' },
          isDirty: false,
        };
        get().setActiveRequest(newReq);
      },

      closeEnvironmentTab: (envId) => {
        const { tabs } = get();
        const tab = tabs.find(t => t.tabType === 'environment' && t.environmentId === envId);
        if (tab) get().closeTab(tab.tabId!);
      },

      openEnvironmentTab: (envId, name) => {
        const { tabs } = get();
        const existingTab = tabs.find(t => t.tabType === 'environment' && t.environmentId === envId);
        if (existingTab) {
          get().selectTab(existingTab.tabId!);
          return;
        }

        const newReq: ActiveRequest = {
          tabId: Math.random().toString(36).substring(2, 9),
          tabType: 'environment',
          environmentId: envId,
          name: name,
          method: '',
          url: '',
          params: [],
          headers: [],
          auth: { type: 'none' },
          body: { mode: 'none' },
          isDirty: false,
        };
        get().setActiveRequest(newReq);
      },

      openSnapshotTab: (snapshotId, name, method) => {
        const existing = get().tabs.find(t => t.tabType === 'snapshot' && t.snapshotId === snapshotId);
        if (existing) { get().selectTab(existing.tabId!); return; }
        get().setActiveRequest({
          tabId: Math.random().toString(36).substring(2, 9),
          tabType: 'snapshot', snapshotId, name, method, url: '',
          params: [], headers: [], auth: { type: 'none' }, body: { mode: 'none' }, isDirty: false,
        });
      },

      closeAllToRight: (tabId) => {
        const { tabs, activeTabId } = get();
        const index = tabs.findIndex(t => t.tabId === tabId);
        if (index === -1) return;
        const nextTabs = tabs.slice(0, index + 1);
        const nextActive = nextTabs.find(t => t.tabId === activeTabId) ? activeTabId : nextTabs[nextTabs.length - 1]?.tabId || null;
        set({ tabs: nextTabs, activeTabId: nextActive, activeRequest: nextTabs.find(t => t.tabId === nextActive) || null });
      },

      closeAllToLeft: (tabId) => {
        const { tabs, activeTabId } = get();
        const index = tabs.findIndex(t => t.tabId === tabId);
        if (index === -1) return;
        const nextTabs = tabs.slice(index);
        const nextActive = nextTabs.find(t => t.tabId === activeTabId) ? activeTabId : nextTabs[0]?.tabId || null;
        set({ tabs: nextTabs, activeTabId: nextActive, activeRequest: nextTabs.find(t => t.tabId === nextActive) || null });
      },

      closeOtherTabs: (tabId) => {
        const { tabs } = get();
        const nextTabs = tabs.filter(t => t.tabId === tabId);
        set({ tabs: nextTabs, activeTabId: tabId, activeRequest: nextTabs[0] || null });
      },
    }),
    {
      name: 'request-storage',
      storage: deferredUserStorage,
      version: 1,
      // Wipes secrets already sitting in existing users' browsers from before
      // this fix, not just new writes going forward.
      migrate: (persisted: any) => ({
        ...persisted,
        tabs: (persisted?.tabs ?? []).map(stripSecrets),
      }),
      partialize: (state) => ({ tabs: state.tabs.map(forStorage), activeTabId: state.activeTabId }),
      onRehydrateStorage: () => (state) => {
        if (state && state.tabs) {
          const saved = readOpenTabsSecrets();
          state.tabs = state.tabs.map(t => restoreSecrets(t, t.tabId ? saved[t.tabId] : undefined));
          writeOpenTabsSecrets(state.tabs);
        }
        if (state && state.activeTabId && state.tabs) {
          state.activeRequest = state.tabs.find(t => t.tabId === state.activeTabId) || null;
        }
      }
    }
  )
);

/** UX-1230-26: after "New request" the URL is what gets typed next. Waits for the editor to render. */
export const focusUrlField = () => { setTimeout(() => document.querySelector<HTMLElement>('[data-testid="request-url-input"]')?.focus(), 0); };

/** Sets the viewer mark when a tab goes from clean to dirty under a known viewer; clears it when the tab is clean
 *  again or the person may edit. An unknown role changes nothing, so the work is kept. */
function markViewerEdits(before: ActiveRequest[]) {
  const { tabs, activeRequest } = useRequestStore.getState();
  let changed = false;
  const next = tabs.map((t) => {
    if (!t._id || t.tabType === 'environment' || t.tabType === 'snapshot') return t;
    const role = t.isDirty ? loadedRole(t.collectionId) : undefined;
    let mark = t.viewerEdit;
    if (!t.isDirty || role === 'editor' || role === 'owner') mark = undefined;
    else if (role && before.some((p) => p.tabId === t.tabId && !p.isDirty)) mark = true;
    if (mark === t.viewerEdit) return t;
    changed = true;
    return { ...t, viewerEdit: mark };
  });
  if (!changed) return;
  const mine = next.find((t) => t.tabId === activeRequest?.tabId);
  useRequestStore.setState({ tabs: next, activeRequest: activeRequest && mine ? { ...activeRequest, viewerEdit: mine.viewerEdit } : activeRequest });
}
useRequestStore.subscribe((state, prev) => { if (state.tabs !== prev.tabs) markViewerEdits(prev.tabs); });
// A change of role (a grant, the tree arriving) can only lift the mark: the tabs did not change.
useCollectionStore.subscribe?.((state, prev) => { if (state.collections !== prev.collections) markViewerEdits([]); });

let lastSecretTabs: ActiveRequest[] | null = null;
useRequestStore.subscribe((state) => {
  if (state.tabs === lastSecretTabs) return;
  lastSecretTabs = state.tabs;
  writeOpenTabsSecrets(state.tabs);
});

// Tabs belong to the workspace they were opened in: switching workspace parks the open set and brings
// back the target's set (empty the first time), so no tab of workspace A is ever shown in workspace B.
const parkedTabs = new Map<string, { tabs: ActiveRequest[]; activeTabId: string | null }>();
const PARKED_KEY_BASE = 'parked-tabs';
type Parked = { tabs: ActiveRequest[]; activeTabId: string | null };
// The parked sets survive a reload (secrets stripped, like the open tabs).
function persistParked() {
  try {
    const key = scopedKey(PARKED_KEY_BASE);
    if (!key) return;
    const out: Record<string, Parked> = {};
    parkedTabs.forEach((v, id) => { out[id] = { tabs: v.tabs.map(forStorage), activeTabId: v.activeTabId }; });
    localStorage.setItem(key, JSON.stringify(out));
  } catch { /* storage unavailable: the parked sets stay in memory only */ }
}
function readParked(id: string): Parked | undefined {
  try {
    const key = scopedKey(PARKED_KEY_BASE);
    return key ? (JSON.parse(localStorage.getItem(key) || '{}') as Record<string, Parked>)[id] : undefined;
  } catch { return undefined; }
}
let lastWorkspaceId: string | null = useAuthStore.getState().activeWorkspace?._id ?? null;
useAuthStore.subscribe((state) => {
  const id = state.activeWorkspace?._id ?? null;
  if (!id || id === lastWorkspaceId) return;
  const prevId = lastWorkspaceId;
  lastWorkspaceId = id;
  if (!prevId) return;
  const cur = useRequestStore.getState();
  parkedTabs.set(prevId, { tabs: cur.tabs, activeTabId: cur.activeTabId });
  const next = parkedTabs.get(id) ?? readParked(id);
  parkedTabs.delete(id);
  persistParked();
  const tabs = next?.tabs ?? [];
  const activeTab = tabs.find(t => t.tabId === next?.activeTabId) ?? tabs[0] ?? null;
  useRequestStore.setState({
    tabs, activeTabId: activeTab?.tabId ?? null, activeRequest: activeTab,
    activeResponse: (activeTab?.tabId && cur.responsesByTab[activeTab.tabId]) || null,
  });
});

onUserScopeChange((prev) => {
  if (prev) {
    parkedTabs.clear();
    persistParked();
    lastWorkspaceId = null;
    useRequestStore.setState({ tabs: [], activeTabId: null, activeRequest: null });
    for (const k of Object.keys(historyMap)) delete historyMap[k];
  }
  void useRequestStore.persist.rehydrate();
});
