import { Menu } from '../common/Menu';
import { WsseBodyNote } from './Wsse';
import { useId, useEffect, useRef, useState } from 'react';
import { useRequestStore } from '../../store/requestStore';
import { useCollectionStore } from '../../store/collectionStore';
import type { RequestBody } from '../../store/requestStore';
import { KeyValueEditor } from './KeyValueEditor';
import { BinaryBodyField, FilesFooter, useCanEditFiles } from './FileField';
import PlainEditor from '../common/LazyEditor';
import VariableEditor from '../common/VariableEditor';
import { Wand2, FileCheck2, FileCode, Loader2, CircleCheck, CircleX, TriangleAlert, Info, Braces, File as FileIcon } from 'lucide-react';
import { objectToJson, detectState, conversionSummary, bodyIndent, type DetectState } from '../../utils/objectToJson';
import { useMonacoTheme } from '../../utils/useMonacoTheme';
import { beautifyJsonWithVariables } from '../../utils/jsonComments';
import { useToastStore } from '../../store/toastStore';
import { setupVariableCompletion } from '../../utils/monacoVariables';
import { useSettingsStore } from '../../store/settingsStore';
import { formatShortcut, matchesShortcut, isMacPlatform, DEFAULT_SHORTCUTS, NOT_SET } from '../../utils/shortcuts';
import { ValidationPanel, ValidateResponsesSelect } from './ValidationPanel';
import { useValidationStore, chipOf } from '../../validation/store';
import { runValidation } from '../../validation/run';
import { getValidationSet, findOperation, operationLabel, severalServices as manyServices } from '../../validation';
import { useWsdlRefresh } from '../collection/WsdlRefreshDialog';
import { useCollectionSchemas, notInWsdl } from '../collection/SoapOperationPicker';
import { registerBodyEditor, setEditorTab, applyMarkers, clearMarkers } from '../../validation/editorBridge';
import { setBodyEditor } from '../../utils/bodyInsert';
import { BodyFileTools, openInsertFile, registerInsertFile } from './BodyFileTools';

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
      setSeveralServices(manyServices(Object.keys(set?.operations ?? {})));
      setMissingOp(!!set && !findOperation(set, linked.operation));
    }).catch(() => {});
    return () => { live = false; };
  }, [linked?.id, linked?.operation, liveKeys]);
  const opGone = (linked ? notInWsdl(liveKeys, linked.operation) : null) ?? missingOp;
  const [linkMenu, setLinkMenu] = useState<HTMLElement | null>(null);
  const canEdit = useCanEditFiles();
  useEffect(() => {
    setEditorTab(tabId);
    if (vTab?.result && !stale && vTab.status !== 'loadfail') applyMarkers(vTab.result.issues); else clearMarkers();
  }, [tabId, stale, vTab?.result, mounted]); // eslint-disable-line react-hooks/exhaustive-deps

  const controlled = onChange !== undefined;
  // The share page's variables live in its own tab, not in the stores the live {{variables}} read.
  const Editor = controlled ? PlainEditor : VariableEditor;
  const body: RequestBody = (controlled ? value : activeRequest?.body) || { mode: 'none' };

  // Convert object to JSON (OBJ-TO-JSON, docs/plans/object-to-json-spec.md): the button shows only while
  // detection finds a JS object literal in a raw JSON body; the shortcut and the editor menu work at any time.
  const rawJson = body.mode === 'raw' && (body.rawLanguage === 'json' || !body.rawLanguage);
  const edRef = useRef<any>(null);
  const monRef = useRef<any>(null);
  const rawJsonKey = useRef<any>(null);
  const [o2j, setO2j] = useState<DetectState>('empty');
  const o2jBinding = useSettingsStore((s) => s.settings.shortcuts?.objectToJson) || DEFAULT_SHORTCUTS.objectToJson;
  const detectKey = `${tabId}|${body.mode}|${body.rawLanguage ?? ''}|${rawJson}`;
  const lastDetectKey = useRef('');
  useEffect(() => {
    const run = () => setO2j(rawJson ? detectState(body.raw || '') : 'empty');
    // A tab, body type or format change is checked at once; typing 300 ms after the last change.
    if (lastDetectKey.current !== detectKey) { lastDetectKey.current = detectKey; run(); return; }
    const t = setTimeout(run, 300);
    return () => clearTimeout(t);
  }, [body.raw, detectKey]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { rawJsonKey.current?.set(rawJson); }, [rawJson, mounted]);

  const convertToJson = (source: 'button' | 'shortcut' | 'menu') => {
    const ed = edRef.current, mon = monRef.current, model = ed?.getModel?.();
    if (!ed || !mon || !model || !rawJson || ed.getOption(mon.editor.EditorOption.readOnly)) return;
    const text: string = model.getValue();
    if (!text.trim()) return;
    const r = objectToJson(text, bodyIndent(text));
    const toast = useToastStore.getState().addToast;
    if (!r.ok) {
      // The body is untouched and the button stays; the marker goes with the next edit.
      const { line, col, msg } = r.error;
      const word = model.getWordAtPosition({ lineNumber: line, column: col });
      mon.editor.setModelMarkers(model, 'objectToJson', [{
        severity: mon.MarkerSeverity.Error, message: msg, source: 'Convert object to JSON',
        startLineNumber: line, startColumn: col, endLineNumber: line, endColumn: word && word.startColumn === col ? word.endColumn : col + 1,
      }]);
      ed.revealLineInCenter(line);
      ed.setPosition({ lineNumber: line, column: col });
      ed.focus();
      toast('error', `Cannot convert to JSON - line ${line}, column ${col}: ${msg}`);
      return;
    }
    if (!r.nonJson && !r.stats.comments) {
      if (source !== 'button') toast('info', 'The body is already valid JSON - nothing to convert');
      return;
    }
    // LF line endings like Beautify (a CRLF model would turn the inserted \n into \r\n).
    model.setEOL(mon.editor.EndOfLineSequence.LF);
    // One undo step (setValue or a store-only update would clear the undo stack).
    ed.pushUndoStop();
    ed.executeEdits('objectToJson', [{ range: model.getFullModelRange(), text: r.text }]);
    ed.pushUndoStop();
    ed.setPosition({ lineNumber: 1, column: 1 });
    ed.setScrollTop(0);
    ed.focus();
    setO2j('json'); // the button goes in the same frame as the new text
    const undo = { label: 'Undo', run: () => { ed.focus(); ed.trigger('objectToJson', 'undo', null); } };
    const check = [r.stats.undef && `${r.stats.undef} undefined removed`, r.stats.nan && `${r.stats.nan} NaN/Infinity changed to null`].filter(Boolean);
    if (check.length) toast('warning', `Converted to JSON. Check: ${check.join(', ')}`, undo);
    else toast('success', `Converted to JSON - ${conversionSummary(r.stats) || 'formatted'}`, undo);
  };
  const convertRef = useRef(convertToJson);
  convertRef.current = convertToJson;
  useEffect(() => {
    if (!rawJson) return;
    const onKey = (e: KeyboardEvent) => {
      if (!matchesShortcut(e, useSettingsStore.getState().settings.shortcuts?.objectToJson || DEFAULT_SHORTCUTS.objectToJson)) return;
      e.preventDefault();
      convertRef.current('shortcut');
    };
    window.addEventListener('keydown', onKey, { capture: true });
    return () => window.removeEventListener('keydown', onKey, { capture: true });
  }, [rawJson]);
  const editorReadOnly = !!edRef.current && !!monRef.current && !!edRef.current.getOption(monRef.current.editor.EditorOption.readOnly);
  const showO2j = rawJson && !editorReadOnly && (o2j === 'object' || o2j === 'objectErr');

  if (!controlled && !activeRequest) return null;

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
      // // and /* */ comments are removed on send, so they are dropped here too; {{variables}} outside strings stay.
      updateActiveRequest({ body: { ...body, raw: beautifyJsonWithVariables(body.raw) } });
    } catch (e: any) {
      useToastStore.getState().addToast('error', `Cannot beautify - invalid JSON: ${e?.message || 'parse error'}`);
    }
  };

  const modes: Array<{ label: string; value: RequestBody['mode'] }> = [
    { label: 'none', value: 'none' },
    { label: 'form-data', value: 'form-data' },
    { label: 'x-www-form-urlencoded', value: 'urlencoded' },
    { label: 'raw', value: 'raw' },
    // The share page has no files (allowFiles = false), so no binary there either.
    ...(allowFiles || body.mode === 'binary' ? [{ label: 'binary', value: 'binary' as const }] : []),
    { label: 'GraphQL', value: 'graphql' },
  ];

  return (
    <div className="flex flex-col h-full space-y-4">
      <div role="radiogroup" aria-label="Body type" className="flex items-center gap-x-2 gap-y-1 text-sm flex-wrap">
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
              className="border border-border rounded px-2 py-1 bg-background text-text outline-none focus-visible:ring-2 focus-visible:ring-focus text-sm cursor-pointer"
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
              const chip = chipOf(vTab, rawNow);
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
                    aria-keyshortcuts={validateBinding === NOT_SET ? undefined : formatShortcut(validateBinding, false)}
                    title={`Validate against ${linked.operation} (${sc})`}
                    onClick={() => runValidation('button')}
                    className="flex items-center gap-1 px-2 py-1 text-sm rounded border border-border bg-background text-text hover:bg-surface transition-colors outline-none focus-visible:ring-2 focus-visible:ring-focus"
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
                    <button type="button" data-testid="body-schema-link" aria-haspopup="menu" aria-expanded={!!linkMenu} onClick={(e) => { const anchor = e.currentTarget; setLinkMenu((o) => (o ? null : anchor)); }}
                      title={opGone ? `Not in the WSDL any more: ${linked.operation}` : `Linked when imported from a WSDL: ${linked.operation}`}
                      className={`inline-flex items-center gap-1.5 text-xs rounded px-1 hover:bg-hover ${opGone ? 'text-warning' : 'text-text-muted'}`}>
                      {opGone ? <TriangleAlert size={14} aria-hidden="true" /> : <FileCode size={14} aria-hidden="true" />}WSDL <span className="font-mono text-text">{operationLabel(linked.operation, severalServices)}</span>
                      {opGone && <span data-testid="body-schema-not-in-wsdl">· not in WSDL</span>}
                    </button>
                    {linkMenu && (
                      <Menu at={linkMenu} label="WSDL" alignRight onClose={() => setLinkMenu(null)} items={[
                        { label: 'WSDL source…', testId: 'body-schema-open-source', onClick: () => { window.dispatchEvent(new CustomEvent('edit-group', { detail: { type: 'collection', id: activeRequest?.collectionId, name: useCollectionStore.getState().collections.find((c) => c._id === activeRequest?.collectionId)?.name ?? '', tab: 'wsdl' } })); } },
                        ...(canEdit ? [{ label: 'Refresh WSDL…', testId: 'body-schema-refresh', onClick: () => { if (activeRequest?.collectionId) useWsdlRefresh.getState().open(activeRequest.collectionId, linked.id); } }] : []),
                      ]} />
                    )}
                  </span>
                </>
              );
            })()}

            {!controlled && linked && <ValidateResponsesSelect />}

            {(body.rawLanguage === 'json' || !body.rawLanguage) && (
              <button
                onClick={handleBeautifyJson}
                className="flex items-center gap-1 px-2 py-1 text-sm rounded border border-border bg-background text-text hover:bg-surface transition-colors outline-none focus-visible:ring-2 focus-visible:ring-focus"
                title="Beautify / format JSON"
              >
                <Wand2 size={12} aria-hidden="true" />
                Beautify
              </button>
            )}

            {!controlled && allowFiles && canEdit && (
              <button type="button" data-testid="body-insert-file" onClick={(e) => openInsertFile(e.currentTarget)}
                className="flex items-center gap-1 px-2 py-1 text-sm rounded border border-border bg-background text-text hover:bg-surface transition-colors outline-none focus-visible:ring-2 focus-visible:ring-focus"
                title="Put a file into the body at the cursor. Also on the right-click menu.">
                <FileIcon size={12} aria-hidden="true" />
                Insert file…
              </button>
            )}

            {/* Last item of the row: appearing or going moves nothing else. */}
            {showO2j && (
              <button
                type="button"
                data-testid="body-object-to-json-btn"
                onClick={() => convertToJson('button')}
                aria-label="Convert object to JSON"
                aria-description="JavaScript object detected"
                aria-keyshortcuts={o2jBinding === NOT_SET ? undefined : formatShortcut(o2jBinding, false)}
                title={o2j === 'objectErr'
                  ? `This looks like a JavaScript object. Convert object to JSON (${formatShortcut(o2jBinding)}) - some parts need fixing first`
                  : `This body is a JavaScript object, not JSON. Convert object to JSON (${formatShortcut(o2jBinding)})`}
                className="o2j-appear flex items-center gap-1 px-2 py-1 text-sm font-medium rounded border border-primary-strong bg-primary/10 text-primary-strong dark:text-primary dark:border-primary hover:bg-primary/20 transition-colors outline-none focus-visible:ring-2 focus-visible:ring-focus"
              >
                <Braces size={12} aria-hidden="true" />
                <span className="hidden sm:inline">Convert object to JSON</span>
                <span className="sm:hidden">To JSON</span>
                <span aria-hidden="true" className="w-1.5 h-1.5 rounded-full bg-current" />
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

      {!controlled && allowFiles && body.mode !== 'raw' && body.mode !== 'none' && (body.raw || '').trim() && (
        <p data-testid="body-kept-note" className="flex items-center gap-1.5 text-xs text-text-muted"><Info size={12} aria-hidden="true" />{`Your raw text is kept: switch back to raw to see it. Saving the request as ${body.mode} drops it.`}</p>
      )}
      {!controlled && allowFiles && body.mode !== 'binary' && body.binary && (
        <p data-testid="body-kept-note" className="flex items-center gap-1.5 text-xs text-text-muted"><Info size={12} aria-hidden="true" />The binary file is kept until you save the request in another mode.</p>
      )}
      {!controlled && allowFiles && body.mode === 'raw' && <BodyFileTools body={body} canEdit={canEdit} />}

      <div className="relative flex-1 min-h-[200px] flex flex-col">
      <div className="peer flex-1 min-h-0 border border-border rounded-md overflow-hidden bg-background">
        {body.mode === 'none' && (
          <div className="flex items-center justify-center h-full text-text-muted text-sm text-center px-4">
            This request does not have a body. Pick a type above (raw, form-data, …) to send data.
          </div>
        )}
        
        {body.mode === 'form-data' && (
          <div className="p-4 overflow-y-auto h-full flex flex-col">
            {/* 160px is the editor's own minimum: with less it would paint over the footer. */}
            <div className="flex-1 basis-0 min-h-[160px]">
              <KeyValueEditor
                items={body.formData || []}
                onChange={(items) => updateActiveRequest({ body: { ...body, formData: items } })}
                allowFiles={allowFiles}
                body={body}
              />
            </div>
            {allowFiles && !controlled && canEdit && <FilesFooter body={body} />}
          </div>
        )}

        {body.mode === 'binary' && (allowFiles ? (
          <BinaryBodyField
            body={body}
            headerType={headers.find((h) => h.enabled && h.key.toLowerCase() === 'content-type')?.value}
            // A file arrives after hashing: patch the body as it is by then.
            onChange={(binary) => updateActiveRequest({ body: { ...(useRequestStore.getState().activeRequest?.body ?? body), binary } })}
          />
        ) : (
          <div className="flex items-center justify-center h-full text-text-muted text-sm text-center px-4">This request sends a file, which is not included here.</div>
        ))}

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
              onMount={(ed: any, monaco: any) => {
                registerBodyEditor(ed, monaco); setEditorTab(tabId); setMounted((n) => n + 1); setupVariableCompletion(ed, monaco);
                edRef.current = ed; monRef.current = monaco; if (!controlled) { setBodyEditor(ed); if (allowFiles) registerInsertFile(ed); }
                rawJsonKey.current = ed.createContextKey('reqspaceRawJson', rawJson);
                // Right-click menu and F1 palette entry; always there in raw JSON, whatever the detection says.
                ed.addAction({ id: 'reqspace.objectToJson', label: 'Convert object to JSON', contextMenuGroupId: '1_modification', precondition: 'reqspaceRawJson && !editorReadonly', run: () => convertRef.current('menu') });
                ed.onDidChangeModelContent(() => { const m = ed.getModel(); if (m) monaco.editor.setModelMarkers(m, 'objectToJson', []); });
              }}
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
              <div className="px-2 py-1 text-xs font-semibold text-text-muted uppercase tracking-wider bg-surface">GraphQL variables</div>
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
      {/* The code editor takes Tab, and nothing else says how a keyboard gets out. In the padding below: no jump. */}
      {(body.mode === 'raw' || body.mode === 'graphql') && (
        <p data-testid="body-tab-hint" className="absolute top-full left-0 right-0 hidden peer-focus-within:block truncate text-2xs leading-4 text-text-muted">
          Tab indents here. {isMacPlatform() ? '⌃⇧M' : 'Ctrl+M'} switches it to move to the next field.
        </p>
      )}
      </div>
      {!controlled && linked && body.mode === 'raw' && body.rawLanguage === 'xml' && <ValidationPanel tabId={tabId} currentBody={rawNow} />}
      {!controlled && <WsseBodyNote />}
    </div>
  );
}
