/**
 * XML for scripts: a small strict parser, Postman's xml2Json and XPath 1.0.
 * The script sandbox is a Web Worker (and the command-line runner's VM), which has neither DOMParser nor
 * document.evaluate, so both live here with no imports. The response filter uses the browser's own engine (xmlPath.ts)
 * and shares only the namespace prefix rule below.
 */

export interface XNode {
  type: 'document' | 'element' | 'attribute' | 'text' | 'comment' | 'pi';
  /** Qualified name as written (element, attribute, PI target). */
  name: string;
  local: string;
  ns: string;
  value: string;
  parent: XNode | null;
  attrs: XNode[];
  children: XNode[];
  /** Position in document order. */
  order: number;
}

const XML_NS = 'http://www.w3.org/XML/1998/namespace';

/**
 * XPath 1.0 has no default namespace, so every namespace of a document gets a prefix: its own `xmlns:p`, and
 * `ns`, `ns2`, ... for default namespaces. `declarations` are the xmlns attributes in document order.
 */
export function prefixMap(declarations: [attribute: string, uri: string][]): Record<string, string> {
  const map: Record<string, string> = {};
  for (const [name, uri] of declarations) if (name.startsWith('xmlns:') && uri) map[name.slice(6)] ??= uri;
  let n = 0;
  for (const [name, uri] of declarations) {
    if (name !== 'xmlns' || !uri || Object.values(map).includes(uri)) continue;
    let prefix: string;
    do prefix = ++n === 1 ? 'ns' : `ns${n}`; while (prefix in map);
    map[prefix] = uri;
  }
  return map;
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const decode = (s: string) => s.replace(/&([^;&<\s]*);?/g, (m, name: string) => {
  if (m.endsWith(';')) {
    if (Object.prototype.hasOwnProperty.call(ENTITIES, name)) return ENTITIES[name];
    const code = /^#x([0-9a-f]+)$/i.exec(name) ? parseInt(name.slice(2), 16) : /^#\d+$/.test(name) ? Number(name.slice(1)) : NaN;
    if (code <= 0x10ffff) return String.fromCodePoint(code);
  }
  throw new Error(`Invalid XML: unknown entity "${m}"`);
});

export function parseXml(input: string): XNode {
  const text = String(input).replace(/^﻿/, '').replace(/\r\n?/g, '\n');
  let order = 0;
  const node = (type: XNode['type'], parent: XNode | null, name = '', value = ''): XNode =>
    ({ type, name, local: name.slice(name.indexOf(':') + 1), ns: '', value, parent, attrs: [], children: [], order: order++ });
  const root = node('document', null);
  let current = root;
  let scope: Record<string, string> = { xml: XML_NS };
  const scopes: Record<string, string>[] = [];
  const addText = (value: string) => {
    if (current === root) {
      if (value.trim()) throw new Error('Invalid XML: text outside the root element');
      return;
    }
    const last = current.children[current.children.length - 1];
    if (last?.type === 'text') last.value += value; // text and CDATA next to each other are one text node
    else if (value) current.children.push(node('text', current, '', value));
  };
  const token = /<!--([\s\S]*?)-->|<!\[CDATA\[([\s\S]*?)\]\]>|<!DOCTYPE(?:[^<>[]|\[[\s\S]*?\])*>|<\?([^\s?]+)\s*([\s\S]*?)\?>|<\/([^\s<>/]+)\s*>|<([^\s<>/!?][^\s<>/]*)((?:\s+[^\s<>/=]+\s*=\s*(?:"[^"<]*"|'[^'<]*'))*)\s*(\/?)>|([^<]+)|(<)/g;
  for (let m: RegExpExecArray | null; (m = token.exec(text));) {
    const [, comment, cdata, pi, piValue, close, open, attrs, selfClose, chars, broken] = m;
    if (broken) throw new Error(`Invalid XML: unexpected "<" at ${m.index}`);
    if (chars !== undefined) addText(decode(chars));
    else if (cdata !== undefined) addText(cdata);
    else if (comment !== undefined) current.children.push(node('comment', current, '', comment));
    else if (pi !== undefined) { if (pi.toLowerCase() !== 'xml') current.children.push(node('pi', current, pi, piValue)); }
    else if (close !== undefined) {
      if (current === root || current.name !== close) throw new Error(`Invalid XML: unexpected </${close}>`);
      current = current.parent!;
      scope = scopes.pop()!;
    } else if (open !== undefined) {
      if (current === root && root.children.some((c) => c.type === 'element')) throw new Error('Invalid XML: more than one root element');
      const el = node('element', current, open);
      const raw: [string, string][] = [];
      for (const a of attrs.matchAll(/([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
        if (raw.some(([n]) => n === a[1])) throw new Error(`Invalid XML: attribute "${a[1]}" twice`);
        raw.push([a[1], decode((a[2] ?? a[3]).replace(/[\n\t]/g, ' '))]);
      }
      const outer = scope;
      for (const [n, v] of raw) {
        if (n === 'xmlns') scope = { ...scope, '': v };
        else if (n.startsWith('xmlns:')) scope = { ...scope, [n.slice(6)]: v };
      }
      const nsOf = (name: string, unprefixed: string) => (name.includes(':') ? scope[name.slice(0, name.indexOf(':'))] ?? '' : unprefixed);
      el.ns = nsOf(open, scope[''] ?? '');
      el.attrs = raw.map(([n, v]) => {
        const a = node('attribute', el, n, v);
        a.ns = n === 'xmlns' || n.startsWith('xmlns:') ? 'http://www.w3.org/2000/xmlns/' : nsOf(n, '');
        return a;
      });
      current.children.push(el);
      if (selfClose) scope = outer;
      else { scopes.push(outer); current = el; }
    }
  }
  if (current !== root) throw new Error(`Invalid XML: <${current.name}> is not closed`);
  if (!root.children.some((c) => c.type === 'element')) throw new Error('Invalid XML: no root element');
  return root;
}

/** Postman's xml2Json: xml2js with explicitArray false, trim true, mergeAttrs false (attributes in `$`, text in `_`). */
export function xml2Json(xml: string): Record<string, any> {
  const convert = (el: XNode): any => {
    const out: Record<string, any> = Object.create(null);
    if (el.attrs.length) out.$ = Object.fromEntries(el.attrs.map((a) => [a.name, a.value]));
    let text = '';
    for (const c of el.children) {
      if (c.type === 'text') text += c.value;
      if (c.type !== 'element') continue;
      const value = convert(c);
      if (!(c.name in out)) out[c.name] = value;
      else if (Array.isArray(out[c.name])) out[c.name].push(value);
      else out[c.name] = [out[c.name], value];
    }
    text = text.trim();
    if (!Object.keys(out).length) return text;
    if (text) out._ = text;
    return { ...out };
  };
  const root = parseXml(xml).children.find((c) => c.type === 'element')!;
  return { [root.name]: convert(root) };
}

// ── XPath 1.0 ───────────────────────────────────────────────────────────────

type Value = XNode[] | string | number | boolean;
interface Ctx { node: XNode; pos: number; size: number; ns: Record<string, string> }
type Expr = (c: Ctx) => Value;

const stringValue = (n: XNode): string => (n.type === 'element' || n.type === 'document'
  ? n.children.map((c) => (c.type === 'comment' || c.type === 'pi' ? '' : stringValue(c))).join('')
  : n.value);
const toStr = (v: Value): string => (Array.isArray(v) ? (v.length ? stringValue(v[0]) : '') : String(v));
const toNum = (v: Value): number => {
  if (typeof v === 'number') return v;
  if (typeof v === 'boolean') return v ? 1 : 0;
  const s = toStr(v).trim();
  return /^-?(\d+(\.\d*)?|\.\d+)$/.test(s) ? Number(s) : NaN;
};
const toBool = (v: Value): boolean => (Array.isArray(v) ? v.length > 0 : typeof v === 'number' ? v !== 0 && !Number.isNaN(v) : !!v);
const nodes = (v: Value): XNode[] => { if (!Array.isArray(v)) throw new Error('XPath: a node-set was expected'); return v; };
const sorted = (list: XNode[]) => [...new Set(list)].sort((a, b) => a.order - b.order);

function compare(op: string, a: Value, b: Value): boolean {
  const test = (x: string | number | boolean, y: string | number | boolean): boolean => {
    if (op === '=' || op === '!=') {
      const eq = typeof x === 'boolean' || typeof y === 'boolean' ? toBool(x) === toBool(y)
        : typeof x === 'number' || typeof y === 'number' ? toNum(x) === toNum(y) : x === y;
      return op === '=' ? eq : !eq;
    }
    const [p, q] = [toNum(x), toNum(y)];
    return op === '<' ? p < q : op === '<=' ? p <= q : op === '>' ? p > q : p >= q;
  };
  // A node-set compares true when any of its nodes does; against a boolean it is itself a boolean.
  if (Array.isArray(a) && typeof b === 'boolean') return test(toBool(a), b);
  if (Array.isArray(b) && typeof a === 'boolean') return test(a, toBool(b));
  const items = (v: Value) => (Array.isArray(v) ? v.map(stringValue) : [v]);
  const right = items(b);
  return items(a).some((x) => right.some((y) => test(x, y)));
}

const descendants = (n: XNode, out: XNode[] = []): XNode[] => {
  for (const c of n.children) { out.push(c); descendants(c, out); }
  return out;
};
const ancestors = (n: XNode): XNode[] => { const out = []; for (let p = n.parent; p; p = p.parent) out.push(p); return out; };
const siblings = (n: XNode, after: boolean): XNode[] => {
  if (!n.parent || n.type === 'attribute') return [];
  const list = n.parent.children, i = list.indexOf(n);
  return after ? list.slice(i + 1) : list.slice(0, i).reverse();
};

/** Each axis lists its nodes in the axis' own order (reverse axes nearest first), which is what positions count. */
const AXES: Record<string, (n: XNode) => XNode[]> = {
  child: (n) => n.children,
  descendant: (n) => descendants(n),
  'descendant-or-self': (n) => descendants(n, [n]),
  self: (n) => [n],
  parent: (n) => (n.parent ? [n.parent] : []),
  ancestor: ancestors,
  'ancestor-or-self': (n) => [n, ...ancestors(n)],
  attribute: (n) => n.attrs.filter((a) => a.name !== 'xmlns' && !a.name.startsWith('xmlns:')),
  'following-sibling': (n) => siblings(n, true),
  'preceding-sibling': (n) => siblings(n, false),
  following: (n) => [n, ...ancestors(n)].flatMap((x) => siblings(x, true).flatMap((s) => descendants(s, [s]))),
  preceding: (n) => [n, ...ancestors(n)].flatMap((x) => siblings(x, false).flatMap((s) => descendants(s, [s]).reverse())),
};

const round = (n: number) => Math.round(n);
const FUNCTIONS: Record<string, [min: number, max: number, fn: (c: Ctx, args: Value[]) => Value]> = {
  last: [0, 0, (c) => c.size],
  position: [0, 0, (c) => c.pos],
  count: [1, 1, (_c, [a]) => nodes(a).length],
  'local-name': [0, 1, (c, [a]) => (a === undefined ? c.node : nodes(a)[0])?.local ?? ''],
  'namespace-uri': [0, 1, (c, [a]) => (a === undefined ? c.node : nodes(a)[0])?.ns ?? ''],
  name: [0, 1, (c, [a]) => (a === undefined ? c.node : nodes(a)[0])?.name ?? ''],
  string: [0, 1, (c, [a]) => toStr(a ?? [c.node])],
  concat: [2, Infinity, (_c, args) => args.map(toStr).join('')],
  'starts-with': [2, 2, (_c, [a, b]) => toStr(a).startsWith(toStr(b))],
  contains: [2, 2, (_c, [a, b]) => toStr(a).includes(toStr(b))],
  'substring-before': [2, 2, (_c, [a, b]) => { const s = toStr(a), i = s.indexOf(toStr(b)); return i < 0 ? '' : s.slice(0, i); }],
  'substring-after': [2, 2, (_c, [a, b]) => { const s = toStr(a), t = toStr(b), i = s.indexOf(t); return i < 0 ? '' : s.slice(i + t.length); }],
  substring: [2, 3, (_c, [a, b, d]) => {
    const from = round(toNum(b)), to = d === undefined ? Infinity : from + round(toNum(d));
    return [...toStr(a)].filter((_ch, i) => i + 1 >= from && i + 1 < to).join('');
  }],
  'string-length': [0, 1, (c, [a]) => [...toStr(a ?? [c.node])].length],
  'normalize-space': [0, 1, (c, [a]) => toStr(a ?? [c.node]).replace(/[ \t\r\n]+/g, ' ').replace(/^ | $/g, '')],
  translate: [3, 3, (_c, [a, b, d]) => {
    const from = [...toStr(b)], to = [...toStr(d)];
    return [...toStr(a)].map((ch) => { const i = from.indexOf(ch); return i < 0 ? ch : to[i] ?? ''; }).join('');
  }],
  boolean: [1, 1, (_c, [a]) => toBool(a)],
  not: [1, 1, (_c, [a]) => !toBool(a)],
  true: [0, 0, () => true],
  false: [0, 0, () => false],
  number: [0, 1, (c, [a]) => toNum(a ?? [c.node])],
  sum: [1, 1, (_c, [a]) => nodes(a).reduce((total, n) => total + toNum(stringValue(n)), 0)],
  floor: [1, 1, (_c, [a]) => Math.floor(toNum(a))],
  ceiling: [1, 1, (_c, [a]) => Math.ceil(toNum(a))],
  round: [1, 1, (_c, [a]) => round(toNum(a))],
};

function tokenize(expr: string): string[] {
  const name = '[\\p{L}_][\\p{L}\\p{N}\\p{M}_.\\-·]*';
  const re = new RegExp(`\\s*(\\d+(?:\\.\\d*)?|\\.\\d+|"[^"]*"|'[^']*'|::|//|\\.\\.|!=|<=|>=|[()\\[\\].@,/|+\\-=<>*]|${name}(?::(?:${name}|\\*))?)`, 'uy');
  const out: string[] = [];
  const text = expr.trimEnd();
  while (re.lastIndex < text.length) {
    const at = re.lastIndex;
    const m = re.exec(text);
    if (!m) throw new Error(`XPath: unexpected "${text.slice(at).trim()[0]}"`);
    out.push(m[1]);
  }
  return out;
}

const NODE_TYPES = ['node', 'text', 'comment', 'processing-instruction'];

function compile(source: string): Expr {
  const t = tokenize(source);
  let i = 0;
  const peek = (k = 0) => t[i + k];
  const eat = (value?: string) => {
    if (i >= t.length || (value !== undefined && t[i] !== value)) throw new Error(`XPath: expected "${value ?? 'more'}"`);
    return t[i++];
  };
  const accept = (...values: string[]) => (values.includes(t[i]) ? t[i++] : undefined);

  const binary = (next: () => Expr, ops: string[], apply: (op: string, a: Expr, b: Expr) => Expr) => (): Expr => {
    let left = next();
    for (let op; (op = accept(...ops));) left = apply(op, left, next());
    return left;
  };
  const unary = (): Expr => {
    if (accept('-')) { const e = unary(); return (c) => -toNum(e(c)); }
    return union();
  };
  const mul = binary(unary, ['*', 'div', 'mod'], (op, a, b) => (c) => {
    const [x, y] = [toNum(a(c)), toNum(b(c))];
    return op === '*' ? x * y : op === 'div' ? x / y : x % y;
  });
  const add = binary(mul, ['+', '-'], (op, a, b) => (c) => (op === '+' ? toNum(a(c)) + toNum(b(c)) : toNum(a(c)) - toNum(b(c))));
  const rel = binary(add, ['<', '<=', '>', '>='], (op, a, b) => (c) => compare(op, a(c), b(c)));
  const equality = binary(rel, ['=', '!='], (op, a, b) => (c) => compare(op, a(c), b(c)));
  const and = binary(equality, ['and'], (_op, a, b) => (c) => toBool(a(c)) && toBool(b(c)));
  const or = binary(and, ['or'], (_op, a, b) => (c) => toBool(a(c)) || toBool(b(c)));
  const union = binary(() => path(), ['|'], (_op, a, b) => (c) => sorted([...nodes(a(c)), ...nodes(b(c))]));

  const predicates = (): Expr[] => {
    const out: Expr[] = [];
    while (accept('[')) { out.push(or()); eat(']'); }
    return out;
  };
  const filter = (list: XNode[], preds: Expr[], ns: Ctx['ns']): XNode[] => preds.reduce((current, p) => current.filter((node, k) => {
    const v = p({ node, pos: k + 1, size: current.length, ns });
    return typeof v === 'number' ? v === k + 1 : toBool(v);
  }), list);

  type Step = (input: XNode[], ns: Ctx['ns']) => XNode[];
  const anyDescendant: Step = (input) => sorted(input.flatMap(AXES['descendant-or-self']));

  const step = (): Step => {
    if (accept('.')) return (input) => input;
    if (accept('..')) return (input) => sorted(input.flatMap(AXES.parent));
    let axis = 'child';
    if (accept('@')) axis = 'attribute';
    else if (peek(1) === '::') { axis = eat(); eat('::'); }
    if (!Object.prototype.hasOwnProperty.call(AXES, axis)) throw new Error(`XPath: unknown axis "${axis}"`);
    const test = eat();
    let match: (n: XNode, ns: Ctx['ns']) => boolean;
    const principal = axis === 'attribute' ? 'attribute' : 'element';
    if (NODE_TYPES.includes(test) && peek() === '(') {
      eat('(');
      const target = peek() !== ')' ? eat().slice(1, -1) : undefined;
      eat(')');
      const type = test === 'processing-instruction' ? 'pi' : test;
      match = (n) => type === 'node' || (n.type === type && (target === undefined || n.name === target));
    } else if (test === '*') {
      match = (n) => n.type === principal;
    } else {
      if (!/^[\p{L}_]/u.test(test)) throw new Error(`XPath: unexpected "${test}"`);
      const colon = test.indexOf(':');
      const prefix = colon < 0 ? '' : test.slice(0, colon);
      const local = test.slice(colon + 1);
      const uri = (ns: Ctx['ns']) => {
        if (!prefix) return '';
        if (!Object.prototype.hasOwnProperty.call(ns, prefix)) throw new Error(`XPath: unknown namespace prefix "${prefix}"`);
        return ns[prefix];
      };
      match = (n, ns) => { const u = uri(ns); return n.type === principal && n.ns === u && (local === '*' || n.local === local); };
    }
    const preds = predicates();
    return (input, ns) => sorted(input.flatMap((node) => filter(AXES[axis](node).filter((n) => match(n, ns)), preds, ns)));
  };

  const steps = (first: Step[]): Step[] => {
    const list = [...first, step()];
    for (let op; (op = accept('/', '//'));) {
      if (op === '//') list.push(anyDescendant);
      list.push(step());
    }
    return list;
  };
  const walk = (list: Step[], from: XNode[], ns: Ctx['ns']) => list.reduce((current, s) => s(current, ns), from);
  const startsStep = () => peek() !== undefined && (/^[\p{L}_]/u.test(peek()) || ['.', '..', '@', '*'].includes(peek()));
  const documentOf = (n: XNode) => { while (n.parent) n = n.parent; return n; };

  function path(): Expr {
    const first = peek();
    if (first === undefined) throw new Error('XPath: unexpected end');
    const isCall = /^[\p{L}_]/u.test(first) && peek(1) === '(' && !NODE_TYPES.includes(first);
    if (first === '(' || /^["'\d]|^\.\d/.test(first) || isCall) {
      const primary = primaryExpr(isCall);
      const preds = predicates();
      const filtered: Expr = preds.length ? (c) => filter(nodes(primary(c)), preds, c.ns) : primary;
      const op = accept('/', '//');
      if (!op) return filtered;
      const list = steps(op === '//' ? [anyDescendant] : []);
      return (c) => walk(list, nodes(filtered(c)), c.ns);
    }
    const op = accept('/', '//');
    if (op === '/' && !startsStep()) return (c) => [documentOf(c.node)];
    const list = steps(op === '//' ? [anyDescendant] : []);
    return (c) => walk(list, [op ? documentOf(c.node) : c.node], c.ns);
  }

  function primaryExpr(isCall: boolean): Expr {
    const token = eat();
    if (token === '(') { const e = or(); eat(')'); return e; }
    if (/^["']/.test(token)) return () => token.slice(1, -1);
    if (!isCall) return () => Number(token);
    eat('(');
    const args: Expr[] = [];
    if (peek() !== ')') do args.push(or()); while (accept(','));
    eat(')');
    if (!Object.prototype.hasOwnProperty.call(FUNCTIONS, token)) throw new Error(`XPath: unknown function "${token}()"`);
    const [min, max, fn] = FUNCTIONS[token];
    if (args.length < min || args.length > max) throw new Error(`XPath: wrong number of arguments for ${token}()`);
    return (c) => fn(c, args.map((a) => a(c)));
  }

  const result = or();
  if (i < t.length) throw new Error(`XPath: unexpected "${t[i]}"`);
  return result;
}

/**
 * The script helper `xpath(xml, expression, namespaces?)`. A node-set comes back as an array of string values (an empty
 * array when nothing matched); count(), string() and comparisons give a number, string or boolean. The document's own
 * prefixes work as they are (default namespaces are ns, ns2, ...); `namespaces` adds or overrides prefixes.
 */
export function xpath(xml: string, expression: string, namespaces?: Record<string, string>): string[] | string | number | boolean {
  const doc = parseXml(xml);
  const declarations = descendants(doc).flatMap((n) => n.attrs.map((a): [string, string] => [a.name, a.value]));
  const ns = { xml: XML_NS, ...prefixMap(declarations), ...namespaces };
  const result = compile(String(expression))({ node: doc, pos: 1, size: 1, ns });
  return Array.isArray(result) ? result.map(stringValue) : result;
}
