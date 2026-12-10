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
    headers: (r.headers ?? []).filter((h) => h && h.enabled !== false && String(h.key ?? '').trim())
      .map((h) => `${String(h.key).trim().toLowerCase()}:${String(h.value ?? '').trim()}`).sort().join('\n'),
    body: r.body?.mode === 'raw' ? canonicalXml(r.body.raw ?? '') : r.body?.mode && r.body.mode !== 'none' ? JSON.stringify(r.body) : '',
  };
}

/** SHA-256 of the normalised method, URL, enabled headers and canonical body: what "edited since generated" compares. */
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

/** Path of every element: `{ns}local[n]`; the payload element directly in soap:Body is `*`, so a renamed wrapper still matches. */
function indexElements(doc: any): Map<string, any> {
  const map = new Map<string, any>();
  const walk = (el: any, path: string) => {
    map.set(path, el);
    const kids = elementKids(el);
    const inBody = el.localName === 'Body' && ENV_NS.includes(el.namespaceURI ?? '');
    const seen = new Map<string, number>();
    for (const k of kids) {
      const name = inBody ? '*' : `{${k.namespaceURI ?? ''}}${k.localName}`;
      const n = seen.get(name) ?? 0;
      seen.set(name, n + 1);
      walk(k, `${path}/${name}[${n}]`);
    }
  };
  walk(doc.documentElement, `{${doc.documentElement.namespaceURI ?? ''}}${doc.documentElement.localName}`);
  return map;
}

const textOf = (el: any): string => { let s = ''; for (let c = el.firstChild; c; c = c.nextSibling) if (c.nodeType === 3 || c.nodeType === 4) s += c.nodeValue; return s.trim(); };
const isValue = (v: string) => v !== '' && v !== '?';

/** "Keep existing values": the user's values copied into the elements (and attributes) of the new sample that still exist. */
export function keepValues(oldXml: string, newXml: string): string {
  const o = parseQuiet(oldXml), n = parseQuiet(newXml);
  if (!o || !n) return newXml;
  const before = indexElements(o);
  let changed = false;
  for (const [path, el] of indexElements(n)) {
    const old = before.get(path);
    if (!old) continue;
    for (const a of Array.from(el.attributes ?? []) as any[]) {
      if (a.name === 'xmlns' || a.prefix === 'xmlns') continue;
      const v = old.getAttributeNS(a.namespaceURI || null, a.localName) ?? '';
      if (old.hasAttributeNS(a.namespaceURI || null, a.localName) && isValue(v) && v !== a.value) { el.setAttributeNS(a.namespaceURI || null, a.name, v); changed = true; }
    }
    if (elementKids(el).length || elementKids(old).length) continue;
    const v = textOf(old);
    if (!isValue(v)) continue;
    while (el.firstChild) el.removeChild(el.firstChild);
    el.appendChild(n.createTextNode(v));
    changed = true;
  }
  return changed ? new XMLSerializer().serializeToString(n) : newXml;
}

// ───────────────────────── diff ─────────────────────────

export type OpStatus = 'changed' | 'added' | 'removed' | 'same';
export interface OpChange { kind: 'input' | 'soapAction' | 'binding' | 'output' | 'faults' | 'schema'; label: string; from?: string; to?: string; text?: string }
export interface OpDiff { key: string; oldKey: string | null; service: string; port: string; name: string; status: OpStatus; changes: OpChange[]; input: string | null; output: string | null; oneWay: boolean; soapVersion: string }
export interface PortDiff { service: string; port: string; soapVersion: string; oldAddress: string | null; newAddress: string | null; addressChanged: boolean }

const qs = (q: QName | null | undefined) => (q ? (q.ns ? `{${q.ns}}${q.local}` : q.local) : '');
const portOf = (key: string, op: OperationMeta) => ({ service: op.service ?? (key.includes('/') ? key.slice(0, key.indexOf('/')) : ''), port: op.port ?? key.slice(key.indexOf('/') + 1, key.indexOf('#')) });
const nameOf = (key: string, op: OperationMeta) => op.name ?? key.slice(key.indexOf('#') + 1).replace(/~\d+$/, '');

export function plannedByKey(plan: WsdlImportPlan | null): Map<string, PlannedRequest> {
  const m = new Map<string, PlannedRequest>();
  for (const s of plan?.services ?? []) for (const p of s.ports) for (const r of p.requests) m.set(r.operationKey, r);
  return m;
}

/** The new key of a stored operation key (old `port#operation` keys included); null: not in the new WSDL. */
export const newKeyFor = (newSet: ValidationSet, key: string): string | null => findOperation(newSet, key)?.[0] ?? null;

