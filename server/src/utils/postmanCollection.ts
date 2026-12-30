/**
 * Postman / reqSpace collection format (v2.0 and v2.1) <-> this app's
 * collection model.
 *
 * Import used to keep only each request's name and bearer token and create
 * every request as `GET https://example.com`, so importing a file — including
 * one exported from this app — lost the URLs, methods, headers, bodies,
 * scripts and the whole folder tree.
 */
import { isVar, maskRowSecrets, unmask, STRIPPED } from './secretMasks';
import { placeOf, waitFromFile, type ConnectionPlace } from './waitConnection';

export type AuthShape = { type: string; [k: string]: any };
export interface KV { key: string; value: string; enabled: boolean; description?: string; type?: string }

export interface ParsedRequest {
  kind: 'request';
  name: string;
  method: string;
  url: string;
  params: KV[];
  headers: KV[];
  auth: AuthShape;
  body: any;
  preRequestScript: string;
  testScript: string;
  description: string;
  settings: Record<string, any>;
  /** Postman examples (item.response[]), restored as saved responses (snapshots). */
  examples: ParsedExample[];
  /** A link to a WSDL document of the same file (`_reqspace.schemas[].key`); never a database id. */
  schemaLink?: SchemaLink;
  /** The saved Kafka connection a wait uses, by name and path: the importer turns it into an id. */
  waitConnection?: ConnectionPlace;
}

export interface SchemaLink { ref: string; operation: string; generated?: { hash: string; at: string } }

/** A stored WSDL as export takes it (`files`: the stored JSON text). */
export interface ExportSchema { id: string; kind: string; name: string; sourceUrl: string | null; sourceKind: string | null; files: string }

/** A saved response in the shape SnapshotRepository.create takes. */
export interface ParsedExample {
  name: string; description?: string; isSample?: boolean;
  request: { method: string; url: string; params: KV[]; headers: KV[]; auth: AuthShape; body: any };
  response: { status: number; statusText: string; headers: Record<string, string | string[]>; body: string; isBase64?: boolean; bodyTruncated?: boolean; responseTime: number; size: number };
}

export interface ParsedFolder {
  kind: 'folder';
  name: string;
  description: string;
  auth: AuthShape;
  preRequestScript: string;
  testScript: string;
  items: Array<ParsedFolder | ParsedRequest>;
}

export interface ParsedCollection {
  name: string;
  description: string;
  variables: Array<{ key: string; value: string; enabled: boolean }>;
  auth: AuthShape;
  preRequestScript: string;
  testScript: string;
  items: Array<ParsedFolder | ParsedRequest>;
  /** `_reqspace.schemas` as found in the file: not validated yet (the server's import does that). */
  schemas?: unknown[];
  /** `_reqspace.environments`: the names of the environments attached to it (re-attached by name on import). */
  environments?: string[];
}

const RAW_LANGUAGES = new Set(['json', 'text', 'xml', 'html', 'javascript']);
const GENERATED_AUTH_HEADER = 'Generated from Auth tab';
export const MAX_IMPORT_ITEMS = 5000;
/** A request keeps at most 50 saved responses (SnapshotRepository's limit); later examples are left out. */
export const MAX_EXAMPLES_PER_REQUEST = 50;

function str(v: unknown): string {
  if (v == null) return '';
  return typeof v === 'string' ? v : typeof v === 'object' ? JSON.stringify(v) : String(v);
}

function description(v: unknown): string {
  if (v && typeof v === 'object' && 'content' in (v as any)) return str((v as any).content);
  return str(v);
}

function clip(v: string, max: number): string {
  return v.length > max ? v.slice(0, max) : v;
}

function kvList(list: unknown): KV[] {
  if (!Array.isArray(list)) return [];
  return list
    .filter((i: any) => i && typeof i === 'object' && i.key != null && String(i.key) !== '')
    .map((i: any) => {
      const out: KV = { key: String(i.key), value: str(i.value), enabled: !i.disabled };
      const d = description(i.description);
      if (d) out.description = d;
      return out;
    });
}

