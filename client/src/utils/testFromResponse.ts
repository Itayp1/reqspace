/**
 * "Create a test from the response" (docs/plans/test-from-response-spec.md): which value is at a place in the shown
 * text, the tests that value offers, the structure (JSON schema) of a whole response, and how a test is added to the
 * script. Pure functions; the menu is in components/response/AddTest.tsx.
 */
import { jsPath } from './jsonPath';

export type Path = (string | number)[];
export interface Choice {
  id: string;
  /** The menu's text. */
  label: string;
  /** The test's name(s), for the toast. */
  name: string;
  code: string;
}

// ---- position in the shown text ----

export interface Spot { path: Path; from: number; to: number }
export interface XmlSpot { index: number; attr?: string; from: number; to: number }

/** Picks the value for a position: the token under it, else the first one on its line, else the innermost around it. */
function picker<T>(text: string, offset: number) {
  const lineStart = text.lastIndexOf('\n', offset - 1) + 1;
  const lineEnd = text.indexOf('\n', offset);
  const onLine = (i: number) => i >= lineStart && (lineEnd < 0 || i < lineEnd);
  let under: T | null = null, first: T | null = null, firstAt = Infinity, closing: T | null = null, around: T | null = null, aroundSize = Infinity;
  return {
    /** `tokens`: the node's own characters (key, value, brackets or tags), both ends counted. `starts` / `ends`: where it begins and ends. */
    see(spot: T, tokens: [number, number][], starts: number, ends: number) {
      if (tokens.some(([a, b]) => offset >= a && offset <= b)) under ??= spot; // children are seen before what holds them
      if (onLine(starts) && starts < firstAt) { first = spot; firstAt = starts; }
      if (onLine(ends - 1)) closing ??= spot;
      if (offset >= starts && offset <= ends && ends - starts < aroundSize) { around = spot; aroundSize = ends - starts; }
    },
    result: (): T | null => under ?? first ?? closing ?? around,
  };
}

/** The value at `offset` of a JSON text (the caller has already parsed it, so it is valid). */
export function jsonSpotAt(text: string, offset: number): Spot | null {
  const pick = picker<Spot>(text, offset);
  let i = 0;
  const space = () => { while (i < text.length && /[\s﻿]/.test(text[i])) i++; };
  const string = () => {
    let j = i + 1;
    while (j < text.length && text[j] !== '"') j += text[j] === '\\' ? 2 : 1;
    const raw = text.slice(i, j + 1);
    i = j + 1;
    return raw;
  };
  const value = (path: Path, keyFrom: number | null) => {
    space();
    const start = i, open = text[i];
    const tokens: [number, number][] = keyFrom === null ? [] : [[keyFrom, start - 1]];
    if (open === '{' || open === '[') {
      i++;
      space();
      for (let n = 0; i < text.length && text[i] !== '}' && text[i] !== ']'; n++) {
        if (open === '{') {
          const at = i, key = JSON.parse(string()) as string;
          space(); i++; // the colon
          value([...path, key], at);
        } else value([...path, n], null);
        space();
        if (text[i] === ',') { i++; space(); }
      }
      i++;
      tokens.push([start, start + 1], [i - 1, i]);
    } else {
      if (open === '"') string();
      else while (i < text.length && !/[\s,\]}]/.test(text[i])) i++;
      tokens.push([start, i]);
    }
    pick.see({ path, from: keyFrom ?? start, to: i }, tokens, keyFrom ?? start, i);
  };
  value([], null);
  return pick.result();
}

