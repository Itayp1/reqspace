// Pure helpers behind "Validate against WSDL": a position-aware element scan (the browser DOM has no line numbers),
// the SOAP envelope / operation checks, the slice handed to the XSD validator and the parsing of its messages.

export const SOAP11_NS = 'http://schemas.xmlsoap.org/soap/envelope/';
export const SOAP12_NS = 'http://www.w3.org/2003/05/soap-envelope';

export type Severity = 'error' | 'warning' | 'info';
export type IssueCode = 'not-well-formed' | 'envelope' | 'operation-mismatch' | 'xsd' | 'header' | 'unresolved-variable' | 'encoded-binding' | 'schema-missing' | 'schema-unusable' | 'not-validatable' | 'fault' | 'undeclared-fault' | 'not-xml' | 'one-way' | 'not-in-wsdl' | 'sample-cut';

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
  /** Set by the import when the payload cannot be validated (the reason). */
  unvalidatable?: string;
}

export interface PayloadSlice { index: number; start: number; startEnd: number; end: number; startLine: number; local: string; ns: string }

const qname = (ns: string, local: string) => (ns ? `{${ns}}${local}` : local);

/** Envelope shape, operation match and header warnings. `fatal` = the payload must not be validated. */
/** Envelope / Header / Body shape of a SOAP message (request or response). `body`: index of the Body element. */
export function checkEnvelope(xml: string, op: { soapVersion: '1.1' | '1.2' }): { issues: ValidationIssue[]; fatal: boolean; els: El[]; body: number } {
  const els = scanElements(xml);
  const issues: ValidationIssue[] = [];
  const at = (e: El) => ({ line: e.line, column: e.col, path: pathOf(els, els.indexOf(e)) });
  const fail = (message: string, e: El, extra: Partial<ValidationIssue> = {}) => {
    issues.push({ severity: 'error', code: 'envelope', message, ...at(e), ...extra });
    return { issues, fatal: true, els, body: -1 };
  };
  const want = op.soapVersion === '1.2' ? SOAP12_NS : SOAP11_NS;
  const root = els[0];
  if (!root) return { issues: [{ severity: 'error', code: 'envelope', message: 'The body has no XML element: a SOAP Envelope is required' }], fatal: true, els, body: -1 };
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
  return { issues, fatal: false, els, body };
}

export function checkSoap(xml: string, op: OperationInfo, headers: { key: string; value: string }[]): { issues: ValidationIssue[]; fatal: boolean; payload?: PayloadSlice; els: El[] } {
  const env = checkEnvelope(xml, op);
  const { els, issues, body } = env;
  if (env.fatal) return { issues, fatal: true, els };
  const at = (e: El) => ({ line: e.line, column: e.col, path: pathOf(els, els.indexOf(e)) });
  const fail = (message: string, e: El, extra: Partial<ValidationIssue> = {}) => {
    issues.push({ severity: 'error', code: 'envelope', message, ...at(e), ...extra });
    return { issues, fatal: true, els };
  };
  const kids = (idx: number) => els.map((e, k) => (e.parent === idx ? k : -1)).filter((k) => k >= 0);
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
    return notValidatable(`This operation's body part is given by a type (type=), not an element: by WSDL 1.1 §3.5 the type is then the content of the Body itself, a construct WS-I Basic Profile R2204 forbids, and no schema element describes it. This body is not in the <${exp.local}> form the schema check uses, so the payload was not validated.`);
  }
  if (op.unvalidatable && exp && exp.ns === p.ns && exp.local === p.local) return notValidatable(op.unvalidatable);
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

export interface QNameInfo { ns: string; local: string }

/** What the response check needs of an operation (validation set format 2). */
export interface ResponseOperationInfo {
  soapVersion: '1.1' | '1.2';
  name?: string;
  outputElement?: QNameInfo | null;
  outputBodyParts?: number | null;
  outputUse?: 'literal' | 'encoded';
  outputBare?: boolean;
  style?: 'document' | 'rpc';
  oneWay?: boolean;
  faults?: { name: string; element: QNameInfo | null }[];
}

export interface ResponseCheck {
  issues: ValidationIssue[];
  fatal: boolean;
  els: El[];
  payload?: PayloadSlice;
  /** A Fault whose detail holds more declared fault elements: each is validated too. */
  morePayloads?: PayloadSlice[];
  /** Set when the Body holds a soap:Fault: the declared fault its detail matched (null: none or no detail). */
  fault?: { name: string | null };
}

