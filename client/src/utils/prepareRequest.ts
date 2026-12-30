/**
 * A saved request turned into what a transport sends. Send, the collection runner and the load tester all go
 * through here. No React, DOM or stores: whatever depends on the app comes in through PrepareContext
 * (see appRequestContext.ts), so a command-line runner can supply its own.
 */
import type { ActiveRequest, RequestAuth, RequestBody } from '../store/requestStore';
import type { TransportRequest } from '../transport/types';
import { applyRequestAuth, folderChainClosestFirst, resolveInheritedAuth } from './requestAuth';
import { stripJsonComments } from './jsonComments';
import { buildUrlWithParams } from './urlParams';
import type { FileValue } from './varScopes';
import { buildWsse, sentWithoutNote, isQuietReason, wsseReason, wsseTtlProblem, type WsseAuth, type WsseMessage } from './wsse';

export interface RequestGroup {
  auth?: RequestAuth | null;
  preRequestScript?: string;
  testScript?: string;
}
export type RequestFolder = RequestGroup & { _id: string; parentFolderId?: string | null };

export type PreparableRequest = Partial<Pick<ActiveRequest, '_id' | 'name' | 'method' | 'url' | 'params' | 'headers' | 'body' | 'auth' | 'settings' | 'folderId'>>;

export interface PrepareContext {
  /** Fills {{variables}}; with `url`, also the `:name` segments of the path. */
  resolve: (text: string, opts?: { url?: boolean }) => string;
  collection?: RequestGroup | null;
  /** Any folders that include the request's chain. */
  folders: RequestFolder[];
  /** The global settings. */
  settings: { followRedirects?: boolean; verifySsl?: boolean; timeout?: number; sendCookies?: boolean; encodeUrl?: boolean };
  cookiesForUrl?: (url: string) => string;
  localProxy?: TransportRequest['localProxy'];
  filePart: (key: string, row: any) => Promise<unknown>;
  binaryBody: (body: RequestBody, headers: Record<string, string>) => Promise<unknown>;
  /** What the pre-request scripts changed: pm.request (diffRequestMods) and req.headers writes. */
  mods?: { url?: string; method?: string; headers?: Record<string, string>; removedHeaders?: string[]; body?: unknown };
  scriptHeaders?: { headerWrites?: Record<string, string>; removedHeaders?: string[] };
  /** The file variables in force (varMap().files) and how to read one. Without them wire() changes nothing. */
  files?: () => Map<string, FileValue>;
  fileVarBytes?: (file: FileValue) => Promise<Uint8Array | null>;
  /** The active environment's name, for the "not set" message. */
  envName?: string;
  /** What to say for a `{{temp.x}}` that has no file here (the CLI has its own words). */
  tempMissing?: (name: string) => string;
  /** The most bytes a file may have to go into a text (6 MB unless given). */
  maxVariableBytes?: number;
}

/** True when `host` is in a comma-separated list: "localhost, .corp.com, *.x.com, host:port" (same rules as NO_PROXY). */
export function hostInList(list: string | undefined, host: string): boolean {
  const h = host.toLowerCase();
  return String(list || '').split(',').map((e) => e.trim().toLowerCase()).filter(Boolean).some((e) => {
    if (e === '*') return true;
    const entry = e.replace(/:\d+$/, '');
    if (entry.startsWith('*.')) return h.endsWith(entry.slice(1));
    if (entry.startsWith('.')) return h.endsWith(entry) || h === entry.slice(1);
    return h === entry;
  });
}

/** The proxy is for this URL: always when it is for all requests, else only for the listed domains. */
export function proxyAppliesTo(lp: { domains?: string }, url: string): boolean {
  if (lp.domains === undefined) return true;
  try { return hostInList(lp.domains, new URL(url).hostname.replace(/^\[|\]$/g, '')); } catch { return false; }
}

/** A Send stopped before the transport: the message is for the user, nothing was sent. */
export class NotSentError extends Error {
  constructor(message: string) { super(message); this.name = 'NotSentError'; }
}

/** A text body after file variables are filled in may be this long (the transports copy it in one message). */
export const MAX_TEXT_BODY_BYTES = 32 * 1024 * 1024;
const MB = 1024 * 1024;
const sizeLabel = (n: number) => (n >= MB ? `${(n / MB).toFixed(1)} MB` : n >= 1024 ? `${Math.round(n / 1024)} KB` : `${n} B`);

function bytesToBase64(bytes: Uint8Array): string {
  if ((bytes as any).toBase64) return (bytes as any).toBase64(); // native in newer browsers
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000) as any);
  return btoa(bin);
}

const FILE_NAME = /\{\{([^{}]+)\}\}/g;
const FILE_NAME_ENCODED = /%7B%7B((?:(?!%7B|%7D).)+?)%7D%7D/gi;

