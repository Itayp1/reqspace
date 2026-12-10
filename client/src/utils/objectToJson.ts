// Object to JSON (OBJ-TO-JSON): turns a JavaScript object/array literal into JSON text.
// A small hand-written parser: nothing is ever evaluated (no eval, no Function). {{variables}} stay as written,
// number text is never sent through Number(), and the output is indented with the caller's indent.
// Spec: docs/plans/object-to-json-spec.md; reference port of docs/plans/object-to-json-prototype.html.

export interface ObjectToJsonStats { keys: number; quotes: number; commas: number; comments: number; undef: number; nan: number; nums: number; prefix: number }
export interface ObjectToJsonError { msg: string; pos: number; line: number; col: number }
export type ObjectToJsonResult =
  | { ok: true; text: string; stats: ObjectToJsonStats; nonJson: boolean }
  | { ok: false; nonJson: boolean; error: ObjectToJsonError };

/** empty | json | invalid (broken JSON) | object (convertible JS) | objectErr (JS-like, cannot convert) | unchecked (too large). */
export type DetectState = 'empty' | 'json' | 'invalid' | 'object' | 'objectErr' | 'unchecked';

export const DEPTH_MAX = 500;
/** Bodies over this size are not checked while typing (the shortcut and the editor menu still convert). */
export const DETECT_LIMIT = 256 * 1024;

type Node = { t: 'lit'; v: string } | { t: 'undef' } | { t: 'obj'; entries: Array<[string, Node]> } | { t: 'arr'; items: Node[] };

class ConvErr extends Error { pos: number; constructor(msg: string, pos: number) { super(msg); this.pos = pos; } }

const ID_START = /[A-Za-z_$À-￿]/;
const ID_PART = /[A-Za-z0-9_$À-￿]/;
const RX_RADIX = /0([xX][0-9a-fA-F](?:_?[0-9a-fA-F])*|[oO][0-7](?:_?[0-7])*|[bB][01](?:_?[01])*)n?/y;
const RX_DEC = /(\d(?:_?\d)*)?(\.(?:\d(?:_?\d)*)?)?([eE][+-]?\d(?:_?\d)*)?n?/y;
const RX_PREFIX = /(?:(?:const|let|var)\s+[A-Za-z_$][\w$]*\s*=|module\.exports\s*=|export\s+default)\s*/y;
const OPERATORS = '+-*/%?.&|<>=!';

