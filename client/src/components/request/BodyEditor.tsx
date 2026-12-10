import { useId, useEffect, useState } from 'react';
import { useRequestStore } from '../../store/requestStore';
import { useCollectionStore } from '../../store/collectionStore';
import type { RequestBody } from '../../store/requestStore';
import { KeyValueEditor } from './KeyValueEditor';
import Editor from '../common/LazyEditor';
import { Wand2, FileCheck2, FileCode, Loader2, CircleCheck, CircleX, TriangleAlert, Info } from 'lucide-react';
import { useMonacoTheme } from '../../utils/useMonacoTheme';
import { stripJsonComments } from '../../utils/jsonComments';
import { useToastStore } from '../../store/toastStore';
import { setupVariableCompletion } from '../../utils/monacoVariables';
import { useSettingsStore } from '../../store/settingsStore';
import { formatShortcut, DEFAULT_SHORTCUTS } from '../../utils/shortcuts';
import { ValidationPanel } from './ValidationPanel';
import { useValidationStore, chipOf } from '../../validation/store';
import { runValidation } from '../../validation/run';
import { getValidationSet, findOperation } from '../../validation';
import { useWsdlRefresh } from '../collection/WsdlRefreshDialog';
import { useCollectionSchemas, notInWsdl } from '../collection/SoapOperationPicker';
import { useAuthStore } from '../../store/authStore';
import { registerBodyEditor, setEditorTab, applyMarkers, clearMarkers } from '../../validation/editorBridge';

const CONTENT_TYPE_MAP: Record<string, string> = {
  json: 'application/json',
  xml: 'application/xml',
  html: 'text/html',
  javascript: 'application/javascript',
  text: 'text/plain',
};

/**
 * Drives the active request's body by default. Pass `value`/`onChange` to edit a body that lives elsewhere
 * (the public share page keeps it in the recipient's tab); `allowFiles={false}` hides the File type for form-data.
 */
/** `service/port#operation~2` as "Port · Operation (2)", with "Service · " first when the WSDL has several services. */
function schemaLinkLabel(key: string, withService: boolean): string {
  const slash = key.indexOf('/');
  const [port, op = ''] = key.slice(slash + 1).split('#');
  return `${withService && slash > 0 ? `${key.slice(0, slash)} · ` : ''}${port} · ${op.replace(/~(\d+)$/, ' ($1)')}`;
}