function headerList(h: unknown): KV[] {
  if (typeof h === 'string') {
    return h.split(/\r?\n/).map(line => {
      const idx = line.indexOf(':');
      if (idx <= 0) return null;
      return { key: line.slice(0, idx).trim(), value: line.slice(idx + 1).trim(), enabled: true };
    }).filter((x): x is KV => !!x && !!x.key);
  }
  return kvList(h);
}

/** v2.1 stores auth params as [{key, value}], v2.0 as a plain object. */
function authParams(raw: unknown): Record<string, string> {
  if (Array.isArray(raw)) {
    const out: Record<string, string> = {};
    for (const p of raw) if (p && p.key != null) out[String(p.key)] = str(p.value);
    return out;
  }
  if (raw && typeof raw === 'object') {
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) out[k] = str(v);
    return out;
  }
  return {};
}

/** `missing` is what an absent auth block means at this level of the tree. */
export function parseAuth(raw: any, missing: 'inherit' | 'none'): AuthShape {
  if (!raw || typeof raw !== 'object' || !raw.type) return { type: missing };
  // A file exported without secrets holds stand-ins: they are not credentials.
  const p = Object.fromEntries(Object.entries(authParams(raw[raw.type])).map(([k, v]) => [k, unmask(v)])) as ReturnType<typeof authParams>;
  switch (raw.type) {
    case 'noauth': return { type: 'none' };
    case 'inherit': return { type: 'inherit' };
    case 'bearer': return { type: 'bearer', bearer: { token: p.token ?? '' } };
    case 'basic': return { type: 'basic', basic: { username: p.username ?? '', password: p.password ?? '' } };
    case 'apikey': return { type: 'apikey', apikey: { key: p.key ?? '', value: p.value ?? '', in: p.in === 'query' ? 'query' : 'header' } };
    case 'oauth2': {
      const oauth2: Record<string, string> = { token: p.accessToken ?? p.token ?? '' };
      for (const k of ['clientId', 'clientSecret', 'authUrl', 'accessTokenUrl', 'scope']) if (p[k]) oauth2[k] = p[k];
      return { type: 'oauth2', oauth2 };
    }
    case 'ntlm': {
      const ntlm: Record<string, string> = {};
      for (const k of ['username', 'password', 'domain', 'workstation']) if (p[k]) ntlm[k] = p[k];
      return { type: 'ntlm', ntlm };
    }
    // Digest, Hawk, AWS and the rest have no equivalent here.
    default: return { type: 'none' };
  }
}

/**
 * WS-Security: Postman has no such type, so it travels as `_reqspace.auth` beside an auth block of `noauth` (or none).
 * A real auth block set in the file since (in Postman) wins.
 */
function authOf(node: any, raw: any, missing: 'inherit' | 'none'): AuthShape {
  const own = node?._reqspace?.auth;
  if (own?.type !== 'wsse' || (raw?.type && raw.type !== 'noauth')) return parseAuth(raw, missing);
  const w = own.wsse && typeof own.wsse === 'object' ? own.wsse : {};
  return {
    type: 'wsse',
    wsse: {
      username: str(w.username), password: str(unmask(w.password)),
      passwordType: w.passwordType === 'digest' ? 'digest' : 'text',
      nonce: w.nonce !== false, timestamp: w.timestamp === true,
      ...(w.ttl !== undefined ? { ttl: str(w.ttl).slice(0, 20) } : {}),
    },
  };
}

/** The `_reqspace.auth` block of a node, or undefined for every type Postman knows. */
function ownAuthOut(auth: AuthShape | undefined, includeSecrets: boolean) {
  if (auth?.type !== 'wsse') return undefined;
  const w = auth.wsse ?? {};
  return { type: 'wsse', wsse: { ...w, password: w.password && !includeSecrets && !isVar(w.password) ? STRIPPED : w.password ?? '' } };
}

