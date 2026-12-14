import fs from 'fs';
import os from 'os';
import path from 'path';
import { createHash } from 'crypto';
import { DOMParser, XMLSerializer } from '@xmldom/xmldom';
import * as soap from 'soap';
import { WELL_KNOWN_SCHEMAS, wellKnownByFileName, wellKnownByNs, wellKnownByUrl } from './wellKnownSchemas';

/**
 * WSDL 1.1 import. The client collects the WSDL and every file it imports (the server never fetches anything),
 * this module turns that bundle into: the folders/requests to create, the warnings to show, and the prepared XSD
 * set the client validates request bodies against.
 */

const NS = {
  wsdl: 'http://schemas.xmlsoap.org/wsdl/',
  soap11: 'http://schemas.xmlsoap.org/wsdl/soap/',
  soap12: 'http://schemas.xmlsoap.org/wsdl/soap12/',
  http: 'http://schemas.xmlsoap.org/wsdl/http/',
  mime: 'http://schemas.xmlsoap.org/wsdl/mime/',
  wsdl2: 'http://www.w3.org/ns/wsdl',
  xsd: 'http://www.w3.org/2001/XMLSchema',
  env11: 'http://schemas.xmlsoap.org/soap/envelope/',
  env12: 'http://www.w3.org/2003/05/soap-envelope',
  xmlns: 'http://www.w3.org/2000/xmlns/',
};

export class WsdlImportError extends Error {
  missingImports?: string[];
  constructor(message: string, missingImports?: string[]) {
    super(message);
    this.missingImports = missingImports;
  }
}

export interface BundleFile { id: string; name: string; url?: string; content: string }

export interface PlannedRequest {
  name: string;
  url: string;
  operationKey: string;
  headers: { key: string; value: string; enabled: boolean }[];
  body: string;
}
export interface PlannedPort { name: string; requests: PlannedRequest[] }
export interface PlannedService { name: string; ports: PlannedPort[] }
export interface ImportWarning { code: 'encoded-binding' | 'http-binding' | 'xsd11' | 'no-service' | 'missing-component' | 'output-only' | 'sample-budget' | 'shared-binding'; message: string }

export interface QName { ns: string; local: string }

export interface OperationMeta {
  soapVersion: '1.1' | '1.2'; style: 'document' | 'rpc'; use: 'literal' | 'encoded'; soapAction: string; inputElement: QName | null; bodyParts: number | null; bare?: boolean; root?: string; unvalidatable?: string;
  // format 2 (1.10.22): what the picker, the response check and the sample response need.
  service?: string; port?: string; name?: string; address?: string; oneWay?: boolean;
  /** null: one-way (no output message). */
  outputElement?: QName | null; outputBodyParts?: number | null; outputUse?: 'literal' | 'encoded'; outputBare?: boolean; outputRoot?: string;
  faults?: { name: string; element: QName | null }[];
}

export interface ValidationSet {
  /** 2: operations carry service/port/address/output/faults (sets without it are upgraded from the stored files). */
  format?: number;
  root: string;
  files: Record<string, string>;
  /** Keyed `service/port#operation` (sets stored before 1.10.20 use `port#operation`). `root`: this operation's own root schema. */
  operations: Record<string, OperationMeta>;
}

export const VALIDATION_FORMAT = 2;

/** A sample message of one operation: `output`, `fault:<name>` (a declared fault) or `fault` (a Fault without detail). */
export interface SampleMessage { status: number; body: string; element: string | null; label: string }

export interface WsdlImportPlan {
  name: string;
  sourceUrl: string | null;
  services: PlannedService[];
  warnings: ImportWarning[];
  validation: ValidationSet;
  validationJson: string;
  sha256: string;
  storedFiles: BundleFile[];
  sizeBytes: number;
  /** Renders a sample message of an operation (response samples; never stored). null: the operation has no such message. */
  sample: (operationKey: string, message: string) => SampleMessage | null;
}

type El = any;

// ───────────────────────── small DOM helpers ─────────────────────────

const xmlAttr = (s: string) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
const xmlText = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');

const PREDEFINED_ENTITIES = new Set(['amp', 'lt', 'gt', 'quot', 'apos']);

/**
 * A DOCTYPE in the prolog (after the XML declaration, comments and PIs) is blanked, keeping every newline so line
 * numbers stay right: entities and external DTD subsets are never expanded or fetched, here or in the client
 * validator. W3C files such as xmldsig-core-schema.xsd carry one they never use. A document that still references an
 * entity the DTD declared (XXE, billion laughs, or a harmless one) cannot be read without it and is refused.
 */
export function blankDoctype(content: string, name: string): string {
  let i = content.charCodeAt(0) === 0xfeff ? 1 : 0;
  for (;;) {
    while (i < content.length && /\s/.test(content[i])) i++;
    const end = content.startsWith('<?', i) ? content.indexOf('?>', i) + 2 : content.startsWith('<!--', i) ? content.indexOf('-->', i) + 3 : -1;
    if (end <= 1) break;
    i = end;
  }
  if (!content.startsWith('<!DOCTYPE', i)) return content;
  let j = i + 9, depth = 0, q = '';
  for (; j < content.length; j++) {
    const c = content[j];
    // comments and PIs in the internal subset may hold quotes, ] and >
    if (!q && (content.startsWith('<!--', j) || content.startsWith('<?', j))) { const e = content.indexOf(content[j + 1] === '?' ? '?>' : '-->', j + 2); j = e < 0 ? content.length : e + (content[j + 1] === '?' ? 1 : 2); continue; }
    if (q) { if (c === q) q = ''; } else if (c === '"' || c === "'") q = c; else if (c === '[') depth++; else if (c === ']') depth--; else if (c === '>' && depth <= 0) break;
  }
  const rest = content.slice(j + 1);
  for (const m of rest.replace(/<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>/g, '').matchAll(/&([A-Za-z_:][\w.:-]*);/g)) {
    if (!PREDEFINED_ENTITIES.has(m[1])) throw new WsdlImportError(`DTDs are not allowed in WSDL/XSD: ${name} uses the entity &${m[1]}; declared in its DOCTYPE`);
  }
  return content.slice(0, i) + content.slice(i, j + 1).replace(/[^\n]/g, ' ') + rest;
}

function parseXml(content: string, name: string): El {
  // Every bundle file went through blankDoctype; anything else with a DOCTYPE is refused outright.
  if (blankDoctype(content, name) !== content) throw new WsdlImportError('DTDs are not allowed in WSDL/XSD');
  const errors: string[] = [];
  const doc = new DOMParser({
    errorHandler: { warning: () => {}, error: (m: string) => errors.push(m), fatalError: (m: string) => errors.push(m) },
  }).parseFromString(content, 'text/xml');
  if (errors.length || !doc || !doc.documentElement) throw new WsdlImportError(`${name} is not well-formed XML${errors[0] ? ` (${String(errors[0]).split('\n')[0]})` : ''}`);
  return doc;
}

function kids(el: El, ns?: string, local?: string): El[] {
  const out: El[] = [];
  for (let n = el?.firstChild; n; n = n.nextSibling) {
    if (n.nodeType !== 1) continue;
    if (ns !== undefined && n.namespaceURI !== ns) continue;
    if (local !== undefined && n.localName !== local) continue;
    out.push(n);
  }
  return out;
}
const kid = (el: El, ns: string, local: string): El | undefined => kids(el, ns, local)[0];
const attr = (el: El, name: string): string => (el && el.hasAttribute && el.hasAttribute(name) ? el.getAttribute(name) : '');

/** {namespace, local} of a QName attribute value, resolved with the namespaces in scope at `el`. */
function resolveQName(el: El, qname: string): { ns: string; local: string } {
  const i = qname.indexOf(':');
  const prefix = i >= 0 ? qname.slice(0, i) : null;
  const local = i >= 0 ? qname.slice(i + 1) : qname;
  let ns = '';
  try { ns = (el.lookupNamespaceURI(prefix) as string | null) ?? ''; } catch { ns = ''; }
  return { ns, local };
}

function allDescendants(el: El, ns: string, local: string): El[] {
  return Array.from(el.getElementsByTagNameNS(ns, local) as ArrayLike<El>);
}

/** An element ref to {XMLSchema}schema (an ASMX DataSet): needs the built-in stub of the XSD namespace. */
const refsXsdSchema = (root: El): boolean => allDescendants(root, NS.xsd, 'element').some((e) => {
  if (!attr(e, 'ref')) return false;
  const q = resolveQName(e, attr(e, 'ref'));
  return q.ns === NS.xsd && q.local === 'schema';
});

/** XSD 1.1 constructs in a schema document (libxml validates XSD 1.0 only), named for the import warning. */
function xsd11Constructs(root: El): string[] {
  const found = new Set<string>();
  for (const local of ['assert', 'assertion', 'alternative', 'openContent', 'defaultOpenContent', 'override']) {
    if (allDescendants(root, NS.xsd, local).length) found.add(`xs:${local}`);
  }
  for (const all of allDescendants(root, NS.xsd, 'all')) {
    if (kids(all, NS.xsd).some((c) => { const m = attr(c, 'maxOccurs'); return m === 'unbounded' || Number(m) > 1; })) found.add('xs:all with maxOccurs > 1');
  }
  const walk = (el: El) => {
    for (let i = 0; i < el.attributes.length; i++) {
      const a = el.attributes.item(i);
      if (a.namespaceURI === 'http://www.w3.org/2007/XMLSchema-versioning') found.add(`vc:${a.localName}`);
      else if (!a.namespaceURI && ['type', 'base', 'itemType', 'memberTypes'].includes(a.localName)) {
        for (const q of a.value.trim().split(/\s+/)) {
          const r = resolveQName(el, q);
          if (r.ns === NS.xsd && (r.local === 'dateTimeStamp' || r.local === 'anyAtomicType' || r.local === 'yearMonthDuration' || r.local === 'dayTimeDuration')) found.add(`xs:${r.local}`);
        }
      }
    }
    for (const c of kids(el)) walk(c);
  };
  walk(root);
  return Array.from(found);
}

// ───────────────────────── bundle graph ─────────────────────────

interface Parsed { file: BundleFile; doc: El; kind: 'wsdl' | 'xsd'; base: string }