export function objectToJson(src: string, indent = '  '): ObjectToJsonResult {
  let i = 0;
  const n = src.length;
  const st: ObjectToJsonStats = { keys: 0, quotes: 0, commas: 0, comments: 0, undef: 0, nan: 0, nums: 0, prefix: 0 };
  const fail = (m: string, p = i): never => { throw new ConvErr(m, p); };
  const isIdStart = (c: string | undefined) => !!c && ID_START.test(c);
  const isId = (c: string | undefined) => !!c && ID_PART.test(c);
  const lineCol = (p: number) => { let line = 1, last = -1; for (let k = 0; k < p && k < n; k++) if (src[k] === '\n') { line++; last = k; } return { line, col: p - last }; };
  // "{{" opens a variable unless a third "{" follows: "{{{key}}: 1}" is an object whose key is {{key}}.
  const atVariable = () => src[i] === '{' && src[i + 1] === '{' && src[i + 2] !== '{';
  const nonJsonSeen = () => st.keys + st.quotes + st.commas + st.undef + st.nan + st.nums + st.prefix > 0; // comments alone do not count

  function ws() {
    for (;;) {
      const c = src[i];
      if (c === undefined) return;
      if (/\s|﻿/.test(c)) { i++; continue; }
      if (c === '/' && src[i + 1] === '/') { st.comments++; while (i < n && src[i] !== '\n') i++; continue; }
      if (c === '/' && src[i + 1] === '*') { const e = src.indexOf('*/', i + 2); if (e < 0) fail('Unclosed /* comment'); st.comments++; i = e + 2; continue; }
      return;
    }
  }
  function ident() { const s = i; while (i < n && isId(src[i])) i++; return src.slice(s, i); }
  function variable() { // at "{{": kept exactly as written
    const s = i, e = src.indexOf('}}', i + 2);
    if (e < 0 || src.slice(i + 2, e).includes('\n')) fail('Unclosed {{variable}}', s);
    i = e + 2;
    return src.slice(s, i);
  }
  function str(): string {
    const q = src[i], s = i;
    i++;
    let out = '';
    for (;;) {
      if (i >= n) fail('Unterminated string', s);
      const c = src[i];
      if (c === q) { i++; break; }
      if (c === '\n' || c === '\r') fail('Unterminated string (line break inside quotes)', s);
      if (c === '\\') {
        const d = src[i + 1];
        i += 2;
        switch (d) {
          case 'n': out += '\n'; break;
          case 't': out += '\t'; break;
          case 'r': out += '\r'; break;
          case 'b': out += '\b'; break;
          case 'f': out += '\f'; break;
          case 'v': out += '\v'; break;
          case '0': if (/\d/.test(src[i] || '')) fail('Octal escapes are not supported', i - 2); out += '\0'; break;
          case 'x': {
            const h = src.substr(i, 2);
            if (!/^[0-9a-fA-F]{2}$/.test(h)) fail('Bad \\x escape', i - 2);
            out += String.fromCharCode(parseInt(h, 16)); i += 2; break;
          }
          case 'u': {
            if (src[i] === '{') {
              const e = src.indexOf('}', i), h = src.slice(i + 1, e);
              if (e < 0 || !/^[0-9a-fA-F]{1,6}$/.test(h) || parseInt(h, 16) > 0x10FFFF) fail('Bad \\u{…} escape', i - 2);
              out += String.fromCodePoint(parseInt(h, 16)); i = e + 1;
            } else {
              const h = src.substr(i, 4);
              if (!/^[0-9a-fA-F]{4}$/.test(h)) fail('Bad \\u escape', i - 2);
              out += String.fromCharCode(parseInt(h, 16)); i += 4;
            }
            break;
          }
          case '\r': if (src[i] === '\n') i++; break; // line continuation
          case '\n': case ' ': case ' ': break;
          case undefined: fail('Unterminated string', s); break;
          default:
            if (/[1-9]/.test(d)) fail('Octal escapes are not supported', i - 2);
            out += d;
        }
        continue;
      }
      out += c;
      i++;
    }
    if (q === "'") st.quotes++;
    else { try { JSON.parse(src.slice(s, i)); } catch { st.quotes++; } } // "…" with JS-only escapes or raw control characters
    return out;
  }
  /** Normalised JSON number text. Never goes through Number(), so big or precise values survive. */
  function num(): string {
    const s = i;
    let neg = false;
    if (src[i] === '-' || src[i] === '+') { neg = src[i] === '-'; if (src[i] === '+') st.nums++; i++; }
    if (src.startsWith('Infinity', i)) { i += 8; st.nan++; return 'null'; }
    if (src.startsWith('NaN', i)) { i += 3; st.nan++; return 'null'; }
    let out: string;
    RX_RADIX.lastIndex = i;
    let m = RX_RADIX.exec(src);
    if (m) { out = BigInt('0' + m[1].replace(/_/g, '')).toString(); i = RX_RADIX.lastIndex; st.nums++; }
    else {
      RX_DEC.lastIndex = i;
      m = RX_DEC.exec(src)!;
      const intP = m[1] || '', frac = m[2] || '', exp = m[3] || '';
      if (!intP && frac.length <= 1) fail(neg || src[s] === '+' ? 'A number is missing after the sign' : `Unexpected "${src[i]}"`, s);
      const int = intP.replace(/_/g, '') || '0';
      if (int.length > 1 && int[0] === '0') fail('Numbers cannot start with 0', s);
      out = int + (frac.length > 1 ? frac.replace(/_/g, '') : '') + exp.replace(/_/g, '');
      if (out !== m[0]) st.nums++;
      i = RX_DEC.lastIndex;
    }
    if (isId(src[i])) fail(`Unexpected "${src[i]}" after a number`);
    return (neg ? '-' : '') + out;
  }
  function value(depth: number): Node {
    ws();
    const c = src[i];
    if (c === undefined) fail('Unexpected end of body - a value is missing');
    if (atVariable()) return { t: 'lit', v: variable() };
    if (c === '{') return obj(depth);
    if (c === '[') return arr(depth);
    if (c === '"' || c === "'") return { t: 'lit', v: JSON.stringify(str()) };
    if (c === '`') fail('Template literals are not supported - use "double" or \'single\' quotes');
    if (c === '-' || c === '+' || c === '.' || /\d/.test(c)) return { t: 'lit', v: num() };
    if (isIdStart(c)) {
      const s = i, w = ident();
      if (w === 'true' || w === 'false' || w === 'null') return { t: 'lit', v: w };
      if (w === 'undefined') { st.undef++; return { t: 'undef' }; }
      if (w === 'NaN' || w === 'Infinity') { st.nan++; return { t: 'lit', v: 'null' }; }
      if (w === 'function' || w === 'async') fail('Functions are not supported', s);
      if (w === 'new') fail('"new" expressions are not supported - write the value itself', s);
      ws();
      if (src[i] === '=' && src[i + 1] === '>') fail('Arrow functions are not supported', s);
      if (src[i] === '(') fail(`Function call ${w}(…) is not supported`, s);
      if (src[i] === '.') fail(`"${w}.…" is an expression - write the value itself`, s);
      if (src[i] !== undefined && OPERATORS.includes(src[i])) fail('Expressions are not supported - write the final value', s);
      fail(`"${w}" is a JavaScript variable - write a value or {{${w}}}`, s);
    }
    if (c === '(') fail('Functions and expressions are not supported');
    if (c === '/') fail('Regular expressions are not supported');
    return fail(`Unexpected "${c}"`);
  }
  /** After a member: true = a comma was consumed, false = at the closer. */
  function after(closer: '}' | ']', open: number): boolean {
    ws();
    const c = src[i];
    if (c === ',') { i++; ws(); if (src[i] === closer) st.commas++; return true; }
    if (c === closer) return false;
    if (c === undefined) missing(closer, open);
    if (OPERATORS.includes(c)) fail('Expressions are not supported - write the final value');
    return fail(`Expected "," or "${closer}"`);
  }
  function missing(closer: string, open: number): never {
    const p = lineCol(open);
    return fail(`Missing "${closer}" for the ${closer === '}' ? 'object' : 'array'} opened at line ${p.line}, column ${p.col}`, open);
  }
  function obj(depth: number): Node {
    if (depth >= DEPTH_MAX) fail(`Nested more than ${DEPTH_MAX} levels deep`);
    const open = i;
    i++;
    const entries: Array<[string, Node]> = [];
    for (;;) {
      ws();
      const c = src[i], ks = i;
      let key: string;
      if (c === '}') { i++; break; }
      if (c === '"' || c === "'") key = str();
      else if (atVariable()) { key = variable(); st.keys++; }
      else if (c === '[') fail('Computed keys [ … ] are not supported');
      else if (src.startsWith('...', i)) fail('Spread (...) is not supported');
      else if (c !== undefined && /\d/.test(c)) { key = num(); st.keys++; }
      else if (isIdStart(c)) { key = ident(); st.keys++; }
      else if (c === undefined) missing('}', open);
      else fail(`Unexpected "${c}" - a key is expected`);
      ws();
      if (src[i] !== ':') {
        if (src[i] === ',' || src[i] === '}') fail(`Shorthand property "${key!}" is not supported - write ${key!}: value`, ks);
        if (src[i] === '(') fail('Methods are not supported', ks);
        fail('Expected ":" after the key');
      }
      i++;
      const v = value(depth + 1);
      if (v.t !== 'undef') entries.push([JSON.stringify(key!), v]);
      if (!after('}', open)) { i++; break; }
    }
    return { t: 'obj', entries };
  }
  function arr(depth: number): Node {
    if (depth >= DEPTH_MAX) fail(`Nested more than ${DEPTH_MAX} levels deep`);
    const open = i;
    i++;
    const items: Node[] = [];
    for (;;) {
      ws();
      if (src[i] === ']') { i++; break; }
      if (src[i] === undefined) missing(']', open);
      if (src[i] === ',') fail('Empty array slot - remove the extra comma');
      const v = value(depth + 1);
      items.push(v.t === 'undef' ? { t: 'lit', v: 'null' } : v);
      if (!after(']', open)) { i++; break; }
    }
    return { t: 'arr', items };
  }
  function print(v: Node, lvl: number): string {
    if (v.t === 'lit') return v.v;
    if (v.t === 'undef') return 'null';
    const pad = indent.repeat(lvl + 1), end = indent.repeat(lvl);
    if (v.t === 'arr') return v.items.length ? '[\n' + v.items.map((x) => pad + print(x, lvl + 1)).join(',\n') + '\n' + end + ']' : '[]';
    return v.entries.length ? '{\n' + v.entries.map(([k, x]) => pad + k + ': ' + print(x, lvl + 1)).join(',\n') + '\n' + end + '}' : '{}';
  }

  try {
    ws();
    RX_PREFIX.lastIndex = i;
    if (RX_PREFIX.exec(src)) { i = RX_PREFIX.lastIndex; st.prefix++; ws(); }
    if (!(src[i] === '{' || src[i] === '[') || atVariable()) fail('The body must start with { or [');
    const root = value(0);
    ws();
    if (src[i] === ';') { i++; st.prefix++; ws(); }
    if (i < n) fail('Unexpected text after the closing bracket');
    return { ok: true, text: print(root, 0), stats: st, nonJson: nonJsonSeen() };
  } catch (e) {
    if (!(e instanceof ConvErr)) throw e;
    // On a failure, nonJson = JS-only syntax was seen before the error: the body "looks like a JS object".
    const p = lineCol(e.pos);
    return { ok: false, nonJson: nonJsonSeen(), error: { msg: e.message, pos: e.pos, line: p.line, col: p.col } };
  }
}

