import { createHash, randomUUID } from 'crypto';
import { DOMParser, XMLSerializer } from '@xmldom/xmldom';
import type { OperationMeta, PlannedRequest, QName, ValidationSet, WsdlImportPlan } from './wsdlImport';
import { findOperation } from './wsdlSchemas';

/**
 * Refresh WSDL: what changed between the stored WSDL and a newly fetched one (by operation key), which linked requests
 * the user edited since they were generated, and the pieces an apply needs (keep values, keep headers).
 */

export interface GeneratedMark { hash: string; at: string }
type Hdr = { key: string; value: string; enabled?: boolean; [k: string]: unknown };
export interface ReqLike { method?: string; url?: string; headers?: Hdr[]; body?: any }

/** Line endings and whitespace between tags do not count (an editor reformat is not an edit). */
export const canonicalXml = (raw: string): string => String(raw ?? '').replace(/\r\n?/g, '\n').replace(/>\s+</g, '><').trim();

function parts(r: ReqLike) {
  return {
    method: String(r.method || 'GET').trim().toUpperCase(),
    url: String(r.url ?? '').trim(),
    // Every header counts (disabled ones, ones without a key, spaces): an unedited request is overwritten with no backup.
    headers: (r.headers ?? []).filter(Boolean)
      .map((h) => `${h.enabled === false ? '-' : '+'}${String(h.key ?? '').toLowerCase()}:${String(h.value ?? '')}`).sort().join('\n'),
    body: r.body?.mode === 'raw' ? canonicalXml(r.body.raw ?? '') : r.body?.mode && r.body.mode !== 'none' ? JSON.stringify(r.body) : '',
  };
}

/** SHA-256 of the normalised method, URL, all headers and canonical body: what "edited since generated" compares. */
export function generatedHash(r: ReqLike): string {
  const p = parts(r);
  return createHash('sha256').update([p.method, p.url, p.headers, p.body].join('\u0000')).digest('hex');
}

export const generatedMark = (r: ReqLike): GeneratedMark => ({ hash: generatedHash(r), at: new Date().toISOString() });

export const plannedAsRequest = (p: PlannedRequest, url = p.url): ReqLike => ({ method: 'POST', url, headers: p.headers, body: { mode: 'raw', raw: p.body } });

/** Which parts differ (url, headers, body, method). */
export function changedParts(current: ReqLike, original: ReqLike): string[] {
  const a = parts(current), b = parts(original);
  return (['method', 'url', 'headers', 'body'] as const).filter((k) => a[k] !== b[k]);
}

/** The user's headers with SOAPAction / Content-Type set to the generated values (added when missing). */
export function keepHeaders(user: Hdr[], generated: Hdr[]): Hdr[] {
  const out = (user ?? []).map((h) => ({ ...h }));
  for (const g of generated) {
    const i = out.findIndex((h) => String(h.key ?? '').trim().toLowerCase() === g.key.toLowerCase());
    if (i >= 0) out[i] = { ...out[i], value: g.value, enabled: true };
    else out.push({ ...g });
  }
  return out;
}

const ENV_NS = ['http://schemas.xmlsoap.org/soap/envelope/', 'http://www.w3.org/2003/05/soap-envelope'];

function parseQuiet(text: string): any | null {
  if (/<!DOCTYPE/i.test(text)) return null; // never expand anything the user typed
  let bad = false;
  const doc = new DOMParser({ errorHandler: { warning: () => {}, error: () => { bad = true; }, fatalError: () => { bad = true; } } }).parseFromString(text, 'text/xml');
  return bad || !doc?.documentElement ? null : doc;
}

const elementKids = (el: any): any[] => { const out: any[] = []; for (let c = el.firstChild; c; c = c.nextSibling) if (c.nodeType === 1) out.push(c); return out; };
const textOf = (el: any): string => { let s = ''; for (let c = el.firstChild; c; c = c.nextSibling) if (c.nodeType === 3 || c.nodeType === 4) s += c.nodeValue; return s.trim(); };
const isValue = (v: string) => v !== '' && v !== '?';
const hasValue = (el: any): boolean => isValue(textOf(el)) || Array.from(el.attributes ?? []).some((a: any) => a.prefix !== 'xmlns' && a.name !== 'xmlns' && isValue(a.value)) || elementKids(el).some(hasValue);
const isEnv = (el: any, local: string) => el.localName === local && ENV_NS.includes(el.namespaceURI ?? '');