/**
 * A SOAP response against its operation: envelope version, Content-Type, one Body child, the output element, or a
 * Fault (1.1 faultcode/faultstring, 1.2 Code/Reason) whose detail is matched against the declared faults.
 */
export function checkSoapResponse(xml: string, op: ResponseOperationInfo, status: number, contentType: string): ResponseCheck {
  const issues: ValidationIssue[] = [];
  const opName = op.name ?? 'this operation';
  const ct = contentType.trim();
  if (ct && op.soapVersion === '1.1' && !/text\/xml/i.test(ct)) issues.push({ severity: 'warning', code: 'header', where: 'Headers', message: 'Content-Type should be text/xml for a SOAP 1.1 response', expected: 'text/xml', found: ct });
  if (ct && op.soapVersion === '1.2' && !/application\/soap\+xml/i.test(ct)) issues.push({ severity: 'warning', code: 'header', where: 'Headers', message: 'Content-Type should be application/soap+xml for a SOAP 1.2 response', expected: 'application/soap+xml', found: ct });
  const out = op.outputElement ? qname(op.outputElement.ns, op.outputElement.local) : '';
  if (!xml.trim()) {
    if (op.oneWay && status >= 400) issues.push({ severity: 'warning', code: 'one-way', message: `${opName} is one-way, but the service answered HTTP ${status} with an empty body: the request probably failed`, found: String(status) });
    else if (op.oneWay) issues.push({ severity: 'info', code: 'one-way', message: `${opName} is one-way: an empty response${status === 202 ? ' with 202 Accepted' : ` (HTTP ${status})`} is what the WSDL expects` });
    else if (op.outputElement) issues.push({ severity: 'error', code: 'envelope', message: `The response is empty, but the WSDL defines an output (${out})`, expected: out });
    else if (op.outputBodyParts !== 0) issues.push({ severity: 'warning', code: 'envelope', message: `The response is empty; the output of ${opName} is not known, so it could not be checked` });
    return { issues, fatal: true, els: [] };
  }
  const env = checkEnvelope(xml, op);
  const { els, body } = env;
  issues.push(...env.issues);
  // A VersionMismatch Fault: the service did not accept the envelope version of the request.
  const versionMismatch = () => {
    if (/[:>\s]VersionMismatch\s*</.test(xml)) issues.push({ severity: 'info', code: 'fault', message: `VersionMismatch: the service did not accept the SOAP ${op.soapVersion} envelope of the request. It may only speak SOAP ${op.soapVersion === '1.2' ? '1.1' : '1.2'}, or the Content-Type of the request did not match the envelope.` });
  };
  if (env.fatal) { versionMismatch(); return { issues, fatal: true, els }; }
  const envNs = op.soapVersion === '1.2' ? SOAP12_NS : SOAP11_NS;
  const at = (k: number) => ({ line: els[k].line, column: els[k].col, path: pathOf(els, k), token: els[k].name });
  const kids = (idx: number) => els.map((e, k) => (e.parent === idx ? k : -1)).filter((k) => k >= 0);
  const inBody = kids(body);
  const slice = (k: number): PayloadSlice => ({ index: k, start: els[k].start, startEnd: els[k].startEnd, end: els[k].end, startLine: els[k].line, local: els[k].local, ns: els[k].ns });

  if (inBody.length === 1 && els[inBody[0]].ns === envNs && els[inBody[0]].local === 'Fault') {
    const f = inBody[0];
    const fk = kids(f);
    const child = (ns: string, local: string) => fk.find((k) => els[k].ns === ns && els[k].local === local);
    const missing = (what: string) => issues.push({ severity: 'error', code: 'fault', message: `The SOAP ${op.soapVersion} Fault has no ${what}`, ...at(f), expected: what });
    const textOf = (k: number) => (els[k].selfClose ? '' : xml.slice(els[k].startEnd, xml.lastIndexOf('<', els[k].end - 1)).trim());
    const faultIssue = (severity: 'error' | 'warning', message: string, k: number) => issues.push({ severity, code: 'fault', message, ...at(k) });
    // Children in the order the spec gives, each at most once.
    const orderCheck = (ns: string, order: string[]) => {
      const seen = fk.filter((k) => els[k].ns === ns && order.includes(els[k].local)).map((k) => els[k].local);
      for (const n of order) if (seen.filter((x) => x === n).length > 1) faultIssue('error', `The Fault has more than one ${n}`, f);
      const pos = seen.map((n) => order.indexOf(n));
      if (pos.some((p, i) => i > 0 && p < pos[i - 1])) faultIssue('error', `The Fault children are out of order: ${order.join(', ')} is the order SOAP ${op.soapVersion} requires`, f);
    };
    let detail: number | undefined;
    let expectStatus = 500;
    if (op.soapVersion === '1.1') {
      const fc = child('', 'faultcode');
      if (fc === undefined) missing('faultcode');
      else if (!textOf(fc).includes(':')) faultIssue('warning', `faultcode '${textOf(fc)}' has no namespace prefix: WS-I BP R1004 wants a qualified name such as soap:Server`, fc);
      if (child('', 'faultstring') === undefined) missing('faultstring');
      orderCheck('', ['faultcode', 'faultstring', 'faultactor', 'detail']);
      detail = child('', 'detail');
    } else {
      const code = child(envNs, 'Code'), reason = child(envNs, 'Reason');
      const value = code === undefined ? undefined : kids(code).find((k) => els[k].ns === envNs && els[k].local === 'Value');
      if (value === undefined) missing('Code/Value');
      else {
        const v = textOf(value).replace(/^[^:]*:/, '');
        if (!['VersionMismatch', 'MustUnderstand', 'DataEncodingUnknown', 'Sender', 'Receiver'].includes(v)) faultIssue('error', `Code/Value '${textOf(value)}' is not a SOAP 1.2 fault code: it must be one of VersionMismatch, MustUnderstand, DataEncodingUnknown, Sender, Receiver (a Subcode can refine it)`, value);
        if (v === 'Sender') expectStatus = 400;
      }
      const texts = reason === undefined ? [] : kids(reason).filter((k) => els[k].ns === envNs && els[k].local === 'Text');
      if (!texts.length) missing('Reason/Text');
      for (const k of texts) if (!els[k].attrs.some((a) => a.name === 'xml:lang')) faultIssue('error', 'Reason/Text needs an xml:lang attribute', k);
      orderCheck(envNs, ['Code', 'Reason', 'Node', 'Role', 'Detail']);
      detail = child(envNs, 'Detail');
    }
    versionMismatch();
    if (status >= 200 && status < 300) issues.push({ severity: 'warning', code: 'fault', message: `A SOAP Fault came with HTTP ${status}: a server should answer a Fault with an error status (${expectStatus})`, ...at(f), expected: String(expectStatus), found: String(status) });
    else if (status !== expectStatus) issues.push({ severity: 'warning', code: 'fault', message: `A SOAP ${op.soapVersion} ${expectStatus === 400 ? 'Sender ' : ''}Fault should come with HTTP ${expectStatus}, not ${status}`, ...at(f), expected: String(expectStatus), found: String(status) });
    // Every child of detail: the declared fault elements are validated, the others are noted.
    const dk = detail === undefined ? [] : kids(detail);
    if (!dk.length) return { issues, fatal: true, els, fault: { name: null } };
    const declaredOf = (d: number) => (op.faults ?? []).find((x) => x.element && x.element.ns === els[d].ns && x.element.local === els[d].local);
    const hits = dk.filter((d) => declaredOf(d));
    const names = (op.faults ?? []).map((x) => x.name).join(', ');
    if (!hits.length) {
      const d = dk[0];
      issues.push({ severity: 'warning', code: 'undeclared-fault', message: `Detail element ${qname(els[d].ns, els[d].local)} is not a declared fault of ${opName}, so the detail was not validated`, ...at(d), ...(names ? { expected: names } : {}), found: els[d].local });
      return { issues, fatal: true, els, fault: { name: null } };
    }
    for (const d of dk) if (!hits.includes(d)) issues.push({ severity: 'info', code: 'undeclared-fault', message: `Detail element ${qname(els[d].ns, els[d].local)} is not a declared fault of ${opName}: not validated`, ...at(d), found: els[d].local });
    return { issues, fatal: false, els, payload: slice(hits[0]), ...(hits.length > 1 ? { morePayloads: hits.slice(1).map(slice) } : {}), fault: { name: declaredOf(hits[0])!.name } };
  }

  const faultAt = inBody.find((k) => els[k].ns === envNs && els[k].local === 'Fault');
  if (faultAt !== undefined) {
    issues.push({ severity: 'error', code: 'fault', message: 'A SOAP Fault must be the only element in the Body', ...at(faultAt) });
    return { issues, fatal: true, els };
  }
  if (status >= 500) issues.push({ severity: 'info', code: 'envelope', message: `HTTP ${status} without a SOAP Fault in the Body` });
  const notValidatable = (message: string) => { issues.push({ severity: 'info', code: 'not-validatable', message }); return { issues, fatal: true, els }; };
  if (op.oneWay) {
    if (inBody.length) issues.push({ severity: 'warning', code: 'one-way', message: `${opName} is one-way (the WSDL defines no output), but the response Body has ${els[inBody[0]].name}`, ...at(inBody[0]) });
    else issues.push({ severity: 'info', code: 'one-way', message: `${opName} is one-way: the WSDL defines no output to check` });
    return { issues, fatal: true, els };
  }
  if (op.outputBodyParts != null && op.outputBodyParts > 1) return notValidatable(`The output of ${opName} has ${op.outputBodyParts} body parts (not WS-I compliant): it cannot be validated against the schema. The envelope was checked.`);
  if (op.outputBodyParts === 0) {
    if (inBody.length) { issues.push({ severity: 'error', code: 'envelope', message: `The output of ${opName} has no body parts, so the Body must be empty; found ${els[inBody[0]].name}`, ...at(inBody[0]) }); }
    return { issues, fatal: true, els };
  }
  if (inBody.length !== 1) {
    issues.push({ severity: 'error', code: 'envelope', message: inBody.length === 0 ? `Body is empty: it must contain ${out || 'the output element'}` : `Body must contain exactly one element, found ${inBody.length}`, ...(inBody.length ? at(inBody[1]) : { line: els[body].line, column: els[body].col }), ...(out ? { expected: out } : {}) });
    return { issues, fatal: true, els };
  }
  const p = inBody[0];
  const exp = op.outputElement;
  if (op.outputBare && exp && (exp.ns !== els[p].ns || exp.local !== els[p].local)) return notValidatable(`The output part of ${opName} is given by a type, not an element; this Body is not in the <${exp.local}> form the schema check uses, so the payload was not validated.`);
  if (exp && op.style === 'rpc' && exp.ns === els[p].ns && exp.local !== els[p].local) {
    // rpc: the wrapper is named after the operation + "Response" (WS-I BP R2729 for literal; encoded only by convention).
    const literal = op.outputUse !== 'encoded';
    issues.push({ severity: literal ? 'warning' : 'info', code: 'operation-mismatch', ...at(p), expected: out, found: els[p].local,
      message: literal ? `The rpc response wrapper is ${els[p].local}; WS-I BP R2729 names it ${exp.local} (operation name + "Response")` : `The rpc response wrapper is ${els[p].local}, not ${exp.local}: SOAP encoding allows any name`, });
    return { issues, fatal: false, els, payload: slice(p) };
  }
  if (exp && (exp.ns !== els[p].ns || exp.local !== els[p].local)) {
    const found = els[p].ns ? qname(els[p].ns, els[p].local) : els[p].local;
    issues.push({ severity: 'error', code: 'operation-mismatch', ...at(p), message: `Expected ${out}, found ${els[p].ns ? found : `${els[p].local} with no namespace`}`, expected: out, found });
  }
  return { issues, fatal: false, els, payload: slice(p) };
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
  // UX P2-7: {ns}local as the document writes it (q:currency); the local name when no prefix is in scope.
  const prefixOf = new Map<string, string>();
  for (const x of els ?? []) for (const [p, uri] of Object.entries(x.scope ?? {})) if (p !== 'xml' && (!prefixOf.has(uri) || (!prefixOf.get(uri) && p))) prefixOf.set(uri, p);
  const qn = (t: string) => t.replace(/\{([^}]*)\}([^\s,()']+)/g, (_m, ns: string, local: string) => { const p = prefixOf.get(ns); return p ? `${p}:${local}` : local; });
  const unloaded = new Set<string>();
  for (const { rawMessage } of errors) {
    // R6-SOAP-RAW-ERRORS: a schema that could not be fetched is one plain line, however many libxml lines say so
    const gone = /failed to load external entity "([^"]*)"/.exec(rawMessage) ?? /Schemas parser warning.*?Failed to locate a schema at location '([^']*)'/s.exec(rawMessage);
    if (gone) {
      if (!unloaded.has(gone[1])) { unloaded.add(gone[1]); out.push({ severity: 'warning', code: 'xsd', message: `Could not load the schema ${gone[1]}, so elements from it are not checked.` }); }
      continue;
    }
    const m = /^[^:]*:(\d+): (?:element [^:]*: )?Schemas (?:validity|parser) error : (.*)$/s.exec(rawMessage.trim());
    if (!m) { if (rawMessage.trim()) out.push({ severity: 'error', code: 'xsd', message: rawMessage.trim() }); continue; }
    const issue: ValidationIssue = { severity: 'error', code: 'xsd', message: m[2].trim(), line: Number(m[1]) };
    const e = /^Element '([^']+)'(?:, attribute '([^']+)')?: (.*)$/s.exec(m[2]);
    let elemQ = '';
    let say: ((name: string) => string) | null = null;
    if (e) {
      elemQ = e[1];
      const rest = e[3];
      let r: RegExpExecArray | null;
      if ((r = /This element is not expected\.(?: Expected is( one of)? \( (.*?) \))?/.exec(rest))) {
        issue.found = qn(elemQ); if (r[2]) issue.expected = qn(r[2]);
        const many = !!r[1];
        say = (n) => `Element ${n} is not expected here${issue.expected ? ` (expected${many ? ' one of' : ''}: ${issue.expected})` : ''}`;
      }
      else if ((r = /Missing child element\(s\)\. Expected is( one of)? \( (.*?) \)/.exec(rest))) {
        issue.expected = qn(r[2]);
        const many = !!r[1];
        say = (n) => `${n} is missing a required child (expected${many ? ' one of' : ''}: ${issue.expected})`;
      }
      else if ((r = /The value '([^']*)' is not an element of the set \{(.*)\}/.exec(rest))) {
        issue.found = r[1]; issue.expected = r[2].replace(/'([^']*)'/g, '$1');
        say = (n) => `Value '${issue.found}' is not allowed for ${n} (allowed: ${issue.expected})`;
      }
      else if ((r = /'([^']*)' is not a valid value of the (?:atomic|list|union) type '([^']+)'/.exec(rest))) {
        issue.found = r[1]; issue.expected = qn(r[2]);
        say = (n) => `'${issue.found}' is not a valid ${issue.expected} for ${n}`;
        const re = DATE_LIKE[r[2].replace(/^[^:]*:/, '')];
        if (re && r[1] !== r[1].trim() && re.test(r[1].trim())) {
          issue.severity = 'warning';
          issue.message = `'${r[1].trim()}' is a valid ${r[2]} but has whitespace around it: the XML Schema rules allow that, the validator (libxml) does not, and some services may not either`;
        }
      }
      else if ((r = /The attribute '([^']+)' is not allowed/.exec(rest))) { issue.found = `@${qn(r[1])}`; const a = qn(r[1]); say = (n) => `Attribute ${a} is not allowed on ${n}`; }
      else if ((r = /The attribute '([^']+)' is required but missing/.exec(rest))) { issue.expected = `@${qn(r[1])}`; const a = qn(r[1]); say = (n) => `Attribute ${a} is required on ${n}`; }
      // an attribute's value is quoted ("The value 'abc' has a length of"), an element's is not
      else if ((r = new RegExp(`${FACET.source} The value (?:'([^']*)' )?has a length of '(\\d+)'; this [\\w ]+? the allowed (?:maximum |minimum )?length of '(\\d+)'`).exec(rest))) {
        issue.found = `length ${r[3]}${r[2] !== undefined ? ` (${r[2]})` : ''}`;
        issue.expected = `${r[1] === 'maxLength' ? 'at most' : r[1] === 'minLength' ? 'at least' : 'exactly'} ${r[4]} characters`;
        say = (n) => `The value of ${n} has ${r![3]} characters (allowed: ${issue.expected})`;
      } else if ((r = new RegExp(`${FACET.source} The value '([^']*)' (.*?)\\.?$`, 's').exec(rest))) {
        issue.found = r[2];
        const limit = /'([^']*)'\)?$/.exec(r[3])?.[1] ?? '';
        const words: Record<string, string> = {
          pattern: `a value matching the pattern ${limit}`, minInclusive: `≥ ${limit}`, maxInclusive: `≤ ${limit}`, minExclusive: `> ${limit}`, maxExclusive: `< ${limit}`,
          totalDigits: `at most ${limit} digits`, fractionDigits: `at most ${limit} fraction digit(s)`,
        };
        issue.expected = words[r[1]] && limit ? words[r[1]] : `${r[1]}: ${r[3]}`;
        if (words[r[1]] && limit) say = (n) => `Value '${issue.found}' is not allowed for ${n} (expected ${issue.expected})`;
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
        // EXPLORE-B5: "x is not expected (expected: y)" where no y is among x's siblings means y is missing, not x misplaced.
        if (say && /This element is not expected\./.test(m[2]) && issue.expected) {
          const wanted = issue.expected.split(', ').map((n) => n.replace(/^[^:]*:/, ''));
          const parent = els[idx].parent;
          if (!els.some((c) => c.parent === parent && wanted.includes(c.local))) {
            const list = issue.expected;
            const many = wanted.length > 1;
            say = (n) => (many ? `A required element is missing before ${n} (expected one of: ${list})` : `Required element ${list} is missing (found ${n} in its place)`);
          }
        }
        if (/Element content is not allowed, because the type definition is simple/.test(issue.message) && els.some((c) => c.parent === idx && c.local === 'Include' && c.ns === XOP_NS)) {
          issue.severity = 'info';
          issue.message = 'xop:Include (MTOM) stands for binary content sent as an attachment; that content was not checked';
        }
      }
    }
    // Plain words, named as the document writes it; the whitespace / MTOM notes above keep their own wording.
    const owned = e && issue.severity === 'error' && issue.message === m[2].trim();
    if (say && owned) issue.message = say(issue.token ?? qn(elemQ));
    else if (owned) issue.message = `${issue.token ?? qn(elemQ)}${e![2] ? ` (attribute ${qn(e![2])})` : ''}: ${qn(e![3]).trim()}`;
    out.push(issue);
  }
  return out;
}

