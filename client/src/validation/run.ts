import { useRequestStore } from '../store/requestStore';
import { useEnvironmentStore } from '../store/environmentStore';
import { useToastStore } from '../store/toastStore';
import { resolveAllVariables } from '../utils/variables';
import { validateRequest, type ValidationResult } from './index';
import { applyMarkers, clearMarkers, editorTab } from './editorBridge';
import { useValidationStore } from './store';
import { ValidatorUnavailable } from './xsdWorker';
import { remapToRaw } from './soap';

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
  const body = resolveAllVariables(raw, col);
  const headers = (req.headers || []).filter((h: any) => h.enabled && h.key).map((h: any) => ({ key: h.key, value: resolveAllVariables(h.value ?? '', col) }));

  store.set(tabId, { running: true, open: true, bodyAtRun: raw, ...(store.validatorReady ? {} : { status: 'loading' as const, result: undefined }) });
  let result: ValidationResult;
  try {
    result = await validateRequest({ body, headers, schema: link, envName });
    result = { ...result, issues: remapToRaw(result.issues, raw, body) };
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
