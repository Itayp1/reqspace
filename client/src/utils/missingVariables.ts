import { expandVariables, MAX_VARIABLE_DEPTH } from './dynamicVars';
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
    const value = valueOf?.(name);
    if (!value || chain.includes(name) || chain.length >= MAX_VARIABLE_DEPTH) return;
    const via = [...chain, name];
    for (const m of value.matchAll(/\{\{([^{}]+)\}\}/g)) {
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
      for (const m of text.matchAll(/\{\{([^{}]+)\}\}/g)) {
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
    for (const m of (typeof part === 'string' ? part : JSON.stringify(part)).matchAll(/\{\{([^{}]+)\}\}/g)) { const n = m[1].trim(); if (n && !n.startsWith('$')) names.add(n); }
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

/** Replaces `{{name}}` from the lookup, then dynamic `{{$x}}` names; anything still unknown stays as written. */
export function substituteVars(text: string, lookup: VarLookup): string {
  return expandVariables(text, lookup);
}

/** Splits a URL into plain text and `{{var}}` pieces so the page can draw the variables as chips. */
export function splitVarChips(text: string): { type: 'text' | 'var'; value: string }[] {
  const out: { type: 'text' | 'var'; value: string }[] = [];
  let last = 0;
  for (const m of (text || '').matchAll(/\{\{([^{}]+)\}\}/g)) {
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
  for (const v of host.matchAll(/\{\{([^{}]+)\}\}/g)) {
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
  return { method: req.method || 'GET', url, headers, body };
}

/** Which of the link's needed variables the recipient still has to supply (no session value, no link value). */
export function neededShareVariables(used: string[], lookup: VarLookup): string[] {
  return used.filter(n => !n.startsWith('$') && !lookup(n));
}