/** A substituted span: raw[rawStart, rawEnd) became resolved[start, end). */
export interface Subst { rawStart: number; rawEnd: number; start: number; end: number }

/** `raw` resolved one {{variable}} (and one literal stretch) at a time, recording where every changed span came from. */
export function substituteWithMap(raw: string, resolve: (s: string) => string): { text: string; spans: Subst[] } {
  let text = '';
  const spans: Subst[] = [];
  const push = (from: number, to: number) => {
    const seg = raw.slice(from, to);
    const r = seg ? resolve(seg) : '';
    if (r !== seg) spans.push({ rawStart: from, rawEnd: to, start: text.length, end: text.length + r.length });
    text += r;
  };
  let last = 0;
  for (const m of raw.matchAll(/\{\{[^}]+\}\}/g)) { push(last, m.index!); push(m.index!, m.index! + m[0].length); last = m.index! + m[0].length; }
  push(last, raw.length);
  return { text, spans };
}

/**
 * Issues are found in the text after {{variable}} substitution; the editor shows the raw text. Positions map back by
 * offset through the substituted spans; an issue inside a substituted value points at its {{variable}}.
 */
export function remapToRaw(issues: ValidationIssue[], raw: string, resolved: string, spans: Subst[] = []): ValidationIssue[] {
  if (raw === resolved) return issues;
  const starts = (t: string) => { const s = [0]; for (let k = 0; k < t.length; k++) if (t.charCodeAt(k) === 10) s.push(k + 1); return s; };
  const vs = starts(resolved), rs = starts(raw);
  const pos = (o: number) => { let l = 0; while (l + 1 < rs.length && rs[l + 1] <= o) l++; return { line: l + 1, column: o - rs[l] + 1 }; };
  const toRaw = (o: number): { o: number; span?: Subst } => {
    let delta = 0;
    for (const s of spans) {
      if (o < s.start) break;
      if (o < s.end) return { o: s.rawStart, span: s };
      delta = s.rawEnd - s.end;
    }
    return { o: o + delta };
  };
  return issues.map((i) => {
    if (!i.line || vs[i.line - 1] === undefined) return i;
    const m = toRaw(vs[i.line - 1] + (i.column ?? 1) - 1);
    const p = pos(m.o);
    if (m.span) return { ...i, line: p.line, column: p.column, token: raw.slice(m.span.rawStart, m.span.rawEnd).split('\n')[0] };
    return i.column === undefined ? { ...i, line: p.line } : { ...i, ...p };
  });
}

