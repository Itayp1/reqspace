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
  /** The global settings; the request's own settings override them. */
  settings: { followRedirects?: boolean; verifySsl?: boolean; timeout?: number; sendCookies?: boolean; encodeUrl?: boolean };
  cookiesForUrl?: (url: string) => string;
  localProxy?: TransportRequest['localProxy'];
  filePart: (key: string, row: any) => Promise<unknown>;
  binaryBody: (body: RequestBody, headers: Record<string, string>) => Promise<unknown>;
  /** What the pre-request scripts changed: pm.request (diffRequestMods) and req.headers writes. */
  mods?: { url?: string; method?: string; headers?: Record<string, string>; removedHeaders?: string[]; body?: unknown };
  scriptHeaders?: { headerWrites?: Record<string, string>; removedHeaders?: string[] };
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

export async function prepareRequest(request: PreparableRequest, ctx: PrepareContext): Promise<{ payload: Omit<TransportRequest, 'signal'>; baseUrl: string }> {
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
  headers = applied.headers;
  let url = applied.url;

  const body = request.body;
  const mode = body?.mode;
  const isJson = mode === 'raw' && (body?.rawLanguage ?? 'json') === 'json';
  let payloadBody: any = '';
  // The body mode decides the Content-Type; a differently-cased manual one must not be sent twice.
  if (mode === 'raw') {
    const raw: unknown = mods.body ?? body?.raw ?? '';
    payloadBody = typeof raw === 'string' ? resolve(isJson ? stripJsonComments(raw) : raw) : raw;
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
  if (request.settings?.encodeUrl ?? ctx.settings.encodeUrl ?? true) url = encodeUrlText(url);

  return {
    baseUrl,
    payload: {
      method,
      url,
      headers,
      body: payloadBody,
      followRedirects: request.settings?.followRedirects ?? ctx.settings.followRedirects,
      verifySsl: request.settings?.verifySsl ?? ctx.settings.verifySsl,
      timeout: request.settings?.timeout ?? ctx.settings.timeout ?? 0,
      localProxy: ctx.localProxy,
    },
  };
}