function withOwnAuth(node: any, auth: AuthShape | undefined, includeSecrets: boolean) {
  const own = ownAuthOut(auth, includeSecrets);
  if (own) node._reqspace = { ...(node._reqspace ?? {}), auth: own };
}

function scriptOf(events: unknown, listen: 'prerequest' | 'test'): string {
  if (!Array.isArray(events)) return '';
  const ev = events.find((e: any) => e && e.listen === listen && !e.disabled);
  const exec = ev?.script?.exec;
  if (Array.isArray(exec)) return exec.map(str).join('\n');
  return str(exec);
}

function parseUrl(raw: any): { url: string; params: KV[] } {
  if (typeof raw === 'string') {
    const q = raw.indexOf('?');
    const params: KV[] = q === -1 ? [] : raw.slice(q + 1).split('&').filter(Boolean).map(pair => {
      const [k, ...rest] = pair.split('=');
      let key = k, value = rest.join('=');
      try { key = decodeURIComponent(k); value = decodeURIComponent(value); } catch { /* keep as typed */ }
      return { key, value, enabled: true };
    }).filter(p => p.key);
    return { url: raw, params };
  }
  if (raw && typeof raw === 'object') {
    let url = str(raw.raw);
    if (!url) {
      const protocol = raw.protocol ? `${raw.protocol}://` : '';
      const host = Array.isArray(raw.host) ? raw.host.join('.') : str(raw.host);
      const port = raw.port ? `:${raw.port}` : '';
      const path = Array.isArray(raw.path) ? '/' + raw.path.map(str).join('/') : (raw.path ? `/${str(raw.path).replace(/^\//, '')}` : '');
      url = `${protocol}${host}${port}${path}`;
    }
    const params = kvList(raw.query);
    if (!str(raw.raw) && params.length) {
      const enabled = params.filter(p => p.enabled);
      if (enabled.length) url += '?' + enabled.map(p => `${p.key}=${p.value}`).join('&');
    }
    return { url, params };
  }
  return { url: '', params: [] };
}

function parseBody(raw: any): any {
  if (!raw || typeof raw !== 'object' || !raw.mode || raw.disabled) return { mode: 'none' };
  switch (raw.mode) {
    case 'raw': {
      const lang = String(raw.options?.raw?.language || '').toLowerCase();
      const text = str(raw.raw);
      let rawLanguage = RAW_LANGUAGES.has(lang) ? lang : 'text';
      if (!lang) {
        // Older exports carry no language; a body that parses as JSON was JSON.
        try { JSON.parse(text); rawLanguage = 'json'; } catch { /* plain text */ }
      }
      return { mode: 'raw', raw: text, rawLanguage };
    }
    case 'urlencoded':
      return { mode: 'urlencoded', urlencoded: kvList(raw.urlencoded) };
    case 'formdata':
      return {
        mode: 'form-data',
        formData: (Array.isArray(raw.formdata) ? raw.formdata : [])
          .filter((i: any) => i && i.key != null && String(i.key) !== '')
          .map((i: any) => i.type === 'file'
            // The file itself never travels in a collection file.
            ? { key: String(i.key), value: '', enabled: !i.disabled, type: 'file', ...(typeof i.var === 'string' && i.var ? { var: i.var } : {}) }
            : { key: String(i.key), value: str(i.value), enabled: !i.disabled, type: 'text' }),
      };
    case 'file':
      // `var`: the file variable the body is sent from (a reqSpace export).
      return { mode: 'binary', ...(typeof raw.file?.var === 'string' && raw.file.var ? { binary: { var: raw.file.var } } : raw.file?.src ? { binary: { filename: String(raw.file.src).split(/[\\/]/).pop() } } : {}) };
    case 'graphql':
      return {
        mode: 'graphql',
        graphql: {
          query: str(raw.graphql?.query),
          variables: typeof raw.graphql?.variables === 'string' ? raw.graphql.variables : JSON.stringify(raw.graphql?.variables ?? {}, null, 2),
        },
      };
    default:
      return { mode: 'none' };
  }
}

