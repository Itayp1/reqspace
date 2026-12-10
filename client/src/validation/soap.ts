// Pure helpers behind "Validate against WSDL": a position-aware element scan (the browser DOM has no line numbers),
// the SOAP envelope / operation checks, the slice handed to the XSD validator and the parsing of its messages.

export const SOAP11_NS = 'http://schemas.xmlsoap.org/soap/envelope/';
export const SOAP12_NS = 'http://www.w3.org/2003/05/soap-envelope';

export type Severity = 'error' | 'warning' | 'info';
export type IssueCode = 'not-well-formed' | 'envelope' | 'operation-mismatch' | 'xsd' | 'header' | 'unresolved-variable' | 'encoded-binding' | 'schema-missing' | 'schema-unusable' | 'not-validatable';

export interface ValidationIssue {
  severity: Severity;
  code: IssueCode;
  message: string;
  line?: number;
  column?: number;
  path?: string;
  expected?: string;
  found?: string;
  /** Not in the editor: the issue lives in this other place (e.g. 'Headers'). */
  where?: string;
  /** The text to underline on `line` (the editor marker covers it, else the whole line). */
  token?: string;
}

export interface El {
  name: string; prefix: string; local: string; ns: string;
  attrs: { name: string; value: string }[];
  start: number; startEnd: number; end: number;
  /** endLine: the line the start tag ends on (libxml reports that one). */
  line: number; col: number; endLine: number; depth: number; parent: number; selfClose: boolean;
  /** In-scope namespace declarations ('' = default namespace). */
  scope: Record<string, string>;
}

