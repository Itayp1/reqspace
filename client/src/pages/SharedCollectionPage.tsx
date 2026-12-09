import { useState, useEffect, useMemo, useRef, type ReactNode } from 'react';
import { useParams, useNavigate, Link } from 'react-router-dom';
import api from '../api/axios';
import { Play, GitFork, Folder as FolderIcon, Lock, TriangleAlert, Eye, EyeOff } from 'lucide-react';
import { useAuthStore } from '../store/authStore';
import { useToastStore } from '../store/toastStore';
import { sendRequest, normalizeRequestUrl, EXTENSION_NOT_INSTALLED_ERROR } from '../transport';
import { useExtensionStore } from '../store/extensionStore';
import { MissingVariablesModal } from '../components/collection/MissingVariablesModal';
import {
  shareVarsKey, makeShareLookup, substituteVars, splitVarChips, emptyHostVariable, isPrivateTarget, buildShareSend,
  type MissingVariable,
} from '../utils/missingVariables';

const METHOD_STYLE: Record<string, string> = {
  GET: 'bg-get/15 text-get', POST: 'bg-post/15 text-post', PUT: 'bg-put/15 text-put',
  PATCH: 'bg-patch/15 text-patch dark:bg-text/15 dark:text-text', DELETE: 'bg-delete/15 text-delete',
};

interface CodeGate { locked: boolean; attemptsUsed: number; maxAttempts: number; wrong?: boolean }
interface LinkVar { key: string; value: string | null; secret: boolean }

const tokenKey = (id: string) => `reqspace.share.${id}.token`;
const read = (k: string) => { try { return sessionStorage.getItem(k); } catch { return null; } };
const write = (k: string, v: string | null) => { try { v === null ? sessionStorage.removeItem(k) : sessionStorage.setItem(k, v); } catch { /* private mode */ } };