/**
 * The payload with file variables filled in, for the transport only. One pass per text: what was inserted is
 * never scanned again. Auth-made headers (`skip`) are left as they are.
 */
async function fillFiles<P extends { url: string; headers?: Record<string, string>; body?: any }>(payload: P, ctx: PrepareContext, urlencoded: boolean, skip: Set<string>): Promise<P> {
  const files = ctx.files?.() ?? new Map<string, FileValue>();
  // A `{{temp.x}}` with no file behind it (another window, after a reload) must not go out as literal text.
  const tempGone = (name: string) => name.startsWith('temp.') && !files.has(name);
  if (!files.size && !JSON.stringify([payload.url, payload.headers, payload.body?._isBinary ? '' : payload.body]).includes('temp.')) return payload;
  const nameOf = (raw: string, encoded: boolean) => { try { return (encoded ? decodeURIComponent(raw) : raw).trim(); } catch { return ''; } };
  const used = new Set<string>();
  const scan = (text: unknown, encoded = false) => {
    if (typeof text !== 'string' || !text) return;
    for (const m of text.matchAll(encoded ? FILE_NAME_ENCODED : FILE_NAME)) {
      const name = nameOf(m[1], encoded);
      if (tempGone(name)) throw new NotSentError(ctx.tempMissing?.(name) ?? `{{${name}}} was a temporary file of a window that was closed or reloaded. Choose the file again.`);
      if (files.has(name)) used.add(name);
    }
  };
  const headers = Object.entries(payload.headers || {}).filter(([k]) => !skip.has(k));
  const formItems: any[] | null = payload.body?._isFormData ? payload.body.items : null;
  scan(payload.url);
  headers.forEach(([, v]) => scan(v));
  scan(payload.body, urlencoded);
  formItems?.forEach((i) => i.type === 'text' && scan(i.value));
  if (!used.size) return payload;

  const text = new Map<string, string>();
  for (const name of used) {
    const file = files.get(name)!;
    const max = ctx.maxVariableBytes ?? 6144 * 1024;
    if (file.temp && file.size > max) throw new NotSentError(`{{${name}}} is ${sizeLabel(file.size)}: too big for a text body (${+(max / MB).toFixed(1)} MB). Use it in a file field.`);
    const bytes = file.sha256 || file.temp ? await ctx.fileVarBytes?.(file) : null;
    if (file.temp && !bytes) throw new NotSentError(`The file for {{${name}}} can no longer be read. Choose it again.`);
    if (!file.sha256 && !file.temp) throw new NotSentError(`{{${name}}} is not set in ${ctx.envName || 'Global (no environment chosen)'}. Choose an environment that has it.`);
    if (!bytes) throw new NotSentError(`The file of {{${name}}} is no longer stored. Choose it again.`);
    if (file.mode === 'asis') {
      try { text.set(name, new TextDecoder('utf-8', { fatal: true }).decode(bytes)); } // drops a BOM
      catch { throw new NotSentError(`{{${name}}} is not a text file. Switch it to base64.`); }
    } else text.set(name, bytesToBase64(bytes));
  }
  // A urlencoded body holds the name percent-encoded (URLSearchParams), and takes the value the same way.
  const fill = (value: string, encoded = false) => value.replace(encoded ? FILE_NAME_ENCODED : FILE_NAME, (m, raw) => {
    const t = text.get(nameOf(raw, encoded));
    return t === undefined ? m : encoded ? encodeURIComponent(t) : t;
  });
  const body = typeof payload.body === 'string' ? fill(payload.body, urlencoded)
    : formItems ? { ...payload.body, items: formItems.map((i) => (i.type === 'text' && typeof i.value === 'string' ? { ...i, value: fill(i.value) } : i)) }
    : payload.body;
  if (typeof body === 'string' && body.length > MAX_TEXT_BODY_BYTES / 3) {
    const size = new TextEncoder().encode(body).length;
    if (size > MAX_TEXT_BODY_BYTES) throw new NotSentError(`The body is ${sizeLabel(size)} after variables are filled in. A text body can be up to 32 MB.`);
  }
  return { ...payload, url: fill(payload.url), headers: { ...payload.headers, ...Object.fromEntries(headers.map(([k, v]) => [k, fill(v)])) }, body };
}

/** Collection, then folders from the outermost in, then the request. */
export function scriptChain(request: PreparableRequest & RequestGroup, collection: RequestGroup | null | undefined, folders: RequestFolder[]) {
  const chain: (RequestGroup | null | undefined)[] = [collection, ...folderChainClosestFirst(request.folderId, folders).reverse(), request];
  const join = (key: 'preRequestScript' | 'testScript') => chain.map((g) => g?.[key]).filter(Boolean).join('\n\n');
  return { preRequest: join('preRequestScript'), test: join('testScript') };
}