/** An attribute value as the parser sees it: the five predefined entities and character references decoded. */
const decodeAttr = (v: string) => (v.includes('&') ? v.replace(/&(?:#x([0-9a-f]+)|#(\d+)|(amp|lt|gt|quot|apos));/gi, (m, hex, dec, name) =>
  hex ? String.fromCodePoint(parseInt(hex, 16)) : dec ? String.fromCodePoint(Number(dec)) : ({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" } as Record<string, string>)[name.toLowerCase()] ?? m) : v);

/** Start/end positions of every element; assumes well-formed input (callers check that first). */
export function scanElements(xml: string): El[] {
  const els: El[] = [];
  const stack: number[] = [];
  const len = xml.length;
  const lineStarts = [0];
  for (let k = 0; k < len; k++) if (xml.charCodeAt(k) === 10) lineStarts.push(k + 1);
  const where = (o: number) => {
    let lo = 0, hi = lineStarts.length - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (lineStarts[mid] <= o) lo = mid; else hi = mid - 1; }
    return { line: lo + 1, col: o - lineStarts[lo] + 1 };
  };
  let i = 0;
  while ((i = xml.indexOf('<', i)) !== -1) {
    const skipTo = (end: string, add: number) => { const e = xml.indexOf(end, i + 2); i = e < 0 ? len : e + add; };
    if (xml.startsWith('<!--', i)) { skipTo('-->', 3); continue; }
    if (xml.startsWith('<![CDATA[', i)) { skipTo(']]>', 3); continue; }
    if (xml.startsWith('<?', i)) { skipTo('?>', 2); continue; }
    if (xml.startsWith('<!', i)) {
      let d = 0, j = i + 2;
      for (; j < len; j++) { const c = xml[j]; if (c === '[') d++; else if (c === ']') d--; else if (c === '>' && d <= 0) break; }
      i = j + 1; continue;
    }
    if (xml[i + 1] === '/') {
      const e = xml.indexOf('>', i);
      const idx = stack.pop();
      if (idx !== undefined) els[idx].end = e < 0 ? len : e + 1;
      i = e < 0 ? len : e + 1; continue;
    }
    let j = i + 1, q = '';
    for (; j < len; j++) { const c = xml[j]; if (q) { if (c === q) q = ''; } else if (c === '"' || c === "'") q = c; else if (c === '>') break; }
    const inner = xml.slice(i + 1, j);
    const selfClose = inner.endsWith('/');
    const name = /^[^\s/>]+/.exec(inner)?.[0] ?? '';
    const attrs: { name: string; value: string }[] = [];
    for (const m of inner.slice(name.length).matchAll(/([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) attrs.push({ name: m[1], value: decodeAttr(m[2] ?? m[3] ?? '') });
    const parent = stack.length ? stack[stack.length - 1] : -1;
    const scope: Record<string, string> = parent >= 0 ? { ...els[parent].scope } : {};
    for (const a of attrs) {
      if (a.name === 'xmlns') scope[''] = a.value;
      else if (a.name.startsWith('xmlns:')) scope[a.name.slice(6)] = a.value;
    }
    const colon = name.indexOf(':');
    const prefix = colon > 0 ? name.slice(0, colon) : '';
    const { line, col } = where(i);
    els.push({
      name, prefix, local: colon > 0 ? name.slice(colon + 1) : name, ns: scope[prefix] ?? '', attrs,
      start: i, startEnd: j + 1, end: j + 1, line, col, endLine: where(Math.min(j, len - 1)).line, depth: stack.length, parent, selfClose, scope,
    });
    if (!selfClose) stack.push(els.length - 1);
    i = j + 1;
  }
  return els;
}

export function pathOf(els: El[], idx: number): string {
  const parts: string[] = [];
  for (let k = idx; k >= 0; k = els[k].parent) parts.unshift(els[k].local);
  return '/' + parts.join('/');
}

export interface OperationInfo {
  soapVersion: '1.1' | '1.2';
  use: 'literal' | 'encoded';
  soapAction: string;
  inputElement: { ns: string; local: string } | null;
  /** Elements the Body carries: 0 = an empty Body (input message without parts), null/absent = not known. */
  bodyParts?: number | null;
  /** document/literal part given by type=: the Body content is that type (no element declares it). */
  bare?: boolean;
}

export interface PayloadSlice { index: number; start: number; startEnd: number; end: number; startLine: number; local: string; ns: string }

const qname = (ns: string, local: string) => (ns ? `{${ns}}${local}` : local);

/** Envelope shape, operation match and header warnings. `fatal` = the payload must not be validated. */
export function checkSoap(xml: string, op: OperationInfo, headers: { key: string; value: string }[]): { issues: ValidationIssue[]; fatal: boolean; payload?: PayloadSlice; els: El[] } {
  const els = scanElements(xml);
  const issues: ValidationIssue[] = [];
  const at = (e: El) => ({ line: e.line, column: e.col, path: pathOf(els, els.indexOf(e)) });
  const fail = (message: string, e: El, extra: Partial<ValidationIssue> = {}) => {
    issues.push({ severity: 'error', code: 'envelope', message, ...at(e), ...extra });
    return { issues, fatal: true, els };
  };
  const want = op.soapVersion === '1.2' ? SOAP12_NS : SOAP11_NS;
  const root = els[0];
  if (!root) return { issues: [{ severity: 'error', code: 'envelope', message: 'The body has no XML element: a SOAP Envelope is required' }], fatal: true, els };
  if (root.local !== 'Envelope') return fail(`The root element must be Envelope, found ${root.name}`, root, { token: root.name });
  if (root.ns !== want) {
    return fail(`Envelope is in ${root.ns ? `namespace ${root.ns}` : 'no namespace'}; a SOAP ${op.soapVersion} port needs ${want}`, root, { expected: want, found: root.ns || 'no namespace' });
  }
  const kids = (idx: number) => els.map((e, k) => (e.parent === idx ? k : -1)).filter((k) => k >= 0);
  // Character data directly inside Envelope or Body (not in a child element, comment or PI) is not allowed.
  const strayText = (idx: number) => {
    const e = els[idx];
    if (e.selfClose) return false;
    let t = xml.slice(e.startEnd, xml.lastIndexOf('<', e.end - 1));
    for (const k of kids(idx).reverse()) t = t.slice(0, els[k].start - e.startEnd) + t.slice(els[k].end - e.startEnd);
    return /\S/.test(t.replace(/<!--[\s\S]*?-->|<\?[\s\S]*?\?>/g, ''));
  };
  if (strayText(0)) return fail('Envelope contains text; only the Header and Body elements may appear in it', root);
  const top = kids(0);
  let header = -1, body = -1;
  for (const k of top) {
    const e = els[k];
    if (body >= 0 && !(e.ns === want && (e.local === 'Header' || e.local === 'Body'))) {
      // SOAP 1.1 allows elements after Body (rarely understood); SOAP 1.2 does not.
      if (op.soapVersion === '1.2') return fail(`Unexpected element ${e.name} after Body: SOAP 1.2 allows nothing after Body`, e, { token: e.name });
      issues.push({ severity: 'warning', code: 'envelope', message: `Element ${e.name} after Body: SOAP 1.1 allows it, but most services ignore or reject it`, ...at(e), token: e.name });
      continue;
    }
    if (e.ns !== want || (e.local !== 'Header' && e.local !== 'Body')) return fail(`Unexpected element ${e.name} in Envelope: only Header and Body are allowed`, e, { token: e.name });
    if (e.local === 'Header') {
      if (header >= 0) return fail('Envelope has more than one Header', e);
      if (body >= 0) return fail('Header must come before Body', e);
      header = k;
    } else {
      if (body >= 0) return fail('Envelope has more than one Body', e);
      body = k;
    }
  }
  if (body < 0) return fail('Envelope has no Body', root);
  if (strayText(body)) return fail('Body contains text outside its element', els[body]);
  const inBody = kids(body);
  const notValidatable = (message: string) => { issues.push({ severity: 'info', code: 'not-validatable', message }); return { issues, fatal: true, els }; };
  if (op.bodyParts != null && op.bodyParts > 1) {
    return notValidatable(`This operation sends ${op.bodyParts} body parts (not WS-I compliant): the payload cannot be validated against the schema. The envelope was checked.`);
  }
  if (op.bodyParts === 0) {
    if (inBody.length) return fail(`This operation takes an empty Body (its input message has no body parts), found ${els[inBody[0]].name}`, els[inBody[0]], { token: els[inBody[0]].name });
    return { issues, fatal: true, els };
  }
  if (inBody.length === 0 && op.bodyParts == null && !op.inputElement) {
    issues.push({ severity: 'warning', code: 'envelope', message: 'Body is empty; the WSDL does not say what this operation expects in it', ...at(els[body]) });
    return { issues, fatal: true, els };
  }
  if (inBody.length !== 1) {
    return fail(inBody.length === 0 ? `Body is empty: it must contain ${op.inputElement ? qname(op.inputElement.ns, op.inputElement.local) : 'the operation element'}` : `Body must contain exactly one element, found ${inBody.length}`, els[inBody.length ? inBody[1] : body]);
  }
  const p = els[inBody[0]];
  const payload: PayloadSlice = { index: inBody[0], start: p.start, startEnd: p.startEnd, end: p.end, startLine: p.line, local: p.local, ns: p.ns };
  const exp = op.inputElement;
  if (op.bare && exp && (exp.ns !== p.ns || exp.local !== p.local)) {
    return notValidatable(`This operation's body part is given by a type, not an element; this body is not in the <${exp.local}> form the schema check uses, so the payload was not validated.`);
  }
  if (exp && (exp.ns !== p.ns || exp.local !== p.local)) {
    const found = p.ns ? qname(p.ns, p.local) : p.local;
    issues.push({
      severity: 'error', code: 'operation-mismatch', ...at(p), token: p.name,
      message: `Expected ${qname(exp.ns, exp.local)}, found ${p.ns ? found : `${p.local} with no namespace`}`,
      expected: qname(exp.ns, exp.local), found,
    });
    // Not fatal: the schema step still checks the element against its own declaration, if it has one.
  }
  // Header warnings: only a header that is present and wrong; a missing one is the sender's business.
  const h = (name: string) => headers.find((x) => x.key.trim().toLowerCase() === name)?.value;
  const ct = h('content-type');
  const warn = (message: string, expected: string, found: string) => issues.push({ severity: 'warning', code: 'header', message, where: 'Headers', expected, found });
  if (op.soapVersion === '1.1') {
    const sa = h('soapaction');
    if (sa !== undefined && sa.trim().replace(/^"|"$/g, '') !== op.soapAction) warn('SOAPAction header does not match the operation', `"${op.soapAction}"`, sa.trim());
    if (ct !== undefined && !/text\/xml/i.test(ct)) warn('Content-Type should be text/xml for a SOAP 1.1 port', 'text/xml', ct.trim());
  } else if (ct !== undefined) {
    if (!/application\/soap\+xml/i.test(ct)) warn('Content-Type should be application/soap+xml for a SOAP 1.2 port', 'application/soap+xml', ct.trim());
    else {
      const a = /;\s*action\s*=\s*("([^"]*)"|[^;\s]+)/i.exec(ct);
      const got = a ? (a[2] ?? a[1]) : undefined;
      if (got !== undefined && got !== op.soapAction) warn('The action parameter of Content-Type does not match the operation', `"${op.soapAction}"`, `"${got}"`);
    }
  }
  return { issues, fatal: false, payload, els };
}

/** The document for the XSD validator: the payload element alone, on its original line, with every in-scope prefix declared. */
export function buildXsdDocument(xml: string, payload: PayloadSlice, els: El[] = scanElements(xml)): string {
  const el = els[payload.index];
  const declared = new Set(el.attrs.map((a) => a.name));
  let inject = '';
  for (const [prefix, uri] of Object.entries(el.scope)) {
    const attr = prefix ? `xmlns:${prefix}` : 'xmlns';
    if (!declared.has(attr) && prefix !== 'xml') inject += ` ${attr}="${uri.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;')}"`;
  }
  const cut = el.start + 1 + el.name.length;
  const text = xml.slice(payload.start, cut) + inject + xml.slice(cut, payload.end);
  return '\n'.repeat(payload.startLine - 1) + text;
}

const FACET = /\[facet '([^']+)'\]/;

// libxml does not collapse whitespace around these values (whiteSpace="collapse" says it must): ' 2026-12-10 ' fails.
const TZ = '(Z|[+-]\\d\\d:\\d\\d)?';
const DATE_LIKE: Record<string, RegExp> = {
  date: new RegExp(`^-?\\d{4,}-\\d\\d-\\d\\d${TZ}$`),
  dateTime: new RegExp(`^-?\\d{4,}-\\d\\d-\\d\\dT\\d\\d:\\d\\d:\\d\\d(\\.\\d+)?${TZ}$`),
  time: new RegExp(`^\\d\\d:\\d\\d:\\d\\d(\\.\\d+)?${TZ}$`),
  gYear: new RegExp(`^-?\\d{4,}${TZ}$`),
  gYearMonth: new RegExp(`^-?\\d{4,}-\\d\\d${TZ}$`),
  duration: /^-?P(?=\d|T)(\d+Y)?(\d+M)?(\d+D)?(T(?=\d)(\d+H)?(\d+M)?(\d+(\.\d+)?S)?)?$/,
};
const XOP_NS = 'http://www.w3.org/2004/08/xop/include';

/** libxml schema messages ("file_0.xml:5: element x: Schemas validity error : Element '{ns}x': ...") into issues. */
export function parseLibxmlErrors(errors: { rawMessage: string }[], els?: El[], xml?: string): ValidationIssue[] {
  const out: ValidationIssue[] = [];
  const used = new Set<number>();
  for (const { rawMessage } of errors) {
    const m = /^[^:]*:(\d+): (?:element [^:]*: )?Schemas (?:validity|parser) error : (.*)$/s.exec(rawMessage.trim());
    if (!m) { if (rawMessage.trim()) out.push({ severity: 'error', code: 'xsd', message: rawMessage.trim() }); continue; }
    const issue: ValidationIssue = { severity: 'error', code: 'xsd', message: m[2].trim(), line: Number(m[1]) };
    const e = /^Element '([^']+)'(?:, attribute '([^']+)')?: (.*)$/s.exec(m[2]);
    let elemQ = '';
    if (e) {
      elemQ = e[1];
      const rest = e[3];
      let r: RegExpExecArray | null;
      if ((r = /This element is not expected\.(?: Expected is(?: one of)? \( (.*?) \))?/.exec(rest))) { issue.found = elemQ; if (r[1]) issue.expected = r[1]; }
      else if ((r = /Missing child element\(s\)\. Expected is(?: one of)? \( (.*?) \)/.exec(rest))) { issue.expected = r[1]; }
      else if ((r = /The value '([^']*)' is not an element of the set (\{.*\})/.exec(rest))) { issue.found = r[1]; issue.expected = r[2]; }
      else if ((r = /'([^']*)' is not a valid value of the (?:atomic|list|union) type '([^']+)'/.exec(rest))) {
        issue.found = r[1]; issue.expected = r[2];
        const re = DATE_LIKE[r[2].replace(/^[^:]*:/, '')];
        if (re && r[1] !== r[1].trim() && re.test(r[1].trim())) {
          issue.severity = 'warning';
          issue.message = `'${r[1].trim()}' is a valid ${r[2]} but has whitespace around it: the XML Schema rules allow that, the validator (libxml) does not, and some services may not either`;
        }
      }
      else if ((r = /The attribute '([^']+)' is not allowed/.exec(rest))) { issue.found = `@${r[1]}`; }
      else if ((r = /The attribute '([^']+)' is required but missing/.exec(rest))) { issue.expected = `@${r[1]}`; }
      else if ((r = new RegExp(`${FACET.source} The value has a length of '(\\d+)'; this [\\w ]+? the allowed (?:maximum |minimum )?length of '(\\d+)'`).exec(rest))) {
        issue.found = `length ${r[2]}`;
        issue.expected = `${r[1] === 'maxLength' ? 'at most' : r[1] === 'minLength' ? 'at least' : 'exactly'} ${r[3]} characters`;
      } else if ((r = new RegExp(`${FACET.source} The value '([^']*)' (.*?)\\.?$`, 's').exec(rest))) {
        issue.found = r[2];
        const limit = /'([^']*)'\)?$/.exec(r[3])?.[1] ?? '';
        const words: Record<string, string> = {
          pattern: `a value matching the pattern ${limit}`, minInclusive: `≥ ${limit}`, maxInclusive: `≤ ${limit}`, minExclusive: `> ${limit}`, maxExclusive: `< ${limit}`,
          totalDigits: `at most ${limit} digits`, fractionDigits: `at most ${limit} fraction digit(s)`,
        };
        issue.expected = words[r[1]] && limit ? words[r[1]] : `${r[1]}: ${r[3]}`;
      }
    }
    if (els && elemQ) {
      const local = elemQ.replace(/^\{[^}]*\}/, '');
      // libxml gives the line the start tag ends on; several same-named elements can share it: prefer the one with the
      // attribute or the text the message quotes, then the first one no earlier message took.
      let cands = els.map((x, k) => (x.local === local && x.line <= issue.line! && issue.line! <= x.endLine ? k : -1)).filter((k) => k >= 0);
      const narrow = (f: (k: number) => boolean) => { const n = cands.filter(f); if (n.length) cands = n; };
      if (e?.[2]) narrow((k) => els[k].attrs.some((a) => a.name === e[2] || a.name.endsWith(`:${e[2]}`)));
      else if (xml && issue.found !== undefined && cands.length > 1) narrow((k) => { const x = els[k]; return !x.selfClose && xml.slice(x.startEnd, xml.lastIndexOf('<', x.end - 1)) === issue.found; });
      const idx = cands.find((k) => !used.has(k)) ?? cands[0] ?? -1;
      if (idx >= 0 && !e?.[2]) used.add(idx);
      if (idx >= 0) {
        issue.line = els[idx].line; issue.column = els[idx].col; issue.path = pathOf(els, idx); issue.token = els[idx].name;
        // MTOM/XOP: <xop:Include href="cid:..."/> stands for base64 content sent as an attachment.
        if (/Element content is not allowed, because the type definition is simple/.test(issue.message) && els.some((c) => c.parent === idx && c.local === 'Include' && c.ns === XOP_NS)) {
          issue.severity = 'info';
          issue.message = 'xop:Include (MTOM) stands for binary content sent as an attachment; that content was not checked';
        }
      }
    }
    out.push(issue);
  }
  return out;
}

/**
 * Issues are found in the text after {{variable}} substitution; the editor shows the raw text. On a line the
 * substitution changed, the column is looked up again by its token in the raw line, or dropped (whole-line marker).
 */
export function remapToRaw(issues: ValidationIssue[], raw: string, resolved: string): ValidationIssue[] {
  if (raw === resolved) return issues;
  const r = raw.split('\n'), v = resolved.split('\n');
  return issues.map((i) => {
    if (!i.line || i.column === undefined || r[i.line - 1] === v[i.line - 1]) return i;
    const line = r[i.line - 1] ?? '';
    if (i.token) {
      const at = i.code === 'unresolved-variable' ? line.indexOf(i.token) : line.search(new RegExp(`<${i.token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[\\s/>]`));
      if (at >= 0) return { ...i, column: at + 1 };
    }
    return { ...i, column: undefined, token: undefined };
  });
}

/** Line and column out of a browser XML parser error (Chrome: "error on line 6 at column 23: ...", Firefox: "Line Number 4, Column 9"). */
export function parseXmlParserError(text: string): { message: string; line?: number; column?: number } {
  const t = (text || '').replace(/^This page contains the following errors:/, '').trim();
  let m = /error on line (\d+) at column (\d+):\s*([^\n]*)/i.exec(t);
  if (m) return { message: m[3].trim(), line: Number(m[1]), column: Number(m[2]) };
  m = /Line Number (\d+), Column (\d+):?\s*([^\n]*)/i.exec(t);
  if (m) {
    const head = t.split(/\n|Location:/)[0].replace(/^XML Parsing Error:\s*/i, '').trim();
    return { message: head && !/^Line Number/i.test(head) ? head : m[3].trim() || 'not well-formed', line: Number(m[1]), column: Number(m[2]) };
  }
  return { message: t.split('\n')[0] || 'not well-formed' };
}

/**
 * The text with its DOCTYPE blanked (newlines kept, so lines do not move), or null when it has none. Only the prolog
 * counts (after the XML declaration, comments and PIs): "<!DOCTYPE" in a comment or CDATA section is just text.
 */
export function blankPrologDoctype(text: string): string | null {
  let i = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  for (;;) {
    while (i < text.length && /\s/.test(text[i])) i++;
    const end = text.startsWith('<?', i) ? text.indexOf('?>', i) + 2 : text.startsWith('<!--', i) ? text.indexOf('-->', i) + 3 : -1;
    if (end <= 1) break;
    i = end;
  }
  if (!text.startsWith('<!DOCTYPE', i)) return null;
  let j = i + 9, depth = 0, q = '';
  for (; j < text.length; j++) {
    const c = text[j];
    if (q) { if (c === q) q = ''; } else if (c === '"' || c === "'") q = c; else if (c === '[') depth++; else if (c === ']') depth--; else if (c === '>' && depth <= 0) break;
  }
  return text.slice(0, i) + text.slice(i, j + 1).replace(/[^\n]/g, ' ') + text.slice(j + 1);
}

/** `{{name}}` left in the resolved text: validated as written, flagged so the user knows. */
export function unresolvedVarIssues(text: string, envName?: string): ValidationIssue[] {
  const out: ValidationIssue[] = [];
  for (const m of text.matchAll(/\{\{([^{}]+)\}\}/g)) {
    const before = text.slice(0, m.index);
    const line = before.split('\n').length;
    out.push({
      severity: 'warning', code: 'unresolved-variable', line, column: (m.index ?? 0) - before.lastIndexOf('\n'), token: m[0],
      message: `${m[0]} is not defined${envName ? ` in the active environment (${envName})` : ''}; it was validated as literal text`,
    });
  }
  return out;
}
