import { useRequestStore } from '../store/requestStore';
import { useEnvironmentStore } from '../store/environmentStore';
import { useSettingsStore } from '../store/settingsStore';
import { resolveAllVariables } from '../utils/variables';
import { validateRequest, validateResponse, type ValidationResult, type ResponseValidationResult } from './index';
import { applyMarkers, clearMarkers, editorTab, responseEditor } from './editorBridge';
import { useValidationStore } from './store';
import { ValidatorUnavailable } from './xsdWorker';
import { dropUnmappedLines, remapToRaw, substituteWithMap, formatXml, prettyKeepsText } from './soap';

export const isLinked = (req: { settings?: { schema?: unknown } } | null | undefined) => !!req?.settings?.schema;

/** Validates the active request's body against its linked WSDL; shows the panel, markers and chip. UX P2-8: no toast,
 *  the panel opens with the result (a toast covered its Re-run / Close). */
export async function runValidation(source: 'button' | 'menu' | 'shortcut' = 'button') {
  const req = useRequestStore.getState().activeRequest as any;
  const link = req?.settings?.schema as { id: string; operation: string } | undefined;
  const tabId: string | undefined = req?.tabId;
  if (!req || !link || !tabId) return;
  const store = useValidationStore.getState();
  if (store.byTab[tabId]?.running) return;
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
    result = { ...result, issues: dropUnmappedLines(remapToRaw(result.issues, raw, body, spans), raw) };
  } catch (e) {
    const kind = e instanceof ValidatorUnavailable ? e.kind : 'load';
    const message = e instanceof Error ? e.message : String(e);
    clearMarkers();
    useValidationStore.getState().set(tabId, { running: false, status: 'loadfail', result: undefined, error: kind === 'timeout' ? 'Validation timed out.' : message, open: true });
    focusSummary(source);
    return;
  }
  useValidationStore.getState().setReady();
  const set = useValidationStore.getState().set;
  const errors = result.issues.filter((i) => i.severity === 'error').length;
  if (result.schemaMissing) {
    clearMarkers();
    set(tabId, { running: false, status: 'nolink', result, open: true });
  } else if (result.notChecked) {
    clearMarkers();
    set(tabId, { running: false, status: 'ready', result, open: true, error: undefined });
  } else {
    // Markers belong to the editor that is showing this tab.
    if (editorTab() === tabId || !editorTab()) applyMarkers(result.issues);
    const has = (code: string) => result.issues.some((i) => i.code === code);
    const encoded = has('encoded-binding') || has('schema-unusable') || has('not-validatable');
    set(tabId, { running: false, status: encoded && !errors ? 'encoded' : 'ready', result, open: true, error: undefined });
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
 * `silent` (auto-validate after a send): the panel stays as it is. UX P2-8: no toast either way; the panel or the chip says it.
 */
export async function runResponseValidation(input: ResponseRunInput, opts: { silent?: boolean; source?: 'button' | 'menu' | 'shortcut' } = {}) {
  const store = useValidationStore.getState();
  if (store.byTab[input.key]?.running) return;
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
    useValidationStore.getState().set(input.key, { running: false, status: 'loadfail', result: undefined, error: kind === 'timeout' ? 'Validation timed out.' : e instanceof Error ? e.message : String(e), open });
    return;
  }
  useValidationStore.getState().setReady();
  const errors = result.issues.filter((i) => i.severity === 'error').length;
  const has = (code: string) => result.issues.some((i) => i.code === code);
  const encoded = has('encoded-binding') || has('schema-unusable') || has('not-validatable');
  const status = result.schemaMissing ? 'nolink' : encoded && !errors ? 'encoded' : 'ready';
  useValidationStore.getState().set(input.key, { running: false, status, result, open, error: undefined });
  // The viewer puts the markers on when it shows the view the lines refer to.
  if (opts.silent) return;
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
