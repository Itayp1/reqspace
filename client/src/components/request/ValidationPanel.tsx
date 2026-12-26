import { useEffect, useRef } from 'react';
import { CircleCheck, CircleX, TriangleAlert, Info, Loader2, RotateCw, X, FileUp } from 'lucide-react';
import { useValidationStore } from '../../validation/store';
import { runValidation } from '../../validation/run';
import { revealLine } from '../../validation/editorBridge';
import { formatShortcut, DEFAULT_SHORTCUTS } from '../../utils/shortcuts';
import { useSettingsStore } from '../../store/settingsStore';
import { useRequestStore } from '../../store/requestStore';
import type { ValidationIssue } from '../../validation';

/** The request's own "validate every response": it follows the global setting until set here (UX-G7). */
export function ValidateResponsesSelect() {
  const activeRequest = useRequestStore((s) => s.activeRequest);
  const global = useSettingsStore((s) => s.settings.validateResponses === true);
  if (!activeRequest) return null;
  const settings = activeRequest.settings || {};
  const change = (value: string) => {
    const next = { ...settings };
    if (value === 'default') delete next.validateResponse;
    else next.validateResponse = value === 'true';
    useRequestStore.getState().updateActiveRequest({ settings: next });
  };
  return (
    <label className="inline-flex items-center gap-1 text-xs text-text-muted font-normal whitespace-nowrap" title="Validate every response of this request against the WSDL">
      Validate responses
      <select data-testid="req-setting-validateResponse" aria-label="Validate responses against the WSDL"
        value={typeof settings.validateResponse === 'boolean' ? String(settings.validateResponse) : 'default'}
        onChange={(e) => change(e.target.value)}
        className="h-7 max-w-full border border-border rounded px-1 text-xs bg-background text-text focus-visible:ring-2 focus-visible:ring-focus">
        <option value="default">Use global setting ({global ? 'on' : 'off'})</option>
        <option value="true">On</option>
        <option value="false">Off</option>
      </select>
    </label>
  );
}

const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;
const SEV = {
  error: { Icon: CircleX, cls: 'text-danger', word: 'Error' },
  warning: { Icon: TriangleAlert, cls: 'text-warning', word: 'Warning' },
  info: { Icon: Info, cls: 'text-info', word: 'Note' },
} as const;

interface PanelCtx { onRerun: () => void; shortcut: 'validate' | 'validateResponse'; extra?: React.ReactNode }

function Head({ Icon, cls, title, meta, spin, onClose, ctx }: { Icon: typeof CircleX; cls: string; title: string; meta?: string; spin?: boolean; onClose: () => void; ctx: PanelCtx }) {
  const sc = formatShortcut(useSettingsStore((s) => s.settings.shortcuts?.[ctx.shortcut]) || DEFAULT_SHORTCUTS[ctx.shortcut]);
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 pl-2.5 pr-1.5 py-1.5 border-b border-border bg-surface rounded-t-md">
      <span data-testid="validation-summary" role="status" tabIndex={-1} className={`flex items-center gap-1.5 text-[13px] font-semibold outline-offset-2 ${cls}`}>
        <Icon size={16} aria-hidden="true" className={spin ? 'animate-spin' : ''} /><span className="text-text">{title}</span>
      </span>
      {meta && <span className="text-xs text-text-muted truncate min-w-0">{meta}</span>}
      <span className="ml-auto flex flex-wrap justify-end gap-0.5 items-center">
        {ctx.extra}
        <button type="button" data-testid="validation-rerun" aria-label="Validate again" title={`Validate again (${sc})`} onClick={ctx.onRerun}
          className="w-7 h-7 inline-flex items-center justify-center rounded text-text-muted hover:bg-hover hover:text-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"><RotateCw size={14} aria-hidden="true" /></button>
        <button type="button" data-testid="validation-close" aria-label="Close validation results" title="Close" onClick={onClose}
          className="w-7 h-7 inline-flex items-center justify-center rounded text-text-muted hover:bg-hover hover:text-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"><X size={14} aria-hidden="true" /></button>
      </span>
    </div>
  );
}

/**
 * Docked strip with the result of "Validate against WSDL": under the body editor (request), or under the response
 * body (kind="response": its own rerun, jump and an extra control in the header).
 */