/** pm.request as the scripts see it: the saved request, variables unresolved. */
export function scriptRequest(request: PreparableRequest) {
  const headers: Record<string, string> = {};
  for (const h of request.headers || []) if (h.key && h.enabled) headers[h.key] = h.value;
  const body = request.body;
  return {
    url: request.url || '', method: request.method || 'GET', headers,
    body: body?.mode === 'raw' ? (body.raw ?? '') : undefined,
    id: request._id, name: request.name, bodyDef: body, auth: request.auth,
  };
}

const headerKey = (headers: Record<string, string>, name: string) => Object.keys(headers).find((k) => k.toLowerCase() === name.toLowerCase());
function dropHeader(headers: Record<string, string>, name: string) {
  let key: string | undefined;
  while ((key = headerKey(headers, name)) !== undefined) delete headers[key];
}

/** Puts the request's own values into the `:name` segments of the path; host, port and query are left alone. */
function withPathVariables(url: string, vars: { key: string; value: string }[] | undefined): string {
  if (!vars?.length) return url;
  const [, origin, path, rest] = /^((?:[a-z][a-z0-9+.-]*:\/\/)?[^/?#]*)([^?#]*)([\s\S]*)$/i.exec(url)!;
  return origin + path.replace(/\/:([a-zA-Z0-9_]+)/g, (m, name) => {
    const value = vars.find((v) => v.key === name)?.value;
    return value ? `/${value}` : m;
  }) + rest;
}

/**
 * Percent-encodes what a URL cannot carry (spaces, quotes, non-ASCII, a lone %) after the host. Existing %XX,
 * the delimiters and unresolved {{placeholders}} stay as typed, so an already encoded URL is not encoded twice.
 */
function encodeUrlText(url: string): string {
  const [, origin, rest] = /^((?:[a-z][a-z0-9+.-]*:\/\/)?[^/?#]*)([\s\S]*)$/i.exec(url)!;
  try {
    return origin + rest.replace(/%(?![0-9a-f]{2})|[^a-z0-9\-._~:/?#[\]@!$&'()*+,;=%{}]+/gi, encodeURIComponent);
  } catch {
    return url; // a lone surrogate cannot be encoded: send as typed
  }
}

/** What wire() did about WS-Security. Filled by each call of wire(). */
export interface WsseReport {
  sent?: WsseMessage & { at: Date };
  /** Why the request went without the header. */
  note?: string;
  quiet?: boolean;
}

/** Built last, on the text that goes out: a new nonce and time on every call. */
function addWsse<P extends { body?: any }>(payload: P, mode: string | undefined, auth: WsseAuth, report: WsseReport): P {
  delete report.sent;
  delete report.note;
  delete report.quiet;
  const ttl = wsseTtlProblem(auth);
  if (ttl) throw new NotSentError('The timestamp needs a number of seconds from 1 to 86400.');
  const text = typeof payload.body === 'string' ? payload.body : '';
  const reason = wsseReason(mode, text, auth.username);
  if (reason) {
    report.note = sentWithoutNote(reason);
    report.quiet = isQuietReason(reason);
    return payload;
  }
  const at = new Date();
  report.sent = { ...buildWsse(text, auth, at), at };
  return { ...payload, body: report.sent.xml };
}

/**
 * `payload` is the request as written (a file variable stays `{{name}}`): history, the Console and scripts get it.
 * `wire()` is what the transport sends: the same payload with file variables filled in, or `payload` itself
 * when the request names none.
 */
export async function prepareRequest(request: PreparableRequest, ctx: PrepareContext): Promise<{ payload: Omit<TransportRequest, 'signal'>; baseUrl: string; wire: () => Promise<Omit<TransportRequest, 'signal'>>; wsse: WsseReport }> {
  const { resolve, mods = {} } = ctx;
  const method = mods.method || request.method || 'GET';

  const urlTemplate = mods.url ?? request.url ?? '';
  let baseUrl = resolve(withPathVariables(urlTemplate, request.settings?.pathVariables), { url: true });
  // Saved params the URL does not carry (no "?") would otherwise never be sent.
  if (!urlTemplate.includes('?')) {
    baseUrl = buildUrlWithParams(baseUrl, (request.params || []).map((p) => ({ ...p, key: resolve(p.key), value: resolve(p.value) })));
  }

  // Rows with the same header name (any case) are folded into one comma-separated value (RFC 7230 s3.2.2).
  let headers: Record<string, string> = {};
  for (const h of request.headers || []) {
    if (!h.key || !h.enabled) continue;
    const value = resolve(h.value);
    const existing = headerKey(headers, h.key);
    if (existing) headers[existing] = `${headers[existing]}, ${value}`;
    else headers[h.key] = value;
  }

  const cookie = ctx.settings.sendCookies === true ? ctx.cookiesForUrl?.(baseUrl) : '';
  if (cookie && headerKey(headers, 'cookie') === undefined) headers['Cookie'] = cookie;

  const auth = resolveInheritedAuth(request.auth, folderChainClosestFirst(request.folderId, ctx.folders), ctx.collection);
  const applied = applyRequestAuth({ auth, headers, url: baseUrl, resolve: (v) => resolve(v) });
  // Headers the auth made or changed: file variables are not filled inside them.
  const authHeaders = new Set(Object.keys(applied.headers).filter((k) => applied.headers[k] !== headers[k]));
  headers = applied.headers;
  let url = applied.url;

  const body = request.body;
  const mode = body?.mode;
  const isJson = mode === 'raw' && (body?.rawLanguage ?? 'json') === 'json';
  let payloadBody: any = '';
  // The body mode decides the Content-Type; a differently-cased manual one must not be sent twice.
  if (mode === 'raw') {
    // A script may only replace the body with text: an object here would reach the transport as a file or form body.
    const raw: unknown = typeof mods.body === 'string' ? mods.body : body?.raw ?? '';
    const text = typeof raw === 'string' ? raw : JSON.stringify(raw);
    payloadBody = resolve(isJson ? stripJsonComments(text) : text);
  } else if (mode === 'graphql') {
    const query = resolve(body?.graphql?.query || '');
    const text = resolve(body?.graphql?.variables || '{}');
    let variables: unknown = text;
    try { variables = JSON.parse(text); } catch { /* sent as text */ }
    payloadBody = JSON.stringify({ query, variables });
    dropHeader(headers, 'content-type');
    headers['Content-Type'] = 'application/json';
  } else if (mode === 'urlencoded') {
    const form = new URLSearchParams();
    for (const i of body?.urlencoded || []) if (i.enabled && i.key) form.append(i.key, resolve(i.value));
    payloadBody = form.toString();
    dropHeader(headers, 'content-type');
    headers['Content-Type'] = 'application/x-www-form-urlencoded';
  } else if (mode === 'form-data') {
    const items = [];
    for (const i of body?.formData || []) {
      if (!i.enabled || !i.key) continue;
      // A file that was not saved with the request throws instead of being left out.
      items.push(i.type === 'file' ? await ctx.filePart(i.key, i) : { type: 'text', key: i.key, value: resolve(i.value) });
    }
    // The transport sets multipart/form-data with its own boundary; no rows means no body at all.
    dropHeader(headers, 'content-type');
    payloadBody = items.length ? { _isFormData: true, items } : undefined;
  } else if (mode === 'binary') {
    payloadBody = await ctx.binaryBody(body!, headers);
  }
  // A raw body with no stored language is shown as JSON, so send it as JSON too. A Content-Type the user set wins.
  if (isJson && headerKey(headers, 'content-type') === undefined) headers['Content-Type'] = 'application/json';

  for (const [k, v] of Object.entries(mods.headers || {})) { dropHeader(headers, k); headers[k] = resolve(String(v)); }
  mods.removedHeaders?.forEach((k) => dropHeader(headers, k));
  for (const [k, v] of Object.entries(ctx.scriptHeaders?.headerWrites || {})) { dropHeader(headers, k); headers[k] = v; }
  ctx.scriptHeaders?.removedHeaders?.forEach((k) => dropHeader(headers, k));

  // Off: sent as typed (the transport still encodes what HTTP itself cannot carry).
  if (ctx.settings.encodeUrl ?? true) url = encodeUrlText(url);

  const payload: Omit<TransportRequest, 'signal'> = {
      method,
      url,
      headers,
      body: payloadBody,
      followRedirects: ctx.settings.followRedirects,
      verifySsl: ctx.settings.verifySsl,
      timeout: ctx.settings.timeout ?? 0,
      localProxy: ctx.localProxy && proxyAppliesTo(ctx.localProxy, url) ? ctx.localProxy : undefined,
  };
  // Variables in the name and password are filled now; the header itself is built by wire().
  const wsse = auth?.type === 'wsse'
    ? { ...auth.wsse, username: resolve(auth.wsse?.username || ''), password: resolve(auth.wsse?.password || '') }
    : null;
  const report: WsseReport = {};
  const wire = async () => {
    const filled = await fillFiles(payload, ctx, mode === 'urlencoded', authHeaders);
    return wsse ? addWsse(filled, mode, wsse, report) : filled;
  };
  return { baseUrl, payload, wire, wsse: report };
}