/**
 * R5-SOAP-RECURSIVE-SAMPLE: a generated sample that was cut (a recursive or huge schema) carries a comment saying so;
 * what the schema finds missing after that comment is the cut, so the errors become one warning.
 */
export function cutSampleIssues(text: string, issues: ValidationIssue[]): ValidationIssue[] {
  const errors = issues.filter((i) => i.severity === 'error' && i.code === 'xsd');
  if (!errors.length || !/<!--[^>]*the sample (?:body )?stops here/.test(text)) return issues;
  const note: ValidationIssue = { severity: 'warning', code: 'sample-cut', message: `The generated sample was cut where the schema repeats itself or is very large (see the comment in the body), so ${errors.length === 1 ? '1 required element is' : `${errors.length} required elements are`} missing. Fill in the rest to validate it fully.` };
  return [...issues.filter((i) => !errors.includes(i)), note];
}

/** R5-SOAP-VALIDATE-LINES: an issue whose line is past the end of the body points into an internal document; drop its position. */
export function dropUnmappedLines(issues: ValidationIssue[], raw: string): ValidationIssue[] {
  const lines = raw.split('\n').length;
  return issues.map((i) => {
    if (i.line === undefined || i.line <= lines) return i;
    const { line: _l, column: _c, endLine: _e, endColumn: _ec, ...rest } = i as any;
    return rest as ValidationIssue;
  });
}

