import api from '../api/axios';
import { blankPrologDoctype, buildXsdDocument, checkSoap, parseLibxmlErrors, parseXmlParserError, unresolvedVarIssues, type OperationInfo, type ValidationIssue } from './soap';

export type { ValidationIssue } from './soap';

export interface ValidationSet {
  root: string;
  files: Record<string, string>;
  /** Keyed `service/port#operation`; sets stored before 1.10.20 use `port#operation`. */
  operations: Record<string, OperationInfo & { style: 'document' | 'rpc'; root?: string }>;
}

export interface ValidationResult {
  valid: boolean;
  engine: 'xsd';
  schemaName: string;
  operation: string;
  durationMs: number;
  issues: ValidationIssue[];
  /** False when only the envelope was checked (SOAP-encoded operation, or a fatal error before the schema step). */
  payloadChecked: boolean;
  /** The linked WSDL is gone (404) or no longer has this operation. */
  schemaMissing?: boolean;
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

export async function validateRequest(input: ValidateInput): Promise<ValidationResult> {
  const t0 = performance.now();
  const [svcPort, operation] = input.schema.operation.split('#');
  const schemaName = svcPort.slice(svcPort.indexOf('/') + 1);
  const done = (issues: ValidationIssue[], extra: Partial<ValidationResult> = {}): ValidationResult => ({
    valid: !issues.some((i) => i.severity === 'error'), engine: 'xsd', schemaName, operation,
    durationMs: Math.max(1, Math.round(performance.now() - t0)), issues, payloadChecked: false, ...extra,
  });

  const issues: ValidationIssue[] = [];
  // A DOCTYPE is never expanded: it is blanked before anything parses the text.
  let text = input.body;
  const blanked = blankPrologDoctype(text);
  if (blanked !== null) {
    text = blanked;
    issues.push({ severity: 'warning', code: 'envelope', message: 'The DOCTYPE declaration was ignored: entities are never expanded' });
  }
  issues.push(...unresolvedVarIssues(text, input.envName));

  const doc = new DOMParser().parseFromString(text, 'application/xml');
  const bad = doc.querySelector('parsererror');
  if (bad) {
    const p = parseXmlParserError(bad.textContent || '');
    return done([
      { severity: 'error', code: 'not-well-formed', message: `Body is not well-formed XML: ${p.message}`, line: p.line, column: p.column },
      { severity: 'info', code: 'not-well-formed', message: 'Envelope, operation and schema checks were skipped until the XML is well-formed' },
    ], { fatal: true });
  }

  const set = await getValidationSet(input.schema.id);
  const op = set?.operations[input.schema.operation] ?? set?.operations[`${schemaName}#${operation}`];
  if (!set || !op) {
    return done([{ severity: 'error', code: 'schema-missing', message: set ? `Operation ${operation} is not in the stored WSDL any more` : 'The WSDL this request was imported from is no longer stored with the collection' }], { schemaMissing: true, fatal: true });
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
  if (!run.valid) issues.push(...parseLibxmlErrors(run.errors, soap.els, text).filter((i) => !(mismatch && /No matching global declaration available for the validation root/.test(i.message))));
  return done(issues, { payloadChecked: true });
}
