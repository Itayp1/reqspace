import { formatFileSize } from '../components/request/FileField';
import { useState, useEffect, useMemo, useRef, type ReactNode } from 'react';
import { useParams, useNavigate, Link } from 'react-router-dom';
import api from '../api/axios';
import { Play, Info, GitFork, Folder as FolderIcon, Lock, TriangleAlert, Eye, EyeOff, ChevronRight, ChevronDown, WifiOff } from 'lucide-react';
import { useAuthStore } from '../store/authStore';
import { useToastStore } from '../store/toastStore';
import { sendRequest, normalizeRequestUrl, EXTENSION_NOT_INSTALLED_ERROR } from '../transport';
import { useExtensionStore } from '../store/extensionStore';
import { Badge } from '../components/ui/Badge';
import { SharedRequestEditor, METHOD_STYLE } from '../components/share/SharedRequestEditor';
import { SharedSnapshots } from '../components/share/SharedSnapshots';
import { useShareDrafts, summarizeView, diffSharedViews, changeCounts, readSeen, writeSeen, rememberShareAccess, type SharedSummary, type ShareChange } from '../utils/shareDrafts';
import { customConfirm } from '../utils/dialog';
import { MissingVariablesModal } from '../components/collection/MissingVariablesModal';
import { ModalOverlay, CONFIRM_Z } from '../components/common/ModalOverlay';
import { snapshotTarget, findSyncedCopy } from '../utils/shareDrafts';
import { rememberFork } from '../components/share/ShareCopyBar';
import {
  shareVarsKey, makeShareLookup, substituteVars, splitVarChips, emptyHostVariable, privateTargetNotice, hostPort, buildShareSend,
  shareServerKey, pickedServer, needsLiveConfirm, leadingVariable, withBlanks,
  type MissingVariable, type ShareServer,
} from '../utils/missingVariables';
import { rememberActiveEnvironment } from '../store/environmentStore';
import { Markdown } from '../components/common/Description';

interface CodeGate { locked: boolean; attemptsUsed: number; maxAttempts: number; wrong?: boolean; /** Too many wrong codes from this network: the server's message about the wait. */ wait?: string; /** Whose link it is (the gate shows no more than this). */ collectionName?: string; sharedBy?: string | null }
interface LinkVar { key: string; value: string | null; secret: boolean; /** A file variable of the shared environment: listed, never sent. */ file?: { name: string; size: number }; notShared?: boolean }

const tokenKey = (id: string) => `reqspace.share.${id}.token`;
const read = (k: string) => { try { return sessionStorage.getItem(k); } catch { return null; } };
const write = (k: string, v: string | null) => { try { v === null ? sessionStorage.removeItem(k) : sessionStorage.setItem(k, v); } catch { /* private mode */ } };
/** This browser's id for the access-code check: wrong codes count per visitor, never for everyone (R4-LINK-LOCK). */
const clientId = (() => {
  try {
    let id = localStorage.getItem('reqspace.share.client');
    if (!id) localStorage.setItem('reqspace.share.client', id = crypto.randomUUID());
    return id;
  } catch { return ''; }
})();