/** Line and column out of a browser XML parser error (Chrome: "error on line 6 at column 23: ...", Firefox: "Line Number 4, Column 9"). */
/**
 * Why a body that looks like XML is not well-formed (the parser's first line), or null when it is fine or is not XML
 * at all. Cheap: a DOMParser pass, for the warning on Send (R4-SOAP-SEND-XML).
 */
export function xmlWellFormedProblem(text: string): string | null {
  if (!text.trimStart().startsWith('<') || typeof DOMParser === 'undefined') return null;
  const err = new DOMParser().parseFromString(text, 'application/xml').querySelector('parsererror');
  if (!err) return null;
  const { message, line } = parseXmlParserError(err.textContent || '', text);
  return (message || 'not well-formed').split('\n')[0].trim() + (line ? ` (line ${line})` : '');
}

const SOAP11_ENV = 'http://schemas.xmlsoap.org/soap/envelope/';
const SOAP12_ENV = 'http://www.w3.org/2003/05/soap-envelope';
/**
 * SOAP-FAULT-SUMMARY: "SOAP Fault · <faultcode | Code/Value>: <faultstring | Reason/Text>" (and the first line of its
 * detail) when `text` is a SOAP 1.1 / 1.2 envelope whose Body holds a Fault; else null.
 */
export function soapFaultSummary(text: string): string | null {
  if (!text || !text.trimStart().startsWith('<') || typeof DOMParser === 'undefined' || !/Fault/.test(text)) return null;
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  const env = doc.documentElement;
  if (!env || doc.querySelector('parsererror') || env.localName !== 'Envelope' || ![SOAP11_ENV, SOAP12_ENV].includes(env.namespaceURI ?? '')) return null;
  const ns = env.namespaceURI!;
  const kids = (el: Element | null | undefined) => (el ? Array.from(el.children) : []);
  const kid = (el: Element | null | undefined, local: string, n: string | null = ns) => kids(el).find((c) => c.localName === local && (c.namespaceURI ?? null) === n);
  const fault = kid(kid(env, 'Body'), 'Fault');
  if (!fault) return null;
  const txt = (el: Element | null | undefined) => (el?.textContent ?? '').trim();
  const v11 = ns === SOAP11_ENV;
  // SOAP 1.1 children are unqualified (some services qualify them anyway).
  const f11 = (local: string) => kid(fault, local, null) ?? kid(fault, local);
  const code = v11 ? txt(f11('faultcode')) : txt(kid(kid(fault, 'Code'), 'Value'));
  const reason = v11 ? txt(f11('faultstring')) : txt(kid(kid(fault, 'Reason'), 'Text'));
  const detail = txt(v11 ? f11('detail') : kid(fault, 'Detail')).split('\n').map((l) => l.trim()).find(Boolean);
  return `SOAP Fault · ${[code, reason].filter(Boolean).join(': ') || 'no code or reason'}${detail ? ` · ${detail}` : ''}`;
}