export function ValidationPanel({ tabId, currentBody, kind = 'request', onRerun, onJump, headerExtra }: {
  tabId: string; currentBody: string; kind?: 'request' | 'response';
  onRerun?: () => void; onJump?: (it: ValidationIssue) => void; headerExtra?: React.ReactNode;
}) {
  const t = useValidationStore((s) => s.byTab[tabId]);
  const isResp = kind === 'response';
  const ctx: PanelCtx = { onRerun: onRerun ?? (() => runValidation('button')), shortcut: isResp ? 'validateResponse' : 'validate', extra: headerExtra };
  // The request panel opens under the editor, often below the fold: bring it into view (and its summary into focus)
  // when it opens, and keep it in view when the result arrives.
  const secRef = useRef<HTMLElement | null>(null);
  const open = !!t?.open;
  useEffect(() => {
    if (!open || isResp) return;
    secRef.current?.scrollIntoView({ block: 'nearest' });
    secRef.current?.querySelector<HTMLElement>('[data-testid="validation-summary"]')?.focus({ preventScroll: true });
  }, [open, isResp]);
  useEffect(() => { if (open && !isResp && t?.status) secRef.current?.scrollIntoView({ block: 'nearest' }); }, [open, isResp, t?.status, t?.result]);
  const close = () => { useValidationStore.getState().set(tabId, { open: false }); document.querySelector<HTMLElement>(`[data-testid="${isResp ? 'response-validate-btn' : 'body-validate-btn'}"]`)?.focus(); };
  if (!t || !t.open) return null;
  const r = t.result;
  const wsdlMeta = r ? r.label : '';
  const shell = (children: React.ReactNode) => (
    <section ref={secRef} data-testid={isResp ? 'response-validation-panel' : 'validation-panel'} role="region" aria-label={isResp ? 'Response validation results' : 'Validation results'} className={`${isResp ? 'm-2' : 'mt-3'} border border-border rounded-md bg-background flex flex-col max-h-[40%] min-h-0 shrink-0`}>{children}</section>
  );

  if (t.status === 'loading') return shell(<Head ctx={ctx} Icon={Loader2} cls="text-text-muted" title="Loading validator…" meta="First run only, about a second" spin onClose={close} />);
  if (t.status === 'loadfail') {
    return shell(<>
      <Head ctx={ctx} Icon={CircleX} cls="text-danger" title="The validator could not load" onClose={close} />
      <div className="px-3 py-2.5 text-[13px] flex flex-col gap-2 items-start">
        <span>{t.error || 'The XML validator failed to start.'} {isResp ? 'The response' : 'Your request'} was not checked.</span>
        <button type="button" data-testid="validation-retry" onClick={ctx.onRerun} className="h-8 px-3 inline-flex items-center gap-1.5 rounded border border-border bg-surface text-text hover:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"><RotateCw size={14} aria-hidden="true" />Retry</button>
      </div>
    </>);
  }
  if (t.status === 'nolink') {
    return shell(<>
      <Head ctx={ctx} Icon={Info} cls="text-info" title="No schema to validate against" onClose={close} />
      <div className="px-3 py-2.5 text-[13px] flex flex-col gap-2 items-start">
        <span>{r?.issues[0]?.message || 'The WSDL this request was imported from is no longer stored with the collection.'} Import the WSDL again to validate.</span>
        <button type="button" data-testid="validation-import-wsdl" onClick={() => window.dispatchEvent(new CustomEvent('open-import', { detail: { tab: 'wsdl' } }))} className="h-8 px-3 inline-flex items-center gap-1.5 rounded border border-border bg-surface text-text hover:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"><FileUp size={14} aria-hidden="true" />Import WSDL…</button>
      </div>
    </>);
  }
  if (!r) return null;
  if (r.notChecked) {
    return shell(<>
      <Head ctx={ctx} Icon={Info} cls="text-info" title={r.issues[0]?.code === 'not-xml' ? 'Not checked · the response is not XML' : r.issues[0]?.code === 'not-in-wsdl' ? 'Not checked · operation not in WSDL' : 'Not checked'} meta={wsdlMeta} onClose={close} />
      <p className="px-3 py-2 text-[13px]">{r.issues[0]?.message}</p>
    </>);
  }
  const stale = currentBody !== t.bodyAtRun;
  const e = r.issues.filter((i) => i.severity === 'error').length;
  const w = r.issues.filter((i) => i.severity === 'warning').length;
  const meta = `${wsdlMeta} · ${r.durationMs} ms`;
  const validTitle = isResp
    ? (r.fault ? `Valid SOAP Fault${r.fault.name ? ` · ${r.fault.name}` : ''}` : r.against ? `Valid against ${r.against}` : `Valid response of ${r.label}`)
    : `Valid against ${r.label}`;
  const head = t.status === 'encoded'
    ? <Head ctx={ctx} Icon={Info} cls="text-info" title="Envelope OK · payload not checked" meta={meta} onClose={close} />
    : e ? <Head ctx={ctx} Icon={CircleX} cls="text-danger" title={`Not valid · ${plural(e, 'error')}${w ? `, ${plural(w, 'warning')}` : ''}`} meta={meta} onClose={close} />
    : w ? <Head ctx={ctx} Icon={TriangleAlert} cls="text-warning" title={`${r.fault ? 'SOAP Fault' : 'Valid'} · ${plural(w, 'warning')}`} meta={meta} onClose={close} />
    : <Head ctx={ctx} Icon={CircleCheck} cls="text-success" title={validTitle} meta={`${isResp ? `${r.label} · ` : ''}envelope, ${isResp ? (r.fault ? 'fault' : 'output element') : 'operation'}, schema checked · ${r.durationMs} ms`} onClose={close} />;

  const jump = (it: ValidationIssue, ev: React.SyntheticEvent) => {
    const list = (ev.currentTarget.closest('ul') as HTMLElement | null);
    list?.querySelectorAll('[aria-current]').forEach((b) => b.removeAttribute('aria-current'));
    (ev.currentTarget as HTMLElement).setAttribute('aria-current', 'true');
    if (onJump) onJump(it);
    else if (it.line) revealLine(it.line, it.column ?? 1);
    else if (it.where === 'Headers') document.querySelector<HTMLElement>('[data-testid="req-tab-headers"]')?.click();
  };
  const onKey = (ev: React.KeyboardEvent) => {
    if (ev.key !== 'ArrowDown' && ev.key !== 'ArrowUp') return;
    const all = [...(ev.currentTarget.closest('ul')?.querySelectorAll<HTMLElement>('button:not([disabled])') ?? [])];
    const k = all.indexOf(ev.currentTarget as HTMLElement);
    ev.preventDefault();
    all[(k + (ev.key === 'ArrowDown' ? 1 : -1) + all.length) % all.length]?.focus();
  };

  return shell(<>
    {head}
    {t.status === 'encoded' && r.issues.some((i) => i.code === 'schema-unusable') && (
      <p className="px-3 py-2 text-[13px]">The schema of this WSDL cannot be used by the validator (see below), so the payload was not checked. The envelope, Body and operation element were checked.</p>
    )}
    {t.status === 'encoded' && r.issues.some((i) => i.code === 'not-validatable') && (
      <p className="px-3 py-2 text-[13px]">The payload of this operation cannot be validated against the schema (see below). The envelope and Body were checked.</p>
    )}
    {t.status === 'encoded' && !r.issues.some((i) => i.code === 'schema-unusable' || i.code === 'not-validatable') && (
      <p className="px-3 py-2 text-[13px]">Operation <span className="font-mono">{r.operation}</span> uses SOAP encoding (<span className="font-mono">use="encoded"</span>), which has no XML Schema for the payload. The envelope, Body and operation element were checked.</p>
    )}
    {stale && (
      <div data-testid="validation-stale" className="flex items-center gap-2 px-2.5 py-1.5 text-xs bg-warning-subtle text-warning border-b border-border">
        <Info size={14} aria-hidden="true" />The body changed since this check. Lines may have moved.
        <button type="button" className="underline font-medium" onClick={ctx.onRerun}>Validate again</button>
      </div>
    )}
    {r.issues.filter((i) => t.status !== 'encoded' || i.code !== 'encoded-binding').length > 0 && (
      <ul data-testid="validation-issues" role="list" className={`list-none m-0 p-1 overflow-auto ${stale ? 'opacity-60' : ''}`}>
        {r.issues.filter((i) => t.status !== 'encoded' || i.code !== 'encoded-binding').map((it, i) => {
          const { Icon, cls, word } = SEV[it.severity];
          const loc = it.line ? `Ln ${it.line}${it.column ? `, Col ${it.column}` : ''}` : (it.where || '');
          return (
            <li key={i}>
              <button type="button" data-testid="validation-issue" data-severity={it.severity} data-code={it.code} disabled={!it.line && !it.where}
                aria-label={`${word}: ${it.message}${it.line ? `, line ${it.line}` : ''}`}
                onClick={(ev) => jump(it, ev)} onKeyDown={onKey}
                className="grid grid-cols-[16px_1fr_auto] gap-x-2 gap-y-0.5 w-full text-left px-2 py-1.5 rounded text-[13px] hover:bg-hover focus-visible:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus aria-[current=true]:bg-primary/10 disabled:cursor-default">
                <span className={`row-span-3 pt-0.5 ${cls}`}><Icon size={16} aria-hidden="true" /></span>
                <span className="min-w-0 break-words">{it.message}</span>
                <span className="font-mono text-[11px] text-text-muted pt-0.5">{loc}</span>
                {(it.expected || it.found) && (
                  <span className="col-span-2 col-start-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-text-muted">
                    {it.expected && <span>Expected <code className="font-mono text-text">{it.expected}</code></span>}
                    {it.found && <span>Found <code className="font-mono text-text">{it.found}</code></span>}
                  </span>
                )}
                {it.path && <span title={it.path} className="col-span-2 col-start-2 font-mono text-[11px] text-text-muted truncate">{it.path}</span>}
              </button>
            </li>
          );
        })}
      </ul>
    )}
  </>);
}