/** Names a request needs: every `{{name}}` in its URL, headers, auth and body (dynamic `{{$x}}` ones excluded). */
function usedIn(req: any): { name: string; fields: string[] }[] {
  const parts: [string, unknown][] = [['URL', req.url], ['Headers', req.headers], ['Auth', req.auth], ['Body', req.body]];
  const found = new Map<string, string[]>();
  for (const [field, v] of parts) {
    for (const m of JSON.stringify(v ?? '').matchAll(/\{\{([^{}]+)\}\}/g)) {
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
  // Keyed by list index, not by `req._id`: the share endpoint deliberately
  // projects a safe view with no internal ids, so every row's `_id` was
  // undefined. React warned about duplicate keys, and because all rows shared
  // the one `undefined` key, running a single request showed its result under
  // every row and disabled every Play button at once.
  const [executing, setExecuting] = useState<number | null>(null);
  const [results, setResults] = useState<Record<number, any>>({});
  const [rowNotes, setRowNotes] = useState<Record<number, { kind: 'block' | 'cors'; text: string }>>({});
  const { setShowDownloadModal } = useExtensionStore();
  const navigate = useNavigate();
  const { isAuthenticated, activeWorkspace } = useAuthStore();
  const [forking, setForking] = useState(false);
  const [session, setSession] = useState<Record<string, string>>(() => { try { return JSON.parse(read(shareVarsKey(shortId)) || '{}'); } catch { return {}; } });
  const [pending, setPending] = useState<{ index: number; missing: MissingVariable[] } | null>(null);
  const [reveal, setReveal] = useState<Record<string, boolean>>({});
  const codeRef = useRef<HTMLInputElement>(null);

  const linkVars: LinkVar[] = data?.variables ?? [];
  const lookup = useMemo(() => makeShareLookup(session, linkVars), [session, data]); // eslint-disable-line react-hooks/exhaustive-deps

  const setSessionValue = (name: string, value: string) => setSession(prev => {
    const next = { ...prev, [name]: value };
    if (!value) delete next[name];
    write(shareVarsKey(shortId), JSON.stringify(next));
    return next;
  });

  const authHeaders = () => { const t = read(tokenKey(shortId)); return t ? { 'x-share-token': t } : undefined; };

  const load = () => api.get('/share/' + shortId, { headers: authHeaders() })
    .then(res => {
      if (res.data?.requiresCode) {
        write(tokenKey(shortId), null);
        setGate({ locked: !!res.data.locked, attemptsUsed: res.data.attemptsUsed ?? 0, maxAttempts: res.data.maxAttempts ?? 3 });
        setData(null);
      } else { setGate(null); setData(res.data); }
    })
    .catch(err => setError(err.response?.data?.message || 'Failed to load shared collection'));

  useEffect(() => { load(); }, [shortId]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (gate && !gate.locked) codeRef.current?.focus(); }, [gate?.locked]); // eslint-disable-line react-hooks/exhaustive-deps

  const unlock = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!code.trim() || unlocking) return;
    setUnlocking(true);
    try {
      const res = await api.post('/share/' + shortId + '/unlock', { code: code.trim() });
      write(tokenKey(shortId), res.data.token);
      setCode('');
      (document.activeElement as HTMLElement | null)?.blur?.();
      await load();
    } catch (err: any) {
      const d = err.response?.data;
      // The numbers come from the server, so a reload shows the same count.
      if (d && typeof d.attemptsUsed === 'number') setGate({ locked: !!d.locked, attemptsUsed: d.attemptsUsed, maxAttempts: d.maxAttempts ?? 3, wrong: !d.locked });
      else setError(d?.message || 'Could not check the code');
      setCode('');
    }
    setUnlocking(false);
  };

  // A signed-in viewer can take a copy into the workspace they are working in.
  const forkToWorkspace = async () => {
    if (!activeWorkspace) return;
    setForking(true);
    try {
      await api.post('/share/' + shortId + '/fork', { workspaceId: activeWorkspace._id }, { headers: authHeaders() });
      useToastStore.getState().addToast('success', 'Collection forked to your workspace');
      navigate('/');
    } catch (err: any) {
      useToastStore.getState().addToast('error', err.response?.data?.message || 'Fork failed');
    }
    setForking(false);
  };

  const send = async (req: any, index: number, values: Record<string, string>) => {
    const look = makeShareLookup(values, linkVars);
    setRowNotes(n => { const { [index]: _gone, ...rest } = n; return rest; });
    const host = emptyHostVariable(req.url, look);
    if (host) {
      setRowNotes(n => ({ ...n, [index]: { kind: 'block', text: `Nothing was sent: {{${host}}} is empty and it is part of the host. Fill it in under Variables.` } }));
      return;
    }
    const target = substituteVars(req.url, look);
    // The URL parser turns a bare number such as 828618 into an IP address, so judge the host as written.
    const rawHost = normalizeRequestUrl(target).replace(/^[a-z][a-z0-9+.-]*:\/\//i, '').replace(/^[^@/]*@/, '').split(/[/?#]/)[0].replace(/:\d+$/, '');
    const hostName = (() => { try { return new URL(normalizeRequestUrl(target)).hostname; } catch { return ''; } })();
    if (!(hostName && !/^\d+$/.test(rawHost) && (hostName === 'localhost' || hostName.includes('.') || hostName.includes(':')))) {
      const culprits = varsInHost(req.url).map(v => `{{${v}}}`).join(', ') || 'the URL';
      setRowNotes(n => ({ ...n, [index]: { kind: 'block', text: `Nothing was sent: “${target}” is not a web address. Check ${culprits} under Variables. It should look like https://api.example.com.` } }));
      return;
    }
    setExecuting(index);
    try {
      const response = await sendRequest(buildShareSend(req, look));
      setResults(prev => ({ ...prev, [index]: response }));
    } catch (err: any) {
      if ((err as any).code === EXTENSION_NOT_INSTALLED_ERROR) {
        setShowDownloadModal(true);
      } else if (looksLikeCors(err)) {
        setRowNotes(n => ({ ...n, [index]: { kind: 'cors', text: `Couldn't get a response from ${hostName ? new URL(normalizeRequestUrl(target)).origin : target}. Either the server can't be reached from your browser, or it doesn't accept requests from other sites (CORS). The browser extension or the desktop app avoids the second problem.` } }));
      } else {
        setResults(prev => ({ ...prev, [index]: err.response?.data || err.message }));
      }
    }
    setExecuting(null);
  };

  const run = (req: any, index: number) => {
    const rows: MissingVariable[] = usedIn(req).map(({ name, fields }) => {
      const value = lookup(name) ?? '';
      return { name, usedIn: fields, value, from: session[name] ? 'you' as const : 'link' as const };
    }).sort((a, b) => Number(!!a.value) - Number(!!b.value));
    if (rows.some(r => !r.value)) { setPending({ index, missing: rows }); return; }
    send(req, index, session);
  };

  if (error) {
    return (
      <div className="flex h-screen items-center justify-center bg-surface">
        <div className="bg-background p-8 rounded-lg shadow-md w-96 max-w-[calc(100vw-2rem)] border border-border text-center">
          <div className="flex flex-col items-center mb-4">
            <img src="/reqspace-logo.jpg" alt="reqSpace Logo" className="h-16 w-16 rounded-xl object-cover border border-border shadow-sm mb-3" />
            <h1 className="text-2xl font-bold text-balance">This link no longer works</h1>
          </div>
          <p data-testid="shared-collection-error" data-reason={error} role="alert" className="text-text-muted mb-6 break-words">It may have expired, or the person who shared it turned it off. Ask them for a new link.</p>
          {isAuthenticated && <Link to="/" className="inline-block py-2 text-primary-strong dark:text-primary hover:underline focus-visible:ring-2 focus-visible:ring-primary/40 rounded">Open reqSpace</Link>}
        </div>
      </div>
    );
  }

  if (gate) {
    const left = Math.max(0, gate.maxAttempts - gate.attemptsUsed);
    const last = !gate.locked && left === 1;
    const tries = `${left} ${left === 1 ? 'try' : 'tries'} left before this link locks`;
    // No counter until a wrong code has been entered, by anyone; a correct code resets the count on the server.
    const status = gate.locked
      ? 'This link is locked after too many wrong codes. Ask the person who shared it.'
      : gate.wrong ? `Wrong code. ${tries} for everyone.`
      : gate.attemptsUsed > 0 ? `${tries}.` : '';
    return (
      <div className="flex h-screen items-center justify-center bg-surface p-4">
        <form onSubmit={unlock} data-testid="share-code-gate" className="bg-background p-8 rounded-lg shadow-md w-96 max-w-full border border-border">
          <div className="flex flex-col items-center mb-4 text-center">
            <Lock size={28} className="text-text-muted mb-2" aria-hidden="true" />
            <h1 className="text-xl font-bold text-balance">{gate.locked ? 'This link is locked' : 'Enter the access code'}</h1>
          </div>
          <p data-testid="share-code-status" role="status" aria-live="polite" className={'text-sm ' + (status ? 'mb-3 ' : '') + (gate.wrong || gate.locked ? 'text-delete' : 'text-text-muted')}>{status}</p>
          {last && <p data-testid="share-code-warning" role="alert" className="text-sm font-medium text-delete mb-3 flex gap-2"><TriangleAlert size={16} className="shrink-0 mt-0.5" aria-hidden="true" />Last try. Another wrong code locks this link for everyone.</p>}
          {!gate.locked && (
            <>
              <label htmlFor="share-code" className="block text-sm font-medium mb-1">Access code</label>
              <input ref={codeRef} id="share-code" data-testid="share-code-input" value={code} onChange={e => setCode(e.target.value)} autoComplete="off" spellCheck={false} inputMode="text"
                className="w-full p-2 pointer-coarse:min-h-11 border border-border rounded bg-surface text-text font-mono tracking-widest outline-none focus-visible:ring-2 focus-visible:ring-primary/40" />
              <button type="submit" data-testid="share-code-submit" disabled={unlocking || !code.trim()} className="mt-4 w-full bg-primary-strong text-white px-4 py-2 pointer-coarse:min-h-11 rounded text-sm font-medium disabled:opacity-50 focus-visible:ring-2 focus-visible:ring-primary/40 focus-visible:ring-offset-2">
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
  const folders: { key: number; name: string; parent: number | null; order?: number }[] = data.folders ?? [];

  // The panel lists the link's variables, then any a request needs that nobody provided.
  const used: string[] = data.usedVariables ?? [];
  const toFillNames = [...linkVars.map(v => v.key), ...used.filter(u => !linkVars.some(v => v.key === u))].filter(n => !lookup(n));
  const toFill = toFillNames.length;
  const panelNames = [...linkVars.map(v => v.key), ...used.filter(u => !linkVars.some(v => v.key === u))];

  const renderRequest = (req: any, index: number) => {
    const resolved = substituteVars(req.url, lookup);
    const chips = splitVarChips(req.url);
    const note = rowNotes[index];
    return (
      <div key={index} data-testid="shared-request-row" className="border border-border rounded-lg bg-surface overflow-hidden">
        {/* Only a row with a result needs the divider: otherwise it doubled the card's own bottom edge (UX-026). */}
        <div className={'p-4 flex items-center justify-between bg-background' + (results[index] || note ? ' border-b border-border' : '')}>
          <div className="flex flex-1 items-center gap-3 min-w-0">
            <span className={'text-xs font-bold px-2 py-1 rounded shrink-0 ' + (METHOD_STYLE[req.method] ?? 'bg-text-muted/20 text-text-muted')}>
              {req.method}
            </span>
            {/* Below sm the URL goes under the name, so neither is squeezed to a single letter (UX-024). */}
            <div className="flex flex-1 flex-col sm:flex-row sm:items-center gap-0.5 sm:gap-3 min-w-0">
              <span data-testid="shared-request-name" title={req.name} className="font-medium truncate sm:shrink-0 sm:max-w-[65%]">{req.name}</span>
              <span data-testid="shared-request-url" title={req.url} className="text-text-muted text-sm font-mono truncate sm:flex-1 sm:min-w-0">
                {chips.map((c, i) => c.type === 'text' ? <span key={i}>{c.value}</span> : (
                  <span key={i} data-testid="shared-var-chip" data-resolved={lookup(c.value) ? 'yes' : 'no'}
                    className={'px-1 rounded ' + (lookup(c.value) ? 'bg-primary/10 text-text' : 'bg-delete/10 text-delete')}>{`{{${c.value}}}`}</span>
                ))}
              </span>
            </div>
          </div>
          <button
            data-testid="shared-request-run-btn"
            aria-label={`Run ${req.name}`}
            onClick={() => run(req, index)}
            disabled={executing === index}
            className="bg-primary-strong text-white p-2 pointer-coarse:p-3 rounded hover:bg-primary-strong-hover disabled:opacity-50 shrink-0 ml-3 focus-visible:ring-2 focus-visible:ring-primary/40 focus-visible:ring-offset-2"
          >
            <Play size={16} aria-hidden="true" />
          </button>
        </div>

        {(chips.some(c => c.type === 'var') || isPrivateTarget(resolved)) && (
          <div className="px-4 py-2 text-xs space-y-1 border-b border-border">
            {chips.some(c => c.type === 'var') && <div data-testid="shared-resolved-url" className="font-mono break-all text-text-muted"><span className="font-sans font-medium text-text">Will send to: </span>{resolved}</div>}
            {isPrivateTarget(resolved) && <div data-testid="shared-private-warning" role="note" className="flex gap-2 text-delete"><TriangleAlert size={14} className="shrink-0 mt-0.5" aria-hidden="true" />This address points at a local or private network. It will be called from your browser, so it reaches your own machine or network, not the sharer's.</div>}
          </div>
        )}

        {note && (
          <div data-testid={note.kind === 'cors' ? 'shared-cors-note' : 'shared-block-note'} role="alert" className="px-4 py-3 text-sm text-delete bg-delete/5 space-y-2">
            <p>{note.text}</p>
            {note.kind === 'cors' && (
              <div className="flex flex-wrap gap-2 text-text">
                <button type="button" onClick={() => setShowDownloadModal(true)} className="px-3 py-1.5 pointer-coarse:min-h-11 border border-border rounded bg-background hover:bg-hover focus-visible:ring-2 focus-visible:ring-primary/40">Use the browser extension or desktop app</button>
                {isAuthenticated && activeWorkspace
                  ? <button type="button" onClick={forkToWorkspace} disabled={forking} className="px-3 py-1.5 pointer-coarse:min-h-11 border border-border rounded bg-background hover:bg-hover focus-visible:ring-2 focus-visible:ring-primary/40">Fork to my workspace</button>
                  : <Link to="/login" className="px-3 py-1.5 pointer-coarse:min-h-11 border border-border rounded bg-background hover:bg-hover focus-visible:ring-2 focus-visible:ring-primary/40">Sign in to fork it</Link>}
              </div>
            )}
          </div>
        )}

        {results[index] && (
          <div className="p-4 bg-surface" aria-live="polite">
            <ResponseView result={results[index]} />
          </div>
        )}
      </div>
    );
  };

  // Same order as the sidebar tree: at each level the folders first, then the
  // requests, each by their manual order; nested folders are indented (UX-023).
  const renderLevel = (parent: number | null, depth: number): ReactNode => {
    const subFolders = folders.filter(f => (f.parent ?? null) === parent).sort(byOrder);
    const reqs = data.requests
      .map((req: any, index: number) => ({ req, index }))
      .filter(({ req }: any) => (req.folder ?? null) === parent)
      .sort((a: any, b: any) => byOrder(a.req, b.req));
    return (
      <>
        {subFolders.map(f => (
          <section key={'f' + f.key} data-testid="shared-folder" data-depth={depth} aria-label={f.name}>
            <h2 data-testid="shared-folder-name" className="flex items-center gap-2 text-sm font-semibold text-text mb-3 min-w-0 break-words">
              <FolderIcon size={16} className="text-text-muted shrink-0" aria-hidden="true" />
              {f.name}
            </h2>
            <div className="space-y-4 ml-1 sm:ml-2 pl-3 sm:pl-4 border-l border-border">{renderLevel(f.key, depth + 1)}</div>
          </section>
        ))}
        {reqs.map(({ req, index }: any) => renderRequest(req, index))}
      </>
    );
  };

  return (
    <div className="min-h-screen bg-background text-text p-4 sm:p-8">
      <div className="max-w-4xl mx-auto">
        <div className="mb-6">
          <h1 data-testid="shared-collection-name" className="text-2xl font-bold mb-1 break-words">{data.collection.name}</h1>
          <p data-testid="share-meta" className="text-sm text-text-muted">
            {data.sharedBy ? <>Shared by {data.sharedBy} · </> : 'Shared · '}read-only · link expires {whenText(data.expiresAt)}
          </p>
          {data.note && <p data-testid="share-note" className="mt-2 border-l-4 border-primary pl-3 text-sm break-words">{data.note}</p>}
          {data.collection.description && <p data-testid="share-description" className="mt-2 text-sm text-text-muted break-words">{data.collection.description}</p>}
          {isAuthenticated && activeWorkspace && (
            <button
              data-testid="share-page-fork"
              onClick={forkToWorkspace}
              disabled={forking}
              className="mt-3 inline-flex items-center gap-2 bg-primary-strong text-white px-3 py-1.5 pointer-coarse:min-h-11 rounded text-sm font-medium hover:bg-primary-strong-hover disabled:opacity-50 focus-visible:ring-2 focus-visible:ring-primary/40 focus-visible:ring-offset-2"
            >
              <GitFork size={16} aria-hidden="true" /> Fork to my workspace
            </button>
          )}
        </div>

        {panelNames.length > 0 && (
          <fieldset data-testid="share-variables-panel" className="mb-6 border border-border rounded-lg p-3 bg-surface">
            <legend className="px-1 text-sm font-semibold" aria-live="polite" data-testid="share-variables-heading">Variables · {toFill ? `${toFill} to fill in` : 'all set'}</legend>
            <p className="text-xs text-text-muted mb-2">Values from the link are filled in. Fill in the empty ones. What you type stays in this browser tab and is never sent to reqSpace.</p>
            <div className="grid gap-2 sm:grid-cols-2">
              {panelNames.map(name => {
                const lv = linkVars.find(v => v.key === name);
                const secret = !!lv?.secret || /key|token|secret|password|auth/i.test(name);
                const shown = reveal[name] || !secret;
                return (
                  <div key={name} data-testid="share-var-card" className="flex flex-col gap-1">
                    <label htmlFor={`sv-${name}`} className="text-xs font-mono" translate="no">{name}<span className="font-sans text-text-muted">{session[name] ? ' · your value' : lv?.value ? ' · from the link' : ''}</span>{!lookup(name) && <span className="font-sans text-delete"> · fill in</span>}</label>
                    <div className="flex gap-1">
                      <input id={`sv-${name}`} data-testid={`share-var-input-${name}`} type={shown ? 'text' : 'password'} autoComplete="off" data-1p-ignore data-lpignore="true" spellCheck={false}
                        value={session[name] ?? lv?.value ?? ''} onChange={e => setSessionValue(name, e.target.value)}
                        placeholder={lv?.value ? '' : 'Type a value'}
                        className="w-full p-2 pointer-coarse:min-h-11 border border-border rounded bg-background font-mono text-sm" />
                      {secret && <button type="button" aria-label={`${shown ? 'Hide' : 'Show'} ${name}`} onClick={() => setReveal(r => ({ ...r, [name]: !r[name] }))} className="px-2 pointer-coarse:min-w-11 border border-border rounded hover:bg-hover">{shown ? <EyeOff size={16} aria-hidden="true" /> : <Eye size={16} aria-hidden="true" />}</button>}
                    </div>
                  </div>
                );
              })}
            </div>
          </fieldset>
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
          requestName={data.requests[pending.index]?.name}
          onSave={(values) => {
            const next = { ...session, ...values };
            setSession(next);
            write(shareVarsKey(shortId), JSON.stringify(next));
            const p = pending; setPending(null);
            send(data.requests[p.index], p.index, next);
          }}
          onRunAnyway={() => { const p = pending; setPending(null); send(data.requests[p.index], p.index, session); }}
          onCancel={() => setPending(null)}
        />
      )}
    </div>
  );
}