/** Postman examples -> saved responses. reqSpace exports add `_reqspace` (description, sample, binary, truncated); the body cap is the repository's. */
function parseExamples(list: unknown): ParsedExample[] {
  if (!Array.isArray(list)) return [];
  return list.filter((e: any) => e && typeof e === 'object').slice(0, MAX_EXAMPLES_PER_REQUEST).map((e: any) => {
    const o = typeof e.originalRequest === 'string' ? { url: e.originalRequest } : (e.originalRequest && typeof e.originalRequest === 'object' ? e.originalRequest : {});
    const meta = e._reqspace && typeof e._reqspace === 'object' ? e._reqspace : {};
    const { url, params } = parseUrl(o.url);
    const headers: Record<string, string | string[]> = {};
    for (const h of headerList(e.header)) {
      const prev = headers[h.key];
      headers[h.key] = prev === undefined ? h.value : [...(Array.isArray(prev) ? prev : [prev]), h.value];
    }
    const body = typeof e.body === 'string' ? e.body : '';
    return {
      name: clip(str(e.name) || 'Example', 120),
      ...(meta.description ? { description: clip(description(meta.description), 2000) } : {}),
      isSample: !!meta.isSample,
      request: { method: clip((str(o.method) || 'GET').toUpperCase(), 20), url, params, headers: headerList(o.header), auth: authOf(e, o.auth, 'none'), body: parseBody(o.body) },
      response: {
        status: Math.min(999, Math.max(0, Math.trunc(Number(e.code) || 0))), statusText: clip(str(e.status), 200), headers, body,
        isBase64: !!meta.binary, bodyTruncated: !!meta.truncated, responseTime: Math.max(0, Number(e.responseTime) || 0), size: Math.max(0, Number(meta.size) || new TextEncoder().encode(body).length),
      },
    };
  });
}

/**
 * Request settings travel as Postman's own protocolProfileBehavior and url.variable, and what Postman has
 * no field for (timeout, response validation, a saved connection) in `_reqspace`. A WSDL link names a document
 * of the file's top-level `_reqspace.schemas` by key (parseSchemaLink).
 */
function parseSettings(node: any, url: any): Record<string, any> {
  const out: Record<string, any> = {};
  const own = node._reqspace?.settings;
  if (typeof own?.validateResponse === 'boolean') out.validateResponse = own.validateResponse;
  if (own?.connection && typeof own.connection === 'object' && !Array.isArray(own.connection)) out.connection = own.connection;
  const waiting = waitFromFile(own?.waitForMessage);
  if (waiting) out.waitForMessage = waiting.wait;
  const vars = (Array.isArray(url?.variable) ? url.variable : [])
    .map((v: any) => ({ key: str(v?.key ?? v?.id), value: str(v?.value) }))
    .filter((v: { key: string }) => v.key)
    .slice(0, 100);
  if (vars.length) out.pathVariables = vars;
  return out;
}

function parseSchemaLink(raw: any): SchemaLink | undefined {
  if (typeof raw?.ref !== 'string' || typeof raw.operation !== 'string' || raw.operation.length > 512) return undefined;
  const g = raw.generated;
  const generated = typeof g?.hash === 'string' && g.hash.length <= 64 && typeof g.at === 'string' && g.at.length <= 40 ? { generated: { hash: g.hash, at: g.at } } : {};
  return { ref: raw.ref, operation: raw.operation, ...generated };
}

