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

// The server has built-in copies of these (server/src/utils/wellKnownSchemas.ts): never fetched, often unreachable.
const WELL_KNOWN_URLS = [
  'schemas.xmlsoap.org/soap/encoding', 'www.w3.org/2001/xml.xsd', 'www.w3.org/2009/01/xml.xsd', 'www.w3.org/xml/1998/namespace',
  'www.w3.org/2005/05/xmlmime', 'www.w3.org/2005/05/xmlmime.xsd', 'www.w3.org/2006/03/addressing/ws-addr.xsd', 'www.w3.org/2005/08/addressing/ws-addr.xsd',
  'www.w3.org/2005/08/addressing', 'docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-utility-1.0.xsd',
  'docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-secext-1.0.xsd', 'www.w3.org/tr/2002/rec-xmldsig-core-20020212/xmldsig-core-schema.xsd',
  'www.w3.org/tr/xmldsig-core/xmldsig-core-schema.xsd', 'www.w3.org/tr/xmldsig-core1/xmldsig-core-schema.xsd', 'www.w3.org/2000/09/xmldsig',
];
export const isWellKnownSchemaUrl = (u: string) => WELL_KNOWN_URLS.includes(u.trim().replace(/^https?:\/\//i, '').replace(/[#/]+$/, '').toLowerCase());
/** A relative location named like one of those files (xmldsig-core-schema.xsd): the server uses its copy unless the user adds the file. */
const isWellKnownSchemaFile = (loc: string) => { const n = basenameOf(loc).toLowerCase(); return n.endsWith('.xsd') && WELL_KNOWN_URLS.some((u) => u.endsWith(`/${n}`)); };
// Windows-style locations (..\\xsd\\types.xsd, C:\\wsdl\\types.xsd) name their file after the last \\ too.
const basenameOf = (s: string) => { const b = (s.split(/[?#]/)[0].split(/[\\/]/).pop() || '').trim(); try { return decodeURIComponent(b); } catch { return b; } };

/** WCF names every import Service.svc and tells them apart by the query: ?wsdl=wsdl0, ?xsd=xsd2 -> { key: 'xsd2', ext: 'xsd' }. */
const queryKey = (u: string): { key: string; ext: string } | null => {
  try {
    const q = new URL(u).searchParams;
    for (const ext of ['wsdl', 'xsd']) { const v = q.get(ext); if (v) return { key: v.toLowerCase(), ext }; }
  } catch { /* not a URL */ }
  return null;
};
const stem = (name: string) => name.toLowerCase().replace(/\.[^.]*$/, '');

/**
 * The file name an absolute import is matched by when the user adds it as a file: http://h/a/types.xsd -> types.xsd;
 * a WCF import by its query, http://h/Service.svc?xsd=xsd2 -> *xsd2.xsd (any name ending in xsd2, e.g. Service.svc.xsd2.xsd).
 */
export const remoteFileName = (u: string): string => {
  const q = queryKey(u);
  if (q) return `*${q.key}.${q.ext}`;
  try { return basenameOf(new URL(u).pathname); } catch { return basenameOf(u); }
};

/**
 * WCF-PICK-FILE: the name a file the user chose by hand for one import is added under, so the matching above takes it for
 * that import: a WCF import by its query (Service.svc?xsd=xsd2 -> xsd2.xsd), any other by its file name.
 */
export const nameForImport = (loc: string): string => {
  const q = isHttp(loc) ? queryKey(loc) : null;
  return q ? `${q.key}.${q.ext}` : isHttp(loc) ? remoteFileName(loc) : basenameOf(loc);
};

/** R5-WSDL-REIMPORT-DUP: the note for a collection that has the name of one already there (a re-import), else null. */
export function sameNameNote(name: string, existing: string[]): string | null {
  return existing.includes(name) ? `A collection named “${name}” already exists in this workspace. To update that one from this WSDL, use Refresh WSDL on it instead of importing again.` : null;
}

/**
 * R5-WSDL-XSD-SLOT: a file for a *.xsd slot must be a schema (root xs:schema), one for a *.wsdl slot a WSDL (root
 * definitions). A message when it is the other kind, else null (other extensions are not checked).
 */
export function slotProblem(slot: string, content: string): string | null {
  const root = /<(?![?!])(?:[\w.-]+:)?([\w.-]+)/.exec(content.replace(/<!--[\s\S]*?-->/g, ''))?.[1];
  if (!root) return null;
  const want = /\.xsd$/i.test(slot) ? 'schema' : /\.wsdl$/i.test(slot) ? 'definitions' : null;
  if (!want || root === want || (want === 'definitions' && root === 'description')) return null;
  const kind = root === 'schema' ? 'a schema (xsd)' : root === 'definitions' ? 'a WSDL' : `an XML document with root <${root}>`;
  return `This file is ${kind}, not ${want === 'schema' ? 'a schema' : 'a WSDL'}, so it cannot be used for ${slot}.`;
}

/** The added file (not in `taken`) that stands for an absolute import: by the query (WCF), else by the file name. */
function remoteExtraFor<E extends { name: string }>(u: string, extras: E[], taken: Set<string>): E | undefined {
  const free = extras.filter((e) => !taken.has(e.name));
  const q = queryKey(u);
  const byQuery = q && free.find((e) => { const s = stem(e.name); return s.endsWith(q.key) && !/[a-z0-9]/.test(s.charAt(s.length - q.key.length - 1)); });
  if (byQuery) return byQuery;
  let path = '';
  try { path = basenameOf(new URL(u).pathname); } catch { path = basenameOf(u); }
  return free.find((e) => e.name.toLowerCase() === path.toLowerCase());
}

/** Which added file stands for each absolute import: each file for the first import it matches. */
export function matchRemoteExtras(urls: string[], extras: { name: string }[]): Map<string, string> {
  const out = new Map<string, string>();
  const taken = new Set<string>();
  for (const u of urls) {
    const e = remoteExtraFor(u, extras, taken);
    if (e) { taken.add(e.name); out.set(u, e.name); }
  }
  return out;
}

/**
 * What an uploaded / pasted WSDL still needs: every relative reference, followed through the files the user added
 * (matched by file name). Absolute http(s) references are fetched at import time and are not listed.
 */
export function planWsdlBundle(main: { content: string; url?: string }, extras: { name: string; content: string }[]): { rows: { location: string; extra?: string }[]; unused: string[]; remote: string[] } {
  const rows: { location: string; extra?: string }[] = [];
  const remote: string[] = [];
  const used = new Set<string>();
  const seenDocs = new Set<string>();
  const queue = [main.content];
  while (queue.length) {
    const content = queue.shift()!;
    for (const loc of listWsdlRefs(content)) {
      if (isHttp(loc)) {
        if (isWellKnownSchemaUrl(loc) || remote.includes(loc)) continue;
        remote.push(loc);
        // An added file of its name stands for it (EXPLORE-R3-WSDL-3): followed, and not "unused".
        const extra = extras.find((e) => e.name === matchRemoteExtras(remote, extras).get(loc));
        if (extra && !seenDocs.has(extra.name)) { seenDocs.add(extra.name); used.add(extra.name); queue.push(extra.content); }
        continue;
      }
      if (rows.some((r) => r.location === loc)) continue;
      const extra = extras.find((e) => e.name.toLowerCase() === basenameOf(loc).toLowerCase());
      if (!extra && isWellKnownSchemaFile(loc)) continue;
      rows.push(extra ? { location: loc, extra: extra.name } : { location: loc });
      if (extra && !seenDocs.has(extra.name)) { seenDocs.add(extra.name); used.add(extra.name); queue.push(extra.content); }
    }
  }
  return { rows, unused: extras.filter((e) => !used.has(e.name)).map((e) => e.name), remote };
}

/** R5-WSDL-IMPORT-ERRORS: a browser's bare "Failed to fetch" becomes a reason the user can act on. */
export function fetchFailure(url: string, message: string): string {
  if (/timed out/i.test(message)) return `Could not load ${url} (timed out after ${FETCH_TIMEOUT_MS / 1000} s)`;
  if (/failed to fetch|network ?error|load failed|^network error$/i.test(message)) {
    let host = url;
    try { host = new URL(url).host; } catch { /* keep the url */ }
    return `Could not load ${url} (could not reach ${host} from this browser)`;
  }
  return `Could not load ${url} (${message})`;
}

async function defaultFetchText(url: string): Promise<string> {
  // From the user's own machine (not the server) so internal hosts work and the server is not a request relay.
  const { getTransport, normalizeRequestUrl } = await import('../transport');
  // A file that cannot be fetched or never answers is named, so the user knows which of the imports it was.
  let r;
  try {
    r = await getTransport().send({ method: 'GET', url: normalizeRequestUrl(url), timeout: FETCH_TIMEOUT_MS });
  } catch (e) {
    throw new Error(fetchFailure(url, (e as Error)?.message || 'network error'));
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
  /**
   * Hosts (URL.host) the user allowed to be fetched from this machine. Any other host (for a URL import: other than the
   * WSDL's own host) is not requested, only listed in `remote` for the user to confirm, at every level of the imports.
   */
  allowHosts?: string[];
}

/**
 * `failed`: imports that could not be fetched. The rest is still collected; a file the user adds with the same
 * name takes the place of one (it keeps the import's URL so the server resolves it).
 */
export async function collectWsdlBundle(input: CollectInput): Promise<{ files: BundleFile[]; missing: string[]; failed: { location: string; reason: string }[]; remote: string[] }> {
  const fetchText = input.fetchText ?? defaultFetchText;
  const files: BundleFile[] = [];
  const missing: string[] = [];
  const failed: { location: string; reason: string }[] = [];
  const remote: string[] = [];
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
  const allowed = new Set((input.allowHosts ?? []).map((h) => h.toLowerCase()));
  if (input.url) { try { allowed.add(new URL(input.url.trim()).host.toLowerCase()); } catch { /* fetchText reports the bad URL */ } }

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
  // An added file stands for one absolute import only (WCF names every one of them Service.svc).
  const remoteExtras = new Set<string>();
  const extraForRemote = (url: string) => {
    const e = remoteExtraFor(url, input.extras ?? [], remoteExtras);
    if (e) remoteExtras.add(e.name);
    return e;
  };

  while (queue.length) {
    const parent = queue.shift()!;
    for (const loc of listWsdlRefs(parent.content)) {
      let abs: string | null = null;
      try { abs = new URL(loc, parent.url).href; } catch { abs = null; }
      if (abs && isHttp(abs)) {
        abs = strip(abs);
        if (byUrl.has(abs) || isWellKnownSchemaUrl(abs)) continue;
        // A host the user has not allowed (loopback, an intranet address, any other host): no request goes out until they do.
        const name = basenameOf(new URL(abs).pathname) || `file${files.length}.xsd`;
        if (!allowed.has(new URL(abs).host.toLowerCase())) {
          // ...unless the user added it as a file (matched by file name): that file is used, nothing is fetched.
          const extra = extraForRemote(abs);
          if (extra) { byUrl.add(abs); queue.push(add({ name: extra.name, url: abs, content: extra.content })); continue; }
          if (!remote.includes(abs)) remote.push(abs);
          continue;
        }
        byUrl.add(abs);
        let content: string;
        try { content = await fetchText(abs); } catch (e) {
          const extra = extraForRemote(abs);
          if (extra) { queue.push(add({ name: extra.name, url: abs, content: extra.content })); continue; }
          failed.push({ location: abs, reason: (e as Error)?.message || `Could not load ${abs}` });
          continue;
        }
        queue.push(add({ name, url: abs, content }));
        continue;
      }
      // No base URL (uploaded / pasted) or not http(s): only a file the user added can satisfy it.
      // a one-letter "scheme" is a Windows drive (C:\\...): a path, not a URL
      const extra = !abs || !/^[a-z][a-z0-9+.-]+:/i.test(loc) ? extraByName.get(basenameOf(loc).toLowerCase()) : undefined;
      if (extra) {
        if (addedExtras.has(extra.name)) continue;
        addedExtras.add(extra.name);
        queue.push(add({ name: extra.name, content: extra.content }));
      } else if (!missing.includes(loc) && !isWellKnownSchemaFile(loc)) missing.push(loc);
    }
  }
  return { files, missing, failed, remote };
}

/** Loopback, link-local and private-range hosts (and .local names): pointed out before anything is fetched from them. */
export function isLocalAddress(u: string): boolean {
  let h = '';
  try { h = new URL(u).hostname.toLowerCase().replace(/^\[|\]$/g, ''); } catch { return false; }
  return h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h === '::1' || (h.includes(':') && /^(f[cd]|fe80:)/.test(h))
    || /^(127\.|10\.|0\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(h);
}