export function diffSchemas(oldSet: ValidationSet, newSet: ValidationSet, oldPlanned: Map<string, PlannedRequest>, newPlanned: Map<string, PlannedRequest>): { operations: OpDiff[]; ports: PortDiff[] } {
  const operations: OpDiff[] = [];
  const matched = new Set<string>();
  const binding = (o: OperationMeta) => `SOAP ${o.soapVersion} · ${o.style} · ${o.use}`;
  const output = (o: OperationMeta) => (o.oneWay ? 'one-way' : qs(o.outputElement) || 'empty Body');
  const base = (key: string, op: OperationMeta) => ({ ...portOf(key, op), name: nameOf(key, op), input: qs(op.inputElement) || null, output: op.oneWay ? null : qs(op.outputElement) || null, oneWay: !!op.oneWay, soapVersion: op.soapVersion });
  for (const [oldKey, o] of Object.entries(oldSet.operations)) {
    const key = newKeyFor(newSet, oldKey);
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
    if (ob !== undefined && nb !== undefined && canonicalXml(ob) !== canonicalXml(nb) && !changes.some((c) => c.kind === 'input')) {
      changes.push({ kind: 'schema', label: 'Schema', text: 'The schema of the input changed: the sample body is different' });
    }
    operations.push({ key, oldKey, ...base(key, n), status: changes.length ? 'changed' : 'same', changes });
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
    const nk = newKeyFor(newSet, key);
    const p = nk ? portOf(nk, newSet.operations[nk]) : portOf(key, o);
    portEntry(p.service, p.port, o.soapVersion).oldAddress ??= o.address ?? null;
  }
  for (const p of ports.values()) p.addressChanged = !!p.oldAddress && !!p.newAddress && p.oldAddress !== p.newAddress;
  return { operations, ports: [...ports.values()] };
}

export interface LinkedRequest { _id: string; name: string; folderId: string | null; method: string; url: string; headers: any[]; body: any; settings: any }
export interface RequestReview {
  id: string; name: string; folderId: string | null; method: string;
  operation: string; oldKey: string | null; newKey: string | null;
  /** `gone`: already not in the stored WSDL (marked before): left alone. */
  status: OpStatus | 'gone';
  edited: boolean; editedParts: string[]; urlIsOldAddress: boolean;
}

/** Each request linked to the schema: its operation's status and whether it was edited since it was generated. */
export function reviewRequests(requests: LinkedRequest[], schemaId: string, oldSet: ValidationSet, newSet: ValidationSet, diff: { operations: OpDiff[] }, oldPlanned: Map<string, PlannedRequest>): RequestReview[] {
  const statusOf = new Map(diff.operations.filter((o) => o.oldKey).map((o) => [o.oldKey!, o.status]));
  const out: RequestReview[] = [];
  for (const r of requests) {
    const link = r.settings?.schema;
    if (!link || link.id !== schemaId || typeof link.operation !== 'string') continue;
    const oldKey = findOperation(oldSet, link.operation)?.[0] ?? null;
    const newKey = oldKey ? newKeyFor(newSet, oldKey) : newKeyFor(newSet, link.operation);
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
    out.push({ id: r._id, name: r.name, folderId: r.folderId ?? null, method: r.method, operation: link.operation, oldKey, newKey, status, edited, editedParts, urlIsOldAddress: !!oldAddress && String(r.url ?? '').trim() === oldAddress });
  }
  return out;
}

// ───────────────────────── preview cache ─────────────────────────

export interface CachedPreview { id: string; schemaId: string; userId: string; baseSha256: string; plan: WsdlImportPlan; sourceUrl: string | null; sourceKind: string; expires: number }
const PREVIEW_TTL_MS = 15 * 60 * 1000;
const MAX_PREVIEWS = 20;
const previews = new Map<string, CachedPreview>();

export function cachePreview(p: Omit<CachedPreview, 'id' | 'expires'>): CachedPreview {
  const now = Date.now();
  for (const [k, v] of previews) if (v.expires < now) previews.delete(k);
  while (previews.size >= MAX_PREVIEWS) previews.delete(previews.keys().next().value as string);
  const entry = { ...p, id: randomUUID(), expires: now + PREVIEW_TTL_MS };
  previews.set(entry.id, entry);
  return entry;
}

export function takePreview(id: string, schemaId: string): CachedPreview | null {
  const p = previews.get(id);
  if (!p || p.schemaId !== schemaId || p.expires < Date.now()) return null;
  return p;
}

export const dropPreview = (id: string) => { previews.delete(id); };