/** A description as one plain line: the first one with text, without the Markdown heading or list marks. */
const firstLine = (md: string) => md.split('\n').map((l) => l.replace(/^[\s#>*-]+/, '').trim()).find(Boolean) ?? '';

/** What the card shows while it is closed: the enabled headers and the body, read-only (the editor shows them as tabs). */
function RequestSummary({ req }: { req: any }) {
  const headers = (Array.isArray(req.headers) ? req.headers : []).filter((h: any) => h && h.key && h.enabled !== false);
  const b = req.body ?? {};
  const rows = (list: any) => (Array.isArray(list) ? list : []).filter((i: any) => i && i.key && i.enabled !== false).map((i: any) => `${i.key}: ${i.type === 'file' ? `${i.var ? `{{${i.var}}}` : 'File'} · Not shared` : i.value ?? ''}`).join('\n');
  const body = b.mode === 'raw' ? (b.raw ?? '')
    : b.mode === 'urlencoded' ? rows(b.urlencoded)
    : b.mode === 'form-data' ? rows(b.formData)
    : b.mode === 'graphql' ? [b.graphql?.query, b.graphql?.variables].filter(Boolean).join('\n\n')
    : '';
  if (!headers.length && !body) return null;
  const label = b.mode === 'raw' ? `Body (${b.rawLanguage || 'json'})` : `Body (${b.mode})`;
  return (
    <div data-testid="shared-request-summary" className="px-4 py-3 text-xs space-y-2 border-t border-border bg-surface">
      {headers.length > 0 && (
        <div data-testid="shared-summary-headers">
          <div className="font-medium text-text mb-1">Headers ({headers.length})</div>
          <dl className="font-mono text-text-muted grid grid-cols-[max-content_1fr] gap-x-3 break-all">
            {headers.map((h: any, i: number) => <div key={i} className="contents"><dt className="text-text">{h.key}</dt><dd>{h.value}{h.description && <span className="block font-sans">{h.description}</span>}</dd></div>)}
          </dl>
        </div>
      )}
      {body && (
        <div data-testid="shared-summary-body">
          <div className="font-medium text-text mb-1">{label}</div>
          <pre className="font-mono text-text-muted whitespace-pre-wrap break-all max-h-40 overflow-auto m-0">{body}</pre>
        </div>
      )}
    </div>
  );
}

/** Names a request needs: every `{{name}}` in its URL, headers, auth and body (dynamic `{{$x}}` ones excluded). */
function usedIn(req: any): { name: string; fields: string[] }[] {
  const parts: [string, unknown][] = [['URL', req.url], ['Headers', req.headers], ['Auth', req.auth], ['Body', req.body]];
  // (the Params rows are part of the URL)
  const found = new Map<string, string[]>();
  for (const [field, v] of parts) {
    // Rows switched off are not sent, so a name only they use is not needed.
    const text = JSON.stringify(v ?? '', (_k, val) => (val && typeof val === 'object' && (val as any).enabled === false && 'key' in val ? undefined : val));
    for (const m of text.matchAll(/\{\{([^{}"]+)\}\}/g)) {
      const name = m[1].trim();
      if (name.startsWith('$')) continue;
      const f = found.get(name) ?? [];
      if (!f.includes(field)) f.push(field);
      found.set(name, f);
    }
  }
  return [...found].map(([name, fields]) => ({ name, fields }));
}

/** `{{names}}` in the host part of a URL, for the "check these" hint. */
function varsInHost(url: string): string[] {
  const host = url.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '').split(/[/?#]/)[0];
  return [...host.matchAll(/\{\{([^{}]+)\}\}/g)].map(m => m[1].trim());
}

function whenText(iso: string): string {
  const d = new Date(iso);
  const days = Math.round((d.getTime() - Date.now()) / 86_400_000);
  const rel = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' }).format(days, 'day');
  return `${d.toLocaleDateString(undefined, { dateStyle: 'medium' })} (${rel})`;
}

/** When this browser last opened the page: "today 11:45" for today (a date alone says nothing then), else "Dec 14". */
function lastOpenedText(t: number): string {
  const d = new Date(t);
  if (d.toDateString() === new Date().toDateString()) return `today ${d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}`;
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

/** "Test and Production", "Test, Staging and Production". */
const listNames = (names: string[]) => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`);

/** "just now", "5 minutes ago", "2 days ago". */
function agoText(t: number): string {
  const s = Math.round((t - Date.now()) / 1000);
  if (s > -60) return 'just now';
  const fmt = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });
  if (s > -3600) return fmt.format(Math.round(s / 60), 'minute');
  if (s > -86_400) return fmt.format(Math.round(s / 3600), 'hour');
  return fmt.format(Math.round(s / 86_400), 'day');
}

/** The note and tag for a request that goes to the visitor's own computer or network (spec: public-link-clarity §1). */
const pageHost = () => (typeof window === 'undefined' ? '' : window.location.hostname);
const TARGET_TAG = {
  loopback: { label: 'Your computer', title: 'localhost is your own computer. Send works only if this API is running on it.' },
  private: { label: 'Private network', title: 'This address is inside a private network. Send works only if your computer is on that network.' },
} as const;

/** The badge a request carries until the visitor clicks OK on the update banner. */
function changeBadge(c: ShareChange): string {
  if (c.kind === 'added') return 'New';
  if (c.kind === 'renamed') return `Renamed · was “${c.from}”`;
  if (c.kind === 'removed') return 'Removed';
  return `Changed: ${(c.parts ?? []).join(', ')}`;
}
function changeLine(c: ShareChange): string {
  if (c.kind === 'added') return `Added: ${c.name}`;
  if (c.kind === 'renamed') return `Renamed: ${c.from} → ${c.name}`;
  if (c.kind === 'removed') return `Removed: ${c.name}`;
  return `Changed: ${c.name} (${(c.parts ?? []).join(', ')})`;
}

const SECRET_NAME = /key|token|secret|password|auth/i;
const MASK = '••••';

function looksLikeCors(err: any): boolean {
  return !err?.response && /failed to fetch|networkerror|load failed|cors|network request failed/i.test(String(err?.message || ''));
}

function ResponseView({ result }: { result: any }) {
  if (!result || typeof result !== 'object' || typeof result.status !== 'number') {
    return <pre data-testid="shared-request-result" className="text-xs font-mono text-text overflow-x-auto whitespace-pre-wrap break-words">{typeof result === 'string' ? result : JSON.stringify(result, null, 2)}</pre>;
  }
  let body = result.body ?? '';
  if (result.isBase64) body = '(binary body, not shown)';
  else { try { body = JSON.stringify(JSON.parse(body), null, 2); } catch { /* not JSON: show as text */ } }
  const ok = result.status >= 200 && result.status < 400;
  return (
    <div data-testid="shared-request-result" className="space-y-2 text-xs">
      <div className="flex flex-wrap items-center gap-3">
        <span className={'font-bold px-2 py-0.5 rounded ' + (ok ? 'bg-get/15 text-get' : 'bg-delete/15 text-delete')}>{result.status} {result.statusText}</span>
        <span className="text-text-muted">{result.responseTime} ms</span>
        <span className="text-text-muted">{result.size} B</span>
      </div>
      <details>
        <summary className="cursor-pointer text-text-muted">Headers ({Object.keys(result.headers || {}).length})</summary>
        <dl className="mt-1 font-mono break-words">
          {Object.entries(result.headers || {}).map(([k, v]) => <div key={k}><dt className="inline font-semibold">{k}: </dt><dd className="inline">{String(v)}</dd></div>)}
        </dl>
      </details>
      {result.wsseNote && <p role="note" data-testid="shared-wsse-note" className="text-warning">{result.wsseNote}</p>}
      <pre className="font-mono text-text overflow-x-auto whitespace-pre-wrap break-words max-h-96">{body}</pre>
    </div>
  );
}

export default function SharedCollectionPage() {
  const { shortId = '' } = useParams();
  const [data, setData] = useState<any>(null);
  const [gate, setGate] = useState<CodeGate | null>(null);
  const [code, setCode] = useState('');
  const [unlocking, setUnlocking] = useState(false);
  const [error, setError] = useState('');
  // The link may be fine: the request did not get an answer about it (no network, a server error).
  const [unreachable, setUnreachable] = useState(false);
  // Keyed by list index, not by `req._id`: the share endpoint deliberately
  // projects a safe view with no internal ids, so every row's `_id` was
  // undefined. React warned about duplicate keys, and because all rows shared
  // the one `undefined` key, running a single request showed its result under
  // every row and disabled every Play button at once.
  // Now keyed by the request's per-link `key` from the server (a position would move when the list changes).
  const [executing, setExecuting] = useState<string | null>(null);
  const [results, setResults] = useState<Record<string, any>>({});
  const [rowNotes, setRowNotes] = useState<Record<string, { kind: 'block' | 'cors'; text: string; changeVar?: string }>>({});
  const [openCards, setOpenCards] = useState<Record<string, boolean>>({});
  const { setShowDownloadModal } = useExtensionStore();
  const navigate = useNavigate();
  const { isAuthenticated: signedIn, activeWorkspace: openWorkspace, workspaces, user } = useAuthStore();
  // A snapshot goes to the visitor's own personal workspace, never into a team workspace that happens to be open.
  const activeWorkspace = snapshotTarget(workspaces, openWorkspace, user?.id);
  // A guest has no account to fork into: the page treats them as a visitor, who can copy into the Local workspace instead.
  const isAuthenticated = signedIn && !user?.isGuest;
  const isGuest = signedIn && !!user?.isGuest;
  const [forking, setForking] = useState(false);
  /** A guest has a copy of this link in the Local workspace (the update banner says it gets the changes too). */
  const [hasCopy, setHasCopy] = useState(false);
  useEffect(() => {
    if (!isGuest) return;
    api.get('/workspaces/local/collections').then(res => setHasCopy((res.data ?? []).some((c: any) => c.shareOrigin?.shortId === shortId))).catch(() => {});
  }, [isGuest, shortId]);
  const [session, setSession] = useState<Record<string, string>>(() => { try { return JSON.parse(read(shareVarsKey(shortId)) || '{}'); } catch { return {}; } });
  const [pending, setPending] = useState<{ req: any; missing: MissingVariable[] } | null>(null);
  const [reveal, setReveal] = useState<Record<string, boolean>>({});
  const codeRef = useRef<HTMLInputElement>(null);
  // Live updates (plan: public-link-live-updates §1-2). `changeBase` is the view the banner compares against: the last
  // view this browser acknowledged (after a reload) or the view before the first live change; OK clears it.
  const [changeBase, setChangeBase] = useState<{ view: SharedSummary; at?: number; live: boolean } | null>(null);
  const [showChanges, setShowChanges] = useState(false);
  const [changedAt, setChangedAt] = useState<number | null>(null);
  const [offline, setOffline] = useState(false);
  const [linkOff, setLinkOff] = useState(false);
  const [flash, setFlash] = useState<string | null>(null);
  const [, setTick] = useState(0);
  const dataRef = useRef<any>(null);
  dataRef.current = data;
  const baseRef = useRef(changeBase);
  baseRef.current = changeBase;
  const changedAtRef = useRef(changedAt);
  changedAtRef.current = changedAt;
  const poll = useRef({ timer: undefined as ReturnType<typeof setTimeout> | undefined, fails: 0, stopped: false, busy: false, last: 0, offline: false });

  const linkVars: LinkVar[] = data?.variables ?? [];
  // Servers (public-link-clarity §4): with 2 or 3 the visitor picks one (or types another address) and it sets the host
  // variable; with one, its address is the host variable's value from the link, as before.
  const servers: ShareServer[] = data?.servers ?? [];
  const hostVar: string = data?.hostVariable || 'baseUrl';
  const multi = servers.length > 1;
  const [srvChoice, setSrvChoice] = useState<{ pick?: string; other?: string }>(() => { try { return JSON.parse(read(shareServerKey(shortId)) || '{}'); } catch { return {}; } });
  const chooseServer = (next: { pick?: string; other?: string }) => setSrvChoice(prev => { const v = { ...prev, ...next }; write(shareServerKey(shortId), JSON.stringify(v)); return v; });
  const chosen = pickedServer(servers, srvChoice.pick);
  const hostValue = chosen === 'other' ? (srvChoice.other ?? '').trim() : chosen?.address;
  const effVars: LinkVar[] = servers.length ? [...linkVars.filter(v => v.key !== hostVar), { key: hostVar, value: hostValue || null, secret: false }] : linkVars;
  /** A lookup over typed values and the link's; with a server switch the host variable is the chosen server's. */
  const lookFor = (values: Record<string, string>) => {
    if (!multi || !(hostVar in values)) return makeShareLookup(values, effVars);
    const { [hostVar]: _typed, ...rest } = values;
    return makeShareLookup(rest, effVars);
  };
  const lookup = useMemo(() => lookFor(session), [session, data, srvChoice]); // eslint-disable-line react-hooks/exhaustive-deps
  const liveOkKey = `reqspace.share.${shortId}.liveOk`;
  const [liveAsk, setLiveAsk] = useState<{ req: any; values: Record<string, string>; dontAsk: boolean; blanks?: string[] } | null>(null);
  // A secret the link supplies is never shown, not even on request; a name that looks secret is masked until revealed.
  const linkSecret = (name: string) => !!linkVars.find(v => v.key === name)?.secret;
  const isSecret = (name: string) => linkSecret(name) || SECRET_NAME.test(name);
  /** For anything drawn on the page: a secret's value is shown as ••••. */
  const maskedLookup = (name: string) => { const v = lookup(name); return v && isSecret(name) ? MASK : v; };

  const requests: any[] = useMemo(() => (data?.requests ?? []).map((r: any, i: number) => ({ ...r, key: r.key ?? 'i' + i })), [data]);
  const drafts = useShareDrafts(shortId, requests);

  const clearMyValues = () => { setSession({}); write(shareVarsKey(shortId), null); };
  const setSessionValue = (name: string, value: string) => setSession(prev => {
    const next = { ...prev, [name]: value };
    if (!value) delete next[name];
    write(shareVarsKey(shortId), JSON.stringify(next));
    return next;
  });

  const authHeaders = () => { const t = read(tokenKey(shortId)); return { ...(t ? { 'x-share-token': t } : {}), ...(clientId ? { 'x-share-client': clientId } : {}) }; };

  const load = () => api.get('/share/' + shortId, { headers: authHeaders() })
    .then(res => {
      if (res.data?.requiresCode) {
        write(tokenKey(shortId), null);
        setGate({ locked: !!res.data.locked, attemptsUsed: res.data.attemptsUsed ?? 0, maxAttempts: res.data.maxAttempts ?? 3, collectionName: res.data.collectionName, sharedBy: res.data.sharedBy });
        setData(null);
      } else { setGate(null); setData(res.data); arrive(res.data, null); }
    })
    .catch(err => {
      if (err.response?.status === 404) writeSeen(shortId, null); // the link is gone: so is what this browser saw of it
      const status = err.response?.status;
      setUnreachable(!status || status >= 500);
      setError(err.response?.data?.message || 'Failed to load shared collection');
    });

  /**
   * A view arrived: on page load, compare with what this browser saw last time (state B); live, compare with the view
   * before it (state A). Changes start or grow the banner; nothing to show just refreshes the "seen" baseline.
   */
  const arrive = (view: any, prev: any) => {
    if (!view?.version) return;
    const next = summarizeView(view);
    const keep = (changed?: number) => writeSeen(shortId, { v: view.version, at: Date.now(), view: next, changedAt: changed });
    if (prev) {
      const base = baseRef.current?.view ?? summarizeView(prev);
      const d = diffSharedViews(base, next);
      const now = Date.now();
      setChangedAt(now);
      if (d.changes.length || d.collection) setChangeBase(b => (b ? { ...b, live: true } : { view: base, live: true }));
      else if (!baseRef.current) keep(now);
      return;
    }
    const seen = readSeen(shortId);
    if (seen && seen.v !== view.version) {
      const d = diffSharedViews(seen.view, next);
      if (d.changes.length || d.collection) { setChangeBase({ view: seen.view, at: seen.at, live: false }); return; }
    }
    const changed = seen?.v === view.version ? seen?.changedAt : undefined;
    setChangedAt(changed ?? null);
    keep(changed);
  };

  /** OK on the banner: the badges and removed requests go, and this view becomes the one "seen". */
  const acknowledge = () => {
    const d = dataRef.current;
    if (d?.version) writeSeen(shortId, { v: d.version, at: Date.now(), view: summarizeView(d), changedAt: changedAtRef.current ?? undefined });
    setChangeBase(null);
    setShowChanges(false);
  };

  const refresh = async () => {
    const res = await api.get('/share/' + shortId, { headers: authHeaders() });
    if (res.data?.requiresCode) { poll.current.stopped = true; await load(); return; }
    const prev = dataRef.current;
    setData(res.data);
    arrive(res.data, prev);
  };

  /** Has the sharer changed the collection? Every 30 s while the page is visible, on focus, and on "Check now". */
  const check = async () => {
    const p = poll.current;
    if (p.stopped || p.busy) return;
    p.busy = true;
    p.last = Date.now();
    clearTimeout(p.timer);
    let delay = 30_000;
    const failed = (dropped: boolean) => {
      p.fails++;
      // One missed poll is a blip; the second one in a row (30 s later or more) is a dropped connection.
      if (dropped && p.fails >= 2) { p.offline = true; setOffline(true); }
      delay = Math.min(30_000 * 2 ** (p.fails - 1), 300_000);
    };
    try {
      // fetch, not the api client: a dropped connection while polling is not an app fault to report.
      const r = await fetch(`/api/share/${encodeURIComponent(shortId)}/version`, { headers: authHeaders(), cache: 'no-store', credentials: 'omit' });
      if (r.status === 404) { p.stopped = true; setOffline(false); setLinkOff(true); writeSeen(shortId, null); return; }
      if (r.status === 403) { p.stopped = true; await load(); return; }
      if (!r.ok) { failed(false); return; }
      const { v, pollAfterMs } = await r.json();
      if (p.offline) {
        p.offline = false;
        setOffline(false);
        useToastStore.getState().addToast('info', 'This page gets updates again.', undefined, 'Back online');
      }
      p.fails = 0;
      delay = Number(pollAfterMs) || 30_000;
      if (v !== dataRef.current?.version) await refresh();
    } catch {
      failed(true);
    } finally {
      p.busy = false;
      if (!p.stopped) p.timer = setTimeout(() => { if (document.visibilityState !== 'hidden') check(); }, delay);
    }
  };

  useEffect(() => { load(); }, [shortId]); // eslint-disable-line react-hooks/exhaustive-deps
  const live = !!data?.version;
  useEffect(() => {
    if (!live) return;
    const p = poll.current;
    p.stopped = false;
    p.timer = setTimeout(() => { if (document.visibilityState !== 'hidden') check(); }, 30_000);
    // Back to the tab: check at once (a hidden tab does not poll), but not more than every 5 s.
    const wake = () => { if (document.visibilityState === 'visible' && Date.now() - p.last > 5_000) check(); };
    document.addEventListener('visibilitychange', wake);
    window.addEventListener('focus', wake);
    const minute = setInterval(() => setTick(t => t + 1), 60_000); // "Updated 5 minutes ago" moves on
    return () => { p.stopped = true; clearTimeout(p.timer); clearInterval(minute); document.removeEventListener('visibilitychange', wake); window.removeEventListener('focus', wake); };
  }, [live, shortId]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (gate && !gate.locked) codeRef.current?.focus(); }, [gate?.locked]); // eslint-disable-line react-hooks/exhaustive-deps

  const unlock = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!code.trim() || unlocking) return;
    setUnlocking(true);
    try {
      const res = await api.post('/share/' + shortId + '/unlock', { code: code.trim() }, { headers: authHeaders() });
      rememberShareAccess(shortId, res.data.token);
      setCode('');
      (document.activeElement as HTMLElement | null)?.blur?.();
      await load();
    } catch (err: any) {
      const d = err.response?.data;
      // The numbers come from the server, so a reload shows the same count.
      if (d && typeof d.attemptsUsed === 'number') setGate(g => ({ locked: !!d.locked, attemptsUsed: d.attemptsUsed, maxAttempts: d.maxAttempts ?? 3, wrong: !d.locked, wait: d.blocked ? d.message : undefined, collectionName: g?.collectionName, sharedBy: g?.sharedBy }));
      else setError(d?.message || 'Could not check the code');
      setCode('');
    }
    setUnlocking(false);
  };

  /**
   * A copy made each server an environment: the one chosen here (the default after "Other address") becomes the active
   * one. Answers "2 environments: Test and Production" for the toast, or '' when the link has no servers.
   */
  const activateServerEnv = (workspaceId: string, envs: { id?: string; _id?: string; name: string }[] | undefined): string => {
    if (!Array.isArray(envs) || !envs.length) return '';
    const want = chosen && chosen !== 'other' ? chosen.name : (servers.find(x => x.default) ?? servers[0])?.name;
    const env = envs.find(e => e.name === want) ?? envs[0];
    rememberActiveEnvironment(workspaceId, String(env.id ?? env._id));
    return `${envs.length} environment${envs.length === 1 ? '' : 's'}: ${listNames(envs.map(e => e.name))}`;
  };

  // A signed-in viewer can take a copy into the workspace they are working in.
  const forkToWorkspace = async () => {
    if (!activeWorkspace) return;
    setForking(true);
    try {
      const res = await api.post('/share/' + shortId + '/fork', { workspaceId: activeWorkspace._id }, { headers: authHeaders() });
      // A fork is a snapshot (option A): only the user who forked it is reminded where it came from (this browser).
      if (res.data?.collectionId) rememberFork(String(res.data.collectionId), { shortId, sharedBy: data?.sharedBy ?? null, at: new Date().toISOString() });
      const envs = activateServerEnv(activeWorkspace._id, res.data?.environments);
      useToastStore.getState().addToast('success', `${envs ? `${data.collection.name} is in ${activeWorkspace.name}, with ${envs}. ` : ''}It won’t get later updates from this link.`, undefined, `Snapshot saved to ${activeWorkspace.name}`);
      navigate('/');
    } catch (err: any) {
      useToastStore.getState().addToast('error', err.response?.data?.message || 'The copy could not be saved.');
    }
    setForking(false);
  };

  // A guest copies what the page shows into the Local workspace, through the local backend (no server call). The copy
  // remembers the link and offers its later changes (public-link-clarity §3, option B).
  const saveToLocal = async () => {
    setForking(true);
    try {
      const have = findSyncedCopy((await api.get('/workspaces/local/collections')).data ?? [], shortId);
      if (have) {
        setHasCopy(true);
        useToastStore.getState().addToast('info', `You already have a synced copy of ${data.collection.name} in your Local workspace.`, undefined, 'Already saved');
        navigate('/');
        setForking(false);
        return;
      }
      const res = await api.post('/workspaces/local/share-copy', { view: { ...data, requests }, origin: { shortId } });
      setHasCopy(true);
      const envs = activateServerEnv(res.data?.workspaceId || 'local', res.data?.environments);
      useToastStore.getState().addToast('success', `${data.collection.name} is in your Local workspace${envs ? `, with ${envs},` : ''} and will get ${data.sharedBy ? `${data.sharedBy}’s updates` : 'the updates from this link'} when you choose.`, undefined, 'Synced copy saved');
      navigate('/');
    } catch {
      useToastStore.getState().addToast('error', 'The copy could not be saved in this browser.');
    }
    setForking(false);
  };

  const send = async (req: any, values: Record<string, string>, blanks: string[] = []) => {
    const index = req.key as string;
    const look = withBlanks(lookFor(values), blanks);
    const shown = (name: string) => { const v = look(name); return v && isSecret(name) ? MASK : v; };
    setRowNotes(n => { const { [index]: _gone, ...rest } = n; return rest; });
    const host = emptyHostVariable(req.url, look);
    if (host) {
      setRowNotes(n => ({ ...n, [index]: { kind: 'block', text: multi && host === hostVar ? 'Nothing was sent: type the address under Server, Other address.' : `Nothing was sent: {{${host}}} is empty and it is part of the host. Fill it in under Variables.` } }));
      return;
    }
    const target = substituteVars(req.url, look);
    const shownTarget = substituteVars(req.url, shown); // what the messages quote: a secret never appears in them
    // EXPLORE-R3-EMPTYURL: the URL normalizer throws for an empty URL or another protocol; say it on the row.
    try { normalizeRequestUrl(target); } catch (e: any) {
      const text = e?.code === 'EMPTY_URL' ? `Nothing was sent: this request has no URL. Ask ${data?.sharedBy || 'the person who shared this link'} to add one, or type one in this tab.` : `Nothing was sent: ${e?.message ?? 'the URL is not valid'}.`;
      setRowNotes(n => ({ ...n, [index]: { kind: 'block', text } }));
      return;
    }
    // The URL parser turns a bare number such as 828618 into an IP address, so judge the host as written.
    const rawHost = normalizeRequestUrl(target).replace(/^[a-z][a-z0-9+.-]*:\/\//i, '').replace(/^[^@/]*@/, '').split(/[/?#]/)[0].replace(/:\d+$/, '');
    const hostName = (() => { try { return new URL(normalizeRequestUrl(target)).hostname; } catch { return ''; } })();
    if (!(hostName && !/^\d+$/.test(rawHost) && (hostName === 'localhost' || hostName.includes('.') || hostName.includes(':')))) {
      const culprits = varsInHost(req.url).map(v => `{{${v}}}`).join(', ') || 'the URL';
      setRowNotes(n => ({ ...n, [index]: { kind: 'block', text: `Nothing was sent: “${shownTarget}” is not a web address. Check ${culprits} under Variables. It should look like https://api.example.com.` } }));
      return;
    }
    setExecuting(index);
    try {
      const { wsseNote, ...outgoing } = buildShareSend(req, look);
      const response = await sendRequest(outgoing);
      setResults(prev => ({ ...prev, [index]: wsseNote ? { ...response, wsseNote } : response }));
    } catch (err: any) {
      if ((err as any).code === EXTENSION_NOT_INSTALLED_ERROR) {
        setShowDownloadModal(true);
      } else if (!err?.response && privateTargetNotice(target, pageHost())) {
        // No answer from the visitor's own computer or network (refused, unreachable, blocked): say whose machine it is.
        const where = privateTargetNotice(target, pageHost()) === 'loopback' ? 'on your computer' : 'on your network';
        const v = varsInHost(req.url)[0];
        const who = data?.sharedBy || 'the person who shared this link';
        const onServer = multi && v === hostVar;
        setRowNotes(n => ({ ...n, [index]: { kind: 'block', changeVar: onServer ? undefined : v, text: `Nothing answered at ${hostPort(shownTarget)} ${where}. Is this API running there? ${onServer ? 'Or choose another server above.' : v ? `If it runs somewhere else, put its address in ${v} under Variables.` : `If you don’t run it yourself, ask ${who} for the API’s address.`}` } }));
      } else if (looksLikeCors(err)) {
        setRowNotes(n => ({ ...n, [index]: { kind: 'cors', text: `Couldn't get a response from ${hostName ? new URL(normalizeRequestUrl(shownTarget)).origin : shownTarget}. Either the server can't be reached from your browser, or it doesn't accept requests from other sites (CORS). The browser extension or the desktop app avoids the second problem.` } }));
      } else {
        setResults(prev => ({ ...prev, [index]: err.response?.data || err.message }));
      }
    }
    setExecuting(null);
  };

  /** Sends the request as edited in this tab; a name it uses that has no value yet is asked for first. */
  const run = (orig: any) => {
    const req = drafts.effective(orig);
    const rows: MissingVariable[] = usedIn(req)
      .filter(({ name }) => !(multi && name === hostVar)) // the server switch sets it
      .filter(({ name }) => !(linkSecret(name) && lookup(name) && !session[name])) // supplied by the link and hidden: nothing to ask or show
      .map(({ name, fields }) => {
        const value = lookup(name) ?? '';
        return { name, usedIn: fields, value, from: session[name] ? 'you' as const : 'link' as const };
      }).sort((a, b) => Number(!!a.value) - Number(!!b.value));
    if (rows.some(r => !r.value)) { setPending({ req, missing: rows }); return; }
    go(req, session);
  };
  /** Sends, but asks first before a request that can change data goes to a live server (unless told not to in this tab). */
  const go = (req: any, values: Record<string, string>, blanks: string[] = []) => {
    if (multi && needsLiveConfirm(req, chosen, hostVar) && !read(liveOkKey)) { setLiveAsk({ req, values, dontAsk: false, blanks }); return; }
    send(req, values, blanks);
  };

  const resetOne = (req: any) => {
    const prev = drafts.reset(req);
    if (prev) useToastStore.getState().addToast('info', `“${req.name}” reset to the original`, { label: 'Undo', run: () => drafts.restore(req, prev) });
  };
  const resetAll = async () => {
    const n = drafts.editedCount;
    if (!await customConfirm('Reset all requests?', `Your edits to ${n} request${n === 1 ? '' : 's'} in this tab will be lost. Variable values you typed are kept.`, 'Reset all')) return;
    drafts.resetAll();
  };
  const focusVar = (name: string, select = false) => {
    const card = Array.from(document.querySelectorAll<HTMLElement>('[data-var-name]')).find(el => el.dataset.varName === name);
    card?.scrollIntoView?.({ block: 'center' });
    const input = card?.querySelector<HTMLInputElement>('input');
    input?.focus();
    if (select) input?.select();
  };
  const goToRequest = (key: string) => {
    document.querySelector<HTMLElement>(`[data-share-key="${CSS.escape(key)}"]`)?.scrollIntoView?.({ block: 'center' });
    setFlash(key);
    setTimeout(() => setFlash(f => (f === key ? null : f)), 1500);
  };

  if (error) {
    return (
      <div className="flex h-screen items-center justify-center bg-surface">
        <div className="bg-background p-8 rounded-lg shadow-md w-96 max-w-[calc(100vw-2rem)] border border-border text-center">
          <div className="flex flex-col items-center mb-4">
            <img src="/reqspace-logo.jpg" alt="reqSpace logo" className="h-16 w-16 rounded-xl object-cover border border-border shadow-sm mb-3" />
            <h1 className="text-2xl font-bold text-balance">{unreachable ? 'Could not load this link' : 'This link no longer works'}</h1>
          </div>
          <p data-testid="shared-collection-error" data-reason={error} role="alert" className="text-text-muted mb-6 break-words">{unreachable ? 'Check your connection and try again.' : 'It may have expired, or the person who shared it turned it off. Ask them for a new link.'}</p>
          {unreachable && <button type="button" data-testid="shared-retry" onClick={() => { setError(''); void load(); }} className="mb-3 w-full bg-primary-strong text-white px-4 py-2 pointer-coarse:min-h-11 rounded text-sm font-medium focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-offset-2">Try again</button>}
          {isAuthenticated && <Link to="/" className="inline-block py-2 text-primary-strong dark:text-primary hover:underline focus-visible:ring-2 focus-visible:ring-focus rounded">Open reqSpace</Link>}
        </div>
      </div>
    );
  }

  if (gate) {
    const left = Math.max(0, gate.maxAttempts - gate.attemptsUsed);
    const last = !gate.locked && !gate.wait && left === 1;
    const tries = `${left} ${left === 1 ? 'try' : 'tries'} left`;
    // Counted for this browser only (a wrong code from someone else never costs this visitor a try).
    const status = gate.locked
      ? 'This link is locked after too many wrong codes. Ask the person who shared it.'
      : gate.wait ? gate.wait
      : gate.wrong ? `Wrong code. ${tries}.`
      : gate.attemptsUsed > 0 ? `${tries}.` : '';
    return (
      <div className="flex h-screen items-center justify-center bg-surface p-4">
        <form onSubmit={unlock} data-testid="share-code-gate" className="bg-background p-8 rounded-lg shadow-md w-96 max-w-full border border-border">
          <div className="flex flex-col items-center mb-4 text-center">
            <Lock size={28} className="text-text-muted mb-2" aria-hidden="true" />
            <h1 className="text-xl font-bold text-balance">{gate.locked ? 'This link is locked' : 'Enter the access code'}</h1>
            {gate.collectionName && <p data-testid="share-code-owner" dir="auto" className="mt-1 text-sm text-text-muted break-words">{gate.sharedBy ? `${gate.sharedBy} shared “${gate.collectionName}” with you.` : `“${gate.collectionName}” was shared with you.`}</p>}
          </div>
          <p data-testid="share-code-status" role="status" aria-live="polite" className={'text-sm ' + (status ? 'mb-3 ' : '') + (gate.wrong || gate.locked ? 'text-delete' : 'text-text-muted')}>{status}</p>
          {last && <p data-testid="share-code-warning" role="alert" className="text-sm font-medium text-delete mb-3 flex gap-2"><TriangleAlert size={16} className="shrink-0 mt-0.5" aria-hidden="true" />Last try. Another wrong code makes this network wait before it can try again.</p>}
          {!gate.locked && (
            <>
              <label htmlFor="share-code" className="block text-sm font-medium mb-1">Access code</label>
              <input ref={codeRef} id="share-code" data-testid="share-code-input" value={code} onChange={e => setCode(e.target.value)} autoComplete="off" spellCheck={false} inputMode="text"
                className="w-full p-2 pointer-coarse:min-h-11 border border-border rounded bg-surface text-text font-mono tracking-widest outline-none focus-visible:ring-2 focus-visible:ring-focus" />
              <button type="submit" data-testid="share-code-submit" disabled={unlocking || !code.trim()} className="mt-4 w-full bg-primary-strong text-white px-4 py-2 pointer-coarse:min-h-11 rounded text-sm font-medium disabled:opacity-50 focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-offset-2">
                {unlocking ? 'Checking…' : 'Open'}
              </button>
            </>
          )}
        </form>
      </div>
    );
  }

  if (!data) {
    return <div role="status" className="flex h-screen items-center justify-center bg-background text-text-muted">Loading shared collection…</div>;
  }

  const byOrder = (a: { order?: number }, b: { order?: number }) => (a.order ?? 0) - (b.order ?? 0);
  const folders: { key: number; name: string; parent: number | null; order?: number; description?: string }[] = data.folders ?? [];

  // The panel lists the link's variables, then any name the requests need, as edited in this tab, that nobody provided.
  const neededNames = [...new Set(requests.flatMap(r => usedIn(drafts.effective(r)).map(u => u.name)))];
  // With a server switch the host variable is chosen there, not under Variables.
  const panelNames = [...effVars.map(v => v.key), ...neededNames.filter(u => !effVars.some(v => v.key === u))].filter(n => !(multi && n === hostVar));
  const toFill = panelNames.filter(n => !lookup(n) && !effVars.find(v => v.key === n)?.notShared).length;

  const who = data.sharedBy as string | null;
  // What the sharer changed since the banner's base view; badges stay on the requests until OK.
  const diff = changeBase ? diffSharedViews(changeBase.view, summarizeView(data)) : null;
  const badges = new Map<string, ShareChange[]>();
  for (const c of diff?.changes ?? []) badges.set(c.key, [...(badges.get(c.key) ?? []), c]);
  const removed = (diff?.changes ?? []).filter(c => c.kind === 'removed').map(c => ({ key: c.key, ...changeBase!.view.items[c.key] }));
  const keptEdits = (diff?.changes ?? []).filter(c => c.kind !== 'added' && drafts.hasEdit(c.key)).map(c => c.name).filter((n, i, a) => a.indexOf(n) === i);

  // One note for every request that goes to the visitor's own computer or network (after variables, as edited here).
  const targets = requests.map(r => { const e = drafts.effective(r); const url = substituteVars(e.url, lookup); return { key: r.key as string, raw: e.url as string, url, kind: privateTargetNotice(url, pageHost()) }; });
  const localRows = targets.filter(t => t.kind);
  const localKind = localRows.some(t => t.kind === 'loopback') ? 'loopback' : 'private';
  // The address the note quotes: a request whose host is a variable first, since the visitor can change that one.
  const localFirst = localRows.find(t => t.kind === localKind && varsInHost(t.raw).length) ?? localRows.find(t => t.kind === localKind);
  const localVar = localFirst ? varsInHost(localFirst.raw)[0] : undefined;
  const kindOf = new Map(targets.map(t => [t.key, t.kind]));
  // With a server switch, the note is about the chosen server, and the next step is another server, not Variables.
  const onServer = multi && !!localVar && localVar === hostVar;
  const localServer = onServer && chosen !== 'other' ? chosen : null;
  const altServer = localServer ? servers.find(x => x !== localServer && !privateTargetNotice(x.address, pageHost())) : undefined;

  const renderRequest = (orig: any) => {
    const key: string = orig.key;
    const req = drafts.effective(orig);
    const edited = drafts.isEdited(orig);
    const open = !!openCards[key];
    const toggle = () => setOpenCards(o => ({ ...o, [key]: !o[key] }));
    const shownUrl = substituteVars(req.url, maskedLookup);
    const chips = splitVarChips(req.url);
    const note = rowNotes[key];
    const used = usedIn(req).map(({ name }) => ({ name, state: session[name] ? 'you' as const : lookup(name) ? 'link' as const : 'fill' as const }));
    const kind = kindOf.get(key);
    return (
      <div key={key} data-testid="shared-request-row" data-share-key={key} className={'border border-border rounded-lg bg-surface overflow-hidden transition-shadow' + (flash === key ? ' ring-2 ring-focus' : '')}>
        {/* Only a row with a result needs the divider: otherwise it doubled the card's own bottom edge (UX-026). */}
        <div className={'p-4 flex items-center justify-between bg-background' + (results[key] || note || open ? ' border-b border-border' : '')}>
          <div className="flex flex-1 items-center gap-3 min-w-0">
            {/* One button: chevron, method and name open the editor. Below sm the URL goes under it (UX-024). */}
            <div className="flex flex-1 flex-col sm:flex-row sm:items-center gap-0.5 sm:gap-3 min-w-0">
              <button type="button" data-testid="shared-request-edit-toggle" aria-expanded={open} aria-label={`${open ? 'Close' : 'Edit'} ${req.name}`} title={open ? 'Close the editor' : 'Edit this request'} onClick={toggle}
                className="flex items-center gap-3 min-w-0 sm:shrink-0 sm:max-w-[65%] text-left py-0.5 pointer-coarse:min-h-11 rounded hover:bg-hover focus-visible:ring-2 focus-visible:ring-focus">
                <span className="shrink-0 text-text-muted -mr-1">{open ? <ChevronDown size={16} aria-hidden="true" /> : <ChevronRight size={16} aria-hidden="true" />}</span>
                <span className={'text-xs font-bold px-2 py-1 rounded shrink-0 ' + (METHOD_STYLE[req.method] ?? 'bg-text-muted/20 text-text-muted')}>{req.method}</span>
                <span data-testid="shared-request-name" dir="auto" title={req.name} className="font-medium truncate">{req.name}</span>
              </button>
              {edited && <Badge tone="info" data-testid="shared-request-edited-badge" title="Your changes stay in this browser tab. The shared original is not changed." className="shrink-0 self-start sm:self-auto">Edited</Badge>}
              {multi && !!req.url?.trim() && leadingVariable(req.url) !== hostVar && <Badge data-testid="shared-fixed-tag" title="This request doesn’t change with the server you choose." className="shrink-0 self-start sm:self-auto">Same on every server</Badge>}
              {kind && <Badge data-testid="shared-target-tag" data-kind={kind} title={TARGET_TAG[kind].title} className="shrink-0 self-start sm:self-auto gap-1"><Info size={12} aria-hidden="true" />{TARGET_TAG[kind].label}</Badge>}
              {(badges.get(key) ?? []).map(c => <Badge key={c.kind} tone="info" data-testid="shared-change-badge" data-kind={c.kind} className="shrink-0 self-start sm:self-auto">{changeBadge(c)}</Badge>)}
              <span data-testid="shared-request-url" title={shownUrl} className="text-text-muted text-sm font-mono truncate sm:flex-1 sm:min-w-0">
                {chips.map((c, i) => c.type === 'text' ? <span key={i}>{c.value}</span> : (
                  <span key={i} data-testid="shared-var-chip" data-resolved={lookup(c.value) ? 'yes' : 'no'}
                    className={'px-1 rounded ' + (lookup(c.value) ? 'bg-primary/10 text-text' : 'bg-delete/10 text-delete')}>{`{{${c.value}}}`}</span>
                ))}
              </span>
            </div>
          </div>
          <button
            data-testid="shared-request-run-btn"
            aria-label={`Send ${req.name}`}
            onClick={() => run(orig)}
            disabled={executing === key}
            className="inline-flex items-center gap-1.5 bg-primary-strong text-white p-2 pointer-coarse:p-3 rounded hover:bg-primary-strong-hover disabled:opacity-50 shrink-0 ml-3 focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-offset-2"
          >
            <Play size={16} aria-hidden="true" /><span className="text-sm font-medium">Send</span>
          </button>
        </div>

        {!open && !!req.description?.trim() && <p data-testid="shared-request-description-line" dir="auto" title={firstLine(req.description)} className="px-4 py-2 text-sm text-text-muted truncate border-b border-border">{firstLine(req.description)}</p>}
        {!open && <RequestSummary req={req} />}

        {open && <Markdown text={req.description} testId="shared-request-description" className="px-4 py-3 text-sm border-b border-border" />}

        {open && (
          <SharedRequestEditor
            draft={drafts.draftOf(orig)}
            authFrom={orig.authFrom}
            changed={drafts.sectionsChanged(orig)}
            edited={edited}
            stale={drafts.isStale(orig)}
            used={used}
            linkSecret={linkSecret}
            sending={executing === key}
            resolvedLookup={lookup}
            onChange={d => drafts.save(orig, d)}
            onSend={() => run(orig)}
            onReset={() => resetOne(orig)}
            onKeepMine={() => drafts.keepMine(orig)}
            onUseNew={() => drafts.reset(orig)}
            onFocusVar={focusVar}
            sharedBy={who}
          />
        )}

        {chips.some(c => c.type === 'var') && (
          <div className="px-4 py-2 text-xs space-y-1 border-b border-border">
            <div data-testid="shared-resolved-url" className="font-mono break-all text-text-muted"><span className="font-sans font-medium text-text">Will send to: </span>{shownUrl}</div>
          </div>
        )}

        {note && (
          <div data-testid={note.kind === 'cors' ? 'shared-cors-note' : 'shared-block-note'} role="alert" className="px-4 py-3 text-sm text-delete bg-delete/5 space-y-2">
            <p>{note.text}</p>
            {note.changeVar && <button type="button" data-testid="shared-note-change-var" onClick={() => focusVar(note.changeVar!, true)} className="px-3 py-1.5 pointer-coarse:min-h-11 border border-border rounded bg-background text-text hover:bg-hover focus-visible:ring-2 focus-visible:ring-focus">Change {note.changeVar}</button>}
            {note.kind === 'cors' && (
              <div className="flex flex-wrap gap-2 text-text">
                <button type="button" onClick={() => setShowDownloadModal(true)} className="px-3 py-1.5 pointer-coarse:min-h-11 border border-border rounded bg-background hover:bg-hover focus-visible:ring-2 focus-visible:ring-focus">Use the browser extension or desktop app</button>
                {isAuthenticated && activeWorkspace
                  ? <button type="button" onClick={forkToWorkspace} disabled={forking} title="A one-time copy of the shared version, not your edits." className="px-3 py-1.5 pointer-coarse:min-h-11 border border-border rounded bg-background hover:bg-hover focus-visible:ring-2 focus-visible:ring-focus">Save a copy to my workspace</button>
                  : isGuest
                    ? <button type="button" onClick={saveToLocal} disabled={forking} className="px-3 py-1.5 pointer-coarse:min-h-11 border border-border rounded bg-background hover:bg-hover focus-visible:ring-2 focus-visible:ring-focus">Save a synced copy</button>
                    : <Link to="/login" className="px-3 py-1.5 pointer-coarse:min-h-11 border border-border rounded bg-background hover:bg-hover focus-visible:ring-2 focus-visible:ring-focus">Sign in to save a copy</Link>}
              </div>
            )}
          </div>
        )}

        {results[key] && (
          <div className="p-4 bg-surface" aria-live="polite">
            <ResponseView result={results[key]} />
          </div>
        )}

        <SharedSnapshots shortId={shortId} snapshots={orig.snapshots ?? []} headers={authHeaders()} />
      </div>
    );
  };

  // Same order as the sidebar tree: at each level the folders first, then the
  // requests, each by their manual order; nested folders are indented (UX-023).
  const renderLevel = (parent: number | null, depth: number): ReactNode => {
    const subFolders = folders.filter(f => (f.parent ?? null) === parent).sort(byOrder);
    const reqs = requests
      .filter((req: any) => (req.folder ?? null) === parent)
      .sort(byOrder);
    return (
      <>
        {subFolders.map(f => (
          <section key={'f' + f.key} data-testid="shared-folder" data-depth={depth} aria-label={f.name}>
            <h2 data-testid="shared-folder-name" className="flex items-center gap-2 text-sm font-semibold text-text mb-3 min-w-0 break-words">
              <FolderIcon size={16} className="text-text-muted shrink-0" aria-hidden="true" />
              {f.name}
            </h2>
            <Markdown text={f.description} testId="shared-folder-description" className="-mt-2 mb-3" />
            <div className="space-y-4 ml-1 sm:ml-2 pl-3 sm:pl-4 border-l border-border">{renderLevel(f.key, depth + 1)}</div>
          </section>
        ))}
        {reqs.map((req: any) => renderRequest(req))}
        {removed.filter(g => (folders.some(f => f.key === g.folder) ? g.folder : null) === parent).map(g => (
          <div key={'gone' + g.key} data-testid="shared-request-row" data-removed="true" data-share-key={g.key} className={'border border-border rounded-lg bg-surface overflow-hidden opacity-60' + (flash === g.key ? ' ring-2 ring-focus' : '')}>
            <div className="p-4 flex items-center justify-between bg-background gap-3">
              <div className="flex flex-1 items-center gap-3 min-w-0">
                <span className={'text-xs font-bold px-2 py-1 rounded shrink-0 ' + (METHOD_STYLE[g.method] ?? 'bg-text-muted/20 text-text-muted')}>{g.method}</span>
                <span data-testid="shared-request-name" dir="auto" className="font-medium truncate line-through">{g.name}</span>
                <Badge tone="info" data-testid="shared-change-badge" data-kind="removed" className="shrink-0">Removed</Badge>
                <span className="text-text-muted text-sm font-mono truncate min-w-0">{g.url}</span>
              </div>
              <button data-testid="shared-request-run-btn" disabled aria-label={`Send ${g.name}`} className="inline-flex items-center gap-1.5 bg-primary-strong text-white p-2 rounded opacity-50 shrink-0"><Play size={16} aria-hidden="true" /><span className="text-sm font-medium">Send</span></button>
            </div>
            <p data-testid="shared-removed-note" className="px-4 py-2 text-xs text-text-muted border-t border-border">{who || 'The person who shared this link'} removed this request. It goes away when you click OK above.</p>
          </div>
        ))}
      </>
    );
  };

  return (
    <div className="min-h-screen bg-background text-text p-4 sm:p-8">
      <div className="max-w-4xl mx-auto">
        {(diff || offline || linkOff) && (
          <div className={'mb-4 space-y-2 z-10 ' + (showChanges ? '' : 'sticky top-0')}>
            {linkOff && (
              <div data-testid="share-link-off" role="alert" className="rounded border border-warning bg-warning-subtle text-warning px-3 py-2 text-sm">
                <p className="font-medium">{who ? `${who} turned off this link` : 'This link was turned off'}</p>
                <p>This page stays open until you close it, but it won’t get updates and the link won’t open again.</p>
              </div>
            )}
            {offline && !linkOff && (
              <div data-testid="share-offline" role="status" className="rounded border border-warning bg-warning-subtle text-warning px-3 py-2 text-sm flex flex-wrap items-center gap-2">
                <WifiOff size={16} className="shrink-0" aria-hidden="true" />
                <div className="flex-1 min-w-48">
                  <p className="font-medium">Not getting updates right now</p>
                  <p>The connection dropped. Changes {who || 'the person who shared this link'} makes will show here when it’s back.</p>
                </div>
                <button type="button" data-testid="share-check-now" onClick={() => { poll.current.last = 0; check(); }} className="ml-auto px-3 py-1.5 pointer-coarse:min-h-11 border border-border rounded bg-background text-text hover:bg-hover focus-visible:ring-2 focus-visible:ring-focus">Check now</button>
              </div>
            )}
            {diff && (
              <div data-testid="share-update-banner" role="status" aria-live="polite" className="rounded border border-info/40 bg-info-subtle px-3 py-2 text-sm text-text">
                <div className="flex flex-wrap items-center gap-2">
                  <div className="flex-1 min-w-48">
                    <p data-testid="share-update-title" className="font-medium">{changeBase!.live
                      ? `${who || 'The person who shared this link'} updated this collection just now`
                      : `Changed since you last opened this page (${lastOpenedText(changeBase!.at ?? Date.now())})`}</p>
                    <p data-testid="share-update-summary">{[changeCounts(diff.changes), diff.collection ? 'The collection’s name or description changed.' : '', keptEdits.length ? `Your edits to ${keptEdits.join(', ')} are kept.` : ''].filter(Boolean).join(' ')}</p>
                  </div>
                  <div className="ml-auto flex gap-2">
                    {diff.changes.length > 0 && <button type="button" data-testid="share-show-changes" aria-expanded={showChanges} onClick={() => setShowChanges(v => !v)} className="px-3 py-1.5 pointer-coarse:min-h-11 border border-border rounded bg-background text-text hover:bg-hover focus-visible:ring-2 focus-visible:ring-focus">{showChanges ? 'Hide changes' : 'Show what changed'}</button>}
                    <button type="button" data-testid="share-changes-ok" onClick={acknowledge} className="px-3 py-1.5 pointer-coarse:min-h-11 border border-border rounded bg-background text-text hover:bg-hover focus-visible:ring-2 focus-visible:ring-focus">OK</button>
                  </div>
                </div>
                {hasCopy && <p data-testid="share-copy-line" className="mt-1 text-text-muted">Your synced copy in Local workspace offers these changes too: open it and choose Get updates.</p>}
                {showChanges && (
                  <ul data-testid="share-change-list" className="mt-2 space-y-1">
                    {diff.changes.map(c => (
                      <li key={c.kind + c.key}><button type="button" data-testid="share-change-item" dir="auto" onClick={() => goToRequest(c.key)} className="pointer-coarse:min-h-11 underline text-left hover:text-primary-strong">{changeLine(c)}</button></li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </div>
        )}
        <div className="mb-6">
          <h1 data-testid="shared-collection-name" dir="auto" className="text-2xl font-bold mb-1 break-words">{data.collection.name}</h1>
          <p data-testid="share-meta" className="text-sm text-text-muted">
            {who ? <>Shared by {who} · </> : 'Shared · '}{changedAt && <><span data-testid="share-updated">Updated {agoText(changedAt)}</span> · </>}link expires {whenText(data.expiresAt)}
          </p>
          <p data-testid="share-scope-line" className="text-sm text-text-muted">Shared link. Your changes stay in this tab; the original is not changed.</p>
          {drafts.editedCount > 0 && (
            <p data-testid="share-edits-summary" role="status" className="mt-2 text-sm text-text-muted">
              {drafts.editedCount} request{drafts.editedCount === 1 ? '' : 's'} edited in this tab · <button type="button" data-testid="share-reset-all" onClick={resetAll} className="pointer-coarse:min-h-11 underline text-text hover:text-primary-strong">Reset all</button>
            </p>
          )}
          {data.note && <p data-testid="share-note" className="mt-2 border-l-4 border-primary pl-3 text-sm break-words">{data.note}</p>}
          <Markdown text={data.collection.description} testId="share-description" className="mt-2" />
          {isAuthenticated && activeWorkspace && (
            <button
              data-testid="share-page-fork"
              onClick={forkToWorkspace}
              disabled={forking}
              title="A one-time copy of the shared version, not your edits."
              className="mt-3 inline-flex items-center gap-2 bg-primary-strong text-white px-3 py-1.5 pointer-coarse:min-h-11 rounded text-sm font-medium hover:bg-primary-strong-hover disabled:opacity-50 focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-offset-2"
            >
              <GitFork size={16} aria-hidden="true" /> Save a copy to my workspace
            </button>
          )}
          {isGuest && (
            <button
              data-testid="share-page-save-local"
              onClick={saveToLocal}
              disabled={forking}
              title="Saves the shared version in this browser, not your edits. It gets the sharer’s updates when you choose."
              className="mt-3 inline-flex items-center gap-2 bg-primary-strong text-white px-3 py-1.5 pointer-coarse:min-h-11 rounded text-sm font-medium hover:bg-primary-strong-hover disabled:opacity-50 focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-offset-2"
            >
              <GitFork size={16} aria-hidden="true" /> Save a synced copy
            </button>
          )}
          {(isGuest || (isAuthenticated && activeWorkspace)) && (
            <p data-testid="share-copy-help" className="mt-1 text-xs text-text-muted">{isGuest
              ? `Saved in this browser. It gets ${who ? `${who}’s` : 'this link’s'} updates when you choose. Your own edits to it are kept.`
              : `A one-time copy: it won’t change when ${who || 'the person who shared it'} edits this link. This link always shows the latest version.`}{multi && ` ${listNames(servers.map(x => x.name))} come with it as environments.`}</p>
          )}
        </div>

        {panelNames.length > 0 && (
          <fieldset data-testid="share-variables-panel" className="mb-6 border border-border rounded-lg p-3 bg-surface">
            <legend className="px-1 text-sm font-semibold" aria-live="polite" data-testid="share-variables-heading">Variables · {toFill ? `${toFill} to fill in` : 'all set'}</legend>
            <p className="text-xs text-text-muted mb-2">Values from the link are filled in. Fill in the empty ones. What you type stays in this browser tab and is never sent to reqSpace.
              {Object.keys(session).length > 0 && <button type="button" data-testid="share-vars-clear" onClick={clearMyValues} className="ml-2 pointer-coarse:min-h-11 underline text-text hover:text-primary-strong">Clear my values</button>}</p>
            <div className="grid gap-2 sm:grid-cols-2">
              {panelNames.map(name => {
                const lv = effVars.find(v => v.key === name);
                const secret = isSecret(name);
                const shown = reveal[name] || !secret;
                // A secret the link supplies is used but never shown: there is nothing to reveal .
                const hiddenByLink = !!lv?.secret && !!lv.value && !session[name];
                return (
                  <div key={name} data-testid="share-var-card" data-var-name={name} className="flex flex-col gap-1">
                    <label htmlFor={`sv-${name}`} className="text-xs font-mono" translate="no">{name}<span className="font-sans text-text-muted">{session[name] ? ' · your value' : lv?.value ? ' · from the link' : ''}</span>{!lookup(name) && !lv?.notShared && <span className="font-sans text-delete"> · fill in</span>}</label>
                    {lv?.notShared ? (
                      <div data-testid="share-var-not-shared" data-name={name} title="Files are not included in share links." className="flex-1 p-2 pointer-coarse:min-h-11 border border-border rounded bg-surface text-sm text-text-muted">{`${lv.file?.name ?? ''} · ${formatFileSize(lv.file?.size ?? 0)} · Not shared`}</div>
                    ) : hiddenByLink ? (
                      <div className="flex gap-1">
                        <div data-testid="share-var-link-secret" data-name={name} className="flex-1 p-2 pointer-coarse:min-h-11 border border-border rounded bg-surface text-sm text-text-muted">Set by the link · hidden</div>
                      </div>
                    ) : (
                    <div className="flex gap-1">
                      <input id={`sv-${name}`} data-testid={`share-var-input-${name}`} type={shown ? 'text' : 'password'} autoComplete="off" data-1p-ignore data-lpignore="true" spellCheck={false}
                        value={session[name] ?? lv?.value ?? ''} dir="auto" onChange={e => setSessionValue(name, e.target.value)}
                        placeholder={lv?.value ? '' : 'Type a value'}
                        className="w-full p-2 pointer-coarse:min-h-11 border border-border rounded bg-background font-mono text-sm" />
                      {secret && <button type="button" aria-label={`${shown ? 'Hide' : 'Show'} ${name}`} onClick={() => setReveal(r => ({ ...r, [name]: !r[name] }))} className="px-2 pointer-coarse:min-w-11 border border-border rounded hover:bg-hover">{shown ? <EyeOff size={16} aria-hidden="true" /> : <Eye size={16} aria-hidden="true" />}</button>}
                    </div>
                    )}
                  </div>
                );
              })}
            </div>
          </fieldset>
        )}

        {(linkVars.some(v => v.notShared) || data.requests.some((r: any) => (r.body?.formData ?? []).some((i: any) => i.type === 'file'))) && (
          <p data-testid="share-bar" className="mb-4 rounded border border-border bg-surface px-3 py-2 text-sm text-text-muted">Files are not included: they show as Not shared.</p>
        )}

        {multi && (
          <div data-testid="share-server-bar" className="mb-4 rounded-lg border border-border bg-surface p-3 space-y-2 text-sm">
            <div className="flex flex-wrap items-center gap-2">
              <span id="share-server-label" className="font-semibold">Server</span>
              <div role="radiogroup" aria-labelledby="share-server-label" className="inline-flex flex-wrap rounded border border-border overflow-hidden">
                {[...servers.map(x => ({ id: x.name, label: x.name, live: x.live, testId: `share-server-${x.name}` })), { id: 'other', label: 'Other address', live: false, testId: 'share-server-other' }].map(o => {
                  const on = o.id === 'other' ? chosen === 'other' : chosen !== 'other' && chosen?.name === o.id;
                  return (
                    <button key={o.id} type="button" role="radio" aria-checked={on} data-testid={o.testId} dir="auto"
                      onClick={() => { chooseServer({ pick: o.id }); if (o.id === 'other') setTimeout(() => document.getElementById('share-server-other-input')?.focus()); }}
                      className={'px-3 py-1.5 pointer-coarse:min-h-11 inline-flex items-center gap-1.5 border-r border-border last:border-r-0 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus ' + (on ? 'bg-primary/10 text-text font-medium' : 'bg-background text-text-muted hover:bg-hover')}>
                      {o.label}{o.live && <span title="Live server" className="text-[10px] font-semibold uppercase px-1 rounded bg-warning-subtle text-warning">Live</span>}
                    </button>
                  );
                })}
              </div>
            </div>
            {chosen === 'other' ? (
              <label className="flex flex-wrap items-center gap-2">
                <span>Address</span>
                <input id="share-server-other-input" data-testid="share-server-other-input" value={srvChoice.other ?? ''} onChange={e => chooseServer({ other: e.target.value })}
                  placeholder="https://api.example.com" autoComplete="off" spellCheck={false} className="flex-1 min-w-48 p-2 pointer-coarse:min-h-11 border border-border rounded bg-background font-mono text-sm" />
              </label>
            ) : (
              <p data-testid="share-server-address" className="text-text-muted">Requests go to <span className="font-mono text-text">{chosen?.address}</span></p>
            )}
            {servers.some(x => x.live) && !(chosen && chosen !== 'other' && chosen.live) && (
              <p data-testid="share-server-live-legend" className="text-xs text-text-muted">Live marks a server with real data. Sending to it asks you to confirm first.</p>
            )}
            {chosen && chosen !== 'other' && chosen.live && (
              <p data-testid="share-server-live-note" role="note" className="text-warning flex gap-1.5"><TriangleAlert size={16} className="shrink-0 mt-0.5" aria-hidden="true" /><bdi>{chosen.name}</bdi> is a live server. Requests here use real data.</p>
            )}
          </div>
        )}

        {localFirst && (
          <div data-testid="share-local-note" data-kind={localKind} role="note" className="mb-4 rounded border border-info/40 bg-info-subtle px-3 py-2 text-sm text-text flex gap-2">
            <Info size={16} className="shrink-0 mt-0.5 text-info" aria-hidden="true" />
            <div className="space-y-2">
              <p className="font-medium">{localServer ? `${localServer.name} is ${localKind === 'loopback' ? 'on your own computer' : 'on a private network'}` : localRows.length === requests.length
                ? (localKind === 'loopback' ? 'These requests go to your own computer' : 'These requests go to a private network')
                : (localKind === 'loopback' ? 'Requests marked “Your computer” go to your own computer' : 'Requests marked “Private network” go to a private network')}</p>
              <p>{localKind === 'loopback'
                ? `Their address is ${hostPort(localFirst.url)}. localhost means the computer you are using now, not ${who ? `${who}’s` : 'the sharer’s'}. They work only if this API is running on your computer.`
                : `Their address is ${hostPort(localFirst.url)}, inside a private network. They work only if your computer is on that network.`}
                {onServer ? (altServer ? ` ${altServer.name} uses ${altServer.address}.` : localServer ? ' If the API runs somewhere else, choose Other address.' : ' If the API runs somewhere else, type its address under Server.')
                  : localVar ? ` If the API runs somewhere else, put its address in ${localVar} under Variables.` : ` If you can’t reach it, ask ${who || 'the person who shared this link'} for the API’s address.`}</p>
              {altServer && <button type="button" data-testid="share-local-switch" onClick={() => chooseServer({ pick: altServer.name })} className="px-3 py-1.5 pointer-coarse:min-h-11 border border-border rounded bg-background text-text hover:bg-hover focus-visible:ring-2 focus-visible:ring-focus">Switch to {altServer.name}</button>}
              {localVar && !onServer && <button type="button" data-testid="share-local-change-var" onClick={() => focusVar(localVar, true)} className="px-3 py-1.5 pointer-coarse:min-h-11 border border-border rounded bg-background text-text hover:bg-hover focus-visible:ring-2 focus-visible:ring-focus">Change {localVar}</button>}
            </div>
          </div>
        )}

        <div className="space-y-4">
          {renderLevel(null, 0)}
          {data.requests.length === 0 && (
            <div className="text-center text-text-muted p-8">This collection has no requests.</div>
          )}
        </div>
      </div>
      {pending && (
        <MissingVariablesModal
          mode="public"
          missing={pending.missing}
          requestName={pending.req.name}
          onSave={(values) => {
            const next = { ...session, ...values };
            setSession(next);
            write(shareVarsKey(shortId), JSON.stringify(next));
            const p = pending; setPending(null);
            go(p.req, next);
          }}
          onRunAnyway={() => { const p = pending; setPending(null); go(p.req, session, p.missing.filter(m => !m.value).map(m => m.name)); }}
          onCancel={() => setPending(null)}
        />
      )}
      {liveAsk && chosen && chosen !== 'other' && (
        <ModalOverlay z={CONFIRM_Z} role="presentation" onClick={() => setLiveAsk(null)}>
          <div role="alertdialog" aria-modal="true" aria-labelledby="live-confirm-title" aria-describedby="live-confirm-body" data-testid="share-live-confirm"
            onClick={e => e.stopPropagation()} onKeyDown={e => { if (e.key === 'Escape') setLiveAsk(null); }}
            className="bg-background border border-border rounded-lg shadow-xl w-full max-w-md p-6 space-y-4">
            <h2 id="live-confirm-title" className="text-base font-semibold">Send to <bdi>{chosen.name}</bdi>?</h2>
            <p id="live-confirm-body" className="text-sm text-text-muted"><bdi>{chosen.name}</bdi> is {who ? `${who}’s` : 'the sharer’s'} live server (<span className="font-mono">{chosen.address}</span>). <b className="text-text" dir="auto">{liveAsk.req.method} {liveAsk.req.name}</b> can change real data there.</p>
            <label className="flex items-center gap-2 text-sm pointer-coarse:min-h-11"><input type="checkbox" data-testid="live-dont-ask" checked={liveAsk.dontAsk} onChange={e => setLiveAsk(a => (a ? { ...a, dontAsk: e.target.checked } : a))} className="accent-primary" /> Don’t ask again in this tab</label>
            <div className="flex gap-3 justify-end max-md:flex-col-reverse">
              <button type="button" autoFocus data-testid="live-cancel" onClick={() => setLiveAsk(null)} className="px-4 py-2 text-sm rounded-lg text-text hover:bg-hover border border-border max-md:min-h-11 focus-visible:ring-2 focus-visible:ring-focus">Cancel</button>
              <button type="button" data-testid="live-send" onClick={() => { const a = liveAsk; setLiveAsk(null); if (a.dontAsk) write(liveOkKey, '1'); send(a.req, a.values, a.blanks); }} className="px-4 py-2 text-sm rounded-lg bg-danger-strong text-white font-medium hover:bg-danger-strong-hover max-md:min-h-11 focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-offset-2">Send to {chosen.name}</button>
            </div>
          </div>
        </ModalOverlay>
      )}
    </div>
  );
}