function settingsOut(node: any, settings: any, includeSecrets: boolean, refs: Map<string, string>, connections: Map<string, ConnectionPlace>) {
  const s = settings ?? {};
  const own: Record<string, unknown> = {};
  if (s.waitForMessage) {
    // The connection travels by name and path only, never its id or sign-in.
    const { connectionId, ...wait } = s.waitForMessage;
    const connection = connections.get(String(connectionId));
    own.waitForMessage = { ...wait, ...(connection ? { connection } : {}) };
  }
  if (typeof s.validateResponse === 'boolean') own.validateResponse = s.validateResponse;
  if (s.connection) {
    const { secrets, sioAuth, ...connection } = s.connection;
    own.connection = includeSecrets ? s.connection : connection;
  }
  const ref = refs.get(s.schema?.id);
  if (ref) own.schema = { ref, operation: s.schema.operation, ...(s.schema.generated ? { generated: s.schema.generated } : {}) };
  if (Object.keys(own).length) node._reqspace = { settings: own };
  if (s.pathVariables?.length) node.request.url.variable = s.pathVariables.map((v: any) => ({ key: v.key, value: v.value }));
}

function parseItems(items: unknown, counter: { n: number }): Array<ParsedFolder | ParsedRequest> {
  if (!Array.isArray(items)) return [];
  const out: Array<ParsedFolder | ParsedRequest> = [];
  for (const it of items) {
    if (!it || typeof it !== 'object') continue;
    if (++counter.n > MAX_IMPORT_ITEMS) throw new ImportError(`Collection is too large (more than ${MAX_IMPORT_ITEMS} items)`);
    const node: any = it;
    if (Array.isArray(node.item)) {
      out.push({
        kind: 'folder',
        name: clip(str(node.name) || 'Folder', 255),
        description: description(node.description),
        auth: authOf(node, node.auth, 'inherit'),
        preRequestScript: scriptOf(node.event, 'prerequest'),
        testScript: scriptOf(node.event, 'test'),
        items: parseItems(node.item, counter),
      });
      continue;
    }
    const r = typeof node.request === 'string' ? { url: node.request, method: 'GET' } : (node.request || {});
    const auth = authOf(node, r.auth, 'inherit');
    const { url, params } = parseUrl(r.url);
    let headers = headerList(r.header);
    // Exports made by this app used to add the auth as an extra header too;
    // keeping it alongside the auth block would send it twice.
    if (auth.type !== 'none' && auth.type !== 'inherit') headers = headers.filter(h => h.description !== GENERATED_AUTH_HEADER);
    out.push({
      kind: 'request',
      name: clip(str(node.name) || url || 'Request', 255),
      method: clip((str(r.method) || 'GET').toUpperCase(), 10),
      url,
      params,
      headers,
      auth,
      body: parseBody(r.body),
      preRequestScript: scriptOf(node.event, 'prerequest'),
      testScript: scriptOf(node.event, 'test'),
      description: description(r.description ?? node.description),
      settings: parseSettings(node, r.url),
      waitConnection: waitFromFile(node._reqspace?.settings?.waitForMessage)?.connection,
      examples: parseExamples(node.response),
      schemaLink: parseSchemaLink(node._reqspace?.settings?.schema),
    });
  }
  return out;
}

export class ImportError extends Error {}

export function parsePostmanCollection(json: any): ParsedCollection {
  if (!json || typeof json !== 'object') throw new ImportError('Collection must be a JSON object');
  // Some exports wrap the collection: { collection: { info, item } }.
  const c = json.info || json.item ? json : (json.collection && typeof json.collection === 'object' ? json.collection : json);
  if (!c.info && !Array.isArray(c.item)) throw new ImportError('Not a Postman/reqSpace collection: expected "info" and "item"');
  const counter = { n: 0 };
  return {
    name: clip(str(c.info?.name) || 'Imported collection', 255),
    description: description(c.info?.description ?? c.description),
    variables: (Array.isArray(c.variable) ? c.variable : [])
      .filter((v: any) => v && v.key != null && String(v.key) !== '')
      .map((v: any) => ({ key: String(v.key), value: str(v.value), enabled: !v.disabled })),
    auth: authOf(c, c.auth, 'none'),
    preRequestScript: scriptOf(c.event, 'prerequest'),
    testScript: scriptOf(c.event, 'test'),
    items: parseItems(c.item, counter),
    schemas: Array.isArray(c._reqspace?.schemas) ? c._reqspace.schemas : [],
    environments: (Array.isArray(c._reqspace?.environments) ? c._reqspace.environments : []).filter((n: unknown) => typeof n === 'string' && n).slice(0, 10).map((n: string) => clip(n, 255)),
  };
}