const baseOf = (f: BundleFile): string => f.url || `bundle:///${encodeURIComponent(f.name)}`;
// Windows-style locations (..\\xsd\\types.xsd, C:\\wsdl\\types.xsd) name their file after the last \\ too.
const basename = (s: string): string => { const b = (s.split(/[?#]/)[0].split(/[\\/]/).pop() || '').trim(); try { return decodeURIComponent(b); } catch { return b; } };

function stripFragment(u: string): string {
  try { const x = new URL(u); x.hash = ''; return x.href; } catch { return u; }
}

class Resolver {
  private byUrl = new Map<string, string>();
  private byBase = new Map<string, string>();
  constructor(private files: BundleFile[]) {
    for (const f of files) {
      if (f.id.startsWith('wk-')) continue; // built-ins are the fallback, never ahead of a file in the bundle
      if (f.url) this.byUrl.set(stripFragment(f.url), f.id);
      else this.byBase.set(f.name.toLowerCase(), f.id);
    }
  }
  /** The bundle file a `location` found inside `from` points to, or null when the upload does not contain it. */
  resolve(from: BundleFile, location: string): string | null {
    let abs = location;
    try { abs = new URL(location, baseOf(from)).href; } catch { /* keep raw */ }
    const hit = this.byUrl.get(stripFragment(abs));
    if (hit) return hit;
    // Uploaded files carry no URL: match them by file name.
    const byName = this.byBase.get(basename(location).toLowerCase());
    if (byName) return byName;
    // xml.xsd, soap encoding, WS-Security, xmldsig...: the built-in copy when the bundle does not have the file
    // (by its URL, or by the published file name for a relative location).
    return (wellKnownByUrl(abs) ?? (/^[a-z][a-z0-9+.-]+:\/\//i.test(location) ? undefined : wellKnownByFileName(basename(location))))?.id ?? null;
  }
}

function refsOf(p: Parsed): string[] {
  const out: string[] = [];
  if (p.kind === 'wsdl') for (const i of kids(p.doc.documentElement, NS.wsdl, 'import')) if (attr(i, 'location')) out.push(attr(i, 'location'));
  for (const tag of ['import', 'include', 'redefine']) {
    for (const i of allDescendants(p.doc.documentElement, NS.xsd, tag)) if (attr(i, 'schemaLocation')) out.push(attr(i, 'schemaLocation'));
  }
  return out;
}

function classify(file: BundleFile): Parsed {
  const doc = parseXml(file.content, file.name);
  const root = doc.documentElement;
  if (root.namespaceURI === NS.wsdl2 && root.localName === 'description') {
    throw new WsdlImportError('This is a WSDL 2.0 document (<description>). reqSpace imports WSDL 1.1 with SOAP 1.1 or 1.2 bindings.');
  }
  if (root.namespaceURI === NS.wsdl && root.localName === 'definitions') return { file, doc, kind: 'wsdl', base: baseOf(file) };
  if (root.namespaceURI === NS.xsd && root.localName === 'schema') return { file, doc, kind: 'xsd', base: baseOf(file) };
  throw new WsdlImportError(`${file.name} is not a WSDL document (root element <${root.nodeName}>)`);
}

// ───────────────────────── XSD sample builder ─────────────────────────

interface SchemaDoc { doc: El; root: El; tns: string; qualified: boolean }

// A sample body is a starting point, not a document: deep or wide schemas (8 levels of 8 children = 16 M elements)
// and recursive element refs are cut here so the import stays fast.
const SAMPLE_MAX_ELEMENTS = 300;
const SAMPLE_MAX_BYTES = 20 * 1024;
/** All sample bodies of one import together; the operations after it get an empty Body and a warning. */
const SAMPLE_TOTAL_BYTES = 2 * 1024 * 1024;
const SAMPLE_MAX_DEPTH = 12;

const XML_NS = 'http://www.w3.org/XML/1998/namespace';

/** Whether `v` matches an XSD pattern (best effort: an XSD regex the JS engine cannot read counts as a match). */
function matchesPattern(pattern: string, v: string): boolean {
  try { return new RegExp(`^(?:${pattern})$`, 'u').test(v); } catch { return true; }
}

/**
 * A value for a simple XSD pattern: literals, escapes (\d \w \s), classes ([0-9a-f], [\da-fA-F]) and quantifiers
 * ({n} {n,m} + * ?). null for anything else (groups, alternatives), or when the result does not match.
 */
export function patternValue(pattern: string): string | null {
  let out = '';
  for (let i = 0; i < pattern.length;) {
    let unit: string;
    const c = pattern[i];
    if (c === '\\') {
      const e = pattern[i + 1];
      unit = e === 'd' ? '0' : e === 'w' ? 'a' : e === 's' ? ' ' : /[A-Za-z]/.test(e ?? '') ? '' : e ?? '';
      if (unit === '') return null;
      i += 2;
    } else if (c === '[') {
      const end = pattern.indexOf(']', i + 1);
      if (end < 0) return null;
      const body = pattern.slice(i + 1, end);
      if (body.startsWith('^')) return null;
      unit = body.startsWith('\\d') ? '0' : body.startsWith('\\w') ? 'a' : body[0] === '\\' ? body[1] : body[0];
      i = end + 1;
    } else if ('()|'.includes(c)) return null;
    else if (c === '.') { unit = 'a'; i++; }
    else { unit = c; i++; }
    let n = 1;
    const q = pattern.slice(i).match(/^(\{(\d+)(,(\d*))?\}|[+*?])/);
    if (q) {
      i += q[0].length;
      n = q[0] === '+' ? 1 : q[0] === '*' || q[0] === '?' ? 0 : Number(q[2]);
    }
    out += unit.repeat(n);
  }
  return matchesPattern(pattern, out) ? out : null;
}

class SampleBuilder {
  private elements = new Map<string, { node: El; sd: SchemaDoc }>();
  private complex = new Map<string, { node: El; sd: SchemaDoc }>();
  private simple = new Map<string, El>();
  private groups = new Map<string, { node: El; sd: SchemaDoc }>();
  private attrGroups = new Map<string, El>();
  private attributes = new Map<string, El>();
  private prefixes = new Map<string, string>();
  private budget = { n: 0, bytes: 0, cut: false };
  constructor(schemaTexts: string[]) {
    for (const t of schemaTexts) {
      let doc: El;
      try { doc = parseXml(t, 'schema'); } catch { continue; }
      const root = doc.documentElement;
      const sd: SchemaDoc = { doc, root, tns: attr(root, 'targetNamespace'), qualified: attr(root, 'elementFormDefault') === 'qualified' };
      for (const c of kids(root, NS.xsd)) {
        const key = `{${sd.tns}}${attr(c, 'name')}`;
        if (c.localName === 'element') this.elements.set(key, { node: c, sd });
        else if (c.localName === 'complexType') this.complex.set(key, { node: c, sd });
        else if (c.localName === 'simpleType') this.simple.set(key, c);
        else if (c.localName === 'group') this.groups.set(key, { node: c, sd });
        else if (c.localName === 'attributeGroup') this.attrGroups.set(key, c);
        else if (c.localName === 'attribute') this.attributes.set(key, c);
      }
    }
  }

  /** Each body renders with its own prefix numbering and size budget. `typed`: leaves get a type-valid value, not `?`. */
  private typed = false;
  reset(typed = false): void { this.prefixes = new Map(); this.budget = { n: 0, bytes: 0, cut: false }; this.typed = typed; }

  /** A value of an XSD built-in type that the validator accepts. */
  private builtinValue(local: string): string {
    if (/^(int|integer|long|short|byte|unsignedInt|unsignedLong|unsignedShort|unsignedByte|nonNegativeInteger|nonPositiveInteger)$/.test(local)) return '0';
    if (local === 'positiveInteger') return '1';
    if (local === 'negativeInteger') return '-1';
    if (local === 'decimal' || local === 'float' || local === 'double') return '0.00';
    if (local === 'boolean') return 'false';
    if (local === 'date') return '2026-01-01';
    if (local === 'dateTime') return '2026-01-01T00:00:00Z';
    if (local === 'time') return '00:00:00';
    if (local === 'duration') return 'P1D';
    if (local === 'gYear') return '2026';
    if (local === 'gYearMonth') return '2026-01';
    if (local === 'gMonth') return '--01';
    if (local === 'gDay') return '---01';
    if (local === 'gMonthDay') return '--01-01';
    if (local === 'base64Binary') return 'AA==';
    if (local === 'hexBinary') return '00';
    if (local === 'anyURI') return 'http://example.com';
    if (local === 'language') return 'en';
    return 'string';
  }

  /** A type-valid value for a simple type (named or inline): first enum value, else its base type within its facets (patterns: best effort). */
  private simpleValue(st: El | undefined, hops = 0): string {
    if (!st || hops > 8) return 'string';
    const list = kid(st, NS.xsd, 'list');
    if (list) return attr(list, 'itemType') ? this.valueOfType(list, attr(list, 'itemType'), hops + 1) : this.simpleValue(kid(list, NS.xsd, 'simpleType'), hops + 1);
    const union = kid(st, NS.xsd, 'union');
    if (union) {
      const first = attr(union, 'memberTypes').trim().split(/\s+/).filter(Boolean)[0];
      return first ? this.valueOfType(union, first, hops + 1) : this.simpleValue(kid(union, NS.xsd, 'simpleType'), hops + 1);
    }
    const r = kid(st, NS.xsd, 'restriction');
    if (!r) return 'string';
    const e = kid(r, NS.xsd, 'enumeration');
    if (e) return attr(e, 'value');
    let v = attr(r, 'base') ? this.valueOfType(r, attr(r, 'base'), hops + 1) : this.simpleValue(kid(r, NS.xsd, 'simpleType'), hops + 1);
    const facet = (n: string) => { const f = kid(r, NS.xsd, n); return f ? attr(f, 'value') : ''; };
    const pattern = facet('pattern');
    if (pattern) { const m = patternValue(pattern); if (m !== null && !matchesPattern(pattern, v)) v = m; }
    const kind = this.baseKind(st);
    const len = Number(facet('length') || 0), minLen = Number(facet('minLength') || 0), maxLen = Number(facet('maxLength') || 0);
    // Length counts octets of binary values and items of lists, not characters.
    if (kind === 'list' || kind === 'hexBinary' || kind === 'base64Binary') {
      const n = len || Math.max(minLen, Math.min(maxLen || 1, 1));
      if (kind === 'list') { const item = v.split(/\s+/)[0] || '0'; return Array(Math.max(1, n)).fill(item).join(' '); }
      return kind === 'hexBinary' ? '00'.repeat(n) : Buffer.alloc(n).toString('base64');
    }
    // Dates, times and durations: a min / max facet is a value of the type itself.
    if (!/^-?\d+(\.\d+)?$/.test(v)) {
      if (facet('minInclusive') && v < facet('minInclusive')) v = facet('minInclusive');
      if (facet('maxInclusive') && v > facet('maxInclusive')) v = facet('maxInclusive');
    }
    const num = /^-?\d+(\.\d+)?$/.test(v);
    if (num && facet('minInclusive') && Number(v) < Number(facet('minInclusive'))) v = facet('minInclusive');
    if (num && facet('minExclusive') && Number(v) <= Number(facet('minExclusive'))) v = String(Math.floor(Number(facet('minExclusive'))) + 1);
    if (num && facet('maxInclusive') && Number(v) > Number(facet('maxInclusive'))) v = facet('maxInclusive');
    if (num && facet('maxExclusive') && Number(v) >= Number(facet('maxExclusive'))) v = String(Math.ceil(Number(facet('maxExclusive'))) - 1);
    if (len) v = v.padEnd(len, 'x').slice(0, len);
    if (minLen && v.length < minLen) v = v.padEnd(minLen, 'x');
    if (maxLen && v.length > maxLen) v = v.slice(0, maxLen);
    if (facet('fractionDigits') === '0' && /^-?\d+\.\d+$/.test(v)) v = v.replace(/\.\d+$/, '');
    return v;
  }

  private valueOfType(el: El, typeAttr: string, hops = 0): string {
    const q = resolveQName(el, typeAttr);
    if (q.ns === NS.xsd) return this.builtinValue(q.local);
    const st = this.simple.get(`{${q.ns}}${q.local}`);
    if (st) return this.simpleValue(st, hops);
    // A complex type with simple content (Money extends Amount extends xs:decimal): the value of its base.
    const ct = this.complex.get(`{${q.ns}}${q.local}`);
    const d = ct && kid(ct.node, NS.xsd, 'simpleContent') && kids(kid(ct.node, NS.xsd, 'simpleContent')!, NS.xsd).find((c) => c.localName === 'extension' || c.localName === 'restriction');
    if (d && hops < 8) { const en = d.localName === 'restriction' ? this.firstEnum(d) : undefined; return en ?? (attr(d, 'base') ? this.valueOfType(d, attr(d, 'base'), hops + 1) : 'string'); }
    return 'string';
  }

  /** What a simple type is underneath: `list`, or the built-in type its restrictions start from. */
  private baseKind(st: El | undefined, hops = 0): string {
    if (!st || hops > 8) return '';
    if (kid(st, NS.xsd, 'list')) return 'list';
    const r = kid(st, NS.xsd, 'restriction');
    if (!r) return '';
    if (!attr(r, 'base')) return this.baseKind(kid(r, NS.xsd, 'simpleType'), hops + 1);
    const q = resolveQName(r, attr(r, 'base'));
    if (q.ns === NS.xsd) return /^(NMTOKENS|IDREFS|ENTITIES)$/.test(q.local) ? 'list' : q.local;
    return this.baseKind(this.simple.get(`{${q.ns}}${q.local}`), hops + 1);
  }

  /** The text of a leaf: a type-valid value (typed mode) or `?` with the type in a comment. */
  private leaf(holder: El, typeAttr: string, inline?: El): string {
    if (!this.typed) return `?<!-- ${typeAttr || 'xsd:string'} -->`;
    if (inline) return xmlText(this.simpleValue(inline));
    return xmlText(typeAttr ? this.valueOfType(holder, typeAttr) : 'string');
  }
  /** Nothing more is rendered for this body (the import's total budget is spent). */
  exhaust(): void { this.budget.cut = true; }

  hasElement(ns: string, local: string): boolean { return this.elements.has(`{${ns}}${local}`); }

  prefixFor(ns: string): string {
    if (!ns) return '';
    let p = this.prefixes.get(ns);
    if (!p) { p = `ns${this.prefixes.size + 1}`; this.prefixes.set(ns, p); }
    return p;
  }
  usedNamespaces(): [string, string][] { return Array.from(this.prefixes.entries()).map(([ns, p]) => [p, ns]); }

  private tag(ns: string, local: string): string {
    if (ns === XML_NS) return `xml:${local}`; // bound by XML itself, never declared
    const p = this.prefixFor(ns);
    return p ? `${p}:${local}` : local;
  }

  /** Renders an element declared in the schema (`ns`/`local`). */
  renderGlobal(ns: string, local: string, indent: string): string {
    const e = this.elements.get(`{${ns}}${local}`);
    if (!e) return `${indent}<${this.tag(ns, local)}>?</${this.tag(ns, local)}>`;
    return this.renderDecl(e.node, e.sd, indent, 0, [`e:{${ns}}${local}`], true);
  }

  /** Renders a part given by `type` as an unqualified wrapper element. */
  renderTyped(name: string, type: { ns: string; local: string } | null, typeAttr: string, indent: string): string {
    if (type && type.ns !== NS.xsd) {
      const ct = this.complex.get(`{${type.ns}}${type.local}`);
      if (ct) {
        const body = this.renderParticles(this.childrenOfComplex(ct.node, ct.sd, [`{${type.ns}}${type.local}`]), indent + '  ', 1, [`{${type.ns}}${type.local}`]);
        return body ? `${indent}<${name}>\n${body}\n${indent}</${name}>` : `${indent}<${name}/>`;
      }
    }
    if (this.typed) return `${indent}<${name}>${type ? xmlText(this.valueOfTypeQ(type)) : 'string'}</${name}>`;
    return `${indent}<${name}>?<!-- ${typeAttr || 'xsd:anyType'} --></${name}>`;
  }

  private valueOfTypeQ(q: QName): string {
    return q.ns === NS.xsd ? this.builtinValue(q.local) : this.simpleValue(this.simple.get(`{${q.ns}}${q.local}`));
  }

  /** The first enumeration value of a simple type (inline or named), if it has one. */
  private firstEnum(st: El | undefined, hops = 0): string | undefined {
    const r = st && kid(st, NS.xsd, 'restriction');
    if (!r) return undefined;
    const e = kid(r, NS.xsd, 'enumeration');
    if (e) return attr(e, 'value');
    const base = attr(r, 'base') && resolveQName(r, attr(r, 'base'));
    return base && hops < 5 ? this.firstEnum(this.simple.get(`{${base.ns}}${base.local}`), hops + 1) : undefined;
  }

  /** ` name="value"` for every required attribute of a complex type, its attribute groups and its base types: fixed,
   *  default or first enum value, else a type-valid value (typed mode) or ?. */
  private requiredAttrs(ct: El, seen = new Set<string>(), hops = 0): string {
    if (hops > 8) return '';
    const holders = [ct, ...kids(ct, NS.xsd).filter((c) => c.localName === 'simpleContent' || c.localName === 'complexContent').flatMap((c) => kids(c, NS.xsd))];
    let out = '';
    const one = (a: El) => {
      if (attr(a, 'use') !== 'required') return;
      let decl = a, name = attr(a, 'name'), xmlNs = false;
      if (attr(a, 'ref')) {
        const ref = attr(a, 'ref');
        const q = ref.startsWith('xml:') ? { ns: XML_NS, local: ref.slice(4) } : resolveQName(a, ref); // `xml` is bound by XML itself
        name = this.tag(q.ns, q.local);
        xmlNs = q.ns === XML_NS;
        decl = this.attributes.get(`{${q.ns}}${q.local}`) ?? a;
      }
      if (!name || seen.has(name)) return;
      seen.add(name);
      const typeAttr = attr(decl, 'type');
      const t = typeAttr ? resolveQName(decl, typeAttr) : null;
      const inline = kid(decl, NS.xsd, 'simpleType');
      let value = attr(a, 'fixed') || attr(decl, 'fixed') || attr(a, 'default') || attr(decl, 'default') || this.firstEnum(inline ?? (t ? this.simple.get(`{${t.ns}}${t.local}`) : undefined));
      if (!value) value = !this.typed ? '?' : xmlNs && name === 'xml:lang' ? 'en' : inline ? this.simpleValue(inline) : typeAttr ? this.valueOfType(decl, typeAttr) : 'string';
      out += ` ${name}="${xmlAttr(value)}"`;
    };
    const group = (g: El, depth: number) => {
      for (const c of kids(g, NS.xsd)) {
        if (c.localName === 'attribute') one(c);
        else if (c.localName === 'attributeGroup' && attr(c, 'ref') && depth < 8) {
          const q = resolveQName(c, attr(c, 'ref'));
          const ag = this.attrGroups.get(`{${q.ns}}${q.local}`);
          if (ag) group(ag, depth + 1);
        }
      }
    };
    for (const h of holders) {
      group(h, 0);
      if ((h.localName === 'extension' || h.localName === 'restriction') && attr(h, 'base')) {
        const q = resolveQName(h, attr(h, 'base'));
        const base = this.complex.get(`{${q.ns}}${q.local}`);
        if (base) out += this.requiredAttrs(base.node, seen, hops + 1);
      }
    }
    return out;
  }

  private renderDecl(node: El, sd: SchemaDoc, indent: string, depth: number, stack: string[], qualifiedOverride?: boolean): string {
    if (attr(node, 'maxOccurs') === '0') return '';
    if (node.localName === 'any') {
      const nsList = (attr(node, 'namespace') || '##any').trim().split(/\s+/);
      const ns = nsList[0] === '##local' ? '' : nsList[0] === '##targetNamespace' ? sd.tns : nsList[0].startsWith('##') ? 'urn:example:any' : nsList[0];
      return ns ? `${indent}<any:anyElement xmlns:any="${xmlAttr(ns)}"/>` : `${indent}<anyElement/>`;
    }
    const b = this.budget;
    if (b.cut) return '';
    if (++b.n > SAMPLE_MAX_ELEMENTS || b.bytes > SAMPLE_MAX_BYTES) { b.cut = true; return `${indent}<!-- truncated: the sample body stops here (schema too large to expand) -->`; }
    b.bytes += indent.length + 40;
    const optional = attr(node, 'minOccurs') === '0';
    let decl = node, dsd = sd;
    if (attr(node, 'ref')) {
      const q = resolveQName(node, attr(node, 'ref'));
      const g = this.elements.get(`{${q.ns}}${q.local}`);
      if (!g) return `${indent}<${this.tag(q.ns, q.local)}>?</${this.tag(q.ns, q.local)}>`;
      // A recursive element ref: an optional one is left out, a required one stays empty.
      const ek = `e:{${q.ns}}${q.local}`;
      if (stack.includes(ek) || depth > SAMPLE_MAX_DEPTH) return optional ? '' : `${indent}<${this.tag(q.ns, q.local)}><!-- recursive element: the sample stops here --></${this.tag(q.ns, q.local)}>`;
      stack = [...stack, ek];
      decl = g.node; dsd = g.sd; qualifiedOverride = true;
    }
    const name = attr(decl, 'name');
    const form = attr(decl, 'form');
    const qualified = qualifiedOverride ?? (form ? form === 'qualified' : dsd.qualified);
    const tag = this.tag(qualified ? dsd.tns : '', name);
    const typeAttr = attr(decl, 'type');
    let children: El[] | null = null;
    let leafType = typeAttr;
    let nextStack = stack;
    let ctNode: El | null = null;
    let enumValue: string | undefined;
    if (typeAttr) {
      const q = resolveQName(decl, typeAttr);
      const key = `{${q.ns}}${q.local}`;
      const ct = q.ns === NS.xsd ? undefined : this.complex.get(key);
      if (ct) {
        ctNode = ct.node;
        if (stack.includes(key) || depth > SAMPLE_MAX_DEPTH) { if (optional) return ''; children = []; }
        else { nextStack = [...stack, key]; children = this.childrenOfComplex(ct.node, ct.sd, nextStack); }
      } else enumValue = this.firstEnum(this.simple.get(key));
    } else {
      const inline = kid(decl, NS.xsd, 'complexType');
      if (inline) { ctNode = inline; children = depth > SAMPLE_MAX_DEPTH ? [] : this.childrenOfComplex(inline, dsd, stack); }
      else if (!kid(decl, NS.xsd, 'simpleType')) leafType = 'xsd:anyType';
      else enumValue = this.firstEnum(kid(decl, NS.xsd, 'simpleType'));
    }
    const attrs = ctNode ? this.requiredAttrs(ctNode) : '';
    const simpleContent = ctNode && kid(ctNode, NS.xsd, 'simpleContent');
    if (simpleContent) {
      const d = kids(simpleContent, NS.xsd).find((c) => c.localName === 'extension' || c.localName === 'restriction');
      return `${indent}<${tag}${attrs}>${this.firstEnum(d && d.localName === 'restriction' ? d : undefined) ?? this.leaf(d, (d && attr(d, 'base')) || '')}</${tag}>`;
    }
    const fixed = this.typed ? attr(decl, 'fixed') || (attr(node, 'ref') ? '' : '') : '';
    if (children === null) {
      const text = fixed ? xmlText(fixed) : enumValue ?? (typeAttr ? this.leaf(decl, leafType) : this.typed ? this.leaf(decl, '', kid(decl, NS.xsd, 'simpleType')) : `?<!-- ${leafType || 'xsd:string'} -->`);
      return `${indent}<${tag}>${text}</${tag}>`;
    }
    const body = this.renderParticles(children.map((c) => ({ node: c.node, sd: c.sd })), indent + '  ', depth + 1, nextStack);
    return body ? `${indent}<${tag}${attrs}>\n${body}\n${indent}</${tag}>` : `${indent}<${tag}${attrs}/>`;
  }

  private renderParticles(list: { node: El; sd: SchemaDoc }[], indent: string, depth: number, stack: string[]): string {
    // minOccurs="2" (or more) needs that many: rendered up to 10 times.
    const times = (c: El) => Math.max(1, Math.min(10, Number(attr(c, 'minOccurs') || 1) || 1));
    return list.flatMap((c) => Array.from({ length: times(c.node) }, () => this.renderDecl(c.node, c.sd, indent, depth, stack))).filter(Boolean).join('\n');
  }

  /** The element declarations a complexType contains, in order, with the first branch of every choice. */
  private childrenOfComplex(ct: El, sd: SchemaDoc, stack: string[]): { node: El; sd: SchemaDoc }[] {
    const out: { node: El; sd: SchemaDoc }[] = [];
    for (const c of kids(ct, NS.xsd)) {
      if (c.localName === 'sequence' || c.localName === 'all' || c.localName === 'choice' || c.localName === 'group') out.push(...this.particles(c, sd, stack));
      else if (c.localName === 'complexContent') {
        for (const d of kids(c, NS.xsd)) {
          if (d.localName !== 'extension' && d.localName !== 'restriction') continue;
          if (d.localName === 'extension' && attr(d, 'base')) {
            const q = resolveQName(d, attr(d, 'base'));
            const key = `{${q.ns}}${q.local}`;
            const base = this.complex.get(key);
            if (base && !stack.includes(key)) out.push(...this.childrenOfComplex(base.node, base.sd, [...stack, key]));
          }
          for (const e of kids(d, NS.xsd)) if (['sequence', 'all', 'choice', 'group'].includes(e.localName)) out.push(...this.particles(e, sd, stack));
        }
      }
    }
    return out;
  }

  private particles(node: El, sd: SchemaDoc, stack: string[]): { node: El; sd: SchemaDoc }[] {
    const out: { node: El; sd: SchemaDoc }[] = [];
    if (node.localName === 'group') {
      if (attr(node, 'ref')) {
        const q = resolveQName(node, attr(node, 'ref'));
        const key = `{${q.ns}}${q.local}`;
        const g = this.groups.get(key);
        if (g && !stack.includes(key)) for (const c of kids(g.node, NS.xsd)) if (['sequence', 'all', 'choice'].includes(c.localName)) out.push(...this.particles(c, g.sd, [...stack, key]));
      }
      return out;
    }
    const list = kids(node, NS.xsd);
    const use = node.localName === 'choice' ? list.slice(0, 1) : list;
    for (const c of use) {
      if (c.localName === 'element') out.push({ node: c, sd });
      // A required xs:any (DataSet style) needs some element: one nobody declares, so lax / skip accept it.
      else if (c.localName === 'any' && attr(c, 'minOccurs') !== '0' && attr(c, 'processContents') && attr(c, 'processContents') !== 'strict') out.push({ node: c, sd });
      else if (['sequence', 'choice', 'all', 'group'].includes(c.localName)) out.push(...this.particles(c, sd, stack));
    }
    return out;
  }
}

// ───────────────────────── main ─────────────────────────

export function sanitizeSourceUrl(raw?: string): string | null {
  if (!raw) return null;
  try {
    const u = new URL(raw);
    u.username = ''; u.password = ''; u.hash = '';
    for (const k of Array.from(u.searchParams.keys())) if (k !== 'wsdl' && k !== 'xsd') u.searchParams.delete(k);
    return u.href.replace(/([?&](?:wsdl|xsd))=(?=&|$)/g, '$1');
  } catch { return null; }
}

const safeName = (s: string): string => s.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 80) || 'schema';

function serializeInlineSchema(schema: El, defs: El): string {
  const clone = schema.cloneNode(true) as El;
  const inherit = (anc: El) => {
    for (let i = 0; i < anc.attributes.length; i++) {
      const a = anc.attributes.item(i);
      if ((a.name === 'xmlns' || a.name.startsWith('xmlns:')) && !clone.hasAttribute(a.name)) clone.setAttributeNS(NS.xmlns, a.name, a.value);
    }
  };
  // nearest ancestors win: walk from the schema's parent up to the document element.
  for (let p = schema.parentNode; p && p.nodeType === 1; p = p.parentNode) inherit(p);
  if (defs) inherit(defs);
  return new XMLSerializer().serializeToString(clone);
}

/** `parts`: null without the attribute (every part), '' for parts="" (none: WSDL 1.1 §3.5). */
function bodyNs(opInput: El): { use: string; namespace: string; parts: string | null } {
  return { use: attr(opInput, 'use') || 'literal', namespace: attr(opInput, 'namespace'), parts: opInput.hasAttribute('parts') ? attr(opInput, 'parts') : null };
}

export async function buildWsdlImport(files: BundleFile[], mainId: string, opts: { name?: string; sourceUrl?: string } = {}): Promise<WsdlImportPlan> {
  if (!files.length) throw new WsdlImportError('No WSDL document was provided');
  files = files.map((f) => ({ ...f, content: blankDoctype(f.content, f.name) }));
  const main = files.find((f) => f.id === mainId) ?? files[0];
  files = [...files, ...WELL_KNOWN_SCHEMAS.map((w) => ({ id: w.id, name: w.name, url: w.urls[0], content: w.content }))];

  const resolver = new Resolver(files);
  const parsed = new Map<string, Parsed>();
  const order: string[] = [];
  const missing: string[] = [];
  const queue = [main.id];
  const walk = () => {
    while (queue.length) {
      const id = queue.shift()!;
      if (parsed.has(id)) continue;
      const f = files.find((x) => x.id === id)!;
      const p = classify(f);
      parsed.set(id, p);
      order.push(id);
      for (const loc of refsOf(p)) {
        const target = resolver.resolve(f, loc);
        if (!target) { if (!missing.includes(loc)) missing.push(loc); continue; }
        queue.push(target);
      }
    }
  };
  walk();
  // A namespace-only xs:import of a well-known namespace no bundled schema provides: add the built-in copy.
  const tnsOf = (p: Parsed) => (p.kind === 'xsd' ? [attr(p.doc.documentElement, 'targetNamespace')] : allDescendants(p.doc.documentElement, NS.xsd, 'schema').map((x) => attr(x, 'targetNamespace')));
  for (let again = true; again;) {
    again = false;
    const have = new Set(Array.from(parsed.values()).flatMap(tnsOf));
    for (const p of Array.from(parsed.values())) {
      for (const el of allDescendants(p.doc.documentElement, NS.xsd, 'import')) {
        const wk = !attr(el, 'schemaLocation') && wellKnownByNs(attr(el, 'namespace'));
        if (wk && !have.has(wk.ns) && !parsed.has(wk.id)) { queue.push(wk.id); have.add(wk.ns); again = true; }
      }
      if (!have.has(NS.xsd) && refsXsdSchema(p.doc.documentElement)) { queue.push(wellKnownByNs(NS.xsd)!.id); have.add(NS.xsd); again = true; }
    }
    walk();
  }
  // A namespace-only import that nothing in the WSDL (nor a built-in) provides: libxml fails as soon as it is used.
  const provided = new Set(Array.from(parsed.values()).flatMap(tnsOf));
  const unprovided = new Set<string>();
  for (const p of parsed.values()) {
    for (const el of allDescendants(p.doc.documentElement, NS.xsd, 'import')) {
      if (!attr(el, 'schemaLocation') && el.hasAttribute('namespace') && !provided.has(attr(el, 'namespace'))) unprovided.add(attr(el, 'namespace'));
    }
  }
  if (parsed.get(main.id)!.kind !== 'wsdl') throw new WsdlImportError('The main document is not a WSDL (its root element is <schema>)');
  if (missing.length) throw new WsdlImportError(`Import ${missing[0]} was not included in the upload`, missing);
  const reachable = order.map((id) => parsed.get(id)!);
  // Uploaded files are matched by file name only: an import that lands on a file of another namespace means two
  // different files share that name (v1/types.xsd, v2/types.xsd). Say so instead of importing a broken schema set.
  for (const p of reachable) {
    for (const el of allDescendants(p.doc.documentElement, NS.xsd, 'import')) {
      const loc = attr(el, 'schemaLocation');
      const target = loc ? parsed.get(resolver.resolve(p.file, loc) ?? '') : undefined;
      if (!target || target.file.url || target.kind !== 'xsd' || !el.hasAttribute('namespace')) continue;
      const tns = attr(target.doc.documentElement, 'targetNamespace');
      if (tns !== attr(el, 'namespace')) {
        throw new WsdlImportError(`${loc} (imported by ${p.file.name}) expects ${attr(el, 'namespace') || 'no namespace'}, but the added file ${target.file.name} is ${tns || 'in no namespace'}. Different files probably share the name ${target.file.name}: import from the WSDL URL instead.`);
      }
    }
  }

  // Hand soap temp files, never a path from the client. It resolves every import through the bundle map, so it can
  // reach neither the network nor arbitrary paths.
  let tmpDir: string | null = null;
  try {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wsdl-'));
    const tmpOf = new Map<string, string>();
    const idOfTmp = new Map<string, string>();
    for (const p of reachable) {
      const fp = path.join(tmpDir, `${safeName(p.file.id)}.${p.kind === 'wsdl' ? 'wsdl' : 'xsd'}`);
      fs.writeFileSync(fp, p.file.content);
      tmpOf.set(p.file.id, fp);
      idOfTmp.set(path.resolve(fp), p.file.id);
    }
    await soap.createClientAsync(tmpOf.get(main.id)!, {
      wsdl_options: {
        overrideImportLocation: (_includePath: string, parentUri: string, location: string) => {
          const parentId = idOfTmp.get(path.resolve(parentUri));
          const target = parentId ? resolver.resolve(files.find((f) => f.id === parentId)!, location) : null;
          if (!target || !tmpOf.has(target)) throw new Error(`Import ${location} was not included in the upload`);
          return tmpOf.get(target)!;
        },
      },
    });
  } catch (e: any) {
    // A TypeError is the soap library tripping over a shape it does not model (e.g. a part element in no namespace);
    // the bundle was already parsed and every import resolved above, so the import goes on without it.
    // EXPLORE-R3-WSDL-6: the XML parser counts lines from 0; editors (and the user) count from 1.
    if (!(e instanceof TypeError)) throw new WsdlImportError('Failed to parse WSDL: ' + String(e?.message ?? e).replace(/\bLine: (\d+)/g, (_m, n) => `Line: ${Number(n) + 1}`));
  } finally {
    if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  // ── merge the WSDL parts (main first) ──
  const wsdls = reachable.filter((p) => p.kind === 'wsdl');
  const messages = new Map<string, El>();
  const portTypes = new Map<string, El>();
  const bindings = new Map<string, El>();
  const services: El[] = [];
  for (const w of wsdls) {
    const r = w.doc.documentElement;
    // Keyed by QName {definitions@targetNamespace}name: two imported WSDLs may both have a message "In".
    const tns = attr(r, 'targetNamespace');
    for (const [map, tag] of [[messages, 'message'], [portTypes, 'portType'], [bindings, 'binding']] as const) {
      for (const m of kids(r, NS.wsdl, tag)) { const k = `{${tns}}${attr(m, 'name')}`; if (!map.has(k)) map.set(k, m); }
    }
    services.push(...kids(r, NS.wsdl, 'service'));
  }
  const mainDefs = parsed.get(main.id)!.doc.documentElement;
  /** The component a QName attribute of `el` names; by local name alone only when the QName matches nothing (lenient). */
  const lookup = (map: Map<string, El>, el: El, qname: string): El | undefined => {
    const q = resolveQName(el, qname);
    const hit = map.get(`{${q.ns}}${q.local}`);
    if (hit) return hit;
    for (const [k, v] of map) if (k.slice(k.indexOf('}') + 1) === q.local) return v;
    return undefined;
  };

  // ── schema files: inline <types> schemas, plus every bundled xsd, under flat virtual names ──
  // `alt`: an rpc wrapper whose QName another operation already declares with other parts; used by that operation's own root only.
  const schemaFiles = new Map<string, { content: string; tns: string; includedOnly: boolean; alt?: boolean }>();
  const virtualOf = new Map<string, string>(); // bundle file id -> virtual name
  const fixups: { name: string; from: BundleFile; doc: El }[] = [];
  let inlineN = 0;
  for (const w of wsdls) {
    const defs = w.doc.documentElement;
    for (const types of kids(defs, NS.wsdl, 'types')) {
      for (const sch of kids(types, NS.xsd, 'schema')) {
        const name = `inline-${++inlineN}.xsd`;
        const text = serializeInlineSchema(sch, defs);
        const doc = parseXml(text, name);
        schemaFiles.set(name, { content: text, tns: attr(doc.documentElement, 'targetNamespace'), includedOnly: false });
        fixups.push({ name, from: w.file, doc });
      }
    }
  }
  let extN = 0;
  for (const p of reachable) {
    if (p.kind !== 'xsd') continue;
    const name = `f${++extN}-${safeName(basename(p.file.name) || 'schema')}`.replace(/(\.xsd)?$/i, '.xsd');
    virtualOf.set(p.file.id, name);
    schemaFiles.set(name, { content: p.file.content, tns: attr(p.doc.documentElement, 'targetNamespace'), includedOnly: false });
    fixups.push({ name, from: p.file, doc: parseXml(p.file.content, p.file.name) });
  }
  // Which bundled schemas are only ever pulled in by xs:include (those join their includer; importing them again would duplicate).
  const importedIds = new Set<string>();
  const includedIds = new Set<string>();
  for (const p of reachable) {
    for (const tag of ['import', 'include', 'redefine']) {
      for (const el of allDescendants(p.doc.documentElement, NS.xsd, tag)) {
        const loc = attr(el, 'schemaLocation');
        if (!loc) continue;
        const target = resolver.resolve(p.file, loc);
        if (target) (tag === 'import' ? importedIds : includedIds).add(target);
      }
    }
  }
  for (const [id, vname] of virtualOf) {
    if (includedIds.has(id) && !importedIds.has(id) && id !== main.id) schemaFiles.get(vname)!.includedOnly = true;
  }
  const rewrite = (fx: { name: string; from: BundleFile; doc: El }) => {
    let changed = false;
    for (const tag of ['import', 'include', 'redefine']) {
      for (const el of allDescendants(fx.doc.documentElement, NS.xsd, tag)) {
        const loc = attr(el, 'schemaLocation');
        if (!loc) {
          if (tag === 'import' && attr(el, 'namespace')) {
            const sib = Array.from(schemaFiles.entries()).find(([n, s]) => n !== fx.name && s.tns === attr(el, 'namespace'));
            if (sib) { el.setAttribute('schemaLocation', sib[0]); changed = true; }
          }
          continue;
        }
        const target = resolver.resolve(fx.from, loc);
        const v = target ? virtualOf.get(target) : undefined;
        if (v) { el.setAttribute('schemaLocation', v); changed = true; }
      }
    }
    if (changed) schemaFiles.get(fx.name)!.content = new XMLSerializer().serializeToString(fx.doc);
  };
  // A well-known namespace the bundle or an inline schema already provides: the built-in copy would declare its
  // components twice ("CryptoBinary does already exist"), so its imports point at that document instead.
  const builtIn = new Set(Array.from(virtualOf).filter(([id]) => id.startsWith('wk-')).map(([, v]) => v));
  for (const [id, vname] of Array.from(virtualOf)) {
    if (!builtIn.has(vname)) continue;
    const own = Array.from(schemaFiles).find(([n, s]) => !builtIn.has(n) && s.tns === schemaFiles.get(vname)!.tns);
    if (!own) continue;
    schemaFiles.delete(vname);
    virtualOf.set(id, own[0]);
    fixups.splice(fixups.findIndex((f) => f.name === vname), 1);
  }
  // A schema that refs {XMLSchema}schema imports that namespace (rewrite() then points it at the stub).
  for (const fx of fixups) {
    const r = fx.doc.documentElement;
    if (attr(r, 'targetNamespace') === NS.xsd || !refsXsdSchema(r) || allDescendants(r, NS.xsd, 'import').some((i) => attr(i, 'namespace') === NS.xsd)) continue;
    const imp = fx.doc.createElementNS(NS.xsd, r.prefix ? `${r.prefix}:import` : 'import');
    imp.setAttribute('namespace', NS.xsd);
    r.insertBefore(imp, r.firstChild);
  }
  for (const fx of fixups) rewrite(fx);

  // ── services → ports → operations ──
  const warnings: ImportWarning[] = [];
  const note = (code: ImportWarning['code'], message: string) => { if (!warnings.some((w) => w.message === message)) warnings.push({ code, message }); };
  for (const ns of unprovided) note('missing-component', `A schema imports the namespace ${ns || '(no namespace)'} without a schemaLocation, and no schema in the WSDL provides it: if a payload uses it, Validate reports the schema as unusable. Import the WSDL with that schema, or from its URL.`);
  if (!services.length) note('no-service', `The WSDL has no service (an abstract WSDL with ${portTypes.size} portType${portTypes.size === 1 ? '' : 's'} and ${bindings.size} binding${bindings.size === 1 ? '' : 's'}), so no requests were created. Import the WSDL that defines the service and its port addresses.`);
  for (const fx of fixups) {
    const found = xsd11Constructs(fx.doc.documentElement);
    if (found.length) warnings.push({ code: 'xsd11', message: `${fx.from.name}${fx.name.startsWith('inline-') ? ' (inline schema)' : ''} uses XSD 1.1 (${found.join(', ')}), which the validator does not support (XSD 1.0 only). The requests were imported; Validate may report their payload as not checked.` });
  }
  const operations: ValidationSet['operations'] = {};
  const plannedServices: PlannedService[] = [];
  const encodedByBinding = new Map<string, number>();
  // rpc/literal wrappers, and document/literal parts given by type= (`bare`: the part element itself, in no namespace)
  const rpcSchemas: { name: string; opKey: string; output?: boolean; ns: string; local: string; bare?: { ns: string; local: string }; parts: { name: string; typeQ?: { ns: string; local: string }; elementQ?: { ns: string; local: string } }[] }[] = [];
  const partElements: [{ ns: string; local: string }, string, string][] = [];
  const planned: { svc: PlannedService; port: PlannedPort; req: PlannedRequest; render: (sb: SampleBuilder) => string; renderSample: (sb: SampleBuilder, message: string) => SampleMessage | null }[] = [];

  for (const svc of services) {
    const ps: PlannedService = { name: attr(svc, 'name') || 'Service', ports: [] };
    plannedServices.push(ps);
    // Ports of one binding (the same service at several addresses, e.g. Load.0, Load.1, Load.2) are one folder named
    // by the binding, each operation once, as SoapUI shows them; the first port's address is used.
    const portsOfBinding = new Map<El, El[]>();
    for (const port of kids(svc, NS.wsdl, 'port')) {
      const b = lookup(bindings, port, attr(port, 'binding'));
      if (b) portsOfBinding.set(b, [...(portsOfBinding.get(b) ?? []), port]);
    }
    const doneBindings = new Set<El>();
    for (const port of kids(svc, NS.wsdl, 'port')) {
      let portName = attr(port, 'name');
      const binding = lookup(bindings, port, attr(port, 'binding'));
      const soapBinding = binding && (kid(binding, NS.soap11, 'binding') ?? kid(binding, NS.soap12, 'binding'));
      if (!binding) {
        // EXPLORE-R3-WSDL-5: the name as the WSDL writes it (tns:Nope), not {namespace}Nope.
        warnings.push({ code: 'missing-component', message: `Port ${portName} refers to binding ${attr(port, 'binding')}, which is not in the WSDL; the port was skipped.` });
        continue;
      }
      if (!soapBinding) {
        const httpish = binding && kid(binding, NS.http, 'binding');
        warnings.push({ code: 'http-binding', message: `Port ${portName} uses ${httpish ? 'an HTTP' : 'a non-SOAP'} binding and was skipped. Only SOAP 1.1 and 1.2 bindings are imported.` });
        continue;
      }
      const soapVersion: '1.1' | '1.2' = soapBinding.namespaceURI === NS.soap12 ? '1.2' : '1.1';
      const sns = soapVersion === '1.2' ? NS.soap12 : NS.soap11;
      const sharing = portsOfBinding.get(binding) ?? [];
      if (sharing.length > 1) {
        if (doneBindings.has(binding)) continue;
        doneBindings.add(binding);
        const bindingName = attr(binding, 'name') || portName;
        const at = (p: El) => { const a = kid(p, sns, 'address'); return (a && attr(a, 'location')) || 'no address'; };
        warnings.push({ code: 'shared-binding', message: `Ports ${sharing.map((p) => attr(p, 'name')).join(', ')} use the same binding ${bindingName}: its operations were imported once, in folder ${bindingName}, with the address of ${portName} (${at(port)}). The other addresses: ${sharing.slice(1).map((p) => `${attr(p, 'name')} ${at(p)}`).join(', ')}.` });
        portName = bindingName;
      }
      const address = kid(port, sns, 'address');
      const url = (address && attr(address, 'location')) || sanitizeSourceUrl(opts.sourceUrl)?.split('?')[0] || '';
      const pt = lookup(portTypes, binding, attr(binding, 'type'));
      if (!pt) {
        note('missing-component', `Binding ${attr(binding, 'name')} refers to portType ${attr(binding, 'type')}, which is not in the WSDL: the body of its operations is not known.`);
      }
      const pp: PlannedPort = { name: portName, requests: [] };
      ps.ports.push(pp);
      for (const bop of kids(binding, NS.wsdl, 'operation')) {
        const opName = attr(bop, 'name');
        const sop = kid(bop, sns, 'operation');
        const soapAction = (sop && attr(sop, 'soapAction')) || '';
        const style = ((sop && attr(sop, 'style')) || attr(soapBinding, 'style') || 'document') as 'document' | 'rpc';
        const bin = kid(bop, NS.wsdl, 'input');
        // SOAP with Attachments puts soap:body (and soap:header) inside mime:multipartRelated/mime:part.
        const sbody = bin && (kid(bin, sns, 'body') ?? allDescendants(bin, sns, 'body')[0]);
        const { use, namespace, parts: partsAttr } = sbody ? bodyNs(sbody) : { use: 'literal', namespace: '', parts: null };
        // Overloads share a name: match the portType operation by its input name (WSDL 1.1 §2.4.5 default: Op for
        // one-way, OpRequest for request-response, OpResponse for solicit-response), else the n-th one of that name.
        const sameName = pt ? kids(pt, NS.wsdl, 'operation').filter((o) => attr(o, 'name') === opName) : [];
        const inputName = (o: El) => {
          const k = kids(o, NS.wsdl).filter((c) => c.localName === 'input' || c.localName === 'output');
          const i = k.find((c) => c.localName === 'input');
          return i && (attr(i, 'name') || (k.length < 2 ? opName : k[0] === i ? `${opName}Request` : `${opName}Response`));
        };
        const ptOp = (bin && attr(bin, 'name') && sameName.find((o) => inputName(o) === attr(bin, 'name')))
          || sameName[kids(binding, NS.wsdl, 'operation').filter((o) => attr(o, 'name') === opName).indexOf(bop)] || sameName[0];
        if (pt && !ptOp) note('missing-component', `Binding ${attr(binding, 'name')}: operation ${opName} is not in portType ${attr(pt, 'name')}, so its body is not known.`);
        if (ptOp && !kid(ptOp, NS.wsdl, 'input')) note('output-only', `Operation ${opName} has no input (it is output-only): its request was created with an empty Body.`);
        const inMsgEl = ptOp && kid(ptOp, NS.wsdl, 'input');
        const msg = inMsgEl ? lookup(messages, inMsgEl, attr(inMsgEl, 'message')) : undefined;
        let parts = msg ? kids(msg, NS.wsdl, 'part') : [];
        if (partsAttr !== null) {
          const want = partsAttr.split(/\s+/).filter(Boolean);
          for (const w of want) if (msg && !parts.some((p) => attr(p, 'name') === w)) note('missing-component', `Operation ${opName}: soap:body parts= names ${w}, which is not a part of message ${attr(msg, 'name')}.`);
          parts = parts.filter((p) => want.includes(attr(p, 'name')));
        }
        else if (bin) {
          // Without parts=, the body is every part not bound to a soap:header of this same message, nor sent as a
          // SwA attachment (mime:content).
          const inHeader = [...allDescendants(bin, NS.soap11, 'header'), ...allDescendants(bin, NS.soap12, 'header')]
            .filter((h) => lookup(messages, h, attr(h, 'message')) === msg).map((h) => attr(h, 'part'))
            .concat(allDescendants(bin, NS.mime, 'content').map((c) => attr(c, 'part')));
          parts = parts.filter((p) => !inHeader.includes(attr(p, 'name')));
        }
        // Port names are unique per service only, and an overloaded operation repeats its name.
        let key = `${ps.name}/${portName}#${opName}`;
        for (let n = 2; operations[key]; n++) key = `${ps.name}/${portName}#${opName}~${n}`;
        for (const p of parts) if (attr(p, 'element')) partElements.push([resolveQName(p, attr(p, 'element')), `Part ${attr(p, 'name')} of message ${attr(msg, 'name')}`, attr(p, 'element')]);
        const partInfo = parts.map((p) => ({
          el: p,
          name: attr(p, 'name'),
          elementQ: attr(p, 'element') ? resolveQName(p, attr(p, 'element')) : undefined,
          typeQ: attr(p, 'type') ? resolveQName(p, attr(p, 'type')) : undefined,
          typeAttr: attr(p, 'type'),
        }));

        let inputElement: { ns: string; local: string } | null = null;
        if (style === 'rpc') inputElement = { ns: namespace, local: opName };
        else if (partInfo[0]?.elementQ) inputElement = partInfo[0].elementQ;
        else if (partInfo[0]?.typeQ && use !== 'encoded') {
          inputElement = { ns: '', local: partInfo[0].name };
          rpcSchemas.push({ name: `doc-${rpcSchemas.length + 1}-${safeName(opName)}.xsd`, opKey: key, ns: '', local: partInfo[0].name, bare: partInfo[0].typeQ, parts: [] });
        }
        // Elements in the Body: rpc always has its wrapper; document has one per body part (0 = an empty Body, which is
        // legal: an input message without parts, or no input at all); null when the input message is not found.
        const bodyParts = style === 'rpc' ? 1 : !ptOp ? null : !inMsgEl ? 0 : msg ? partInfo.length : null;
        // ── output and faults (what the response check and the sample response need) ──
        const outMsgEl = ptOp && kid(ptOp, NS.wsdl, 'output');
        const bout = kid(bop, NS.wsdl, 'output');
        const sbodyOut = bout && (kid(bout, sns, 'body') ?? allDescendants(bout, sns, 'body')[0]);
        const outBody = sbodyOut ? bodyNs(sbodyOut) : { use: 'literal', namespace: '', parts: null as string | null };
        const outMsg = outMsgEl ? lookup(messages, outMsgEl, attr(outMsgEl, 'message')) : undefined;
        let outParts = outMsg ? kids(outMsg, NS.wsdl, 'part') : [];
        // As the input: parts="" is an empty Body; without parts=, header-bound and SwA (mime:content) parts are not in it.
        if (outBody.parts !== null) { const want = outBody.parts.split(/\s+/).filter(Boolean); outParts = outParts.filter((p) => want.includes(attr(p, 'name'))); }
        else if (bout) {
          const inHeader = [...allDescendants(bout, NS.soap11, 'header'), ...allDescendants(bout, NS.soap12, 'header')]
            .filter((h) => lookup(messages, h, attr(h, 'message')) === outMsg).map((h) => attr(h, 'part'))
            .concat(allDescendants(bout, NS.mime, 'content').map((c) => attr(c, 'part')));
          outParts = outParts.filter((p) => !inHeader.includes(attr(p, 'name')));
        }
        const outInfo = outParts.map((p) => ({ name: attr(p, 'name'), elementQ: attr(p, 'element') ? resolveQName(p, attr(p, 'element')) : undefined, typeQ: attr(p, 'type') ? resolveQName(p, attr(p, 'type')) : undefined, typeAttr: attr(p, 'type') }));
        let outputElement: QName | null = null;
        if (outMsgEl) {
          if (style === 'rpc') outputElement = { ns: outBody.namespace, local: `${opName}Response` };
          else if (outInfo[0]?.elementQ) outputElement = outInfo[0].elementQ;
          else if (outInfo[0]?.typeQ && outBody.use !== 'encoded') {
            outputElement = { ns: '', local: outInfo[0].name };
            rpcSchemas.push({ name: `doc-${rpcSchemas.length + 1}-${safeName(opName)}Response.xsd`, opKey: key, output: true, ns: '', local: outInfo[0].name, bare: outInfo[0].typeQ, parts: [] });
          }
        }
        const outputBodyParts = style === 'rpc' ? (outMsgEl ? 1 : 0) : !ptOp ? null : !outMsgEl ? 0 : outMsg ? outInfo.length : null;
        const faultInfo = (ptOp ? kids(ptOp, NS.wsdl, 'fault') : []).map((f) => {
          const m = lookup(messages, f, attr(f, 'message'));
          const part = m && kids(m, NS.wsdl, 'part')[0];
          return { name: attr(f, 'name') || attr(m, 'name') || 'Fault', element: part && attr(part, 'element') ? resolveQName(part, attr(part, 'element')) : null, typeQ: part && attr(part, 'type') ? resolveQName(part, attr(part, 'type')) : null, partName: part ? attr(part, 'name') : '' };
        });
        operations[key] = {
          soapVersion, style, use: use === 'encoded' ? 'encoded' : 'literal', soapAction, inputElement, bodyParts, ...(style !== 'rpc' && !partInfo[0]?.elementQ && partInfo[0]?.typeQ ? { bare: true } : {}),
          service: ps.name, port: portName, name: opName, address: url, oneWay: !!ptOp && !outMsgEl,
          outputElement, outputBodyParts, outputUse: outBody.use === 'encoded' ? 'encoded' : 'literal',
          ...(style !== 'rpc' && !outInfo[0]?.elementQ && outInfo[0]?.typeQ ? { outputBare: true } : {}),
          faults: faultInfo.map((f) => ({ name: f.name, element: f.element })),
        };
        if (style === 'rpc' && use !== 'encoded') {
          rpcSchemas.push({ name: `rpc-${rpcSchemas.length + 1}-${safeName(opName)}.xsd`, opKey: key, ns: namespace, local: opName, parts: partInfo.map((p) => ({ name: p.name, typeQ: p.typeQ, elementQ: p.elementQ })) });
        }
        if (style === 'rpc' && outMsgEl && outBody.use !== 'encoded') {
          rpcSchemas.push({ name: `rpc-${rpcSchemas.length + 1}-${safeName(opName)}Response.xsd`, opKey: key, output: true, ns: outBody.namespace, local: `${opName}Response`, parts: outInfo.map((p) => ({ name: p.name, typeQ: p.typeQ, elementQ: p.elementQ })) });
        }
        if (use === 'encoded') encodedByBinding.set(attr(binding, 'name'), (encodedByBinding.get(attr(binding, 'name')) ?? 0) + 1);

        const headers = soapVersion === '1.2'
          ? [{ key: 'Content-Type', value: `application/soap+xml; charset=utf-8${soapAction ? `; action="${soapAction}"` : ''}`, enabled: true }]
          // SOAP 1.1 (WS-I BP R2744): the header is always sent, quoted, "" for an empty action.
          : [{ key: 'Content-Type', value: 'text/xml; charset=utf-8', enabled: true }, { key: 'SOAPAction', value: `"${soapAction}"`, enabled: true }];
        const req: PlannedRequest = { name: opName, url, operationKey: key, headers, body: '' };
        pp.requests.push(req);
        const envNs = soapVersion === '1.2' ? NS.env12 : NS.env11;
        // soap:header parts get a stub in <soapenv:Header>
        const headerParts = (bin ? allDescendants(bin, sns, 'header') : []).map((h: El) => {
          const m = lookup(messages, h, attr(h, 'message'));
          return m && kids(m, NS.wsdl, 'part').find((p) => attr(p, 'name') === attr(h, 'part'));
        }).filter(Boolean) as El[];
        const render = (sb: SampleBuilder): string => {
          const ind = '    ';
          let payload = '';
          if (style === 'rpc') {
            const inner = partInfo.map((p) => (p.elementQ ? sb.renderGlobal(p.elementQ.ns, p.elementQ.local, ind + '  ') : sb.renderTyped(p.name, p.typeQ ?? null, p.typeAttr, ind + '  '))).join('\n');
            const px = namespace ? sb.prefixFor(namespace) : '';
            const tag = px ? `${px}:${opName}` : opName;
            payload = inner ? `${ind}<${tag}>\n${inner}\n${ind}</${tag}>` : `${ind}<${tag}/>`;
          } else if (partInfo[0]?.elementQ) {
            payload = sb.renderGlobal(partInfo[0].elementQ.ns, partInfo[0].elementQ.local, ind);
          } else if (partInfo[0]) {
            payload = sb.renderTyped(partInfo[0].name, partInfo[0].typeQ ?? null, partInfo[0].typeAttr, ind);
          }
          // Declare every namespace the payload used on its first start tag so the body is well-formed on its own.
          const decls = sb.usedNamespaces().map(([p, n]) => ` xmlns:${p}="${xmlAttr(n)}"`).join('');
          payload = payload.replace(/^(\s*<[^\s>/]+)/, `$1${decls}`);
          const header = headerParts.map((p) => {
            const el = attr(p, 'element') ? resolveQName(p, attr(p, 'element')) : null;
            const t = attr(p, 'type') ? resolveQName(p, attr(p, 'type')) : null;
            const out = el ? sb.renderGlobal(el.ns, el.local, ind) : sb.renderTyped(attr(p, 'name'), t, attr(p, 'type'), ind);
            return out.replace(/^(\s*<[^\s>/]+)/, `$1${sb.usedNamespaces().filter(([, n]) => out.includes(`<${sb.prefixFor(n)}:`)).map(([px, n]) => ` xmlns:${px}="${xmlAttr(n)}"`).join('')}`);
          }).join('\n');
          return `<soapenv:Envelope xmlns:soapenv="${envNs}">\n  ${header ? `<soapenv:Header>\n${header}\n  </soapenv:Header>` : '<soapenv:Header/>'}\n  <soapenv:Body>${payload ? '\n' + payload : ''}\n  </soapenv:Body>\n</soapenv:Envelope>`;
        };
        // A sample response (output, a declared fault, or a Fault without detail) with type-valid values; never sent.
        const renderSample = (sb: SampleBuilder, message: string): SampleMessage | null => {
          const withDecls = (xml: string) => {
            const decls = sb.usedNamespaces().map(([p, n]) => ` xmlns:${p}="${xmlAttr(n)}"`).join('');
            return xml.replace(/^(\s*<[^\s>/]+)/, `$1${decls}`);
          };
          const ind = '    ';
          let inner = '', status = 200, element: string | null = null, label: string;
          if (message === 'output') {
            if (!outMsgEl) return null;
            if (style === 'rpc') {
              const kidsXml = outInfo.map((p) => (p.elementQ ? sb.renderGlobal(p.elementQ.ns, p.elementQ.local, ind + '  ') : sb.renderTyped(p.name, p.typeQ ?? null, p.typeAttr, ind + '  '))).join('\n');
              const px = outBody.namespace ? sb.prefixFor(outBody.namespace) : '';
              const tag = px ? `${px}:${opName}Response` : `${opName}Response`;
              inner = kidsXml ? `${ind}<${tag}>\n${kidsXml}\n${ind}</${tag}>` : `${ind}<${tag}/>`;
            } else if (outInfo[0]?.elementQ) inner = sb.renderGlobal(outInfo[0].elementQ.ns, outInfo[0].elementQ.local, ind);
            else if (outInfo[0]) inner = sb.renderTyped(outInfo[0].name, outInfo[0].typeQ ?? null, outInfo[0].typeAttr, ind);
            inner = withDecls(inner);
            element = outputElement?.local ?? null;
            label = `Output · ${element ?? 'empty Body'}`;
          } else if (message === 'fault' || message.startsWith('fault:')) {
            const f = message === 'fault' ? null : faultInfo.find((x) => x.name === message.slice(6));
            if (message !== 'fault' && !f) return null;
            status = 500;
            const di = ind + '    ';
            const detail = f ? withDecls(f.element ? sb.renderGlobal(f.element.ns, f.element.local, di) : sb.renderTyped(f.partName || f.name, f.typeQ, '', di)) : '';
            element = f ? (f.element?.local ?? f.partName ?? f.name) : null;
            label = f ? `Fault · ${f.name}` : 'SOAP Fault (no detail)';
            inner = soapVersion === '1.2'
              ? `${ind}<soapenv:Fault>\n${ind}  <soapenv:Code><soapenv:Value>soapenv:Receiver</soapenv:Value></soapenv:Code>\n${ind}  <soapenv:Reason><soapenv:Text xml:lang="en">string</soapenv:Text></soapenv:Reason>${detail ? `\n${ind}  <soapenv:Detail>\n${detail}\n${ind}  </soapenv:Detail>` : ''}\n${ind}</soapenv:Fault>`
              : `${ind}<soapenv:Fault>\n${ind}  <faultcode>soapenv:Server</faultcode>\n${ind}  <faultstring>string</faultstring>${detail ? `\n${ind}  <detail>\n${detail}\n${ind}  </detail>` : ''}\n${ind}</soapenv:Fault>`;
          } else return null;
          const body = `<soapenv:Envelope xmlns:soapenv="${envNs}">\n  <soapenv:Body>${inner ? '\n' + inner : ''}\n  </soapenv:Body>\n</soapenv:Envelope>`;
          return { status, body, element, label };
        };
        planned.push({ svc: ps, port: pp, req, render, renderSample });
      }
    }
  }

  // ── rpc/literal (and document parts given by type=): synthesize one schema per operation so the body element can be
  // validated. The same element twice (a SOAP 1.1 and a 1.2 binding of one operation) is declared once: a duplicate
  // global declaration would stop the whole set from compiling. The same QName with other parts (overloads, two
  // services) becomes an `alt` schema that only the operation's own root (root-N.xsd) loads instead of the first one. ──
  const synthesized = new Map<string, { sig: string; name: string }>();
  const altBySig = new Map<string, string>(); // QName + parts -> root of the alt schema
  const alts: { name: string; replaces: string; root: string }[] = [];
  // Global elements the WSDL's own schemas declare: an rpc wrapper of that QName is validated against it (a second
  // declaration would stop the set from compiling).
  const globals = (tag: string) => new Map<string, El>(fixups.flatMap((fx) => kids(fx.doc.documentElement, NS.xsd, tag).map((e) => [`{${attr(fx.doc.documentElement, 'targetNamespace')}}${attr(e, 'name')}`, e] as [string, El])));
  const declared = globals('element'), globalTypes = globals('complexType');
  /** The child element names of a declared element's (inline or named) complex type; null when it has none. */
  const childNames = (e: El): string[] | null => {
    let ct = kid(e, NS.xsd, 'complexType');
    if (!ct && attr(e, 'type')) { const q = resolveQName(e, attr(e, 'type')); ct = globalTypes.get(`{${q.ns}}${q.local}`); }
    const seq = ct && (kid(ct, NS.xsd, 'sequence') ?? kid(ct, NS.xsd, 'all'));
    return !ct ? null : seq ? kids(seq, NS.xsd, 'element').map((c) => attr(c, 'name') || resolveQName(c, attr(c, 'ref')).local) : [];
  };
  for (const r of rpcSchemas) {
    const key = `{${r.ns}}${r.local}`;
    const d = declared.get(key);
    if (d) {
      const t = attr(d, 'type') ? resolveQName(d, attr(d, 'type')) : null;
      const same = r.bare ? !!t && t.ns === r.bare.ns && t.local === r.bare.local
        : JSON.stringify(childNames(d)) === JSON.stringify(r.parts.map((p) => p.elementQ?.local ?? p.name));
      if (!same) operations[r.opKey].unvalidatable = `The schema declares the element ${key}, which this operation also uses as its body element, with another shape: the payload cannot be validated against the schema. The envelope was checked.`;
      continue;
    }
    const sig = JSON.stringify([r.bare ?? null, r.parts]);
    const prim = synthesized.get(key);
    if (prim && prim.sig === sig) continue;
    if (prim && altBySig.has(key + sig)) { operations[r.opKey][r.output ? "outputRoot" : "root"] = altBySig.get(key + sig); continue; }
    if (prim) {
      const root = `root-${alts.length + 2}.xsd`;
      alts.push({ name: r.name, replaces: prim.name, root });
      altBySig.set(key + sig, root);
      operations[r.opKey][r.output ? "outputRoot" : "root"] = root;
    } else synthesized.set(key, { sig, name: r.name });
    const nss = new Set<string>();
    let noNs = false; // a reference to a no-namespace component needs <xs:import/> unless the wrapper is in no namespace too
    const typeRef = (t: { ns: string; local: string }) => {
      if (t.ns && t.ns !== NS.xsd) nss.add(t.ns);
      if (!t.ns) noNs = true;
      const pre = t.ns === NS.xsd ? 'xs' : t.ns ? `p${Array.from(nss).indexOf(t.ns)}` : '';
      return `${pre ? pre + ':' : ''}${t.local}`;
    };
    const lines = r.parts.map((p) => {
      if (p.elementQ) { if (p.elementQ.ns) nss.add(p.elementQ.ns); else noNs = true; return `<xs:element ref="${p.elementQ.ns ? `p${Array.from(nss).indexOf(p.elementQ.ns)}:` : ''}${p.elementQ.local}"/>`; }
      return `<xs:element name="${p.name}" type="${typeRef(p.typeQ!)}"/>`;
    });
    const element = r.bare
      ? `<xs:element name="${r.local}" type="${typeRef(r.bare)}"/>`
      : `<xs:element name="${r.local}"><xs:complexType><xs:sequence>${lines.join('')}</xs:sequence></xs:complexType></xs:element>`;
    const nsList = Array.from(nss);
    const decl = nsList.map((n, i) => ` xmlns:p${i}="${xmlAttr(n)}"`).join('');
    // A schema may not xs:import its own namespace: those components join it through the ns-N wrapper include below.
    const imports = nsList.filter((n) => n !== r.ns).map((n) => `<xs:import namespace="${xmlAttr(n)}"/>`).join('') + (noNs && r.ns ? '<xs:import/>' : '');
    const content = `<?xml version="1.0"?><xs:schema xmlns:xs="${NS.xsd}"${decl}${r.ns ? ` targetNamespace="${xmlAttr(r.ns)}"` : ''}>${imports}${element}</xs:schema>`;
    schemaFiles.set(r.name, { content, tns: r.ns, includedOnly: false, alt: !!prim });
    const doc = parseXml(content, r.name);
    rewrite({ name: r.name, from: main, doc });
  }

  // ── one namespace spread over several documents: libxml loads only the first document it is asked to import for a
  // namespace, so each such namespace gets a wrapper that includes all of them, and every import of it points there ──
  const byNs = new Map<string, string[]>();
  for (const [name, s] of schemaFiles) if (!s.includedOnly && !s.alt && s.tns) byNs.set(s.tns, [...(byNs.get(s.tns) ?? []), name]);
  const wrapperOf = new Map<string, string>();
  for (const [ns, names] of byNs) {
    if (names.length < 2) continue;
    const w = `ns-${wrapperOf.size + 1}.xsd`;
    schemaFiles.set(w, { content: `<?xml version="1.0"?>\n<xs:schema xmlns:xs="${NS.xsd}" targetNamespace="${xmlAttr(ns)}">${names.map((n) => `<xs:include schemaLocation="${n}"/>`).join('')}</xs:schema>`, tns: ns, includedOnly: false });
    for (const n of names) wrapperOf.set(n, w);
  }
  if (wrapperOf.size) {
    for (const [name, s] of schemaFiles) {
      if (!name.endsWith('.xsd') || /^ns-\d+\.xsd$/.test(name)) continue;
      const doc = parseXml(s.content, name);
      let changed = false;
      for (const el of allDescendants(doc.documentElement, NS.xsd, 'import')) {
        const w = wrapperOf.get(attr(el, 'schemaLocation'));
        if (w) { el.setAttribute('schemaLocation', w); changed = true; }
      }
      if (changed) s.content = new XMLSerializer().serializeToString(doc);
    }
  }

  // ── root.xsd imports every schema document once per namespace; root-N.xsd does the same with one alt schema swapped in ──
  const buildRoot = (swap?: { from: string; to: string; wrapper: string }): string => {
    const seenNs = new Set<string>();
    const imports: string[] = [];
    for (const [name0, s] of Array.from(schemaFiles)) {
      if (s.includedOnly || s.alt || /^ns-/.test(name0)) continue;
      const name = swap && name0 === swap.from ? swap.to : name0;
      // root.xsd has no targetNamespace, so it may not xs:import a no-namespace schema; it includes each one instead.
      if (!s.tns) { imports.push(`<xs:include schemaLocation="${name}"/>`); continue; }
      if (seenNs.has(s.tns)) continue;
      seenNs.add(s.tns);
      const swapped = !!swap && (name0 === swap.from || (!!wrapperOf.get(swap.from) && wrapperOf.get(swap.from) === wrapperOf.get(name0)));
      const line = `<xs:import namespace="${xmlAttr(s.tns)}" schemaLocation="${swapped && swap!.wrapper ? swap!.wrapper : wrapperOf.get(name0) ?? name}"/>`;
      // first, so libxml loads the swapped namespace from here and skips the other imports of it
      if (swapped) imports.unshift(line); else imports.push(line);
    }
    return `<?xml version="1.0"?>\n<xs:schema xmlns:xs="${NS.xsd}">\n  ${imports.join('\n  ')}\n</xs:schema>`;
  };
  const validation: ValidationSet = { format: VALIDATION_FORMAT, root: "root.xsd", files: { "root.xsd": buildRoot() }, operations };
  alts.forEach((a, i) => {
    const s = schemaFiles.get(a.replaces)!;
    let wrapper = '';
    if (wrapperOf.has(a.replaces)) {
      wrapper = `ns-alt-${i + 1}.xsd`;
      const members = byNs.get(s.tns)!.map((n) => (n === a.replaces ? a.name : n));
      schemaFiles.set(wrapper, { content: `<?xml version="1.0"?>\n<xs:schema xmlns:xs="${NS.xsd}" targetNamespace="${xmlAttr(s.tns)}">${members.map((n) => `<xs:include schemaLocation="${n}"/>`).join('')}</xs:schema>`, tns: s.tns, includedOnly: false, alt: true });
    }
    validation.files[a.root] = buildRoot({ from: a.replaces, to: a.name, wrapper });
  });
  // The files are decoded text and reach xmllint as UTF-8: an encoding="UTF-16"/"ISO-8859-1" declaration would misread them.
  const asUtf8 = (t: string) => t.replace(/^﻿?(\s*<\?xml\b[^>]*?)\s+encoding\s*=\s*(["'])[^"']*\2/, '$1');
  for (const [name, s] of schemaFiles) validation.files[name] = asUtf8(s.content);

  // ── request bodies ──
  const sb = new SampleBuilder(Array.from(schemaFiles.values()).filter((s) => !s.alt).map((s) => s.content));
  for (const [q, where, written] of partElements) if (!sb.hasElement(q.ns, q.local)) note('missing-component', `${where} refers to element ${written}, which no schema declares: its body cannot be validated.`);
  let sampleBytes = 0, skipped = 0;
  for (const p of planned) {
    // UX P2-6: type-valid placeholders (like the sample response), so a fresh request passes Validate.
    sb.reset(true);
    if (sampleBytes > SAMPLE_TOTAL_BYTES) {
      sb.exhaust();
      p.req.body = p.render(sb).replace('<soapenv:Body>', '<soapenv:Body>\n    <!-- sample body not generated: the sample bodies of this WSDL reached 2 MB -->');
      skipped++;
      continue;
    }
    p.req.body = p.render(sb);
    sampleBytes += p.req.body.length;
  }
  if (skipped) note('sample-budget', `The sample bodies of this WSDL reached 2 MB, so ${skipped} request${skipped === 1 ? ' was' : 's were'} created with an empty Body; the operations can still be validated.`);

  for (const [bname, n] of encodedByBinding) {
    warnings.push({ code: 'encoded-binding', message: `Binding ${bname} uses SOAP encoding (use="encoded"). Its ${n} request${n === 1 ? ' was' : 's were'} imported but cannot be validated against the schema.` });
  }

  const firstService = plannedServices[0]?.name;
  const fromUrl = (() => { const u = sanitizeSourceUrl(opts.sourceUrl); return u ? basename(u.split('?')[0]) : ''; })();
  // R5-WSDL-COLLECTION-NAME: "S" and "SA" tell collections apart no better than nothing: the file (or URL) name does.
  const fromFile = (() => { const f = basename(files.find((x) => x.id === mainId)?.name || '').replace(/\.(wsdl|xml)$/i, ''); return /^service$/i.test(f) ? '' : f; })();
  const guess = attr(mainDefs, 'name') || firstService;
  const name = (opts.name?.trim()) || (guess && guess.length <= 2 ? fromFile || fromUrl.replace(/\.wsdl$/i, '') || guess : guess) || fromUrl || 'WSDL Service';
  const validationJson = JSON.stringify(validation);
  const storedFiles = reachable.filter((p) => !p.file.id.startsWith('wk-')).map((p) => ({ id: p.file.id, name: p.file.name, ...(p.file.url ? { url: p.file.url } : {}), content: p.file.content }));
  return {
    name,
    sourceUrl: sanitizeSourceUrl(opts.sourceUrl),
    services: plannedServices,
    warnings,
    validation,
    validationJson,
    sha256: createHash('sha256').update(validationJson).digest('hex'),
    storedFiles,
    sizeBytes: storedFiles.reduce((n, f) => n + Buffer.byteLength(f.content), 0),
    sample: (operationKey, message) => {
      const p = planned.find((x) => x.req.operationKey === operationKey);
      if (!p) return null;
      sb.reset(true);
      return p.renderSample(sb, message);
    },
  };
}
