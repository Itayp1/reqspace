import { expandVariables, MAX_VARIABLE_DEPTH } from './dynamicVars';
import { buildWsse, sentWithoutNote, wsseReason, wsseTtlProblem } from './wsse';
export interface MissingVariable { name: string; usedIn: string[]; /** Public share page only: the value already known (from the link or typed in this tab), and where it came from. */ value?: string; from?: 'link' | 'you' }

interface Source { label: string; fields: Record<string, unknown> }

const FIELD_LABELS: Record<string, string> = {
  url: 'URL', params: 'Params', headers: 'Headers', auth: 'Auth', body: 'Body',
  preRequestScript: 'Pre-request script', testScript: 'Tests',
};

// Disabled params/headers are not sent, so a variable only they use is not needed.
const sendable = (v: unknown) => (Array.isArray(v) ? v.filter((i) => i?.enabled !== false) : v);

/**
 * `{{name}}` references in the run's requests, their folders and the collection that no scope has a
 * record for. A record counts even when its value is empty (or it is disabled): only a name with no
 * record anywhere is reported. Dynamic `{{$x}}` names, iteration-data columns and names a script
 * assigns (`pm.environment.set('x', ...)`) are never reported.
 */
export function findMissingVariables(
  sources: Source[],
  definedKeys: Iterable<string>,
  /** The winning value of a defined name: names inside it (nested variables, any depth) are checked too. */
  valueOf?: (name: string) => string | undefined,
): MissingVariable[] {
  const defined = new Set(definedKeys);
  const found = new Map<string, Set<string>>();
  const scriptSet = new Set<string>();
  const add = (name: string, where: string) => (found.get(name) ?? found.set(name, new Set()).get(name)!).add(where);
  const follow = (name: string, where: string, chain: string[]) => {
    // A script may store a number or boolean (pm.environment.set('petId', json.id)): only text can hold {{names}}.
    const value = valueOf?.(name);
    if (typeof value !== 'string' || !value || chain.includes(name) || chain.length >= MAX_VARIABLE_DEPTH) return;
    const via = [...chain, name];
    for (const m of value.matchAll(/\{\{([^{}"]+)\}\}/g)) {
      const n = m[1].trim();
      if (!n || n.startsWith('$')) continue;
      add(n, `${where} (via ${via.join(' → ')})`);
      follow(n, where, via);
    }
  };

  for (const { label, fields } of sources) {
    for (const [field, raw] of Object.entries(fields)) {
      if (raw == null || raw === '') continue;
      const text = typeof raw === 'string' ? raw : JSON.stringify(sendable(raw));
      if (field === 'preRequestScript' || field === 'testScript') {
        for (const m of text.matchAll(/\.set\(\s*['"]([^'"]+)['"]/g)) scriptSet.add(m[1].trim());
      }
      for (const m of text.matchAll(/\{\{([^{}"]+)\}\}/g)) {
        const name = m[1].trim();
        if (!name || name.startsWith('$')) continue;
        const where = `${label} › ${FIELD_LABELS[field] ?? field}`;
        add(name, where);
        follow(name, where, []);
      }
    }
  }

  return [...found]
    .filter(([name]) => !defined.has(name) && !scriptSet.has(name))
    .map(([name, where]) => ({ name, usedIn: [...where] }));
}

/**
 * The Missing variables dialog's rows that become variables: only those given a value. A name left empty is not
 * created (an empty record would count as defined and the dialog would never ask again, R4-EMPTY-SECRET), so the
 * next Send or run asks for it again. An empty value the user wants is set in the variable editors.
 */
export function valuesToCreate<R extends { value: string }>(rows: Record<string, R>): [string, R][] {
  return Object.entries(rows).filter(([, r]) => r.value !== '');
}

export type MissingScope = 'environment' | 'collection' | 'global' | 'profile';

/** The "Save it to" options in dialog order. Environment is offered only with an active environment; viewers may only write Personal. */
export function missingScopes(o: { hasEnvironment: boolean; hasCollection: boolean; canWrite: boolean }): { value: MissingScope; enabled: boolean }[] {
  const list: { value: MissingScope; enabled: boolean }[] = [
    { value: 'environment', enabled: o.canWrite },
    { value: 'collection', enabled: o.canWrite && o.hasCollection },
    { value: 'global', enabled: o.canWrite },
    { value: 'profile', enabled: true },
  ];
  return list.filter(x => x.value !== 'environment' || o.hasEnvironment);
}

/** The default target: the first option that can be used (active environment, collection, Global, Personal). */
export function defaultMissingScope(o: { hasEnvironment: boolean; hasCollection: boolean; canWrite: boolean }): MissingScope {
  return missingScopes(o).find(x => x.enabled)!.value;
}

/** "used in" text for the dialog: the first request that uses the variable, plus "and N more" for the others. */
export function missingUsedIn(usedIn: string[]): string {
  const names = [...new Set(usedIn.map(s => s.split(' › ')[0]))];
  if (!names.length) return '';
  return names.length === 1 ? names[0] : `${names[0]} and ${names.length - 1} more`;
}

/** The primary button is enabled only when every named variable has a non-blank value. */
export function allValuesTyped(names: string[], values: Record<string, string>): boolean {
  return names.every(n => (values[n] ?? '').trim() !== '');
}

/** A request as the scans below read it (a saved one or an open tab). */
interface Scanned { url?: unknown; params?: unknown; headers?: unknown; body?: any }

/**
 * Every variable name a request uses: `{{name}}` in the URL, params, headers and body text (names trimmed),
 * plus the file variable each form-data File row and the binary body names (`{ var: name }`).
 */
export function usedVariableNames(req: Scanned | null | undefined): Set<string> {
  const names = new Set<string>();
  if (!req) return names;
  for (const part of [req.url, req.params, req.headers, req.body]) {
    if (part == null || part === '') continue;
    for (const m of (typeof part === 'string' ? part : JSON.stringify(part)).matchAll(/\{\{([^{}"]+)\}\}/g)) { const n = m[1].trim(); if (n && !n.startsWith('$')) names.add(n); }
  }
  for (const row of Array.isArray(req.body?.formData) ? req.body.formData : []) if (row?.type === 'file' && typeof row.var === 'string' && row.var) names.add(row.var);
  if (typeof req.body?.binary?.var === 'string' && req.body.binary.var) names.add(req.body.binary.var);
  return names;
}

/** The fields of `req` that change when the variable `from` is renamed to `to` (text and file rows), or null. */
export function renameVariable<T extends Scanned>(req: T, from: string, to: string): Partial<T> | null {
  if (!usedVariableNames(req).has(from)) return null;
  const text = (s: string) => s.replace(/\{\{([^{}]+)\}\}/g, (all, n) => (n.trim() === from ? `{{${to}}}` : all));
  const walk = (v: any): any => (typeof v === 'string' ? text(v) : Array.isArray(v) ? v.map(walk)
    : v && typeof v === 'object' && !(v instanceof Blob) ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, k === 'var' && x === from ? to : walk(x)])) : v);
  const out: any = {};
  for (const k of ['url', 'params', 'headers', 'body'] as const) {
    if ((req as any)[k] == null) continue;
    const next = walk((req as any)[k]);
    if (JSON.stringify(next) !== JSON.stringify((req as any)[k])) out[k] = next;
  }
  return out;
}

// ---- Public share page ------------------------------------------------------------------------
// The recipient of a share link has no workspace: values come from the link (frozen at creation),
// and from what they type, kept in this browser tab only (sessionStorage, never sent anywhere).

export type VarLookup = (name: string) => string | undefined;

/** The place a recipient's typed values live: per tab, keyed by link. */
export const shareVarsKey = (shortId: string) => `reqspace.share.${shortId}.vars`;

/** Session value first, then the link's value; an empty string counts as "not set". */
export function makeShareLookup(session: Record<string, string>, linkVars: { key: string; value: string | null }[]): VarLookup {
  return (name) => {
    if (session[name]) return session[name];
    const v = linkVars.find(x => x.key === name)?.value;
    return v ? v : undefined;
  };
}

/** "Send with blanks": the named variables with no value count as empty text, not as the literal `{{name}}`. */
export function withBlanks(lookup: VarLookup, blanks: string[]): VarLookup {
  return (name) => lookup(name) ?? (blanks.includes(name) ? '' : undefined);
}

/** Replaces `{{name}}` from the lookup, then dynamic `{{$x}}` names; anything still unknown stays as written. */
export function substituteVars(text: string, lookup: VarLookup): string {
  return expandVariables(text, lookup);
}

/** Splits a URL into plain text and `{{var}}` pieces so the page can draw the variables as chips. */
export function splitVarChips(text: string): { type: 'text' | 'var'; value: string }[] {
  const out: { type: 'text' | 'var'; value: string }[] = [];
  let last = 0;
  for (const m of (text || '').matchAll(/\{\{([^{}"]+)\}\}/g)) {
    if (m.index! > last) out.push({ type: 'text', value: text.slice(last, m.index) });
    out.push({ type: 'var', value: m[1].trim() });
    last = m.index! + m[0].length;
  }
  if (last < (text || '').length) out.push({ type: 'text', value: text.slice(last) });
  return out;
}

/** The first non-dynamic variable in the host part of the URL that has no value, or null. A request to "https:///x" must not go out. */
export function emptyHostVariable(url: string, lookup: VarLookup): string | null {
  const m = /^\s*(?:[a-z][a-z0-9+.-]*:)?\/\/([^/?#]*)/i.exec(url || '') ?? /^\s*([^/?#]*)/.exec(url || '');
  const host = m ? m[1] : '';
  for (const v of host.matchAll(/\{\{([^{}"]+)\}\}/g)) {
    const name = v[1].trim();
    if (!name.startsWith('$') && !lookup(name)) return name;
  }
  return null;
}

/** The host of a URL as the browser reads it (lowercase, IPv6 without brackets), or '' when it does not parse. */
function hostOf(url: string): string {
  try { return new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(url) ? url : 'http://' + url).hostname.toLowerCase().replace(/^\[|\]$/g, ''); } catch { return ''; }
}

/** `loopback` (the visitor's own computer), `private` (a private network, link-local) or null (a public address). */
export function privateTargetKind(url: string): 'loopback' | 'private' | null {
  const host = hostOf(url);
  if (!host) return null;
  if (host === 'localhost' || host.endsWith('.localhost') || host === '::1') return 'loopback';
  if (host.endsWith('.local')) return 'private';
  const p = host.split('.').map(Number);
  if (p.length === 4 && p.every(n => Number.isInteger(n) && n >= 0 && n <= 255)) {
    if (p[0] === 127) return 'loopback';
    return p[0] === 10 || p[0] === 0 || (p[0] === 192 && p[1] === 168) || (p[0] === 172 && p[1] >= 16 && p[1] <= 31) || (p[0] === 169 && p[1] === 254) ? 'private' : null;
  }
  return /^f[cd][0-9a-f]{2}:/.test(host) || host.startsWith('fe80:') ? 'private' : null;
}

/** localhost, loopback, private ranges and link-local: a shared link that points at the recipient's own network. */
export function isPrivateTarget(url: string): boolean {
  return privateTargetKind(url) !== null;
}

/**
 * Whether the page should tell the visitor a request goes to their own computer or network. Not when the target is the
 * host serving this page (a reqSpace on localhost or an intranet calling its own API), and not when the page itself is
 * on a private network and the target is too (only loopback is still worth saying there).
 */
export function privateTargetNotice(url: string, pageHost: string): 'loopback' | 'private' | null {
  const kind = privateTargetKind(url);
  if (!kind) return null;
  const page = hostOf(pageHost);
  if (page && hostOf(url) === page) return null;
  if (page && privateTargetKind(page) && kind !== 'loopback') return null;
  return kind;
}

/** `host:port` of a URL as written (the port only when there is one), for the "Their address is ..." line. */
export function hostPort(url: string): string {
  try { return new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(url) ? url : 'http://' + url).host; } catch { return url; }
}

/**
 * The public view keeps a header or auth value only when it is a `{{placeholder}}`. This turns the safe view
 * (headers list, auth object, body object) into what the transport sends, resolving placeholders from the lookup.
 */
export function buildShareSend(req: any, lookup: VarLookup) {
  const sub = (s: unknown) => substituteVars(String(s ?? ''), lookup);
  const headers: Record<string, string> = {};
  for (const h of Array.isArray(req.headers) ? req.headers : []) {
    if (h?.key && h.enabled !== false) headers[sub(h.key)] = sub(h.value);
  }
  let url = sub(req.url);
  const a = req.auth;
  const has = (k: string) => !Object.keys(headers).some(x => x.toLowerCase() === k);
  if (a?.type === 'bearer' && a.bearer?.token && has('authorization')) headers.Authorization = `${a.bearer.prefix || 'Bearer'} ${sub(a.bearer.token)}`;
  else if (a?.type === 'basic' && a.basic?.username && has('authorization')) headers.Authorization = 'Basic ' + btoa(unescape(encodeURIComponent(`${sub(a.basic.username)}:${sub(a.basic.password)}`)));
  else if (a?.type === 'apikey' && a.apikey?.key) {
    if (a.apikey.in === 'query') url += (url.includes('?') ? '&' : '?') + encodeURIComponent(sub(a.apikey.key)) + '=' + encodeURIComponent(sub(a.apikey.value));
    else headers[sub(a.apikey.key)] = sub(a.apikey.value);
  }
  let body: any;
  const b = req.body;
  if (b?.mode === 'raw') {
    body = sub(b.raw);
    const rawType: Record<string, string> = { json: 'application/json', xml: 'application/xml', html: 'text/html', javascript: 'application/javascript', text: 'text/plain' };
    if (has('content-type')) headers['Content-Type'] = rawType[b.rawLanguage ?? 'json'] || 'text/plain';
  } else if (b?.mode === 'urlencoded') {
    const p = new URLSearchParams();
    for (const i of b.urlencoded || []) if (i.enabled !== false && i.key) p.append(sub(i.key), sub(i.value));
    body = p.toString();
    if (has('content-type')) headers['Content-Type'] = 'application/x-www-form-urlencoded';
  } else if (b?.mode === 'form-data') {
    const items = (b.formData || []).filter((i: any) => i.enabled !== false && i.key && i.type !== 'file').map((i: any) => ({ type: 'text', key: sub(i.key), value: sub(i.value) }));
    body = items.length ? { _isFormData: true, items } : undefined;
  } else if (b?.mode === 'graphql') {
    body = JSON.stringify({ query: sub(b.graphql?.query), variables: sub(b.graphql?.variables) });
    if (has('content-type')) headers['Content-Type'] = 'application/json';
  }
  // WS-Security goes into the message, after its variables are filled. Without what it needs, the body goes as it is.
  let wsseNote: string | undefined;
  if (a?.type === 'wsse') {
    const w = { ...a.wsse, username: sub(a.wsse?.username), password: sub(a.wsse?.password) };
    const text = typeof body === 'string' ? body : '';
    const reason = wsseReason(b?.mode, text, w.username);
    if (wsseTtlProblem(w)) wsseNote = 'Sent without the WS-Security header: the timestamp needs a number of seconds from 1 to 86400.';
    else if (reason) wsseNote = sentWithoutNote(reason);
    else body = buildWsse(text, w).xml;
  }
  return { method: req.method || 'GET', url, headers, body, ...(wsseNote ? { wsseNote } : {}) };
}

/** Which of the link's needed variables the recipient still has to supply (no session value, no link value). */
export function neededShareVariables(used: string[], lookup: VarLookup): string[] {
  return used.filter(n => !n.startsWith('$') && !lookup(n));
}

// ── Servers: Test and Production on one link (public-link-clarity §4) ──
export interface ShareServer { name: string; address: string; live: boolean; default?: boolean }

/** Where the visitor's server choice lives: per tab, keyed by link (like typed values). */
export const shareServerKey = (shortId: string) => `reqspace.share.${shortId}.server`;

/** `scheme://host[:port]` of a URL as written, lowercase, or '' when it does not start with one. */
export function originOf(url: string): string {
  const m = /^\s*([a-z][a-z0-9+.-]*:\/\/[^/?#\s]+)/i.exec(url || '');
  return m ? m[1].toLowerCase() : '';
}

/** The `{{name}}` a URL starts with (its host variable), or null. */
export function leadingVariable(url: string): string | null {
  const m = /^\s*\{\{\s*([^{}]+?)\s*\}\}/.exec(url || '');
  return m && !m[1].startsWith('$') ? m[1] : null;
}

/** The variable the requests put in front of their path: the most used one, else `baseUrl`. */
export function hostVariableOf(urls: string[]): string {
  const n = new Map<string, number>();
  for (const u of urls) { const v = leadingVariable(u); if (v) n.set(v, (n.get(v) ?? 0) + 1); }
  return [...n].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 'baseUrl';
}

/** Whether a written URL is on a server's address: same scheme + host, and under the address's own path if it has one. */
export function onAddress(url: string, address: string): boolean {
  const base = address.trim().replace(/\/+$/, '').toLowerCase();
  if (!originOf(base)) return false;
  const u = (url || '').trim().toLowerCase();
  return u.startsWith(base) && /^($|[/?#])/.test(u.slice(base.length));
}

/**
 * What the servers change: requests that start with `{{hostVar}}` follow the choice; the others are listed, with the
 * server whose address equals theirs when there is one.
 */
export function serverCoverage<R extends { url: string }>(requests: R[], hostVar: string, servers: { name: string; address: string }[]) {
  const hard = requests.filter(r => leadingVariable(r.url) !== hostVar).map(r => {
    const s = servers.find(x => x.address && onAddress(r.url, x.address));
    return { req: r, match: s ? { name: s.name, address: s.address } : null };
  });
  return { total: requests.length, uses: requests.length - hard.length, hard };
}

/** The URL with the server's address in front replaced by `{{hostVar}}` (call it only when `onAddress`). */
export function withHostVariable(url: string, address: string, hostVar: string): string {
  const u = url.trim();
  return `{{${hostVar}}}` + u.slice(address.trim().replace(/\/+$/, '').length);
}

/** The server the page starts on or the visitor picked: 'other', or a server's name (the default when unknown). */
export function pickedServer(servers: ShareServer[], pick: string | undefined): ShareServer | 'other' | null {
  if (!servers.length) return null;
  if (pick === 'other' && servers.length > 1) return 'other';
  return servers.find(s => s.name === pick) ?? servers.find(s => s.default) ?? servers[0];
}

/** POST, PUT, PATCH and DELETE to a live server through the host variable are asked about first. */
export function needsLiveConfirm(req: { method?: string; url: string }, server: ShareServer | 'other' | null, hostVar: string): boolean {
  return !!server && server !== 'other' && server.live && /^(POST|PUT|PATCH|DELETE)$/i.test(req.method || 'GET') && leadingVariable(req.url) === hostVar;
}
