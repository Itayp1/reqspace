import api from '../api/axios';
import { cutSampleIssues, blankPrologDoctype, buildXsdDocument, checkSoap, checkSoapResponse, parseLibxmlErrors, parseXmlParserError, unresolvedVarIssues, type OperationInfo, type ResponseOperationInfo, type ValidationIssue } from './soap';

export type { ValidationIssue } from './soap';

export interface ValidationSet {
  root: string;
  files: Record<string, string>;
  /** Keyed `service/port#operation`; sets stored before 1.10.20 use `port#operation`. */
  operations: Record<string, OperationInfo & ResponseOperationInfo & { style: 'document' | 'rpc'; root?: string; outputRoot?: string; service?: string; port?: string; address?: string }>;
}

export interface ValidationResult {
  valid: boolean;
  engine: 'xsd';
  schemaName: string;
  operation: string;
  /** "Port · Operation" (operationLabel), for the panel. */
  label: string;
  durationMs: number;
  issues: ValidationIssue[];
  /** False when only the envelope was checked (SOAP-encoded operation, or a fatal error before the schema step). */
  payloadChecked: boolean;
  /** The linked WSDL is gone (404) or no longer has this operation. */
  schemaMissing?: boolean;
  /** Nothing was checked: the response is not XML, or the operation is not in the (refreshed) WSDL any more. */
  notChecked?: boolean;
  fatal?: boolean;
}

export interface ValidateInput {
  /** The body with `{{vars}}` already resolved the way Send resolves them. */
  body: string;
  headers: { key: string; value: string }[];
  schema: { id: string; operation: string };
  envName?: string;
}

// One download per schema id; the ETag (the stored sha256) keeps a changed WSDL from being served stale.
const cache = new Map<string, { etag: string; set: ValidationSet }>();

export async function getValidationSet(id: string): Promise<ValidationSet | null> {
  const hit = cache.get(id);
  const res = await api.get(`/schemas/${id}/validation`, {
    headers: hit ? { 'If-None-Match': hit.etag } : {},
    validateStatus: (s) => s === 200 || s === 304 || s === 404,
  });
  if (res.status === 404) { cache.delete(id); return null; }
  if (res.status === 304 && hit) return hit.set;
  const set = res.data as ValidationSet;
  cache.set(id, { etag: String(res.headers?.etag ?? ''), set });
  return set;
}

/** UX P2-9, the one name of an operation everywhere: `service/port#operation~2` as "Port · Operation (2)", with
 *  "Service · " first only when `withService` (the WSDL has several services: port names are unique per service). */
export function operationLabel(key: string, withService = false): string {
  const slash = key.indexOf('/');
  const [port, op = ''] = key.slice(slash + 1).split('#');
  return `${withService && slash > 0 ? `${key.slice(0, slash)} · ` : ''}${port} · ${op.replace(/~(\d+)$/, ' ($1)')}`;
}
/** Whether operation keys (`service/port#op`) span more than one service. */
export const severalServices = (keys: Iterable<string> | undefined | null) =>
  new Set([...(keys ?? [])].filter((k) => k.includes('/')).map((k) => k.split('/')[0])).size > 1;

/** An operation by its key; an old `port#operation` key (before 1.10.20) also finds `service/port#operation`. */
export function findOperation(set: ValidationSet, key: string): ValidationSet['operations'][string] | undefined {
  if (set.operations[key]) return set.operations[key];
  // an old port#operation key: only when exactly one service/port#operation ends in it (two services can share a port name)
  const hits = Object.entries(set.operations).filter(([k]) => k.endsWith(`/${key}`));
  return hits.length === 1 ? hits[0][1] : undefined;
}

export interface ResponseValidationResult extends ValidationResult {
  /** The Body was a soap:Fault: the declared fault its detail matched (null: none matched / no detail). */
  fault?: { name: string | null };
  /** The response is not XML (HTML error page, JSON, binary): nothing was checked. */
  notChecked?: boolean;
  /** The element the payload was checked against (output or fault detail), for the summary. */
  against?: string;
}