export interface KeptValues {
  xml: string;
  /** The user's body could not be read (not well-formed, a DOCTYPE): nothing was kept. */
  lost: boolean;
  /** Elements with a value that have no place in the new sample. */
  dropped: string[];
}

/**
 * "Keep existing values": the user's values copied into the elements (and attributes) of the new sample that still
 * exist. Elements match by namespace and name, else by local name (a targetNamespace bump); the envelope namespace does
 * not count (SOAP 1.1 -> 1.2); the payload directly in soap:Body matches whatever its name. Repeated elements are
 * repeated in the new sample, and Header blocks (wsse:Security) are carried over when the new sample has none.
 */
export function keepValuesDetail(oldXml: string, newXml: string): KeptValues {
  const n = parseQuiet(newXml);
  if (!n) return { xml: newXml, lost: false, dropped: [] };
  const o = parseQuiet(oldXml);
  if (!o) return { xml: newXml, lost: String(oldXml ?? '').trim() !== '', dropped: [] };
  let changed = false;
  const dropped: string[] = [];
  const merge = (nel: any, old: any) => {
    for (const a of Array.from(nel.attributes ?? []) as any[]) {
      if (a.name === 'xmlns' || a.prefix === 'xmlns') continue;
      const has = old.hasAttributeNS(a.namespaceURI || null, a.localName) || (!a.namespaceURI && old.hasAttribute(a.localName));
      const v = old.getAttributeNS(a.namespaceURI || null, a.localName) || old.getAttribute(a.localName) || '';
      if (has && isValue(v) && v !== a.value) { nel.setAttributeNS(a.namespaceURI || null, a.name, v); changed = true; }
    }
    const nk = elementKids(nel), ok = elementKids(old);
    if (!nk.length && !ok.length) {
      const v = textOf(old);
      if (isValue(v) && v !== textOf(nel)) { while (nel.firstChild) nel.removeChild(nel.firstChild); nel.appendChild(n.createTextNode(v)); changed = true; }
      return;
    }
    if (isEnv(nel, 'Header') && !nk.length && ok.length) {
      for (const k of ok) nel.appendChild(n.importNode(k, true));
      changed = true;
      return;
    }
    const used = new Set<any>();
    const inBody = isEnv(nel, 'Body');
    const oldFor = (k: any): any[] => {
      if (inBody) return ok.filter((x) => !used.has(x)).slice(0, 1);
      const env = ENV_NS.includes(k.namespaceURI ?? '');
      const exact = ok.filter((x) => !used.has(x) && x.localName === k.localName && (env ? ENV_NS.includes(x.namespaceURI ?? '') : (x.namespaceURI ?? '') === (k.namespaceURI ?? '')));
      return exact.length ? exact : ok.filter((x) => !used.has(x) && x.localName === k.localName);
    };
    for (const k of nk) {
      if (used.has(k)) continue;
      const olds = oldFor(k);
      if (!olds.length) continue;
      olds.forEach((x) => used.add(x));
      // The new sample has one of a repeated element: repeat it as often as the user did.
      const siblings = [k];
      if (!inBody && olds.length > 1 && !nk.some((x) => x !== k && x.localName === k.localName && (x.namespaceURI ?? '') === (k.namespaceURI ?? ''))) {
        let after = k;
        const ws = k.previousSibling?.nodeType === 3 && !k.previousSibling.nodeValue.trim() ? k.previousSibling.nodeValue : '';
        for (let i = 1; i < olds.length; i++) {
          const c = k.cloneNode(true);
          const next = after.nextSibling;
          if (ws) nel.insertBefore(n.createTextNode(ws), next);
          nel.insertBefore(c, next);
          siblings.push(c);
          after = c;
        }
        changed = true;
      }
      siblings.forEach((s, i) => { if (olds[i]) merge(s, olds[i]); });
    }
    for (const x of ok) if (!used.has(x) && hasValue(x)) dropped.push(x.localName);
  };
  merge(n.documentElement, o.documentElement);
  return { xml: changed ? new XMLSerializer().serializeToString(n) : newXml, lost: false, dropped };
}