const MARKUP = /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<\?[\s\S]*?\?>|<!DOCTYPE[^>[]*(?:\[[\s\S]*?\])?\s*>|<\/[^>]*>|<(?:[^<>"']|"[^"]*"|'[^']*')*>/g;

/** The element (or attribute) at `offset` of well-formed XML. `index` counts elements in document order. */
export function xmlSpotAt(text: string, offset: number): XmlSpot | null {
  const pick = picker<XmlSpot>(text, offset);
  const open: { index: number; from: number; tagEnd: number; children: number; attrs: [string, number, number][] }[] = [];
  let count = 0, attrHit: XmlSpot | null = null;
  const close = (el: (typeof open)[number], closeFrom: number, end: number) => {
    const tokens: [number, number][] = [[el.from, el.tagEnd]];
    if (end !== el.tagEnd) tokens.push([closeFrom, end]);
    if (!el.children) tokens.push([el.tagEnd, closeFrom]);
    pick.see({ index: el.index, from: el.from, to: end }, tokens, el.from, end);
  };
  for (const m of text.matchAll(MARKUP)) {
    const tag = m[0], from = m.index, end = from + tag.length;
    if (tag.startsWith('<!') || tag.startsWith('<?')) continue;
    if (tag.startsWith('</')) { const el = open.pop(); if (el) close(el, from, end); continue; }
    if (open.length) open[open.length - 1].children++;
    const index = count++;
    for (const a of tag.matchAll(/\s([^\s=/<>]+)\s*=\s*(?:"[^"]*"|'[^']*')/g)) {
      const at = from + a.index + 1, to = from + a.index + a[0].length;
      if (a[1] !== 'xmlns' && !a[1].startsWith('xmlns:') && offset >= at && offset <= to) attrHit = { index, attr: a[1], from: at, to };
    }
    const el = { index, from, tagEnd: end, children: 0, attrs: [] };
    if (tag.endsWith('/>')) close(el, end, end); else open.push(el);
  }
  return attrHit ?? pick.result();
}

export interface XmlValue { name: string; xpath: string; /** Null for an element with children. */ text: string | null }

/** The XPath (with the prefixes of the filter's `?` list) and the short name of an element or one of its attributes. */
export function xmlValueOf(doc: Document, namespaces: Record<string, string>, index: number, attr?: string): XmlValue | null {
  const target = doc.getElementsByTagName('*')[index];
  if (!target) return null;
  const prefixOf = (uri: string, own: string | null) => (own && namespaces[own] === uri ? own : Object.keys(namespaces).find((p) => namespaces[p] === uri));
  const step = (node: Element | Attr) => {
    if (!node.namespaceURI) return node.localName;
    const prefix = node.namespaceURI === 'http://www.w3.org/XML/1998/namespace' ? 'xml' : prefixOf(node.namespaceURI, node.prefix);
    return prefix ? `${prefix}:${node.localName}` : null;
  };
  const steps: string[] = [], names: string[] = [];
  for (let el: Element | null = target; el; el = el.parentElement) {
    const node: Element = el;
    const named = step(node);
    const same = Array.from(node.parentElement?.children ?? [node]).filter((x) => x.localName === node.localName && (!named || x.namespaceURI === node.namespaceURI));
    const n = same.length > 1 ? `[${same.indexOf(node) + 1}]` : '';
    steps.unshift((named ?? `*[local-name()='${node.localName}']`) + n);
    names.unshift(node.localName + n);
  }
  const short = names[0] === 'Envelope' && names.length > 2 ? names.slice(2) : names;
  let xpath = '/' + steps.join('/'), name = short.join('/'), value: string | null = target.children.length ? null : target.textContent ?? '';
  if (attr) {
    const a = target.getAttributeNode(attr);
    if (!a) return null;
    xpath += `/@${step(a) ?? `*[local-name()='${a.localName}']`}`;
    name += `/@${a.name}`;
    value = a.value;
  }
  return { xpath, name, text: value };
}

// ---- the tests ----

const q = JSON.stringify;
const block = (name: string, line: string) => `pm.test(${q(name)}, function () {\n    ${line}\n});`;
/** Long values are cut in the menu, never in the code. */
export const cut = (s: string) => (s.length > 32 ? s.slice(0, 31) + '…' : s);
const MAX_EQUALS = 200;

const choice = (subject: string, target: string) => (id: string, what: string, chain: string, shown = what): Choice =>
  ({ id, label: `Test that it ${shown}`, name: `${subject} ${what}`, code: block(`${subject} ${what}`, `pm.expect(${target}).to.${chain};`) });

/** The tests for one value of a JSON response, "exists" first: ids and dates change between sends. */
export function jsonTests(path: Path, value: unknown): Choice[] {
  const T = choice(jsPath(path) || 'response', 'pm.response.json()' + path.map((s) => (typeof s === 'string' && /^[A-Za-z_$][\w$]*$/.test(s) ? `?.${s}` : `?.[${q(s)}]`)).join(''));
  if (value === null) return [T('null', 'is null', 'eql(null)')];
  const exists = T('exists', 'exists', 'exist');
  const equals = () => (String(value).length <= MAX_EQUALS && (typeof value !== 'number' || Number.isFinite(value))
    ? [T('equals', `equals ${q(value)}`, `eql(${q(value)})`, `equals ${cut(q(value))}`)] : []);
  if (typeof value === 'string') return [exists, ...equals(), T('type', 'is text', 'be.a("string")')];
  if (typeof value === 'number') return [exists, ...equals(), T('type', 'is a number', 'be.a("number")')];
  if (typeof value === 'boolean') return [exists, ...equals(), T('type', 'is true or false', 'be.a("boolean")')];
  if (Array.isArray(value)) {
    return [exists, T('length', `has ${value.length} item${value.length === 1 ? '' : 's'}`, `have.lengthOf(${value.length})`),
      ...(value.length ? [T('notempty', 'is not empty', 'not.be.empty')] : [])];
  }
  return [exists];
}

export function xmlTests({ name, xpath, text }: XmlValue): Choice[] {
  const T = choice(name, `xpath(pm.response.text(), ${q(xpath)})[0]`);
  const exists = T('exists', 'exists', 'exist');
  if (text === null) return [exists];
  return [exists,
    ...(text.length <= MAX_EQUALS ? [T('equals', `equals ${q(text)}`, `eql(${q(text)})`, `equals ${cut(q(text))}`)] : []),
    ...(/^-?\d+(\.\d+)?$/.test(text) ? [T('type', 'is a number', 'match(/^-?\\d+(\\.\\d+)?$/)')] : [])];
}

export function statusTests(code: number): Choice[] {
  return [
    { id: 'status', label: `Test that the status is ${code}`, name: `Status code is ${code}`, code: block(`Status code is ${code}`, `pm.response.to.have.status(${code});`) },
    ...(code >= 200 && code < 300 ? [{ id: 'success', label: 'Test that the status is any 2xx', name: 'Status code is 2xx', code: block('Status code is 2xx', 'pm.response.to.be.success;') }] : []),
  ];
}

// ---- the structure of the whole response: a schema of shapes, never of values ----

export interface Schema { type?: string | string[]; properties?: Record<string, Schema>; required?: string[]; items?: Schema }

const MAX_LEVELS = 20;
const MAX_TEXT = 50_000;
const TYPES = ['object', 'array', 'string', 'number', 'boolean', 'null'];
const kindOf = (v: unknown) => (v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v);

/** One schema for all the values seen at the same place (the items of a list are merged). Only words draft-04 and draft-07 read alike. */
export function schemaOf(values: unknown[], levels = MAX_LEVELS + 1): Schema {
  const found = new Set<string>(values.map(kindOf));
  const types = TYPES.filter((t) => found.has(t));
  if (!types.length || types.join() === 'null') return {}; // only null was seen: the real type is unknown
  const out: Schema = { type: types.length === 1 ? types[0] : types };
  if (levels <= 1) return out;
  const objects = values.filter((v) => kindOf(v) === 'object') as Record<string, unknown>[];
  const seen = new Map<string, unknown[]>();
  for (const o of objects) {
    for (const k of Object.keys(o)) {
      const list = seen.get(k);
      if (list) list.push(o[k]); else seen.set(k, [o[k]]);
    }
  }
  const properties: Record<string, Schema> = {};
  const required: string[] = [];
  for (const [k, list] of seen) {
    const always = list.length === objects.length;
    // Every JS object has these names, so Ajv cannot see that one is missing.
    if (k === '__proto__' || (k in {} && !always)) continue;
    properties[k] = schemaOf(list, levels - 1);
    if (always) required.push(k);
  }
  if (seen.size && Object.keys(properties).length) out.properties = properties;
  if (required.length) out.required = required; // draft-04 does not allow an empty list
  const items: unknown[] = [];
  for (const v of values) if (Array.isArray(v)) for (const item of v) items.push(item);
  if (items.length) out.items = schemaOf(items, levels - 1);
  return out;
}

const depthOf = (s: Schema): number => {
  let deepest = 0;
  for (const kid of Object.values(s.properties ?? {})) deepest = Math.max(deepest, depthOf(kid));
  if (s.items) deepest = Math.max(deepest, depthOf(s.items));
  return 1 + deepest;
};

const prune = (s: Schema, levels: number): Schema => {
  if (levels <= 1) return s.type ? { type: s.type } : {};
  const out: Schema = { ...s };
  if (s.properties) out.properties = Object.fromEntries(Object.entries(s.properties).map(([k, v]) => [k, prune(v, levels - 1)]));
  if (s.items) out.items = prune(s.items, levels - 1);
  return out;
};

const oneLine = (v: unknown): string => {
  if (Array.isArray(v)) return `[${v.map(oneLine).join(', ')}]`;
  if (!v || typeof v !== 'object') return q(v);
  const entries = Object.entries(v);
  return entries.length ? `{ ${entries.map(([k, x]) => `${q(k)}: ${oneLine(x)}`).join(', ')} }` : '{}';
};
/** JSON with every part that fits in 100 characters on one line. */
function format(v: unknown, pad: string): string {
  const line = oneLine(v);
  if (line.length + pad.length <= 100 || !v || typeof v !== 'object') return line;
  const inner = pad + '    ';
  const rows = Array.isArray(v) ? v.map((x) => inner + format(x, inner)) : Object.entries(v).map(([k, x]) => `${inner}${q(k)}: ${format(x, inner)}`);
  return Array.isArray(v) ? `[\n${rows.join(',\n')}\n${pad}]` : `{\n${rows.join(',\n')}\n${pad}}`;
}

export function structureTest(data: unknown): { schema: Schema; name: string; code: string } {
  let schema = schemaOf([data]), text = '', levels = 0;
  for (;;) {
    const depth = depthOf(schema);
    if (depth <= MAX_LEVELS) text = format(schema, '    ');
    if (depth <= 1 || (depth <= MAX_LEVELS && text.length <= MAX_TEXT)) break;
    levels = depth - 1;
    schema = prune(schema, levels);
  }
  const name = 'Response structure' + (levels ? ` (first ${levels} level${levels === 1 ? '' : 's'})` : '');
  return { schema, name, code: `pm.test(${q(name)}, function () {\n    const schema = ${text};\n    pm.response.to.have.jsonSchema(schema);\n});` };
}

/** A structure block made here whose schema is still plain JSON, with the status test right above it. */
const BLOCK = /(?:pm\.test\("Status code is (\d+)", function \(\) \{\r?\n {4}pm\.response\.to\.have\.status\(\1\);\r?\n\}\);\r?\n\r?\n)?pm\.test\("Response structure(?: \(first \d+ levels?\))?", function \(\) \{\r?\n {4}const schema = ((?:(?!\npm\.test\()[\s\S])*?);\r?\n {4}pm\.response\.to\.have\.jsonSchema\(schema\);\r?\n\}\);/g;

function structureBlocks(script: string): { text: string; schema: unknown; hasStatus: boolean }[] {
  const out: { text: string; schema: unknown; hasStatus: boolean }[] = [];
  for (const m of script.matchAll(BLOCK)) {
    try { out.push({ text: m[0], schema: JSON.parse(m[2]), hasStatus: m[1] !== undefined }); } catch { /* changed by hand into code: not ours any more */ }
  }
  return out;
}

/** The same structure, whatever the order of the keys. */
const canon = (v: unknown): string => (Array.isArray(v) ? q(v.map(canon).sort()) : v && typeof v === 'object'
  ? `{${Object.keys(v).sort().map((k) => q(k) + ':' + canon((v as any)[k])).join()}}` : q(v));

/** Is this test in the script, letter for letter (whatever the line endings)? */
export const hasTest = (script: string, code: string) => script.replace(/\r\n/g, '\n').includes(code);

export interface WholeChoice extends Choice {
  /** Why it is greyed out. */
  have?: boolean;
  /** The block in the script this one takes the place of. */
  old?: string;
  /** Adds (or replaces) two tests. */
  two?: boolean;
  sub: string;
}

/** "Test the status and structure" for a JSON response, against what the script already has. */
export function wholeChoice(script: string, data: unknown, status: number, statusText: string): WholeChoice {
  const made = structureTest(data);
  const [first] = statusTests(status);
  const blocks = structureBlocks(script);
  const wanted = canon(made.schema);
  const base = { id: 'schema', label: 'Test the status and structure' };
  if (blocks.some((b) => canon(b.schema) === wanted)) return { ...base, name: made.name, code: made.code, have: true, sub: 'The structure is already in Tests.' };
  const [old] = blocks;
  if (old) {
    return {
      ...base, label: 'Replace the structure test', old: old.text, two: old.hasStatus,
      name: old.hasStatus ? `${first.name} and ${made.name}` : made.name,
      code: old.hasStatus ? `${first.code}\n\n${made.code}` : made.code,
      sub: `The structure of this response${status >= 400 ? ` (${`${status} ${statusText}`.trim()})` : ''} is different from the one in Tests.`,
    };
  }
  const two = !hasTest(script, first.code);
  return {
    ...base, two, name: two ? `${first.name} and ${made.name}` : made.name, code: two ? `${first.code}\n\n${made.code}` : made.code,
    sub: `${status}, and the fields and types of the whole response. Never the values.`,
  };
}

/** The script with the test added: at the end, after a blank line, or in the place of `old`. Nothing else changes. */
export function addToScript(script: string, code: string, old?: string): string {
  const eol = script.includes('\r\n') ? '\r\n' : '\n';
  const text = code.replace(/\n/g, eol);
  if (old) return script.replace(old, () => text);
  if (!script.trim()) return text + eol;
  const gap = /\n[ \t]*\r?\n$/.test(script) ? '' : script.endsWith('\n') ? eol : eol + eol;
  return script + gap + text + eol;
}