/** The response of a WSDL-linked request against the operation's output and faults. */
export async function validateResponse(input: { body: string; status: number; contentType: string; isBase64?: boolean; schema: { id: string; operation: string } }): Promise<ResponseValidationResult> {
  const t0 = performance.now();
  const [svcPort, operation] = input.schema.operation.split('#');
  const schemaName = svcPort.slice(svcPort.indexOf('/') + 1);
  let label = operationLabel(input.schema.operation);
  const done = (issues: ValidationIssue[], extra: Partial<ResponseValidationResult> = {}): ResponseValidationResult => ({
    valid: !issues.some((i) => i.severity === 'error'), engine: 'xsd', schemaName, operation, label,
    durationMs: Math.max(1, Math.round(performance.now() - t0)), issues, payloadChecked: false, ...extra,
  });
  const ct = input.contentType || '';
  const text0 = input.isBase64 ? '' : input.body ?? '';
  // A comment or a DOCTYPE before the root (no XML declaration) is still XML.
  const looksXml = /^\s*(<\?xml|<!--|<!DOCTYPE|<[A-Za-z_])/i.test(text0);
  if (/multipart\/related/i.test(ct)) {
    return done([{ severity: 'info', code: 'not-xml', message: 'The response is multipart/related (MTOM / SwA): its root part was not checked. Validation runs on plain XML responses only.' }], { notChecked: true });
  }
  if (input.isBase64 || /html/i.test(ct) || (text0.trim() && !looksXml)) {
    return done([{ severity: 'info', code: 'not-xml', message: `The response is ${ct.split(';')[0] || 'not XML'}, not a SOAP envelope. Validation runs on XML responses only.` }], { notChecked: true });
  }
  const set = await getValidationSet(input.schema.id);
  if (set) label = operationLabel(input.schema.operation, severalServices(Object.keys(set.operations)));
  const op = set && findOperation(set, input.schema.operation);
  if (set && !op) return done([{ severity: 'info', code: 'not-in-wsdl', message: `Operation ${operation} is not in the WSDL any more (removed when the WSDL was refreshed). You can still send it as it is, or delete it.` }], { notChecked: true });
  if (!set || !op) {
    return done([{ severity: 'error', code: 'schema-missing', message: 'The WSDL this request was imported from is no longer stored with the collection' }], { schemaMissing: true, fatal: true });
  }
  if (!('outputElement' in op) && !op.oneWay) {
    return done([{ severity: 'info', code: 'not-validatable', message: 'This WSDL was stored before responses could be checked; import it again to validate responses.' }], { notChecked: true });
  }
  const issues: ValidationIssue[] = [];
  let text = text0;
  const blanked = blankPrologDoctype(text);
  if (blanked !== null) {
    text = blanked;
    issues.push({ severity: 'warning', code: 'envelope', message: 'The DOCTYPE declaration was ignored: entities are never expanded' });
  }
  if (text.trim()) {
    const bad = new DOMParser().parseFromString(text, 'application/xml').querySelector('parsererror');
    if (bad) {
      const p = parseXmlParserError(bad.textContent || '', text);
      return done([{ severity: 'error', code: 'not-well-formed', message: `The response is not well-formed XML: ${p.message}`, line: p.line, column: p.column }], { fatal: true });
    }
  }
  const check = checkSoapResponse(text, { ...op, name: op.name ?? operation }, input.status, ct);
  issues.push(...check.issues);
  const extra: Partial<ResponseValidationResult> = check.fault ? { fault: check.fault } : {};
  if (check.fatal || !check.payload) return done(issues, { ...extra, fatal: check.fatal });
  const isFault = !!check.fault;
  const against = isFault ? check.payload.local : op.outputElement?.local;
  if (!isFault && op.outputUse === 'encoded') {
    issues.push({ severity: 'info', code: 'encoded-binding', message: `The output of ${operation} uses SOAP encoding (use="encoded"), which has no XML Schema for the payload. The envelope and Body were checked.` });
    return done(issues, { ...extra, against });
  }
  const { runXsd } = await import('./xsdWorker');
  const mismatch = issues.some((i) => i.code === 'operation-mismatch');
  // A Fault detail can hold more than one declared fault element: each is validated.
  for (const payload of [check.payload, ...(check.morePayloads ?? [])]) {
    const run = await runXsd({ root: (isFault ? undefined : op.outputRoot) ?? set.root, files: set.files }, 'payload.xml', buildXsdDocument(text, payload, check.els));
    if (run.parseError) {
      issues.push({ severity: 'error', code: 'not-well-formed', message: `The payload is not well-formed XML: ${run.parseError.message}`, line: run.parseError.line });
      return done(issues, { ...extra, against });
    }
    if (run.schemaError) {
      issues.push({ severity: 'warning', code: 'schema-unusable', message: `The schema could not be compiled, so the payload was not checked: ${run.schemaError.replace(/^[^:]*:\d+: (?:element \w+: )?Schemas parser error : /, '')}` });
      return done(issues, { ...extra, against });
    }
    if (!run.valid) issues.push(...parseLibxmlErrors(run.errors, check.els, text).filter((i) => !(mismatch && /No matching global declaration available for the validation root/.test(i.message))));
  }
  return done(issues, { ...extra, against, payloadChecked: true });
}