export const keepValues = (oldXml: string, newXml: string): string => keepValuesDetail(oldXml, newXml).xml;

// ───────────────────────── diff ─────────────────────────

export type OpStatus = 'changed' | 'added' | 'removed' | 'same';
export interface OpChange { kind: 'input' | 'soapAction' | 'binding' | 'output' | 'faults' | 'schema'; label: string; from?: string; to?: string; text?: string }
export interface OpDiff { key: string; oldKey: string | null; service: string; port: string; name: string; status: OpStatus; changes: OpChange[]; renamedFrom?: string; input: string | null; output: string | null; oneWay: boolean; soapVersion: string }
export interface PortDiff { service: string; port: string; soapVersion: string; oldAddress: string | null; newAddress: string | null; addressChanged: boolean }

const qs = (q: QName | null | undefined) => (q ? (q.ns ? `{${q.ns}}${q.local}` : q.local) : '');
const portOf = (key: string, op: OperationMeta) => ({ service: op.service ?? (key.includes('/') ? key.slice(0, key.indexOf('/')) : ''), port: op.port ?? key.slice(key.indexOf('/') + 1, key.indexOf('#')) });
const nameOf = (key: string, op: OperationMeta) => op.name ?? key.slice(key.indexOf('#') + 1).replace(/~\d+$/, '');

export function plannedByKey(plan: WsdlImportPlan | null): Map<string, PlannedRequest> {
  const m = new Map<string, PlannedRequest>();
  for (const s of plan?.services ?? []) for (const p of s.ports) for (const r of p.requests) m.set(r.operationKey, r);
  return m;
}

/**
 * Which new operation each stored operation is (null: removed). Not by key alone:
 * - overloads (`op`, `op~2`, ...) of one port pair by input element, then SOAPAction, not by position;
 * - an operation whose service or port was renamed (WCF `BasicHttpBinding_I...` -> `BasicHttpsBinding_I...`) is the
 *   unmatched new operation of the same name with the same input element or SOAPAction (same port, same service, same
 *   address and same SOAP version first).
 */
export function matchOperations(oldSet: ValidationSet, newSet: ValidationSet): Map<string, string | null> {
  const out = new Map<string, string | null>();
  const taken = new Set<string>();
  const oldKeys = Object.keys(oldSet.operations), newKeys = Object.keys(newSet.operations);
  const O = (k: string) => oldSet.operations[k], N = (k: string) => newSet.operations[k];
  const baseOf = (k: string) => k.replace(/~\d+$/, '');
  const pair = (o: string, n: string) => { out.set(o, n); taken.add(n); };
  const same = (a: string, b: string) => !!a && a === b;
  // Pairs what is unambiguous between two lists: equal input element, then equal SOAPAction, then the last one left.
  const pairUp = (olds: string[], news: string[]) => {
    for (const sig of [(o: OperationMeta) => qs(o.inputElement), (o: OperationMeta) => o.soapAction ?? '']) {
      for (const o of olds) {
        if (out.has(o)) continue;
        const want = sig(O(o));
        const c = news.filter((n) => !taken.has(n) && same(sig(N(n)), want));
        const rivals = olds.filter((x) => !out.has(x) && same(sig(O(x)), want));
        if (c.length === 1 && rivals.length === 1) pair(o, c[0]);
      }
    }
    const lo = olds.filter((o) => !out.has(o)), ln = news.filter((n) => !taken.has(n));
    if (lo.length === 1 && ln.length === 1) pair(lo[0], ln[0]);
  };
  // 1. Same service / port / name (an old `port#op` key finds `service/port#op` when only one service has that port).
  const groups = new Map<string, string[]>();
  for (const k of oldKeys) groups.set(baseOf(k), [...(groups.get(baseOf(k)) ?? []), k]);
  for (const [b, olds] of groups) {
    let news = newKeys.filter((n) => baseOf(n) === b);
    if (!news.length) {
      news = newKeys.filter((n) => baseOf(n).endsWith(`/${b}`));
      if (new Set(news.map(baseOf)).size > 1) news = [];
    }
    if (olds.length === 1 && news.length === 1) pair(olds[0], news[0]);
    else if (news.length) pairUp(olds, news);
  }
  // 2. Renamed service or port: same operation name and the same input element or SOAPAction.
  for (const o of oldKeys) {
    if (out.has(o)) continue;
    const op = O(o), name = nameOf(o, op), p = portOf(o, op);
    let c = newKeys.filter((n) => !taken.has(n) && nameOf(n, N(n)) === name && (same(qs(N(n).inputElement), qs(op.inputElement)) || same(N(n).soapAction ?? '', op.soapAction ?? '')));
    for (const prefer of [(n: string) => portOf(n, N(n)).port === p.port, (n: string) => portOf(n, N(n)).service === p.service, (n: string) => !!op.address && N(n).address === op.address, (n: string) => N(n).soapVersion === op.soapVersion]) {
      if (c.length > 1 && c.some(prefer)) c = c.filter(prefer);
    }
    if (c.length) pair(o, c[0]);
  }
  for (const o of oldKeys) if (!out.has(o)) out.set(o, null);
  return out;
}