export function parseXmlParserError(text: string, xml?: string): { message: string; line?: number; column?: number } {
  const p = parseXmlParserPosition(text);
  // The parser may write {namespace}ns1:id: the prefix already says it, as the document does.
  p.message = p.message.replace(/\{[^}\s]*\}(?=[A-Za-z_][\w.-]*:)/g, '');
  return xml && p.line ? unfinishedTagAt(xml, p) ?? p : p;
}

/**
 * EXPLORE-B5: a tag without its '>' is noticed only where the next one starts (often the next line). When the reported
 * position is inside a tag that was never closed, point at where that tag starts and say what is missing.
 */
function unfinishedTagAt(xml: string, p: { line?: number; column?: number }): { message: string; line: number; column: number } | null {
  const lines = xml.split('\n');
  if (!p.line || p.line > lines.length) return null;
  let offset = lines.slice(0, p.line - 1).reduce((n, l) => n + l.length + 1, 0) + Math.max(0, (p.column ?? 1) - 1);
  offset = Math.min(offset, xml.length);
  const lt = xml.lastIndexOf('<', offset - 1);
  if (lt < 0) return null;
  // Unfinished: another tag (or the end) comes before this one's '>'.
  const gt = xml.indexOf('>', lt + 1), nextLt = xml.indexOf('<', lt + 1);
  if (gt !== -1 && (nextLt === -1 || gt < nextLt)) return null;
  const tag = /^<(\/?[A-Za-z_][\w:.-]*)/.exec(xml.slice(lt));
  if (!tag) return null;
  const before = xml.slice(0, lt);
  const line = before.split('\n').length;
  const column = lt - before.lastIndexOf('\n');
  const what = tag[1].startsWith('/') ? 'closing tag' : 'tag';
  return { message: `The ${what} <${tag[1]} is missing its '>'`, line, column };
}