export async function validateRequest(input: ValidateInput): Promise<ValidationResult> {
  const t0 = performance.now();
  const [svcPort, operation] = input.schema.operation.split('#');
  const schemaName = svcPort.slice(svcPort.indexOf('/') + 1);
  let label = operationLabel(input.schema.operation);
  const done = (issues: ValidationIssue[], extra: Partial<ValidationResult> = {}): ValidationResult => ({
    valid: !issues.some((i) => i.severity === 'error'), engine: 'xsd', schemaName, operation, label,
    durationMs: Math.max(1, Math.round(performance.now() - t0)), issues, payloadChecked: false, ...extra,
  });

  const issues: ValidationIssue[] = [];
  // A DOCTYPE is never expanded: it is blanked before anything parses the text.
  let text = input.body;
  const blanked = blankPrologDoctype(text);
  if (blanked !== null) {
    text = blanked;
    issues.push({ severity: 'warning', code: 'envelope', message: 'A SOAP message must not contain a DOCTYPE (SOAP 1.1 §3, SOAP 1.2 §5): most services will reject this request. It was ignored here (entities are never expanded).' });
  }
  issues.push(...unresolvedVarIssues(text, input.envName));

  const doc = new DOMParser().parseFromString(text, 'application/xml');
  const bad = doc.querySelector('parsererror');
  if (bad) {
    const p = parseXmlParserError(bad.textContent || '', text);
    return done([
      { severity: 'error', code: 'not-well-formed', message: `Body is not well-formed XML: ${p.message}`, line: p.line, column: p.column },
      { severity: 'info', code: 'not-well-formed', message: 'Envelope, operation and schema checks were skipped until the XML is well-formed' },
    ], { fatal: true });
  }

  const set = await getValidationSet(input.schema.id);
  if (set) label = operationLabel(input.schema.operation, severalServices(Object.keys(set.operations)));
  const op = set ? findOperation(set, input.schema.operation) ?? set.operations[`${schemaName}#${operation}`] : undefined;
  if (set && !op) return done([{ severity: 'info', code: 'not-in-wsdl', message: `Operation ${operation} is not in the WSDL any more (removed when the WSDL was refreshed). You can still send it as it is, or delete it.` }], { notChecked: true });
  if (!set || !op) {
    return done([{ severity: 'error', code: 'schema-missing', message: 'The WSDL this request was imported from is no longer stored with the collection' }], { schemaMissing: true, fatal: true });
  }

  const soap = checkSoap(text, op, input.headers);
  issues.push(...soap.issues);
  if (soap.fatal || !soap.payload) return done(issues, { fatal: true });
  if (op.use === 'encoded') {
    issues.push({ severity: 'info', code: 'encoded-binding', message: `Operation ${operation} uses SOAP encoding (use="encoded"), which has no XML Schema for the payload. The envelope, Body and operation element were checked.` });
    return done(issues);
  }

  const { runXsd } = await import('./xsdWorker');
  const run = await runXsd({ root: op.root ?? set.root, files: set.files }, 'payload.xml', buildXsdDocument(text, soap.payload, soap.els));
  if (run.parseError) {
    issues.push({ severity: 'error', code: 'not-well-formed', message: `The payload is not well-formed XML: ${run.parseError.message}`, line: run.parseError.line });
    return done(issues);
  }
  if (run.schemaError) {
    // Not the request's fault: the stored schema set itself does not compile (XSD 1.1, a broken or missing import).
    issues.push({ severity: 'warning', code: 'schema-unusable', message: `The schema could not be compiled, so the payload was not checked: ${run.schemaError.replace(/^[^:]*:\d+: (?:element \w+: )?Schemas parser error : /, '')}` });
    return done(issues);
  }
  // After an operation mismatch, an element the schema does not declare at all is that same error again.
  const mismatch = issues.some((i) => i.code === 'operation-mismatch');
  const parsed = run.valid ? [] : parseLibxmlErrors(run.errors, soap.els, text);
  const undeclared = parsed.some((i) => /No matching global declaration available for the validation root/.test(i.message));
  if (undeclared && !mismatch) {
    // The operation's own body element: no schema of the WSDL declares it (the import warned about it).
    const p = soap.payload;
    issues.push({ severity: 'info', code: 'not-validatable', message: `No schema of this WSDL declares ${p.ns ? `{${p.ns}}${p.local}` : p.local}, so the payload cannot be validated against the schema. The envelope was checked.` });
    return done(issues);
  }
  issues.push(...cutSampleIssues(text, parsed.filter((i) => !(mismatch && /No matching global declaration available for the validation root/.test(i.message)))));
  return done(issues, { payloadChecked: true });
}