/** The new key of a stored operation key (old `port#operation` keys included); null: not in the new WSDL. */
export const newKeyFor = (newSet: ValidationSet, key: string, matches?: Map<string, string | null>): string | null =>
  matches?.has(key) ? matches.get(key)! : findOperation(newSet, key)?.[0] ?? null;

/** SOAP-REFRESH-DEFAULT: declared type of each element name in a set's schemas (local names; a name declared with two types is left out). */
function elementTypes(set: ValidationSet): Map<string, string> {
  const seen = new Map<string, string | null>();
  for (const text of Object.values(set.files ?? {})) {
    const doc = parseQuiet(text);
    if (!doc) continue;
    for (const el of Array.from(doc.getElementsByTagNameNS('http://www.w3.org/2001/XMLSchema', 'element')) as any[]) {
      const name = el.getAttribute('name'), type = el.getAttribute('type');
      if (!name) continue;
      const t = type ? type.slice(type.indexOf(':') + 1) : null;
      seen.set(name, seen.has(name) && seen.get(name) !== t ? null : t);
    }
  }
  return new Map([...seen].filter((e): e is [string, string] => !!e[1]));
}

/** Element names inside a sample body's Body (SOAP Envelope / Header / Body left out), in document order. */
function bodyElementNames(xml: string): string[] {
  const doc = parseQuiet(xml);
  if (!doc) return [];
  const out: string[] = [];
  const walk = (el: any) => { if (!['Envelope', 'Header', 'Body'].some((x) => isEnv(el, x))) out.push(el.localName); elementKids(el).forEach(walk); };
  walk(doc.documentElement);
  return [...new Set(out)];
}

/** What changed in an input's sample body, per element: "id: int → long; birthDate removed; email added". */
function elementChanges(ob: string, nb: string, ot: Map<string, string>, nt: Map<string, string>): string[] {
  const o = bodyElementNames(ob), n = bodyElementNames(nb);
  return [
    ...o.filter((x) => n.includes(x) && ot.get(x) && nt.get(x) && ot.get(x) !== nt.get(x)).map((x) => `${x}: ${ot.get(x)} → ${nt.get(x)}`),
    ...o.filter((x) => !n.includes(x)).map((x) => `${x} removed`),
    ...n.filter((x) => !o.includes(x)).map((x) => `${x} added`),
  ];
}