// ── Export ──────────────────────────────────────────────────────────────────

function kvOut(obj: Record<string, unknown>) {
  return Object.entries(obj)
    .filter(([, v]) => v !== undefined && v !== null && v !== '')
    .map(([key, value]) => ({ key, value: String(value), type: 'string' }));
}

export function exportAuth(auth: AuthShape | undefined, includeSecrets: boolean): any {
  if (!auth || !auth.type || auth.type === 'inherit') return undefined;
  const secret = (v: unknown) => (v ? (includeSecrets || isVar(v) ? v : STRIPPED) : v);
  switch (auth.type) {
    case 'none': return { type: 'noauth' };
    case 'bearer': return { type: 'bearer', bearer: kvOut({ token: secret(auth.bearer?.token) }) };
    case 'basic': return { type: 'basic', basic: kvOut({ username: auth.basic?.username, password: secret(auth.basic?.password) }) };
    case 'apikey': return { type: 'apikey', apikey: kvOut({ key: auth.apikey?.key, value: secret(auth.apikey?.value), in: auth.apikey?.in || 'header' }) };
    case 'oauth2': return { type: 'oauth2', oauth2: kvOut({ accessToken: secret(auth.oauth2?.token), clientId: auth.oauth2?.clientId, clientSecret: secret(auth.oauth2?.clientSecret), authUrl: auth.oauth2?.authUrl, accessTokenUrl: auth.oauth2?.accessTokenUrl, scope: auth.oauth2?.scope }) };
    case 'ntlm': return { type: 'ntlm', ntlm: kvOut({ username: auth.ntlm?.username, password: secret(auth.ntlm?.password), domain: auth.ntlm?.domain, workstation: auth.ntlm?.workstation }) };
    // Postman has no "header" auth type (its schema refuses unknown types): the same header as an API key.
    case 'header': return { type: 'apikey', apikey: kvOut({ key: auth.header?.key, value: secret(auth.header?.value), in: 'header' }) };
    default: return { type: 'noauth' };
  }
}

function eventsOut(pre?: string, test?: string) {
  const ev: any[] = [];
  if (pre) ev.push({ listen: 'prerequest', script: { type: 'text/javascript', exec: pre.split('\n') } });
  if (test) ev.push({ listen: 'test', script: { type: 'text/javascript', exec: test.split('\n') } });
  return ev.length ? ev : undefined;
}

function kvItemsOut(list: any[] | undefined) {
  return (list || []).filter(i => i && i.key).map(i => {
    const out: any = { key: i.key, value: i.value ?? '' };
    if (i.description) out.description = i.description;
    if (i.enabled === false) out.disabled = true;
    return out;
  });
}

