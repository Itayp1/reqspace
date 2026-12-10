import { useRequestStore } from '../store/requestStore';
import { useEnvironmentStore } from '../store/environmentStore';
import { useToastStore } from '../store/toastStore';
import { useSettingsStore } from '../store/settingsStore';
import { resolveAllVariables } from '../utils/variables';
import { validateRequest, validateResponse, type ValidationResult, type ResponseValidationResult } from './index';
import { applyMarkers, clearMarkers, editorTab, responseEditor } from './editorBridge';
import { useValidationStore } from './store';
import { ValidatorUnavailable } from './xsdWorker';
import { remapToRaw, substituteWithMap, formatXml, prettyKeepsText } from './soap';

const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;

export const isLinked = (req: { settings?: { schema?: unknown } } | null | undefined) => !!req?.settings?.schema;

/** Validates the active request's body against its linked WSDL; shows the panel, markers, chip and toast. */
export async function runValidation(source: 'button' | 'menu' | 'shortcut' = 'button') {
  const req = useRequestStore.getState().activeRequest as any;
  const link = req?.settings?.schema as { id: string; operation: string } | undefined;
  const tabId: string | undefined = req?.tabId;
  if (!req || !link || !tabId) return;
  const store = useValidationStore.getState();
  if (store.byTab[tabId]?.running) return;
  const toast = useToastStore.getState().addToast;
  const target = link.operation.replace(/^[^#/]*\//, ''); // port#operation (the key also names the service)
  const raw: string = req.body?.mode === 'raw' ? (req.body.raw ?? '') : '';
  const envState = useEnvironmentStore.getState();
  const envName = envState.environments.find((e) => e._id === envState.activeEnvironmentId)?.name;
  const col = req.collectionId as string | undefined;
  // resolved one {{variable}} at a time, so every issue maps back to the raw text the editor shows
  const { text: body, spans } = substituteWithMap(raw, (s) => resolveAllVariables(s, col));
  const headers = (req.headers || []).filter((h: any) => h.enabled && h.key).map((h: any) => ({ key: h.key, value: resolveAllVariables(h.value ?? '', col) }));

  store.set(tabId, { running: true, open: true, bodyAtRun: raw, ...(store.validatorReady ? {} : { status: 'loading' as const, result: undefined }) });
  let result: ValidationResult;
  try {
    result = await validateRequest({ body, headers, schema: link, envName });
    result = { ...result, issues: remapToRaw(result.issues, raw, body, spans) };
  } catch (e) {
    const kind = e instanceof ValidatorUnavailable ? e.kind : 'load';
    const message = e instanceof Error ? e.message : String(e);
    clearMarkers();
    useValidationStore.getState().set(tabId, { running: false, status: 'loadfail', result: undefined, error: message, open: true });
    toast('error', kind === 'timeout' ? 'Validation timed out' : 'Validator failed to load', { label: 'Retry', run: () => { void runValidation('button'); } });
    focusSummary(source);
    return;
  }
  useValidationStore.getState().setReady();
  const set = useValidationStore.getState().set;
  const errors = result.issues.filter((i) => i.severity === 'error').length;
  const warnings = result.issues.filter((i) => i.severity === 'warning').length;
  if (result.schemaMissing) {
    clearMarkers();
    set(tabId, { running: false, status: 'nolink', result, open: true });
    toast('error', 'The linked WSDL is no longer in this collection');
  } else if (result.notChecked) {
    clearMarkers();
    set(tabId, { running: false, status: 'ready', result, open: true, error: undefined });
    toast('info', 'Not checked: the operation is not in the WSDL');
  } else {
    // Markers belong to the editor that is showing this tab.
    if (editorTab() === tabId || !editorTab()) applyMarkers(result.issues);
    const has = (code: string) => result.issues.some((i) => i.code === code);
    const encoded = has('encoded-binding') || has('schema-unusable') || has('not-validatable');
    set(tabId, { running: false, status: encoded && !errors ? 'encoded' : 'ready', result, open: true, error: undefined });
    if (encoded && !errors) {
      toast('info', has('schema-unusable') ? `Envelope OK. The WSDL's schema cannot be compiled, so the payload of ${result.operation} was not checked`
        : has('not-validatable') ? `Envelope OK. The payload of ${result.operation} cannot be validated against the schema`
        : `Envelope OK. ${result.operation} uses SOAP encoding, so the payload was not checked`);
    }
    else if (errors) toast('error', `Not valid against ${target}: ${plural(errors, 'error')}${warnings ? `, ${plural(warnings, 'warning')}` : ''}`);
    else toast('success', `Valid against ${target}${warnings ? ` (${plural(warnings, 'warning')})` : ''}`);
  }
  focusSummary(source);
}

function focusSummary(source: string) {
  // From a menu or shortcut the trigger is gone or elsewhere: move focus to the panel summary.
  if (source !== 'button') setTimeout(() => document.querySelector<HTMLElement>('[data-testid="validation-summary"]')?.focus(), 0);
}

export interface ResponseRunInput {
  /** Validation store key: `resp:<tabId>` (or `snap:<id>` for a saved snapshot). */
  key: string;
  body: string;
  status: number;
  contentType: string;
  isBase64?: boolean;
  schema: { id: string; operation: string };
}

/**
 * Validates a response against the operation's output / faults. The Pretty view is checked (lines match what is
 * shown) only when formatting kept every text value; otherwise the raw body is checked and issues point at Raw.
 * `silent` (auto-validate after a send): no toast, the panel stays as it is.
 */
export async function runResponseValidation(input: ResponseRunInput, opts: { silent?: boolean; source?: 'button' | 'menu' | 'shortcut' } = {}) {
  const store = useValidationStore.getState();
  if (store.byTab[input.key]?.running) return;
  const toast = useToastStore.getState().addToast;
  const raw = input.isBase64 ? '' : input.body ?? '';
  const pretty = raw && /^\s*</.test(raw) ? formatXml(raw) : raw;
  const view: 'pretty' | 'raw' = pretty !== raw && prettyKeepsText(raw, pretty) ? 'pretty' : 'raw';
  const text = view === 'pretty' ? pretty : raw;
  const wasOpen = !!store.byTab[input.key]?.open;
  const open = opts.silent ? wasOpen : true;
  store.set(input.key, { running: true, open, bodyAtRun: raw, view, ...(store.validatorReady ? {} : { status: 'loading' as const, result: undefined }) });
  let result: ResponseValidationResult;
  try {
    result = await validateResponse({ ...input, body: text });
  } catch (e) {
    const kind = e instanceof ValidatorUnavailable ? e.kind : 'load';
    responseEditor.clear();
    useValidationStore.getState().set(input.key, { running: false, status: 'loadfail', result: undefined, error: e instanceof Error ? e.message : String(e), open });
    if (!opts.silent) toast('error', kind === 'timeout' ? 'Validation timed out' : 'Validator failed to load', { label: 'Retry', run: () => { void runResponseValidation(input); } });
    return;
  }
  useValidationStore.getState().setReady();
  const errors = result.issues.filter((i) => i.severity === 'error').length;
  const warnings = result.issues.filter((i) => i.severity === 'warning').length;
  const has = (code: string) => result.issues.some((i) => i.code === code);
  const encoded = has('encoded-binding') || has('schema-unusable') || has('not-validatable');
  const status = result.schemaMissing ? 'nolink' : encoded && !errors ? 'encoded' : 'ready';
  useValidationStore.getState().set(input.key, { running: false, status, result, open, error: undefined });
  // The viewer puts the markers on when it shows the view the lines refer to.
  if (opts.silent) return;
  if (result.notChecked) toast('info', result.issues[0]?.code === 'not-in-wsdl' ? 'Not checked: the operation is not in the WSDL' : 'Not checked: the response is not XML');
  else if (result.schemaMissing) toast('error', 'The linked WSDL is no longer in this collection');
  else if (errors) toast('error', `Response not valid: ${plural(errors, 'error')}${warnings ? `, ${plural(warnings, 'warning')}` : ''}`);
  else if (encoded) toast('info', 'Envelope OK. The response payload was not checked');
  else toast('success', `${result.fault ? 'Valid SOAP Fault' : `Valid response of ${result.operation}`}${warnings ? ` (${plural(warnings, 'warning')})` : ''}`);
  if (opts.source && opts.source !== 'button') setTimeout(() => document.querySelector<HTMLElement>('[data-testid="response-validation-panel"] [data-testid="validation-summary"]')?.focus(), 0);
}

/** Whether a request's responses are validated after every send: its own setting, else the global one. */
export const autoValidates = (req: { settings?: { schema?: unknown; validateResponse?: boolean } } | null | undefined) =>
  !!req?.settings?.schema && (req.settings.validateResponse ?? useSettingsStore.getState().settings.validateResponses === true);

/** After a send: drop the old response check, and run a silent one when the request auto-validates. */
export function afterResponse(tabId: string, req: any, res: { status: number; headers: Record<string, any>; body: string; isBase64?: boolean; oversized?: unknown }) {
  const key = `resp:${tabId}`;
  useValidationStore.getState().drop(key);
  if (!autoValidates(req) || res.oversized) return;
  const ct = String(res.headers?.['content-type'] ?? res.headers?.['Content-Type'] ?? '');
  void runResponseValidation({ key, body: res.body, status: res.status, contentType: ct, isBase64: res.isBase64, schema: req.settings.schema }, { silent: true });
}