export function diffSchemas(oldSet: ValidationSet, newSet: ValidationSet, oldPlanned: Map<string, PlannedRequest>, newPlanned: Map<string, PlannedRequest>): { operations: OpDiff[]; ports: PortDiff[]; matches: Map<string, string | null> } {
  const operations: OpDiff[] = [];
  const matched = new Set<string>();
  const matches = matchOperations(oldSet, newSet);
  let types: [Map<string, string>, Map<string, string>] | undefined;
  const binding = (o: OperationMeta) => `SOAP ${o.soapVersion} · ${o.style} · ${o.use}`;
  const output = (o: OperationMeta) => (o.oneWay ? 'one-way' : qs(o.outputElement) || 'empty Body');
  const base = (key: string, op: OperationMeta) => ({ ...portOf(key, op), name: nameOf(key, op), input: qs(op.inputElement) || null, output: op.oneWay ? null : qs(op.outputElement) || null, oneWay: !!op.oneWay, soapVersion: op.soapVersion });
  for (const [oldKey, o] of Object.entries(oldSet.operations)) {
    const key = matches.get(oldKey) ?? null;
    if (!key) { operations.push({ key: oldKey, oldKey, ...base(oldKey, o), status: 'removed', changes: [] }); continue; }
    matched.add(key);
    const n = newSet.operations[key];
    const changes: OpChange[] = [];
    if (qs(o.inputElement) !== qs(n.inputElement)) changes.push({ kind: 'input', label: 'Input element', from: qs(o.inputElement) || 'none', to: qs(n.inputElement) || 'none' });
    if ((o.soapAction ?? '') !== (n.soapAction ?? '')) changes.push({ kind: 'soapAction', label: 'SOAPAction', from: o.soapAction ?? '', to: n.soapAction ?? '' });
    if (binding(o) !== binding(n)) changes.push({ kind: 'binding', label: 'Version / style / use', from: binding(o), to: binding(n) });
    if ((o.outputElement !== undefined || o.oneWay !== undefined) && output(o) !== output(n)) changes.push({ kind: 'output', label: 'Output', from: output(o), to: output(n) });
    const faults = (x: OperationMeta) => (x.faults ?? []).map((f) => f.name).join(', ') || 'none';
    if (o.faults && faults(o) !== faults(n)) changes.push({ kind: 'faults', label: 'Faults', from: faults(o), to: faults(n) });
    const ob = oldPlanned.get(oldKey)?.body, nb = newPlanned.get(key)?.body;
    if (ob !== undefined && nb !== undefined && !changes.some((c) => c.kind === 'input')) {
      types ??= [elementTypes(oldSet), elementTypes(newSet)];
      const what = elementChanges(ob, nb, ...types);
      if (what.length || canonicalXml(ob) !== canonicalXml(nb)) {
        changes.push({ kind: 'schema', label: 'Schema', text: `The schema of the input changed: ${what.length ? what.join('; ') : 'the sample body is different'}` });
      }
    }
    const op = portOf(oldKey, o), np = portOf(key, n);
    // A renamed service / port alone is not a change of the operation: its requests only follow the new key.
    const renamedFrom = op.service !== np.service || op.port !== np.port ? `${op.service}/${op.port}` : undefined;
    operations.push({ key, oldKey, ...base(key, n), status: changes.length ? 'changed' : 'same', changes, ...(renamedFrom ? { renamedFrom } : {}) });
  }
  for (const [key, n] of Object.entries(newSet.operations)) {
    if (!matched.has(key)) operations.push({ key, oldKey: null, ...base(key, n), status: 'added', changes: [] });
  }
  const ports = new Map<string, PortDiff>();
  const portEntry = (svc: string, port: string, v: string) => {
    const k = `${svc}/${port}`;
    if (!ports.has(k)) ports.set(k, { service: svc, port, soapVersion: v, oldAddress: null, newAddress: null, addressChanged: false });
    return ports.get(k)!;
  };
  for (const [key, n] of Object.entries(newSet.operations)) { const p = portOf(key, n); portEntry(p.service, p.port, n.soapVersion).newAddress = n.address ?? null; }
  for (const [key, o] of Object.entries(oldSet.operations)) {
    const nk = matches.get(key) ?? null;
    const p = nk ? portOf(nk, newSet.operations[nk]) : portOf(key, o);
    portEntry(p.service, p.port, o.soapVersion).oldAddress ??= o.address ?? null;
  }
  for (const p of ports.values()) p.addressChanged = !!p.oldAddress && !!p.newAddress && p.oldAddress !== p.newAddress;
  return { operations, ports: [...ports.values()], matches };
}

export interface LinkedRequest { _id: string; name: string; folderId: string | null; method: string; url: string; headers: any[]; body: any; settings: any; updatedAt?: Date | string }
export interface RequestReview {
  id: string; name: string; folderId: string | null; method: string;
  operation: string; oldKey: string | null; newKey: string | null;
  /** `gone`: already not in the stored WSDL (marked before): left alone. */
  status: OpStatus | 'gone';
  edited: boolean; editedParts: string[]; urlIsOldAddress: boolean;
  /** The version reviewed: Apply sends it back and is refused when the request changed since. */
  updatedAt: string | null;
}