export function BodyEditor({ value, onChange, allowFiles = true }: {
  value?: RequestBody | null;
  onChange?: (body: RequestBody) => void;
  allowFiles?: boolean;
} = {}) {
  const { activeRequest, updateActiveRequest: updateStore } = useRequestStore();
  const monacoTheme = useMonacoTheme();
  const uid = useId();
  const linked = activeRequest?.settings?.schema;
  const tabId = activeRequest?.tabId ?? '';
  const [mounted, setMounted] = useState(0); // Monaco loads lazily: a run can finish before the editor exists
  const vTab = useValidationStore((s) => s.byTab[tabId]);
  const validateBinding = useSettingsStore((s) => s.settings.shortcuts?.validate) || DEFAULT_SHORTCUTS.validate;
  const rawNow = activeRequest?.body?.raw ?? '';
  const stale = !!vTab?.result && rawNow !== vTab.bodyAtRun;
  // Underlines belong to the text they were computed for: gone on the first edit, back when switching to a tab with a fresh result.
  // The WSDL has several services: the link names the service too (port names are unique per service only).
  const [severalServices, setSeveralServices] = useState(false);
  const [missingOp, setMissingOp] = useState(false);
  // The operation keys change with a refresh (the store reloads on schema:updated): the set is read again then.
  const liveKeys = useCollectionSchemas((s) => (linked?.id ? s.opKeys[linked.id] : undefined));
  useEffect(() => {
    let live = true;
    if (linked?.id) getValidationSet(linked.id).then((set) => {
      if (!live) return;
      setSeveralServices(new Set(Object.keys(set?.operations ?? {}).filter((k) => k.includes('/')).map((k) => k.split('/')[0])).size > 1);
      setMissingOp(!!set && !findOperation(set, linked.operation));
    }).catch(() => {});
    return () => { live = false; };
  }, [linked?.id, linked?.operation, liveKeys]);
  const opGone = (linked ? notInWsdl(liveKeys, linked.operation) : null) ?? missingOp;
  const [linkMenu, setLinkMenu] = useState(false);
  const canEdit = useAuthStore((s) => !s.activeWorkspace || ['editor', 'owner'].includes(s.activeWorkspace.myRole) || !!s.user?.isSuperAdmin);
  useEffect(() => {
    setEditorTab(tabId);
    if (vTab?.result && !stale && vTab.status !== 'loadfail') applyMarkers(vTab.result.issues); else clearMarkers();
  }, [tabId, stale, vTab?.result, mounted]); // eslint-disable-line react-hooks/exhaustive-deps

  const controlled = onChange !== undefined;
  if (!controlled && !activeRequest) return null;

  const body: RequestBody = (controlled ? value : activeRequest?.body) || { mode: 'none' };
  const headers = controlled ? [] : (activeRequest?.headers ?? []);
  // A controlled body has no store request to change: only the body goes through `onChange`.
  const updateActiveRequest = (partial: { body?: RequestBody; headers?: typeof headers }) => {
    if (controlled) { if (partial.body) onChange!(partial.body); } else updateStore(partial as any);
  };

  const handleModeChange = (mode: RequestBody['mode']) => {
    updateActiveRequest({ body: { ...body, mode } });
  };

  const handleRawLanguageChange = (rawLanguage: RequestBody['rawLanguage']) => {
    // Auto-set Content-Type header based on selected language
    const contentTypeValue = CONTENT_TYPE_MAP[rawLanguage || 'text'] || 'text/plain';
    const existingIdx = headers.findIndex(h => h.key.toLowerCase() === 'content-type');
    let newHeaders = [...headers];
    if (existingIdx >= 0) {
      newHeaders[existingIdx] = { ...newHeaders[existingIdx], value: contentTypeValue, enabled: true };
    } else {
      newHeaders = [...newHeaders, { key: 'Content-Type', value: contentTypeValue, enabled: true, description: '' }];
    }
    updateActiveRequest({ body: { ...body, rawLanguage }, headers: newHeaders });
  };

  const handleBeautifyJson = () => {
    if (!body.raw) return;
    try {
      // // and /* */ comments are removed on send, so they are dropped here too.
      const parsed = JSON.parse(stripJsonComments(body.raw));
      updateActiveRequest({ body: { ...body, raw: JSON.stringify(parsed, null, 2) } });
    } catch (e: any) {
      useToastStore.getState().addToast('error', `Cannot beautify - invalid JSON: ${e?.message || 'parse error'}`);
    }
  };

  const modes: Array<{ label: string; value: RequestBody['mode'] }> = [
    { label: 'none', value: 'none' },
    { label: 'form-data', value: 'form-data' },
    { label: 'x-www-form-urlencoded', value: 'urlencoded' },
    { label: 'raw', value: 'raw' },
    { label: 'GraphQL', value: 'graphql' },
  ];

  return (
    <div className="flex flex-col h-full space-y-4">
      <div role="radiogroup" aria-label="Body type" className="flex items-center gap-4 text-sm flex-wrap">
        {modes.map((m) => (
          <label key={m.value} data-testid={`body-mode-${m.value}`} className="flex items-center gap-1 cursor-pointer">
            <input
              type="radio"
              name={`bodyMode-${uid}`}
              value={m.value}
              checked={body.mode === m.value}
              onChange={() => handleModeChange(m.value)}
              className="cursor-pointer accent-primary"
            />
            <span>{m.label}</span>
          </label>
        ))}

        {body.mode === 'raw' && (
          <>
            <select
              data-testid="body-raw-language-select"
              aria-label="Raw body format"
              className="ml-4 border border-border rounded px-2 py-1 bg-background text-text outline-none focus-visible:ring-2 focus-visible:ring-primary/40 text-sm cursor-pointer"
              value={body.rawLanguage || 'json'}
              onChange={(e) => handleRawLanguageChange(e.target.value as any)}
            >
              <option value="text">Text</option>
              <option value="json">JSON</option>
              <option value="html">HTML</option>
              <option value="xml">XML</option>
              <option value="javascript">JavaScript</option>
            </select>

            {!controlled && linked && body.rawLanguage === 'xml' && (() => {
              const running = !!vTab?.running;
              const chip = chipOf(vTab);
              const sc = formatShortcut(validateBinding);
              const ChipIcon = !chip ? null : chip.tone === 'success' ? CircleCheck : chip.tone === 'danger' ? CircleX : chip.tone === 'warning' ? TriangleAlert : Info;
              const tone = { success: 'bg-success-subtle text-success', danger: 'bg-danger-subtle text-danger', warning: 'bg-warning-subtle text-warning', info: 'bg-info-subtle text-info', neutral: 'bg-surface text-text-muted' } as const;
              return (
                <>
                  <button
                    type="button"
                    data-testid="body-validate-btn"
                    aria-disabled={running || undefined}
                    aria-busy={running || undefined}
                    aria-keyshortcuts={formatShortcut(validateBinding, false)}
                    title={`Validate against ${linked.operation} (${sc})`}
                    onClick={() => runValidation('button')}
                    className="flex items-center gap-1 px-2 py-1 text-sm rounded border border-border bg-background text-text hover:bg-surface transition-colors outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
                  >
                    {running ? <Loader2 size={12} aria-hidden="true" className="animate-spin" /> : <FileCheck2 size={12} aria-hidden="true" />}
                    {running ? 'Validating…' : 'Validate'}
                  </button>
                  {chip && ChipIcon && (
                    <button
                      type="button"
                      data-testid="body-validation-chip"
                      aria-expanded={!!vTab?.open}
                      title="Show or hide validation results"
                      onClick={() => useValidationStore.getState().set(tabId, { open: !vTab?.open })}
                      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-xs font-medium ${tone[chip.tone]}`}
                    >
                      <ChipIcon size={12} aria-hidden="true" />{chip.text}
                    </button>
                  )}
                  <span className="ml-auto relative inline-flex">
                    <button type="button" data-testid="body-schema-link" aria-haspopup="menu" aria-expanded={linkMenu} onClick={() => setLinkMenu((o) => !o)}
                      title={opGone ? `Not in the WSDL any more: ${linked.operation}` : `Linked when imported from a WSDL: ${linked.operation}`}
                      className={`inline-flex items-center gap-1.5 text-xs rounded px-1 hover:bg-hover ${opGone ? 'text-warning' : 'text-text-muted'}`}>
                      {opGone ? <TriangleAlert size={14} aria-hidden="true" /> : <FileCode size={14} aria-hidden="true" />}WSDL <span className="font-mono text-text">{schemaLinkLabel(linked.operation, severalServices)}</span>
                      {opGone && <span data-testid="body-schema-not-in-wsdl">· not in WSDL</span>}
                    </button>
                    {linkMenu && (
                      <div role="menu" className="absolute right-0 top-full mt-1 z-20 min-w-48 rounded border border-border bg-surface-raised shadow-(--shadow-raised) py-1 text-sm" onMouseLeave={() => setLinkMenu(false)}>
                        <button type="button" role="menuitem" data-testid="body-schema-open-source" className="w-full text-left px-3 py-1.5 hover:bg-hover"
                          onClick={() => { setLinkMenu(false); window.dispatchEvent(new CustomEvent('edit-group', { detail: { type: 'collection', id: activeRequest?.collectionId, name: useCollectionStore.getState().collections.find((c) => c._id === activeRequest?.collectionId)?.name ?? '', tab: 'wsdl' } })); }}>
                          WSDL source…
                        </button>
                        {canEdit && (
                          <button type="button" role="menuitem" data-testid="body-schema-refresh" className="w-full text-left px-3 py-1.5 hover:bg-hover"
                            onClick={() => { setLinkMenu(false); if (activeRequest?.collectionId) useWsdlRefresh.getState().open(activeRequest.collectionId, linked.id); }}>
                            Refresh WSDL…
                          </button>
                        )}
                      </div>
                    )}
                  </span>
                </>
              );
            })()}

            {(body.rawLanguage === 'json' || !body.rawLanguage) && (
              <button
                onClick={handleBeautifyJson}
                className="flex items-center gap-1 px-2 py-1 text-sm rounded border border-border bg-background text-text hover:bg-surface transition-colors outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
                title="Beautify / Format JSON"
              >
                <Wand2 size={12} aria-hidden="true" />
                Beautify
              </button>
            )}
          </>
        )}
      </div>

      {['form-data', 'urlencoded', 'graphql'].includes(body.mode) && headers.some(h => h.enabled && h.key.toLowerCase() === 'content-type') && (
        <p data-testid="body-content-type-warning" role="status" className="text-xs px-3 py-1.5 rounded border border-warning bg-warning-subtle text-warning">
          The Content-Type header is ignored: it is set from the body type when you send.
        </p>
      )}

      <div className="flex-1 min-h-[200px] border border-border rounded-md overflow-hidden bg-background">
        {body.mode === 'none' && (
          <div className="flex items-center justify-center h-full text-text-muted text-sm text-center px-4">
            This request does not have a body. Pick a type above (raw, form-data, …) to send data.
          </div>
        )}
        
        {body.mode === 'form-data' && (
          <div className="p-4 overflow-y-auto h-full">
            <KeyValueEditor
              items={body.formData || []}
              onChange={(items) => updateActiveRequest({ body: { ...body, formData: items } })}
              allowFiles={allowFiles}
            />
          </div>
        )}

        {body.mode === 'urlencoded' && (
          <div className="p-4 overflow-y-auto h-full">
            <KeyValueEditor
              items={body.urlencoded || []}
              onChange={(items) => updateActiveRequest({ body: { ...body, urlencoded: items } })}
            />
          </div>
        )}

        {body.mode === 'raw' && (
          <div data-testid="monaco-editor-container" className="h-full pt-2">
            <Editor
              height="100%"
              theme={monacoTheme}
              language={body.rawLanguage || 'json'}
              placeholder="Enter request body"
              value={body.raw || ''}
              onChange={(value) => updateActiveRequest({ body: { ...body, raw: value || '' } })}
              onMount={(ed: any, monaco: any) => { registerBodyEditor(ed, monaco); setEditorTab(tabId); setMounted((n) => n + 1); setupVariableCompletion(ed, monaco); }}
              options={{
                minimap: { enabled: false },
                scrollBeyondLastLine: false,
                wordWrap: 'on',
                lineNumbers: 'on',
              }}
            />
          </div>
        )}

        {body.mode === 'graphql' && (
          <div className="h-full flex flex-col pt-2">
            <div className="flex-1 flex flex-col min-h-0 border-b border-border">
              <div className="px-2 py-1 text-xs font-semibold text-text-muted uppercase tracking-wider bg-surface">Query</div>
              <Editor
                height="100%"
                theme={monacoTheme}
                language="graphql"
                value={body.graphql?.query || ''}
                onChange={(value) => updateActiveRequest({ body: { ...body, graphql: { ...body.graphql, query: value || '', variables: body.graphql?.variables || '' } } })}
                options={{ minimap: { enabled: false }, scrollBeyondLastLine: false }}
              />
            </div>
            <div className="h-48 flex flex-col shrink-0">
              <div className="px-2 py-1 text-xs font-semibold text-text-muted uppercase tracking-wider bg-surface">GraphQL Variables</div>
              <Editor
                height="100%"
                theme={monacoTheme}
                language="json"
                value={body.graphql?.variables || ''}
                onChange={(value) => updateActiveRequest({ body: { ...body, graphql: { ...body.graphql, query: body.graphql?.query || '', variables: value || '' } } })}
                options={{ minimap: { enabled: false }, scrollBeyondLastLine: false }}
              />
            </div>
          </div>
        )}
      </div>
      {!controlled && linked && body.mode === 'raw' && body.rawLanguage === 'xml' && <ValidationPanel tabId={tabId} currentBody={rawNow} />}
    </div>
  );
}
