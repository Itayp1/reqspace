/**
 * The host side of the script sandbox: runs sandbox/worker.ts in whatever isolation the caller provides
 * (a Web Worker in the app, a separate process in the command-line runner), serves pm.sendRequest and
 * applies what the script wrote. No stores or DOM.
 */
import { collectionWrites, resolveText, scopeValues, varMap, type ScopeLists } from './varScopes';
import { isPersonal, isScriptValue, writtenPersonal, writtenVariables } from './scriptVarWrites';
import { isLinkLocalUrl, LINK_LOCAL_BLOCKED } from './linkLocal';
import { hostOfUrl } from './scriptHosts';

export const blockedHostMessage = (host: string) => `Blocked: ${host} is not in this workspace's Script hosts list`;
export const hostBlockedMessage = (url: string) => blockedHostMessage(hostOfUrl(url) ?? url);

/** The URL a transport would reach: with no scheme it reads as http, and `//host` names a host, as in a browser. */
function targetUrl(url: string): string {
  const s = url.replace(/[\t\n\r]/g, '').trim();
  return /^https?:/i.test(s) ? s : `http://${s.replace(/^[/\\]+/, '')}`;
}

const mark = (v: unknown) => `\u0001${v}\u0002`;

/**
 * Does a variable a script wrote take part in this URL's host or port? (In the path, query or elsewhere it does not
 * count.) `lists` and `localVariables` are as they are before the request's own pre-request script; `session` names
 * the collection variables that hold a script's value.
 */