/** Each request linked to the schema: its operation's status and whether it was edited since it was generated. */
export function reviewRequests(requests: LinkedRequest[], schemaId: string, oldSet: ValidationSet, newSet: ValidationSet, diff: { operations: OpDiff[]; matches?: Map<string, string | null> }, oldPlanned: Map<string, PlannedRequest>): RequestReview[] {
  const statusOf = new Map(diff.operations.filter((o) => o.oldKey).map((o) => [o.oldKey!, o.status]));
  const out: RequestReview[] = [];
  for (const r of requests) {
    const link = r.settings?.schema;
    if (!link || link.id !== schemaId || typeof link.operation !== 'string') continue;
    const oldKey = findOperation(oldSet, link.operation)?.[0] ?? null;
    const newKey = oldKey ? newKeyFor(newSet, oldKey, diff.matches) : newKeyFor(newSet, link.operation);
    const status: RequestReview['status'] = oldKey ? statusOf.get(oldKey) ?? 'same' : newKey ? 'changed' : 'gone';
    const original = oldKey ? oldPlanned.get(oldKey) : undefined;
    let edited = true;
    let editedParts: string[] = [];
    if (original) editedParts = changedParts(r, plannedAsRequest(original));
    if (link.generated?.hash) edited = generatedHash(r) !== link.generated.hash;
    else if (original) edited = editedParts.length > 0;
    if (edited && !editedParts.length) editedParts = ['request'];
    if (!edited) editedParts = [];
    const oldAddress = oldKey ? oldSet.operations[oldKey]?.address : undefined;
    const newAddress = newKey ? newSet.operations[newKey]?.address : undefined;
    // Only a URL that will move counts: the old address, and the new WSDL has another one.
    const urlIsOldAddress = !!oldAddress && String(r.url ?? '').trim() === oldAddress && !!newAddress && newAddress !== oldAddress;
    out.push({ id: r._id, name: r.name, folderId: r.folderId ?? null, method: r.method, operation: link.operation, oldKey, newKey, status, edited, editedParts, urlIsOldAddress, updatedAt: r.updatedAt ? new Date(r.updatedAt).toISOString() : null });
  }
  return out;
}

/**
 * R6-SOAP-REFRESH-READDED: an operation of the new WSDL that a request is already linked to (kept after an earlier
 * refresh dropped it from the WSDL) is not "added": no request is created for it. Marks those operations "same" and
 * returns their keys.
 */
export function linkedAdded(operations: OpDiff[], reviewed: Pick<RequestReview, 'newKey' | 'status'>[]): Set<string> {
  const linked = new Set(reviewed.filter((r) => r.newKey && r.status !== 'removed' && r.status !== 'gone').map((r) => r.newKey!));
  const out = new Set<string>();
  for (const o of operations) if (o.status === 'added' && linked.has(o.key)) { o.status = 'same'; out.add(o.key); }
  return out;
}

// ───────────────────────── preview cache ─────────────────────────

export interface CachedPreview { id: string; schemaId: string; userId: string; baseSha256: string; plan: WsdlImportPlan; sourceUrl: string | null; sourceKind: string; expires: number }
const PREVIEW_TTL_MS = 15 * 60 * 1000;
const MAX_PREVIEWS = 20;
const previews = new Map<string, CachedPreview>();

export function cachePreview(p: Omit<CachedPreview, 'id' | 'expires'>): CachedPreview {
  const now = Date.now();
  // A new review of the same schema by the same user replaces the earlier one (one user cannot push out the others').
  for (const [k, v] of previews) if (v.expires < now || (v.userId === p.userId && v.schemaId === p.schemaId)) previews.delete(k);
  while (previews.size >= MAX_PREVIEWS) previews.delete(previews.keys().next().value as string);
  const entry = { ...p, id: randomUUID(), expires: now + PREVIEW_TTL_MS };
  previews.set(entry.id, entry);
  return entry;
}

/** The review `id` of this schema, made by this user. */
export function takePreview(id: string, schemaId: string, userId: string): CachedPreview | null {
  const p = previews.get(id);
  if (!p || p.schemaId !== schemaId || p.userId !== userId || p.expires < Date.now()) return null;
  return p;
}

export const dropPreview = (id: string) => { previews.delete(id); };
