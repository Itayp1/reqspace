import { create } from 'zustand';
import type { ValidationResult, ResponseValidationResult } from './index';

export type ValidationStatus = 'loading' | 'ready' | 'loadfail' | 'nolink' | 'encoded';

export interface TabValidation {
  status: ValidationStatus;
  result?: ValidationResult & Partial<ResponseValidationResult>;
  /** Response checks: which view the issue lines refer to (Pretty only when formatting kept every text value). */
  view?: 'pretty' | 'raw';
  error?: string;
  /** The body text the result belongs to: any other text makes the result stale. */
  bodyAtRun: string;
  open: boolean;
  running: boolean;
}

interface State {
  byTab: Record<string, TabValidation>;
  /** True once the validator has loaded in this session (the first run shows "Loading validator…"). */
  validatorReady: boolean;
  set: (tabId: string, patch: Partial<TabValidation>) => void;
  setReady: () => void;
  drop: (tabId: string) => void;
}

export const useValidationStore = create<State>((set) => ({
  byTab: {},
  validatorReady: false,
  set: (tabId, patch) => set((s) => {
    const base: TabValidation = s.byTab[tabId] ?? { status: 'ready', bodyAtRun: '', open: false, running: false };
    return { byTab: { ...s.byTab, [tabId]: { ...base, ...patch } } };
  }),
  setReady: () => set({ validatorReady: true }),
  drop: (tabId) => set((s) => { const { [tabId]: _gone, ...rest } = s.byTab; return { byTab: rest }; }),
}));

const notCheckedText = (r: { issues: { code?: string }[] }) => (r.issues[0]?.code === 'not-in-wsdl' ? 'Not checked · not in WSDL' : 'Not checked');

/** `currentBody`: the body as it is now; a result for other text no longer says anything about it (R4-SOAP-SEND-XML). */
export const chipOf = (t: TabValidation | undefined, currentBody?: string): { tone: 'success' | 'danger' | 'warning' | 'info' | 'neutral'; text: string } | null => {
  if (!t || t.running && t.status === 'loading') return null;
  if (t.result && !t.running && currentBody !== undefined && currentBody !== t.bodyAtRun) return { tone: 'neutral', text: 'Not checked · edited' };
  if (t.status === 'loadfail') return { tone: 'danger', text: 'Not checked · could not load' };
  if (t.status === 'nolink') return { tone: 'neutral', text: 'No schema' };
  if (t.status === 'encoded') return { tone: 'info', text: 'Not checked · SOAP encoding' };
  const r = t.result;
  if (!r) return null;
  if (r.notChecked) return { tone: 'neutral', text: notCheckedText(r) };
  const e = r.issues.filter((i) => i.severity === 'error').length;
  const w = r.issues.filter((i) => i.severity === 'warning').length;
  if (e) return { tone: 'danger', text: `${e} error${e === 1 ? '' : 's'}` };
  if (w) return { tone: 'warning', text: `Valid · ${w} warning${w === 1 ? '' : 's'}` };
  return { tone: 'success', text: 'Valid' };
};

/** The response chip: Valid, Valid fault, N errors, Valid/Fault · N warnings, Not checked. */
export const responseChipOf = (t: TabValidation | undefined): { tone: 'success' | 'danger' | 'warning' | 'info' | 'neutral'; text: string } | null => {
  if (!t) return null;
  if (t.running) return { tone: 'neutral', text: 'Validating…' };
  if (t.status === 'loadfail') return { tone: 'danger', text: 'Not checked · could not load' };
  if (t.status === 'nolink') return { tone: 'neutral', text: 'No schema' };
  const r = t.result;
  if (!r) return null;
  if (r.notChecked) return { tone: 'neutral', text: notCheckedText(r) };
  const e = r.issues.filter((i) => i.severity === 'error').length;
  const w = r.issues.filter((i) => i.severity === 'warning').length;
  if (e) return { tone: 'danger', text: `${e} error${e === 1 ? '' : 's'}` };
  if (t.status === 'encoded') return { tone: 'info', text: 'Not checked · SOAP encoding' };
  if (w) return { tone: 'warning', text: `${r.fault ? 'Fault' : 'Valid'} · ${w} warning${w === 1 ? '' : 's'}` };
  // A declared fault matched: success; a generic fault (no detail / none declared) is valid, but not good news.
  if (r.fault) return { tone: r.fault.name ? 'success' : 'info', text: 'Valid fault' };
  return { tone: 'success', text: 'Valid' };
};