function parseXmlParserPosition(text: string): { message: string; line?: number; column?: number } {
  const t = (text || '').replace(/^This page contains the following errors:/, '').replace(/\s*Below is a rendering of the page up to the first error\.?/gi, '').trim();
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
    // comments and PIs in the internal subset may hold quotes, ] and >
    if (!q && (text.startsWith('<!--', j) || text.startsWith('<?', j))) { const e = text.indexOf(text[j + 1] === '?' ? '?>' : '-->', j + 2); j = e < 0 ? text.length : e + (text[j + 1] === '?' ? 1 : 2); continue; }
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

/** The Pretty view of an XML body (the response viewer shows this). */
export const formatXml = (xml: string) => {
  let formatted = '';
  let pad = 0;
  // An element with no content (or only blanks on one line) stays on one line: `<a></a>` is not `<a>\n</a>`.
  const s = xml.replace(/<([A-Za-z_][\w:.-]*)(\s[^<>]*)?>([ \t]*)<\/\1\s*>/g, (m) => m.replace(/</g, '\u0001')).replace(/(>)\s*(<)(\/*)/g, '$1\n$2$3');
  s.split('\n').forEach(hidden => {
    const node = hidden.replace(/\u0001/g, '<');
    let indent = 0;
    if (node.match(/^\s*<\//)) {
      pad -= 2;
    } else if (
      node.match(/^\s*<[^\/]/) &&
      !node.match(/\/>\s*$/) &&
      !node.match(/<\/[^>]+>\s*$/) &&
      !node.match(/^<\?/) &&
      !node.match(/^<!/)
    ) {
      indent = 2;
    }
    formatted += ' '.repeat(Math.max(0, pad)) + node.trim() + '\n';
    pad += indent;
  });
  return formatted.trim();
};

/** Elements, attributes and text of an XML document in order (blank text only in elements without child elements, where
 *  it is the value); null when it does not parse. */
export function xmlTextSignature(xml: string): string | null {
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  if (doc.querySelector('parsererror')) return null;
  const out: string[] = [];
  const walk = (n: Node) => {
    for (let c = n.firstChild; c; c = c.nextSibling) {
      if (c.nodeType === 1) {
        const e = c as Element;
        out.push('<' + e.nodeName);
        for (const a of Array.from(e.attributes)) out.push('@' + a.name + '=' + a.value);
        if (!e.firstElementChild) out.push('#' + (e.textContent ?? ''));
        else walk(c);
        out.push('>');
      } else if ((c.nodeType === 3 || c.nodeType === 4) && (c.nodeValue ?? '').trim()) out.push('#' + c.nodeValue);
    }
  };
  walk(doc);
  return out.join('\u0000');
}

/**
 * Whether issues found in the Pretty view can be shown there: only when formatting changed no text content (a value
 * spread over lines, or text with leading/trailing blanks next to a tag, would be validated differently).
 */
export function prettyKeepsText(raw: string, pretty: string): boolean {
  const a = xmlTextSignature(raw);
  return a !== null && a === xmlTextSignature(pretty);
}