function bodyOut(body: any) {
  if (!body || !body.mode || body.mode === 'none') return undefined;
  switch (body.mode) {
    case 'raw': return { mode: 'raw', raw: body.raw ?? '', options: { raw: { language: body.rawLanguage || 'json' } } };
    case 'urlencoded': return { mode: 'urlencoded', urlencoded: kvItemsOut(body.urlencoded) };
    case 'form-data': return {
      mode: 'formdata',
      formdata: (body.formData || []).filter((i: any) => i && i.key).map((i: any) => {
        const out: any = { key: i.key, value: i.value ?? '', type: i.type === 'file' ? 'file' : 'text' };
        if (i.enabled === false) out.disabled = true;
        // A row sent from a file variable keeps its name (the command-line runner fills it).
        if (i.type === 'file' && i.var) { out.var = i.var; out.value = ''; }
        return out;
      }),
    };
    // The file itself never travels in a collection file.
    case 'binary': return { mode: 'file', file: body.binary?.var ? { src: '', var: body.binary.var } : { src: body.binary?.filename ?? '' } };
    case 'graphql': return { mode: 'graphql', graphql: { query: body.graphql?.query ?? '', variables: body.graphql?.variables ?? '' } };
    default: return undefined;
  }
}

/** Split like Postman does: Postman, newman and postman-collection build the URL from host/path/query, not raw, so {{baseUrl}}/x needs them too (and {{vars}} stay unencoded). */
function urlOut(url: string, params: any[] | undefined) {
  const out: any = { raw: url || '' };
  const m = /^(?:([^:/?#{}]+):\/\/)?([^/?#]*)([^?#]*)(?:\?[^#]*)?(?:#(.*))?$/.exec(url || '');
  if (m && m[2]) {
    if (m[1]) out.protocol = m[1];
    const host = m[2].replace(/^.*@/, '');
    const port = /:(\d+|\{\{[^}]+\}\})$/.exec(host);
    out.host = (port ? host.slice(0, port.index) : host).split(/\.(?![^{]*\}\})/);
    if (port) out.port = port[1];
    if (m[3]) out.path = m[3].replace(/^\//, '').split('/');
    if (m[4]) out.hash = m[4];
  }
  const query = kvItemsOut(params);
  if (query.length) out.query = query;
  return out;
}

/** A saved response as a Postman example. `s` is a snapshot record, its secrets already masked unless they are exported. */
function exampleOut(s: any, includeSecrets: boolean) {
  const q = s.request ?? {};
  const originalRequest: any = { method: q.method || 'GET', header: kvItemsOut(q.headers), url: urlOut(q.url || '', q.params) };
  const auth = exportAuth(q.auth, includeSecrets);
  if (auth) originalRequest.auth = auth;
  const body = bodyOut(q.body);
  if (body) originalRequest.body = body;
  const header: any[] = [];
  for (const [key, v] of Object.entries(s.response?.headers ?? {})) for (const value of Array.isArray(v) ? v : [v]) header.push({ key, value: String(value) });
  const ct = String(header.find(h => h.key.toLowerCase() === 'content-type')?.value ?? '').toLowerCase();
  const out: any = {
    ...(s._id ? { id: String(s._id) } : {}),
    name: s.name, originalRequest, status: s.response?.statusText ?? '', code: s.response?.status ?? 0,
    // Postman picks the example's pretty-print mode from this.
    _postman_previewlanguage: ['json', 'xml', 'html', 'javascript'].find(l => ct.includes(l)) ?? 'text',
    header, cookie: [], body: s.response?.body ?? '', responseTime: s.response?.responseTime ?? 0,
  };
  const meta: any = {};
  if (s.description) meta.description = s.description;
  if (s.isSample) meta.isSample = true;
  if (s.response?.binary) { meta.binary = true; meta.size = s.response.size; }
  if (s.response?.bodyTruncated) { meta.truncated = true; meta.size = s.response.size; }
  if (ownAuthOut(q.auth, includeSecrets)) meta.auth = ownAuthOut(q.auth, includeSecrets);
  if (Object.keys(meta).length) out._reqspace = meta;
  return out;
}

export function toPostmanCollection(
  collection: any,
  folders: any[],
  requests: any[],
  opts: { includeSecrets: boolean; snapshots?: any[]; schemas?: ExportSchema[]; environments?: string[]; connections?: Map<string, ConnectionPlace> },
) {
  // The Kafka connections the waits may use: this collection's own, plus the ones the caller looked up elsewhere.
  const connections = new Map(opts.connections ?? []);
  for (const r of requests) if (r.method === 'KAFKA') connections.set(String(r._id), placeOf(r.name, r.folderId, folders, collection.name));
  const refs = new Map((opts.schemas ?? []).map((s, i) => [s.id, `s${i + 1}`]));
  const byParent = (parentFolderId: string | null) => {
    const items: any[] = [];
    for (const f of folders.filter(x => (x.parentFolderId ?? null) === parentFolderId).sort((a, b) => (a.order || 0) - (b.order || 0))) {
      const node: any = { name: f.name, item: byParent(f._id) };
      if (f.description) node.description = f.description;
      const auth = exportAuth(f.auth, opts.includeSecrets);
      if (auth) node.auth = auth;
      const ev = eventsOut(f.preRequestScript, f.testScript);
      if (ev) node.event = ev;
      withOwnAuth(node, f.auth, opts.includeSecrets);
      items.push(node);
    }
    for (const row of requests.filter(x => (x.folderId ?? null) === parentFolderId).sort((a, b) => (a.order || 0) - (b.order || 0))) {
      // The auth block stays as it is here: exportAuth writes STRIPPED for it.
      const r = opts.includeSecrets ? row : { ...maskRowSecrets('requests', row), auth: row.auth };
      const request: any = {
        method: r.method || 'GET',
        header: kvItemsOut(r.headers),
        url: urlOut(r.url || '', r.params),
      };
      const auth = exportAuth(r.auth, opts.includeSecrets);
      if (auth) request.auth = auth;
      const body = bodyOut(r.body);
      if (body) request.body = body;
      if (r.description) request.description = r.description;
      const node: any = { name: r.name, request };
      settingsOut(node, r.settings, opts.includeSecrets, refs, connections);
      withOwnAuth(node, r.auth, opts.includeSecrets);
      const ev = eventsOut(r.preRequestScript, r.testScript);
      if (ev) node.event = ev;
      // Saved responses become Postman examples.
      const examples = (opts.snapshots ?? []).filter(sn => sn.requestId === r._id).map(sn => exampleOut(sn, opts.includeSecrets));
      if (examples.length) node.response = examples;
      items.push(node);
    }
    return items;
  };

  const out: any = {
    info: {
      // Postman and Newman name a collection by this id (Newman's reporters, Postman's re-import).
      ...(collection._id ? { _postman_id: String(collection._id) } : {}),
      name: collection.name,
      schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json',
    },
    item: byParent(null),
    variable: ((opts.includeSecrets ? collection : maskRowSecrets('collections', { variables: collection.variables })).variables || []).filter((v: any) => v && v.key).map((v: any) => {
      const o: any = { key: v.key, value: v.value ?? '', type: 'string' };
      if (v.enabled === false) o.disabled = true;
      return o;
    }),
  };
  if (collection.description) out.info.description = collection.description;
  const auth = exportAuth(collection.auth, opts.includeSecrets);
  if (auth && auth.type !== 'noauth') out.auth = auth;
  const ev = eventsOut(collection.preRequestScript, collection.testScript);
  if (ev) out.event = ev;
  // Each linked WSDL document once; validation set, hash and size are rebuilt from `files` on import.
  if (opts.schemas?.length) {
    out._reqspace = { schemas: opts.schemas.map(s => ({ key: refs.get(s.id), kind: s.kind, name: s.name, sourceUrl: s.sourceUrl, sourceKind: s.sourceKind, files: JSON.parse(s.files) })) };
  }
  // The attached environments, by name only (collection-environment-spec): never their values.
  if (opts.environments?.length) out._reqspace = { ...(out._reqspace ?? {}), environments: opts.environments };
  withOwnAuth(out, collection.auth, opts.includeSecrets);
  return out;
}
