/**
 * Collects a WSDL and every file it imports, in the browser, so the server never has to fetch anything.
 * Used by the Import dialog (WSDL tab): a URL is followed breadth-first through `getTransport()`; an uploaded or
 * pasted document is completed with files the user adds, matched by file name.
 */
export interface BundleFile { id: string; name: string; url?: string; content: string }

export const MAX_BUNDLE_FILES = 50;
export const MAX_BUNDLE_BYTES = 4 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 20000;

const WSDL_NS = 'http://schemas.xmlsoap.org/wsdl/';
const XSD_NS = 'http://www.w3.org/2001/XMLSchema';

/** wsdl:import@location, then xsd:import / xsd:include / xsd:redefine @schemaLocation (namespace-only imports have none). */
export function listWsdlRefs(content: string): string[] {
  const doc = new DOMParser().parseFromString(content, 'text/xml');
  if (doc.getElementsByTagName('parsererror').length) return [];
  const out: string[] = [];
  const add = (v: string | null) => { if (v && v.trim() && !out.includes(v.trim())) out.push(v.trim()); };
  for (const el of Array.from(doc.getElementsByTagNameNS(WSDL_NS, 'import'))) add(el.getAttribute('location'));
  for (const tag of ['import', 'include', 'redefine']) {
    for (const el of Array.from(doc.getElementsByTagNameNS(XSD_NS, tag))) add(el.getAttribute('schemaLocation'));
  }
  return out;
}

/** Text of an uploaded WSDL/XSD: UTF-16 by its BOM, else the encoding its XML declaration names, else UTF-8. */
export function decodeXmlBytes(input: ArrayBuffer | Uint8Array): string {
  const b = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (b[0] === 0xff && b[1] === 0xfe) return new TextDecoder('utf-16le').decode(b);
  if (b[0] === 0xfe && b[1] === 0xff) return new TextDecoder('utf-16be').decode(b);
  const head = String.fromCharCode(...Array.from(b.subarray(0, 200)));
  const declared = /^(?:﻿|\xEF\xBB\xBF)?\s*<\?xml\b[^>]*\bencoding\s*=\s*["']([A-Za-z0-9._-]+)["']/.exec(head)?.[1];
  if (declared && !/^utf-?(8|16)/i.test(declared)) {
    try { return new TextDecoder(declared).decode(b); } catch { /* unknown label: UTF-8 */ }
  }
  return new TextDecoder('utf-8').decode(b);
}

const isHttp = (u: string) => /^https?:\/\//i.test(u);
const basenameOf = (s: string) => { try { return decodeURIComponent((s.split(/[?#]/)[0].split('/').pop() || '').trim()); } catch { return s; } };

/**
 * What an uploaded / pasted WSDL still needs: every relative reference, followed through the files the user added
 * (matched by file name). Absolute http(s) references are fetched at import time and are not listed.
 */
export function planWsdlBundle(main: { content: string; url?: string }, extras: { name: string; content: string }[]): { rows: { location: string; extra?: string }[]; unused: string[] } {
  const rows: { location: string; extra?: string }[] = [];
  const used = new Set<string>();
  const seenDocs = new Set<string>();
  const queue = [main.content];
  while (queue.length) {
    const content = queue.shift()!;
    for (const loc of listWsdlRefs(content)) {
      if (isHttp(loc) || rows.some((r) => r.location === loc)) continue;
      const extra = extras.find((e) => e.name.toLowerCase() === basenameOf(loc).toLowerCase());
      rows.push(extra ? { location: loc, extra: extra.name } : { location: loc });
      if (extra && !seenDocs.has(extra.name)) { seenDocs.add(extra.name); used.add(extra.name); queue.push(extra.content); }
    }
  }
  return { rows, unused: extras.filter((e) => !used.has(e.name)).map((e) => e.name) };
}

async function defaultFetchText(url: string): Promise<string> {
  // From the user's own machine (not the server) so internal hosts work and the server is not a request relay.
  const { getTransport, normalizeRequestUrl } = await import('../transport');
  // A file that cannot be fetched or never answers is named, so the user knows which of the imports it was.
  let r;
  try {
    r = await getTransport().send({ method: 'GET', url: normalizeRequestUrl(url), timeout: FETCH_TIMEOUT_MS });
  } catch (e) {
    const m = (e as Error)?.message || 'network error';
    throw new Error(`Could not load ${url} (${/timed out/i.test(m) ? `timed out after ${FETCH_TIMEOUT_MS / 1000} s` : m})`);
  }
  if (r.status < 200 || r.status >= 300 || !r.body || r.isBase64) throw new Error(`Could not load ${url} (HTTP ${r.status})`);
  return r.body;
}

export interface CollectInput {
  /** Fetch the main document (and imports) from this URL. */
  url?: string;
  /** Or use this document; relative imports are then matched against `extras` by file name. */
  text?: string;
  name?: string;
  extras?: { name: string; content: string }[];
  fetchText?: (url: string) => Promise<string>;
}

export async function collectWsdlBundle(input: CollectInput): Promise<{ files: BundleFile[]; missing: string[] }> {
  const fetchText = input.fetchText ?? defaultFetchText;
  const files: BundleFile[] = [];
  const missing: string[] = [];
  let bytes = 0;
  const add = (f: Omit<BundleFile, 'id'>): BundleFile => {
    if (files.length >= MAX_BUNDLE_FILES) throw new Error(`The WSDL imports more than ${MAX_BUNDLE_FILES} files`);
    bytes += new TextEncoder().encode(f.content).length; // UTF-8 bytes: what the upload weighs
    if (bytes > MAX_BUNDLE_BYTES) throw new Error('The WSDL and its imports are larger than 4 MB');
    const file = { id: `f${files.length}`, ...f };
    files.push(file);
    return file;
  };
  const strip = (u: string) => { try { const x = new URL(u); x.hash = ''; return x.href; } catch { return u; } };
  const byUrl = new Set<string>();
  const queue: BundleFile[] = [];

  if (input.url) {
    const url = strip(input.url.trim());
    const content = await fetchText(url);
    byUrl.add(url);
    queue.push(add({ name: basenameOf(new URL(url).pathname) || 'service.wsdl', url, content }));
  } else {
    queue.push(add({ name: input.name || 'service.wsdl', content: input.text ?? '' }));
  }
  const extraByName = new Map((input.extras ?? []).map((e) => [e.name.toLowerCase(), e]));
  const addedExtras = new Set<string>();

  while (queue.length) {
    const parent = queue.shift()!;
    for (const loc of listWsdlRefs(parent.content)) {
      let abs: string | null = null;
      try { abs = new URL(loc, parent.url).href; } catch { abs = null; }
      if (abs && isHttp(abs)) {
        abs = strip(abs);
        if (byUrl.has(abs)) continue;
        byUrl.add(abs);
        const content = await fetchText(abs);
        queue.push(add({ name: basenameOf(new URL(abs).pathname) || `file${files.length}.xsd`, url: abs, content }));
        continue;
      }
      // No base URL (uploaded / pasted) or not http(s): only a file the user added can satisfy it.
      const extra = !abs || !/^[a-z][a-z0-9+.-]*:/i.test(loc) ? extraByName.get(basenameOf(loc).toLowerCase()) : undefined;
      if (extra) {
        if (addedExtras.has(extra.name)) continue;
        addedExtras.add(extra.name);
        queue.push(add({ name: extra.name, content: extra.content }));
      } else if (!missing.includes(loc)) missing.push(loc);
    }
  }
  return { files, missing };
}