/** Which state the body is in; the Convert button shows only for `object` and `objectErr`. */
export function detectState(text: string, parse: (s: string) => ObjectToJsonResult = objectToJson): DetectState {
  if (!text.trim()) return 'empty';
  if (text.length > DETECT_LIMIT) return 'unchecked';
  const r = parse(text);
  return r.ok ? (r.nonJson ? 'object' : 'json') : (r.nonJson ? 'objectErr' : 'invalid');
}

/** Indent for the converted text, from the body itself: its first indented line keeps tabs or 4 spaces, otherwise 2 (like Beautify). */
export function bodyIndent(text: string): string {
  const m = /^([ \t]+)\S/m.exec(text);
  if (!m) return '  ';
  if (m[1][0] === '\t') return '\t';
  return m[1].length >= 4 ? '    ' : '  ';
}

/** "5 keys quoted,2 strings re-quoted, …" (only non-zero parts). */
export function conversionSummary(s: ObjectToJsonStats): string {
  const part = (count: number, one: string, many: string, what: string) => (count ? `${count} ${count > 1 ? many : one} ${what}` : '');
  return [
    part(s.keys, 'key', 'keys', 'quoted'),
    part(s.quotes, 'string', 'strings', 're-quoted'),
    part(s.commas, 'trailing comma', 'trailing commas', 'removed'),
    part(s.comments, 'comment', 'comments', 'removed'),
    part(s.nums, 'number', 'numbers', 'normalised'),
  ].filter(Boolean).join(', ');
}