export function scriptSetHost(url: string, lists: ScopeLists, localVariables: Map<string, string>, iterationData?: Record<string, any>, session?: Set<string>): boolean {
  const rows = (list?: any[]) => list?.map((v) => (isScriptValue(v) ? { ...v, currentValue: mark(v.currentValue) } : v));
  const marked = (m: Map<string, string>) => [...m].map(([k, v]) => [k, mark(v)] as const);
  const locals = new Map(marked(localVariables));
  for (const [k, v] of marked(collectionWrites(localVariables))) collectionWrites(locals).set(k, v);
  const collection = lists.collection?.map((v) => (session?.has(v.key) ? { ...v, value: mark(v.value) } : v));
  const profile = lists.profile?.map((v) => (v.setByScript && v.value ? { ...v, value: mark(v.value) } : v));
  const scopes = scopeValues({ environment: rows(lists.environment), global: rows(lists.global), collection, profile }, locals);
  const text = resolveText(url, varMap(scopes, iterationData, locals), { onWarn: () => {} });
  let depth = 0;
  let plain = '';
  const fromScript: boolean[] = [];
  for (const c of text) {
    if (c === '\u0001') depth++;
    else if (c === '\u0002') depth--;
    else { plain += c; for (let i = 0; i < c.length; i++) fromScript.push(depth > 0); }
  }
  // http:x is a URL with a host; any other scheme counts only with its slashes, else "h:9092" would lose its host.
  const [, scheme = '', authority] = /^(\s*(?:https?:|[a-z][\w+.-]*:(?=[/\\]{2})))?([/\\]*[^/?#\\]*)/i.exec(plain)!;
  return fromScript.slice(scheme.length, scheme.length + authority.length).some(Boolean);
}

/** The run's local variables as they are now; calling the result puts them back. */
export function snapshotLocals(localVariables: Map<string, string>): () => void {
  const maps = [localVariables, collectionWrites(localVariables)].map((m) => [m, [...m]] as const);
  return () => maps.forEach(([m, rows]) => { m.clear(); rows.forEach(([k, v]) => m.set(k, v)); });
}

/**
 * A script may not choose the request's host on its own: that host passes the same check as pm.sendRequest.
 * `ownUrl` is the request's URL resolved before its pre-request script ran; `fromScript` says a script-written
 * variable is part of that host (scriptSetHost), so it is not the user's own. Returns why nothing is sent, or null.
 */
export async function scriptHostChangeBlocked(ownUrl: string, sentUrl: string, allowed: (url: string) => Promise<boolean>, fromScript = false): Promise<string | null> {
  const url = targetUrl(sentUrl);
  const host = hostOfUrl(url);
  if (!host || (!fromScript && host === hostOfUrl(targetUrl(ownUrl)))) return null;
  return (await allowed(url)) ? null : `Nothing was sent: a script set the request's host to ${host}, which is not in this workspace's Script hosts list.`;
}

/**
 * The same check for a connection with no pre-request script (live connections, load test) whose host holds a
 * script value. `address` is the resolved URL, or a comma-separated Kafka broker list.
 */
export async function connectionHostBlocked(address: string, allowed: (url: string) => Promise<boolean>): Promise<string | null> {
  const [, scheme = '', rest] = /^\s*(?:([a-z][\w+.-]*):\/\/)?([\s\S]*)$/i.exec(address)!;
  const http = /^(https|wss)$/i.test(scheme) ? 'https://' : 'http://';
  for (const part of /^(https?|wss?)$/i.test(scheme) ? [rest] : rest.split(',')) {
    const why = await scriptHostChangeBlocked('', http + part.trim(), allowed, true);
    if (why) return why;
  }
  return null;
}

/** What pm.request is built from. bodyDef/auth are the stored definitions (urlencoded, form-data, bearer...). */
export type SandboxRequest = { url: string; method: string; headers: Record<string, string>; body?: any; id?: string; name?: string; bodyDef?: any; auth?: any };

export interface ScriptResult {
  nextRequest?: string;
  testResults: Array<{ name: string; passed: boolean; error?: string }>;
  visualizerData?: { template: string; data?: any };
  headerWrites?: Record<string, string>;
  removedHeaders?: string[];
  /** Final state of pm.request after the script ran (pre-request only). */
  requestMods?: { url?: string; method?: string; headers?: Record<string, string>; body?: any };
}

/** The parts of a Web Worker the host uses. */
export interface ScriptWorker {
  postMessage: (message: any) => void;
  terminate: () => void;
  onmessage: ((e: { data: any }) => void) | null;
  onerror: ((e: any) => void) | null;
}

/**
 * Which script asks to call a host, and the variable names it read, secrets first. The script's own worker reports
 * them, so the list cannot be taken as complete. `more`: names beyond the cap.
 */
export interface ScriptAsker { phase: 'pre-request' | 'test'; requestName?: string; reads: { name: string; secret: boolean }[]; more?: number }

const MAX_READS = 200;
const MAX_READ_NAME = 100;
function reportedReads(given: unknown, scopes: ScopeLists): Pick<ScriptAsker, 'reads' | 'more'> {
  const secret = new Set(Object.values(scopes).flatMap((list) => (list || []).filter((v: any) => v.type === 'secret' || v.isSecret).map((v: any) => v.key)));
  const names = [...new Set((Array.isArray(given) ? given : []).filter((r): r is string => typeof r === 'string'))];
  names.sort((a, b) => Number(secret.has(b)) - Number(secret.has(a)));
  return {
    reads: names.slice(0, MAX_READS).map((name) => ({ name: name.slice(0, MAX_READ_NAME), secret: secret.has(name) })),
    ...(names.length > MAX_READS ? { more: names.length - MAX_READS } : {}),
  };
}

export interface ScriptHost {
  createWorker: () => ScriptWorker;
  /** Performs a pm.sendRequest. */
  send: (request: any) => Promise<any>;
  log: (level: string, message: string) => void;
  /** Asks whether a script may call this URL (workspace allowed hosts). Absent: no check. false: blocked. */
  checkHost?: (url: string, who?: ScriptAsker) => Promise<boolean>;
  /** The list the check uses; the transport (desktop, CLI) re-checks it on every redirect. */
  allowedHosts?: () => string[];
  /** The stored scopes the script reads. */
  scopes: () => ScopeLists;
  /** A scope's variable list, or undefined when there is none to write to (no active environment). */
  readScope: (scope: 'environment' | 'global') => any[] | undefined;
  writeScope: (scope: 'environment' | 'global', variables: any[]) => void;
  /** A script wrote one of the user's Personal variables: the whole list as it is now. */
  writePersonal: (variables: any[]) => void;
  /** A script wrote a collection value (pm.collectionVariables): the app keeps it for the session. Absent: kept for this run only. */
  writeCollection?: (action: string, key: string, value?: string) => void;
}

export interface ScriptOptions {
  iterationData?: Record<string, any>;
  localVariables?: Map<string, string>;
  response?: any;
  request?: SandboxRequest;
  /** pm.info: the 0-based iteration and how many there are. */
  info?: { iteration: number; iterationCount: number };
  /** Cancel: the worker is terminated, even in the middle of a loop. */
  signal?: AbortSignal;
}

/** The Postman request definition given to pm.sendRequest (a URL or {url, method, header, body}) as a transport request. */
function sendRequestPayload(request: any) {
  if (typeof request === 'string') return { method: 'GET', url: request, headers: {} };
  const headers: Record<string, string> = {};
  const given = request.header ?? request.headers ?? {};
  const rows = typeof given === 'string'
    ? given.split('\n').filter((l) => l.includes(':')).map((l) => ({ key: l.slice(0, l.indexOf(':')).trim(), value: l.slice(l.indexOf(':') + 1).trim() }))
    : Array.isArray(given) ? given : Object.entries(given).map(([key, value]) => ({ key, value }));
  for (const h of rows as any[]) if (h?.key && !h.disabled) headers[h.key] = String(h.value ?? '');
  const contentType = (value: string) => {
    if (!Object.keys(headers).some((k) => k.toLowerCase() === 'content-type')) headers['Content-Type'] = value;
  };
  const on = (list: any[] | undefined) => (list || []).filter((i) => i?.key && !i.disabled);

  const def = request.body;
  let body: any = typeof def === 'string' ? def : undefined;
  if (def?.mode === 'raw') {
    body = typeof def.raw === 'string' ? def.raw : JSON.stringify(def.raw);
    if (def.options?.raw?.language === 'json') contentType('application/json');
  } else if (def?.mode === 'urlencoded') {
    body = new URLSearchParams(on(def.urlencoded).map((i) => [i.key, String(i.value ?? '')])).toString();
    contentType('application/x-www-form-urlencoded');
  } else if (def?.mode === 'formdata') {
    // A script has no files to attach: text rows only.
    body = { _isFormData: true, items: on(def.formdata).filter((i) => i.type !== 'file').map((i) => ({ type: 'text', key: i.key, value: String(i.value ?? '') })) };
  } else if (def?.mode === 'graphql') {
    let variables = def.graphql?.variables;
    if (typeof variables === 'string') try { variables = JSON.parse(variables); } catch { /* sent as text */ }
    body = JSON.stringify({ query: def.graphql?.query, variables });
    contentType('application/json');
  }
  return { method: request.method || 'GET', url: request.url, headers, body };
}

/** How long a script may run without finishing. The time pm.sendRequest waits for a response does not count. */
const SCRIPT_TIMEOUT_MS = 10_000;
/** A script's whole run, waiting for responses included: never paused, so a request that never answers still ends it. */
const SCRIPT_HARD_LIMIT_MS = 60_000;
/** How long one pm.sendRequest / axios / fetch waits for its response. */
const SCRIPT_REQUEST_TIMEOUT_MS = 30_000;

export async function executeScript(host: ScriptHost, phase: 'pre-request' | 'test', script: string, options: ScriptOptions): Promise<ScriptResult> {
  if (!script || !script.trim()) return { testResults: [] };

  return new Promise<ScriptResult>((resolve) => {
    let requestCount = 0;
    let pendingRequests = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let done = false;
    let hardTimer: ReturnType<typeof setTimeout> | undefined;
    const worker = host.createWorker();
    const { signal } = options;

    const stop = () => {
      done = true;
      clearTimeout(timer);
      clearTimeout(hardTimer);
      signal?.removeEventListener('abort', cancel);
      worker.terminate();
    };
    const fail = (error: string) => {
      stop();
      resolve({ testResults: [{ name: 'Script execution', passed: false, error }] });
    };
    const cancel = () => fail('Canceled');
    const armTimeout = () => {
      timer = setTimeout(() => {
        const error = `Script timed out after ${SCRIPT_TIMEOUT_MS / 1000} seconds`;
        host.log('error', error);
        fail(error);
      }, SCRIPT_TIMEOUT_MS);
    };

    worker.onmessage = (e) => {
      if (done) return;
      // A script can post its own messages: a malformed one fails the script, it never leaves it hanging.
      try {
        handle(e.data);
      } catch (err: any) {
        const error = `Script sent an invalid message: ${err?.message || err}`;
        host.log('error', error);
        fail(error);
      }
    };
    const list = (v: any) => (v === undefined || v === null ? [] : Array.isArray(v) ? v : (() => { throw new TypeError('expected a list'); })());
    const handle = (msg: any) => {
      if (msg?.type === 'result') {
        stop();

        const headerWrites: Record<string, string> = {};
        const removedHeaders: string[] = [];

        const writes = list(msg.variableWrites);
        const lines = list(msg.consoleLines);
        const tests = list(msg.testResults);
        writes.forEach((w: any) => {
          if (!w || typeof w !== 'object') return;
          // A name the user has in Personal is the user's own, whichever scope the script names. clear() never reaches it.
          if (['environment', 'globals', 'collection'].includes(w.scope) && ['set', 'unset'].includes(w.action)) {
            const profile = host.scopes().profile;
            if (profile && isPersonal(profile, String(w.key))) { host.writePersonal(writtenPersonal(profile, { ...w, key: String(w.key) })); return; }
          }
          // Also kept for the session (the app), so a later Send or run of the collection sees it.
          if (w.scope === 'collection') host.writeCollection?.(w.action, String(w.key), w.action === 'set' ? String(w.value) : undefined);
          if (w.scope === 'environment' || w.scope === 'globals') {
            const scope = w.scope === 'globals' ? 'global' : 'environment';
            const vars = host.readScope(scope);
            if (vars) host.writeScope(scope, writtenVariables(vars, w));
          } else if (w.scope === 'header') {
            if (w.action === 'set') {
              headerWrites[String(w.key).toLowerCase()] = String(w.value);
            } else if (w.action === 'remove') {
              removedHeaders.push(w.key);
            }
          } else if (w.scope === 'data' && w.action === 'unset') {
            if (options.iterationData) delete options.iterationData[w.key];
          } else if ((w.scope === 'local' || w.scope === 'collection') && options.localVariables) {
            const map = w.scope === 'local' ? options.localVariables : collectionWrites(options.localVariables);
            if (w.action === 'set') map.set(w.key, String(w.value));
            else if (w.action === 'unset') map.delete(w.key);
            else if (w.action === 'clear') map.clear();
          }
        });

        lines.forEach((c: any) => host.log(String(c?.level), list(c?.args).map((a: any) => String(a)).join(' ')));

        resolve({
          // setNextRequest: captured here, nothing to write.
          nextRequest: writes.find((w: any) => w?.scope === 'reqSpace' && w.key === 'nextRequest')?.value,
          testResults: tests,
          visualizerData: msg.visualizer,
          headerWrites,
          removedHeaders,
          requestMods: msg.requestMods,
        });
      } else if (msg?.type === 'error') {
        host.log('error', msg.error);
        fail(msg.error);
      } else if (msg?.type === 'sendRequest') {
        const { id, request } = msg;
        requestCount++;
        if (requestCount > 10) {
          worker.postMessage({ type: 'sendRequestResult', id, error: 'Request limit exceeded (10 max)' });
          return;
        }
        const payload = sendRequestPayload(request);
        if (isLinkLocalUrl(String(payload.url))) {
          worker.postMessage({ type: 'sendRequestResult', id, error: LINK_LOCAL_BLOCKED });
          return;
        }
        pendingRequests++;
        clearTimeout(timer);
        const settled = () => { if (--pendingRequests === 0 && !done) armTimeout(); };
        // blockLinkLocal: the desktop transport checks the address again after DNS and on every redirect.
        const go = () => host.send({ ...payload, ...(host.allowedHosts ? { allowedHosts: [...host.allowedHosts(), hostOfUrl(String(payload.url))!] } : {}), timeout: SCRIPT_REQUEST_TIMEOUT_MS, blockLinkLocal: true, signal });
        new Promise((send) => send(host.checkHost
          ? host.checkHost(String(payload.url), {
              phase, requestName: options.request?.name,
              ...reportedReads(msg.reads, host.scopes()),
            }).then((ok) => { if (!ok) throw new Error(hostBlockedMessage(String(payload.url))); return go(); })
          : go()))
          .finally(settled)
          .then((res: any) => {
            if (!done) worker.postMessage({ type: 'sendRequestResult', id, response: { ...res, code: res.status } });
          })
          .catch((err: any) => {
            if (!done) worker.postMessage({ type: 'sendRequestResult', id, error: err.message });
          });
      }
    };

    worker.onerror = (err) => fail(err.message);

    // A file variable reaches the script as its description only (no content, no text-body mode).
    const forScript = (scope: Record<string, any>) => Object.fromEntries(Object.entries(scope).map(([k, v]) => {
      if (typeof v === 'string') return [k, v];
      const { mode: _mode, temp: _temp, ...meta } = v;
      return [k, meta];
    }));
    const values = scopeValues(host.scopes(), options.localVariables);
    const [global, environment, collection, profile] = [values.global, values.environment, values.collection, values.profile].map(forScript);
    const variables = { environment, globals: global, collection, profile, data: { ...(options.iterationData || {}) }, local: Object.fromEntries(options.localVariables || []) };

    let serializedResponse = undefined;
    if (options.response) {
      serializedResponse = {
        code: options.response.status,
        status: options.response.statusText,
        responseTime: options.response.time,
        headers: options.response.headers,
        body: options.response.body,
      };
    }

    if (signal?.aborted) return cancel();
    signal?.addEventListener('abort', cancel, { once: true });
    armTimeout();
    hardTimer = setTimeout(() => {
      const error = `Script stopped after ${SCRIPT_HARD_LIMIT_MS / 1000} seconds`;
      host.log('error', error);
      fail(error);
    }, SCRIPT_HARD_LIMIT_MS);
    // A test script sees the request as sent, but not the Cookie header: the cookie jar fills it for whatever URL a
    // pre-request script chose, so it could hand another site's cookies to the script. (Pre-request keeps it:
    // a header missing there would read as removed.)
    let request = options.request;
    if (phase === 'test' && request?.headers) {
      request = { ...request, headers: Object.fromEntries(Object.entries(request.headers).filter(([k]) => k.toLowerCase() !== 'cookie')) };
    }
    worker.postMessage({ type: 'run', phase, script, request, response: serializedResponse, variables, info: { iteration: options.info?.iteration ?? 0, iterationCount: options.info?.iterationCount ?? 1, eventName: phase === 'test' ? 'test' : 'prerequest' } });
  });
}

type ReqShape = SandboxRequest;

/** Returns only the parts of pm.request a pre-request script actually changed. */
export function diffRequestMods(original: ReqShape, mods?: Partial<ReqShape>): { url?: string; method?: string; headers?: Record<string, string>; removedHeaders?: string[]; body?: any } {
  const out: { url?: string; method?: string; headers?: Record<string, string>; removedHeaders?: string[]; body?: any } = {};
  if (!mods) return out;
  if (typeof mods.url === 'string' && mods.url !== original.url) out.url = mods.url;
  if (typeof mods.method === 'string' && mods.method !== original.method) out.method = mods.method;
  if (mods.headers) {
    const changed: Record<string, string> = {};
    for (const [k, v] of Object.entries(mods.headers)) {
      if (original.headers[k] !== v) changed[k] = String(v);
    }
    if (Object.keys(changed).length) out.headers = changed;
    const kept = new Set(Object.keys(mods.headers).map((k) => k.toLowerCase()));
    const removed = Object.keys(original.headers).filter((k) => !kept.has(k.toLowerCase()));
    if (removed.length) out.removedHeaders = removed;
  }
  if (mods.body !== undefined && mods.body !== original.body) out.body = mods.body;
  return out;
}
